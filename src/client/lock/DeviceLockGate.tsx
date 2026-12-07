import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Alert, Anchor, Box, Button, Center, Group, Paper, PasswordInput, Stack, Text, Title } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { MAX_PIN_FAILURES, PIN_LENGTH } from '@shared/api';
import { AUTH_LOST_EVENT, DEVICE_LOCKED_EVENT, api, errorText } from '../api/client.ts';
import { canReachServer } from '../offline/connection.ts';
import { syncNotes } from '../offline/notes.ts';
import { lockSnapshot, onDeviceUnlocked, subscribeLock, unlockDevice, watchDeviceLock } from './deviceLock.ts';

export const lockAfterLabels: Record<number, string> = { 0: '每次開啟時', 300: '5 分鐘', 600: '10 分鐘', 1800: '30 分鐘', 3600: '1 小時' };

/**
 * Around everything behind login: while this bound device is locked, the lock screen is all there is. What was open
 * before stays mounted underneath (hidden), so nothing half-entered is lost by the device locking; on a page that
 * loads locked, nothing is mounted until the PIN is entered.
 */
export function DeviceLockGate({ children }: { children: ReactNode }) {
  const lock = useSyncExternalStore(subscribeLock, lockSnapshot);
  const queryClient = useQueryClient();
  const shown = useRef(false);
  useEffect(() => watchDeviceLock(), []);
  // Whatever was asked for while locked was not sent: ask again, and send what is waiting.
  useEffect(() => onDeviceUnlocked(() => { void queryClient.invalidateQueries(); void syncNotes({ force: true }); }), [queryClient]);
  // The server says this device is locked. When this tab did not even know it was a bound device (it was bound
  // from somewhere this tab did not hear of), asking who is signed in tells it.
  useEffect(() => {
    const asked = () => { void queryClient.invalidateQueries({ queryKey: ['me'] }); };
    window.addEventListener(DEVICE_LOCKED_EVENT, asked);
    return () => window.removeEventListener(DEVICE_LOCKED_EVENT, asked);
  }, [queryClient]);
  if (!lock.locked) shown.current = true;
  return <>
    {shown.current && <div style={{ display: lock.locked ? 'none' : 'contents' }} aria-hidden={lock.locked || undefined}>{children}</div>}
    {lock.locked && <LockScreen />}
  </>;
}

function LockScreen() {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const online = canReachServer();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || pin.length === 0) return;
    setBusy(true); setError(null);
    unlockDevice(pin).catch((failure: unknown) => { setError(errorText(failure)); setPin(''); }).finally(() => setBusy(false));
  };
  // Forgot the PIN: sign this browser out. What is not synced yet stays on the device for the same account's next sign-in.
  const usePassword = () => {
    setBusy(true); setError(null);
    api<void>('POST', '/api/auth/logout')
      .then(() => { window.dispatchEvent(new Event(AUTH_LOST_EVENT)); }, () => { setError('需要連線才能改用密碼登入。'); setLeaving(false); })
      .finally(() => setBusy(false));
  };

  return <Box pos="fixed" inset={0} bg="var(--mantine-color-body)" style={{ zIndex: 10000, overflow: 'auto' }} role="dialog" aria-modal="true" aria-label="裝置已鎖定">
    <Center mih="100%" p="md">
      <Paper withBorder radius="md" p="xl" w="100%" maw={360}>
        <form onSubmit={submit}>
          <Stack gap="md">
            <Group gap="xs"><Lock size={20} aria-hidden /><Title order={3}>裝置已鎖定</Title></Group>
            <Text size="sm" c="dimmed">輸入此裝置的 {PIN_LENGTH} 位數 PIN 以繼續。</Text>
            {!online && <Alert color="yellow" variant="light">目前沒有連線：解鎖後只能使用已下載到此裝置的內容。</Alert>}
            {error && <Alert color="red" variant="light">{error}</Alert>}
            <PasswordInput label="PIN" inputMode="numeric" autoComplete="off" maxLength={PIN_LENGTH} required autoFocus value={pin}
              onChange={e => setPin(e.currentTarget.value.replace(/\D/g, ''))} />
            <Button type="submit" loading={busy} fullWidth>解鎖</Button>
            {leaving
              ? <Stack gap="xs">
                <Text size="sm">改用密碼登入會登出這個瀏覽器並解除綁定；尚未同步的修改會留在此裝置，以同一個帳號登入後繼續同步。之後要重新綁定並設定新的 PIN。</Text>
                <Group justify="flex-end" gap="xs">
                  <Button variant="default" size="xs" onClick={() => setLeaving(false)}>取消</Button>
                  <Button color="red" size="xs" loading={busy} onClick={usePassword}>登出並改用密碼</Button>
                </Group>
              </Stack>
              : <Text size="xs" c="dimmed">連續輸入錯誤 {MAX_PIN_FAILURES} 次會解除此裝置的綁定。<Anchor component="button" type="button" size="xs" onClick={() => setLeaving(true)}>忘記 PIN？</Anchor></Text>}
          </Stack>
        </form>
      </Paper>
    </Center>
  </Box>;
}
