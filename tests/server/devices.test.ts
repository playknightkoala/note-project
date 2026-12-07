import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from '../helpers/app.ts';
import type { TestApp, TestClient } from '../helpers/app.ts';
import { sweepSessions } from '../../src/server/auth/session.ts';
import type { DevicesDto } from '../../src/shared/api.ts';

const DAY = 24 * 60 * 60 * 1000;
const admin = { email: 'admin@example.test', displayName: '管理者', password: 'correct horse battery' };
const member = { email: 'member@example.test', username: 'member', displayName: '成員', password: 'another strong one' };
/** Binding needs HTTPS; the test server is told every connection is. */
const HTTPS = { COOKIE_SECURE: 'true' };
const BOUND_MAX_AGE = /Max-Age=34560000/; // 400 days

const PIN = '482915';
const MINUTE = 60 * 1000;
/** Binds with the PIN above and the longest idle limit (an hour), unless the test says otherwise. */
const bind = (c: TestClient, name = '我的筆電', password = admin.password, more: Record<string, unknown> = {}) =>
  c.request('POST', '/api/auth/devices', { json: { password, name, pin: PIN, lockAfter: 3600, ...more } });
const unlock = (c: TestClient, pin = PIN, options: { csrf?: boolean } = {}) => c.request('POST', '/api/auth/devices/unlock', { json: { pin }, ...options });
/** The list as the device's owner sees it after entering the PIN (a session that is not a bound device has none to enter). */
const devices = async (c: TestClient) => { await unlock(c); return await (await c.request('GET', '/api/auth/devices')).json() as DevicesDto; };
const errorOf = async (response: Response) => ((await response.json()) as { error: { code: string; message: string; details?: { attemptsLeft?: number } } }).error;
const me = async (c: TestClient) => (await c.request('GET', '/api/auth/me')).status;
const signIn = async (t: TestApp, who = admin) => { const c = t.client(); expect((await c.login(who.email, who.password)).status).toBe(200); return c; };
const boundRows = (t: TestApp) => t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sessions WHERE bound_at IS NOT NULL')!.n;
const activityRows = (t: TestApp) => t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM device_activity')!.n;
const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

describe('bound devices', () => {
  let t: TestApp;
  let a: TestClient;
  beforeEach(async () => { t = createTestApp(HTTPS); a = t.client(); await a.register(admin); });
  afterEach(() => t.close());

  it('is refused over plain HTTP before the password is looked at', async () => {
    const plain = createTestApp();
    try {
      const c = plain.client(); await c.register(admin);
      expect(await devices(c)).toEqual({ devices: [], limit: 5, canBind: false });
      for (let i = 0; i < 7; i++) {
        const refused = await bind(c, '筆電', 'wrong password');
        expect(refused.status).toBe(400);
        expect(((await refused.json()) as { error: { message: string } }).error.message).toMatch(/HTTPS/);
      }
      expect((await bind(c)).status).toBe(400);
      expect((await devices(c)).devices).toEqual([]);
    } finally { plain.close(); }
  });

  it('needs a session, the CSRF token and the account password, with a limit on guesses', async () => {
    const input = { password: admin.password, name: 'x', pin: PIN, lockAfter: 600 };
    expect((await t.client().request('POST', '/api/auth/devices', { json: input })).status).toBe(401);
    expect((await t.client().request('GET', '/api/auth/devices')).status).toBe(401);
    expect((await a.request('POST', '/api/auth/devices', { json: input, csrf: false })).status).toBe(403);
    expect((await a.request('POST', '/api/auth/devices', { json: input, origin: 'https://evil.example' })).status).toBe(403);
    expect((await a.request('POST', '/api/auth/devices', { json: { ...input, name: '   ' } })).status).toBe(400);
    // A device is never bound without a PIN of six digits that is not the first thing anybody would try, and a known idle limit.
    for (const pin of [undefined, '', '12345', '1234567', '48291a', '111111', '123456', '987654']) {
      t.deps.rateLimiter.clear(`password:${((await (await a.request('GET', '/api/auth/me')).json()) as { user: { id: string } }).user.id}`);
      expect((await a.request('POST', '/api/auth/devices', { json: { ...input, pin } })).status, String(pin)).toBe(400);
    }
    expect((await a.request('POST', '/api/auth/devices', { json: { ...input, lockAfter: 7 } })).status).toBe(400);
    expect((await a.request('POST', '/api/auth/devices', { json: { password: admin.password, name: 'x', pin: PIN } })).status).toBe(400);
    t.deps.rateLimiter.clear(`password:${((await (await a.request('GET', '/api/auth/me')).json()) as { user: { id: string } }).user.id}`);
    // A wrong password is a 400, never a 401: the client reads a 401 as "signed out".
    for (let i = 0; i < 5; i++) expect((await bind(a, '筆電', 'wrong password')).status).toBe(400);
    const locked = await bind(a);
    expect(locked.status).toBe(429); expect(locked.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(await me(a)).toBe(200);
    expect(boundRows(t)).toBe(0);
    t.clock.now += 16 * 60 * 1000;
    expect((await bind(a)).status).toBe(201);
  });

  it('binds under a new token, keeps the CSRF token and lists the device', async () => {
    const before = a.cookie!, csrf = a.csrf!;
    const bound = await bind(a, '  我的筆電  ');
    expect(bound.status).toBe(201);
    const cookie = bound.headers.get('set-cookie')!;
    expect(cookie).toMatch(BOUND_MAX_AGE); expect(cookie).toMatch(/Secure/); expect(cookie).toMatch(/HttpOnly/); expect(cookie).toMatch(/SameSite=Lax/);
    expect(a.cookie).not.toBe(before);
    // The token that existed before binding is worthless now: a copy taken earlier does not become permanent.
    expect((await t.app.request('/api/auth/me', { headers: { cookie: before } })).status).toBe(401);
    const session = await (await a.request('GET', '/api/auth/me')).json() as { csrfToken: string };
    expect(session.csrfToken).toBe(csrf);
    expect((await a.request('PATCH', '/api/auth/profile', { json: { displayName: '管理者二' } })).status).toBe(200);

    const { device, unlockToken, lockAfter } = await bound.json() as { device: { id: string }; unlockToken: string; lockAfter: number };
    expect(unlockToken).toMatch(/^[\w-]{40,}$/); expect(lockAfter).toBe(3600);
    const list = await devices(a);
    expect(list).toMatchObject({ limit: 5, canBind: true });
    const ip = list.devices[0]!.ip!;
    expect(list.devices).toEqual([{
      id: device.id, name: '我的筆電', agent: '/', ip, boundAt: t.clock.now, lastSeenAt: t.clock.now, lockAfter: 3600, current: true,
      activity: [{ ip, agent: '/', firstSeenAt: t.clock.now, lastSeenAt: t.clock.now }], agentChanged: false,
    }]);
    // The stored row is addressed by the token's hash, which the API never shows.
    expect(JSON.stringify(list)).not.toContain(t.deps.db.get<{ id: string }>('SELECT id FROM sessions WHERE bound_at IS NOT NULL')!.id);
    // Neither the PIN nor its hash is ever sent back, and the PIN is stored hashed like a password.
    expect(JSON.stringify(list)).not.toContain(unlockToken);
    expect(t.deps.db.get<{ pin_hash: string }>('SELECT pin_hash FROM sessions WHERE bound_at IS NOT NULL')!.pin_hash).toMatch(/^scrypt\$/);
    expect((await bind(a)).status).toBe(409);
    expect((await devices(a)).devices).toHaveLength(1);
  });

  it('outlives the 30- and 90-day limits, re-sends its cookie as it slides, and idles out after 400 days', async () => {
    const ordinary = await signIn(t);
    expect((await bind(a)).status).toBe(201);
    // Within the hour nothing slides, so no cookie is sent.
    expect((await a.request('GET', '/api/auth/me')).headers.get('set-cookie')).toBeNull();
    t.clock.now += 91 * DAY;
    const later = await a.request('GET', '/api/auth/me');
    expect(later.status).toBe(200);
    expect(later.headers.get('set-cookie')).toMatch(BOUND_MAX_AGE); expect(later.headers.get('set-cookie')).toMatch(/Secure/);
    expect(await me(ordinary)).toBe(401);
    t.clock.now += 399 * DAY;
    expect(await me(a)).toBe(200);
    t.clock.now += 400 * DAY + 1;
    expect(await me(a)).toBe(401);
    expect(boundRows(t)).toBe(0);
  });

  it('remembers where a device was used from, and flags use by another browser', async () => {
    const proxied = createTestApp({ ...HTTPS, TRUST_PROXY: '1' });
    try {
      const start = proxied.clock.now;
      const c = proxied.client(); await c.register(admin);
      const from = (ip: string, userAgent = CHROME_MAC) => ({ 'x-forwarded-for': ip, 'user-agent': userAgent });
      const mine = async () => (await (await c.request('GET', '/api/auth/devices', { headers: from('203.0.113.7') })).json() as DevicesDto).devices[0]!;
      // Signed in on one network, bound on another: what is kept is where it was bound.
      expect((await c.request('POST', '/api/auth/devices', { json: { password: admin.password, name: '筆電', pin: PIN, lockAfter: 3600 }, headers: from('203.0.113.7') })).status).toBe(201);
      expect(await mine()).toMatchObject({ agent: 'Mac/Chrome', ip: '203.0.113.7', agentChanged: false, activity: [{ ip: '203.0.113.7', agent: 'Mac/Chrome', firstSeenAt: start, lastSeenAt: start }] });

      // The same place is noted again every ten minutes at most; a browser that updated itself is the same browser.
      proxied.clock.now += 5 * MINUTE;
      await c.request('GET', '/api/auth/me', { headers: from('203.0.113.7', CHROME_MAC.replace('Chrome/140', 'Chrome/141')) });
      expect((await mine()).activity).toEqual([{ ip: '203.0.113.7', agent: 'Mac/Chrome', firstSeenAt: start, lastSeenAt: start }]);
      proxied.clock.now += 5 * MINUTE;
      expect(await mine()).toMatchObject({ lastSeenAt: start + 10 * MINUTE, activity: [{ ip: '203.0.113.7', firstSeenAt: start, lastSeenAt: start + 10 * MINUTE }] });

      // Another network with the same browser (a phone leaving the Wi-Fi) is listed, not flagged.
      proxied.clock.now += MINUTE;
      await c.request('GET', '/api/auth/me', { headers: from('192.0.2.44') });
      expect(await mine()).toMatchObject({ agentChanged: false, activity: [{ ip: '192.0.2.44' }, { ip: '203.0.113.7' }] });

      // A copy of the cookie used from somewhere else, with another browser: the server cannot refuse it, but the
      // owner sees it.
      proxied.clock.now += MINUTE;
      expect((await proxied.app.request('http://localhost/api/auth/me', { headers: { cookie: c.cookie!, ...from('198.51.100.9', FIREFOX_LINUX) } })).status).toBe(200);
      const seen = await mine();
      expect(seen.agentChanged).toBe(true);
      expect(seen.agent).toBe('Mac/Chrome');
      expect(seen.activity.map(use => [use.ip, use.agent])).toEqual([['198.51.100.9', 'Linux/Firefox'], ['192.0.2.44', 'Mac/Chrome'], ['203.0.113.7', 'Mac/Chrome']]);
      // Another device of the same account has its own record.
      const second = proxied.client(); await second.login(admin.email, admin.password);
      expect((await second.request('POST', '/api/auth/devices', { json: { password: admin.password, name: '手機', pin: PIN, lockAfter: 3600 }, headers: from('192.0.2.200') })).status).toBe(201);
      const both = (await (await second.request('GET', '/api/auth/devices', { headers: from('192.0.2.200') })).json() as DevicesDto).devices;
      expect(both.map(item => [item.name, item.agentChanged, item.activity.length])).toEqual([['筆電', true, 3], ['手機', false, 1]]);

      // Only the newest twenty places are kept.
      for (let i = 0; i < 25; i++) { proxied.clock.now += MINUTE; await c.request('GET', '/api/auth/me', { headers: from(`10.0.0.${i}`) }); }
      const capped = (await mine()).activity;
      expect(capped).toHaveLength(20);
      expect(capped[0]).toMatchObject({ ip: '203.0.113.7' });
      expect(capped[1]).toMatchObject({ ip: '10.0.0.24' });
      expect(capped.map(use => use.ip)).not.toContain('198.51.100.9');

      // The record goes with the device.
      expect(activityRows(proxied)).toBe(21);
      expect((await c.request('DELETE', `/api/auth/devices/${seen.id}`, { headers: from('203.0.113.7') })).status).toBe(204);
      expect(activityRows(proxied)).toBe(1);
      expect((await second.request('POST', '/api/auth/logout')).status).toBe(204);
      expect(activityRows(proxied)).toBe(0);
    } finally { proxied.close(); }
  });

  it('does not put the renewed cookie on a file response', async () => {
    expect((await bind(a)).status).toBe(201);
    t.clock.now += 2 * 60 * 60 * 1000;
    // Two hours without a request: the device has locked meanwhile, which is all a file request is told.
    const file = await a.request('GET', '/api/files/00000000-0000-4000-8000-000000000000');
    expect(file.status).toBe(423);
    expect(file.headers.get('set-cookie')).toBeNull();
    // That request used up this hour's slide; the next one renews the cookie.
    expect((await a.request('GET', '/api/auth/me')).headers.get('set-cookie')).toBeNull();
    t.clock.now += 2 * 60 * 60 * 1000;
    expect((await a.request('GET', '/api/auth/me')).headers.get('set-cookie')).toMatch(BOUND_MAX_AGE);
  });

  it('allows five devices per user and does not count one that has idled out', async () => {
    expect((await bind(a, '最舊的')).status).toBe(201);
    t.clock.now += 300 * DAY;
    for (let i = 0; i < 4; i++) expect((await bind(await signIn(t), `裝置 ${i}`)).status).toBe(201);
    const sixth = await signIn(t);
    const full = await bind(sixth, '第六台');
    expect(full.status).toBe(409);
    expect(((await full.json()) as { error: { message: string } }).error.message).toMatch(/最多只能綁定 5 個裝置/);
    expect((await devices(sixth)).devices).toHaveLength(5);
    expect(await me(sixth)).toBe(200);
    // Another account has its own five.
    const { code } = await (await sixth.request('POST', '/api/admin/invites', { json: {} })).json() as { code: string };
    const b = t.client(); await b.register({ ...member, inviteCode: code });
    expect((await bind(b, '成員的手機', member.password)).status).toBe(201);
    // The oldest was last used 401 days ago: it no longer holds a place, even before the hourly sweep removes it.
    t.clock.now += 101 * DAY;
    const again = await signIn(t);
    expect((await devices(again)).devices.map(device => device.name)).toEqual(['裝置 0', '裝置 1', '裝置 2', '裝置 3']);
    expect((await bind(again, '新的')).status).toBe(201);
  });

  it('shows and unbinds only the user\'s own devices', async () => {
    const { device: mine } = await (await bind(a)).json() as { device: { id: string } };
    const { code } = await (await a.request('POST', '/api/admin/invites', { json: {} })).json() as { code: string };
    const b = t.client(); await b.register({ ...member, inviteCode: code });
    expect((await devices(b)).devices).toEqual([]);
    expect((await b.request('DELETE', `/api/auth/devices/${mine.id}`)).status).toBe(404);
    expect((await b.request('DELETE', '/api/auth/devices/no-such-device')).status).toBe(404);
    expect((await a.request('DELETE', `/api/auth/devices/${mine.id}`, { csrf: false })).status).toBe(403);
    expect((await devices(a)).devices.map(device => device.id)).toEqual([mine.id]);
    expect((await bind(b, '成員的手機', member.password)).status).toBe(201);
    expect((await devices(a)).devices.map(device => device.name)).toEqual(['我的筆電']);
    expect((await devices(b)).devices.map(device => device.name)).toEqual(['成員的手機']);
  });

  it('signs another device out at once, and leaves this one signed in as an ordinary session', async () => {
    const other = await signIn(t);
    const { device: theirs } = await (await bind(other, '遺失的手機')).json() as { device: { id: string } };
    const { device: mine } = await (await bind(a)).json() as { device: { id: string } };
    expect((await devices(a)).devices.map(device => [device.name, device.current])).toEqual([['我的筆電', true], ['遺失的手機', false]]);

    expect((await a.request('DELETE', `/api/auth/devices/${theirs.id}`)).status).toBe(204);
    expect(await me(other)).toBe(401);
    expect((await a.request('DELETE', `/api/auth/devices/${theirs.id}`)).status).toBe(404);
    expect(activityRows(t)).toBe(1);

    t.clock.now += 200 * DAY;
    expect((await unlock(a)).status).toBe(200);
    const token = a.cookie;
    const unbound = await a.request('DELETE', `/api/auth/devices/${mine.id}`);
    expect(unbound.status).toBe(204);
    // Back to the ordinary cookie lifetime and still signed in, under a new token: a copy of the cookie that the PIN
    // kept out until now is not let in by the PIN going away.
    expect(unbound.headers.get('set-cookie')).toMatch(/Max-Age=7776000/);
    expect(a.cookie).not.toBe(token);
    expect((await t.app.request('http://localhost/api/auth/me', { headers: { cookie: token! } })).status).toBe(401);
    expect((await t.app.request('http://localhost/api/pages/tree', { headers: { cookie: token! } })).status).toBe(401);
    expect(await me(a)).toBe(200);
    expect((await a.request('GET', '/api/pages/tree', { unlock: false })).status).toBe(200);
    expect((await devices(a)).devices).toEqual([]);
    expect(activityRows(t)).toBe(0);
    // No longer a bound device: it has no PIN, nothing to unlock, and its requests need no unlock token.
    expect(await (await a.request('GET', '/api/auth/me')).json()).not.toHaveProperty('device');
    expect((await unlock(a)).status).toBe(409);
    expect((await a.request('GET', '/api/auth/devices', { unlock: false })).status).toBe(200);
    // The ordinary limits count from now: 90 days in use, or 30 days idle.
    for (let i = 0; i < 4; i++) { t.clock.now += 20 * DAY; expect(await me(a)).toBe(200); }
    t.clock.now += 10 * DAY;
    expect(await me(a)).toBe(401);
  });

  it('is ended by a password change elsewhere, by signing out and by the account being disabled', async () => {
    const other = await signIn(t);
    expect((await bind(other, '另一台')).status).toBe(201);
    expect((await bind(a)).status).toBe(201);
    const copied = a.cookie!;
    const changed = await a.request('POST', '/api/auth/password', { json: { currentPassword: admin.password, newPassword: 'brand new password' } });
    expect(changed.status).toBe(204);
    expect(await me(other)).toBe(401);
    // The browser that changed it stays signed in under a new cookie (still a bound device's: 400 days, Secure); a
    // copy of the one it had is signed out like every other session.
    expect(changed.headers.get('set-cookie')).toMatch(BOUND_MAX_AGE); expect(changed.headers.get('set-cookie')).toMatch(/Secure/);
    expect(a.cookie).not.toBe(copied);
    expect((await t.app.request('http://localhost/api/auth/me', { headers: { cookie: copied } })).status).toBe(401);
    expect(await me(a)).toBe(200);
    expect((await a.request('GET', '/api/pages/tree')).status).toBe(200);
    // The device that changed the password stays bound.
    expect((await devices(a)).devices.map(device => device.name)).toEqual(['我的筆電']);

    const { code } = await (await a.request('POST', '/api/admin/invites', { json: {} })).json() as { code: string };
    const b = t.client(); await b.register({ ...member, inviteCode: code });
    expect((await bind(b, '成員的手機', member.password)).status).toBe(201);
    const memberId = ((await (await b.request('GET', '/api/auth/me')).json()) as { user: { id: string } }).user.id;
    expect((await a.request('PATCH', `/api/admin/users/${memberId}`, { json: { disabled: true } })).status).toBe(200);
    expect(await me(b)).toBe(401);
    expect(boundRows(t)).toBe(1);

    expect((await a.request('POST', '/api/auth/logout')).status).toBe(204);
    expect(boundRows(t)).toBe(0);
    expect(activityRows(t)).toBe(0);
    const back = t.client(); await back.login(admin.email, 'brand new password');
    expect((await devices(back)).devices).toEqual([]);
  });

  it('gives its place back when the same browser signs in again', async () => {
    expect((await bind(a)).status).toBe(201);
    const replaced = a.cookie!;
    expect((await a.login(admin.email, admin.password)).status).toBe(200);
    expect((await t.app.request('/api/auth/me', { headers: { cookie: replaced } })).status).toBe(401);
    expect((await devices(a)).devices).toEqual([]);
    expect(boundRows(t)).toBe(0);
  });

  it('takes the unlock token with every request: the cookie alone is refused', async () => {
    const bound = await bind(a);
    const { unlockToken } = await bound.json() as { unlockToken: string };
    expect(a.unlock).toBe(unlockToken);
    // A copy of the cookie, without what the PIN gave: told who is signed in and that the device is unlocked, nothing else.
    const copy = { headers: { cookie: a.cookie! } };
    const who = await t.app.request('http://localhost/api/auth/me', copy);
    expect(who.status).toBe(200);
    expect(await who.json()).toMatchObject({ user: { email: admin.email }, device: { lockAfter: 3600, open: true } });
    for (const path of ['/api/pages/tree', '/api/auth/devices', '/api/search?q=x', '/api/offline/manifest', '/api/admin/users']) {
      const refused = await a.request('GET', path, { unlock: false });
      expect(refused.status, path).toBe(423);
      expect((await errorOf(refused)).code).toBe('device_locked');
    }
    expect((await a.request('GET', '/api/pages/tree', { unlock: false, headers: { 'x-device-unlock': 'x'.repeat(43) } })).status).toBe(423);
    expect((await a.request('POST', '/api/pages', { json: { title: '筆記' }, unlock: false })).status).toBe(423);
    expect((await a.request('POST', '/api/auth/password', { json: { currentPassword: admin.password, newPassword: 'brand new password' }, unlock: false })).status).toBe(423);
    expect((await a.request('DELETE', `/api/auth/devices/${(await devices(a)).devices[0]!.id}`, { unlock: false })).status).toBe(423);
    // With it, everything works.
    expect((await a.request('GET', '/api/pages/tree')).status).toBe(200);
    expect((await a.request('POST', '/api/pages', { json: { title: '筆記' } })).status).toBe(201);
    // A file is fetched by the browser itself, which cannot add the header: the device being unlocked is enough.
    expect((await a.request('GET', '/api/files/00000000-0000-4000-8000-000000000000', { unlock: false })).status).toBe(404);
    // Another session of the same account, signed in with the password, has no PIN to do with.
    const ordinary = await signIn(t);
    expect((await ordinary.request('GET', '/api/pages/tree')).status).toBe(200);
    expect(await (await ordinary.request('GET', '/api/auth/me')).json()).not.toHaveProperty('device');
    expect((await unlock(ordinary)).status).toBe(409);
  });

  it('locks after its idle limit, on request, and unlocks with the PIN', async () => {
    expect((await bind(a, '筆電', admin.password, { lockAfter: 300 })).status).toBe(201);
    const first = a.unlock!;
    const state = async () => ((await (await a.request('GET', '/api/auth/me')).json()) as { device: { lockAfter: number; open: boolean } }).device;
    const tree = async () => (await a.request('GET', '/api/pages/tree')).status;
    // Five minutes idle, and two more that the server allows the browser to lock by itself first.
    t.clock.now += 6 * MINUTE;
    expect(await tree()).toBe(200);
    // Requests with the token keep it unlocked; asking who is signed in does not.
    t.clock.now += 6 * MINUTE;
    expect(await tree()).toBe(200);
    for (let i = 0; i < 3; i++) { t.clock.now += 3 * MINUTE; expect(await state()).toEqual({ lockAfter: 300, open: i < 2 }); }
    expect(await tree()).toBe(423);
    expect((await a.request('GET', '/api/files/00000000-0000-4000-8000-000000000000')).status).toBe(423);
    // Somebody reading without anything else being sent: the browser says so, and that counts.
    expect((await unlock(a)).status).toBe(200);
    expect(a.unlock).not.toBe(first);
    for (let i = 0; i < 4; i++) { t.clock.now += 5 * MINUTE; expect((await a.request('POST', '/api/auth/devices/active')).status).toBe(204); }
    expect(await tree()).toBe(200);

    // Unlocking again while it is unlocked gives the same token: a second tab does not lock the first one out.
    const current = a.unlock;
    const again = await unlock(a);
    expect(await again.json()).toEqual({ unlockToken: current, lockAfter: 300 });

    // A request to lock that names an unlock from before the current one (it arrived late) closes nothing.
    const late = await a.request('POST', '/api/auth/devices/lock', { unlock: false, headers: { 'x-device-unlock': first } });
    expect(late.status).toBe(200);
    // It says so, and the browser, if it is still locked, asks again without naming one.
    expect(await late.json()).toEqual({ locked: false });
    expect(await state()).toEqual({ lockAfter: 300, open: true });
    expect(await tree()).toBe(200);

    // Locking takes no PIN and no token; after it the old token is worth nothing.
    expect((await a.request('POST', '/api/auth/devices/lock', { csrf: false })).status).toBe(403);
    const locking = await a.request('POST', '/api/auth/devices/lock', { unlock: false });
    expect(locking.status).toBe(200);
    expect(await locking.json()).toEqual({ locked: true });
    expect(await state()).toEqual({ lockAfter: 300, open: false });
    expect(await tree()).toBe(423);
    expect((await a.request('POST', '/api/auth/devices/active')).status).toBe(423);
    expect((await a.request('PATCH', '/api/auth/devices/current', { json: { lockAfter: 3600 } })).status).toBe(423);
    expect((await unlock(a)).status).toBe(200);
    expect(a.unlock).not.toBe(current);
    expect(await tree()).toBe(200);

    // "Every time": the page is asked for the PIN whenever it is opened, and the server lets go after five idle minutes too.
    expect((await a.request('PATCH', '/api/auth/devices/current', { json: { lockAfter: 45 } })).status).toBe(400);
    const changed = await a.request('PATCH', '/api/auth/devices/current', { json: { lockAfter: 0 } });
    expect(changed.status).toBe(200); expect(await changed.json()).toEqual({ lockAfter: 0 });
    expect((await devices(a)).devices[0]).toMatchObject({ lockAfter: 0 });
    t.clock.now += 6 * MINUTE;
    expect(await state()).toEqual({ lockAfter: 0, open: true });
    t.clock.now += 2 * MINUTE;
    expect(await state()).toEqual({ lockAfter: 0, open: false });
    // An hour: unlocked for as long.
    expect((await unlock(a)).status).toBe(200);
    expect((await a.request('PATCH', '/api/auth/devices/current', { json: { lockAfter: 3600 } })).status).toBe(200);
    t.clock.now += 61 * MINUTE;
    expect(await tree()).toBe(200);
    // A session that is not a bound device has no such setting.
    expect((await (await signIn(t)).request('PATCH', '/api/auth/devices/current', { json: { lockAfter: 300 } })).status).toBe(409);
    // A locked device can still be signed out of.
    expect((await a.request('POST', '/api/auth/devices/lock')).status).toBe(200);
    expect((await a.request('POST', '/api/auth/logout', { unlock: false })).status).toBe(204);
    expect(boundRows(t)).toBe(0);
  });

  it('unbinds and signs out the device after five wrong PINs in a row', async () => {
    expect((await bind(a)).status).toBe(201);
    expect((await a.request('POST', '/api/auth/devices/lock')).status).toBe(200);
    // Without the CSRF token nothing is checked and nothing is counted.
    for (let i = 0; i < 8; i++) expect((await unlock(a, '000000', { csrf: false })).status).toBe(403);
    // Wrong, malformed, anything: each is a guess.
    const guesses = ['000000', 'abc', '4829150', '482916'];
    for (const [index, guess] of guesses.entries()) {
      const refused = await unlock(a, guess);
      expect(refused.status).toBe(400);
      expect(await errorOf(refused)).toMatchObject({ code: 'bad_request', message: `PIN 不正確，還可以再試 ${4 - index} 次。`, details: { attemptsLeft: 4 - index } });
    }
    expect(await me(a)).toBe(200);
    // The right one gives all five back.
    expect((await unlock(a)).status).toBe(200);
    expect((await a.request('GET', '/api/pages/tree')).status).toBe(200);
    expect((await a.request('POST', '/api/auth/devices/lock')).status).toBe(200);
    for (let left = 4; left >= 1; left--) expect((await errorOf(await unlock(a, '111111'))).details).toEqual({ attemptsLeft: left });
    // The fifth: no longer a bound device, no longer signed in. The password is the only way back.
    const last = await unlock(a, '111111');
    expect(last.status).toBe(401);
    expect((await errorOf(last)).message).toMatch(/已解除此裝置的綁定/);
    expect(a.cookie).toBeNull();
    expect(boundRows(t)).toBe(0);
    expect(activityRows(t)).toBe(0);
    expect((await a.login(admin.email, admin.password)).status).toBe(200);
    expect((await devices(a)).devices).toEqual([]);
  });

  it('checks guesses that arrive together one after another: five in all, and none lost to the others', async () => {
    const guessAs = (c: TestClient) => {
      const cookie = c.cookie!, csrf = c.csrf!;
      return (pin: string) => t.app.request('http://localhost/api/auth/devices/unlock', {
        method: 'POST', headers: { cookie, 'x-csrf-token': csrf, origin: 'http://localhost', 'content-type': 'application/json' }, body: JSON.stringify({ pin }),
      });
    };
    expect((await bind(a)).status).toBe(201);
    expect((await a.request('POST', '/api/auth/devices/lock')).status).toBe(200);
    // Four wrong ones, then the right PIN twice at once (two tabs): neither takes the other's place.
    for (let left = 4; left >= 1; left--) expect((await errorOf(await unlock(a, '111111'))).details).toEqual({ attemptsLeft: left });
    const both = await Promise.all([guessAs(a)(PIN), guessAs(a)(PIN)]);
    expect(both.map(response => response.status)).toEqual([200, 200]);
    const tokens = await Promise.all(both.map(async response => ((await response.json()) as { unlockToken: string }).unlockToken));
    expect(tokens[0]).toBe(tokens[1]);
    expect(await me(a)).toBe(200);
    // Four wrong ones again, then the right PIN and a wrong one together: the right one, first in line, gives all five back.
    expect((await a.request('POST', '/api/auth/devices/lock')).status).toBe(200);
    for (let left = 4; left >= 1; left--) expect((await errorOf(await unlock(a, '111111'))).details).toEqual({ attemptsLeft: left });
    const mixed = await Promise.all([guessAs(a)(PIN), guessAs(a)('111111')]);
    expect(mixed.map(response => response.status)).toEqual([200, 400]);
    expect((await errorOf(mixed[1]!)).details).toEqual({ attemptsLeft: 4 });
    a.unlock = ((await mixed[0]!.json()) as { unlockToken: string }).unlockToken;
    expect(boundRows(t)).toBe(1);

    // Twelve wrong ones at once on another device, then the right PIN: exactly five are checked, in order; the fifth
    // ends the session, and everything after it, the right PIN included, finds none.
    const other = await signIn(t);
    expect((await bind(other, '另一台')).status).toBe(201);
    expect((await other.request('POST', '/api/auth/devices/lock')).status).toBe(200);
    const guess = guessAs(other);
    const responses = await Promise.all([...Array.from({ length: 12 }, () => guess('111111')), guess(PIN)]);
    expect(responses.map(response => response.status)).toEqual([400, 400, 400, 400, ...Array.from({ length: 9 }, () => 401)]);
    expect(await Promise.all(responses.slice(0, 4).map(async response => (await errorOf(response)).details?.attemptsLeft))).toEqual([4, 3, 2, 1]);
    expect((await errorOf(responses[4]!)).message).toMatch(/已解除此裝置的綁定/);
    expect(await me(other)).toBe(401);
    // The first device is untouched by any of it.
    expect(boundRows(t)).toBe(1);
    expect((await a.request('GET', '/api/pages/tree')).status).toBe(200);
  }, 20_000);

  it('is kept by the sweep past 90 days and removed once it has idled out', async () => {
    await signIn(t);
    expect((await bind(a)).status).toBe(201);
    t.clock.now += 91 * DAY;
    expect(sweepSessions(t.deps.db, t.clock.now)).toBe(1);
    expect(await me(a)).toBe(200);
    t.clock.now += 400 * DAY + 1;
    expect(sweepSessions(t.deps.db, t.clock.now)).toBe(1);
    expect(boundRows(t)).toBe(0);
    expect(activityRows(t)).toBe(0);
  });
});
