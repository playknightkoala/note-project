// 僅對全新、可拋棄的測試實例執行；會建立隨機合成帳號與筆記。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const { chromium } = await import(process.env.NOTES_PLAYWRIGHT_MODULE ?? 'playwright');
const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:18083').origin;
const browser = await chromium.launch({ ...(process.env.NOTES_CHROME_PATH ? { executablePath: process.env.NOTES_CHROME_PATH } : {}), headless: true });
const block = text => [{ id: randomUUID(), type: 'paragraph', props: {}, content: [{ type: 'text', text, styles: {} }], children: [] }];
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
async function localContains(page, id, text) {
  await until(page, ({ id, text }) => new Promise(resolve => {
    const request = globalThis.indexedDB.open('notes-offline-v1', 1);
    request.onsuccess = () => {
      const db = request.result, read = db.transaction('records').objectStore('records').getAll();
      read.onsuccess = () => { db.close(); resolve(read.result.some(item => item?.local?.page.id === id && JSON.stringify(item.local.page.content).includes(text))); };
    };
  }), { id, text });
}
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const setup = await (await context.request.get(origin + '/api/auth/status')).json();
  assert.ok(setup.setupRequired, '測試必須使用全新實例，避免寫入既有資料');
  const auth = await context.request.post(origin + '/api/auth/register', { headers: { origin }, data: { email: `${randomUUID()}@example.test`, displayName: '同步驗收', password: randomUUID() } });
  assert.ok(auth.ok());
  const session = await auth.json();
  const headers = { origin, 'x-csrf-token': session.csrfToken };
  const create = async title => {
    const response = await context.request.post(origin + '/api/pages', { headers, data: { title } });
    assert.ok(response.ok()); return (await response.json()).page;
  };
  const write = async (id, text) => {
    const remote = (await (await context.request.get(origin + `/api/pages/${id}`)).json()).page;
    const response = await context.request.put(origin + `/api/pages/${id}/content`, { headers: { ...headers, 'if-match': `"${remote.version}"` }, data: { content: block(text) } });
    assert.equal(response.status(), 200);
  };
  const first = await create('初始筆記'); await write(first.id, '初始線上內容');
  const page = await context.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await page.getByText('離線筆記已同步完成', { exact: true }).waitFor();
  await localContains(page, first.id, '初始線上內容');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const second = await create('另一裝置新增'); await write(second.id, '未曾開啟的遠端筆記');
  await write(first.id, '遠端更新後的內文');
  await page.evaluate(() => globalThis.document.dispatchEvent(new Event('visibilitychange')));
  await localContains(page, second.id, '未曾開啟的遠端筆記');
  await localContains(page, first.id, '遠端更新後的內文');
  await page.getByText('離線筆記已同步完成', { exact: true }).waitFor();
  console.log('PASS 首次自動下載、切回前景取得遠端新增與修改、同步完成提示');

  await context.setOffline(true);
  await page.goto(origin + `/p/${second.id}`);
  const editor = page.locator('[contenteditable="true"]').first();
  await editor.waitFor();
  assert.match(await editor.innerText(), /未曾開啟的遠端筆記/);
  await editor.fill('本機衝突草稿'); await localContains(page, second.id, '本機衝突草稿');
  await page.reload(); await editor.waitFor();
  assert.match(await editor.innerText(), /本機衝突草稿/);
  await write(second.id, '另一裝置的衝突內容');
  await context.setOffline(false);
  const overwrite = page.getByRole('button', { name: '以我的內容覆蓋', exact: true });
  await overwrite.waitFor();
  assert.match(await editor.innerText(), /本機衝突草稿/);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '匯出此處草稿' }).click();
  assert.match((await download).suggestedFilename(), /筆記草稿/);
  page.once('dialog', dialog => dialog.accept()); await overwrite.click();
  // 覆蓋先記在本機（狀態是「已存此裝置，待同步」），再由同步送到伺服器，送達後狀態才是「已同步」。
  // 這一次若剛好併進一輪已經略過這篇筆記的同步，要等下一輪（每 15 秒），所以兩處都最多等 40 秒左右。
  await page.waitForFunction(() => globalThis.document.querySelector('.save-status')?.getAttribute('data-status') === 'clean', null, { timeout: 45_000 });
  // 狀態之外，另外直接向伺服器確認內容已經換成草稿。
  let final;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    final = (await (await context.request.get(origin + `/api/pages/${second.id}`)).json()).page;
    if (JSON.stringify(final.content).includes('本機衝突草稿')) break;
    await page.waitForTimeout(200);
  }
  assert.match(JSON.stringify(final.content), /本機衝突草稿/);
  const versions = (await (await context.request.get(origin + `/api/pages/${second.id}/versions`)).json()).versions;
  let found = false;
  for (const version of versions) {
    const snapshot = await (await context.request.get(origin + `/api/pages/${second.id}/versions/${version.id}`)).json();
    if (JSON.stringify(snapshot.content).includes('另一裝置的衝突內容')) found = true;
  }
  assert.ok(found, '被覆蓋的線上版本必須留在歷史');
  console.log('PASS 未造訪筆記離線開啟、草稿重載、衝突保留／匯出、明確覆蓋與歷史');

  await context.setOffline(true);
  await editor.fill('準備捨棄的草稿'); await localContains(page, second.id, '準備捨棄的草稿');
  await write(second.id, '載入最新版本驗收');
  await context.setOffline(false);
  const reload = page.getByRole('button', { name: '載入最新版本', exact: true }); await reload.waitFor();
  page.once('dialog', dialog => dialog.accept()); await reload.click();
  await page.waitForFunction(() => globalThis.document.querySelector('[contenteditable="true"]')?.textContent.includes('載入最新版本驗收'));
  const pdf = Buffer.alloc(21 * 1024 * 1024, 32); pdf.write('%PDF-1.4\n');
  const uploaded = await context.request.post(origin + '/api/files', { headers, multipart: { file: { name: 'synthetic-large.pdf', mimeType: 'application/pdf', buffer: pdf } } });
  assert.equal(uploaded.status(), 201, '超過舊 20 MB 上限的附件應可上傳');
  const attachment = await uploaded.json();
  assert.equal(await page.evaluate(async url => (await fetch(url)).status, attachment.url), 200);
  await page.getByRole('button', { name: '離線與同步' }).click();
  await page.getByLabel('此裝置的附件離線快取上限（MB）').fill('700');
  await page.getByRole('button', { name: '儲存快取容量' }).click();
  await page.getByText(/附件快取已用 21\.0 MB／700 MB/).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS 明確載入線上版本、21 MB 附件上傳與離線快取、手機容量設定、沒有未捕捉的前端錯誤');
  await context.close();
} finally { await browser.close(); }
