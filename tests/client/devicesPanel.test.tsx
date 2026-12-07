// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DeviceDto, DevicesDto } from '../../src/shared/api.ts';
import { DevicesPanel } from '../../src/client/features/settings/DevicesPanel.tsx';
import { adoptBinding, clearDeviceLock, lockSnapshot, restoreDeviceLock } from '../../src/client/lock/deviceLock.ts';

const reply = (status: number, body?: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const device = (name: string, patch: Partial<DeviceDto> = {}): DeviceDto => ({
  id: `id-${name}`, name, agent: 'Mac/Chrome', ip: '203.0.113.7', boundAt: 1_800_000_000_000, lastSeenAt: 1_800_000_500_000, lockAfter: 300, current: false,
  activity: [{ ip: '203.0.113.7', agent: 'Mac/Chrome', firstSeenAt: 1_800_000_000_000, lastSeenAt: 1_800_000_500_000 }], agentChanged: false, ...patch,
});

let client: QueryClient;
let state: DevicesDto;
const requests: { method: string; path: string; body?: unknown }[] = [];
/** A server that keeps the list in `state`; `refuse` answers the next bind with an error instead. */
function serve(refuse?: { status: number; code: string; message: string }) {
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET', body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined;
    requests.push({ method, path, body });
    if (method === 'GET' && path === '/api/auth/devices') return reply(200, state);
    if (method === 'POST' && path === '/api/auth/devices') {
      if (refuse) return reply(refuse.status, { error: { code: refuse.code, message: refuse.message } });
      const input = body as { name: string; lockAfter: number };
      const created = device(input.name, { current: true, lockAfter: input.lockAfter });
      state = { ...state, devices: [...state.devices, created] };
      return reply(201, { device: created, unlockToken: 'unlock-token', lockAfter: input.lockAfter });
    }
    if (method === 'PATCH' && path === '/api/auth/devices/current') {
      const { lockAfter } = body as { lockAfter: number };
      state = { ...state, devices: state.devices.map(item => item.current ? { ...item, lockAfter } : item) };
      return reply(200, { lockAfter });
    }
    if (method === 'POST' && path === '/api/auth/devices/lock') return reply(200, { locked: true });
    if (method === 'DELETE' && path.startsWith('/api/auth/devices/')) {
      state = { ...state, devices: state.devices.filter(item => item.id !== decodeURIComponent(path.slice('/api/auth/devices/'.length))) };
      return reply(204);
    }
    throw new Error(`unexpected request: ${method} ${path}`);
  }));
}
const show = () => render(<MantineProvider env="test"><QueryClientProvider client={client}><DevicesPanel /></QueryClientProvider></MantineProvider>);
const input = (label: RegExp) => screen.getAllByLabelText(label).find(node => node.tagName === 'INPUT') as HTMLInputElement;

beforeEach(() => {
  localStorage.clear(); clearDeviceLock(); restoreDeviceLock();
  requests.length = 0;
  state = { devices: [], limit: 5, canBind: true };
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); client.clear(); clearDeviceLock(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('the bound devices panel', () => {
  it('lists the devices and marks the one in use', async () => {
    state = { ...state, devices: [device('書房的電腦'), device('我的手機', { current: true, ip: null, agent: '/', activity: [] })] };
    serve(); show();
    expect(await screen.findByText('書房的電腦')).toBeTruthy();
    expect(screen.getByText('已綁定 2 / 5')).toBeTruthy();
    expect(screen.getByText('此裝置已綁定')).toBeTruthy();
    expect(screen.getByText('此裝置')).toBeTruthy();
    expect(screen.getByText('Mac 上的 Chrome')).toBeTruthy();
    expect(screen.getByText('未知的裝置')).toBeTruthy();
    expect(screen.getByText('203.0.113.7')).toBeTruthy();
    expect(screen.getByText('—')).toBeTruthy();
    expect(screen.queryByText('有裝置被不同的瀏覽器使用過')).toBeNull();
    // A bound browser is not offered binding again.
    expect(screen.queryByRole('button', { name: '綁定此裝置' })).toBeNull();
    expect(screen.getAllByRole('button', { name: '解除綁定' })).toHaveLength(2);
  });

  it('warns when a device was used by another browser, and shows where each was used from', async () => {
    state = { ...state, devices: [
      device('我的筆電', { current: true }),
      device('書房的電腦', { agentChanged: true, lastSeenAt: 1_800_009_000_000, activity: [
        { ip: '198.51.100.9', agent: 'Linux/Firefox', firstSeenAt: 1_800_008_000_000, lastSeenAt: 1_800_009_000_000 },
        { ip: '192.0.2.44', agent: 'Mac/Chrome', firstSeenAt: 1_800_001_000_000, lastSeenAt: 1_800_002_000_000 },
        { ip: '203.0.113.7', agent: 'Mac/Chrome', firstSeenAt: 1_800_000_000_000, lastSeenAt: 1_800_000_500_000 },
      ] }),
    ] };
    serve(); show();
    expect(await screen.findByText('有裝置被不同的瀏覽器使用過')).toBeTruthy();
    expect(screen.getByText(/「書房的電腦」的登入曾經由綁定時以外的瀏覽器使用/)).toBeTruthy();
    expect(screen.getAllByText('其他瀏覽器使用過')).toHaveLength(1);
    // The latest address, and how many there were.
    expect(screen.getByText('198.51.100.9 等 3 個')).toBeTruthy();
    expect(screen.getByText('203.0.113.7')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: '使用紀錄' })[1]!);
    expect(await screen.findByText('「書房的電腦」的使用紀錄')).toBeTruthy();
    expect(screen.getByText('Linux 上的 Firefox')).toBeTruthy();
    expect(screen.getAllByText('不同的瀏覽器')).toHaveLength(1);
    expect(screen.getAllByText('綁定時')).toHaveLength(1);
    expect(screen.getByText('192.0.2.44')).toBeTruthy();
    expect(requests.every(request => request.method === 'GET')).toBe(true);
  });

  it('explains why binding is unavailable without HTTPS or when the five places are taken', async () => {
    state = { ...state, canBind: false };
    serve();
    const first = show();
    expect(await screen.findByText('需要 HTTPS 連線才能綁定裝置。')).toBeTruthy();
    expect((screen.getByRole('button', { name: '綁定此裝置' }) as HTMLButtonElement).disabled).toBe(true);
    first.unmount(); client.clear();

    state = { devices: ['一', '二', '三', '四', '五'].map(name => device(name)), limit: 5, canBind: true };
    show();
    expect(await screen.findByText('已綁定 5 個裝置，請先解除其中一個。')).toBeTruthy();
    expect((screen.getByRole('button', { name: '綁定此裝置' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('binds this browser with a name, the password, a PIN of its own and an idle limit', async () => {
    client.setQueryData(['me'], { id: 'user-1', email: 'me@example.test', username: null, displayName: '我', role: 'user', createdAt: 1 });
    serve(); show();
    fireEvent.click(await screen.findByRole('button', { name: '綁定此裝置' }));
    expect(await screen.findByText('只在自己的裝置上綁定，不要在公用或他人的電腦上綁定。')).toBeTruthy();
    fireEvent.change(input(/^裝置名稱/), { target: { value: '我的筆電' } });
    fireEvent.change(input(/^密碼/), { target: { value: 'correct horse battery' } });
    const submit = () => fireEvent.click(screen.getByRole('button', { name: '綁定' }));
    const posted = () => requests.filter(request => request.method === 'POST');
    // The PIN is checked here first: six digits, not an obvious one, typed the same twice.
    fireEvent.change(input(/^裝置 PIN/), { target: { value: '12x3' } });
    expect(input(/^裝置 PIN/).value).toBe('123');
    fireEvent.change(input(/^確認 PIN/), { target: { value: '123' } });
    submit();
    expect(await screen.findByText('PIN 必須是 6 位數字')).toBeTruthy();
    fireEvent.change(input(/^裝置 PIN/), { target: { value: '123456' } }); fireEvent.change(input(/^確認 PIN/), { target: { value: '123456' } });
    submit();
    expect(await screen.findByText('PIN 太容易猜到，請不要用相同或連續的數字')).toBeTruthy();
    fireEvent.change(input(/^裝置 PIN/), { target: { value: '482915' } }); fireEvent.change(input(/^確認 PIN/), { target: { value: '482916' } });
    submit();
    expect(await screen.findByText('兩次輸入的 PIN 不一致。')).toBeTruthy();
    expect(posted()).toHaveLength(0);
    fireEvent.change(input(/^確認 PIN/), { target: { value: '482915' } });
    fireEvent.change(screen.getByLabelText(/^自動鎖定/), { target: { value: '1800' } });
    submit();
    expect(await screen.findByText('已綁定此裝置，之後不會再要求這個瀏覽器重新登入；鎖定後以 PIN 解鎖。')).toBeTruthy();
    expect(posted()).toEqual([{ method: 'POST', path: '/api/auth/devices', body: { name: '我的筆電', password: 'correct horse battery', pin: '482915', lockAfter: 1800 } }]);
    // This browser now is the bound device: unlocked, with the limit that was chosen.
    expect(lockSnapshot()).toEqual({ bound: true, locked: false, lockAfter: 1800, offline: false });
    await waitFor(() => expect(screen.getByText('已綁定 1 / 5')).toBeTruthy());
    expect(screen.getByText('此裝置已綁定')).toBeTruthy();
    expect(screen.queryByText('只在自己的裝置上綁定，不要在公用或他人的電腦上綁定。')).toBeNull();
  });

  it('changes when this device locks, and locks it at once on request', async () => {
    adoptBinding('user-1', '482915', { unlockToken: 'unlock-token', lockAfter: 300 });
    state = { ...state, devices: [device('我的筆電', { current: true }), device('書房的電腦', { lockAfter: 0 })] };
    serve(); show();
    const select = await screen.findByLabelText(/^此裝置自動鎖定/) as HTMLSelectElement;
    expect(select.value).toBe('300');
    expect([...select.options].map(option => option.textContent)).toEqual(['每次開啟時', '5 分鐘', '10 分鐘', '30 分鐘', '1 小時']);
    expect(screen.getByText(/超過 5 分鐘沒有操作就會鎖定/)).toBeTruthy();
    // Each device's own limit is listed.
    expect(screen.getAllByRole('cell', { name: '每次開啟時' })).toHaveLength(1);
    fireEvent.change(select, { target: { value: '0' } });
    await waitFor(() => expect(requests.find(request => request.method === 'PATCH')).toEqual({ method: 'PATCH', path: '/api/auth/devices/current', body: { lockAfter: 0 } }));
    expect(await screen.findByText(/每次開啟或重新整理網站都要輸入 PIN/)).toBeTruthy();
    expect(lockSnapshot()).toMatchObject({ locked: false, lockAfter: 0 });
    fireEvent.click(screen.getByRole('button', { name: '立即鎖定' }));
    expect(lockSnapshot()).toMatchObject({ bound: true, locked: true });
    await waitFor(() => expect(requests.some(request => request.path === '/api/auth/devices/lock')).toBe(true));
  });

  it('keeps the form open and shows the reason when binding is refused', async () => {
    serve({ status: 400, code: 'bad_request', message: '密碼不正確。' }); show();
    fireEvent.click(await screen.findByRole('button', { name: '綁定此裝置' }));
    fireEvent.change(input(/^裝置 PIN/), { target: { value: '482915' } }); fireEvent.change(input(/^確認 PIN/), { target: { value: '482915' } });
    fireEvent.change(input(/^密碼/), { target: { value: 'wrong password' } });
    fireEvent.click(screen.getByRole('button', { name: '綁定' }));
    expect(await screen.findByText('密碼不正確。')).toBeTruthy();
    expect(input(/^密碼/).value).toBe('wrong password');
    expect(screen.getByText('已綁定 0 / 5')).toBeTruthy();
  });

  it('asks before unbinding and says what happens to that device', async () => {
    state = { ...state, devices: [device('遺失的手機'), device('我的筆電', { current: true })] };
    serve(); show();
    await screen.findByText('遺失的手機');
    fireEvent.click(screen.getAllByRole('button', { name: '解除綁定' })[0]!);
    expect(await screen.findByText('解除後，「遺失的手機」會立刻登出，要再使用必須重新登入。')).toBeTruthy();
    expect(requests.some(request => request.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: '解除綁定' }).at(-1)!);
    expect(await screen.findByText('已解除「遺失的手機」的綁定，該裝置已登出。')).toBeTruthy();
    expect(requests.find(request => request.method === 'DELETE')?.path).toBe('/api/auth/devices/id-%E9%81%BA%E5%A4%B1%E7%9A%84%E6%89%8B%E6%A9%9F');
    await waitFor(() => expect(screen.getByText('已綁定 1 / 5')).toBeTruthy());

    fireEvent.click(screen.getAllByRole('button', { name: '解除綁定' })[0]!);
    expect(await screen.findByText(/解除後，此裝置仍保持登入/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: '解除綁定' }).at(-1)!);
    expect(await screen.findByText('已解除此裝置的綁定；此裝置仍保持登入，並回到一般的登入期限。')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: '綁定此裝置' })).toBeTruthy());
  });
});
