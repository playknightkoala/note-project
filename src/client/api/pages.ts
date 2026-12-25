import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type { PageDto, PageHeadDto, PageNode, PageResponse, TrashItemDto, VersionDto } from '@shared/api';
import { api } from './client.ts';
import { cachePage, createLocalNote, hasDraft, loadNote, loadTree, offlineNote, offlineStorageError, renameLocalRow, saveLocalContent, saveLocalTitle } from '../offline/notes.ts';
import { submitOp } from '../offline/outbox.ts';
import { applyFavorite, applyMove, applyRename, applyTrash } from '../features/shell/treeIndex.ts';

export const pageKeys = {
  tree: ['tree'] as const,
  page: (id: string) => ['page', id] as const,
  trash: ['trash'] as const,
  versions: (id: string) => ['versions', id] as const,
};

export function useTree() {
  const client = useQueryClient();
  return useQuery({
    queryKey: pageKeys.tree, networkMode: 'always', staleTime: 30_000,
    queryFn: ({ signal }) => loadTree({ signal, publish: copy => {
      if (!signal.aborted && client.getQueryState(pageKeys.tree)?.status === 'pending') client.setQueryData(pageKeys.tree, copy);
    } }),
  });
}

/** Editors that have been closed but are still storing what was typed in them, by page. */
const closing = new Map<string, Promise<void>>();
/** An editor of this page has been closed; `stored` settles once its text is kept (on this device or on the server). */
export function pageClosing(id: string, stored: Promise<unknown>): void {
  const settled = Promise.allSettled([closing.get(id), stored]).then(() => {});
  closing.set(id, settled);
  void settled.then(() => { if (closing.get(id) === settled) closing.delete(id); });
}
/** Resolves once every closed editor of this page has stored its text; loading the page before that would miss it. */
export const pageClosed = (id: string): Promise<void> => closing.get(id) ?? Promise.resolve();

/** How often a read of the page (below) has handed its result, or the copy on this device ahead of it, to the cache. */
const handed = new Map<string, number>();
const handedOver = (id: string) => handed.get(id) ?? 0;

/**
 * How a page is read, wherever that is asked for: after every closed editor of it has stored its text, the copy on
 * this device first where there is one, then the server's answer. Each result it puts in the cache is counted, so a
 * view can tell what such a read produced from what something else wrote there.
 */
export function pageQuery(client: QueryClient, id: string) {
  const key = pageKeys.page(id);
  return {
    queryKey: key,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      await pageClosed(id);
      const page = await loadNote(id, { signal, publish: copy => {
        if (signal.aborted || client.getQueryState(key)?.status !== 'pending') return;
        handed.set(id, handedOver(id) + 1);
        client.setQueryData(key, copy);
      } });
      // A cancelled read (the page has been started over, see usePage) is dropped by the cache and must not count.
      if (!signal.aborted) handed.set(id, handedOver(id) + 1);
      return page;
    },
    networkMode: 'always' as const, gcTime: 0, retry: false,
  };
}

/**
 * The full page (content included); the editor owns the content while mounted, so what is loaded here is only used
 * when a view of the page opens, and it must be what the page contains at that moment: an editor built on anything
 * older would, with its next save, replace what was written since.
 *
 * The cache cannot be taken at its word for that. gcTime 0 drops a page once nobody shows it, but two views of the
 * same page can replace each other without such a gap (a row's side panel and its full page), a read that the
 * earlier view started may still be under way, and other code writes page data there as well (the answer to a
 * rename or a new icon, which carries the text as the server had it).
 *
 * So a view hands out only what a read produced that began after the view did:
 * - whatever is already loaded, being loaded or failed when the view starts is discarded by the view itself, which
 *   also cancels such a read, before it accepts anything;
 * - from then on it waits until a read (pageQuery) has handed a result to the cache, and ignores anything written
 *   there before that.
 */
export function usePage(id: string | undefined) {
  const client = useQueryClient();
  // Must be asked before useQuery below sets up the query for this view.
  const begin = () => {
    const state = id ? client.getQueryState(pageKeys.page(id)) : undefined;
    return { id, startOver: !!state && (state.data !== undefined || state.fetchStatus !== 'idle' || state.status === 'error'), after: id ? handedOver(id) : 0 };
  };
  const [view, setView] = useState(begin);
  const current = view.id === id ? view : begin();
  if (current !== view) setView(current);
  const query = useQuery({ ...pageQuery(client, id ?? ''), enabled: !!id, staleTime: Infinity });
  const { startOver } = current;
  useEffect(() => {
    if (!startOver || !id) return;
    // Synchronously cancels a read that is under way and empties what was loaded; the read it starts is this view's.
    void client.resetQueries({ queryKey: pageKeys.page(id), exact: true });
    setView(shown => shown.id === id ? { id, startOver: false, after: handedOver(id) } : shown);
  }, [startOver, id, client]);
  // Read here whether or not they are handed out: the query only reports changes of what a render has looked at,
  // and a result that arrives while nothing is handed out must still bring this hook back.
  const { data, error, isFetching } = query;
  const own = !startOver && !!id && handedOver(id) > current.after;
  return { data: own ? data : undefined, error: startOver ? null : error, isPending: startOver || (!own && !error), isFetching: startOver || isFetching };
}

/** Optimistic tree mutation helper: snapshot, apply a pure update, roll back on error, refetch when settled. */
function useTreeMutation<TInput>(mutationFn: (input: TInput) => Promise<unknown>, apply: (nodes: PageNode[], input: TInput) => PageNode[]) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onMutate: async input => {
      await queryClient.cancelQueries({ queryKey: pageKeys.tree });
      const previous = queryClient.getQueryData<PageNode[]>(pageKeys.tree);
      if (previous) queryClient.setQueryData(pageKeys.tree, apply(previous, input));
      return { previous };
    },
    onError: (_error, _input, context) => { if (context?.previous) queryClient.setQueryData(pageKeys.tree, context.previous); },
    onSettled: () => queryClient.invalidateQueries({ queryKey: pageKeys.tree }),
  });
}

export interface CreatePageInput { parentId?: string | null; kind?: 'page' | 'database'; title?: string; afterId?: string | null; icon?: string | null }

/**
 * Creates a page the way the sidebar does: an ordinary note under a downloaded note (or at the root) is created on
 * this device and synced later, anything else needs the server.
 */
export async function createPage(input: CreatePageInput): Promise<PageResponse> {
  if (input.kind !== 'database' && !input.icon && !offlineStorageError) {
    const parent = input.parentId ? await offlineNote(input.parentId).catch(() => undefined) : undefined;
    if (!input.parentId || parent?.local.page.kind === 'page') return createLocalNote(input);
  }
  return cachePage(await api<PageResponse>('POST', '/api/pages', { json: input }));
}

export function useCreatePage() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: async (input: CreatePageInput) => {
      if (input.kind !== 'database' && !input.icon && !offlineStorageError) return createLocalNote(input);
      return cachePage(await api<PageResponse>('POST', '/api/pages', { json: input }));
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: pageKeys.tree }),
  });
}

export function useMovePage() {
  const client = useQueryClient();
  return useTreeMutation(async (input: { id: string; parentId: string | null; index: number }) => {
    await api('POST', `/api/pages/${input.id}/move`, { json: { parentId: input.parentId, index: input.index } });
    // The active page may be the moved page itself or a descendant with a new breadcrumb.
    await client.invalidateQueries({ queryKey: ['page'] });
  }, (nodes, input) => applyMove(nodes, input.id, input.parentId, input.index));
}

export const useToggleFavorite = () => useTreeMutation(
  (input: { id: string; favorite: boolean }) => api('POST', `/api/pages/${input.id}/favorite`, { json: { favorite: input.favorite } }),
  (nodes, input) => applyFavorite(nodes, input.id, input.favorite),
);

export const useTrashPage = () => useTreeMutation(
  (input: { id: string }) => api('DELETE', `/api/pages/${input.id}`),
  (nodes, input) => applyTrash(nodes, input.id),
);

/** Title/icon/cover edits: the tree gets the new title immediately; the page query receives the returned version. */
export function usePatchPage() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: async (input: { id: string; title?: string; /** The title this edit started from (rows only). */ baseTitle?: string; localRevision?: string; icon?: string | null; coverFileId?: string | null; coverPreset?: string | null; coverPosition?: number; fullWidth?: boolean }) => {
      const { id, localRevision, baseTitle, ...body } = input;
      const page = body.title !== undefined ? (await offlineNote(id).catch(() => undefined))?.local.page : undefined;
      if (page?.kind === 'page') return saveLocalTitle(id, body.title!, localRevision);
      if (page?.kind === 'row' && page.databaseId) {
        // A row's name is one of its cells, so it travels with the row's other changes and also works offline.
        await submitOp({ type: 'row.update', databaseId: page.databaseId, rowId: id, title: { base: baseTitle ?? page.title, value: body.title! }, values: {} });
        const renamed = await renameLocalRow(id, body.title!);
        if (renamed) return renamed;
      }
      return api<PageResponse>('PATCH', `/api/pages/${id}`, { json: body });
    },
    onMutate: async input => {
      await queryClient.cancelQueries({ queryKey: pageKeys.tree });
      const previous = queryClient.getQueryData<PageNode[]>(pageKeys.tree);
      if (previous && (input.title !== undefined || input.icon !== undefined)) queryClient.setQueryData(pageKeys.tree, applyRename(previous, input.id, input.title, input.icon));
      return { previous };
    },
    onError: (_error, _input, context) => { if (context?.previous) queryClient.setQueryData(pageKeys.tree, context.previous); },
    onSuccess: (response, input) => {
      // Only brings a loaded page up to date. The answer also carries the text as the server has it, which is not
      // what an editor may be built on (a draft on this device can be newer): where nothing is loaded, nothing is put there.
      queryClient.setQueryData<PageResponse>(pageKeys.page(input.id), current => current ? { ...current, page: { ...current.page, ...pick(response.page), content: current.page.content }, breadcrumbs: response.breadcrumbs } : undefined);
      if (response.page.kind === 'row') void queryClient.invalidateQueries({ queryKey: ['database-row', input.id] });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: pageKeys.tree }),
  });
}
const pick = (page: PageDto) => ({ title: page.title, icon: page.icon, coverUrl: page.coverUrl, coverPosition: page.coverPosition, fullWidth: page.fullWidth, version: page.version, updatedAt: page.updatedAt });

export function useDuplicatePage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<PageResponse>('POST', `/api/pages/${id}/duplicate`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: pageKeys.tree }),
  });
}

const KEEPALIVE_LIMIT_BYTES = 60 * 1024;
export async function saveContent(id: string, version: number, content: unknown[], { overwrite = false, localRevision, ...options }: { keepalive?: boolean; signal?: AbortSignal; overwrite?: boolean; localRevision?: string } = {}) {
  const note = await offlineNote(id).catch(() => undefined);
  if (note && hasDraft(note.local.page.kind)) return saveLocalContent(id, content, localRevision);
  // Browsers refuse keepalive requests above 64 KB outright; a plain request at least has a chance to complete.
  const { keepalive, ...rest } = options;
  const small = keepalive === true && new TextEncoder().encode(JSON.stringify(content)).length < KEEPALIVE_LIMIT_BYTES;
  return api<PageHeadDto>('PUT', `/api/pages/${id}/content`, { json: { content, overwrite }, headers: { 'if-match': `"${version}"` }, ...rest, ...(small ? { keepalive: true } : {}) });
}

export const fetchHead = (id: string) => api<PageHeadDto>('GET', `/api/pages/${id}/head`);

export function useTrash() {
  return useQuery({ queryKey: pageKeys.trash, queryFn: async () => (await api<{ items: TrashItemDto[] }>('GET', '/api/trash')).items });
}

function useTrashMutation<TInput>(mutationFn: (input: TInput) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn, onSettled: () => { void queryClient.invalidateQueries({ queryKey: pageKeys.trash }); void queryClient.invalidateQueries({ queryKey: pageKeys.tree }); } });
}
export const useRestorePage = () => useTrashMutation((id: string) => api('POST', `/api/trash/${id}/restore`));
export const useDeleteTrashed = () => useTrashMutation((id: string) => api('DELETE', `/api/trash/${id}`));
export const useEmptyTrash = () => useTrashMutation(() => api('DELETE', '/api/trash'));

export function useVersions(id: string, enabled: boolean) {
  return useQuery({ queryKey: pageKeys.versions(id), queryFn: async () => (await api<{ versions: VersionDto[] }>('GET', `/api/pages/${id}/versions`)).versions, enabled });
}
