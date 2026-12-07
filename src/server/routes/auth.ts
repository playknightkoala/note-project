import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { deleteCookie, getCookie } from 'hono/cookie';
import type { AppEnv } from '../app.ts';
import { MAX_BOUND_DEVICES, MAX_PIN_FAILURES, deviceBindSchema, deviceSettingsSchema, deviceUnlockSchema, loginSchema, passwordChangeSchema, passwordConfirmSchema, profileUpdateSchema, registerSchema } from '../../shared/api.ts';
import type { AuthStatusDto, DeviceDto, DeviceUnlockDto, DevicesDto, SessionDto } from '../../shared/api.ts';
import { AppError } from '../../shared/errors.ts';
import { dummyVerify, hashPassword, needsRehash, verifyPassword } from '../auth/password.ts';
import { inviteUsable, redeemInvite } from '../auth/invites.ts';
import { cookieSecure, setSessionCookie } from '../auth/cookie.ts';
import { clientIp, refreshAuth, requireAuth, requireCsrf, requireSameOrigin, requireSession } from '../auth/middleware.ts';
import {
  SESSION_COOKIE, bindSession, closeDevice, confirmSession, createSession, deleteReplacedDevice, deleteSession, deleteSessionById, deleteUserSessions, deviceOpen,
  listBoundSessions, listDeviceActivity, openDevice, pinAttemptsLeft, reservePinAttempt, rotateSession, setLockAfter, unbindSession, userDto,
} from '../auth/session.ts';
import type { DeviceActivityRow, SessionRow } from '../auth/session.ts';
import { userAgentKey } from '../../shared/userAgent.ts';
import { countUsers, findUserById, findUserByIdentifier, insertUser } from '../services/users.ts';
import { parseBody } from './validate.ts';

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_PER_IP = 10;
const LOGIN_PER_PAIR = 5;
const LOGIN_PER_ACCOUNT = 30;
/** Wrong guesses at the current password by somebody who holds a session, per account. */
const PASSWORD_CHANGE_ATTEMPTS = 5;

/**
 * One at a time per key, in the order they arrived. The PIN of a device is checked this way: a guess that is still
 * being checked decides what the next one finds (five left, or none, or all five again).
 */
const chains = new Map<string, Promise<unknown>>();
function oneAtATime<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (chains.get(key) ?? Promise.resolve()).then(task);
  const tail = run.catch(() => undefined);
  chains.set(key, tail);
  void tail.then(() => { if (chains.get(key) === tail) chains.delete(key); });
  return run;
}

function secretEquals(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest(), b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function issueSession(c: Context<AppEnv>, userId: string): string {
  const deps = c.get('deps');
  // This browser's cookie is about to be replaced: a bound device it held must not go on taking up a place.
  deleteReplacedDevice(deps.db, getCookie(c, SESSION_COOKIE));
  const { token, csrfToken } = createSession(deps.db, userId, deps.now(), { userAgent: c.req.header('user-agent'), ip: clientIp(c) });
  setSessionCookie(c, token);
  return csrfToken;
}

function deviceDto(row: SessionRow, currentId: string, uses: DeviceActivityRow[]): DeviceDto {
  const agent = userAgentKey(row.user_agent);
  const activity = uses.filter(use => use.device_id === row.device_id).map(use => ({ ip: use.ip, agent: use.agent, firstSeenAt: use.first_seen_at, lastSeenAt: use.last_seen_at }));
  return {
    id: row.device_id!, name: row.device_name ?? '', boundAt: row.bound_at!, lastSeenAt: Math.max(row.last_seen_at, ...activity.map(use => use.lastSeenAt)),
    lockAfter: row.lock_after ?? 0,
    agent, ip: row.ip, current: row.id === currentId, activity, agentChanged: activity.some(use => use.agent !== agent),
  };
}

export function authRoutes(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/status', c => {
    const { db, config } = c.get('deps');
    const setupRequired = countUsers(db) === 0;
    return c.json<AuthStatusDto>({ setupRequired, ...(setupRequired && config.setupToken ? { setupTokenRequired: true } : {}) });
  });

  app.use('/register', requireSameOrigin);
  app.post('/register', async c => {
    const deps = c.get('deps');
    const now = deps.now();
    const ip = clientIp(c);
    const limited = deps.rateLimiter.hit(`register:${ip}`, 5, 60 * 60 * 1000, now);
    if (!limited.allowed) throw new AppError('rate_limited', undefined, { retryAfterSeconds: limited.retryAfterSeconds });
    const input = await parseBody(c, registerSchema);
    // The invite (or setup token) is checked before anything else, so a caller without one learns nothing about
    // which emails exist and cannot make the server spend a password hash.
    const admit = (at: number): boolean => {
      const first = countUsers(deps.db) === 0;
      if (first) {
        if (deps.config.setupToken && !secretEquals(input.inviteCode ?? '', deps.config.setupToken)) throw new AppError('invite_invalid', '需要設定碼才能建立管理者帳號。');
      } else {
        if (!input.inviteCode) throw new AppError('invite_invalid', '註冊需要邀請碼。');
        if (!inviteUsable(deps.db, input.inviteCode, at)) throw new AppError('invite_invalid');
      }
      return first;
    };
    admit(now);
    const passwordHash = await hashPassword(input.password);
    const user = deps.db.transaction(() => {
      // Receiving the request and hashing took time: an invite that ran out meanwhile is no longer redeemed.
      const at = deps.now();
      const first = admit(at);
      const created = insertUser(deps.db, { email: input.email, username: input.username ?? null, displayName: input.displayName,
        passwordHash, role: first ? 'admin' : 'user' }, at);
      if (!first) redeemInvite(deps.db, input.inviteCode!, created.id, at);
      return created;
    });
    deps.logger.info('user registered', { userId: user.id, role: user.role });
    const csrfToken = issueSession(c, user.id);
    return c.json<SessionDto>({ user: userDto(user), csrfToken }, 201);
  });

  app.use('/login', requireSameOrigin);
  app.post('/login', async c => {
    const deps = c.get('deps');
    const now = deps.now();
    const ip = clientIp(c);
    const limit = (key: string, max: number) => {
      const result = deps.rateLimiter.hit(key, max, LOGIN_WINDOW_MS, now);
      if (!result.allowed) throw new AppError('rate_limited', undefined, { retryAfterSeconds: result.retryAfterSeconds });
    };
    // Per address first, before the body is even read.
    limit(`login:ip:${ip}`, LOGIN_PER_IP);
    const input = await parseBody(c, loginSchema);
    const identifier = input.identifier.trim().toLowerCase();
    // The strict limit is per (address, account): someone else's failed guesses must not lock the real owner out.
    // The per-account limit is a much higher backstop against guessing spread over many addresses.
    const pairKey = `login:pair:${ip}:${identifier}`, idKey = `login:id:${identifier}`;
    limit(pairKey, LOGIN_PER_PAIR);
    limit(idKey, LOGIN_PER_ACCOUNT);
    const user = findUserByIdentifier(deps.db, identifier);
    const ok = user ? await verifyPassword(user.password_hash, input.password) : (await dummyVerify(input.password), false);
    // The identifier is never logged: a password typed into the wrong field would end up in the log.
    if (!user || !ok) { deps.logger.warn('login failed', { ip, ...(user ? { userId: user.id } : {}) }); throw new AppError('unauthorized', '帳號或密碼錯誤。'); }
    if (user.disabled_at !== null) { deps.logger.warn('login refused: account disabled', { ip, userId: user.id }); throw new AppError('account_disabled'); }
    const refuse = (): never => { deps.logger.warn('login failed', { ip, userId: user.id }); throw new AppError('unauthorized', '帳號或密碼錯誤。'); };
    let verified = user.password_hash;
    let rehashed = needsRehash(verified) ? await hashPassword(input.password) : undefined;
    // Verifying (and re-hashing) took time. The session is only issued if, now, the account still has the hash that
    // was verified and is not disabled: a password change that signed every session out in the meantime must not be
    // followed by a new session for the old password. A hash that differs is not a refusal by itself (another
    // sign-in may just have upgraded it): the password is verified against it, and the check is made again.
    const settle = () => deps.db.transaction((): { csrfToken: string } | { changed: string } => {
      const current = findUserById(deps.db, user.id);
      if (!current) return refuse();
      if (current.password_hash !== verified) return { changed: current.password_hash };
      if (current.disabled_at !== null) { deps.logger.warn('login refused: account disabled', { ip, userId: user.id }); throw new AppError('account_disabled'); }
      if (rehashed) deps.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', rehashed, now, user.id);
      return { csrfToken: issueSession(c, user.id) };
    });
    let outcome = settle();
    for (let attempt = 0; 'changed' in outcome; attempt++) {
      if (attempt >= 2 || !await verifyPassword(outcome.changed, input.password)) return refuse();
      verified = outcome.changed; rehashed = undefined;
      outcome = settle();
    }
    const { csrfToken } = outcome;
    deps.rateLimiter.clear(pairKey);
    deps.rateLimiter.clear(idKey);
    deps.logger.info('login', { ip, userId: user.id });
    return c.json<SessionDto>({ user: userDto(user), csrfToken });
  });

  // A locked device can still be signed out of: that is the way back in for somebody who forgot the PIN.
  app.use('/logout', requireSession, requireCsrf);
  app.post('/logout', c => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) deleteSession(c.get('deps').db, token);
    c.get('deps').logger.info('logout', { userId: c.get('auth')!.user.id });
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.body(null, 204);
  });

  // Answered for a locked device too: the browser has to know who is signed in to show the lock, and needs the CSRF
  // token to send the PIN.
  app.get('/me', requireSession, c => {
    const auth = c.get('auth')!;
    const device = auth.session.pin_hash !== null ? { lockAfter: auth.session.lock_after ?? 0, open: deviceOpen(auth.session, c.get('deps').now()) } : undefined;
    return c.json<SessionDto>({ user: userDto(auth.user), csrfToken: auth.session.csrf_token, ...(device ? { device } : {}) });
  });

  app.use('/password', requireAuth, requireCsrf);
  app.post('/password', async c => {
    const deps = c.get('deps');
    const userId = c.get('auth')!.user.id;
    // Holding a session must not be a way to try passwords without limit.
    const limitKey = `password:${userId}`;
    const limited = deps.rateLimiter.hit(limitKey, PASSWORD_CHANGE_ATTEMPTS, LOGIN_WINDOW_MS, deps.now());
    if (!limited.allowed) throw new AppError('rate_limited', undefined, { retryAfterSeconds: limited.retryAfterSeconds });
    const input = await parseBody(c, passwordChangeSchema);
    // The hash as it is once the body has arrived, not as it was when the request started.
    const verified = c.get('auth')!.user.password_hash;
    if (!await verifyPassword(verified, input.currentPassword)) {
      deps.logger.warn('password change refused: wrong current password', { userId });
      throw new AppError('bad_request', '目前密碼不正確。');
    }
    const passwordHash = await hashPassword(input.newPassword);
    const reissued = deps.db.transaction(() => {
      // Hashing took time as well. The session must still stand and the password must still be the one that was
      // verified: otherwise this request was overtaken by a sign-out or by another password change.
      const auth = refreshAuth(c)!;
      if (auth.user.password_hash !== verified) throw new AppError('conflict', '密碼已在其他地方變更，請重新登入後再試。');
      deps.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', passwordHash, deps.now(), userId);
      deleteUserSessions(deps.db, userId, getCookie(c, SESSION_COOKIE));
      // This browser stays signed in, under a new token: somebody who holds a copy of its cookie is who a password
      // change is meant to get rid of, and that copy is this very session.
      return { token: rotateSession(deps.db, auth.session.id), bound: auth.session.bound_at !== null };
    });
    setSessionCookie(c, reissued.token, reissued.bound ? 'bound' : 'session');
    deps.rateLimiter.clear(limitKey);
    deps.logger.info('password changed', { userId });
    return c.body(null, 204);
  });

  app.use('/profile', requireAuth, requireCsrf);
  app.patch('/profile', async c => {
    const deps = c.get('deps');
    const input = await parseBody(c, profileUpdateSchema);
    const auth = c.get('auth')!;
    const displayName = input.displayName ?? auth.user.display_name;
    const username = input.username === undefined ? auth.user.username : input.username;
    try {
      deps.db.run('UPDATE users SET display_name = ?, username = ?, updated_at = ? WHERE id = ?', displayName, username, deps.now(), auth.user.id);
    } catch (error) {
      if (String(error).includes('UNIQUE')) throw new AppError('conflict', '使用者名稱已被使用。');
      throw error;
    }
    return c.json<SessionDto>({ user: userDto({ ...auth.user, display_name: displayName, username }), csrfToken: auth.session.csrf_token });
  });

  // Entering the password again on a session that is already signed in. Administrator actions ask for this: a session
  // cookie that was copied off a device must not be enough to hand out invites or change who administers the site.
  app.post('/confirm', requireAuth, requireCsrf, async c => {
    const deps = c.get('deps');
    const userId = c.get('auth')!.user.id;
    const limitKey = `password:${userId}`;
    const limited = deps.rateLimiter.hit(limitKey, PASSWORD_CHANGE_ATTEMPTS, LOGIN_WINDOW_MS, deps.now());
    if (!limited.allowed) throw new AppError('rate_limited', undefined, { retryAfterSeconds: limited.retryAfterSeconds });
    const input = await parseBody(c, passwordConfirmSchema);
    const verified = c.get('auth')!.user.password_hash;
    if (!await verifyPassword(verified, input.password)) {
      deps.logger.warn('password confirmation refused: wrong password', { userId });
      throw new AppError('bad_request', '密碼不正確。');
    }
    deps.db.transaction(() => {
      const auth = refreshAuth(c)!;
      if (auth.user.password_hash !== verified) throw new AppError('conflict', '密碼已在其他地方變更，請重新登入後再試。');
      confirmSession(deps.db, auth.session.id, deps.now());
    });
    deps.rateLimiter.clear(limitKey);
    deps.logger.info('password confirmed', { userId });
    return c.body(null, 204);
  });

  // Bound devices: sessions of the user's own that are exempt from the 30/90-day limits. Every query is by user_id.
  app.get('/devices', requireAuth, c => {
    const deps = c.get('deps');
    const auth = c.get('auth')!;
    const uses = listDeviceActivity(deps.db, auth.user.id);
    const devices = listBoundSessions(deps.db, auth.user.id, deps.now()).map(row => deviceDto(row, auth.session.id, uses));
    return c.json<DevicesDto>({ devices, limit: MAX_BOUND_DEVICES, canBind: cookieSecure(c) });
  });

  app.post('/devices', requireAuth, requireCsrf, async c => {
    const deps = c.get('deps');
    const userId = c.get('auth')!.user.id;
    // A token that never expires must never travel in the clear. Refused before any password is looked at.
    if (!cookieSecure(c)) throw new AppError('bad_request', '需要 HTTPS 連線才能綁定裝置。');
    // The same budget as changing the password: both let a session holder try the account's password.
    const limitKey = `password:${userId}`;
    const limited = deps.rateLimiter.hit(limitKey, PASSWORD_CHANGE_ATTEMPTS, LOGIN_WINDOW_MS, deps.now());
    if (!limited.allowed) throw new AppError('rate_limited', undefined, { retryAfterSeconds: limited.retryAfterSeconds });
    const input = await parseBody(c, deviceBindSchema);
    const verified = c.get('auth')!.user.password_hash;
    const pinHash = await hashPassword(input.pin);
    // Binding makes a session permanent, so holding the session is not enough: somebody at an unattended, signed-in
    // browser must not be able to do it. Not a 401, which the client reads as "signed out".
    if (!await verifyPassword(verified, input.password)) {
      deps.logger.warn('device bind refused: wrong password', { userId });
      throw new AppError('bad_request', '密碼不正確。');
    }
    const outcome = deps.db.transaction(() => {
      // Verifying took time: the session must still stand and the password must still be the one that was verified.
      const auth = refreshAuth(c)!;
      if (auth.user.password_hash !== verified) throw new AppError('conflict', '密碼已在其他地方變更，請重新登入後再試。');
      return bindSession(deps.db, auth.session.id, input.name, { hash: pinHash, lockAfter: input.lockAfter }, deps.now(), { userAgent: c.req.header('user-agent'), ip: clientIp(c) });
    });
    deps.rateLimiter.clear(limitKey);
    if ('refused' in outcome) {
      if (outcome.refused === 'gone') throw new AppError('unauthorized');
      throw new AppError('conflict', outcome.refused === 'bound' ? '此裝置已經綁定。' : `最多只能綁定 ${MAX_BOUND_DEVICES} 個裝置，請先解除其中一個。`);
    }
    setSessionCookie(c, outcome.token, 'bound');
    deps.logger.info('device bound', { userId });
    return c.json<{ device: DeviceDto } & DeviceUnlockDto>({
      device: deviceDto(outcome.session, outcome.session.id, listDeviceActivity(deps.db, userId)),
      unlockToken: outcome.session.unlock_token!, lockAfter: input.lockAfter,
    }, 201);
  });

  // The PIN of this bound device. Five wrong ones in a row and the device is unbound and signed out: the account's
  // password is then the only way back in. The count is in the database, so it cannot be reset by waiting.
  app.post('/devices/unlock', requireSession, requireCsrf, async c => {
    const deps = c.get('deps');
    const input = await parseBody(c, deviceUnlockSchema);
    const sessionId = c.get('auth')!.session.id, userId = c.get('auth')!.user.id;
    if (c.get('auth')!.session.pin_hash === null) throw new AppError('conflict', '此裝置沒有綁定。');
    // Guesses for one device are checked one after another. Otherwise one that arrives while the fifth is still being
    // checked would find no place left and end the session, even when that fifth one is the right PIN.
    return oneAtATime(`pin:${sessionId}`, async () => {
      // As it is now that the guesses before this one are settled: they may have unbound the device.
      const session = refreshAuth(c)!.session;
      const pinHash = session.pin_hash;
      if (pinHash === null) throw new AppError('conflict', '此裝置沒有綁定。');
      const giveUp = (): never => {
        deleteSessionById(deps.db, session.id);
        deleteCookie(c, SESSION_COOKIE, { path: '/' });
        deps.logger.warn('device unbound: too many wrong PINs', { userId });
        throw new AppError('unauthorized', `PIN 連續輸入錯誤 ${MAX_PIN_FAILURES} 次，已解除此裝置的綁定，請用密碼重新登入。`);
      };
      if (!reservePinAttempt(deps.db, session.id)) return giveUp();
      if (!await verifyPassword(pinHash, input.pin)) {
        const left = pinAttemptsLeft(deps.db, session.id);
        deps.logger.warn('device unlock refused: wrong PIN', { userId, left });
        if (left === 0) return giveUp();
        throw new AppError('bad_request', `PIN 不正確，還可以再試 ${left} 次。`, { attemptsLeft: left });
      }
      // Checking took time: the session must still stand, and still be this device with this PIN.
      const unlockToken = deps.db.transaction(() => {
        const current = refreshAuth(c)!.session;
        if (current.pin_hash !== pinHash) throw new AppError('conflict', '此裝置的綁定已變更，請重新整理頁面。');
        return openDevice(deps.db, current, deps.now());
      });
      return c.json<DeviceUnlockDto>({ unlockToken, lockAfter: session.lock_after ?? 0 });
    });
  });

  // Locking needs no PIN: the browser does it when the user has been idle, or asks for it.
  app.post('/devices/lock', requireSession, requireCsrf, c => {
    const deps = c.get('deps');
    const held = c.req.header('x-device-unlock');
    closeDevice(deps.db, c.get('auth')!.session.id, held && held.length <= 200 ? held : undefined);
    // Whether it is locked now. Not when the unlock that was named is no longer the current one: the browser, if it
    // is still locked, then asks again without naming one.
    const session = refreshAuth(c)!.session;
    return c.json({ locked: session.pin_hash !== null && !deviceOpen(session, deps.now()) });
  });

  // The user is at the device but nothing else was sent for a while (reading): requireAuth has just kept it unlocked.
  app.post('/devices/active', requireAuth, requireCsrf, c => c.body(null, 204));

  // When this device locks. It has to be unlocked to change it, like everything else.
  app.patch('/devices/current', requireAuth, requireCsrf, async c => {
    const deps = c.get('deps');
    const input = await parseBody(c, deviceSettingsSchema);
    const session = c.get('auth')!.session;
    if (session.pin_hash === null) throw new AppError('conflict', '此裝置沒有綁定。');
    setLockAfter(deps.db, session, input.lockAfter, deps.now());
    return c.json({ lockAfter: input.lockAfter });
  });

  app.delete('/devices/:id', requireAuth, requireCsrf, c => {
    const deps = c.get('deps');
    const auth = c.get('auth')!;
    const outcome = unbindSession(deps.db, auth.user.id, c.req.param('id').slice(0, 64), auth.session.id, deps.now());
    if (!outcome) throw new AppError('not_found');
    // This browser stays signed in as an ordinary session, with a new cookie of the ordinary lifetime: the old one,
    // and any copy of it, is worth nothing from here on.
    if (outcome !== 'removed') setSessionCookie(c, outcome.demoted);
    deps.logger.info('device unbound', { userId: auth.user.id, self: outcome !== 'removed' });
    return c.body(null, 204);
  });

  return app;
}
