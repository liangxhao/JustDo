import './files.css';

import {
  ArrowPathIcon, Bars3BottomLeftIcon, ChevronRightIcon, ClipboardDocumentIcon,
  FolderIcon, ViewColumnsIcon,
} from '@heroicons/react/24/outline';
import { formatPatch, structuredPatch } from 'diff';
import { DiffLines } from './file-diff-lines';
import { memo, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';

import { defaultFileApp, matchingFileApps } from '@shared/preview/file-apps.js';
import type { FileChange, FilePreview } from '@shared/preview/files.js';
import type { PanelApp } from '@shared/protocol.js';
import { FileActions } from './file-actions';
import { FileBreadcrumb, workspaceName } from './file-breadcrumb';
import { FilePreviewContent } from './file-preview';
import { FileTree, WorkspaceFileIcon } from './file-tree';
import { useLanguage } from '@/services/i18n';
import { useToast } from '@/app/shell/toast-context';
import { McpUi } from '@/features/cowork/components/mcpApps/mcp-ui';
import { useMessageApps } from '@/features/cowork/components/mcpApps/message-app-scope';
import { drawioAppId } from '@/features/cowork/components/mcpApps/drawio-editors';
import type { McpUiTarget } from '@shared/plugins/mcp-ui.js';

const labels = {
  zh: {
    refresh: '刷新', loading: '加载中…', open: '打开文件', choose: '从工作区目录树中选择文件',
    showTree: '展示文件树', hideTree: '隐藏文件树', resizeTree: '拖动调整文件树宽度，向右拖动可隐藏',
    fileInfo: '工作区文件信息', expandPath: '查看完整文件路径',
    unavailable: '无法读取，请刷新或重新连接工作目录。',
    binary: '无法预览此文件类型。', blank: '空文件',
    scope: '自连接目录以来的变更，包含其他程序的改动。', omitted: '部分文件过大、不可读或超出扫描范围。',
    filter: '筛选文件路径', wrap: '自动换行', split: '并排比较', unchanged: '暂无文件变更',
    nothing: '没有匹配文件', added: '新增', deleted: '删除', modified: '修改', copy: '复制差异',
    copied: '已复制', failed: '复制失败', limitDiff: '差异过大，已省略对比。',
  },
  en: {
    refresh: 'Refresh', loading: 'Loading…', open: 'Open a file', choose: 'Choose a file from the workspace tree',
    showTree: 'Show file tree', hideTree: 'Hide file tree', resizeTree: 'Resize file tree; drag right to hide',
    fileInfo: 'Workspace file information', expandPath: 'Show full file path',
    unavailable: 'Unable to read. Refresh or reconnect the folder.',
    binary: 'Preview unavailable for this file type.', blank: 'Empty file',
    scope: 'Changes since connecting the folder, including edits from other apps.', omitted: 'Some files were large, unreadable or outside the scan limit.',
    filter: 'Filter by path', wrap: 'Wrap lines', split: 'Compare side by side', unchanged: 'No file changes',
    nothing: 'No matching files', added: 'Added', deleted: 'Deleted', modified: 'Modified', copy: 'Copy diff',
    copied: 'Copied', failed: 'Copy failed', limitDiff: 'Diff too large to display.',
  },
};

interface Source { workspace: string; path: string; revision: number }

function useRead<T>({ workspace, path, revision }: Source, read: (workspace: string, path: string) => Promise<T | null>,
  prepared?: T) {
  const [data, setData] = useState<T | null | undefined>(prepared);
  useEffect(() => {
    if (prepared !== undefined) return;
    let current = true;
    void read(workspace, path).catch(() => null).then(value => {
      if (current) setData(value);
    });
    return () => { current = false; };
  }, [workspace, path, revision, read, prepared]);
  return data;
}

export type WorkspaceFileRequest = { path: string; preview?: FilePreview };
type FileApp = ReturnType<typeof matchingFileApps>[number];
type OpenFile = WorkspaceFileRequest & { key: string; revision: number; app?: FileApp };
type OpenFiles = { tabs: OpenFile[]; active: string };

const filename = (path: string) => path.split('/').at(-1) ?? path;
const fileKey = (path: string, app?: FileApp) => app ? JSON.stringify([path, app.appId, app.tool]) : path;
const belongsTo = (parent: string, path: string) => path === parent || path.startsWith(parent + '/');

export function FileTreeIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="1.5" y="1" width="3" height="3" rx="0.5" />
    <path d="M3 4v9h3M3 8h3" />
    <rect x="6" y="6.5" width="8" height="3" rx="0.75" />
    <rect x="6" y="11.5" width="8" height="3" rx="0.75" />
  </svg>;
}

function WorkspacePreview({ workspace, tab, active, visible, viewed, onOpenFile, onOpenUrl,
  onReload, toolbarTarget, onNavigationCheck, onDirtyChange, readOnly }: {
  workspace: string; tab: OpenFile; active: boolean; visible: boolean; viewed(path: string): void;
  onOpenFile(path: string): void; onOpenUrl(url: string): void;
  onReload(): void; toolbarTarget?: HTMLElement | null; readOnly: boolean;
  onNavigationCheck(check?: () => boolean): void; onDirtyChange?(dirty: boolean): void;
}) {
  const t = labels[useLanguage()];
  const { path, revision } = tab;
  const data = useRead({ workspace, path, revision }, window.harness.files.preview, tab.preview);
  useEffect(() => {
    if (active && data && !['binary', 'large', 'invalid-text'].includes(data.type)) viewed(path);
  }, [active, data, path, viewed]);
  if (!data) return <p>{data === null ? t.unavailable : t.loading}</p>;
  return <FileActions file={data} workspace={workspace} path={path} active={active} visible={visible} readOnly={readOnly}
    toolbarTarget={toolbarTarget} onNavigationCheck={onNavigationCheck} onDirtyChange={onDirtyChange} onReload={onReload}>
    {file => <FilePreviewContent file={file} workspace={workspace} path={path} active={visible}
        onOpenFile={onOpenFile} onOpenUrl={onOpenUrl} onReload={onReload} />}
  </FileActions>;
}

export interface WorkspaceFileTab {
  key: string;
  path: string;
  label: string;
  icon: ReactNode;
  onSelect(): boolean;
  onClose(): boolean;
}

interface ExplorerProps {
  workspace: string;
  sessionId: string;
  active: boolean;
  panelVisible?: boolean;
  browse?: boolean;
  browseOpen?: boolean;
  browseRevision?: number;
  expanded?: boolean;
  allowAppFullscreen?: boolean;
  onAppDisplayMode?(mode: 'inline' | 'fullscreen'): void;
  toolbarTarget?: HTMLElement | null;
  treeTarget?: HTMLElement | null;
  request?: WorkspaceFileRequest;
  onRequestConsumed?(request: WorkspaceFileRequest): void;
  apps?: readonly PanelApp[];
  appReady?: boolean;
  onOpenUrl(url: string): void;
  onActivateFile?(): void;
  onFileTabsChange?(tabs: readonly WorkspaceFileTab[], selected: string): void;
  onTreeVisibilityChange?(visible: boolean): void;
  onNavigationCheck?(check?: () => boolean): void;
  onDirtyChange?(dirty: boolean): void;
  viewed(path: string): void;
  forget(path: string): void;
}

export function Files({ workspace, ...props }: Omit<ExplorerProps, 'workspace'> & { workspace?: string }) {
  return workspace ? <Explorer {...props} workspace={workspace} key={workspace} /> : null;
}

const minTreeWidth = 160;
const minPreviewWidth = 180;
const collapseTreeWidth = 80;

const Explorer = memo(function Explorer({ workspace, sessionId, active, panelVisible = true, browse, browseOpen, browseRevision,
  toolbarTarget, treeTarget, request, onRequestConsumed, apps, viewed, forget, onOpenUrl,
  onActivateFile, onFileTabsChange, onTreeVisibilityChange, onNavigationCheck, onDirtyChange, expanded,
  allowAppFullscreen, onAppDisplayMode, appReady = true }: ExplorerProps) {
  const t = labels[useLanguage()];
  const editors = useMessageApps()?.editors;
  const editorAllowClose = editors?.allowClose;
  const editorClose = editors?.close;
  const drawingTargets = useCallback((tabs: readonly OpenFile[]): McpUiTarget[] =>
    tabs.flatMap(tab => tab.app?.appId === drawioAppId ? [{
      sessionId, appId: tab.app.appId, tool: tab.app.tool, file: { workspace, path: tab.path },
    }] : []), [sessionId, workspace]);
  const [revision, refresh] = useState(0);
  const [files, update] = useState<OpenFiles>(() => {
    const initial = editors?.restore(sessionId, workspace);
    const tabs = (initial?.retained ?? []).flatMap(target => {
      const path = target.file?.path;
      if (!path) return [];
      const app = { appId: target.appId, tool: target.tool, label: 'Draw.io' };
      return [{ key: fileKey(path, app), path, app, revision: 0 }];
    });
    const active = initial?.active?.target.file?.path;
    return { tabs, active: tabs.find(tab => tab.path === active)?.key ?? tabs[0]?.key ?? '' };
  });
  const [mutationPaths, setMutationPaths] = useState<readonly string[]>([]);
  const [treeVisible, showTree] = useState(browseOpen ?? true);
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null);
  const [contentWidth, setContentWidth] = useState(0);
  const [requestedTreeWidth, setTreeWidth] = useState<number>();
  const [resizing, setResizing] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const treeRail = useRef<HTMLElement>(null);
  const treeToggle = useRef<HTMLButtonElement>(null);
  const treeId = useId();
  const maxTreeWidth = Math.max(minTreeWidth, contentWidth - minPreviewWidth);
  const clampTreeWidth = (width: number) => Math.min(maxTreeWidth, Math.max(minTreeWidth, width));
  const treeWidth = clampTreeWidth(requestedTreeWidth ?? contentWidth * 0.42);
  const [focusTarget, setFocusTarget] = useState<{ path: string; revision: number }>();
  const focus = useCallback((path: string) =>
    setFocusTarget(current => ({ path, revision: (current?.revision ?? 0) + 1 })), []);
  const handled = useRef<typeof request>();
  const navigation = useRef<() => boolean>();
  const protectsPreview = useRef(false);
  const reportDirty = useCallback((dirty: boolean) => {
    protectsPreview.current = dirty;
    onDirtyChange?.(dirty);
  }, [onDirtyChange]);
  const current = files.tabs.find(tab => tab.key === files.active);
  const setNavigationCheck = useCallback((check?: () => boolean) => {
    navigation.current = check;
    onNavigationCheck?.(check);
  }, [onNavigationCheck]);
  const setLockedPaths = useCallback((paths: readonly string[]) => {
    if (paths.length) flushSync(() => setMutationPaths(paths));
    else setMutationPaths(paths);
  }, []);

  const chooseExisting = useCallback((tab: OpenFile) => {
    if (files.active !== tab.key && navigation.current?.() === false) return false;
    const key = tab.key;
    update(current => ({ ...current, active: key }));
    onActivateFile?.();
    return true;
  }, [files.active, onActivateFile]);

  const select = useCallback((path: string, handler?: FileApp, preview?: FilePreview) => {
    if (!path) return;
    const app = handler ?? defaultFileApp(apps, path);
    const key = fileKey(path, app);
    if (files.active !== key && navigation.current?.() === false) return;
    const prepared = !app && (files.active !== key || !protectsPreview.current) ? preview : undefined;
    update(current => {
      const existing = current.tabs.find(tab => tab.key === key);
      if (!existing)
        return { active: key, tabs: [...current.tabs, { key, path, app, preview: prepared, revision: 0 }] };
      if (prepared && prepared.version !== existing.preview?.version) {
        const refreshed = { ...existing, preview: prepared, revision: existing.revision + 1 };
        return { active: key, tabs: current.tabs.map(tab => tab === existing ? refreshed : tab) };
      }
      return current.active === key ? current : { ...current, active: key };
    });
    onActivateFile?.();
  }, [apps, files.active, onActivateFile]);

  useEffect(() => {
    if (!request) {
      handled.current = undefined;
      return;
    }
    if (handled.current === request) return;
    handled.current = request;
    focus(request.path);
    select(request.path, undefined, request.preview);
    onRequestConsumed?.(request);
  }, [request, select, focus, onRequestConsumed]);

  const closeFile = useCallback((key: string) => {
    if (key === files.active && navigation.current?.() === false) return false;
    const targets = drawingTargets(files.tabs.filter(tab => tab.key === key));
    if (targets.length && editorAllowClose?.(targets) === false) return false;
    if (targets.length) editorClose?.(targets);
    update(files => {
      const index = files.tabs.findIndex(tab => tab.key === key);
      const tabs = files.tabs.filter(tab => tab.key !== key);
      return { tabs, active: files.active === key ? (tabs[index] ?? tabs[index - 1])?.key ?? '' : files.active };
    });
    return true;
  }, [drawingTargets, editorAllowClose, editorClose, files.active, files.tabs]);

  useLayoutEffect(() => {
    onFileTabsChange?.(files.tabs.map(tab => ({
      key: tab.key, path: tab.path, label: filename(tab.path),
      icon: <WorkspaceFileIcon name={tab.path} appId={tab.app?.appId ?? null} tool={tab.app?.tool} />,
      onSelect: () => chooseExisting(tab), onClose: () => closeFile(tab.key),
    })), files.active);
  }, [chooseExisting, closeFile, files, onFileTabsChange]);
  useLayoutEffect(() => () => onFileTabsChange?.([], ''), [onFileTabsChange]);

  useLayoutEffect(() => { if (active && browse) showTree(true); }, [active, browse, browseRevision]);
  useLayoutEffect(() => { if (browseOpen === false) showTree(false); }, [browseOpen]);
  useLayoutEffect(() => { onTreeVisibilityChange?.(treeVisible); }, [onTreeVisibilityChange, treeVisible]);

  useLayoutEffect(() => {
    const frame = treeTarget?.parentElement ?? content.current;
    if (!frame) return;
    const measure = () => {
      if (frame.clientWidth > 0) setContentWidth(frame.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [treeTarget]);

  function reload(path?: string) {
    const targets = path ? drawingTargets(files.tabs.filter(tab => tab.path === path)) : [];
    if (targets.length && editorAllowClose?.(targets) === false) return;
    if (targets.length) editorClose?.(targets);
    refresh(value => value + 1);
    if (path) update(files => ({ ...files, tabs: files.tabs.map(tab => tab.path === path ? { ...tab, preview: undefined, revision: tab.revision + 1 } : tab) }));
  }

  function affected(paths: readonly string[], file: string) {
    const normalize = /^[a-z]:|^\\/i.test(workspace) ? (path: string) => path.toLowerCase() : (path: string) => path;
    return paths.some(path => belongsTo(normalize(path), normalize(file)));
  }

  function beforeMutation(paths: readonly string[]) {
    const targets = drawingTargets(files.tabs.filter(tab => affected(paths, tab.path)));
    return (!targets.length || editorAllowClose?.(targets) !== false) &&
      (!current || !affected(paths, current.path) || navigation.current?.() !== false);
  }

  function changed(next?: string, removed: string[] = []) {
    const targets = drawingTargets(files.tabs.filter(tab => affected(removed, tab.path)));
    if (targets.length) editorClose?.(targets);
    for (const tab of files.tabs) {
      if (affected(removed, tab.path)) forget(tab.path);
    }
    for (const path of removed) forget(path);
    if (removed.length) update(files => {
      let active = files.active;
      const renamed = next && removed.length === 1 ? removed[0] : undefined;
      const tabs = files.tabs.flatMap(tab => {
        if (!affected(removed, tab.path)) return [tab];
        if (!renamed || !next) return [];
        const path = next + tab.path.slice(renamed.length);
        const app = matchingFileApps(apps, path).find(candidate => candidate.appId === tab.app?.appId && candidate.tool === tab.app?.tool);
        const key = fileKey(path, app);
        if (active === tab.key) active = key;
        return [{ key, path, app, revision: tab.revision + 1 }];
      });
      const unique = Array.from(new Map(tabs.map(tab => [tab.key, tab])).values());
      return { tabs: unique, active: unique.some(tab => tab.key === active) ? active : unique.at(-1)?.key ?? '' };
    });
    if (next) focus(next);
    refresh(value => value + 1);
  }

  function reveal(path: string) {
    showTree(true);
    if (path) focus(path);
  }

  function hideTree() {
    if (treeRail.current?.contains(document.activeElement)) treeToggle.current?.focus();
    showTree(false);
  }

  const path = active && !browse ? current?.path : undefined;
  const showToolbar = !!path || (active && browse) || treeVisible;
  const toggleLabel = treeVisible ? t.hideTree : t.showTree;
  const toolbar = <div className="file-workspace-toolbar" role="toolbar" aria-label={t.fileInfo} hidden={!showToolbar}>
    {path ? <FileBreadcrumb key={path} workspace={workspace} path={path} expandLabel={t.expandPath} reveal={reveal} /> :
      <strong className="file-workspace-root" title={workspace}>{workspace.match(/^[A-Za-z]:/)?.[0] ?? workspaceName(workspace)}</strong>}
    <div className="file-workspace-actions" ref={setActionsTarget} />
    <button ref={treeToggle} id="toggle-file-tree" type="button" aria-expanded={treeVisible} aria-controls={treeId}
      aria-label={toggleLabel} title={toggleLabel} onClick={() => treeVisible ? hideTree() : showTree(true)}><FileTreeIcon /></button>
  </div>;
  const tree = <aside id={treeId} ref={treeRail} className="file-tree-rail" aria-hidden={!treeVisible}
    data-visible={treeVisible} data-resizing={resizing} style={{ width: treeVisible ? treeWidth : 0 }}>
    <div role="separator" aria-orientation="vertical" aria-label={t.resizeTree} title={t.resizeTree}
      className="file-tree-grip" tabIndex={treeVisible ? 0 : -1} aria-valuemin={0}
      aria-valuemax={maxTreeWidth} aria-valuenow={treeVisible ? Math.round(treeWidth) : 0}
      onPointerDown={event => {
        if (event.button !== 0 || !treeVisible) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setResizing(true);
      }} onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId) || !treeRail.current) return;
        const nextWidth = treeRail.current.getBoundingClientRect().right - event.clientX;
        if (nextWidth <= collapseTreeWidth) {
          event.currentTarget.releasePointerCapture(event.pointerId);
          treeToggle.current?.focus();
          hideTree();
        } else setTreeWidth(clampTreeWidth(nextWidth));
      }} onLostPointerCapture={() => setResizing(false)} onKeyDown={event => {
        switch (event.key) {
          case 'Escape': hideTree(); break;
          case 'ArrowLeft': setTreeWidth(clampTreeWidth(treeWidth + 24)); break;
          case 'ArrowRight':
            if (treeWidth <= minTreeWidth) hideTree();
            else setTreeWidth(clampTreeWidth(treeWidth - 24));
            break;
          case 'Home': setTreeWidth(minTreeWidth); break;
          case 'End': setTreeWidth(maxTreeWidth); break;
          default: return;
        }
        event.preventDefault();
      }} />
    <div className="file-tree-rail-inner" style={{ width: treeWidth }}>
      <FileTree workspace={workspace} revision={revision} selected={path ?? ''} active={panelVisible && treeVisible} select={select}
        focusPath={focusTarget?.path} focusRevision={focusTarget?.revision} hidden={!treeVisible} changed={changed}
        beforeMutation={beforeMutation} onMutationPathsChange={setLockedPaths}
        onRefresh={() => reload(path && navigation.current?.() !== false ? path : undefined)}
        fileApps={path => matchingFileApps(apps, path).map(app => ({
          id: fileKey(path, app), label: app.label, icon: <WorkspaceFileIcon name={path} appId={app.appId} tool={app.tool} />,
          open: () => select(path, app),
        }))} />
    </div>
  </aside>;

  return <section className="file-panel file-explorer">
    {toolbarTarget === undefined ? toolbar : toolbarTarget && createPortal(toolbar, toolbarTarget)}
    <div ref={content} className="file-browser">
      <div className="file-preview">
        {browse && treeVisible && <div className="file-preview-empty">
          <FolderIcon aria-hidden="true" /><strong>{t.open}</strong><span>{t.choose}</span>
        </div>}
        {files.tabs.map(tab => {
          const shown = active && !browse && tab === current;
          return <div className="file-content" key={tab.key + ':' + tab.revision} hidden={!shown}>
            {tab.app ? <McpUi active={appReady && shown} expanded={expanded && shown} allowFullscreen={allowAppFullscreen}
              onDisplayMode={onAppDisplayMode} onFileViewed={viewed}
              onClose={() => { closeFile(tab.key); }} target={{
              sessionId, appId: tab.app.appId, tool: tab.app.tool, file: { workspace, path: tab.path },
            }} /> : <WorkspacePreview workspace={workspace} tab={tab} active={tab === current} visible={shown}
              toolbarTarget={actionsTarget} viewed={viewed} onOpenUrl={onOpenUrl}
              onOpenFile={path => { focus(path); select(path); }} onReload={() => reload(tab.path)}
              readOnly={affected(mutationPaths, tab.path)} onNavigationCheck={setNavigationCheck} onDirtyChange={reportDirty} />}
          </div>;
        })}
      </div>
      {treeTarget === undefined ? tree : treeTarget && createPortal(tree, treeTarget)}
    </div>
  </section>;
});


function patchFor({ path, before, after, status }: FileChange, t: typeof labels.zh) {
  if (before === undefined || after === undefined) return t.binary;
  if (!before && !after) return t.blank;
  if (before.split('\n', 10001).length > 10000 || after.split('\n', 10001).length > 10000) return t.limitDiff;
  const patch = structuredPatch(status === 'added' ? '/dev/null' : 'a/' + path,
    status === 'deleted' ? '/dev/null' : 'b/' + path, before, after, undefined, undefined,
    { context: 3, timeout: 80, maxEditLength: 1500 });
  if (!patch || patch.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0) > 2000) return t.limitDiff;
  return patch;
}

function Difference({ change, split, wrap }: { change: FileChange; split: boolean; wrap: boolean }) {
  const t = labels[useLanguage()];
  const patch = useMemo(() => patchFor(change, t), [change, t]);
  const showToast = useToast();
  if (typeof patch === 'string') return <p>{patch}</p>;
  return <div id="review-diff" data-mode={split ? 'split' : 'unified'} data-wrap={wrap}>
    <div className="file-toolbar">
      <button title={t.copy} aria-label={t.copy} onClick={async () => {
        try {
          // formatPatch adjusts the start lines of empty ranges in place.
          await navigator.clipboard.writeText(formatPatch(structuredClone(patch)));
          showToast(t.copied, 'success');
        } catch { showToast(t.failed, 'error'); }
      }}><ClipboardDocumentIcon />{t.copy}</button>
    </div>
    <div className="file-code"><div>{patch.hunks.map((hunk, i) =>
      <DiffLines key={i} hunk={hunk} split={split} />)}</div></div>
  </div>;
}

const Changes = memo(function Changes({ workspace, focus }: { workspace: string; focus?: { path: string } }) {
  const t = labels[useLanguage()];
  const [revision, refresh] = useState(0);
  const [filter, setFilter] = useState('');
  const [selected, select] = useState('');
  const [split, setSplit] = useState(false);
  const [wrap, setWrap] = useState(true);
  useEffect(() => {
    if (!focus) return;
    setFilter('');
    select(focus.path);
    refresh(value => value + 1);
  }, [focus]);
  const result = useRead({ workspace, revision, path: '' }, window.harness.files.review);
  const query = filter.trim().toLowerCase();
  const visible = result?.changes.filter(change => change.path.toLowerCase().includes(query));
  return <section className="file-panel">
    <div className="file-toolbar">
      <input type="search" id="review-filter" aria-label={t.filter} placeholder={t.filter}
        value={filter} onChange={event => setFilter(event.target.value)} />
      <span>{visible?.length}</span>
      <button title={t.wrap} aria-label={t.wrap} aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
        <Bars3BottomLeftIcon /></button>
      <button id="review-split" title={t.split} aria-label={t.split} aria-pressed={split}
        onClick={() => setSplit(!split)}><ViewColumnsIcon /></button>
      <button id="review-refresh" title={t.refresh} aria-label={t.refresh}
        onClick={() => refresh(revision + 1)}><ArrowPathIcon /></button>
    </div>
    <p>{t.scope}{result?.limited && ' ' + t.omitted}</p>
    <div className="file-changes">
      {!result && <p>{result === null ? t.unavailable : t.loading}</p>}
      {visible?.length === 0 && <p>{query ? t.nothing : t.unchanged}</p>}
      {visible?.map(change => {
        const open = selected === change.path;
        return <div key={change.path} className="file-change">
          <button data-change={change.path} data-status={change.status} title={change.path} aria-expanded={open}
            onClick={() => select(open ? '' : change.path)}>
            <ChevronRightIcon className="file-arrow" /><span>{change.path}</span><b>{t[change.status]}</b>
          </button>
          {open && <Difference key={revision} change={change} split={split} wrap={wrap} />}
        </div>;
      })}
    </div>
  </section>;
});

export function Review({ workspace, focus }: { workspace?: string; focus?: { path: string } }) {
  return workspace ? <Changes workspace={workspace} focus={focus} key={workspace} /> : null;
}
