// 僅對全新、可拋棄的測試實例執行；會建立隨機合成帳號與筆記。
//   node scripts/check-mobile-nav.mjs http://127.0.0.1:18091
// 驗收手機寬度下的導覽：側邊欄蓋滿畫面時有自己的關閉鈕；垃圾桶、設定、沒有頁面的歡迎畫面、打不開的頁面都有漢堡，
// 垃圾桶與設定另有「回到筆記」；桌面寬度收合側邊欄後同樣有，側邊欄展開時不多出這一列。
// 設定 NOTES_SCREENSHOT_DIR 時另存畫面。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
const { chromium } = await import(process.env.NOTES_PLAYWRIGHT_MODULE ?? 'playwright');
const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:18091').origin;
const shots = process.env.NOTES_SCREENSHOT_DIR;
const browser = await chromium.launch({ ...(process.env.NOTES_CHROME_PATH ? { executablePath: process.env.NOTES_CHROME_PATH } : {}), headless: true });
const pass = name => console.log(`PASS ${name}`);

try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  context.setDefaultTimeout(20_000);
  const auth = await context.request.post(origin + '/api/auth/register', { headers: { origin }, data: { email: `${randomUUID()}@example.test`, displayName: '手機導覽驗收', password: randomUUID() } });
  assert.ok(auth.ok(), `註冊：${auth.status()}（需要全新的測試實例）`);
  const headers = { origin, 'x-csrf-token': (await auth.json()).csrfToken };
  const send = async (method, path, data = {}) => { const response = await context.request.fetch(origin + path, { method, headers, data }); assert.ok(response.ok(), `${method} ${path}：${response.status()}`); return response.json(); };

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  const shot = async name => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
  const burger = page.getByRole('button', { name: '開啟側邊欄', exact: true });
  const closeButton = page.getByRole('button', { name: '關閉側邊欄', exact: true });
  const back = page.getByRole('link', { name: '回到筆記', exact: true });
  const sidebar = page.locator('.sidebar');
  // 手機上收合的側邊欄是移出畫面而不是隱藏，所以看它是否在可視範圍內。
  const sidebarShown = async () => { const box = await sidebar.boundingBox(); return box !== null && box.x + box.width > 1 && box.x < 390; };
  const waitSidebar = async shown => {
    for (let i = 0; i < 50; i += 1) { if (await sidebarShown() === shown) return; await page.waitForTimeout(100); }
    assert.fail(`側邊欄應為${shown ? '開啟' : '關閉'}`);
  };
  const atPath = async path => { await page.waitForFunction(expected => globalThis.location.pathname === expected, path); };

  // 沒有任何頁面：歡迎畫面也要能開側邊欄（否則連設定與登出都到不了）。
  await page.goto(origin + '/');
  await page.getByRole('heading', { name: '手機導覽驗收，歡迎。' }).waitFor();
  await burger.click(); await waitSidebar(true);
  await closeButton.click(); await waitSidebar(false);
  await shot('home-empty');
  pass('沒有頁面的歡迎畫面有漢堡，側邊欄可開可關');

  const first = (await send('POST', '/api/pages', { title: '第一頁' })).page;
  await send('POST', '/api/pages', { title: '第二頁' });

  // 側邊欄的關閉鈕：不必點選任何頁面。
  await page.goto(`${origin}/p/${first.id}`);
  await page.locator('.page-title').first().waitFor();
  await burger.click(); await waitSidebar(true);
  await shot('sidebar-open');
  const cover = await sidebar.boundingBox();
  assert.ok(cover.width >= 389, `手機上側邊欄應蓋滿畫面，實際寬 ${cover.width}`);
  await closeButton.click(); await waitSidebar(false);
  assert.equal(new URL(page.url()).pathname, `/p/${first.id}`, '關閉側邊欄不應離開目前的頁面');
  pass('側邊欄有關閉鈕，關閉後留在原頁面');

  // 帳號選單不會被關閉鈕擠掉。
  await burger.click(); await waitSidebar(true);
  await page.getByRole('button', { name: '帳號選單', exact: true }).click();
  await page.getByRole('menuitem', { name: '登出', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  pass('帳號選單仍可開啟');

  // 垃圾桶：有漢堡與「回到筆記」。
  await sidebar.getByRole('link', { name: '垃圾桶', exact: true }).click();
  await atPath('/trash'); await waitSidebar(false);
  await page.getByRole('heading', { name: '垃圾桶', exact: true }).waitFor();
  await burger.waitFor(); await back.waitFor();
  await shot('trash');
  await back.click(); await atPath(`/p/${first.id}`);
  pass('垃圾桶有漢堡與「回到筆記」，一次回到剛才的頁面');

  // 設定：切換幾個分頁後仍然一次回到筆記。
  await burger.click(); await waitSidebar(true);
  await sidebar.getByRole('link', { name: '設定', exact: true }).click();
  await atPath('/settings'); await waitSidebar(false);
  await page.getByRole('tab', { name: '密碼', exact: true }).click();
  await page.getByRole('tab', { name: '裝置', exact: true }).click();
  await page.getByRole('tab', { name: '外觀', exact: true }).click();
  await shot('settings');
  await back.click(); await atPath(`/p/${first.id}`);
  pass('設定頁切換分頁後，「回到筆記」一次回到剛才的頁面');

  // 設定頁的漢堡也能開側邊欄並直接前往另一頁。
  await page.goto(origin + '/settings');
  await page.getByRole('heading', { name: '設定', exact: true }).waitFor();
  await burger.click(); await waitSidebar(true);
  await sidebar.locator('.tree-row', { hasText: '第二頁' }).first().click();
  await page.waitForFunction(() => globalThis.location.pathname.startsWith('/p/'));
  await waitSidebar(false);
  pass('設定頁的漢堡可開側邊欄並前往其他頁面');

  // 打不開的頁面：不是死路。
  await page.goto(`${origin}/p/${randomUUID()}`);
  await page.getByText('找不到這個頁面，可能已被刪除。').waitFor();
  await burger.click(); await waitSidebar(true);
  await closeButton.click(); await waitSidebar(false);
  await shot('missing-page');
  pass('找不到頁面的畫面有漢堡');

  // 桌面寬度：側邊欄展開時不多出一列；收合後垃圾桶與設定有漢堡與「回到筆記」。
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(origin + '/settings');
  await page.getByRole('heading', { name: '設定', exact: true }).waitFor();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.shell-bar').count(), 0, '桌面寬度且側邊欄展開時不應多出一列');
  assert.equal(await closeButton.count(), 0, '桌面寬度不顯示側邊欄的關閉鈕');
  await page.keyboard.press('Control+\\');
  await burger.waitFor(); await back.waitFor();
  await shot('desktop-collapsed-settings');
  await page.goto(origin + '/trash');
  await page.getByRole('heading', { name: '垃圾桶', exact: true }).waitFor();
  await burger.waitFor(); await back.waitFor();
  await burger.click();
  await page.waitForFunction(() => globalThis.document.querySelector('.shell-bar') === null);
  pass('桌面寬度：側邊欄展開時不變，收合後垃圾桶與設定有漢堡與「回到筆記」');

  assert.deepEqual(errors, [], `頁面錯誤：${errors.join('\n')}`);
} finally {
  await browser.close();
}
