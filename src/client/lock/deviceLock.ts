// The PIN lock of a bound device, as this browser sees it.
//
// The server decides whether the device is unlocked: for the right PIN it hands out an unlock token, and refuses every
// request of a bound device that does not carry it. This module holds that token, locks when the user has been idle
// (the server cannot see input, only requests), and shows the app's own state to the lock screen.
//
// So that the PIN also works without a connection, the browser keeps a slow hash of it. That hash only opens what is
// already downloaded to this device: the server still wants the PIN itself. Whoever copies this browser's whole
// profile gets the hash and can try all million PINs against it; the lock stops somebody at the unlocked device and
// somebody who only has the cookie, and that is all it claims.
import { MAX_PIN_FAILURES, idleLimitSeconds } from '@shared/api';
import type { DeviceUnlockDto, SessionDto } from '@shared/api';
import { DEVICE_LOCKED_EVENT, api, isApiError, setDeviceGate } from '../api/client.ts';
import { CONNECTION_EVENT } from '../offline/connection.ts';

const CONFIG_KEY = 'notes:device-lock';
/** Kept only when the idle limit is a length of time: reopening the site within it must not ask again. */
const TOKEN_KEY = 'notes:device-unlock';
/** When the user last did something, in any tab. */
const ACTIVITY_KEY = 'notes:device-activity';
/** Written when a tab locks, so the others lock with it. */
const SIGNAL_KEY = 'notes:device-lock-signal';
const PBKDF2_ITERATIONS = 600_000;
const ACTIVITY_WRITE_MS = 5_000;
const KEEPALIVE_MS = 60_000;

interface StoredLock {
  userId: string; lockAfter: number;
  /** The offline check: PBKDF2-SHA-256 of the PIN. Absent until the PIN was entered here with a connection. */
  salt?: string; iterations?: number; hash?: string;
  /** Wrong PINs in a row entered without a connection. */
  failures: number;
}
export interface LockSnapshot {
  /** This browser is a bound device of the signed-in account. */
  bound: boolean;
  locked: boolean;
  lockAfter: number;
  /** Unlocked from this device's own record: only what is downloaded here can be used until the server is reached. */
  offline: boolean;
}

const store = {
  get(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } },
  set(key: string, value: string): void { try { localStorage.setItem(key, value); } catch { /* private mode: the lock then lasts for this page only */ } },
  remove(key: string): void { try { localStorage.removeItem(key); } catch { /* nothing to remove */ } },
};
function readConfig(): StoredLock | null {
  try {
    const value = JSON.parse(store.get(CONFIG_KEY) ?? 'null') as StoredLock | null;
    return value && typeof value.userId === 'string' && typeof value.lockAfter === 'number' ? { ...value, failures: Number(value.failures) || 0 } : null;
  } catch { return null; }
}

let config: StoredLock | null = null;
let token: string | null = null;
let locked = false;
let offline = false;
/** Only while unlocked without the server: needed to unlock with the server once it can be reached. Never stored. */
let pinMemo: string | null = null;
let lastInput = 0;
let lastActivityWrite = 0;
let lastKeepalive = 0;
let resuming: Promise<void> | undefined;
/**
 * This browser locked, and the server has not confirmed that it did too. Until it has, a file could still be read
 * with the cookie alone, so the request is repeated whenever the server may be reachable.
 */
let lockOwed = false;
/** The request to lock that is under way. An unlock waits for it, so the server sees them in the order they happened. */
let lockRequest: Promise<void> | null = null;
/** Counts every lock and unlock: an answer to a request from before the latest one says nothing about now. */
let lockEpoch = 0;
/** The token this browser held when it locked: the server is told to close that unlock, not a later one. */
let owedToken: string | null = null;
let snapshot: LockSnapshot = { bound: false, locked: false, lockAfter: 0, offline: false };
const listeners = new Set<() => void>();
const unlockListeners = new Set<() => void>();

function publish(): void {
  setDeviceGate(config !== null, token);
  const next: LockSnapshot = { bound: config !== null, locked: config !== null && locked, lockAfter: config?.lockAfter ?? 0, offline: config !== null && !locked && offline };
  if (next.bound === snapshot.bound && next.locked === snapshot.locked && next.lockAfter === snapshot.lockAfter && next.offline === snapshot.offline) return;
  snapshot = next;
  for (const listener of [...listeners]) listener();
}
const persistConfig = (): void => { if (config) store.set(CONFIG_KEY, JSON.stringify(config)); else store.remove(CONFIG_KEY); };
const persistToken = (): void => { if (token && config && config.lockAfter > 0) store.set(TOKEN_KEY, token); else store.remove(TOKEN_KEY); };
const lastActivity = (): number => Math.max(lastInput, Number(store.get(ACTIVITY_KEY)) || 0);
const isIdle = (): boolean => config !== null && Date.now() - lastActivity() > idleLimitSeconds(config.lockAfter) * 1000;
function touch(): void {
  lastInput = Date.now(); lastActivityWrite = lastInput;
  store.set(ACTIVITY_KEY, String(lastInput));
}

function sendLock(): void {
  if (!lockOwed || lockRequest || !config || !locked) return;
  const epoch = lockEpoch, held = owedToken;
  let again = false;
  lockRequest = api<{ locked: boolean }>('POST', '/api/auth/devices/lock', held ? { headers: { 'x-device-unlock': held } } : {}).then(result => {
    if (epoch !== lockEpoch) return;
    // The unlock this browser named is not the server's current one (another tab unlocked since, and this one did
    // not hear of it). Every tab of this browser is locked now, so whatever unlock there is has to go.
    if (held !== null && result?.locked === false) { owedToken = null; again = true; return; }
    lockOwed = false;
  }, error => {
    // Not reached: it stays owed. Refused: there is no such session any more, or no way to ask again.
    if (epoch === lockEpoch && (!isApiError(error) || (error.status !== 0 && error.status < 500))) lockOwed = false;
  }).finally(() => {
    lockRequest = null;
    // The device locked again while this was under way: that one was not sent, so it is now.
    if (epoch !== lockEpoch || again) sendLock();
  });
}
/** A lock that is being sent reaches the server before the unlock that follows it. Never rejects. */
const lockSettled = (): Promise<void> => lockRequest ?? Promise.resolve();

export const lockSnapshot = (): LockSnapshot => snapshot;
export function subscribeLock(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** Called each time the device goes from locked to unlocked: what was refused meanwhile should be asked for again. */
export function onDeviceUnlocked(listener: () => void): () => void { unlockListeners.add(listener); return () => { unlockListeners.delete(listener); }; }

/** What this browser remembers from before the page was loaded. With "every time" there is no token, so it starts locked. */
export function restoreDeviceLock(): void {
  config = readConfig();
  token = config && config.lockAfter > 0 ? store.get(TOKEN_KEY) : null;
  offline = false; pinMemo = null;
  locked = config !== null && (token === null || isIdle());
  if (locked) { token = null; store.remove(TOKEN_KEY); }
  publish();
}

// ---- The offline check ----
const encode = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const decode = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text), char => char.charCodeAt(0));
async function derive(pin: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return encode(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256)));
}
/** Stored after the server accepted the PIN, so that the next unlock can happen without it. */
async function rememberPin(pin: string, userId: string): Promise<void> {
  if (!globalThis.crypto?.subtle) return;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(pin, salt, PBKDF2_ITERATIONS);
  if (config?.userId !== userId) return;
  config = { ...config, salt: encode(salt), iterations: PBKDF2_ITERATIONS, hash, failures: 0 };
  persistConfig();
}

function opened(pin: string, result: DeviceUnlockDto): void {
  if (!config) return;
  const wasLocked = locked || offline;
  config = { ...config, lockAfter: result.lockAfter, failures: 0 };
  token = result.unlockToken; pinMemo = null; locked = false; offline = false; lockOwed = false; owedToken = null; lockEpoch++;
  persistConfig(); persistToken(); touch(); lastKeepalive = Date.now();
  publish();
  void rememberPin(pin, config.userId).catch(() => {});
  if (wasLocked) for (const listener of [...unlockListeners]) listener();
}

async function unlockOffline(pin: string): Promise<void> {
  if (!config) return;
  if (!config.hash || !config.salt || !config.iterations || !globalThis.crypto?.subtle) throw new Error('需要連線才能解鎖此裝置。');
  const exhausted = `離線時 PIN 已連續輸入錯誤 ${MAX_PIN_FAILURES} 次，請連線後再解鎖。`;
  if (config.failures >= MAX_PIN_FAILURES) throw new Error(exhausted);
  // The record as it is now: the one written after the last unlock may be replaced while this is being worked out.
  const { userId: owner, salt, iterations, hash } = config;
  const right = await derive(pin, decode(salt), iterations) === hash;
  if (config?.userId !== owner) return;
  if (!right) {
    config = { ...config, failures: config.failures + 1 };
    persistConfig();
    const left = MAX_PIN_FAILURES - config.failures;
    throw new Error(left > 0 ? `PIN 不正確，離線時還可以再試 ${left} 次。` : exhausted);
  }
  config = { ...config, failures: 0 };
  persistConfig();
  // The user is here with the right PIN: the server is asked to unlock as soon as it is reached, not to lock.
  token = null; pinMemo = pin; locked = false; offline = true; lockOwed = false; owedToken = null; lockEpoch++;
  touch();
  publish();
  for (const listener of [...unlockListeners]) listener();
}

/**
 * The PIN from the lock screen. With a connection the server checks it (and counts wrong ones: the fifth unbinds the
 * device); without one this device's own record does, which opens only what is downloaded here.
 */
export async function unlockDevice(pin: string): Promise<void> {
  if (!config) return;
  await lockSettled();
  let result: DeviceUnlockDto;
  try { result = await api<DeviceUnlockDto>('POST', '/api/auth/devices/unlock', { json: { pin } }); } catch (error) {
    // A refusal by the server stands; only not reaching it leaves the decision to this device.
    if (!isApiError(error) || (error.status !== 0 && error.status < 500)) throw error;
    await unlockOffline(pin);
    return;
  }
  opened(pin, result);
}

/** Unlocked without the server and it can be reached again: get the server's unlock with the same PIN. */
export function resumeOnline(): Promise<void> {
  if (!config || locked || token || !pinMemo) return Promise.resolve();
  resuming ??= (async () => {
    const pin = pinMemo!;
    try {
      await lockSettled();
      if (!config || locked || token) return;
      const result = await api<DeviceUnlockDto>('POST', '/api/auth/devices/unlock', { json: { pin } });
      if (config && !locked) opened(pin, result);
      // Locked while the answer was on its way: the server has just unlocked a device that is locked here.
      else if (config) { lockOwed = true; owedToken = null; lockEpoch++; sendLock(); }
    } catch (error) {
      // The server refused what this device accepted: its answer is the one that counts.
      if (isApiError(error) && error.status !== 0 && error.status < 500) lockDevice({ remote: false });
    }
  })().finally(() => { resuming = undefined; });
  return resuming;
}

/** Locks this browser, every tab of it, and (unless the server is the one that said so) the server's side. */
export function lockDevice({ remote = true }: { remote?: boolean } = {}): void {
  if (!config || locked) return;
  const held = token;
  token = null; pinMemo = null; locked = true; offline = false; lockEpoch++;
  store.remove(TOKEN_KEY);
  store.set(SIGNAL_KEY, String(Date.now()));
  publish();
  // Also without a token of its own: an unlock may be on its way to the server (see `resumeOnline`).
  if (remote) { lockOwed = true; owedToken = held; sendLock(); }
}

/** The server refused the token this browser holds: it locked the device, or the token is from before another unlock. */
function refused(): void {
  if (!config) return;
  token = null; store.remove(TOKEN_KEY);
  if (locked) { publish(); return; }
  if (pinMemo) { publish(); void resumeOnline(); return; }
  locked = true; offline = false;
  publish();
}

/** This browser was just bound: it is unlocked, with the PIN that was chosen. */
export function adoptBinding(userId: string, pin: string, result: DeviceUnlockDto): void {
  config = { userId, lockAfter: result.lockAfter, failures: 0 };
  locked = true; // so that `opened` announces the change
  opened(pin, result);
}

export function setLocalLockAfter(lockAfter: number): void {
  if (!config) return;
  config = { ...config, lockAfter };
  persistConfig(); persistToken();
  publish();
}

/** Signed out, unbound, or another account: nothing of the lock stays on this browser. */
export function clearDeviceLock(): void {
  if (!config && !token) return;
  config = null; token = null; pinMemo = null; locked = false; offline = false; lockOwed = false; owedToken = null; lockEpoch++;
  store.remove(CONFIG_KEY); store.remove(TOKEN_KEY);
  publish();
}

/** The account in use without the server's word on it (offline): a record of another account's lock does not apply. */
export function applyLocalUser(userId: string): void {
  if (config && config.userId !== userId) clearDeviceLock();
}

/** What the server says about this session, each time it is asked who is signed in. */
export function applyServerState(userId: string, device: SessionDto['device']): void {
  if (!device) { clearDeviceLock(); return; }
  if (!config || config.userId !== userId) {
    // Bound, but this browser has no record of it (its storage was cleared): the PIN has to be entered with a connection.
    config = { userId, lockAfter: device.lockAfter, failures: 0 };
    token = null; pinMemo = null; locked = true; offline = false;
    store.remove(TOKEN_KEY);
  } else if (config.lockAfter !== device.lockAfter) {
    config = { ...config, lockAfter: device.lockAfter };
    persistToken();
  }
  persistConfig();
  // Unlocked here but not on the server: the token this browser holds is worth nothing any more.
  if (!locked && token && !device.open) { token = null; store.remove(TOKEN_KEY); if (!pinMemo) locked = true; }
  publish();
  if (!locked && !token) void resumeOnline();
}

/**
 * Watches for input, locks when there was none for the idle limit, and keeps the server's side unlocked while the
 * user is here. Mounted with the private interface.
 */
export function watchDeviceLock(): () => void {
  const input = () => {
    if (!config || locked) return;
    lastInput = Date.now();
    if (lastInput - lastActivityWrite >= ACTIVITY_WRITE_MS) { lastActivityWrite = lastInput; store.set(ACTIVITY_KEY, String(lastInput)); }
  };
  const check = () => {
    sendLock();
    if (!config || locked) return;
    if (isIdle()) { lockDevice(); return; }
    // Reading sends nothing by itself: say that somebody is here, or the server would let the unlock lapse.
    const now = Date.now();
    if (token && now - lastInput < KEEPALIVE_MS && now - lastKeepalive >= KEEPALIVE_MS) {
      lastKeepalive = now;
      void api<void>('POST', '/api/auth/devices/active').catch(() => {});
    }
  };
  const stored = (event: StorageEvent) => {
    if (event.key === SIGNAL_KEY && event.newValue) {
      // Another tab locked: so does this one. It asks the server too, with the token IT holds: the other tab's may
      // be an older one, which the server would not take for the current unlock.
      if (config && !locked) {
        const held = token;
        token = null; pinMemo = null; locked = true; offline = false; lockEpoch++;
        publish();
        lockOwed = true; owedToken = held; sendLock();
      }
      return;
    }
    if (event.key === CONFIG_KEY) {
      const next = readConfig();
      if (!next) { config = null; token = null; pinMemo = null; locked = false; offline = false; publish(); return; }
      if (config && next.userId === config.userId) { config = next; publish(); return; }
      // Another tab has just bound this browser: this tab is the same device. With a timed limit it shares that
      // tab's unlock; with "every time" it has to be given the PIN itself.
      config = next; token = next.lockAfter > 0 ? store.get(TOKEN_KEY) : null; pinMemo = null; offline = false; locked = token === null;
      publish();
      return;
    }
    // Another tab entered the PIN: with a timed limit, that unlocks this one too. A tab that is not locked takes the
    // token as well: the one it holds may be from an unlock the server has since let lapse.
    if (event.key === TOKEN_KEY && event.newValue && config && config.lockAfter > 0) {
      const wasLocked = locked || offline;
      token = event.newValue; locked = false; offline = false; pinMemo = null; lockOwed = false; owedToken = null; lockEpoch++;
      publish();
      if (wasLocked) for (const listener of [...unlockListeners]) listener();
    }
  };
  const visible = () => { if (document.visibilityState === 'visible') check(); };
  const reachable = () => { sendLock(); void resumeOnline(); };
  const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
  for (const name of events) window.addEventListener(name, input, { capture: true, passive: true });
  window.addEventListener('storage', stored);
  window.addEventListener(DEVICE_LOCKED_EVENT, refused);
  window.addEventListener(CONNECTION_EVENT, reachable);
  window.addEventListener('online', reachable);
  document.addEventListener('visibilitychange', visible);
  const timer = setInterval(check, 5_000);
  check();
  return () => {
    for (const name of events) window.removeEventListener(name, input, { capture: true });
    window.removeEventListener('storage', stored);
    window.removeEventListener(DEVICE_LOCKED_EVENT, refused);
    window.removeEventListener(CONNECTION_EVENT, reachable);
    window.removeEventListener('online', reachable);
    document.removeEventListener('visibilitychange', visible);
    clearInterval(timer);
  };
}

restoreDeviceLock();
