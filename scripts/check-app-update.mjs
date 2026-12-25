// 僅對全新、可拋棄的 Notes 實例執行。會另建高一個 patch 版本的前端及本機測試代理。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request as proxyRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
const { chromium } = await import(process.env.NOTES_PLAYWRIGHT_MODULE ?? 'playwright');
const backend = new URL(process.argv[2] ?? 'http://127.0.0.1:18085');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const current = pkg.version, parts = current.split('.').map(Number), next = `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
const scratch = mkdtempSync(join(tmpdir(), 'notes-update-build-'));
let browser, server;
/** page.waitForFunction 不會等 async 函式的結果（回傳的 Promise 本身就被當成成立），所以改成自己輪詢。 */
async function until(page, check, arg, timeout = 30_000) {
  const end = Date.now() + timeout;
  for (let last = '條件沒有成立'; ; await page.waitForTimeout(100)) {
    const left = end - Date.now();
    if (left <= 0) throw new Error(`等候的條件在時限內沒有成立（最後一次檢查：${last}）`);
    // 換頁當下或離線時的失敗當作還沒成立，下一輪再看，原因留到逾時的訊息裡；單次檢查一直不結束時也受時限約束。
    let timer;
    const seen = await Promise.race([
      page.evaluate(check, arg).then(ok => ok ? true : '條件沒有成立', error => String(error?.message ?? error).split('\n')[0]),
      new Promise(resolve => { timer = setTimeout(resolve, left, '檢查沒有結束'); }),
    ]);
    clearTimeout(timer);
    if (seen === true) return;
    last = seen;
  }
}
try {
  for (const entry of ['src', 'vite.config.ts', 'tsconfig.json', 'tsconfig.client.json', 'index.html']) cpSync(entry, join(scratch, entry), { recursive: true });
  writeFileSync(join(scratch, 'package.json'), JSON.stringify({ ...pkg, version: next }));
  symlinkSync(resolve('node_modules'), join(scratch, 'node_modules'), 'dir');
  execFileSync(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'build'], { cwd: scratch, stdio: 'pipe' });
  const oldRoot = resolve('dist/client'), newRoot = join(scratch, 'dist/client');
  let published = false, failWorker = false;
  const contentTypes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
  server = createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/api/version') {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ version: published ? next : current, releases: published ? [{ version: next, title: '瀏覽器升級驗收', changes: ['驗證立即更新與離線草稿保留'] }] : [] })); return;
    }
    if (pathname.startsWith('/api/') || pathname === '/healthz') {
      const upstream = proxyRequest({ hostname: backend.hostname, port: backend.port, method: request.method, path: request.url, headers: request.headers }, result => { response.writeHead(result.statusCode, result.headers); result.pipe(response); });
      upstream.on('error', () => { response.writeHead(502); response.end(); }); request.pipe(upstream); return;
    }
    if (pathname === '/sw.js' && failWorker) { response.writeHead(503, { 'cache-control': 'no-store' }); response.end(); return; }
    const root = published ? newRoot : oldRoot;
    const candidate = resolve(root, `.${decodeURIComponent(pathname)}`);
    const file = candidate.startsWith(root + sep) && existsSync(candidate) && extname(candidate) ? candidate : join(root, 'index.html');
    response.writeHead(200, { 'content-type': contentTypes[extname(file)] ?? 'application/octet-stream', 'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache', ...(pathname === '/sw.js' ? { 'service-worker-allowed': '/' } : {}) });
    createReadStream(file).pipe(response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ ...(process.env.NOTES_CHROME_PATH ? { executablePath: process.env.NOTES_CHROME_PATH } : {}), headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  assert.ok((await (await context.request.get(origin + '/api/auth/status')).json()).setupRequired, '請使用全新的測試實例');
  const auth = await context.request.post(origin + '/api/auth/register', { headers: { origin }, data: { email: `${randomUUID()}@example.test`, displayName: '強制更新驗收', password: randomUUID() } });
  assert.ok(auth.ok()); const session = await auth.json();
  const create = async title => {
    const response = await context.request.post(origin + '/api/pages', { headers: { origin, 'x-csrf-token': session.csrfToken }, data: { title } });
    assert.ok(response.ok()); return (await response.json()).page;
  };
  const first = await create('更新中的筆記'), second = await create('其他分頁的筆記');
  const page = await context.newPage(); const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install();
  await page.goto(origin + `/p/${first.id}`);
  const versionButton = (tab, version) => tab.getByRole('button', { name: `目前版本 ${version}，查看更新紀錄`, exact: true });
  await versionButton(page, current).waitFor();
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const oldShells = await page.evaluate(async () => (await globalThis.caches.keys()).filter(name => name.startsWith('notes-shell-')));
  const oldEntry = /src="([^"]+[.]js)"/.exec(readFileSync(join(oldRoot, 'index.html'), 'utf8'))[1];
  const bounds = await versionButton(page, current).boundingBox();
  assert.ok(bounds.x < 260 && bounds.y > 700, '版號應位於桌面側欄左下角');
  await page.evaluate(async userId => { const cache = await globalThis.caches.open(`notes-files-${userId}`); await cache.put('/api/files/update-canary', new Response('synthetic', { headers: { 'content-length': '9' } })); }, session.user.id);
  const other = await context.newPage(); other.on('pageerror', error => errors.push(error.message));
  await other.goto(origin + `/p/${second.id}`); await versionButton(other, current).waitFor();
  await context.route('**/api/offline/pages/**', route => route.abort());
  await other.locator('[contenteditable="true"]').first().fill('另一分頁保留的草稿');
  await page.bringToFront();
  const UPDATE = '有新版本，請更新';
  const pendingDraft = (tab, id) => tab.evaluate(async ({ userId, id }) => new Promise(resolve => {
    const request = globalThis.indexedDB.open('notes-offline-v1', 1);
    request.onsuccess = () => { const db = request.result, read = db.transaction('records').objectStore('records').get(`page:${userId}:${id}`); read.onsuccess = () => { db.close(); resolve(JSON.stringify(read.result ?? null)); }; };
  }), { userId: session.user.id, id });

  // The version label opens the update log of this interface.
  await versionButton(page, current).click();
  const log = page.getByRole('dialog', { name: '更新紀錄' });
  await log.getByText('目前版本', { exact: true }).waitFor();
  assert.ok(await log.getByText(new RegExp(`^v${current.replaceAll('.', '[.]')} · `)).isVisible(), '更新紀錄列出目前版本');
  assert.ok(await log.getByText(/^v\d+[.]\d+[.]\d+ · /).count() > 1, '更新紀錄列出先前的版本');
  assert.equal(await page.getByRole('dialog', { name: UPDATE }).count(), 0);
  mkdirSync('.local/validation', { recursive: true });
  await page.keyboard.press('Escape');
  await log.waitFor({ state: 'hidden' });
  console.log('PASS 左下角為目前介面版號，點擊顯示更新紀錄（不再是檢查更新）');

  // Typed just before the new version is found: nothing has saved it yet.
  await page.locator('[contenteditable="true"]').first().fill('強制更新前的待同步草稿');
  published = true; failWorker = true;
  await page.clock.fastForward(61_000);
  const update = page.getByRole('dialog', { name: UPDATE });
  await update.waitFor();
  await page.getByText('驗證立即更新與離線草稿保留', { exact: true }).waitFor();
  assert.match(await pendingDraft(page, first.id), /強制更新前的待同步草稿/, '更新視窗出現前，草稿已經保存到此裝置');
  console.log('PASS 定期檢查發現新版後，先保存尚未儲存的修改，再顯示更新視窗與更新資訊');
  assert.deepEqual(await update.getByRole('button').allInnerTexts(), ['立即更新'], '只有立即更新');
  await page.keyboard.press('Escape');
  await page.mouse.click(5, 5);
  await page.clock.fastForward(61_000);
  assert.ok(await update.isVisible(), '更新視窗不能關閉或延後');
  console.log('PASS 更新視窗沒有延後的選項，Esc 與點擊外側都關不掉');
  await page.getByRole('button', { name: '立即更新' }).click();
  await page.getByText('下載新版介面失敗，請確認連線後重試。', { exact: true }).waitFor();
  assert.ok(await versionButton(page, current).isVisible());
  failWorker = false;
  await page.getByRole('button', { name: '立即更新' }).click();
  await versionButton(page, next).waitFor();
  assert.match(await page.locator('[contenteditable="true"]').first().innerText(), /強制更新前的待同步草稿/);
  assert.equal(JSON.parse(await pendingDraft(page, first.id)).pending, true, '未同步的草稿仍須保留在 IndexedDB');
  assert.equal(await page.evaluate(async userId => await (await (await globalThis.caches.open(`notes-files-${userId}`)).match('/api/files/update-canary'))?.text(), session.user.id), 'synthetic');
  console.log('PASS 下載失敗可重試，立即更新切至新版並保留登入、待同步草稿與附件快取');
  assert.ok(await versionButton(other, current).isVisible(), '其他分頁不可自動重新載入');
  assert.match(await other.locator('[contenteditable="true"]').first().innerText(), /另一分頁保留的草稿/);
  assert.ok((await page.evaluate(() => globalThis.caches.keys())).some(name => oldShells.includes(name)));
  assert.equal(await other.evaluate(async entry => (await fetch(entry)).status, oldEntry), 200);
  await other.getByRole('dialog', { name: UPDATE }).waitFor();
  // Screenshots come from this tab: its clock is the real one, so the windows are drawn as a user sees them.
  await other.waitForTimeout(500);
  await other.screenshot({ path: '.local/validation/app-update-required.png' });
  await other.getByRole('button', { name: '立即更新' }).click();
  await versionButton(other, next).waitFor();
  await versionButton(other, next).click();
  // The test build one patch ahead has no entry of its own; the log still lists everything up to this release.
  await other.getByRole('dialog', { name: '更新紀錄' }).getByText(/^v\d+[.]\d+[.]\d+ · /).first().waitFor();
  await other.waitForTimeout(500);
  await other.screenshot({ path: '.local/validation/app-update-log.png' });
  await other.keyboard.press('Escape');
  assert.match(await other.locator('[contenteditable="true"]').first().innerText(), /另一分頁保留的草稿/);
  await until(page, async old => !(await globalThis.caches.keys()).some(name => old.includes(name)), oldShells);
  console.log('PASS 其他分頁保留原介面及資源，主動更新後才清理舊版介面快取');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '開啟側邊欄', exact: true }).click();
  await versionButton(page, next).waitFor();
  await page.waitForFunction(() => {
    const bounds = globalThis.document.querySelector('.app-version')?.getBoundingClientRect();
    return bounds && bounds.x >= 0 && bounds.right <= globalThis.innerWidth && bounds.bottom <= globalThis.innerHeight;
  });
  await page.screenshot({ path: '.local/validation/app-version-mobile.png' });
  assert.deepEqual(errors, []);
  console.log('PASS 手機側欄顯示版號，沒有未捕捉的前端錯誤');
  await context.close();
} finally {
  if (browser) await browser.close();
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  rmSync(scratch, { recursive: true, force: true });
}
