// 僅對全新、可拋棄的測試實例執行；會建立隨機合成帳號。
//   node scripts/check-devices.mjs https://127.0.0.1:18443 [http://127.0.0.1:18090]
// 驗收「綁定裝置」：設定頁綁定此瀏覽器（需密碼與此裝置的 PIN）、cookie 換發且為 400 天 Secure、同瀏覽器的另一個分頁不受影響、
// PIN 鎖定與解鎖（立即鎖定、重新整理、每次開啟時、沒有連線時）、只有 cookie 的請求被拒、cookie 被複製到別的瀏覽器使用時清單會標示、
// 從一台解除另一台後後者立刻登出、變更密碼使其他已綁定裝置失效、PIN 連錯 5 次解除綁定、解除此裝置後回到一般期限。
// 第一個網址必須是 HTTPS（自簽憑證可）；第二個（選填）是同一實例的明文 HTTP 網址，用來確認該處不能綁定。
// 設定 NOTES_CHECK_CONFIRM=1 時，最後會等到註冊滿 10 分鐘，驗收管理操作要求再輸入密碼（整個腳本約需 11 分鐘）。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const { chromium } = await import(process.env.NOTES_PLAYWRIGHT_MODULE ?? 'playwright');
const origin = new URL(process.argv[2] ?? 'https://127.0.0.1:18443').origin;
const plainOrigin = process.argv[3] ? new URL(process.argv[3]).origin : null;
const browser = await chromium.launch({ ...(process.env.NOTES_CHROME_PATH ? { executablePath: process.env.NOTES_CHROME_PATH } : {}), headless: true });
const pass = name => console.log(`PASS ${name}`);
const DAY = 86_400;
const PIN = '482915';
const unlockToken = page => page.evaluate(() => globalThis.localStorage.getItem('notes:device-unlock'));
const enterPin = async (page, pin) => {
  const lock = page.getByRole('dialog', { name: '裝置已鎖定' });
  await lock.getByLabel('PIN', { exact: false }).first().fill(pin);
  await lock.getByRole('button', { name: '解鎖', exact: true }).click();
  return lock;
};
const account = { email: `${randomUUID()}@example.test`, displayName: '綁定裝置驗收', password: randomUUID() };
let password = account.password;

const newDevice = async (at = origin) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true });
  context.setDefaultTimeout(20_000);
  return { context, at, errors: [] };
};
const signIn = async (device, register = false) => {
  const response = await device.context.request.post(device.at + (register ? '/api/auth/register' : '/api/auth/login'), { headers: { origin: device.at }, data: register ? account : { identifier: account.email, password } });
  assert.ok(response.ok(), `${register ? '註冊' : '登入'}：${response.status()}${register ? '（需要全新的測試實例）' : ''}`);
};
const openTab = async (device, path) => {
  const page = await device.context.newPage();
  page.on('pageerror', error => device.errors.push(String(error)));
  await page.goto(device.at + path);
  return page;
};
const sid = async device => (await device.context.cookies(device.at)).find(cookie => cookie.name === 'sid');
const meStatus = async device => (await device.context.request.get(device.at + '/api/auth/me')).status();
const bindHere = async (page, name) => {
  await page.getByRole('button', { name: '綁定此裝置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '綁定此裝置' });
  await dialog.getByText('只在自己的裝置上綁定，不要在公用或他人的電腦上綁定。').waitFor();
  await dialog.getByRole('textbox', { name: '裝置名稱' }).fill(name);
  await dialog.getByLabel('裝置 PIN', { exact: false }).first().fill(PIN);
  await dialog.getByLabel('確認 PIN', { exact: false }).first().fill(PIN);
  await dialog.getByLabel('自動鎖定', { exact: false }).selectOption('3600');
  return dialog;
};
const submitBind = (page, dialog, status) => Promise.all([
  page.waitForResponse(response => response.url() === new URL(page.url()).origin + '/api/auth/devices' && response.request().method() === 'POST' && response.status() === status),
  dialog.getByRole('button', { name: '綁定', exact: true }).click(),
]);
const unbind = async (page, name) => {
  await page.getByRole('row').filter({ hasText: name }).getByRole('button', { name: '解除綁定', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '解除綁定' });
  await Promise.all([
    page.waitForResponse(response => response.url().includes('/api/auth/devices/') && response.request().method() === 'DELETE' && response.status() === 204),
    dialog.getByRole('button', { name: '解除綁定', exact: true }).click(),
  ]);
  return dialog;
};

try {
  assert.equal(new URL(origin).protocol, 'https:', '第一個網址必須是 HTTPS');
  const laptop = await newDevice();
  await signIn(laptop, true);
  const registeredAt = Date.now();
  const before = await sid(laptop);
  assert.ok(before.expires - Date.now() / 1000 < 91 * DAY, '一般登入的 cookie 為 90 天');

  // 同一個瀏覽器的另一個分頁：先載入並填好表單，綁定後直接送出（用的是綁定前就在記憶體裡的 CSRF token）。
  const other = await openTab(laptop, '/settings');
  await other.getByRole('textbox', { name: '顯示名稱' }).fill('綁定後仍可儲存');
  const settings = await openTab(laptop, '/settings?tab=devices');
  await settings.getByText('已綁定 0 / 5').waitFor();

  let dialog = await bindHere(settings, '驗收筆電');
  await dialog.getByLabel('密碼', { exact: false }).first().fill('不是這個密碼');
  await submitBind(settings, dialog, 400);
  await dialog.getByText('密碼不正確。').waitFor();
  assert.equal((await sid(laptop)).value, before.value, '密碼錯誤不換發 cookie');
  assert.ok(!settings.url().includes('/login'), '密碼錯誤不會被當成登出');
  pass('密碼錯誤時拒絕綁定並留在原畫面');

  await dialog.getByLabel('密碼', { exact: false }).first().fill(password);
  await submitBind(settings, dialog, 201);
  await settings.getByText('已綁定此裝置，之後不會再要求這個瀏覽器重新登入；鎖定後以 PIN 解鎖。').waitFor();
  await settings.getByText('已綁定 1 / 5').waitFor();
  await settings.getByRole('row').filter({ hasText: '驗收筆電' }).getByText('此裝置', { exact: true }).waitFor();
  await settings.getByText('此裝置已綁定').waitFor();
  const bound = await sid(laptop);
  assert.notEqual(bound.value, before.value, '綁定時換發新的 token');
  assert.ok(bound.secure && bound.httpOnly && bound.sameSite === 'Lax', 'cookie 為 Secure、HttpOnly、SameSite=Lax');
  const life = bound.expires - Date.now() / 1000;
  assert.ok(life > 399 * DAY && life < 401 * DAY, `cookie 壽命應為 400 天，實際 ${Math.round(life / DAY)} 天`);
  const stale = await browser.newContext({ ignoreHTTPSErrors: true });
  assert.equal((await stale.request.get(origin + '/api/auth/me', { headers: { cookie: `sid=${before.value}` } })).status(), 401, '綁定前的 token 已失效');
  await stale.close();
  pass('設定頁綁定此裝置：清單、400 天 Secure cookie、舊 token 失效');

  await Promise.all([
    other.waitForResponse(response => response.url() === origin + '/api/auth/profile' && response.status() === 200),
    other.getByRole('button', { name: '儲存', exact: true }).click(),
  ]);
  await other.waitForTimeout(1500);
  assert.ok(!other.url().includes('/login') && !settings.url().includes('/login'), '兩個分頁都維持登入');
  await other.reload();
  await other.getByRole('textbox', { name: '顯示名稱' }).waitFor();
  assert.equal(await other.getByRole('textbox', { name: '顯示名稱' }).inputValue(), '綁定後仍可儲存');
  pass('同瀏覽器的另一個分頁在綁定後仍可寫入，沒有被導回登入頁');

  // PIN：只有 cookie、沒有解鎖權杖的請求一律被拒；帶權杖才通過。
  const cookieOnly = await browser.newContext({ ignoreHTTPSErrors: true });
  // 用和這個瀏覽器相同的 User-Agent，這一段要看的是權杖，不是使用紀錄的警示。
  const withCookie = { cookie: `sid=${bound.value}`, 'user-agent': await settings.evaluate(() => globalThis.navigator.userAgent) };
  assert.equal((await cookieOnly.request.get(origin + '/api/auth/me', { headers: withCookie })).status(), 200);
  for (const path of ['/api/pages/tree', '/api/auth/devices', '/api/offline/manifest']) {
    const refused = await cookieOnly.request.get(origin + path, { headers: withCookie });
    assert.equal(refused.status(), 423, path);
    assert.equal((await refused.json()).error.code, 'device_locked');
  }
  const held = await unlockToken(settings);
  assert.ok(held, '有時間限制的鎖定會把解鎖權杖留在這個瀏覽器');
  assert.equal((await cookieOnly.request.get(origin + '/api/pages/tree', { headers: { ...withCookie, 'x-device-unlock': held } })).status(), 200);
  await cookieOnly.close();
  pass('只有 cookie 沒有解鎖權杖的請求回 423');

  // 立即鎖定 → 鎖定畫面；錯的 PIN 不解鎖，對的才回到原畫面。另一個分頁一起鎖定、一起解鎖。
  await settings.getByRole('button', { name: '立即鎖定', exact: true }).click();
  let lock = settings.getByRole('dialog', { name: '裝置已鎖定' });
  await lock.waitFor();
  assert.equal(await settings.getByText('已綁定 1 / 5').isVisible(), false, '鎖定時看不到原本的畫面');
  await other.getByRole('dialog', { name: '裝置已鎖定' }).waitFor();
  assert.equal(await unlockToken(settings), null);
  await enterPin(settings, '000000');
  await lock.getByText('PIN 不正確，還可以再試 4 次。').waitFor();
  await enterPin(settings, PIN);
  await lock.waitFor({ state: 'hidden' });
  await settings.getByText('已綁定 1 / 5').waitFor();
  await other.getByRole('dialog', { name: '裝置已鎖定' }).waitFor({ state: 'hidden' });
  // 一小時內重新整理不用再輸入。
  await settings.reload();
  await settings.getByText('已綁定 1 / 5').waitFor();
  assert.equal(await settings.getByRole('dialog', { name: '裝置已鎖定' }).count(), 0);
  pass('立即鎖定後以 PIN 解鎖；另一個分頁同步鎖定與解鎖；期限內重新整理不再詢問');

  // 每次開啟時：重新整理就要輸入 PIN，瀏覽器不保存解鎖權杖。
  await Promise.all([
    settings.waitForResponse(response => response.url() === origin + '/api/auth/devices/current' && response.status() === 200),
    settings.getByLabel('此裝置自動鎖定', { exact: false }).selectOption('0'),
  ]);
  await settings.getByText('每次開啟或重新整理網站都要輸入 PIN', { exact: false }).waitFor();
  assert.equal(await unlockToken(settings), null);
  await settings.reload();
  lock = settings.getByRole('dialog', { name: '裝置已鎖定' });
  await lock.waitFor();
  assert.equal(await settings.getByText('已綁定 1 / 5').count(), 0, '鎖定狀態載入時不顯示任何內容');
  await enterPin(settings, PIN);
  await settings.getByText('已綁定 1 / 5').waitFor();
  await Promise.all([
    settings.waitForResponse(response => response.url() === origin + '/api/auth/devices/current' && response.status() === 200),
    settings.getByLabel('此裝置自動鎖定', { exact: false }).selectOption('3600'),
  ]);
  await settings.waitForFunction(() => globalThis.localStorage.getItem('notes:device-unlock') !== null);
  pass('「每次開啟時」重新整理就要輸入 PIN');

  // 閒置：把一個分頁的時鐘撥快 61 分鐘（期限是一小時），它自己鎖定，並帶著其他分頁一起鎖定。
  const idle = await laptop.context.newPage();
  await idle.clock.install();
  await idle.goto(origin + '/settings?tab=devices');
  await idle.getByText('已綁定 1 / 5').waitFor();
  await idle.clock.fastForward('59:00');
  assert.equal(await idle.getByRole('dialog', { name: '裝置已鎖定' }).count(), 0, '期限內不鎖定');
  await idle.clock.fastForward('02:00');
  await idle.getByRole('dialog', { name: '裝置已鎖定' }).waitFor();
  await settings.getByRole('dialog', { name: '裝置已鎖定' }).waitFor();
  assert.equal(await unlockToken(settings), null);
  await idle.close();
  await enterPin(settings, PIN);
  await settings.getByRole('dialog', { name: '裝置已鎖定' }).waitFor({ state: 'hidden' });
  await other.getByRole('dialog', { name: '裝置已鎖定' }).waitFor({ state: 'hidden' });
  pass('超過閒置期限沒有操作會自動鎖定');

  // 沒有連線時：以此裝置自己的紀錄驗證 PIN；恢復連線後自動向伺服器解鎖，不再詢問。
  await laptop.context.setOffline(true);
  await settings.getByRole('button', { name: '立即鎖定', exact: true }).click();
  lock = settings.getByRole('dialog', { name: '裝置已鎖定' });
  await lock.getByText('目前沒有連線：解鎖後只能使用已下載到此裝置的內容。').waitFor();
  await enterPin(settings, '000000');
  await lock.getByText('PIN 不正確，離線時還可以再試 4 次。').waitFor();
  await enterPin(settings, PIN);
  await lock.waitFor({ state: 'hidden' });
  assert.equal(await unlockToken(settings), null, '離線解鎖沒有伺服器的權杖');
  await laptop.context.setOffline(false);
  await settings.waitForFunction(() => globalThis.localStorage.getItem('notes:device-unlock') !== null, undefined, { timeout: 30_000 });
  assert.equal(await settings.getByRole('dialog', { name: '裝置已鎖定' }).count(), 0);
  await other.getByRole('dialog', { name: '裝置已鎖定' }).waitFor({ state: 'hidden' });
  pass('沒有連線時可用 PIN 解鎖，恢復連線後自動取得伺服器的解鎖');

  // cookie 被複製到另一個瀏覽器使用：伺服器分不出來，但清單與使用紀錄要看得到。
  const copied = await browser.newContext({ ignoreHTTPSErrors: true });
  const elsewhere = { cookie: `sid=${bound.value}`, 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0' };
  assert.equal((await copied.request.get(origin + '/api/auth/me', { headers: elsewhere })).status(), 200);
  await settings.reload();
  await settings.getByText('有裝置被不同的瀏覽器使用過').waitFor();
  const flagged = settings.getByRole('row').filter({ hasText: '驗收筆電' });
  await flagged.getByText('其他瀏覽器使用過', { exact: true }).waitFor();
  await flagged.getByRole('button', { name: '使用紀錄', exact: true }).click();
  const log = settings.getByRole('dialog', { name: '「驗收筆電」的使用紀錄' });
  await log.getByText('Linux 上的 Firefox').waitFor();
  assert.equal(await log.getByText('不同的瀏覽器', { exact: true }).count(), 1);
  assert.equal(await log.getByText('綁定時', { exact: true }).count(), 1);
  await settings.keyboard.press('Escape');
  await log.waitFor({ state: 'hidden' });
  pass('複製到其他瀏覽器使用的 cookie 會在清單與使用紀錄中標示');

  // 第二台裝置：登入、綁定；從第一台解除後立刻登出。
  const phone = await newDevice();
  await signIn(phone);
  const phoneTab = await openTab(phone, '/settings?tab=devices');
  await phoneTab.getByText('已綁定 1 / 5').waitFor();
  dialog = await bindHere(phoneTab, '驗收手機');
  await dialog.getByLabel('密碼', { exact: false }).first().fill(password);
  await submitBind(phoneTab, dialog, 201);
  await phoneTab.getByText('已綁定 2 / 5').waitFor();
  assert.equal(await phoneTab.getByText('此裝置', { exact: true }).count(), 1);

  await settings.reload();
  await settings.getByText('已綁定 2 / 5').waitFor();
  await unbind(settings, '驗收手機');
  await settings.getByText('已解除「驗收手機」的綁定，該裝置已登出。').waitFor();
  await settings.getByText('已綁定 1 / 5').waitFor();
  assert.equal(await meStatus(phone), 401);
  await phoneTab.reload();
  await phoneTab.waitForURL(url => url.pathname === '/login');
  pass('從一台解除另一台的綁定後，後者立刻登出並回到登入頁');

  // 變更密碼：其他已綁定的裝置失效，變更密碼的這台維持綁定。
  await signIn(phone);
  await phoneTab.goto(origin + '/settings?tab=devices');
  dialog = await bindHere(phoneTab, '驗收手機二');
  await dialog.getByLabel('密碼', { exact: false }).first().fill(password);
  await submitBind(phoneTab, dialog, 201);
  const session = await (await laptop.context.request.get(origin + '/api/auth/me')).json();
  const changed = randomUUID();
  const change = await laptop.context.request.post(origin + '/api/auth/password', { headers: { origin, 'x-csrf-token': session.csrfToken, 'x-device-unlock': await unlockToken(settings) }, data: { currentPassword: password, newPassword: changed } });
  assert.equal(change.status(), 204);
  password = changed;
  assert.equal(await meStatus(phone), 401);
  assert.equal(await meStatus(laptop), 200);
  // 變更密碼的這個瀏覽器也換發了 cookie：變更前複製的那一份（同一個 session）一併失效。
  const stolen = await browser.newContext({ ignoreHTTPSErrors: true });
  assert.equal((await stolen.request.get(origin + '/api/auth/me', { headers: { cookie: `sid=${bound.value}` } })).status(), 401);
  await stolen.close();
  assert.notEqual((await sid(laptop)).value, bound.value);
  await settings.reload();
  await settings.getByText('已綁定 1 / 5').waitFor();
  await settings.getByText('此裝置已綁定').waitFor();
  pass('變更密碼後其他已綁定的裝置失效，本機維持綁定');

  // PIN 連續錯 5 次：解除綁定並登出，只能用密碼重新登入。
  await signIn(phone);
  await phoneTab.goto(origin + '/settings?tab=devices');
  dialog = await bindHere(phoneTab, '驗收手機三');
  await dialog.getByLabel('密碼', { exact: false }).first().fill(password);
  await submitBind(phoneTab, dialog, 201);
  await phoneTab.getByRole('button', { name: '立即鎖定', exact: true }).click();
  const phoneLock = phoneTab.getByRole('dialog', { name: '裝置已鎖定' });
  for (let left = 4; left >= 1; left--) {
    await enterPin(phoneTab, '111111');
    await phoneLock.getByText(`PIN 不正確，還可以再試 ${left} 次。`).waitFor();
  }
  await enterPin(phoneTab, '111111');
  await phoneTab.waitForURL(url => url.pathname === '/login');
  assert.equal(await meStatus(phone), 401);
  await settings.reload();
  await settings.getByText('已綁定 1 / 5').waitFor();
  pass('PIN 連續錯 5 次後解除綁定並回到登入頁');

  // 解除此裝置：仍登入，cookie 回到 90 天，可以再綁定。
  // 另一個分頁此時也開著：解除時 cookie 會換發，它不應該被登出。先前複製走的 cookie 在解除前被 PIN 擋住，解除後必須直接失效。
  const token = (await sid(laptop)).value;
  const leftover = await browser.newContext({ ignoreHTTPSErrors: true });
  assert.equal((await leftover.request.get(origin + '/api/pages/tree', { headers: { cookie: `sid=${token}` } })).status(), 423);
  await unbind(settings, '驗收筆電');
  await settings.getByText('已解除此裝置的綁定；此裝置仍保持登入，並回到一般的登入期限。').waitFor();
  await settings.getByText('已綁定 0 / 5').waitFor();
  await settings.getByRole('button', { name: '綁定此裝置', exact: true }).waitFor();
  const ordinary = await sid(laptop);
  assert.notEqual(ordinary.value, token, '解除此裝置時換發新的 token');
  assert.ok(ordinary.expires - Date.now() / 1000 < 91 * DAY, '解除後 cookie 回到 90 天');
  assert.equal(await meStatus(laptop), 200);
  for (const path of ['/api/auth/me', '/api/pages/tree']) assert.equal((await leftover.request.get(origin + path, { headers: { cookie: `sid=${token}` } })).status(), 401, path);
  await leftover.close();
  // 一直開著、沒有重新載入的另一個分頁仍可儲存。它從先前的斷網測試後都在背景，回到前景才會重新探測連線；
  // 探測完成前介面不送出請求，所以重試到請求送出為止。
  await other.bringToFront();
  await other.getByRole('textbox', { name: '顯示名稱' }).fill('解除後仍可儲存');
  let saved = null;
  for (let attempt = 0; attempt < 12 && saved !== 200; attempt++) {
    const [response] = await Promise.all([
      other.waitForResponse(candidate => candidate.url() === origin + '/api/auth/profile', { timeout: 5_000 }).catch(() => null),
      other.getByRole('button', { name: '儲存', exact: true }).click(),
    ]);
    saved = response?.status() ?? null;
    assert.ok(saved === null || saved === 200, `儲存個人資料：${saved}`);
  }
  assert.equal(saved, 200, '另一個分頁在 cookie 換發後仍可寫入');
  assert.ok(!other.url().includes('/login') && !settings.url().includes('/login'), '兩個分頁都維持登入');
  pass('解除此裝置的綁定後仍登入並回到一般期限；解除前複製的 cookie 失效');
  assert.deepEqual([...laptop.errors, ...phone.errors], [], '沒有未捕捉的前端錯誤');

  if (plainOrigin) {
    assert.equal(new URL(plainOrigin).protocol, 'http:', '第二個網址必須是明文 HTTP');
    const plain = await newDevice(plainOrigin);
    await signIn(plain);
    const tab = await openTab(plain, '/settings?tab=devices');
    await tab.getByText('需要 HTTPS 連線才能綁定裝置。').waitFor();
    assert.ok(await tab.getByRole('button', { name: '綁定此裝置', exact: true }).isDisabled());
    const csrf = (await (await plain.context.request.get(plainOrigin + '/api/auth/me')).json()).csrfToken;
    const refused = await plain.context.request.post(plainOrigin + '/api/auth/devices', { headers: { origin: plainOrigin, 'x-csrf-token': csrf }, data: { password, name: '明文連線' } });
    assert.equal(refused.status(), 400);
    assert.match((await refused.json()).error.message, /HTTPS/);
    pass('明文 HTTP 連線不能綁定：按鈕停用，API 回 400');
    await plain.context.close();
  }
  if (process.env.NOTES_CHECK_CONFIRM === '1') {
    // 管理操作：密碼輸入滿 10 分鐘後，只憑 session（例如被複製的 cookie）不能產生邀請碼或變更使用者。
    const wait = registeredAt + 10 * 60_000 + 5_000 - Date.now();
    if (wait > 0) { console.log(`等待 ${Math.ceil(wait / 1000)} 秒，直到註冊滿 10 分鐘…`); await new Promise(resolve => setTimeout(resolve, wait)); }
    const current = await sid(laptop);
    const csrf = (await (await copied.request.get(origin + '/api/auth/me', { headers: { cookie: `sid=${current.value}` } })).json()).csrfToken;
    const stolen = await copied.request.post(origin + '/api/admin/invites', { headers: { cookie: `sid=${current.value}`, origin, 'x-csrf-token': csrf }, data: {} });
    assert.equal(stolen.status(), 403);
    assert.equal((await stolen.json()).error.code, 'reauth_required');
    const admin = await openTab(laptop, '/settings?tab=invites');
    await admin.getByRole('button', { name: '產生邀請碼', exact: true }).click();
    const ask = admin.getByRole('dialog', { name: '確認密碼' });
    await ask.getByLabel('密碼', { exact: false }).first().fill('不是這個密碼');
    await ask.getByRole('button', { name: '確認', exact: true }).click();
    await ask.getByText('密碼不正確。').waitFor();
    assert.equal(await admin.getByText('新的邀請連結').count(), 0);
    await ask.getByLabel('密碼', { exact: false }).first().fill(password);
    await ask.getByRole('button', { name: '確認', exact: true }).click();
    await admin.getByText('新的邀請連結').waitFor();
    await ask.waitFor({ state: 'hidden' });
    // 確認後 10 分鐘內不再詢問。
    await Promise.all([
      admin.waitForResponse(response => response.url() === origin + '/api/admin/invites' && response.request().method() === 'POST' && response.status() === 201),
      admin.getByRole('button', { name: '產生邀請碼', exact: true }).click(),
    ]);
    assert.equal(await ask.count(), 0);
    pass('密碼輸入滿 10 分鐘後，產生邀請碼要再輸入密碼；只持有 cookie 的請求回 403');
    assert.deepEqual(laptop.errors, [], '沒有未捕捉的前端錯誤');
  }
  await copied.close();
  await laptop.context.close(); await phone.context.close();
} finally { await browser.close(); }
