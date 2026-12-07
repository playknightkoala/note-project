// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AdminUserDto, InviteDto, UserDto } from '../../src/shared/api.ts';
import { AdminInvites } from '../../src/client/features/settings/AdminInvites.tsx';
import { AdminUsers } from '../../src/client/features/settings/AdminUsers.tsx';

const reply = (status: number, body?: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const REAUTH = { error: { code: 'reauth_required', message: '這項操作需要再輸入一次密碼確認。' } };
const PASSWORD = 'correct horse battery';
const invite: InviteDto = { id: 'invite-1', note: null, createdAt: 1_800_000_000_000, expiresAt: 4_000_000_000_000, usedAt: null, usedBy: null, revokedAt: null };
const me: UserDto = { id: 'admin-1', email: 'admin@example.test', username: null, displayName: '管理者', role: 'admin', createdAt: 1 };
const member: AdminUserDto = { id: 'member-1', email: 'member@example.test', username: null, displayName: '成員', role: 'user', createdAt: 2, disabledAt: null, pageCount: 0 };

let client: QueryClient;
/** Whether this session has entered the password recently, as the server sees it. */
let confirmed: boolean;
let invites: InviteDto[];
let users: AdminUserDto[];
const requests: { method: string; path: string; body?: unknown }[] = [];
function serve() {
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET', body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined;
    requests.push({ method, path, body });
    if (method === 'GET' && path === '/api/admin/invites') return reply(200, { invites });
    if (method === 'GET' && path === '/api/admin/users') return reply(200, { users });
    if (method === 'GET' && path === '/api/auth/me') return reply(200, { user: me, csrfToken: 'csrf' });
    if (method === 'POST' && path === '/api/auth/confirm') {
      if ((body as { password: string }).password !== PASSWORD) return reply(400, { error: { code: 'bad_request', message: '密碼不正確。' } });
      confirmed = true;
      return reply(204);
    }
    if (method === 'POST' && path === '/api/admin/invites') {
      if (!confirmed) return reply(403, REAUTH);
      invites = [...invites, { ...invite, id: 'invite-2' }];
      return reply(201, { code: 'THE-CODE', invite: invites.at(-1) });
    }
    if (method === 'PATCH' && path === '/api/admin/users/member-1') {
      if (!confirmed) return reply(403, REAUTH);
      users = users.map(user => user.id === 'member-1' ? { ...user, ...(body as { role?: 'admin' | 'user' }) } : user);
      return reply(200, { user: users.find(user => user.id === 'member-1') });
    }
    if (method === 'DELETE' && path === '/api/admin/invites/invite-1') { invites = invites.map(item => ({ ...item, revokedAt: 1_800_000_100_000 })); return reply(204); }
    throw new Error(`unexpected request: ${method} ${path}`);
  }));
}
const show = (node: React.ReactNode) => render(<MantineProvider env="test"><QueryClientProvider client={client}>{node}</QueryClientProvider></MantineProvider>);
const passwordInput = () => screen.getAllByLabelText(/^密碼/).find(node => node.tagName === 'INPUT') as HTMLInputElement;
const sent = (method: string, path: string) => requests.filter(request => request.method === method && request.path === path);

beforeEach(() => {
  requests.length = 0; confirmed = false; invites = [invite]; users = [{ ...me, disabledAt: null, pageCount: 3 }, member];
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); client.clear(); vi.unstubAllGlobals(); });

describe('administrator actions that need the password again', () => {
  it('asks for the password when an invite is refused, then creates it', async () => {
    serve(); show(<AdminInvites />);
    fireEvent.click(await screen.findByRole('button', { name: '產生邀請碼' }));
    expect(await screen.findByText('管理操作需要再輸入一次密碼，確認是本人。確認後 10 分鐘內不會再詢問。')).toBeTruthy();
    // While it is asking, the refusal is not shown as an error.
    expect(screen.queryByText(REAUTH.error.message)).toBeNull();

    fireEvent.change(passwordInput(), { target: { value: 'wrong password' } });
    fireEvent.click(screen.getByRole('button', { name: '確認' }));
    expect(await screen.findByText('密碼不正確。')).toBeTruthy();
    expect(sent('POST', '/api/admin/invites')).toHaveLength(1);

    fireEvent.change(passwordInput(), { target: { value: PASSWORD } });
    fireEvent.click(screen.getByRole('button', { name: '確認' }));
    expect(await screen.findByText('新的邀請連結')).toBeTruthy();
    expect(screen.getByText(/\/register\?invite=THE-CODE$/)).toBeTruthy();
    expect(sent('POST', '/api/admin/invites')).toHaveLength(2);
    expect(sent('POST', '/api/auth/confirm').map(request => request.body)).toEqual([{ password: 'wrong password' }, { password: PASSWORD }]);
    await waitFor(() => expect(screen.queryByText('管理操作需要再輸入一次密碼，確認是本人。確認後 10 分鐘內不會再詢問。')).toBeNull());

    // Confirmed now: the next one goes straight through.
    fireEvent.click(screen.getByRole('button', { name: '產生邀請碼' }));
    await waitFor(() => expect(sent('POST', '/api/admin/invites')).toHaveLength(3));
    expect(sent('POST', '/api/auth/confirm')).toHaveLength(2);
  });

  it('does nothing when the password dialog is closed, and says why', async () => {
    serve(); show(<AdminInvites />);
    fireEvent.click(await screen.findByRole('button', { name: '產生邀請碼' }));
    await screen.findByText('管理操作需要再輸入一次密碼，確認是本人。確認後 10 分鐘內不會再詢問。');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(await screen.findByText(REAUTH.error.message)).toBeTruthy();
    expect(sent('POST', '/api/admin/invites')).toHaveLength(1);
    expect(sent('POST', '/api/auth/confirm')).toHaveLength(0);
    expect(screen.queryByText('新的邀請連結')).toBeNull();
    // Taking an invite back needs no password.
    fireEvent.click(screen.getByRole('button', { name: '撤銷邀請碼' }));
    await waitFor(() => expect(sent('DELETE', '/api/admin/invites/invite-1')).toHaveLength(1));
    expect(await screen.findByText('已撤銷')).toBeTruthy();
  });

  it('asks before changing a role too', async () => {
    serve(); show(<AdminUsers />);
    fireEvent.click(await screen.findByRole('button', { name: '設為管理者' }));
    await screen.findByText('管理操作需要再輸入一次密碼，確認是本人。確認後 10 分鐘內不會再詢問。');
    expect(users.find(user => user.id === 'member-1')?.role).toBe('user');
    fireEvent.change(passwordInput(), { target: { value: PASSWORD } });
    fireEvent.click(screen.getByRole('button', { name: '確認' }));
    expect(await screen.findByRole('button', { name: '降為一般' })).toBeTruthy();
    expect(sent('PATCH', '/api/admin/users/member-1').map(request => request.body)).toEqual([{ role: 'admin' }, { role: 'admin' }]);
  });
});
