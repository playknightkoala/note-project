import type { ErrorBody, ErrorCode } from '@shared/errors';
import { errorMessages } from '@shared/errors';
import { connectionState, recordConnectionResult } from '../offline/connection.ts';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: ErrorCode, message: string, readonly details?: Record<string, unknown>) { super(message); }
}

let csrfToken: string | null = null;
export const setCsrfToken = (token: string | null): void => { csrfToken = token; };
export const getCsrfToken = (): string | null => csrfToken;

export const AUTH_LOST_EVENT = 'notes:auth-lost';

/**
 * A bound device sends the unlock token it got for its PIN with every request (see lock/deviceLock.ts, which sets
 * this). While it has none, nothing is sent at all except what the lock itself needs: the request would only be
 * refused, and a refusal must not be mistaken for an answer about the thing asked for.
 */
let deviceBound = false;
let unlockToken: string | null = null;
export const setDeviceGate = (bound: boolean, token: string | null): void => { deviceBound = bound; unlockToken = bound ? token : null; };
/** The server would refuse this device's requests: it is locked, or unlocked only from its own record. */
export const deviceGateClosed = (): boolean => deviceBound && unlockToken === null;
/** The server refused the unlock token (it locked the device, or the token is an old one). */
export const DEVICE_LOCKED_EVENT = 'notes:device-locked';
const LOCK_FREE = ['/api/auth/me', '/api/auth/status', '/api/auth/login', '/api/auth/register', '/api/auth/logout', '/api/auth/devices/unlock', '/api/auth/devices/lock'];
/** Reported with status 0, like an unreachable server: what is downloaded is used meanwhile, and nothing is given up. */
const deviceLocked = (message = errorMessages.device_locked) => new ApiError(0, 'device_locked', message);

interface RequestOptions { json?: unknown; form?: FormData; signal?: AbortSignal; keepalive?: boolean; headers?: Record<string, string>; cache?: RequestCache }

const NETWORK_ERROR = '無法連線到伺服器，請檢查網路。';
const WEAK_CONNECTION = '連線不穩，請等連線穩定後再試。';

const CONTENT_PATH = /^\/api\/pages\/[^/]+\/content$/;
function requestTimeout(method: string, path: string): number | undefined {
  if (method === 'GET') return path.startsWith('/api/offline/') ? 20_000 : 3_000;
  if (path === '/api/files') return 120_000;
  // The lock screen must not wait on a connection that hangs: without an answer the device's own record decides.
  // Nor may a request to lock hang: it is sent again until the server has answered (lock/deviceLock.ts).
  if (path === '/api/auth/devices/unlock' || path === '/api/auth/devices/lock') return 5_000;
  if (path.startsWith('/api/offline/')) return 15_000;
  // Saving a page's text directly (there is no copy of the page on this device to save into). It must end: the page,
  // when it is opened again, is not read until this save has (pageClosing in api/pages.ts). It is given longer than
  // the others because it cannot simply be repeated: had it arrived after all, the repeat is answered as a conflict.
  if (method === 'PUT' && CONTENT_PATH.test(path)) return 30_000;
  return undefined;
}

/**
 * Whether the browser is still signed in, asked with the cookie it holds now. The server re-issues the session cookie
 * when a device is bound or unbound and when the password is changed; a request that left with the cookie from just
 * before gets a 401 that says nothing about the session.
 */
async function sessionStands(): Promise<boolean> {
  const ask = async (): Promise<number> => {
    // Never waited for longer than a request of its own would be: whatever asked is waiting behind this.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3_000);
    try {
      const response = await fetch('/api/auth/me', { headers: { accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
      void response.body?.cancel().catch(() => {});
      return response.status;
    } finally { clearTimeout(timer); }
  };
  try {
    const status = await ask();
    if (status !== 401) return status === 200;
    // The answer that carries the new cookie may still be on its way to the browser (it went to another tab): one
    // more look, a moment later, before the browser is taken to be signed out.
    await new Promise(resolve => setTimeout(resolve, REISSUE_WAIT_MS));
    return await ask() === 200;
  } catch { return false; }
}
const REISSUE_WAIT_MS = 400;

/** Same-origin JSON client: cookies for auth, CSRF header on mutations, typed errors, 401 → global event. */
export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, options: RequestOptions = {}): Promise<T> {
  const publicRequest = path.startsWith('/api/public/');
  if (!publicRequest && !['/api/auth/me', '/api/auth/status', '/api/auth/login', '/api/auth/register', '/api/auth/devices/unlock', '/api/auth/devices/lock'].includes(path) && connectionState() === 'unstable') {
    throw new ApiError(0, 'internal', WEAK_CONNECTION);
  }
  if (!publicRequest && deviceGateClosed() && !LOCK_FREE.includes(path)) throw deviceLocked();
  const headers: Record<string, string> = { accept: 'application/json', ...(options.headers ?? {}) };
  if (!publicRequest && unlockToken) headers['x-device-unlock'] = unlockToken;
  if (options.json !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;
  const init: RequestInit = { method, headers, credentials: 'same-origin' };
  if (options.json !== undefined) init.body = JSON.stringify(options.json);
  else if (options.form) init.body = options.form;
  if (options.keepalive) init.keepalive = true;
  if (options.cache) init.cache = options.cache;
  const timeout = requestTimeout(method, path);
  const controller = timeout === undefined ? undefined : new AbortController();
  let timer = controller && setTimeout(() => controller.abort(), timeout);
  const cancel = () => controller?.abort(options.signal?.reason);
  if (options.signal?.aborted) cancel();
  else if (controller) options.signal?.addEventListener('abort', cancel, { once: true });
  if (controller || options.signal) init.signal = controller?.signal ?? options.signal;
  let response: Response;
  let text: string;
  try {
    response = await fetch(path, init);
    if (response.status === 401 && path !== '/api/auth/login' && !publicRequest) {
      // Refused before anything was done, so it can be sent again: once, and only when the browser turns out to be
      // signed in after all. A second 401 is the real thing.
      // The time allowed is for one request: asking in between does not count, and the second try gets its own.
      clearTimeout(timer);
      // Asking who is signed in is its own second look, a moment later like the other one, and only for a browser
      // that was signed in: a visitor who is not gets the answer at once.
      const again = path === '/api/auth/me'
        ? csrfToken !== null && await new Promise<boolean>(resolve => setTimeout(() => resolve(true), REISSUE_WAIT_MS))
        : await sessionStands();
      if (again) {
        void response.body?.cancel().catch(() => {});
        if (controller) timer = setTimeout(() => controller.abort(), timeout);
        response = await fetch(path, init);
      }
      if (response.status === 401) window.dispatchEvent(new Event(AUTH_LOST_EVENT));
    }
    // A slow or interrupted error body must not turn a known denial into a cache hit.
    text = response.status === 204 ? '' : await response.text().catch(error => {
      if (response.status >= 400 && response.status < 500) return '';
      throw error;
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (!publicRequest) recordConnectionResult(false);
    const timeout = controller?.signal.aborted === true;
    throw new ApiError(0, 'internal', timeout ? WEAK_CONNECTION : NETWORK_ERROR, { timeout });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', cancel);
  }
  if (!publicRequest && !options.signal?.aborted) {
    if (response.status < 500) recordConnectionResult(true);
    else if ([502, 503, 504].includes(response.status)) recordConnectionResult(false);
  }
  if (response.status === 204) return undefined as T;
  let body: unknown = null;
  if (text) { try { body = JSON.parse(text); } catch { body = null; } }
  if (!response.ok) {
    const error = (body as ErrorBody | null)?.error;
    if (response.status === 423 && error?.code === 'device_locked') {
      window.dispatchEvent(new Event(DEVICE_LOCKED_EVENT));
      throw deviceLocked(error.message);
    }
    throw new ApiError(response.status, error?.code ?? 'internal', error?.message ?? errorMessages.internal, error?.details);
  }
  return body as T;
}

export const isApiError = (error: unknown, status?: number): error is ApiError => error instanceof ApiError && (status === undefined || error.status === status);
export const errorText = (error: unknown): string => error instanceof Error ? error.message : errorMessages.internal;
