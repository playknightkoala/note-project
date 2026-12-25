// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PageResponse, UserDto } from '../../src/shared/api.ts';
import { pageClosed, pageClosing, usePage, usePatchPage } from '../../src/client/api/pages.ts';
import { useAutosave } from '../../src/client/features/page/useAutosave.ts';
import { cachePage, forgetOfflineData, offlineNote, rememberUser, saveLocalContent } from '../../src/client/offline/notes.ts';

const account: UserDto = { id: crypto.randomUUID(), email: 'synthetic@example.test', username: null, displayName: '測試帳號', role: 'user', createdAt: 0 };
const pageOf = (): PageResponse => ({
  page: { id: crypto.randomUUID(), parentId: null, databaseId: crypto.randomUUID(), kind: 'row', version: 1, title: '資料列', content: [{ id: 'opened' }], createdAt: 0, updatedAt: 0, isFavorite: false, trashedAt: null, icon: null, coverUrl: null, coverPosition: 50, fullWidth: false },
  breadcrumbs: [],
});
const tick = (ms = 30) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

beforeEach(async () => {
  vi.stubGlobal('BroadcastChannel', undefined);
  // No connection: a page is read from the copy on this device, which is where an editor stores its text first.
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
  await forgetOfflineData();
  await rememberUser(account);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** Two views of the same page that replace each other in one render, as a row's side panel and its full page do. */
function harness(id: string) {
  const client = new QueryClient();
  const seen: Record<'panel' | 'full', (string | undefined)[]> = { panel: [], full: [] };
  const View = ({ name }: { name: 'panel' | 'full' }) => {
    const page = usePage(id);
    seen[name].push(page.isPending ? undefined : JSON.stringify(page.data?.page.content));
    return null;
  };
  const Host = ({ view }: { view: 'panel' | 'full' }): ReactNode => <QueryClientProvider client={client}>{view === 'panel' ? <View key="panel" name="panel" /> : <View key="full" name="full" />}</QueryClientProvider>;
  const screen = render(<Host view="panel" />);
  return { seen, show: (view: 'panel' | 'full') => screen.rerender(<Host view={view} />) };
}

it('loads the page again when another view of it opens, instead of handing out what the earlier view loaded', async () => {
  const response = pageOf(), opened = await cachePage(response);
  const views = harness(response.page.id);
  await waitFor(() => expect(views.seen.panel.at(-1)).toBe('[{"id":"opened"}]'));
  // The panel's editor stores what was typed in it; the page as loaded for the panel is now out of date.
  await saveLocalContent(response.page.id, [{ id: 'opened' }, { id: 'typed-in-the-panel' }], opened.localRevision);
  views.show('full');
  await waitFor(() => expect(views.seen.full.at(-1)).toBe('[{"id":"opened"},{"id":"typed-in-the-panel"}]'));
  // Not for a single render: an editor is built from the first content it is given.
  expect(views.seen.full.filter(content => content !== undefined)).toEqual(Array(views.seen.full.filter(content => content !== undefined).length).fill('[{"id":"opened"},{"id":"typed-in-the-panel"}]'));
  expect(views.seen.full[0]).toBeUndefined();
  // And back again, the same way.
  const current = await offlineNote(response.page.id);
  await saveLocalContent(response.page.id, [{ id: 'typed-on-the-full-page' }], current!.revision);
  const before = views.seen.panel.length;
  views.show('panel');
  await waitFor(() => expect(views.seen.panel.at(-1)).toBe('[{"id":"typed-on-the-full-page"}]'));
  expect(views.seen.panel.slice(before).filter(content => content !== undefined && content !== '[{"id":"typed-on-the-full-page"}]')).toEqual([]);
});

it('waits for a closed editor to store its text before the page is loaded again', async () => {
  const response = pageOf();
  await cachePage(response);
  let release = () => {};
  pageClosing(response.page.id, new Promise<void>(resolve => { release = resolve; }));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => usePage(response.page.id), { wrapper });
  await tick(80);
  expect(result.current.isPending).toBe(true);
  // The editor finishes storing; only now may the page be read.
  const note = await offlineNote(response.page.id);
  await saveLocalContent(response.page.id, [{ id: 'stored-late' }], note!.revision);
  await act(async () => { release(); });
  await waitFor(() => expect(result.current.data?.page.content).toEqual([{ id: 'stored-late' }]));
  // Nothing is left waiting afterwards, and a failed save does not block the page for good.
  await expect(pageClosed(response.page.id)).resolves.toBeUndefined();
  pageClosing(response.page.id, Promise.reject(new Error('synthetic failure')));
  await expect(pageClosed(response.page.id)).resolves.toBeUndefined();
});

it('an editor that is closed with unsaved text announces it, and the text is stored when that settles', async () => {
  const response = pageOf(), opened = await cachePage(response);
  let content: unknown[] = [{ id: 'opened' }];
  const { result, unmount } = renderHook(() => useAutosave({ pageId: response.page.id, initialVersion: 1, initialLocalRevision: opened.localRevision, getContent: () => content, onRemoteUpdate: vi.fn() }));
  await tick();
  content = [{ id: 'opened' }, { id: 'typed-just-before-leaving' }];
  act(() => result.current.markDirty());
  unmount();
  // Whoever opens the page next waits for this, then reads the copy on this device.
  await pageClosed(response.page.id);
  expect((await offlineNote(response.page.id))?.local.page.content).toEqual([{ id: 'opened' }, { id: 'typed-just-before-leaving' }]);
});

it('stops keeping a reopened page waiting when the closed editor\'s save to the server gets no answer', async () => {
  // No copy of this page on this device: its text is saved to the server directly, and that request can hang.
  const id = crypto.randomUUID();
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  const saves: string[] = [];
  vi.stubGlobal('fetch', vi.fn((path: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
    if (path === `/api/pages/${id}/content`) saves.push(init?.method ?? 'GET');
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
  })));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  try {
    // Looking for a copy on this device takes real turns of the event loop, which the faked clock does not provide.
    const pass = async (ms: number) => { for (let at = 0; at < ms; at += 1_000) { await vi.advanceTimersByTimeAsync(1_000); await new Promise(resolve => setImmediate(resolve)); } };
    const { result, unmount } = renderHook(() => useAutosave({ pageId: id, initialVersion: 1, getContent: () => [{ id: 'typed' }], onRemoteUpdate: vi.fn() }));
    act(() => result.current.markDirty());
    await act(() => pass(2_000));
    expect(saves).toEqual(['PUT']);
    unmount();
    let open = false;
    void pageClosed(id).then(() => { open = true; });
    // While the save may still land, the page is not read: it would be built on the text from before it.
    await pass(20_000);
    expect(open).toBe(false);
    // Each try ends by itself, and the tries are bounded: the page opens, with whatever the server has.
    for (let waited = 0; !open && waited < 4 * 30_000; waited += 1_000) await pass(1_000);
    expect(open).toBe(true);
    // Until then: the save that was running, and the three further tries a closed editor makes.
    expect(saves).toHaveLength(4);
  } finally { vi.useRealTimers(); }
});

it('hands out nothing that lands between a view starting and that view discarding what was there', async () => {
  const response = pageOf(), opened = await cachePage(response);
  const key = ['page', response.page.id];
  const client = new QueryClient();
  const typed = '[{"id":"opened"},{"id":"typed-in-the-panel"}]';
  const seen: (string | undefined)[] = [];
  let landed = false;
  const Panel = () => { usePage(response.page.id); return null; };
  const Full = () => {
    const page = usePage(response.page.id);
    seen.push(page.isPending ? undefined : JSON.stringify(page.data?.page.content));
    // A read that the panel started answers at this very moment: this view has begun, but cannot have discarded anything yet.
    if (!landed) { landed = true; client.setQueryData(key, { ...response, page: { ...response.page, content: [{ id: 'answered-late' }] } }); }
    return null;
  };
  const Host = ({ full }: { full: boolean }): ReactNode => <QueryClientProvider client={client}>{full ? <Full /> : <Panel />}</QueryClientProvider>;
  const screen = render(<Host full={false} />);
  await waitFor(() => expect(client.getQueryData(key)).toBeDefined());
  await saveLocalContent(response.page.id, [{ id: 'opened' }, { id: 'typed-in-the-panel' }], opened.localRevision);
  screen.rerender(<Host full />);
  await waitFor(() => expect(seen.at(-1)).toBe(typed));
  expect(landed).toBe(true);
  expect(seen.filter(content => content !== undefined && content !== typed)).toEqual([]);
});

it('ignores the answer to a read that the earlier view started, when it arrives after the views changed places', async () => {
  const response = pageOf(), opened = await cachePage(response);
  const typed = '[{"id":"opened"},{"id":"typed-in-the-panel"}]';
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  const answers: ((response: Response) => void)[] = [];
  // Only the questions about this page are answered here; the sync that a stored draft sets off stays unanswered.
  vi.stubGlobal('fetch', vi.fn((path: string) => new Promise<Response>(resolve => { if (path === `/api/pages/${response.page.id}`) answers.push(resolve); })));
  const fromServer = () => new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } });
  const views = harness(response.page.id);
  // The panel shows the copy on this device while its question to the server is still out; the editor is in use.
  await waitFor(() => expect(views.seen.panel.at(-1)).toBe('[{"id":"opened"}]'));
  await waitFor(() => expect(answers).toHaveLength(1));
  await saveLocalContent(response.page.id, [{ id: 'opened' }, { id: 'typed-in-the-panel' }], opened.localRevision);
  views.show('full');
  await waitFor(() => expect(views.seen.full.at(-1)).toBe(typed));
  await waitFor(() => expect(answers).toHaveLength(2));
  // The panel's question is answered only now, with what the server had before anything was typed.
  await act(async () => { answers[0]!(fromServer()); });
  await tick();
  // Then this view's own question; the draft on this device stays what is shown.
  await act(async () => { answers[1]!(fromServer()); });
  await tick();
  expect(views.seen.full.filter(content => content !== undefined && content !== typed)).toEqual([]);
  expect((await offlineNote(response.page.id))?.local.page.content).toEqual([{ id: 'opened' }, { id: 'typed-in-the-panel' }]);
});

it('hands out nothing that something else writes into the cache while its own read has not answered yet', async () => {
  const response = pageOf(), opened = await cachePage(response);
  const key = ['page', response.page.id];
  const typed = '[{"id":"opened"},{"id":"typed-in-the-panel"}]';
  const client = new QueryClient();
  const seen: (string | undefined)[] = [];
  const Panel = () => { usePage(response.page.id); return null; };
  const Full = () => { const page = usePage(response.page.id); seen.push(page.isPending ? undefined : JSON.stringify(page.data?.page.content)); return null; };
  const Host = ({ full }: { full: boolean }): ReactNode => <QueryClientProvider client={client}>{full ? <Full /> : <Panel />}</QueryClientProvider>;
  const screen = render(<Host full={false} />);
  await waitFor(() => expect(client.getQueryData(key)).toBeDefined());
  await saveLocalContent(response.page.id, [{ id: 'opened' }, { id: 'typed-in-the-panel' }], opened.localRevision);
  // The panel's editor is still storing something, so the full page's read has to wait.
  let stored = () => {};
  pageClosing(response.page.id, new Promise<void>(resolve => { stored = resolve; }));
  screen.rerender(<Host full />);
  await tick(60);
  expect(client.getQueryData(key)).toBeUndefined();
  // Meanwhile something else puts a whole page there, with the text from before the typing (as the answer to a
  // rename or a new icon that the panel sent would, if it filled an empty cache).
  await act(async () => { client.setQueryData(key, { ...response, page: { ...response.page, icon: '🙂' } }); });
  await tick(60);
  expect(seen.filter(content => content !== undefined)).toEqual([]);
  await act(async () => { stored(); });
  await waitFor(() => expect(seen.at(-1)).toBe(typed));
  expect(seen.filter(content => content !== undefined && content !== typed)).toEqual([]);
});

it('does not take over page data that is already in the cache when a view opens, whoever put it there', async () => {
  const response = pageOf(), opened = await cachePage(response);
  const key = ['page', response.page.id];
  const client = new QueryClient();
  // Left behind with the default lifetime of several minutes, not the one of a page that is being shown.
  client.setQueryData(key, response);
  await saveLocalContent(response.page.id, [{ id: 'written-since' }], opened.localRevision);
  const seen: (string | undefined)[] = [];
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  renderHook(() => { const page = usePage(response.page.id); seen.push(page.isPending ? undefined : JSON.stringify(page.data?.page.content)); }, { wrapper });
  await waitFor(() => expect(seen.at(-1)).toBe('[{"id":"written-since"}]'));
  expect(seen.filter(content => content !== undefined && content !== '[{"id":"written-since"}]')).toEqual([]);
});

it('the answer to a rename or a new icon brings a loaded page up to date and never fills an empty cache', async () => {
  const response = pageOf();
  const key = ['page', response.page.id];
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...response, page: { ...response.page, icon: '🙂', content: [{ id: 'as-the-server-has-it' }] } }), { status: 200, headers: { 'content-type': 'application/json' } })));
  const { result } = renderHook(() => usePatchPage(), { wrapper });
  await act(async () => { await result.current.mutateAsync({ id: response.page.id, icon: '🙂' }); });
  expect(client.getQueryData(key)).toBeUndefined();
  // With the page loaded, the icon is taken over and the text that is there stays.
  client.setQueryData(key, { ...response, page: { ...response.page, content: [{ id: 'in-the-editor' }] } });
  await act(async () => { await result.current.mutateAsync({ id: response.page.id, icon: '🙂' }); });
  expect(client.getQueryData<PageResponse>(key)?.page).toMatchObject({ icon: '🙂', content: [{ id: 'in-the-editor' }] });
});
