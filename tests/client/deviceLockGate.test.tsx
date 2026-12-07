// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AUTH_LOST_EVENT } from '../../src/client/api/client.ts';
import { DeviceLockGate } from '../../src/client/lock/DeviceLockGate.tsx';
import { adoptBinding, clearDeviceLock, lockDevice, lockSnapshot, restoreDeviceLock } from '../../src/client/lock/deviceLock.ts';

const PIN = '482915';
const reply = (status: number, body?: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let client: QueryClient;
let reachable: boolean;
const sent: { method: string; path: string; body?: unknown }[] = [];
function serve() {
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET', body = typeof init?.body === 'string' ? JSON.parse(init.body) as { pin?: string } : undefined;
    sent.push({ method, path, body });
    if (!reachable) throw new TypeError('Failed to fetch');
    if (path === '/api/auth/devices/unlock') return body?.pin === PIN ? reply(200, { unlockToken: 'token', lockAfter: 300 }) : reply(400, { error: { code: 'bad_request', message: 'PIN 不正確，還可以再試 4 次。' } });
    if (path === '/api/auth/devices/lock') return reply(200, { locked: true });
    if (path === '/api/auth/logout') return reply(204);
    return reply(200, {});
  }));
}
/** Something with state of its own, to see that locking does not throw it away. */
function Draft() {
  const [text, setText] = useState('');
  return <label>草稿<input value={text} onChange={event => setText(event.currentTarget.value)} /></label>;
}
const show = () => render(<MantineProvider env="test"><QueryClientProvider client={client}><DeviceLockGate><Draft /></DeviceLockGate></QueryClientProvider></MantineProvider>);
const pinInput = () => screen.getAllByLabelText(/^PIN/).find(node => node.tagName === 'INPUT') as HTMLInputElement;
const enter = (pin: string) => { fireEvent.change(pinInput(), { target: { value: pin } }); fireEvent.click(screen.getByRole('button', { name: '解鎖' })); };

beforeEach(() => {
  sent.length = 0; reachable = true;
  localStorage.clear(); clearDeviceLock(); restoreDeviceLock();
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  serve();
});
afterEach(() => { cleanup(); client.clear(); clearDeviceLock(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('the lock screen', () => {
  it('is not there for a browser that is not a bound device', () => {
    show();
    expect(screen.getByLabelText('草稿')).toBeTruthy();
    expect(screen.queryByText('裝置已鎖定')).toBeNull();
  });

  it('shows nothing of the app on a page that loads locked, until the PIN is entered', async () => {
    adoptBinding('user-1', PIN, { unlockToken: 'token', lockAfter: 0 });
    restoreDeviceLock(); // a reload: with "every time" the browser kept no token
    show();
    expect(screen.getByText('裝置已鎖定')).toBeTruthy();
    expect(screen.queryByLabelText('草稿')).toBeNull();
    // Only digits are taken.
    fireEvent.change(pinInput(), { target: { value: '12ab34' } });
    expect(pinInput().value).toBe('1234');
    enter('000000');
    expect(await screen.findByText('PIN 不正確，還可以再試 4 次。')).toBeTruthy();
    expect(pinInput().value).toBe('');
    expect(screen.queryByLabelText('草稿')).toBeNull();
    enter(PIN);
    expect(await screen.findByLabelText('草稿')).toBeTruthy();
    expect(screen.queryByText('裝置已鎖定')).toBeNull();
    expect(sent.filter(request => request.path === '/api/auth/devices/unlock').map(request => request.body)).toEqual([{ pin: '000000' }, { pin: PIN }]);
  });

  it('keeps what was open underneath when the device locks, hidden, and brings it back', async () => {
    adoptBinding('user-1', PIN, { unlockToken: 'token', lockAfter: 300 });
    show();
    fireEvent.change(screen.getByLabelText('草稿'), { target: { value: '寫到一半' } });
    act(() => lockDevice());
    expect(screen.getByText('裝置已鎖定')).toBeTruthy();
    const draft = screen.getByLabelText('草稿', { selector: 'input' }) as HTMLInputElement;
    expect(draft.closest('[aria-hidden="true"]')).not.toBeNull();
    expect((draft.closest('[aria-hidden="true"]') as HTMLElement).style.display).toBe('none');
    enter(PIN);
    await waitFor(() => expect(screen.queryByText('裝置已鎖定')).toBeNull());
    expect((screen.getByLabelText('草稿') as HTMLInputElement).value).toBe('寫到一半');
  });

  it('says so when there is no connection', async () => {
    adoptBinding('user-1', PIN, { unlockToken: 'token', lockAfter: 300 });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    try {
      act(() => lockDevice());
      reachable = false;
      show();
      expect(screen.getByText('目前沒有連線：解鎖後只能使用已下載到此裝置的內容。')).toBeTruthy();
    } finally { Object.defineProperty(navigator, 'onLine', { configurable: true, value: true }); }
  });

  it('lets somebody who forgot the PIN sign out and use the password instead', async () => {
    adoptBinding('user-1', PIN, { unlockToken: 'token', lockAfter: 300 });
    act(() => lockDevice());
    show();
    const lost = vi.fn();
    window.addEventListener(AUTH_LOST_EVENT, lost);
    try {
      fireEvent.click(screen.getByRole('button', { name: '忘記 PIN？' }));
      expect(screen.getByText(/改用密碼登入會登出這個瀏覽器並解除綁定/)).toBeTruthy();
      expect(sent.some(request => request.path === '/api/auth/logout')).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: '登出並改用密碼' }));
      await waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
      expect(sent.filter(request => request.path === '/api/auth/logout')).toHaveLength(1);
      expect(lockSnapshot().bound).toBe(true); // cleared by whoever handles the sign-out (RequireAuth)
    } finally { window.removeEventListener(AUTH_LOST_EVENT, lost); }
  });
});
