import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PartialBlock } from '@blocknote/core';
import { Alert, Button, Center, Group, Loader, Text } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useBlocker, useParams } from 'react-router';
import { pageQuery, usePage, usePatchPage } from '../../api/pages.ts';
import { errorText, isApiError } from '../../api/client.ts';
import { adoptServerVersion } from '../../offline/notes.ts';
import { versionToRestoreOn } from './restoreBase.ts';
import type { LocalPageResponse } from '../../offline/notes.ts';
import { exportPageDraft } from '../../offline/exportDraft.ts';
import { useUiState } from '../../app/uiState.tsx';
import { useDocumentHead } from '../../app/documentHead.ts';
import { BlockEditor } from '../editor/BlockEditor.tsx';
import { FindBar } from '../editor/FindBar.tsx';
import type { FindBarHandle } from '../editor/FindBar.tsx';
import type { AppEditor } from '../editor/schema.ts';
import type { schema } from '../editor/schema.ts';
import { TopBar } from '../shell/TopBar.tsx';
import { ShellBar } from '../shell/ShellBar.tsx';
import { PageHeader } from './PageHeader.tsx';
import { uploadFile } from '../../api/files.ts';
import { useAutosave } from './useAutosave.ts';
import { followLoaded } from './pageMeta.ts';
import { useTableBleed } from './useTableBleed.ts';
import { RowPeek, useRowPeekId } from '../database/RowPeek.tsx';
import { SaveStatus } from './SaveStatus.tsx';
import { HistoryDrawer } from './HistoryDrawer.tsx';
import { DatabaseView } from '../database/DatabaseView.tsx';
import { RowPropertiesPanel } from '../database/RowPropertiesPanel.tsx';
import { ContextMenu } from '../shell/ContextMenu.tsx';
import { PageMenuItems } from '../shell/PageMenuItems.tsx';
import { roleLabels } from '@shared/shares';
import { useShares } from '../../api/shares.ts';
import { PageLinkContext } from '../editor/pageLink/PageLinkContext.ts';
import type { PageLinks } from '../editor/pageLink/PageLinkContext.ts';
import { DatabaseAccessContext } from '../database/access.ts';
import type { DatabaseAccess } from '../database/access.ts';

import { AttachmentList } from '../share/AttachmentList.tsx';
import { ErrorBoundary } from '../../app/ErrorBoundary.tsx';

type Blocks = PartialBlock<typeof schema.blockSchema, typeof schema.inlineContentSchema, typeof schema.styleSchema>[];

export function PageRoute() {
  const { pageId = '' } = useParams();
  const page = usePage(pageId);
  const rowId = useRowPeekId();
  if (page.isPending) return <><ShellBar /><Center h="60vh"><Loader size="sm" /></Center></>;
  if (page.error || !page.data) {
    return <><ShellBar /><Center h="60vh" px="md"><Text c="dimmed" ta="center">{isApiError(page.error, 404) ? '找不到這個頁面，可能已被刪除。' : errorText(page.error)}</Text></Center></>;
  }
  return <><PageView key={pageId} initial={page.data} />
    {rowId && rowId !== pageId && page.data.page.kind === 'database' && <RowPeek fullHref={`/p/${rowId}`}><PeekPage key={rowId} databaseId={pageId} rowId={rowId} /></RowPeek>}
  </>;
}

function PeekPage({ databaseId, rowId }: { databaseId: string; rowId: string }) {
  const row = usePage(rowId);
  if (row.isPending) return <Center p="xl"><Loader size="sm" /></Center>;
  if (!row.data || row.error || row.data.page.kind !== 'row' || row.data.page.databaseId !== databaseId)
    return <Alert color="red">{row.error ? errorText(row.error) : '找不到這筆資料列。'}</Alert>;
  return <PageView initial={row.data} peek />;
}

function PageView({ initial, peek = false }: { initial: LocalPageResponse; peek?: boolean }) {
  const pageId = initial.page.id;
  // Set when the page belongs to somebody else. What the reader may do follows from the role; the server enforces it.
  const access = initial.access;
  const readOnly = access?.role === 'viewer';
  const shares = useShares();
  const links = useMemo<PageLinks | null>(() => access ? { pages: shares.data?.incoming.find(share => share.tree.some(node => node.id === access.rootId))?.tree ?? [], href: id => `/p/${id}` } : null, [access, shares.data]);
  const databaseAccess = useMemo<DatabaseAccess>(() => ({ canEditRows: !readOnly, canManage: !access, rowHref: id => `/p/${id}` }), [readOnly, access]);
  const queryClient = useQueryClient();
  const patch = usePatchPage();
  const { rememberPage, expandMany } = useUiState();
  const editorRef = useRef<AppEditor | null>(null);
  const getEditor = useCallback(() => editorRef.current, []);
  const findRef = useRef<FindBarHandle>(null);
  const hasText = initial.page.kind !== 'database';
  const openFind = useCallback(() => findRef.current?.open(), []);
  const replacingRef = useRef(false);
  const remoteContentRef = useRef<string | null>(null);
  const localRevisionRef = useRef(0);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [smallText, setSmallText] = useState(() => { try { return localStorage.getItem('notes:small-text') === '1'; } catch { return false; } });
  const toggleSmallText = () => setSmallText(value => { try { localStorage.setItem('notes:small-text', value ? '0' : '1'); } catch { /* ignore */ } return !value; });
  const composingRef = useRef<() => boolean>(() => false);
  const pageRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useTableBleed(pageRef, bodyRef);
  /** The title as last sent from here or received; a row's rename says which title it started from. */
  const sentTitle = useRef(initial.page.title);
  // Edits made here count from this device's clock; what arrives from elsewhere carries the server's time.
  const [editedHere, setEditedAt] = useState(initial.page.updatedAt);
  const editedAt = Math.max(editedHere, initial.page.updatedAt);
  const touch = useCallback(() => setEditedAt(Date.now()), []);
  const [meta, setMeta] = useState({ title: initial.page.title, icon: initial.page.icon, fullWidth: initial.page.fullWidth, coverUrl: initial.page.coverUrl, coverPosition: initial.page.coverPosition });
  // What is shown first can be the copy kept on this device, with the server's answer following (see followLoaded).
  const loadedPage = useRef(initial.page);
  useEffect(() => {
    const before = loadedPage.current, now = initial.page;
    loadedPage.current = now;
    if (before === now) return;
    setMeta(shown => followLoaded(shown, before, now));
  }, [initial.page]);

  useEffect(() => { if (peek) return; rememberPage(pageId); expandMany(initial.breadcrumbs.slice(0, -1).map(b => b.id)); }, [peek, pageId, rememberPage, expandMany, initial.breadcrumbs]);

  const replaceContent = useCallback((content: unknown[]) => {
    const editor = editorRef.current; if (!editor) return;
    const stop = editor.onBeforeChange(({ tr }) => { tr.setMeta('addToHistory', false); });
    replacingRef.current = true;
    try {
      editor.replaceBlocks(editor.document, content as Blocks);
      remoteContentRef.current = JSON.stringify(editor.document);
    } finally { replacingRef.current = false; stop(); }
  }, []);

  const loadLatest = useRef<(revision?: number) => void>(() => {});
  const autosave = useAutosave({
    pageId, initialVersion: initial.page.version, initialLocalRevision: initial.localRevision,
    getContent: force => !editorRef.current || (composingRef.current() && !force) ? null : editorRef.current.document as unknown[],
    onRemoteUpdate: () => loadLatest.current(),
  });
  /** Loads the page again, unless the editor changed since `revision` (by default: since this was called). */
  loadLatest.current = (revision = localRevisionRef.current) => {
    setRefreshError(null);
    void queryClient.fetchQuery({ ...pageQuery(queryClient, pageId), staleTime: 0 })
      .then(fresh => {
        // Typing while this GET was pending must keep the local draft and its old If-Match.
        if (localRevisionRef.current !== revision) return;
        replaceContent(fresh.page.content);
        sentTitle.current = fresh.page.title;
        setMeta({ title: fresh.page.title, icon: fresh.page.icon, fullWidth: fresh.page.fullWidth, coverUrl: fresh.page.coverUrl, coverPosition: fresh.page.coverPosition });
        setEditedAt(fresh.page.updatedAt);
        autosave.setVersion(fresh.page.version, fresh.localRevision);
      }).catch(error => setRefreshError(errorText(error)));
  };

  const onReady = useCallback((editor: AppEditor, isComposing: () => boolean) => { editorRef.current = editor; composingRef.current = isComposing; }, []);
  const onChange = useCallback(() => {
    if (replacingRef.current || (remoteContentRef.current !== null && JSON.stringify(editorRef.current?.document) === remoteContentRef.current)) return;
    remoteContentRef.current = null;
    localRevisionRef.current++;
    touch();
    autosave.markDirty();
  }, [autosave, touch]);
  /** A reader without edit access never saves: the marks of their own discussions exist on their screen only. */
  const ignoreChange = useCallback(() => {}, []);
  const onCompositionSettled = useCallback(() => { localRevisionRef.current++; touch(); autosave.markDirty(); }, [autosave, touch]);
  const onComposingChange = useCallback(() => { if (replacingRef.current) return; localRevisionRef.current++; autosave.markComposing(); }, [autosave]);
  const [actionError, setActionError] = useState<string | null>(null);

  const editsAtRestore = useRef(0);
  const prepareRestore = useCallback(async () => {
    const version = await versionToRestoreOn(autosave, initial.page.kind, pageId);
    editsAtRestore.current = localRevisionRef.current;
    return version;
  }, [autosave, initial.page.kind, pageId]);
  /**
   * The restored version replaces what is shown, unless something was written here while the restore was under way:
   * text typed since it was prepared, or a draft another tab stored on this device. That is never loaded over; the
   * next save meets the newer version on the server and the user chooses between the two, as with any conflict.
   */
  const afterRestore = useCallback(async () => {
    if (!editorRef.current) { window.location.reload(); return; }
    const edits = editsAtRestore.current;
    const typed = () => localRevisionRef.current !== edits || autosave.hasUnsaved();
    const keep = () => {
      setActionError('已還原歷史版本，但還原期間這裡又有新的修改，所以沒有載入還原後的內容。這些修改仍在此裝置上；儲存時會提示版本衝突，請選擇載入還原後的版本，或以這裡的內容覆蓋。');
      if (autosave.hasUnsaved()) void autosave.saveNow();
    };
    if (typed()) { keep(); return; }
    // With a copy on this device the editor follows the device store, which tells it about the new text itself
    // and reports a conflict if something was typed in between.
    const outcome = await adoptServerVersion(pageId).catch(() => 'kept' as const);
    if (outcome === 'kept' || typed()) { keep(); return; }
    if (outcome === 'absent') loadLatest.current(edits);
  }, [autosave, pageId]);
  const saveTitle = useCallback((title: string) => {
    const baseTitle = sentTitle.current; sentTitle.current = title;
    localRevisionRef.current++; touch(); setMeta(m => ({ ...m, title })); patch.mutate({ id: pageId, title, baseTitle, localRevision: autosave.localRevision() });
  }, [patch, pageId, autosave, touch]);
  const saveIcon = useCallback((icon: string | null) => { setMeta(m => ({ ...m, icon })); patch.mutate({ id: pageId, icon }); }, [patch, pageId]);
  const saveCover = useCallback((cover: string | null) => {
    if (cover === null) { setMeta(m => ({ ...m, coverUrl: null })); patch.mutate({ id: pageId, coverFileId: null, coverPreset: null }); return; }
    if (cover.startsWith('gradient:')) { setMeta(m => ({ ...m, coverUrl: cover })); patch.mutate({ id: pageId, coverPreset: cover }); return; }
    patch.mutate({ id: pageId, coverFileId: cover, coverPosition: 50 }, { onSuccess: response => setMeta(m => ({ ...m, coverUrl: response.page.coverUrl, coverPosition: 50 })) });
  }, [patch, pageId]);
  const saveCoverPosition = useCallback((coverPosition: number) => { setMeta(m => ({ ...m, coverPosition })); patch.mutate({ id: pageId, coverPosition }); }, [patch, pageId]);
  // Without a connection the file waits on this device under its final address and is uploaded before the note.
  // Added to somebody else's page, the file becomes that page owner's.
  const upload = useCallback(async (file: File) => (await uploadFile(file, { offline: true, ...(access ? { pageId } : {}) })).url, [access, pageId]);
  const focusEditor = useCallback(() => {
    const editor = editorRef.current; if (!editor) return;
    const first = editor.document[0]; if (first) editor.setTextCursorPosition(first, 'start');
    editor.focus();
  }, []);
  const initialContent = useMemo(() => initial.page.content as Blocks, [initial.page.content]);
  const currentPage = { id: pageId, kind: initial.page.kind, title: meta.title, icon: meta.icon, fullWidth: meta.fullWidth };
  const toggleFullWidth = () => { const fullWidth = !meta.fullWidth; setMeta(m => ({ ...m, fullWidth })); patch.mutate({ id: pageId, fullWidth }); };

  return <ContextMenu label="頁面右鍵選單" items={<PageMenuItems page={currentPage} access={access} onToggleFullWidth={toggleFullWidth} smallText={smallText} onToggleSmallText={toggleSmallText} onOpenHistory={() => setHistoryOpen(true)} {...(hasText ? { onFind: openFind } : {})} />}>
    {handlers => <div className="page" ref={pageRef} {...handlers}>
    {!peek && <PageHead title={meta.title} icon={meta.icon} />}
    {hasText && <PageLeaveGuard autosave={autosave} />}
    {peek ? <SaveStatus status={autosave.state.status} error={autosave.state.error} onRetry={() => { void autosave.saveNow(); }} /> : <TopBar page={currentPage} breadcrumbs={initial.breadcrumbs}
      saveStatus={autosave.state.status} saveError={autosave.state.error} onRetry={() => { void autosave.saveNow(); }}
      onToggleFullWidth={toggleFullWidth}
      smallText={smallText} onToggleSmallText={toggleSmallText} onOpenHistory={() => setHistoryOpen(true)} access={access} editedAt={hasText ? editedAt : undefined} {...(hasText ? { onFind: openFind } : {})} />}
    {hasText && <FindBar ref={findRef} editor={getEditor} canReplace={!readOnly} />}
    {!access && <HistoryDrawer pageId={pageId} opened={historyOpen} onClose={() => setHistoryOpen(false)} currentVersion={autosave.state.version}
      prepare={prepareRestore} onRestored={() => { void afterRestore(); }} />}
    {access && <Text size="xs" c="dimmed" className="shared-banner" role="status">{access.owner.name} 與你共用這個頁面 · {roleLabels[access.role]}{readOnly ? '：可以閱讀、留言與加表情' : initial.page.kind === 'database' ? '：可以修改資料列，也可以留言' : '：可以修改內文與標題，也可以留言'}</Text>}
    {autosave.state.status === 'conflict' && <Alert color="red" variant="light" className="conflict-bar" title="此頁面已在其他地方更新">
      <Group gap="sm">
        <Text size="sm">本機草稿已保留，系統不會自動合併或覆蓋。建議先匯出草稿，再選擇載入最新版本（捨棄這裡的修改），或以這裡的內容覆蓋（被覆蓋的線上版本會留在頁面歷史）。</Text>
        <Button size="xs" variant="subtle" onClick={() => {
          const content = composingRef.current() ? null : editorRef.current?.document;
          if (content) exportPageDraft({ ...initial, page: { ...initial.page, title: meta.title, content } });
        }}>匯出此處草稿</Button>
        <Button size="xs" onClick={() => { if (window.confirm('載入最新版本會捨棄這裡的修改。請先確認已匯出需要保留的草稿，確定繼續？')) void autosave.resolveConflict('reload'); }}>載入最新版本</Button>
        <Button size="xs" variant="default" onClick={() => { if (window.confirm('以這裡的內容覆蓋線上版本？被覆蓋的內容會保存在頁面歷史。')) void autosave.resolveConflict('overwrite'); }}>以我的內容覆蓋</Button>
      </Group>
    </Alert>}
    {refreshError && <Alert color="red" title="無法載入最新內容">{refreshError}</Alert>}
    {actionError && <Alert color="red" withCloseButton onClose={() => setActionError(null)}>{actionError}</Alert>}
    {patch.error && <Alert color="red" title="頁面設定尚未儲存">{errorText(patch.error)}</Alert>}
    <div ref={bodyRef} className={`page-body${initial.page.kind === 'database' ? ' page-body--database' : ''}${meta.fullWidth ? ' page-body--full' : ''}${smallText ? ' page-body--small' : ''}`}>
      <PageHeader title={meta.title} icon={meta.icon} coverUrl={meta.coverUrl} coverPosition={meta.coverPosition}
        onTitle={saveTitle} onIcon={saveIcon} onCover={saveCover} onCoverPosition={saveCoverPosition} onEnter={focusEditor}
        editable={!access ? 'all' : readOnly || initial.page.kind === 'database' ? 'none' : 'title'} />
      <PageLinkContext.Provider value={links}><DatabaseAccessContext.Provider value={databaseAccess}>
      {initial.page.kind === 'database'
        ? <DatabaseView databaseId={pageId} />
        : <>
          {initial.page.kind === 'row' && initial.page.databaseId && <RowPropertiesPanel peek={peek} rowId={pageId} databaseId={initial.page.databaseId} />}
          {/* Content the editor cannot build must not take the page down with it: the owner still reaches the history. */}
          <ErrorBoundary fallback={<Alert color="red" title="這個頁面的內容無法顯示" role="alert">
            <Text size="sm">內容含有編輯器無法處理的資料。{access ? '請通知頁面的擁有者。' : '可以從頁面歷史還原較早的版本。'}</Text>
            {!access && <Button mt="xs" size="compact-sm" variant="white" onClick={() => setHistoryOpen(true)}>開啟頁面歷史</Button>}
          </Alert>}>
            <BlockEditor pageId={pageId} initialContent={initialContent} onReady={onReady} onChange={readOnly ? ignoreChange : onChange} onCompositionSettled={readOnly ? ignoreChange : onCompositionSettled} onComposingChange={readOnly ? ignoreChange : onComposingChange}
              onError={setActionError} fullWidth={meta.fullWidth} uploadFile={upload} editable={!readOnly} ownPage={!access} />
          </ErrorBoundary>
          {readOnly && <AttachmentList content={initial.page.content} />}
        </>}
      </DatabaseAccessContext.Provider></PageLinkContext.Provider>
    </div>
  </div>}
  </ContextMenu>;
}

function PageLeaveGuard({ autosave }: { autosave: ReturnType<typeof useAutosave> }) {
  // A conflict blocks saving. Before the page is left, the draft is stored on this device; where that is not
  // possible (no local copy, or a newer draft from another tab) the user decides whether to give the edits up.
  const autosaveRef = useRef(autosave); autosaveRef.current = autosave;
  const blocker = useBlocker(useCallback(() => autosaveRef.current.unsavedConflict(), []));
  const blockerRef = useRef(blocker); blockerRef.current = blocker;
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    let active = true;
    void autosaveRef.current.keepDraft(true).then(kept => {
      if (!active || blockerRef.current.state !== 'blocked') return;
      if (kept || window.confirm('這裡的修改與線上版本衝突，尚未保存。離開這個頁面會遺失這些修改（可先按「匯出此處草稿」）。確定離開？')) blockerRef.current.proceed();
      else blockerRef.current.reset();
    });
    return () => { active = false; };
  }, [blocker.state]);

  return null;
}

function PageHead({ title, icon }: { title: string; icon: string | null }) {
  useDocumentHead(title, icon);
  return null;
}
