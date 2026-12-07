import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Center, Loader } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { Navigate, useLocation } from 'react-router';
import { AUTH_LOST_EVENT, setCsrfToken } from '../../api/client.ts';
import { authKeys, useMe } from '../../api/auth.ts';
import { detachOfflineUser, revokeOfflineEntry } from '../../offline/notes.ts';
import { clearDeviceLock } from '../../lock/deviceLock.ts';
import { DeviceLockGate } from '../../lock/DeviceLockGate.tsx';
import { OFFLINE_EVENT, readLocal } from '../../offline/storage.ts';
import type { UserDto } from '@shared/api';

function clearSession(client: QueryClient): void {
  setCsrfToken(null);
  void client.cancelQueries();
  // Keep the account query itself so mounted observers see the sign-out before the private data is removed.
  client.setQueryData(authKeys.me, null);
  client.removeQueries({ predicate: query => query.queryKey[0] !== authKeys.me[0] });
  client.getMutationCache().clear();
}

/** Gate for everything behind login; a 401 anywhere drops the cached user and returns to the login page. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const location = useLocation();
  useEffect(() => {
    const lost = () => { void revokeOfflineEntry(); clearDeviceLock(); clearSession(queryClient); };
    window.addEventListener(AUTH_LOST_EVENT, lost);
    return () => window.removeEventListener(AUTH_LOST_EVENT, lost);
  }, [queryClient]);
  useEffect(() => {
    let active = true;
    const changed = () => { void readLocal<UserDto>('user').then(cached => {
      // Another tab signed out or signed in as someone else: this tab must stop syncing for the old account too.
      if (active && me.data && cached?.id !== me.data.id) { detachOfflineUser(); clearSession(queryClient); }
    }).catch(() => {}); };
    window.addEventListener(OFFLINE_EVENT, changed);
    return () => { active = false; window.removeEventListener(OFFLINE_EVENT, changed); };
  }, [queryClient, me.data]);
  if (me.isPending) return <Center h="100vh"><Loader size="sm" /></Center>;
  if (!me.data) {
    const next = location.pathname === '/' ? '' : `?next=${encodeURIComponent(location.pathname + location.search)}`;
    return <Navigate to={`/login${next}`} replace />;
  }
  return <DeviceLockGate>{children}</DeviceLockGate>;
}
