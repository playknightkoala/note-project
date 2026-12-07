import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db/driver.ts';
import { MAX_BOUND_DEVICES, MAX_PIN_FAILURES, idleLimitSeconds } from '../../shared/api.ts';
import type { UserDto } from '../../shared/api.ts';
import { userAgentKey } from '../../shared/userAgent.ts';

export const SESSION_COOKIE = 'sid';
export const IDLE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const ABSOLUTE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/**
 * A bound device has no absolute limit and this idle limit. It matches the longest life browsers give a cookie
 * (400 days): past it the browser has dropped the cookie anyway, so the row only holds one of the user's five places.
 */
export const BOUND_IDLE_TTL_MS = 400 * 24 * 60 * 60 * 1000;
const SLIDE_INTERVAL_MS = 60 * 60 * 1000;
/** How long a session counts as having just entered the password, from signing in or from confirming it. */
export const CONFIRMED_TTL_MS = 10 * 60 * 1000;
/** A device's use from the same address and browser is noted again at most this often. */
const ACTIVITY_INTERVAL_MS = 10 * 60 * 1000;
/**
 * The server keeps a device unlocked a little longer than the browser does, so that the browser, which sees the
 * user's input, is the one that locks; this is what ends it when the browser is simply closed.
 */
const UNLOCK_MARGIN_MS = 2 * 60 * 1000;
export const unlockWindowMs = (lockAfter: number | null): number => idleLimitSeconds(lockAfter ?? 0) * 1000 + UNLOCK_MARGIN_MS;
/** Addresses and browsers remembered per device, newest first; older ones are dropped. */
export const MAX_DEVICE_ACTIVITY = 20;

export interface UserRow {
  id: string; email: string; username: string | null; display_name: string; password_hash: string;
  role: 'admin' | 'user'; disabled_at: number | null; created_at: number; updated_at: number;
}
export interface SessionRow {
  id: string; user_id: string; csrf_token: string; created_at: number; last_seen_at: number; expires_at: number;
  user_agent: string | null; ip: string | null;
  /** Set while the session is a bound device; `device_id` is what the API calls it (the row id is the token's hash). */
  bound_at: number | null; device_id: string | null; device_name: string | null;
  /** The password was entered on this session (sign-in or confirmation) and counts as fresh until then. */
  confirmed_until: number | null;
  /**
   * A bound device's PIN (scrypt, like a password), its wrong guesses in a row, and its idle limit in seconds.
   * `unlock_token` is what the browser got for the PIN: a second secret next to the cookie, which a copy of the
   * cookie does not include. Null when locked; it lapses at `unlocked_until`.
   */
  pin_hash: string | null; pin_failures: number; lock_after: number | null; unlock_token: string | null; unlocked_until: number | null;
}
export interface DeviceActivityRow { device_id: string; ip: string; agent: string; first_seen_at: number; last_seen_at: number }
export interface RequestMeta { userAgent?: string | undefined; ip?: string | undefined }
export interface AuthContext { user: UserRow; session: SessionRow; /** This request pushed the idle expiry back. */ slid: boolean }

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
const newToken = (): string => randomBytes(32).toString('base64url');
export const userDto = (user: UserRow): UserDto => ({
  id: user.id, email: user.email, username: user.username, displayName: user.display_name, role: user.role, createdAt: user.created_at,
});

/** A new session for somebody who has just proved the password (sign-in, registration): it starts out confirmed. */
export function createSession(db: Db, userId: string, now: number, meta: RequestMeta = {}): { token: string; csrfToken: string } {
  const token = newToken();
  const csrfToken = newToken();
  db.run('INSERT INTO sessions (id, user_id, csrf_token, created_at, last_seen_at, expires_at, user_agent, ip, confirmed_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    hashToken(token), userId, csrfToken, now, now, now + IDLE_TTL_MS, meta.userAgent?.slice(0, 300) ?? null, meta.ip ?? null, now + CONFIRMED_TTL_MS);
  return { token, csrfToken };
}

/** The password was just entered on this session: administrator actions are allowed for the next ten minutes. */
export function confirmSession(db: Db, sessionId: string, now: number): void {
  db.run('UPDATE sessions SET confirmed_until = ? WHERE id = ?', now + CONFIRMED_TTL_MS, sessionId);
}
export const sessionConfirmed = (session: SessionRow, now: number): boolean => session.confirmed_until !== null && session.confirmed_until > now;

/**
 * Resolves a cookie token to its user; slides the idle expiry at most once per hour. Expired or disabled → null.
 * A bound device is held to the 400-day idle limit only; every other session also ends 90 days after sign-in.
 */
export function loadSession(db: Db, token: string | undefined, now: number): AuthContext | null {
  if (!token || token.length > 200) return null;
  const session = db.get<SessionRow>('SELECT * FROM sessions WHERE id = ?', hashToken(token));
  if (!session) return null;
  const bound = session.bound_at !== null;
  if (session.expires_at <= now || (!bound && session.created_at + ABSOLUTE_TTL_MS <= now)) { db.run('DELETE FROM sessions WHERE id = ?', session.id); return null; }
  const user = db.get<UserRow>('SELECT * FROM users WHERE id = ?', session.user_id);
  if (!user) return null;
  let slid = false;
  if (now - session.last_seen_at > SLIDE_INTERVAL_MS) {
    const expiresAt = now + (bound ? BOUND_IDLE_TTL_MS : IDLE_TTL_MS);
    db.run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', now, expiresAt, session.id);
    session.last_seen_at = now; session.expires_at = expiresAt; slid = true;
  }
  return { user, session, slid };
}

export function deleteSession(db: Db, token: string): void { db.run('DELETE FROM sessions WHERE id = ?', hashToken(token)); }
export function deleteUserSessions(db: Db, userId: string, exceptToken?: string): void {
  if (exceptToken) db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', userId, hashToken(exceptToken));
  else db.run('DELETE FROM sessions WHERE user_id = ?', userId);
}
export function sweepSessions(db: Db, now: number): number {
  return db.run('DELETE FROM sessions WHERE expires_at <= ? OR (bound_at IS NULL AND created_at + ? <= ?)', now, ABSOLUTE_TTL_MS, now).changes;
}

/**
 * The bound device a browser is about to lose: signing in again replaces its cookie, and nothing could reach the row
 * afterwards. Without this it would keep one of the five places until it idled out.
 */
export function deleteReplacedDevice(db: Db, token: string | undefined): void {
  if (!token || token.length > 200) return;
  db.run('DELETE FROM sessions WHERE id = ? AND bound_at IS NOT NULL', hashToken(token));
}

export function listBoundSessions(db: Db, userId: string, now: number): SessionRow[] {
  return db.all<SessionRow>('SELECT * FROM sessions WHERE user_id = ? AND bound_at IS NOT NULL AND expires_at > ? ORDER BY bound_at, rowid', userId, now);
}

/**
 * Turns the session into a bound device under a NEW token: whoever else held the old one (it may have leaked while it
 * was a short-lived session) does not get the long-lived one. The CSRF token stays, so the browser's other tabs go on
 * working with the new cookie. Refused when it is bound already or the user's five places are taken.
 */
export function bindSession(db: Db, sessionId: string, name: string, pin: { hash: string; lockAfter: number }, now: number, meta: RequestMeta = {}): { token: string; session: SessionRow } | { refused: 'gone' | 'bound' | 'full' } {
  return db.transaction(() => {
    const current = db.get<SessionRow>('SELECT * FROM sessions WHERE id = ?', sessionId);
    if (!current) return { refused: 'gone' as const };
    if (current.bound_at !== null) return { refused: 'bound' as const };
    if (listBoundSessions(db, current.user_id, now).length >= MAX_BOUND_DEVICES) return { refused: 'full' as const };
    const token = newToken();
    // The address and browser are the ones binding it, not the ones that signed in: later use is compared with them.
    const session: SessionRow = {
      ...current, id: hashToken(token), bound_at: now, device_id: randomUUID(), device_name: name, last_seen_at: now, expires_at: now + BOUND_IDLE_TTL_MS,
      user_agent: meta.userAgent?.slice(0, 300) ?? null, ip: meta.ip ?? null,
      // It starts unlocked: the password and the new PIN were both just entered here.
      pin_hash: pin.hash, pin_failures: 0, lock_after: pin.lockAfter, unlock_token: newToken(), unlocked_until: now + unlockWindowMs(pin.lockAfter),
    };
    db.run(`UPDATE sessions SET id = ?, bound_at = ?, device_id = ?, device_name = ?, last_seen_at = ?, expires_at = ?, user_agent = ?, ip = ?,
      pin_hash = ?, pin_failures = 0, lock_after = ?, unlock_token = ?, unlocked_until = ? WHERE id = ?`,
      session.id, session.bound_at, session.device_id, session.device_name, session.last_seen_at, session.expires_at, session.user_agent, session.ip,
      session.pin_hash, session.lock_after, session.unlock_token, session.unlocked_until, current.id);
    recordDeviceUse(db, session.device_id!, meta, now);
    return { token, session };
  });
}

/**
 * Notes that a bound device was used from this address with this browser. One row per (address, browser family),
 * touched at most every ten minutes, the newest twenty kept: enough for the owner to see a copy of the cookie being
 * used elsewhere, which the server itself cannot tell from the real browser.
 */
export function recordDeviceUse(db: Db, deviceId: string, meta: RequestMeta, now: number): void {
  const ip = (meta.ip ?? 'unknown').slice(0, 64), agent = userAgentKey(meta.userAgent);
  const seen = db.get<{ last_seen_at: number }>('SELECT last_seen_at FROM device_activity WHERE device_id = ? AND ip = ? AND agent = ?', deviceId, ip, agent);
  if (seen) {
    if (now - seen.last_seen_at >= ACTIVITY_INTERVAL_MS) db.run('UPDATE device_activity SET last_seen_at = ? WHERE device_id = ? AND ip = ? AND agent = ?', now, deviceId, ip, agent);
    return;
  }
  db.run('INSERT INTO device_activity (device_id, ip, agent, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', deviceId, ip, agent, now, now);
  db.run(`DELETE FROM device_activity WHERE device_id = ? AND rowid NOT IN
    (SELECT rowid FROM device_activity WHERE device_id = ? ORDER BY last_seen_at DESC, rowid DESC LIMIT ?)`, deviceId, deviceId, MAX_DEVICE_ACTIVITY);
}

/** Where the user's bound devices were used from, newest first within each device. */
export function listDeviceActivity(db: Db, userId: string): DeviceActivityRow[] {
  return db.all<DeviceActivityRow>(`SELECT a.* FROM device_activity a JOIN sessions s ON s.device_id = a.device_id
    WHERE s.user_id = ? ORDER BY a.last_seen_at DESC, a.rowid DESC`, userId);
}

/**
 * Gives the session a new token; the old one stops working at once. For every point where a copy of the cookie must
 * not come along: it was taken while the session was worth less (before binding), or it is the very thing the user
 * is trying to get rid of (unbinding this device, changing the password).
 */
export function rotateSession(db: Db, sessionId: string): string {
  const token = newToken();
  db.run('UPDATE sessions SET id = ? WHERE id = ?', hashToken(token), sessionId);
  return token;
}

/**
 * Unbinds one of the user's devices. Another device is signed out at once; the one making the request stays signed in
 * as an ordinary session whose 30- and 90-day limits start now, under a NEW token: the PIN goes with the binding, and
 * a copy of the old cookie, which the PIN kept out until now, must not be let in by its removal. Null when the user
 * has no such device.
 */
export function unbindSession(db: Db, userId: string, deviceId: string, currentSessionId: string, now: number): 'removed' | { demoted: string } | null {
  return db.transaction(() => {
    const target = db.get<SessionRow>('SELECT * FROM sessions WHERE user_id = ? AND device_id = ? AND bound_at IS NOT NULL', userId, deviceId);
    if (!target) return null;
    if (target.id !== currentSessionId) { db.run('DELETE FROM sessions WHERE id = ?', target.id); return 'removed'; }
    db.run(`UPDATE sessions SET bound_at = NULL, device_id = NULL, device_name = NULL, created_at = ?, last_seen_at = ?, expires_at = ?,
      pin_hash = NULL, pin_failures = 0, lock_after = NULL, unlock_token = NULL, unlocked_until = NULL WHERE id = ?`,
      now, now, now + IDLE_TTL_MS, target.id);
    return { demoted: rotateSession(db, target.id) };
  });
}

// ---- The PIN of a bound device ----

/** A session without a PIN (not a bound device) is never locked. */
export const deviceOpen = (session: SessionRow, now: number): boolean =>
  session.pin_hash === null || (session.unlock_token !== null && session.unlocked_until !== null && session.unlocked_until > now);

export function unlockTokenMatches(session: SessionRow, given: string | undefined): boolean {
  if (!session.unlock_token || !given || given.length > 200) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(given), digest(session.unlock_token));
}

/** A request that carried the unlock token: the device stays unlocked for another idle limit. Written once a minute at most. */
export function slideUnlock(db: Db, session: SessionRow, now: number): void {
  const until = now + unlockWindowMs(session.lock_after);
  if (session.unlocked_until !== null && until - session.unlocked_until < 60_000) return;
  db.run('UPDATE sessions SET unlocked_until = ? WHERE id = ?', until, session.id);
  session.unlocked_until = until;
}

/**
 * The right PIN was entered. While the device is unlocked the same token is given again, so that another tab of the
 * same browser unlocking does not lock the first one out.
 */
export function openDevice(db: Db, session: SessionRow, now: number): string {
  const token = deviceOpen(session, now) && session.unlock_token ? session.unlock_token : newToken();
  const until = now + unlockWindowMs(session.lock_after);
  db.run('UPDATE sessions SET unlock_token = ?, unlocked_until = ?, pin_failures = 0 WHERE id = ?', token, until, session.id);
  session.unlock_token = token; session.unlocked_until = until; session.pin_failures = 0;
  return token;
}

/**
 * Locks the device. When the browser says which unlock it is locking (`held`, the token it had), only that one is
 * closed: a request to lock that arrives late must not close an unlock that came after it. Without it, whatever
 * unlock there is ends.
 */
export function closeDevice(db: Db, sessionId: string, held?: string): void {
  if (held === undefined) db.run('UPDATE sessions SET unlock_token = NULL, unlocked_until = NULL WHERE id = ?', sessionId);
  else db.run('UPDATE sessions SET unlock_token = NULL, unlocked_until = NULL WHERE id = ? AND unlock_token = ?', sessionId, held);
}

/**
 * Counts a guess BEFORE the PIN is checked, so that no more than five are ever checked whatever happens in between.
 * The route checks one guess per device at a time, so this is only false when an earlier guess used the fifth place
 * and was never settled (the process ended while checking it). The right PIN gives all five back (`openDevice`).
 */
export function reservePinAttempt(db: Db, sessionId: string): boolean {
  return db.run('UPDATE sessions SET pin_failures = pin_failures + 1 WHERE id = ? AND pin_hash IS NOT NULL AND pin_failures < ?', sessionId, MAX_PIN_FAILURES).changes === 1;
}
/** Guesses left after a wrong one. */
export function pinAttemptsLeft(db: Db, sessionId: string): number {
  const row = db.get<{ pin_failures: number }>('SELECT pin_failures FROM sessions WHERE id = ?', sessionId);
  return row ? Math.max(0, MAX_PIN_FAILURES - row.pin_failures) : 0;
}
export function deleteSessionById(db: Db, sessionId: string): void { db.run('DELETE FROM sessions WHERE id = ?', sessionId); }

export function setLockAfter(db: Db, session: SessionRow, lockAfter: number, now: number): void {
  db.run('UPDATE sessions SET lock_after = ?, unlocked_until = ? WHERE id = ?', lockAfter, now + unlockWindowMs(lockAfter), session.id);
}
