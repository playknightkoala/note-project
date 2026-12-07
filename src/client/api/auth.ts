import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AdminUserDto, AuthStatusDto, DeviceBindInput, DeviceDto, DeviceUnlockDto, DevicesDto, InviteDto, LoginInput, RegisterInput, SessionDto, UserDto } from '@shared/api';
import { api, isApiError, setCsrfToken } from './client.ts';
import { cachedUser, forgetOfflineData, rememberUser, revokeOfflineEntry, transient, unsyncedWork } from '../offline/notes.ts';
import { adoptBinding, applyLocalUser, applyServerState, clearDeviceLock, setLocalLockAfter } from '../lock/deviceLock.ts';

export const authKeys = { me: ['me'] as const, status: ['auth', 'status'] as const, users: ['admin', 'users'] as const, invites: ['admin', 'invites'] as const, devices: ['auth', 'devices'] as const };

async function fetchMe({ signal }: { signal: AbortSignal }): Promise<UserDto | null> {
  try {
    const session = await api<SessionDto>('GET', '/api/auth/me', { cache: 'no-store', signal });
    signal.throwIfAborted();
    setCsrfToken(session.csrfToken);
    applyServerState(session.user.id, session.device);
    await rememberUser(session.user);
    return session.user;
  } catch (error) {
    signal.throwIfAborted();
    if (isApiError(error, 401)) { setCsrfToken(null); clearDeviceLock(); await revokeOfflineEntry(); return null; }
    if (transient(error)) { const cached = await cachedUser(signal); if (cached) { applyLocalUser(cached.id); return cached; } }
    throw error;
  }
}

export function useMe() {
  return useQuery({ queryKey: authKeys.me, queryFn: fetchMe, networkMode: 'always', staleTime: 5 * 60 * 1000, retry: false });
}

export function useAuthStatus() {
  return useQuery({ queryKey: authKeys.status, queryFn: () => api<AuthStatusDto>('GET', '/api/auth/status'), staleTime: 60_000 });
}

function useSessionMutation<TInput>(path: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: TInput) => api<SessionDto>('POST', path, { json: input }),
    onSuccess: async session => {
      setCsrfToken(session.csrfToken);
      // A new sign-in is never a bound device, whatever this browser was before.
      applyServerState(session.user.id, session.device);
      queryClient.clear();
      await rememberUser(session.user);
      queryClient.setQueryData(authKeys.me, session.user);
      void queryClient.invalidateQueries({ queryKey: authKeys.status });
    },
  });
}

export const useLogin = () => useSessionMutation<LoginInput>('/api/auth/login');
export const useRegister = () => useSessionMutation<RegisterInput>('/api/auth/register');

export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      if ((await unsyncedWork()).total > 0) throw new Error('此裝置仍有尚未同步的筆記、資料庫或留言修改，或待上傳的附件。請先同步，或在「離線與同步」匯出並捨棄後，再登出。');
      await api<void>('POST', '/api/auth/logout');
      await forgetOfflineData();
    },
    onSuccess: () => { setCsrfToken(null); clearDeviceLock(); queryClient.clear(); },
  });
}

export function useChangePassword() {
  return useMutation({ mutationFn: (input: { currentPassword: string; newPassword: string }) => api<void>('POST', '/api/auth/password', { json: input }) });
}

/** Enters the password again on this session; the server then accepts administrator actions for ten minutes. */
export function useConfirmPassword() {
  return useMutation({ mutationFn: (password: string) => api<void>('POST', '/api/auth/confirm', { json: { password } }) });
}

/** The browsers this account keeps signed in without the usual limits, and whether this connection may add one. */
export function useDevices() {
  return useQuery({ queryKey: authKeys.devices, queryFn: () => api<DevicesDto>('GET', '/api/auth/devices') });
}

/**
 * Binds this browser with a PIN of its own. The server answers with a new session cookie and the unlock token of the
 * device, which starts unlocked; the CSRF token stays the same.
 */
export function useBindDevice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: DeviceBindInput) => api<{ device: DeviceDto } & DeviceUnlockDto>('POST', '/api/auth/devices', { json: input }),
    onSuccess: (result, input) => {
      const user = queryClient.getQueryData<UserDto | null>(authKeys.me);
      if (user) adoptBinding(user.id, input.pin, result);
      // The session was re-issued: asking for it again also rewrites this device's sign-in record, in case a request
      // that was under way with the old cookie was refused and cleared it.
      void queryClient.invalidateQueries({ queryKey: authKeys.me });
      return queryClient.invalidateQueries({ queryKey: authKeys.devices });
    },
  });
}

/** After how long without input this bound device asks for its PIN again. */
export function useDeviceLockAfter() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (lockAfter: number) => api<{ lockAfter: number }>('PATCH', '/api/auth/devices/current', { json: { lockAfter } }),
    onSuccess: result => { setLocalLockAfter(result.lockAfter); return queryClient.invalidateQueries({ queryKey: authKeys.devices }); },
  });
}

/** Unbinds a device: another one is signed out at once, this one stays signed in as an ordinary session. */
export function useUnbindDevice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>('DELETE', `/api/auth/devices/${encodeURIComponent(id)}`),
    // Unbinding this browser itself ends its lock: asking who is signed in tells it so.
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: authKeys.me }); return queryClient.invalidateQueries({ queryKey: authKeys.devices }); },
  });
}

export function useUpdateProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { displayName?: string; username?: string | null }) => api<SessionDto>('PATCH', '/api/auth/profile', { json: input }),
    onSuccess: session => queryClient.setQueryData(authKeys.me, session.user),
  });
}

export function useAdminUsers() {
  return useQuery({ queryKey: authKeys.users, queryFn: async () => (await api<{ users: AdminUserDto[] }>('GET', '/api/admin/users')).users });
}

export function useUpdateUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: { id: string; disabled?: boolean; role?: 'admin' | 'user' }) => api<{ user: AdminUserDto }>('PATCH', `/api/admin/users/${id}`, { json: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: authKeys.users }),
  });
}

export function useInvites() {
  return useQuery({ queryKey: authKeys.invites, queryFn: async () => (await api<{ invites: InviteDto[] }>('GET', '/api/admin/invites')).invites });
}

export function useCreateInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { expiresInHours: number; note?: string }) => api<{ code: string; invite: InviteDto }>('POST', '/api/admin/invites', { json: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: authKeys.invites }),
  });
}

export function useRevokeInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>('DELETE', `/api/admin/invites/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: authKeys.invites }),
  });
}
