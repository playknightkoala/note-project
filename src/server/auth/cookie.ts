import type { Context } from 'hono';
import { setCookie } from 'hono/cookie';
import type { AppEnv } from '../app.ts';
import { ABSOLUTE_TTL_MS, BOUND_IDLE_TTL_MS, SESSION_COOKIE } from './session.ts';

/** Whether this request arrived over HTTPS as far as the server can tell (or COOKIE_SECURE says so outright). */
export function cookieSecure(c: Context<AppEnv>): boolean {
  const { config } = c.get('deps');
  if (config.cookieSecure !== 'auto') return config.cookieSecure;
  return config.trustProxy ? c.req.header('x-forwarded-proto') === 'https' : new URL(c.req.url).protocol === 'https:';
}

/**
 * Sends the session cookie. An ordinary one outlives the 30-day idle window so a sliding session is not cut short by
 * the browser; the DB decides. A bound device's cookie lasts as long as browsers allow (400 days) and is always
 * `Secure`: a device is only ever bound over HTTPS, and its token must never travel in the clear.
 */
export function setSessionCookie(c: Context<AppEnv>, token: string, kind: 'session' | 'bound' = 'session'): void {
  const bound = kind === 'bound';
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'Lax', path: '/', secure: bound || cookieSecure(c),
    maxAge: Math.floor((bound ? BOUND_IDLE_TTL_MS : ABSOLUTE_TTL_MS) / 1000),
  });
}
