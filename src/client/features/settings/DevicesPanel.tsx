import { useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Badge, Button, Group, List, Modal, NativeSelect, PasswordInput, Stack, Table, Text, TextInput } from '@mantine/core';
import { LOCK_AFTER_OPTIONS, MAX_BOUND_DEVICES, MAX_PIN_FAILURES, PIN_LENGTH, pinSchema } from '@shared/api';
import type { DeviceDto } from '@shared/api';
import { describeAgentKey, describeUserAgent } from '@shared/userAgent';
import { useBindDevice, useDeviceLockAfter, useDevices, useUnbindDevice } from '../../api/auth.ts';
import { errorText } from '../../api/client.ts';
import { useUpdateGuard } from '../../updates/guards.ts';
import { lockAfterLabels } from '../../lock/DeviceLockGate.tsx';
import { lockDevice } from '../../lock/deviceLock.ts';

/** A badge inside a table cell: the cell must count the whole label in its width, or a narrow table lets it spill into the next column. */
const TAG = { style: { flexShrink: 0 }, styles: { label: { overflow: 'visible' } } } as const;
const lockAfterChoices = LOCK_AFTER_OPTIONS.map(seconds => ({ value: String(seconds), label: lockAfterLabels[seconds]! }));
const digits = (value: string) => value.replace(/\D/g, '').slice(0, PIN_LENGTH);
const formatTime = (value: number) => new Date(value).toLocaleString('zh-TW', { hour12: false });
/** The address it was last used from, and how many there were in all. */
function recentAddress(device: DeviceDto): string {
  const addresses = new Set(device.activity.map(use => use.ip));
  const latest = device.activity[0]?.ip ?? device.ip ?? '—';
  return addresses.size > 1 ? `${latest} 等 ${addresses.size} 個` : latest;
}

/**
 * The browsers this account keeps signed in: bind the one in use (password required), unbind any of them, and see
 * where each was used from. A cookie copied off a device looks like that device to the server; here its owner can
 * notice it.
 */
export function DevicesPanel() {
  const devices = useDevices();
  const bind = useBindDevice();
  const unbind = useUnbindDevice();
  const lockAfter = useDeviceLockAfter();
  const [form, setForm] = useState<{ name: string; password: string; pin: string; pinAgain: string; lockAfter: number } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<DeviceDto | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useUpdateGuard(() => { if (form?.password || form?.pin) throw new Error('請先完成或關閉綁定裝置的視窗，再更新。'); });

  const list = devices.data?.devices ?? [];
  const limit = devices.data?.limit ?? MAX_BOUND_DEVICES;
  const current = list.find(device => device.current);
  const bound = current !== undefined;
  const viewing = list.find(device => device.id === viewingId) ?? null;
  const suspicious = list.filter(device => device.agentChanged);
  const blocked = !devices.data ? null
    : !devices.data.canBind ? '需要 HTTPS 連線才能綁定裝置。'
      : list.length >= limit ? `已綁定 ${limit} 個裝置，請先解除其中一個。` : null;

  const openForm = () => { bind.reset(); setNotice(null); setFormError(null); setForm({ name: describeUserAgent(navigator.userAgent), password: '', pin: '', pinAgain: '', lockAfter: 300 }); };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    const pin = pinSchema.safeParse(form.pin);
    if (!pin.success) { setFormError(pin.error.issues[0]?.message ?? 'PIN 必須是 6 位數字'); return; }
    if (form.pin !== form.pinAgain) { setFormError('兩次輸入的 PIN 不一致。'); return; }
    setFormError(null);
    bind.mutate({ name: form.name, password: form.password, pin: form.pin, lockAfter: form.lockAfter as typeof LOCK_AFTER_OPTIONS[number] }, {
      onSuccess: () => { setForm(null); setNotice('已綁定此裝置，之後不會再要求這個瀏覽器重新登入；鎖定後以 PIN 解鎖。'); },
    });
  };
  const confirmRemove = () => {
    if (!removing) return;
    const target = removing;
    unbind.mutate(target.id, {
      onSuccess: () => { setRemoving(null); setNotice(target.current ? '已解除此裝置的綁定；此裝置仍保持登入，並回到一般的登入期限。' : `已解除「${target.name}」的綁定，該裝置已登出。`); },
    });
  };

  return <Stack gap="lg">
    <Stack gap="xs" maw={640}>
      <Text size="sm" c="dimmed">一般的登入在 30 天未使用或登入滿 90 天後需要重新登入；已綁定的裝置不受這兩個期限限制。</Text>
      <Text size="sm" c="dimmed">綁定的是這個瀏覽器：清除瀏覽器資料或改用其他瀏覽器都需要重新綁定，超過 400 天沒有使用的裝置會自動解除。</Text>
      <Group gap="sm" align="center">
        <Text size="sm" fw={500}>已綁定 {list.length} / {limit}</Text>
        {devices.data && (bound
          ? <Badge color="green">此裝置已綁定</Badge>
          : <Button size="xs" onClick={openForm} disabled={blocked !== null}>綁定此裝置</Button>)}
      </Group>
      {!bound && blocked && <Text size="sm" c="dimmed">{blocked}</Text>}
      {current && <Group gap="sm" align="flex-end">
        <NativeSelect label="此裝置自動鎖定" description="沒有操作多久後要再輸入 PIN" data={lockAfterChoices} value={String(current.lockAfter)} disabled={lockAfter.isPending}
          onChange={event => { setNotice(null); lockAfter.mutate(Number(event.currentTarget.value)); }} w={220} />
        <Button variant="default" onClick={() => lockDevice()}>立即鎖定</Button>
      </Group>}
      {current && <Text size="xs" c="dimmed">
        {current.lockAfter === 0 ? '每次開啟或重新整理網站都要輸入 PIN；開著不操作超過 5 分鐘也會鎖定。' : `超過 ${lockAfterLabels[current.lockAfter] ?? ''}沒有操作就會鎖定，包含關閉後再開啟。`}
        要更換 PIN，請解除此裝置的綁定後重新綁定。
      </Text>}
      {lockAfter.error && <Alert color="red" variant="light">{errorText(lockAfter.error)}</Alert>}
    </Stack>
    {notice && <Alert color="green" variant="light" withCloseButton closeButtonLabel="關閉" onClose={() => setNotice(null)}>{notice}</Alert>}
    {devices.error && <Alert color="red" variant="light">{errorText(devices.error)}</Alert>}
    {suspicious.length > 0 && <Alert color="red" variant="light" title="有裝置被不同的瀏覽器使用過">
      {suspicious.map(device => `「${device.name}」`).join('、')}的登入曾經由綁定時以外的瀏覽器使用，請查看使用紀錄。如果不是你本人，請解除綁定並變更密碼。
    </Alert>}
    {list.length > 0 && <Table.ScrollContainer minWidth={920}><Table striped highlightOnHover withTableBorder style={{ whiteSpace: 'nowrap' }}>
      <Table.Thead><Table.Tr><Table.Th>名稱</Table.Th><Table.Th>瀏覽器</Table.Th><Table.Th>最後使用</Table.Th><Table.Th>最近的位址</Table.Th><Table.Th>自動鎖定</Table.Th><Table.Th>綁定時間</Table.Th><Table.Th></Table.Th></Table.Tr></Table.Thead>
      <Table.Tbody>
        {list.map(device => <Table.Tr key={device.id}>
          <Table.Td><Group gap="xs" wrap="nowrap">
            {device.name}
            {device.current && <Badge size="sm" variant="light" {...TAG}>此裝置</Badge>}
            {device.agentChanged && <Badge size="sm" color="red" {...TAG}>其他瀏覽器使用過</Badge>}
          </Group></Table.Td>
          <Table.Td>{describeAgentKey(device.agent)}</Table.Td>
          <Table.Td>{formatTime(device.lastSeenAt)}</Table.Td>
          <Table.Td>{recentAddress(device)}</Table.Td>
          <Table.Td>{lockAfterLabels[device.lockAfter] ?? '—'}</Table.Td>
          <Table.Td>{formatTime(device.boundAt)}</Table.Td>
          <Table.Td><Group gap="xs" wrap="nowrap">
            <Button size="compact-xs" variant="light" onClick={() => setViewingId(device.id)}>使用紀錄</Button>
            <Button size="compact-xs" variant="light" color="red" onClick={() => { unbind.reset(); setNotice(null); setRemoving(device); }}>解除綁定</Button>
          </Group></Table.Td>
        </Table.Tr>)}
      </Table.Tbody>
    </Table></Table.ScrollContainer>}

    <Modal opened={form !== null} onClose={() => setForm(null)} title="綁定此裝置" centered>
      {form && <form onSubmit={submit}>
        <Stack gap="md">
          <Alert color="yellow" variant="light" title="綁定前請確認">
            <List size="sm" spacing={4}>
              <List.Item>只在自己的裝置上綁定，不要在公用或他人的電腦上綁定。</List.Item>
              <List.Item>綁定後，能使用這個瀏覽器的人都能開啟你的筆記；請為裝置設定螢幕鎖。</List.Item>
              <List.Item>裝置遺失時，從其他裝置到這一頁解除綁定，或變更密碼。</List.Item>
              <List.Item>PIN 連續輸入錯誤 {MAX_PIN_FAILURES} 次會解除綁定，之後要用密碼重新登入。</List.Item>
            </List>
          </Alert>
          {(formError ?? bind.error) && <Alert color="red" variant="light">{formError ?? errorText(bind.error)}</Alert>}
          <TextInput label="裝置名稱" description="方便之後在清單中辨認" required maxLength={60} value={form.name} onChange={e => setForm({ ...form, name: e.currentTarget.value })} />
          <PasswordInput label="密碼" description="請再輸入一次密碼以確認是本人" autoComplete="current-password" required value={form.password} onChange={e => setForm({ ...form, password: e.currentTarget.value })} />
          <Group grow align="flex-start">
            <PasswordInput label="裝置 PIN" description={`${PIN_LENGTH} 位數字，只用於這個裝置`} inputMode="numeric" autoComplete="off" maxLength={PIN_LENGTH} required value={form.pin} onChange={e => setForm({ ...form, pin: digits(e.currentTarget.value) })} />
            <PasswordInput label="確認 PIN" description="再輸入一次" inputMode="numeric" autoComplete="off" maxLength={PIN_LENGTH} required value={form.pinAgain} onChange={e => setForm({ ...form, pinAgain: digits(e.currentTarget.value) })} />
          </Group>
          <NativeSelect label="自動鎖定" description="沒有操作多久後要再輸入 PIN；沒有連線時也能用 PIN 解鎖" data={lockAfterChoices} value={String(form.lockAfter)} onChange={e => setForm({ ...form, lockAfter: Number(e.currentTarget.value) })} />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setForm(null)}>取消</Button>
            <Button type="submit" loading={bind.isPending}>綁定</Button>
          </Group>
        </Stack>
      </form>}
    </Modal>

    <Modal opened={removing !== null} onClose={() => setRemoving(null)} title="解除綁定" centered>
      {removing && <Stack gap="md">
        <Text size="sm">
          {removing.current
            ? '解除後，此裝置仍保持登入，但會回到一般的登入期限（30 天未使用或登入滿 90 天後需要重新登入）。'
            : `解除後，「${removing.name}」會立刻登出，要再使用必須重新登入。`}
        </Text>
        {unbind.error && <Alert color="red" variant="light">{errorText(unbind.error)}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setRemoving(null)}>取消</Button>
          <Button color="red" loading={unbind.isPending} onClick={confirmRemove}>解除綁定</Button>
        </Group>
      </Stack>}
    </Modal>

    <Modal opened={viewing !== null} onClose={() => setViewingId(null)} title={viewing ? `「${viewing.name}」的使用紀錄` : '使用紀錄'} size="xl" centered>
      {viewing && <Stack gap="md">
        <Text size="sm" c="dimmed">這個綁定最近被使用時的位址與瀏覽器，最多保留 20 筆。換網路（行動網路、不同的 Wi-Fi）會出現不同的位址，屬於正常情況。</Text>
        <Text size="sm" c="dimmed">如果出現你不認得的位址或瀏覽器，可能是登入憑證被複製到別處使用，請解除綁定並變更密碼。</Text>
        <Table.ScrollContainer minWidth={520}><Table withTableBorder style={{ whiteSpace: 'nowrap' }}>
          <Table.Thead><Table.Tr><Table.Th>位址</Table.Th><Table.Th>瀏覽器</Table.Th><Table.Th>最早</Table.Th><Table.Th>最近</Table.Th></Table.Tr></Table.Thead>
          <Table.Tbody>
            {viewing.activity.map(use => <Table.Tr key={`${use.ip} ${use.agent}`}>
              <Table.Td><Group gap="xs" wrap="nowrap">
                {use.ip}
                {use.ip === viewing.ip && use.agent === viewing.agent && <Badge size="sm" variant="light" color="gray" {...TAG}>綁定時</Badge>}
              </Group></Table.Td>
              <Table.Td><Group gap="xs" wrap="nowrap">
                {describeAgentKey(use.agent)}
                {use.agent !== viewing.agent && <Badge size="sm" color="red" {...TAG}>不同的瀏覽器</Badge>}
              </Group></Table.Td>
              <Table.Td>{formatTime(use.firstSeenAt)}</Table.Td>
              <Table.Td>{formatTime(use.lastSeenAt)}</Table.Td>
            </Table.Tr>)}
          </Table.Tbody>
        </Table></Table.ScrollContainer>
      </Stack>}
    </Modal>
  </Stack>;
}
