import {
  ArrowPathIcon, ArrowTopRightOnSquareIcon, ChevronRightIcon, ClipboardDocumentIcon, DocumentDuplicateIcon,
  FolderIcon, FolderOpenIcon, FolderPlusIcon, LinkIcon, MagnifyingGlassIcon, PencilSquareIcon, ScissorsIcon, Squares2X2Icon, TrashIcon,
} from '@heroicons/react/24/outline';
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { type TreeError, type TreeMutation, workspaceParent } from '@shared/preview/file-tree.js';
import type { FileOpenAction, FolderPage } from '@shared/preview/files.js';
import { WorkspaceFileIcon } from '@/features/cowork/components/shared/file-type-icon';
import { useLanguage } from '@/services/i18n';
import './file-tree.css';

export { WorkspaceFileIcon } from '@/features/cowork/components/shared/file-type-icon';

const copy = {
  zh: {
    title: '文件树', files: '文件', tools: '文件树工具', filter: '筛选文件…', collapse: '全部折叠', refresh: '刷新文件树', open: '打开',
    expand: '展开文件夹', fold: '折叠文件夹', app: (name: string) => '使用 ' + name + ' 打开', menu: '文件操作',
    copy: '复制', cut: '剪切', paste: '粘贴', rename: '重命名', trash: '移入回收站',
    create: '新建文件夹', path: '复制路径', reveal: '在文件夹中显示',
    openDefault: '使用系统默认应用打开', chooseApplication: '选择打开方式',
    cannotRead: '无法读取此文件夹', loading: '加载中…',
    limited: '目录过大或层级过深，仅显示部分条目。', empty: '此文件夹为空', noMatches: '没有匹配的文件',
    cancel: '取消', confirm: '确认将此项目移入系统回收站？', name: '名称', submit: '确定', createAction: '创建',
    unavailable: '当前平台或剪贴板没有可用的文件操作。', 'clipboard-changed': '系统剪贴板已变化，请重新粘贴。',
    'already-exists': '同名项目已存在，请使用其他名称。', changed: '文件或目录已变化，请刷新后再试。',
    failed: '操作未完成，请检查文件名、工作目录和权限后再试。', copied: '已复制', moved: '已剪切',
  },
  en: {
    title: 'File tree', files: 'Files', tools: 'File tree tools', filter: 'Filter files…', collapse: 'Collapse all folders', refresh: 'Refresh file tree', open: 'Open',
    expand: 'Expand folder', fold: 'Collapse folder', app: (name: string) => 'Open with ' + name, menu: 'File actions',
    copy: 'Copy', cut: 'Cut', paste: 'Paste', rename: 'Rename', trash: 'Move to trash',
    create: 'New folder', path: 'Copy path', reveal: 'Show in folder',
    openDefault: 'Open with the default app', chooseApplication: 'Choose an app',
    cannotRead: 'Unable to read this folder', loading: 'Loading…',
    limited: 'Some items exceed the folder size or depth limit.', empty: 'This folder is empty', noMatches: 'No matching files',
    cancel: 'Cancel', confirm: 'Move this item to the system trash?', name: 'Name', submit: 'Confirm', createAction: 'Create',
    unavailable: 'No file action is available on this platform or clipboard.', 'clipboard-changed': 'The clipboard changed. Paste again.',
    'already-exists': 'An item with this name exists. Choose a different name.', changed: 'The file or folder changed. Refresh to try again.',
    failed: 'Could not finish the operation. Check the name, folder, and permissions, then try again.', copied: 'Copied', moved: 'Cut',
  },
};

export interface FileTreeOpenAction {
  id: string;
  label: string;
  icon: ReactNode;
  open(): void;
}

interface FileTreeProps {
  workspace: string;
  revision: number;
  selected: string;
  select(path: string): void;
  beforeMutation(paths: readonly string[]): boolean;
  onMutationPathsChange(paths: readonly string[]): void;
  changed(path?: string, removed?: string[]): void;
  focusPath?: string;
  focusRevision?: number;
  hidden?: boolean;
  active?: boolean;
  onRefresh?(): void;
  fileApps?(path: string): FileTreeOpenAction[];
}

interface Row {
  path: string;
  name: string;
  directory: boolean;
  depth: number;
}
type Pages = Record<string, FolderPage | null>;
type MenuTarget = { x: number; y: number; row?: Row };
type MenuItem = { id: string; label: string; icon: ReactNode; disabled?: boolean; separated?: boolean; select(): void };
type Edit = { kind: 'trash' | 'rename' | 'create-directory'; path: string; name: string };

function rowsFor(pages: Pages, expanded: Set<string>, query: string, parent = '', depth = 0): Row[] {
  return (pages[parent]?.entries ?? []).flatMap(({ name, directory }) => {
    const path = parent ? parent + '/' + name : name;
    const children = directory && (expanded.has(path) || query) ? rowsFor(pages, expanded, query, path, depth + 1) : [];
    return children.length || !query || name.toLocaleLowerCase().includes(query) ?
      [{ path, name, directory, depth }, ...children] : [];
  });
}

function ContextMenu({ target, items, label, close }: { target: MenuTarget; items: MenuItem[]; label: string; close(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    node.popover = 'auto';
    node.showPopover();
    const rect = node.getBoundingClientRect();
    node.style.left = Math.max(8, Math.min(target.x, window.innerWidth - rect.width - 8)) + 'px';
    node.style.top = Math.max(8, Math.min(target.y, window.innerHeight - rect.height - 8)) + 'px';
    node.querySelector<HTMLButtonElement>('button:enabled')?.focus();
    const hide = () => { if (!node.matches(':popover-open')) close(); };
    node.addEventListener('toggle', hide);
    return () => {
      node.removeEventListener('toggle', hide);
      node.hidePopover();
    };
  }, [target, close]);
  function keyboard(event: KeyboardEvent) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>('button:enabled'));
    const position = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
      (position + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }
  return createPortal(<div className="file-tree-menu" ref={ref} aria-label={label} role="menu" onKeyDown={keyboard}
    onContextMenu={event => event.preventDefault()}>
    {items.map(item => <div key={item.id} role="none" className={item.separated ? 'file-tree-menu-group' : undefined}>
      <button type="button" role="menuitem" data-tree-action={item.id} disabled={item.disabled}
        onClick={() => { close(); item.select(); }}>{item.icon}<span>{item.label}</span></button>
    </div>)}
  </div>, document.body);
}

function MutationDialog({ edit, active, error, dismiss, submit }: {
  edit: Edit; active: boolean; error?: TreeError; dismiss(): void; submit(name: string): void;
}) {
  const t = copy[useLanguage()];
  const [name, set] = useState(edit.name);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    input.current?.select();
    return () => node.close();
  }, []);
  const title = edit.kind === 'trash' ? t.trash : edit.kind === 'rename' ? t.rename : t.create;
  return <dialog className="file-tree-edit" id="file-tree-mutation" ref={dialog} aria-label={title}
    onCancel={event => { event.preventDefault(); if (!active) dismiss(); }}>
    <form onSubmit={event => { event.preventDefault(); submit(name); }}>
      <h2>{title}</h2>
      {edit.kind === 'trash' ? <p>{t.confirm}</p> : <label>{t.name}
        <input ref={input} value={name} disabled={active} maxLength={255} aria-invalid={!!error}
          onChange={event => set(event.target.value)} />
      </label>}
      {error && <p role="alert">{t[error]}</p>}
      <footer>
        <button type="button" onClick={dismiss} disabled={active}>{t.cancel}</button>
        <button className="primary-action" id="file-tree-confirm" disabled={active || (edit.kind !== 'trash' && !name.trim())}>
          {edit.kind === 'rename' ? t.rename : edit.kind === 'create-directory' ? t.createAction : t.submit}
        </button>
      </footer>
    </form>
  </dialog>;
}

export function FileTree({ workspace, revision, selected, select, beforeMutation, onMutationPathsChange, changed, focusPath,
  focusRevision, hidden, active = true, onRefresh, fileApps }: FileTreeProps) {
  const t = copy[useLanguage()];
  const bridge = window.harness.files;
  const windows = navigator.platform.startsWith('Win');
  const tree = useRef<HTMLDivElement>(null);
  const commands = useRef(new Map<string, symbol>());
  const readDirectories = useRef(new Set<string>());
  const pendingFocus = useRef<string>();
  const context = useRef<HTMLElement>();
  const operating = useRef(false);
  const mutationHandlers = useRef({ beforeMutation, changed });
  const current = useRef<string>();
  const visible = useRef(active && !hidden);
  const shown = active && !hidden;
  const clipboardTicket = useRef(0);
  const [pages, setPages] = useState<Pages>({});
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(new Set<string>());
  const [filter, setFilter] = useState('');
  const [focus, setFocus] = useState('');
  const [clipboard, setClipboard] = useState(() => ({ available: windows, canPaste: false }));
  const [menu, setMenu] = useState<MenuTarget>();
  const [edit, setEdit] = useState<Edit>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TreeError>();
  const [status, setStatus] = useState<'copied' | 'moved'>();
  current.current = workspace;
  visible.current = shown;
  mutationHandlers.current = { beforeMutation, changed };

  const load = useCallback((directory: string) => {
    const ticket = Symbol();
    commands.current.set(directory, ticket);
    readDirectories.current.add(directory);
    setLoading(true);
    void bridge.list(workspace, directory).catch(() => null).then(page => {
      if (commands.current.get(directory) !== ticket) return;
      commands.current.delete(directory);
      if (!commands.current.size) setLoading(false);
      setPages(prior => ({ ...prior, [directory]: page }));
    });
  }, [bridge, workspace]);

  useEffect(() => {
    if (!shown) return;
    const pending = commands.current;
    for (const path of new Set(['', ...readDirectories.current])) load(path);
    return () => pending.clear();
  }, [load, revision, shown]);

  const updateClipboard = useCallback(() => {
    const ticket = ++clipboardTicket.current;
    void bridge.tree.clipboard(workspace).then(info => {
      if (info && ticket === clipboardTicket.current && current.current === workspace) setClipboard(info);
    }).catch(() => {});
  }, [bridge, workspace]);

  useEffect(() => {
    if (!shown) return;
    updateClipboard();
    window.addEventListener('focus', updateClipboard);
    return () => { window.removeEventListener('focus', updateClipboard); };
  }, [shown, updateClipboard]);

  useEffect(() => {
    if (!focusPath) return;
    setFilter('');
    setFocus(focusPath);
    pendingFocus.current = focusPath;
    const ancestors = focusPath.split('/').slice(0, -1).map((_part, index, parts) => parts.slice(0, index + 1).join('/'));
    setExpanded(prior => new Set([...prior, ...ancestors]));
    for (const directory of ancestors) if (!readDirectories.current.has(directory)) load(directory);
  }, [focusPath, focusRevision, load]);

  const rows = rowsFor(pages, expanded, filter.trim().toLocaleLowerCase());

  useLayoutEffect(() => {
    if (!shown || !pendingFocus.current) return;
    const node = tree.current?.querySelector<HTMLButtonElement>('[data-relative-path="' + CSS.escape(pendingFocus.current) + '"]');
    if (!node?.checkVisibility()) return;
    pendingFocus.current = undefined;
    node.scrollIntoView({ block: 'nearest' });
    node.focus({ preventScroll: true });
  }, [rows, shown]);

  useEffect(() => {
    current.current = workspace;
    return () => { current.current = undefined; };
  }, [workspace]);

  useEffect(() => {
    if (shown) return;
    setMenu(undefined);
    setEdit(undefined);
  }, [shown]);

  function focusRow(path?: string) {
    if (!path) return;
    setFocus(path);
    tree.current?.querySelector<HTMLButtonElement>('[data-relative-path="' + CSS.escape(path) + '"]')?.focus();
  }

  function toggle(row: Row, open = !expanded.has(row.path)) {
    setExpanded(prior => {
      const next = new Set(prior);
      if (open) next.add(row.path);
      else next.delete(row.path);
      return next;
    });
    if (open && (!readDirectories.current.has(row.path) || pages[row.path] === null)) load(row.path);
  }

  function open(row: Row) {
    if (row.directory) toggle(row);
    else select(row.path);
  }

  function showMenu(row: Row | undefined, origin: HTMLElement, x: number, y: number) {
    context.current = origin;
    setMenu({ row, x, y });
    setError(undefined);
    setStatus(undefined);
    updateClipboard();
  }

  const closeMenu = useCallback(() => {
    setMenu(undefined);
    context.current?.focus({ preventScroll: true });
  }, []);

  function refresh() {
    for (const path of new Set(['', ...readDirectories.current])) load(path);
  }

  function start(kind: Edit['kind'], row?: Row) {
    setError(undefined);
    setStatus(undefined);
    const path = kind === 'create-directory' ? targetDirectory(row) : row?.path;
    if (path === undefined) return;
    setEdit({ kind, path, name: kind === 'rename' ? row?.name ?? '' : '' });
  }

  function targetDirectory(row?: Row) {
    return row ? row.directory ? row.path : workspaceParent(row.path) : '';
  }

  async function mutate(request: TreeMutation) {
    if (operating.current || current.current !== workspace || !visible.current) return;
    operating.current = true;
    setBusy(true);
    setError(undefined);
    setStatus(undefined);
    let locked = false;
    try {
      const prepared = await bridge.tree.prepare(workspace, request);
      if (current.current !== workspace || !visible.current) return;
      if (!prepared.ok) { setError(prepared.error); return; }
      const { affected, revision } = prepared.value;
      if (affected.length && !mutationHandlers.current.beforeMutation(affected)) return;
      if (current.current !== workspace || !visible.current) return;
      if (affected.length) {
        locked = true;
        onMutationPathsChange(affected);
      }
      const result = await bridge.tree.apply(workspace, request, revision);
      if (current.current !== workspace) return;
      if (!result.ok) {
        setError(result.error);
        mutationHandlers.current.changed();
        return;
      }
      if (result.value.path) {
        pendingFocus.current = result.value.path;
        setFocus(result.value.path);
        if (request.kind === 'create-directory' && request.path) {
          setExpanded(prior => new Set([...prior, request.path]));
          if (!readDirectories.current.has(request.path)) load(request.path);
        }
      }
      mutationHandlers.current.changed(result.value.path, result.value.removed);
      setEdit(undefined);
      updateClipboard();
    } catch { if (current.current === workspace) setError('failed'); }
    finally {
      if (locked) onMutationPathsChange([]);
      operating.current = false;
      setBusy(false);
    }
  }

  async function transfer(row: Row, mode: 'copy' | 'move') {
    setError(undefined);
    setStatus(undefined);
    try {
      const result = await bridge.tree.transfer(workspace, row.path, mode);
      if (current.current !== workspace) return;
      if (result) setStatus(mode === 'move' ? 'moved' : 'copied');
      else setError('failed');
      updateClipboard();
    } catch { if (current.current === workspace) setError('failed'); }
  }

  async function copyPath(path: string) {
    setError(undefined);
    setStatus(undefined);
    try {
      if (!await bridge.tree.copyPath(workspace, path)) throw new Error();
      if (current.current !== workspace) return;
      setStatus('copied');
      updateClipboard();
    } catch { if (current.current === workspace) setError('failed'); }
  }

  function openSystem(path: string, action: FileOpenAction) {
    setError(undefined);
    setStatus(undefined);
    void bridge.open(workspace, path, action).then(result => {
      if (!result && current.current === workspace) setError('failed');
    }).catch(() => { if (current.current === workspace) setError('failed'); });
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const origin = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-relative-path]');
    if (!origin && event.target !== event.currentTarget) return;
    const index = rows.findIndex(row => row.path === origin?.dataset.relativePath);
    const row = rows[index];
    const key = event.key.toLowerCase();
    const command = event.ctrlKey || event.metaKey;
    let perform: (() => void) | undefined;
    if ((event.shiftKey && key === 'f10') || key === 'contextmenu') perform = () => {
      const node = origin ?? event.currentTarget;
      const rect = node.getBoundingClientRect();
      showMenu(row, node, rect.left + 10, rect.bottom);
    };
    else if (!busy && command && row && clipboard.available && (key === 'c' || key === 'x'))
      perform = () => void transfer(row, key === 'c' ? 'copy' : 'move');
    else if (!busy && command && key === 'v' && clipboard.available)
      perform = () => void mutate({ kind: 'paste', path: targetDirectory(row) });
    else if (!busy && command && event.shiftKey && key === 'n') perform = () => start('create-directory', row);
    else if (!busy && row && clipboard.available && key === 'f2') perform = () => start('rename', row);
    else if (!busy && row && clipboard.available && key === 'delete') perform = () => start('trash', row);
    else if (!command && key === 'arrowdown') perform = () => focusRow(rows[index + 1]?.path);
    else if (!command && key === 'arrowup') perform = () => focusRow(rows[index - 1]?.path);
    else if (!command && key === 'home') perform = () => focusRow(rows[0]?.path);
    else if (!command && key === 'end') perform = () => focusRow(rows.at(-1)?.path);
    else if (row?.directory && key === 'arrowright') perform = () => {
      if (!expanded.has(row.path)) toggle(row, true);
      else if (rows[index + 1]?.depth > row.depth) focusRow(rows[index + 1].path);
    };
    else if (row && key === 'arrowleft') perform = () => {
      if (row.directory && expanded.has(row.path)) toggle(row, false);
      else focusRow(workspaceParent(row.path));
    };
    if (perform) {
      event.preventDefault();
      event.stopPropagation();
      perform();
    }
  }

  const menuRow = menu?.row;
  const items: MenuItem[] = [];
  if (menuRow) {
    items.push({ id: 'open', label: menuRow.directory ? expanded.has(menuRow.path) ? t.fold : t.expand : t.open,
      icon: <FolderOpenIcon />, select: () => open(menuRow) });
    if (!menuRow.directory) {
      for (const app of fileApps?.(menuRow.path) ?? []) {
        items.push({ id: 'app-' + app.id, label: t.app(app.label), icon: app.icon, select: app.open });
      }
      items.push({ id: 'open-default', label: t.openDefault, icon: <ArrowTopRightOnSquareIcon />,
        select: () => openSystem(menuRow.path, 'default') });
      if (windows) items.push({ id: 'choose-application', label: t.chooseApplication, icon: <Squares2X2Icon />,
        select: () => openSystem(menuRow.path, 'choose') });
    }
    items.push(
      { id: 'copy', label: t.copy, icon: <DocumentDuplicateIcon />, disabled: busy || !clipboard.available, separated: true,
        select: () => void transfer(menuRow, 'copy') },
      { id: 'cut', label: t.cut, icon: <ScissorsIcon />, disabled: busy || !clipboard.available,
        select: () => void transfer(menuRow, 'move') },
    );
  }
  items.push(
    { id: 'new-folder', label: t.create, icon: <FolderPlusIcon />, disabled: busy,
      select: () => start('create-directory', menuRow) },
    { id: 'paste', label: t.paste, icon: <ClipboardDocumentIcon />, disabled: busy || !clipboard.canPaste,
      select: () => void mutate({ kind: 'paste', path: targetDirectory(menuRow) }) },
  );
  if (menuRow) items.push(
    { id: 'rename', label: t.rename, icon: <PencilSquareIcon />, disabled: busy || !clipboard.available, separated: true,
      select: () => start('rename', menuRow) },
    { id: 'trash', label: t.trash, icon: <TrashIcon />, disabled: busy || !clipboard.available,
      select: () => start('trash', menuRow) },
  );
  items.push(
    { id: 'copy-path', label: t.path, icon: <LinkIcon />, separated: true, select: () => void copyPath(menuRow?.path ?? '') },
    { id: 'reveal', label: t.reveal, icon: <FolderOpenIcon />, select: () => openSystem(menuRow?.path ?? '', 'reveal') },
    { id: 'refresh', label: t.refresh, icon: <ArrowPathIcon />, separated: true, select: refresh },
  );
  const first = rows.some(row => row.path === focus) ? focus : rows[0]?.path;
  return <section className="file-tree" aria-label={t.files} hidden={hidden}>
    <div className="file-tree-toolbar" role="toolbar" aria-label={t.tools}>
      <span>{t.files}</span>
      <button id="files-refresh" type="button" title={t.refresh} aria-label={t.refresh} aria-busy={loading}
        onClick={onRefresh ?? refresh}><ArrowPathIcon aria-hidden="true" /></button>
      <button type="button" title={t.collapse} aria-label={t.collapse} disabled={!expanded.size && !filter}
        onClick={() => {
          pendingFocus.current = undefined;
          setExpanded(new Set());
          setFilter('');
          setFocus('');
        }}>
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M4 13V4h9M9 9h11v11H9zM12 14.5h5" stroke="currentColor" strokeWidth="1.5"
            strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
    <div className="file-tree-search">
      <label><MagnifyingGlassIcon aria-hidden="true" /><input id="file-tree-filter" value={filter} placeholder={t.filter} aria-label={t.filter}
        onChange={event => setFilter(event.target.value)} onKeyDown={event => {
          if (event.key === 'ArrowDown' && rows.length) { event.preventDefault(); focusRow(rows[0].path); }
        }} /></label>
    </div>
    {!edit && error && <p className="file-tree-feedback" role="alert">{t[error]}</p>}
    {!edit && status && <p className="file-tree-feedback" role="status">{t[status]}</p>}
    <div className="file-tree-rows" id="workspace-file-tree" role="tree" aria-label={t.title} ref={tree}
      tabIndex={rows.length ? -1 : 0} onKeyDown={keyboard}
      onContextMenu={event => {
        const origin = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-relative-path]');
        const row = rows.find(item => item.path === origin?.dataset.relativePath);
        event.preventDefault();
        showMenu(row, origin ?? event.currentTarget, event.clientX, event.clientY);
      }}>
      {!rows.length && <p className="file-tree-empty" role={pages[''] === null ? 'alert' : 'status'}>
        {pages[''] === undefined ? t.loading : pages[''] === null ? t.cannotRead : filter ? t.noMatches : t.empty}
      </p>}
      {rows.map(row => {
        const openDirectory = row.directory && expanded.has(row.path);
        const page = pages[row.path];
        return <div role="none" key={row.path}>
          <button className="file-entry" type="button" role="treeitem" aria-level={row.depth + 1}
            style={{ paddingInlineStart: 8 + row.depth * 16 }} data-relative-path={row.path}
            data-directory={row.directory ? row.path : undefined} data-file={row.directory ? undefined : row.path}
            title={row.path} aria-expanded={row.directory ? openDirectory : undefined}
            aria-current={selected === row.path} aria-selected={selected === row.path}
            tabIndex={first === row.path ? 0 : -1} onFocus={() => setFocus(row.path)} onClick={() => open(row)}>
            {row.directory ? <ChevronRightIcon className="file-arrow" aria-hidden="true" /> :
              <span className="file-arrow" aria-hidden="true" />}
            {row.directory ? <FolderIcon className="file-folder-icon" aria-hidden="true" /> :
              <WorkspaceFileIcon name={row.name} />}
            <span className="file-entry-name">{row.name}</span>
            {openDirectory && page === undefined && <span className="file-entry-loading">{t.loading}</span>}
          </button>
          {openDirectory && !filter && page !== undefined && (!page?.entries.length || page.limited) &&
            <p className="file-tree-note" style={{ paddingInlineStart: 40 + row.depth * 16 }}
              role={page === null ? 'alert' : undefined}>
              {page === null ? t.cannotRead : page.limited ? t.limited : t.empty}
            </p>}
        </div>;
      })}
      {pages['']?.limited && <p className="file-tree-note">{t.limited}</p>}
    </div>
    {menu && shown && <ContextMenu target={menu} items={items} label={t.menu} close={closeMenu} />}
    {edit && shown && <MutationDialog edit={edit} active={busy} error={error} dismiss={() => { setEdit(undefined); setError(undefined); }}
      submit={name => void mutate(edit.kind === 'trash' ? { kind: edit.kind, path: edit.path } : { kind: edit.kind, path: edit.path, name })} />}
  </section>;
}
