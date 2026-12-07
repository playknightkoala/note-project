import { timingSafeEqual } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { AppEnv } from '../app.ts';
import { AppError } from '../../shared/errors.ts';
import { setSessionCookie } from './cookie.ts';
import { SESSION_COOKIE, deviceOpen, loadSession, recordDeviceUse, sessionConfirmed, slideUnlock, unlockTokenMatches } from './session.ts';
import type { AuthContext } from './session.ts';

/**
 * Client IP for rate limiting. Behind a trusted proxy: the configured CLIENT_IP_HEADER, otherwise the LAST
 * X-Forwarded-For hop. Earlier hops are whatever the client sent, so they must never be used as the key.
 */
export function clientIp(c: Context<AppEnv>): string {
  const { config } = c.get('deps');
  if (config.trustProxy) {
    const named = config.clientIpHeader ? c.req.header(config.clientIpHeader)?.trim() : undefined;
    if (named) return named.slice(0, 64);
    const forwarded = c.req.header('x-forwarded-for')?.split(',').map(hop => hop.trim()).filter(Boolean).at(-1);
    if (forwarded) return forwarded.slice(0, 64);
  }
  try { return getConnInfo(c).remote.address ?? 'unknown'; } catch { return 'unknown'; }
}

/** The host this server believes it is serving (behind a trusted proxy: the forwarded host), for the Origin check. */
export function requestHost(c: Context<AppEnv>): string | null {
  const { config } = c.get('deps');
  const forwarded = config.trustProxy ? c.req.header('x-forwarded-host')?.split(',')[0]?.trim() : undefined;
  return (forwarded || c.req.header('host') || new URL(c.req.url).host || null)?.toLowerCase() ?? null;
}

/**
 * Same-origin check for mutations. The Origin header must name the configured PUBLIC_ORIGIN or the host this request
 * arrived on; the scheme is deliberately ignored so a TLS-terminating proxy that does not forward the protocol
 * cannot break every write (an attacker's page still fails: its host differs).
 */
export function originAllowed(c: Context<AppEnv>, origin: string): boolean {
  const { config } = c.get('deps');
  let parsed: URL;
  try { parsed = new URL(origin); } catch { return false; }
  if (config.publicOrigin && origin.toLowerCase() === config.publicOrigin.toLowerCase()) return true;
  const host = requestHost(c);
  return host !== null && parsed.host.toLowerCase() === host;
}

/** The session behind the cookie, whether or not its device is locked. */
function loadAuth(c: Context<AppEnv>): AuthContext {
  const deps = c.get('deps');
  const token = getCookie(c, SESSION_COOKIE);
  const auth = loadSession(deps.db, token, (deps.now ?? Date.now)());
  if (!auth) throw new AppError('unauthorized');
  if (auth.user.disabled_at !== null) throw new AppError('account_disabled');
  c.set('auth', auth);
  if (auth.session.device_id !== null) recordDeviceUse(deps.db, auth.session.device_id, { ip: clientIp(c), userAgent: c.req.header('user-agent') }, (deps.now ?? Date.now)());
  // Browsers cap a cookie's life: a bound device's cookie is sent again whenever its expiry slides (hourly at most),
  // so it only runs out on a device that stayed unused for as long as the server would keep it. Never on a file:
  // those responses may be kept by the browser and by the offline cache, and a credential does not belong in them.
  if (auth.slid && auth.session.bound_at !== null && token && !c.req.path.startsWith('/api/files/')) setSessionCookie(c, token, 'bound');
  return auth;
}

/**
 * A bound device must be unlocked with its PIN. The cookie alone, which is what a copy taken off the device has, is
 * not enough: the request also carries the unlock token the browser got for the PIN (`X-Device-Unlock`), and each
 * such request keeps the device unlocked for another idle limit. A file is read by the browser itself (an image in a
 * page), which cannot add a header: for those the device only has to be unlocked.
 */
function assertUnlocked(c: Context<AppEnv>, auth: AuthContext): void {
  if (auth.session.pin_hash === null) return;
  const deps = c.get('deps'), now = deps.now();
  const reading = (c.req.method === 'GET' || c.req.method === 'HEAD') && c.req.path.startsWith('/api/files/');
  if (!deviceOpen(auth.session, now) || (!reading && !unlockTokenMatches(auth.session, c.req.header('x-device-unlock')))) throw new AppError('device_locked');
  if (!reading) slideUnlock(deps.db, auth.session, now);
}

/** Signed in, and when the session is a bound device, unlocked. Everything behind login uses this. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  assertUnlocked(c, loadAuth(c));
  await next();
};

/**
 * Signed in, locked or not: only for what a locked device needs in order to be unlocked or left (who is signed in,
 * entering the PIN, locking, signing out).
 */
export const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  loadAuth(c);
  await next();
};

/**
 * The session as it is now, for a request that was authenticated when it started and has waited since (for its body,
 * or for a password hash). A session that was revoked meanwhile, or an account disabled meanwhile, ends the request
 * here. Does nothing on routes that run without a session.
 */
export function refreshAuth(c: Context<AppEnv>): AuthContext | undefined {
  const before = c.get('auth');
  if (!before) return undefined;
  const deps = c.get('deps');
  const auth = loadSession(deps.db, getCookie(c, SESSION_COOKIE), deps.now());
  if (!auth || auth.session.id !== before.session.id) throw new AppError('unauthorized');
  if (auth.user.disabled_at !== null) throw new AppError('account_disabled');
  c.set('auth', auth);
  return auth;
}

export const assertAdmin = (c: Context<AppEnv>): void => { if (c.get('auth')?.user.role !== 'admin') throw new AppError('forbidden'); };
/**
 * For actions a copied session cookie must not be enough for: the password has to have been entered on this session
 * within the last ten minutes (at sign-in or through POST /api/auth/confirm). The client answers the refusal by
 * asking for the password and trying again.
 */
export const assertConfirmed = (c: Context<AppEnv>): void => {
  const auth = c.get('auth');
  if (!auth || !sessionConfirmed(auth.session, c.get('deps').now())) throw new AppError('reauth_required');
};
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  assertAdmin(c);
  await next();
};

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

function assertSameOrigin(c: Context<AppEnv>): void {
  const origin = c.req.header('origin');
  if (origin === 'null') throw new AppError('csrf');
  if (origin && !originAllowed(c, origin)) throw new AppError('csrf', '請求來源與網站不符；若網站在反向代理後面，請設定 NOTES_PUBLIC_ORIGIN。');
}

/**
 * For the endpoints that run before a session exists (login, register): a cross-site page must not be able to sign
 * the visitor into an account of the attacker's choosing.
 */
export const requireSameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!SAFE_METHODS.includes(c.req.method)) assertSameOrigin(c);
  await next();
};

/** Every state-changing request must carry the session's CSRF token and, when present, a same-origin Origin header. */
export const requireCsrf: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (SAFE_METHODS.includes(c.req.method)) { await next(); return; }
  assertSameOrigin(c);
  const auth = c.get('auth');
  const header = c.req.header('x-csrf-token') ?? '';
  if (!auth || header.length !== auth.session.csrf_token.length || !timingSafeEqual(Buffer.from(header), Buffer.from(auth.session.csrf_token))) throw new AppError('csrf');
  await next();
};
