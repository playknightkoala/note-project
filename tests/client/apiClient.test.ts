// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTH_LOST_EVENT, ApiError, api, setCsrfToken } from '../../src/client/api/client.ts';

const reply = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('api client', () => {
  afterEach(() => { vi.unstubAllGlobals(); setCsrfToken(null); });

  it('sends JSON with the CSRF header on mutations and same-origin credentials', async () => {
    const fetchMock = vi.fn(async () => reply(201, { ok: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    setCsrfToken('token-1');
    await expect(api('POST', '/api/x', { json: { a: 1 } })).resolves.toEqual({ ok: 1 });
    await api('GET', '/api/x');
    const [, postInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const [, getInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(postInit.credentials).toBe('same-origin');
    expect((postInit.headers as Record<string, string>)['x-csrf-token']).toBe('token-1');
    expect((postInit.headers as Record<string, string>)['content-type']).toBe('application/json');
    expect(postInit.body).toBe('{"a":1}');
    expect((getInit.headers as Record<string, string>)['x-csrf-token']).toBeUndefined();
  });

  it('turns error bodies into ApiError and announces lost sessions', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(401, { error: { code: 'unauthorized', message: '請先登入。' } })));
    const lost = vi.fn(); window.addEventListener(AUTH_LOST_EVENT, lost);
    await expect(api('GET', '/api/auth/me')).rejects.toMatchObject({ status: 401, code: 'unauthorized', message: '請先登入。' });
    expect(lost).toHaveBeenCalledTimes(1);
    // A failed login is not a lost session.
    await expect(api('POST', '/api/auth/login', { json: {} })).rejects.toBeInstanceOf(ApiError);
    expect(lost).toHaveBeenCalledTimes(1);
    window.removeEventListener(AUTH_LOST_EVENT, lost);
  });

  it('asks whether the browser is still signed in before a 401 signs it out, and sends the request again if it is', async () => {
    const lost = vi.fn(); window.addEventListener(AUTH_LOST_EVENT, lost);
    try {
      // The session cookie was re-issued (a device was bound, the password changed) while this request was on its
      // way: the request is refused, the browser is signed in, the second try goes through.
      const paths: string[] = [];
      let saves = 0;
      vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
        paths.push(`${init?.method ?? 'GET'} ${path}`);
        if (path === '/api/auth/me') return reply(200, { user: { id: 'u' }, csrfToken: 'c' });
        return ++saves === 1 ? reply(401, { error: { code: 'unauthorized', message: '請先登入。' } }) : reply(200, { saved: true });
      }));
      await expect(api('PUT', '/api/pages/p/content', { json: { content: [] } })).resolves.toEqual({ saved: true });
      expect(paths).toEqual(['PUT /api/pages/p/content', 'GET /api/auth/me', 'PUT /api/pages/p/content']);
      expect(lost).not.toHaveBeenCalled();

      // Asking who is signed in is its own second try, for a browser that was signed in.
      setCsrfToken('c');
      let asked = 0;
      vi.stubGlobal('fetch', vi.fn(async () => ++asked === 1 ? reply(401, { error: { code: 'unauthorized', message: '請先登入。' } }) : reply(200, { user: { id: 'u' }, csrfToken: 'c' })));
      await expect(api('GET', '/api/auth/me')).resolves.toMatchObject({ csrfToken: 'c' });
      expect(asked).toBe(2);
      expect(lost).not.toHaveBeenCalled();
      // A visitor who is not signed in is told at once, without a second request.
      setCsrfToken(null);
      asked = 0;
      vi.stubGlobal('fetch', vi.fn(async () => { asked++; return reply(401, { error: { code: 'unauthorized', message: '請先登入。' } }); }));
      await expect(api('GET', '/api/auth/me')).rejects.toMatchObject({ status: 401 });
      expect(asked).toBe(1);
      expect(lost).toHaveBeenCalledTimes(1);
      lost.mockClear();

      // Signed in, and refused again all the same: that is the answer. It is not tried a third time.
      paths.length = 0;
      vi.stubGlobal('fetch', vi.fn(async (path: string) => { paths.push(path); return path === '/api/auth/me' ? reply(200, { user: { id: 'u' }, csrfToken: 'c' }) : reply(401, { error: { code: 'unauthorized', message: '請先登入。' } }); }));
      await expect(api('GET', '/api/pages/tree')).rejects.toMatchObject({ status: 401 });
      expect(paths).toEqual(['/api/pages/tree', '/api/auth/me', '/api/pages/tree']);
      expect(lost).toHaveBeenCalledTimes(1);

      // The new cookie reaches the browser a moment after the refusal (it was sent to another tab): the first look
      // still says signed out, the second one, a little later, does not.
      paths.length = 0;
      let looks = 0, tries = 0;
      vi.stubGlobal('fetch', vi.fn(async (path: string) => {
        paths.push(path);
        if (path === '/api/auth/me') return ++looks === 1 ? reply(401, {}) : reply(200, { user: { id: 'u' }, csrfToken: 'c' });
        return ++tries === 1 ? reply(401, { error: { code: 'unauthorized', message: '請先登入。' } }) : reply(200, { pages: [] });
      }));
      await expect(api('GET', '/api/pages/tree')).resolves.toEqual({ pages: [] });
      expect(paths).toEqual(['/api/pages/tree', '/api/auth/me', '/api/auth/me', '/api/pages/tree']);
      expect(lost).toHaveBeenCalledTimes(1);

      // Signed out for real: both looks say so.
      paths.length = 0;
      vi.stubGlobal('fetch', vi.fn(async (path: string) => { paths.push(path); return reply(401, { error: { code: 'unauthorized', message: '請先登入。' } }); }));
      await expect(api('GET', '/api/pages/tree')).rejects.toMatchObject({ status: 401 });
      expect(paths).toEqual(['/api/pages/tree', '/api/auth/me', '/api/auth/me']);
      expect(lost).toHaveBeenCalledTimes(2);

      // Not signed in, or no way to tell: signed out, as before, and nothing is sent again.
      paths.length = 0;
      vi.stubGlobal('fetch', vi.fn(async (path: string) => { paths.push(path); if (path === '/api/auth/me') throw new TypeError('Failed to fetch'); return reply(401, { error: { code: 'unauthorized', message: '請先登入。' } }); }));
      await expect(api('POST', '/api/pages', { json: {} })).rejects.toMatchObject({ status: 401 });
      expect(paths).toEqual(['/api/pages', '/api/auth/me']);
      expect(lost).toHaveBeenCalledTimes(3);
    } finally { window.removeEventListener(AUTH_LOST_EVENT, lost); }
  });

  it('gives up on a save of a page\'s text that gets no answer, and on nothing it did not before', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const signals: (AbortSignal | undefined)[] = [];
      vi.stubGlobal('fetch', vi.fn((_path: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
        signals.push(init?.signal ?? undefined);
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      })));
      let outcome: unknown;
      void api('PUT', '/api/pages/p/content', { json: { content: [] } }).catch(error => { outcome = error; });
      await vi.advanceTimersByTimeAsync(29_000);
      expect(outcome).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(outcome).toMatchObject({ status: 0, message: expect.stringContaining('連線不穩'), details: { timeout: true } });
      // A rename, a new page: as before, these are not cut off.
      void api('PATCH', '/api/pages/p', { json: { title: 't' } }).catch(() => {});
      void api('POST', '/api/pages', { json: {} }).catch(() => {});
      void api('PUT', '/api/pages/p/content/more', { json: {} }).catch(() => {});
      await vi.advanceTimersByTimeAsync(0);
      expect(signals.map(signal => signal !== undefined)).toEqual([true, false, false, false]);
    } finally { vi.useRealTimers(); }
  });

  it('returns undefined for 204 and a friendly error when the network is down', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    await expect(api('DELETE', '/api/x')).resolves.toBeUndefined();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(api('GET', '/api/x')).rejects.toMatchObject({ status: 0, message: expect.stringContaining('無法連線') });
  });
});
