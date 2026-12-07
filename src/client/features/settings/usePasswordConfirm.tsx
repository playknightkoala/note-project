import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Alert, Button, Group, Modal, PasswordInput, Stack, Text } from '@mantine/core';
import { useConfirmPassword } from '../../api/auth.ts';
import { errorText, isApiError } from '../../api/client.ts';
import { useUpdateGuard } from '../../updates/guards.ts';

/**
 * For actions the server only accepts shortly after the password was entered (administrator actions). `run` tries the
 * action; when the server answers `reauth_required` it asks for the password in `dialog`, and tries once more after
 * the server has accepted it. Closing the dialog rejects with the server's refusal. Render `dialog` in the component.
 */
export function usePasswordConfirm(): { run: <T>(action: () => Promise<T>) => Promise<T>; asking: boolean; dialog: ReactNode } {
  const confirm = useConfirmPassword();
  const [pending, setPending] = useState<{ proceed: () => void; cancel: () => void } | null>(null);
  const [password, setPassword] = useState('');
  useUpdateGuard(() => { if (pending) throw new Error('請先完成或關閉確認密碼的視窗，再更新。'); });

  const run = async <T,>(action: () => Promise<T>): Promise<T> => {
    try { return await action(); } catch (error) {
      if (!isApiError(error) || error.code !== 'reauth_required') throw error;
      await new Promise<void>((proceed, reject) => { confirm.reset(); setPassword(''); setPending({ proceed, cancel: () => reject(error) }); });
      return action();
    }
  };
  const settle = (how: 'proceed' | 'cancel') => { const waiting = pending; setPending(null); setPassword(''); waiting?.[how](); };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    confirm.mutate(password, { onSuccess: () => settle('proceed') });
  };

  const dialog = <Modal opened={pending !== null} onClose={() => settle('cancel')} title="確認密碼" centered>
    <form onSubmit={submit}>
      <Stack gap="md">
        <Text size="sm">管理操作需要再輸入一次密碼，確認是本人。確認後 10 分鐘內不會再詢問。</Text>
        {confirm.error && <Alert color="red" variant="light">{errorText(confirm.error)}</Alert>}
        <PasswordInput label="密碼" autoComplete="current-password" required data-autofocus value={password} onChange={e => setPassword(e.currentTarget.value)} />
        <Group justify="flex-end">
          <Button variant="default" onClick={() => settle('cancel')}>取消</Button>
          <Button type="submit" loading={confirm.isPending}>確認</Button>
        </Group>
      </Stack>
    </form>
  </Modal>;
  return { run, asking: pending !== null, dialog };
}
