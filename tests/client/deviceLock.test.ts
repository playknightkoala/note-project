// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, DEVICE_LOCKED_EVENT, api, deviceGateClosed, setCsrfToken } from '../../src/client/api/client.ts';
import {
  adoptBinding, applyLocalUser, applyServerState, clearDeviceLock, lockDevice, lockSnapshot, onDeviceUnlocked, restoreDeviceLock, resumeOnline,
  setLocalLockAfter, unlockDevice, watchDeviceLock,
} from '../../src/client/lock/deviceLock.ts';

const PIN = '482915';
const USER = 'user-1';
const MINUTE = 60_000;
const reply = (status: number, body?: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sent: { method: string; path: string; unlock: string | null; body?: unknown }[] = [];
/** What the server does about this device: `pin` is the right one, `token` what it currently accepts, `reachable` the network. */
let server: { reachable: boolean; token: string | null; issued: number; wrong: number; holdLock: Promise<void> | null };
function serve() {
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET', headers = init?.headers as Record<string, string>;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { pin?: string } : undefined;
    sent.push({ method, path, unlock: headers['x-device-unlock'] ?? null, body });
    if (!server.reachable) throw new TypeError('Failed to fetch');
    if (path === '/api/auth/devices/unlock') {
      if (body?.pin !== PIN) { server.wrong++; return reply(400, { error: { code: 'bad_request', message: `PIN 不正確，還可以再試 ${5 - server.wrong} 次。` } }); }
      server.token ??= `token-${++server.issued}`;
      return reply(200, { unlockToken: server.token, lockAfter: lockSnapshot().lockAfter });
    }
    if (path === '/api/auth/devices/lock') {
      // Like the server: a lock that names an unlock closes only that one. `holdLock` keeps the request on its way.
      const held = headers['x-device-unlock'];
      if (server.holdLock) await server.holdLock;
      if (held === undefined || held === server.token) server.token = null;
      return reply(200, { locked: server.token === null });
    }
    if (path === '/api/auth/me') return reply(200, { user: { id: USER }, csrfToken: 'csrf' });
    if (server.token === null || headers['x-device-unlock'] !== server.token) return reply(423, { error: { code: 'device_locked', message: '此裝置已鎖定，請輸入 PIN。' } });
    return reply(method === 'POST' ? 204 : 200, { ok: true });
  }));
}
const requests = (path: string) => sent.filter(request => request.path === path);
/** Binds this browser the way the settings page does, with the server holding the matching token. */
function bind(lockAfter: number) {
  server.token = `token-${++server.issued}`;
  adoptBinding(USER, PIN, { unlockToken: server.token, lockAfter });
}
/** The hash for the offline check is written a moment after the unlock. */
const remembered = () => vi.waitFor(() => expect(JSON.parse(localStorage.getItem('notes:device-lock')!)).toHaveProperty('hash'), { timeout: 5000 });
const lockedError = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => null, (failure: unknown) => failure);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 0, code: 'device_locked' });
};

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  sent.length = 0; server = { reachable: true, token: null, issued: 0, wrong: 0, holdLock: null };
  localStorage.clear(); clearDeviceLock(); restoreDeviceLock();
  setCsrfToken('csrf');
  serve();
});
afterEach(() => { vi.useRealTimers(); clearDeviceLock(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('the PIN lock of a bound device', () => {
  it('does nothing for a browser that is not a bound device', async () => {
    expect(lockSnapshot()).toEqual({ bound: false, locked: false, lockAfter: 0, offline: false });
    server.token = 'whatever';
    await expect(api('GET', '/api/pages/tree')).rejects.toMatchObject({ code: 'device_locked' }); // the test server wants a token; this browser has none to send
    expect(sent[0]).toMatchObject({ unlock: null });
    expect(deviceGateClosed()).toBe(false);
    lockDevice();
    expect(lockSnapshot().locked).toBe(false);
  });

  it('sends the unlock token with every request once bound, and keeps the PIN itself nowhere', async () => {
    bind(300);
    expect(lockSnapshot()).toEqual({ bound: true, locked: false, lockAfter: 300, offline: false });
    await expect(api('GET', '/api/pages/tree')).resolves.toEqual({ ok: true });
    expect(sent.at(-1)).toMatchObject({ unlock: 'token-1' });
    await remembered();
    const stored = JSON.stringify({ ...localStorage });
    expect(stored).not.toContain(PIN);
    expect(JSON.parse(localStorage.getItem('notes:device-lock')!)).toMatchObject({ userId: USER, lockAfter: 300, iterations: 600_000, failures: 0 });
    // A link somebody else opened does not get this device's token.
    await api('GET', '/api/public/abc').catch(() => {});
    expect(sent.at(-1)).toMatchObject({ path: '/api/public/abc', unlock: null });
  });

  it('with a timed limit stays unlocked across a reload within it, and locks after it', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
    bind(600);
    expect(localStorage.getItem('notes:device-unlock')).toBe('token-1');
    vi.setSystemTime(Date.now() + 9 * MINUTE);
    restoreDeviceLock();
    expect(lockSnapshot()).toMatchObject({ bound: true, locked: false });
    expect(deviceGateClosed()).toBe(false);
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    restoreDeviceLock();
    expect(lockSnapshot()).toMatchObject({ bound: true, locked: true });
    expect(localStorage.getItem('notes:device-unlock')).toBeNull();
  });

  it('with "every time" keeps no token and is locked on every load', () => {
    bind(0);
    expect(lockSnapshot()).toMatchObject({ locked: false, lockAfter: 0 });
    expect(localStorage.getItem('notes:device-unlock')).toBeNull();
    restoreDeviceLock();
    expect(lockSnapshot()).toMatchObject({ bound: true, locked: true, lockAfter: 0 });
    // Changing the setting moves the token in or out of storage with it.
    clearDeviceLock(); bind(0);
    setLocalLockAfter(1800);
    expect(localStorage.getItem('notes:device-unlock')).toBe('token-2');
    setLocalLockAfter(0);
    expect(localStorage.getItem('notes:device-unlock')).toBeNull();
    expect(lockSnapshot()).toMatchObject({ locked: false, lockAfter: 0 });
  });

  it('while locked sends nothing but what the lock needs, and unlocks with the PIN the server accepts', async () => {
    bind(300);
    const unlocked = vi.fn();
    onDeviceUnlocked(unlocked);
    lockDevice();
    expect(lockSnapshot().locked).toBe(true);
    await vi.waitFor(() => expect(requests('/api/auth/devices/lock')).toHaveLength(1));
    expect(server.token).toBeNull();
    sent.length = 0;
    await lockedError(api('GET', '/api/pages/tree'));
    await lockedError(api('PUT', '/api/offline/pages/x', { json: {} }));
    expect(sent).toHaveLength(0);
    await expect(api('GET', '/api/auth/me')).resolves.toMatchObject({ csrfToken: 'csrf' });

    await expect(unlockDevice('000000')).rejects.toThrow('PIN 不正確，還可以再試 4 次。');
    expect(lockSnapshot().locked).toBe(true);
    expect(unlocked).not.toHaveBeenCalled();
    await unlockDevice(PIN);
    expect(lockSnapshot()).toMatchObject({ locked: false, offline: false });
    expect(unlocked).toHaveBeenCalledTimes(1);
    await expect(api('GET', '/api/pages/tree')).resolves.toEqual({ ok: true });
    expect(sent.at(-1)).toMatchObject({ unlock: 'token-2' });
  });

  it('unlocks without a connection from its own record, for what is on the device only', async () => {
    bind(300);
    await remembered();
    lockDevice();
    server.reachable = false; server.token = null;
    await expect(unlockDevice('000000')).rejects.toThrow('PIN 不正確，離線時還可以再試 4 次。');
    await unlockDevice(PIN);
    expect(lockSnapshot()).toEqual({ bound: true, locked: false, lockAfter: 300, offline: true });
    // Nothing reaches the server without its token: reads fall back to what is downloaded, like any unreachable server.
    expect(deviceGateClosed()).toBe(true);
    sent.length = 0;
    await lockedError(api('GET', '/api/pages/tree'));
    expect(sent).toHaveLength(0);
    // The connection is back: the same PIN gets the server's unlock, without asking again.
    server.reachable = true;
    await resumeOnline();
    expect(lockSnapshot()).toMatchObject({ locked: false, offline: false });
    expect(requests('/api/auth/devices/unlock').at(-1)?.body).toEqual({ pin: PIN });
    await expect(api('GET', '/api/pages/tree')).resolves.toEqual({ ok: true });
  });

  it('stops offline guessing after five wrong PINs until the server is reached', async () => {
    bind(300);
    await remembered();
    lockDevice();
    server.reachable = false;
    for (let left = 4; left >= 1; left--) await expect(unlockDevice('000000')).rejects.toThrow(`離線時還可以再試 ${left} 次`);
    await expect(unlockDevice('000000')).rejects.toThrow('離線時 PIN 已連續輸入錯誤 5 次，請連線後再解鎖。');
    await expect(unlockDevice(PIN)).rejects.toThrow('請連線後再解鎖');
    expect(lockSnapshot().locked).toBe(true);
    server.reachable = true;
    await unlockDevice(PIN);
    expect(lockSnapshot().locked).toBe(false);
    await vi.waitFor(() => expect(JSON.parse(localStorage.getItem('notes:device-lock')!)).toMatchObject({ failures: 0 }));
  }, 15_000);

  it('cannot be unlocked offline on a browser that never entered the PIN with a connection', async () => {
    applyServerState(USER, { lockAfter: 600, open: false });
    expect(lockSnapshot()).toEqual({ bound: true, locked: true, lockAfter: 600, offline: false });
    server.reachable = false;
    await expect(unlockDevice(PIN)).rejects.toThrow('需要連線才能解鎖此裝置。');
    server.reachable = true;
    await unlockDevice(PIN);
    expect(lockSnapshot().locked).toBe(false);
  });

  it('follows what the server says about the session', () => {
    bind(300);
    // The idle limit was changed.
    applyServerState(USER, { lockAfter: 3600, open: true });
    expect(lockSnapshot()).toMatchObject({ locked: false, lockAfter: 3600 });
    // The server let the unlock lapse: the token this browser holds is worth nothing.
    applyServerState(USER, { lockAfter: 3600, open: false });
    expect(lockSnapshot()).toMatchObject({ bound: true, locked: true });
    expect(localStorage.getItem('notes:device-unlock')).toBeNull();
    // No longer a bound device (unbound here or from elsewhere), or somebody else's record.
    applyServerState(USER, undefined);
    expect(lockSnapshot()).toEqual({ bound: false, locked: false, lockAfter: 0, offline: false });
    expect(localStorage.getItem('notes:device-lock')).toBeNull();
    bind(300);
    applyLocalUser('someone-else');
    expect(lockSnapshot().bound).toBe(false);
  });

  it('locks when the server refuses the token, when idle, and together with the other tabs', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date', 'setInterval', 'clearInterval'] });
    const stop = watchDeviceLock();
    try {
      bind(300);
      // The server locked the device meanwhile (another tab did, or its own limit ran out).
      server.token = null;
      await lockedError(api('GET', '/api/pages/tree'));
      expect(lockSnapshot().locked).toBe(true);
      expect(DEVICE_LOCKED_EVENT).toBe('notes:device-locked');

      // Idle for the limit: this browser locks itself and tells the server.
      await unlockDevice(PIN);
      sent.length = 0;
      vi.advanceTimersByTime(4 * MINUTE);
      expect(lockSnapshot().locked).toBe(false);
      window.dispatchEvent(new Event('keydown'));
      vi.advanceTimersByTime(4 * MINUTE);
      expect(lockSnapshot().locked).toBe(false);
      // Somebody is here: the server is told, so it does not let the unlock lapse.
      expect(requests('/api/auth/devices/active').length).toBeGreaterThan(0);
      vi.advanceTimersByTime(2 * MINUTE);
      expect(lockSnapshot().locked).toBe(true);
      expect(requests('/api/auth/devices/lock')).toHaveLength(1);

      // Another tab entered the PIN (timed limit): this one is unlocked with it. Another tab locked: so is this one.
      const unlocked = vi.fn();
      onDeviceUnlocked(unlocked);
      window.dispatchEvent(new StorageEvent('storage', { key: 'notes:device-unlock', newValue: 'token-from-other-tab' }));
      expect(lockSnapshot().locked).toBe(false);
      expect(unlocked).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new StorageEvent('storage', { key: 'notes:device-lock-signal', newValue: String(Date.now()) }));
      expect(lockSnapshot().locked).toBe(true);
    } finally { stop(); }
  });

  it('keeps asking the server to lock until it has, and locks it again if an unlock arrives after the device locked', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date', 'setInterval', 'clearInterval'] });
    const stop = watchDeviceLock();
    try {
      // Requests settle on real time; only the clock and the watch's interval are the test's.
      const settled = () => new Promise(resolve => setTimeout(resolve, 20));
      bind(300);
      // Locked while the server cannot be reached: the request is lost, the server would stay unlocked.
      server.reachable = false;
      lockDevice();
      await settled();
      expect(requests('/api/auth/devices/lock')).toHaveLength(1);
      expect(server.token).toBe('token-1');
      // It is sent again when the server may be reachable, until it is confirmed; then no more.
      server.reachable = true;
      vi.advanceTimersByTime(5_000);
      await settled();
      expect(requests('/api/auth/devices/lock')).toHaveLength(2);
      expect(server.token).toBeNull();
      vi.advanceTimersByTime(30_000);
      window.dispatchEvent(new Event('online'));
      await settled();
      expect(requests('/api/auth/devices/lock')).toHaveLength(2);
      // The hash for the offline check was written after binding.
      for (let i = 0; i < 100 && !localStorage.getItem('notes:device-lock')?.includes('"hash"'); i++) await settled();

      // Unlocked offline; back online the server's unlock is asked for, and the user locks before the answer comes.
      server.reachable = false;
      await unlockDevice(PIN);
      expect(lockSnapshot()).toMatchObject({ locked: false, offline: true });
      server.reachable = true;
      const resumed = resumeOnline();
      lockDevice();
      await resumed;
      await settled();
      expect(lockSnapshot().locked).toBe(true);
      // The server did unlock for that answer; it is locked again, so the cookie alone opens nothing.
      expect(requests('/api/auth/devices/unlock').at(-1)?.body).toEqual({ pin: PIN });
      expect(requests('/api/auth/devices/lock').length).toBeGreaterThan(2);
      expect(server.token).toBeNull();
    } finally { stop(); }
  });

  it('keeps a lock and the unlock after it in order, and sends the lock that was asked for while another was on its way', async () => {
    const settled = () => new Promise(resolve => setTimeout(resolve, 20));
    bind(300);
    // The request to lock is slow. It names the unlock it is locking.
    let release!: () => void;
    server.holdLock = new Promise<void>(resolve => { release = resolve; });
    lockDevice();
    await settled();
    expect(requests('/api/auth/devices/lock')).toEqual([expect.objectContaining({ unlock: 'token-1' })]);
    // The PIN is entered before it has arrived: the unlock waits, so the server gets them in the order they happened
    // and the lock cannot close the unlock that follows it.
    const unlocking = unlockDevice(PIN);
    await settled();
    expect(requests('/api/auth/devices/unlock')).toHaveLength(0);
    expect(lockSnapshot().locked).toBe(true);
    release(); server.holdLock = null;
    await unlocking;
    expect(sent.filter(request => request.path.startsWith('/api/auth/devices/')).map(request => request.path)).toEqual(['/api/auth/devices/lock', '/api/auth/devices/unlock']);
    expect(lockSnapshot().locked).toBe(false);
    expect(server.token).toBe('token-2');
    await expect(api('GET', '/api/pages/tree')).resolves.toEqual({ ok: true });

    // Locked, unlocked by another tab, locked again, all while the first request to lock is still on its way: its
    // answer is about the first lock, so the second one is sent after it and the server ends up locked.
    const stop = watchDeviceLock();
    try {
      setLocalLockAfter(600);
      server.holdLock = new Promise<void>(resolve => { release = resolve; });
      lockDevice();
      await settled();
      server.token = 'token-3'; // what the other tab's unlock gave
      window.dispatchEvent(new StorageEvent('storage', { key: 'notes:device-unlock', newValue: 'token-3' }));
      expect(lockSnapshot().locked).toBe(false);
      lockDevice();
      expect(lockSnapshot().locked).toBe(true);
      release(); server.holdLock = null;
      await settled(); await settled();
      const locks = requests('/api/auth/devices/lock');
      expect(locks.slice(-2).map(request => request.unlock)).toEqual(['token-2', 'token-3']);
      expect(server.token).toBeNull();
    } finally { stop(); }
  });

  it('gets the server locked when this tab holds a token from before another tab unlocked again', async () => {
    const settled = () => new Promise(resolve => setTimeout(resolve, 20));
    const stop = watchDeviceLock();
    try {
      bind(600);
      // The server let the unlock lapse and another tab entered the PIN since. A tab that is NOT locked takes the new
      // token as well, so what it later locks is the current unlock.
      server.token = 'token-of-the-other-tab';
      localStorage.setItem('notes:device-unlock', server.token);
      window.dispatchEvent(new StorageEvent('storage', { key: 'notes:device-unlock', newValue: server.token }));
      expect(lockSnapshot().locked).toBe(false);
      await expect(api('GET', '/api/pages/tree')).resolves.toEqual({ ok: true });
      expect(sent.at(-1)).toMatchObject({ unlock: 'token-of-the-other-tab' });

      // It did not hear of a still newer one (the other tab keeps none in storage with "every time"): the lock it
      // sends names an unlock that is gone, the server says it is not locked, and the lock is sent again without one.
      server.token = 'token-nobody-told-this-tab';
      lockDevice();
      await settled(); await settled();
      expect(requests('/api/auth/devices/lock').map(request => request.unlock)).toEqual(['token-of-the-other-tab', null]);
      expect(server.token).toBeNull();
      await settled();
      expect(requests('/api/auth/devices/lock')).toHaveLength(2);

      // Another tab locked while this one holds the server's current token: this tab asks the server to lock too.
      await unlockDevice(PIN);
      const held = server.token;
      sent.length = 0;
      window.dispatchEvent(new StorageEvent('storage', { key: 'notes:device-lock-signal', newValue: String(Date.now()) }));
      expect(lockSnapshot().locked).toBe(true);
      await settled();
      expect(requests('/api/auth/devices/lock').map(request => request.unlock)).toEqual([held]);
      expect(server.token).toBeNull();
    } finally { stop(); }
  });

  it('learns from another tab that this browser was bound, or is no longer', async () => {
    const stop = watchDeviceLock();
    try {
      // What the binding tab wrote: its record, and with a timed limit its token.
      const written = (lockAfter: number, token: string | null) => {
        localStorage.setItem('notes:device-lock', JSON.stringify({ userId: USER, lockAfter, failures: 0 }));
        if (token) localStorage.setItem('notes:device-unlock', token); else localStorage.removeItem('notes:device-unlock');
        window.dispatchEvent(new StorageEvent('storage', { key: 'notes:device-lock', newValue: localStorage.getItem('notes:device-lock') }));
      };
      server.token = 'token-of-the-binding-tab';
      written(600, server.token);
      expect(lockSnapshot()).toEqual({ bound: true, locked: false, lockAfter: 600, offline: false });
      await expect(api('GET', '/api/pages/tree')).resolves.toEqual({ ok: true });
      expect(sent.at(-1)).toMatchObject({ unlock: 'token-of-the-binding-tab' });
      // Unbound in the other tab.
      localStorage.removeItem('notes:device-lock');
      window.dispatchEvent(new StorageEvent('storage', { key: 'notes:device-lock', newValue: null }));
      expect(lockSnapshot().bound).toBe(false);
      // Bound with "every time": the other tab's unlock is not shared, this one asks for the PIN.
      written(0, null);
      expect(lockSnapshot()).toEqual({ bound: true, locked: true, lockAfter: 0, offline: false });
    } finally { stop(); }
  });
});
