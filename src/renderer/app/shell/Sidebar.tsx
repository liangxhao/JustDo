import {
  ChevronRightIcon, ClockIcon, FolderOpenIcon, MagnifyingGlassIcon, PencilSquareIcon, PlusIcon, TrashIcon,
} from '@heroicons/react/24/outline';
import { type ComponentProps, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import { Rail, type DesktopPage } from './NavigationRail';
import { defaultShortcuts, keyBinding } from '@shared/app/shortcuts.js';
import { usePreferences } from '@/services/rendererPreferences';
import type { ChatGroup, SessionAction, SessionMatch } from '@shared/protocol.js';
import { CreateGroupDialog, DeleteGroupDialog } from '@/features/cowork/components/sessions/group-dialog';
import { GroupHeader } from '@/features/cowork/components/sessions/group-header';
import { SessionMenu, type SessionMenuAction } from '@/features/cowork/components/sessions/session-menu';
import { SessionDeleteDialog, SessionDialog, type SessionDialogKind } from '@/features/cowork/components/sessions/session-dialog';
import { useToast } from './toast-context';
import { externalViewerKey, type ExternalViewerThread } from '@shared/app/external-access.js';
import { Status } from '@shared/protocol.js';
import './sidebar.css';

const labels = {
  zh: {
    groups: '对话分组', add: '新建分组', move: '移动到分组', none: '未分组', time: '按时间分组', folder: '按工作区分组',
    noFolder: '未设置工作区', days: ['今天', '昨天', '过去 7 天', '过去 30 天', '更早'],
    batch: '批量操作', all: '全选', duplicate: '复制当前会话', copyId: '复制主会话 ID', export: '导出',
    details: '会话详情', diagnostics: '诊断', copiedId: '主会话 ID 已复制', copyFailed: '未能复制主会话 ID。', exported: '会话已导出。',
    failure: '操作失败，请重试', moreRows: '加载更多', searching: '搜索中…',
    more: '管理对话', rename: '重命名', pin: '置顶', pinChat: '置顶对话', unpin: '取消置顶', remove: '删除', delete: '删除对话',
    cancel: '取消',
    resize: '调整会话列表宽度', recent: '最近对话', search: '搜索对话', empty: '没有匹配的对话',
    archive: '归档对话', restore: '取消归档', unread: '标为未读', read: '标为已读', unreadStatus: '未读', archived: '已归档',
    working: '运行中', busy: '请先等待当前回复结束或点击停止。', newChat: '新对话',
    external: '外部会话', noSessions: '暂无会话',
  },
  en: {
    groups: 'Chat groups', add: 'New group', move: 'Move to group', none: 'Ungrouped', time: 'Group by time',
    folder: 'Group by workspace', noFolder: 'No workspace', days: ['Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days', 'Earlier'],
    batch: 'Batch actions', all: 'Select All', duplicate: 'Duplicate conversation', copyId: 'Copy main session ID', export: 'Export',
    details: 'Session details', diagnostics: 'Diagnostics', copiedId: 'Main session ID copied',
    copyFailed: 'Could not copy the main session ID.', exported: 'Conversation exported.',
    failure: 'Action failed. Try again.', moreRows: 'Load more', searching: 'Searching…',
    more: 'Manage chat', rename: 'Rename', pin: 'Pin', pinChat: 'Pin conversation', unpin: 'Unpin', remove: 'Delete', delete: 'Delete conversation',
    cancel: 'Cancel',
    resize: 'Resize chat list', recent: 'Recent chats', search: 'Search chats', empty: 'No matching chats',
    archive: 'Archive conversation', restore: 'Unarchive', unread: 'Mark as unread', read: 'Mark as read', unreadStatus: 'Unread', archived: 'Archived',
    working: 'Running', busy: 'Wait for a reply or stop it first.', newChat: 'New chat',
    external: 'External conversations', noSessions: 'No conversations',
  },
};

const sessionDrag = 'application/x-session-id';
const groupDrag = 'application/x-session-group-id';

function isGroupHeader(target: EventTarget | null) {
  return target instanceof Element && !!target.closest('.session-group-header');
}

type Rows = NonNullable<Snapshot['sessions']>;
type MenuTarget = { id: string; owner: string; anchor: { x: number; y: number; trigger: HTMLElement } };
interface SidebarProps {
  workspacePending: boolean;
  scheduleBadge: ComponentProps<typeof Rail>['scheduleBadge'];
  folder?: string;
  draftIds?: string[];
  onManage(id: string, action: SessionAction): void;
  onDelete(ids: string[]): void;
  sessionId: string;
  sessionGroupScope?: string;
  loadingConversation: boolean;
  sessions: Rows;
  externalRows: ExternalViewerThread[];
  viewedExternal?: ExternalViewerThread;
  officialMore: boolean;
  locked: boolean;
  branchAvailable: boolean;
  navigationLocked?: boolean;
  busy: boolean;
  page: DesktopPage;
  minContent: number;
  onPage(page: DesktopPage): void;
  onSettings(): void;
  onNew(): void;
  onSelect(id: string, hit?: { messageId: string; query: string }): void;
  onExternalSelect(row: ExternalViewerThread): void;
  onExternalRefresh(): void;
  onOfficialMore(): void;
}

function dayIndex(timestamp: number) {
  const date = new Date(timestamp);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}

function InlineTitle({ name, label, onFinish }: { name: string; label: string; onFinish(value?: string, focusRow?: boolean): void }) {
  const [title, setTitle] = useState(name);
  const editor = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useLayoutEffect(() => {
    editor.current?.focus();
    editor.current?.select();
  }, []);
  function finish(value?: string, focusRow?: boolean) {
    if (finished.current) return;
    finished.current = true;
    onFinish(value?.trim(), focusRow);
  }
  return <input id="chat-title" className="session-title-editor" aria-label={label} value={title} maxLength={120}
    ref={editor}
    onChange={event => setTitle(event.target.value)} onBlur={() => finish(title)} onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(event.key === 'Enter' ? title : undefined, true);
      }
    }} />;
}

export function Sidebar({ sessionId, sessionGroupScope, loadingConversation, sessions, locked, branchAvailable, navigationLocked = locked, busy, page, minContent, folder, scheduleBadge, workspacePending,
  onPage, onSettings, onNew, onSelect, draftIds, onManage, onDelete, externalRows, viewedExternal,
  onExternalSelect, onExternalRefresh, officialMore, onOfficialMore }: SidebarProps) {
  const showToast = useToast();
  const home = page === 'chat' || page === 'external';
  const { shortcuts, showArchivedSessions } = usePreferences();
  const searchKey = shortcuts.search ?? defaultShortcuts.search;
  const newKey = shortcuts.newChat ?? defaultShortcuts.newChat;
  const settingsKey = shortcuts.settings ?? defaultShortcuts.settings;
  const search = useRef<HTMLDialogElement>(null);
  const [menu, setMenu] = useState<MenuTarget>();
  const [actions, setActions] = useState<{ target: MenuTarget; dialog: SessionDialogKind }>();
  const [deleting, setDeleting] = useState<{ owner: string; ids: string[]; batch: boolean; trigger: HTMLElement }>();
  const [renaming, setRenaming] = useState<MenuTarget>();
  const [error, setError] = useState(false);
  const [groupCatalog, setGroupCatalog] = useState<{ scope: string; groups: ChatGroup[]; saving?: true }>();
  const saving = useRef<string>();
  const activeGroups = groupCatalog?.scope === sessionGroupScope ? groupCatalog : undefined;
  const groups = activeGroups?.groups ?? [];
  const canEditGroups = !!activeGroups && !activeGroups.saving && !workspacePending;
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState<string>();
  const [groupDrop, setGroupDrop] = useState<string>();
  const [folded, setFolded] = useState<string[]>(['chrome', 'external']);
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [selection, setSelection] = useState<string[]>();
  const [byFolder, setByFolder] = useState(() => localStorage.getItem('sidebar.groupBy') === 'workspace');
  const [hits, setHits] = useState<SessionMatch[]>();
  const language = i18nService.getLanguage();
  const t = labels[language];
  const [collapsed, setCollapsed] = useState(false);
  const [query, setQuery] = useState('');
  const [finding, setFinding] = useState(false);
  function openSearch() {
    setFinding(true);
    search.current?.showModal();
  }
  function closeSearch() {
    search.current?.close();
    setQuery('');
    setFinding(false);
  }
  const [viewport, setViewport] = useState(window.innerWidth);
  const [preferredWidth, setPreferredWidth] = useState(() => Number(localStorage.getItem('sidebar.width')) || 240);
  const drag = useRef<{ pointerId: number; offset: number; start: number; latest: number; original: number }>();
  const cancelResize = useCallback((pointerId?: number) => {
    const resize = drag.current;
    if (!resize || (pointerId !== undefined && resize.pointerId !== pointerId)) return;
    drag.current = undefined;
    setPreferredWidth(resize.original);
  }, []);
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  function persistWidth(value: number) {
    try { localStorage.setItem('sidebar.width', String(value)); } catch { setError(true); }
  }
  useEffect(() => {
    try { localStorage.setItem('sidebar.groupBy', byFolder ? 'workspace' : 'time'); } catch { setError(true); }
  }, [byFolder]);
  useEffect(() => {
    setSelection(undefined);
    setMenu(undefined);
    setActions(undefined);
    setDeleting(undefined);
    setRenaming(undefined);
    setCreatingGroup(false);
    setDeletingGroup(undefined);
    setGroupDrop(undefined);
  }, [sessionId, sessionGroupScope, workspacePending]);
  useEffect(() => {
    setGroupCatalog(undefined);
    if (!sessionGroupScope) return;
    let stale = false;
    void window.harness.groups(sessionGroupScope).then(groups => {
      if (!stale) setGroupCatalog({ scope: sessionGroupScope, groups });
    }).catch(() => { if (!stale) setError(true); });
    return () => {
      stale = true;
      if (saving.current === sessionGroupScope) saving.current = undefined;
    };
  }, [sessionGroupScope]);
  const term = finding && home && !collapsed ? query.trim() : '';
  useEffect(() => {
    if (finding && (!home || collapsed || !search.current?.open)) closeSearch();
  }, [finding, home, collapsed, viewport]);
  useEffect(() => {
    setHits(undefined);
    if (!term || !sessionId) return;
    let stale = false;
    const timer = setTimeout(() => {
      void window.harness.search(sessionId, term).then(rows => {
        if (!stale) setHits(rows);
      }).catch(() => { if (!stale) { setError(true); setHits([]); } });
    }, 180);
    return () => { stale = true; clearTimeout(timer); };
  }, [sessionId, term]);
  const maxWidth = Math.min(480, viewport - 56 - minContent);
  const minWidth = Math.min(180, maxWidth);
  const clamp = (next: number) => Math.max(minWidth, Math.min(next, maxWidth));
  const width = clamp(preferredWidth);
  const visible = home && !collapsed && maxWidth >= 140;
  useEffect(() => {
    if (!visible) { cancelResize(); return; }
    const cancel = () => cancelResize();
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, [visible, cancelResize]);
  useEffect(() => {
    if (!visible) { setCreatingGroup(false); setDeletingGroup(undefined); setGroupDrop(undefined); }
    if (!visible || locked) setDeleting(undefined);
    if (!visible || (locked && !busy)) {
      setMenu(undefined);
      setActions(undefined);
      setRenaming(undefined);
    }
  }, [visible, locked, busy]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || document.querySelector('dialog[open]')) return;
      if (e.key === 'Escape') setSelection(undefined);
      const binding = keyBinding(e);
      if (binding === settingsKey) { e.preventDefault(); setMenu(undefined); onSettings(); return; }
      if (!visible) return;
      if (binding === searchKey) { e.preventDefault(); setMenu(undefined); openSearch(); }
      if (binding === newKey && !navigationLocked) { e.preventDefault(); onNew(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [visible, navigationLocked, onNew, onSettings, searchKey, newKey, settingsKey]);

  function save(next: ChatGroup[]) {
    if (!canEditGroups || saving.current === activeGroups.scope) return;
    const { scope } = activeGroups;
    const known = new Set(draftIds);
    for (const row of sessions) if (!row.source) known.add(row.id);
    const currentGroups = next.map(group => ({ ...group, members: group.members.filter(id => known.has(id)) }));
    saving.current = scope;
    setGroupCatalog({ ...activeGroups, saving: true });
    const finish = (groups: ChatGroup[]) => {
      saving.current = undefined;
      setGroupCatalog({ scope, groups });
    };
    void window.harness.groups(scope, currentGroups).then(groups => {
      if (saving.current === scope) finish(groups);
    }, () => {
      if (saving.current !== scope) return;
      finish(activeGroups.groups);
      showToast(t.failure, 'error');
    });
  }
  function move(id: string, destination: string) {
    if (!sessions.some(row => row.id === id && !row.source)) return;
    save(groups.map(group => ({ ...group, members: group.id === destination ?
      [...new Set([...group.members, id])] : group.members.filter(item => item !== id) })));
  }
  function updateGroup(id: string, patch: Partial<Pick<ChatGroup, 'name' | 'color'>>) {
    save(groups.map(group => group.id === id ? { ...group, ...patch } : group));
  }
  function reorderGroup(id: string, destination: number) {
    const source = groups.findIndex(group => group.id === id);
    if (source < 0 || source === destination || !groups[destination]) return;
    const next = [...groups];
    const [moved] = next.splice(source, 1);
    next.splice(destination, 0, moved);
    save(next);
  }
  function manage(id: string, trigger: HTMLElement, x?: number, y?: number) {
    if ((locked && !busy) || selection) return;
    const rect = trigger.getBoundingClientRect();
    setMenu(current => x === undefined && current?.id === id && current.owner === sessionId ? undefined :
      { id, owner: sessionId, anchor: { x: x ?? rect.left, y: y ?? rect.bottom, trigger } });
  }
  function action(target: MenuTarget, row: Rows[number], type: SessionMenuAction) {
    setMenu(undefined);
    if (type === 'duplicate' ? !branchAvailable : locked && type !== 'details' && type !== 'diagnostics' && type !== 'copyId') return;
    if (type === 'delete') {
      setDeleting({ owner: target.owner, ids: [row.id], batch: false, trigger: target.anchor.trigger });
      return;
    }
    if (type === 'details' || type === 'diagnostics' || type === 'export') {
      setActions({ target, dialog: type });
      return;
    }
    if (type === 'rename') { setRenaming(target); return; }
    target.anchor.trigger.focus({ preventScroll: true });
    switch (type) {
      case 'batch': setSelection([row.id]); break;
      case 'pin': onManage(row.id, { type: 'pin', pinned: !row.pinned }); break;
      case 'duplicate': onManage(row.id, { type: 'duplicate' }); break;
      case 'archive': onManage(row.id, { type: 'archive', archived: !row.archived }); break;
      case 'unread': onManage(row.id, { type: 'unread', unread: !row.unread }); break;
      case 'copyId':
        void window.harness.copySessionId(target.owner, row.id)
          .then(() => showToast(t.copiedId, 'success'), () => showToast(t.copyFailed, 'error'));
        break;
    }
  }
  const today = dayIndex(Date.now());
  const assigned = new Map(groups.flatMap(group => group.members.map(id => [id, group.id] as const)));
  const buckets = new Map<string, Rows>();
  for (const row of sessions) {
    if (row.archived && !showArchivedSessions) continue;
    if (row.source === 'chrome' && !row.archived && externalRows.some(item =>
      item.source === 'chrome' && item.inCurrentScope && item.id === row.id && !item.canContinue)) continue;
    const age = today - dayIndex(row.updatedAt);
    const key = row.source === 'chrome' ? 'chrome' : assigned.get(row.id) ?? (row.pinned ? 'pin' : byFolder ? 'folder' :
      String(age <= 0 ? 0 : age === 1 ? 1 : age <= 7 ? 2 : age <= 30 ? 3 : 4));
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(row);
  }
  const toggle = (id: string) => setSelection(current => current?.includes(id) ?
    current.filter(item => item !== id) : [...current ?? [], id]);
  const listed: string[] = [];
  function section(key: string, name: string, group?: ChatGroup, groupIndex = -1) {
    const rows = buckets.get(key) ?? [];
    const sourceGroup = key === 'external' || key === 'chrome';
    const readOnly = sourceGroup ? externalRows.filter(row => (!row.archived || showArchivedSessions) &&
      (key === 'external' ? row.source !== 'chrome' :
        row.source === 'chrome' && !(row.canContinue && rows.some(candidate => candidate.id === row.id)))) : [];
    if (!rows.length && !group && !sourceGroup) return null;
    const open = !folded.includes(key);
    const pageSize = sourceGroup ? 20 : 30;
    const limit = limits[key] ?? pageSize;
    const shown = open ? rows.slice(0, limit) : [];
    const shownReadOnly = open ? readOnly.slice(0, limit - shown.length) : [];
    listed.push(...shown.map(row => row.id));
    const toggleGroup = () => {
      if (!open && sourceGroup) onExternalRefresh();
      setFolded(current => open ? [...current, key] : current.filter(id => id !== key));
    };
    const editable = !sourceGroup && canEditGroups && !selection;
    const count = rows.length + readOnly.length;
    return <section key={key} className="chat-section" data-session-group={group?.id} data-source-group={sourceGroup ? key : undefined}
      data-group-drop={group && groupDrop === key ? '' : undefined}
      onDragOver={event => {
        const session = event.dataTransfer.types.includes(sessionDrag);
        const reorder = group && event.dataTransfer.types.includes(groupDrag) && isGroupHeader(event.target);
        if (!editable || (!session && !reorder)) {
          if (groupDrop === key) setGroupDrop(undefined);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (group && groupDrop !== key) setGroupDrop(key);
      }} onDragLeave={event => {
        if (groupDrop === key && (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)))
          setGroupDrop(undefined);
      }} onDragEnd={() => setGroupDrop(undefined)} onDrop={event => {
        setGroupDrop(undefined);
        if (!editable) return;
        event.preventDefault();
        const draggedGroup = event.dataTransfer.getData(groupDrag);
        if (draggedGroup) {
          if (group && isGroupHeader(event.target)) reorderGroup(draggedGroup, groupIndex);
        } else {
          const id = event.dataTransfer.getData(sessionDrag);
          if (sessions.some(row => row.id === id)) move(id, group?.id ?? '');
        }
      }}>
      {group ? <GroupHeader group={group} count={rows.length} expanded={open} editable={editable}
        canMoveUp={groupIndex > 0} canMoveDown={groupIndex < groups.length - 1} onToggle={toggleGroup}
        onRename={name => updateGroup(group.id, { name })} onColor={color => updateGroup(group.id, { color })}
        onShift={offset => reorderGroup(group.id, groupIndex + offset)} onDelete={() => setDeletingGroup(group.id)}
        onDragStart={editable ? event => {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData(groupDrag, group.id);
        } : undefined} /> : <div className="group-line history-group-line">
        <button aria-expanded={open} onClick={toggleGroup}>
          <ChevronRightIcon />
          {key === 'folder' && <FolderOpenIcon />}
          <span title={key === 'folder' ? folder : name}>{name}</span>
          <small>{count}</small>
        </button>
      </div>}
      {open && <div className={group ? 'session-group-panel' : undefined}>
        {shown.map(row => {
          const selected = key === 'chrome' && viewedExternal?.source === 'chrome'
            ? viewedExternal.id === row.id && viewedExternal.canContinue : page === 'chat' && row.id === sessionId;
          const canReadChrome = row.source === 'chrome' && (row.running || externalRows.some(item =>
            item.id === row.id && item.source === 'chrome' && item.canContinue));
          const date = new Date(row.updatedAt);
          const editingTitle = !locked && renaming?.owner === sessionId && renaming.id === row.id;
          return <div className="session-item" key={row.id} draggable={!row.source && !locked && !selection && !editingTitle && !row.archived}
            onDragStart={event => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData(sessionDrag, row.id);
            }}
            onContextMenu={event => {
              if (editingTitle) return;
              event.preventDefault();
              const trigger = event.currentTarget.querySelector<HTMLElement>('[data-session-id]');
              if (!trigger) return;
              if (event.clientX || event.clientY) manage(row.id, trigger, event.clientX, event.clientY);
              else manage(row.id, trigger);
            }}>
            {selection && <input type="checkbox" aria-label={row.title || t.newChat} checked={selection.includes(row.id)}
              onChange={() => toggle(row.id)} />}
            {editingTitle ? <InlineTitle name={row.title ?? ''} label={t.rename} onFinish={(title, focusRow) => {
              setRenaming(undefined);
              if (focusRow) requestAnimationFrame(() => {
                document.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(row.id)}"]`)?.focus({ preventScroll: true });
              });
              if (title && title !== row.title) onManage(row.id, { type: 'rename', title });
            }} /> : <button data-session-id={row.id} disabled={locked && !busy && !canReadChrome} aria-current={selected ? 'page' : undefined}
              aria-disabled={((navigationLocked && !canReadChrome) || row.archived) || undefined}
              onKeyDown={event => {
                if (selection || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return;
                event.preventDefault();
                manage(row.id, event.currentTarget);
              }}
              title={busy ? t.busy : (row.title || t.newChat) + ' · ' + date.toLocaleString(language)} onClick={() => {
                setMenu(undefined);
                if (navigationLocked && !canReadChrome) return;
                if (selection) toggle(row.id);
                else if (!selection && !row.archived && (!selected || page === 'external')) onSelect(row.id);
              }}>
              <span>{row.title || t.newChat}</span>
              {((selected && busy) || row.running) && <i aria-label={t.working} />}
              {row.archived && <small className="session-archived">{t.archived}</small>}
              {row.unread && !row.archived && <span className="session-unread" title={t.unreadStatus} aria-label={t.unreadStatus} />}
            </button>}
          </div>;
        })}
        {shownReadOnly.map(row => {
          const id = externalViewerKey(row);
          const selected = viewedExternal && externalViewerKey(viewedExternal) === id;
          return <div className="session-item" key={id}>
            <button type="button" data-external-session={id} aria-current={selected ? 'page' : undefined}
              title={(row.title || t.newChat) + ' · ' + new Date(row.updatedAt).toLocaleString(language)}
              onClick={() => onExternalSelect(row)}>
              <span>{row.title || t.newChat}</span>
              {(row.status === Status.Running || row.status === Status.Stopping) && <i aria-label={t.working} />}
              {row.archived && <small className="session-archived">{t.archived}</small>}
            </button>
          </div>;
        })}
        {sourceGroup && !count && <p className="source-group-empty">{t.noSessions}</p>}
        {(count > limit || (key === 'external' && officialMore)) && <button onClick={() => {
          if (key === 'external' && count <= limit) onOfficialMore();
          setLimits(current => ({ ...current, [key]: limit + pageSize }));
        }}>{t.moreRows}</button>}
      </div>}
    </section>;
  }
  const custom = groups.map((group, index) => section(group.id, group.name, group, index));
  const pinned = section('pin', t.pin);
  const history = byFolder ? section('folder', folder?.split(/[\\/]/).pop() || t.noFolder) :
    t.days.map((name, index) => section(String(index), name));
  const selected = listed.filter(id => selection?.includes(id));
  const removedGroup = groups.find(group => group.id === deletingGroup);
  const searchable = new Map((finding ? sessions : []).map(row => [row.id, row]));
  const externalMatches = term ? externalRows.filter(row => !row.archived && !row.canContinue &&
    row.title.toLocaleLowerCase(language).includes(term.toLocaleLowerCase(language))) : [];
  const results = new Map<string, SessionMatch>();
  if (finding) {
    const queryText = term.trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
    for (const row of searchable.values()) {
      if (!queryText || `${row.title ?? ''}\n${row.id}\n${folder ?? ''}`.toLocaleLowerCase().includes(queryText)) {
        results.set(row.id, { id: row.id, snippet: '' });
      }
    }
    hits?.forEach(hit => {
      const row = searchable.get(hit.id);
      if (row && (hit.messageId || row.title === undefined || results.has(hit.id))) results.set(hit.id, hit);
    });
  }
  const openable = (id: string) => {
    const row = searchable.get(id);
    return !!row && !row.archived;
  };
  const menuRow = menu?.owner === sessionId ? sessions.find(row => row.id === menu.id) : undefined;
  const dialogRow = actions?.target.owner === sessionId ? sessions.find(row => row.id === actions.target.id) : undefined;
  function openResult(hit: SessionMatch) {
    if (locked || !openable(hit.id)) return;
    closeSearch();
    onSelect(hit.id, hit.messageId ? { messageId: hit.messageId, query: term } : undefined);
  }
  return <>
    <Rail scheduleBadge={scheduleBadge} visible={visible} page={page} onHome={() => {
      setCollapsed(page === 'chat' && !collapsed);
      onPage('chat');
    }} onPlugins={() => onPage('plugins')} onSchedules={() => onPage('schedules')} onExternal={() => {
      setCollapsed(false);
      setFolded(current => current.filter(key => key !== 'external'));
      onExternalRefresh();
      onPage('external');
    }} onSettings={onSettings} />
    {visible && <aside id="session-list" style={{ width }} data-loading-conversation={loadingConversation || undefined}>
      <div role="separator" tabIndex={0} aria-label={t.resize} aria-orientation="vertical"
        aria-valuenow={width} aria-valuemin={minWidth} aria-valuemax={maxWidth}
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary || drag.current) return;
          event.preventDefault();
          drag.current = {
            pointerId: event.pointerId, offset: event.clientX - width, start: width, latest: width, original: preferredWidth,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const resize = drag.current;
          if (!resize || resize.pointerId !== event.pointerId) return;
          resize.latest = clamp(Math.round(event.clientX - resize.offset));
          setPreferredWidth(resize.latest === resize.start ? resize.original : resize.latest);
        }}
        onPointerUp={event => {
          const resize = drag.current;
          if (!resize || resize.pointerId !== event.pointerId) return;
          drag.current = undefined;
          if (resize.latest !== resize.start) persistWidth(resize.latest);
        }}
        onPointerCancel={event => cancelResize(event.pointerId)}
        onLostPointerCapture={event => cancelResize(event.pointerId)}
        onKeyDown={event => {
          const action = { ArrowLeft: width - 24, ArrowRight: width + 24, Home: minWidth, End: maxWidth };
          if (!Object.hasOwn(action, event.key)) return;
          event.preventDefault();
          const next = clamp(action[event.key as keyof typeof action]);
          if (next === width || drag.current) return;
          setPreferredWidth(next);
          persistWidth(next);
        }} />
      <div className="session-tools">
        <button id="new-session" disabled={navigationLocked} title={navigationLocked && busy ? t.busy : t.newChat + (newKey ? ' (' + newKey + ')' : '')} onClick={onNew}>
          <PencilSquareIcon />{t.newChat}</button>
        <button id="open-search" aria-label={t.search} title={t.search + (searchKey ? ' (' + searchKey + ')' : '')} onClick={openSearch}>
          <MagnifyingGlassIcon /></button>
      </div>
      {error && <button role="alert" onClick={() => setError(false)}>{t.failure}</button>}
      <div className="sessions">
        <div className="list-heading"><span>{t.groups}</span>
          <button id="new-group" type="button" aria-label={t.add} title={t.add} disabled={!canEditGroups}
            onClick={() => setCreatingGroup(true)}><PlusIcon strokeWidth={2} /></button>
        </div>
        {custom}
        {pinned}
        {section('chrome', 'Chrome')}
        {section('external', t.external)}
        <div className="list-heading session-history-heading"
          onDragOver={event => event.preventDefault()}
          onDrop={event => {
            const id = event.dataTransfer.getData(sessionDrag);
            if (assigned.has(id)) move(id, '');
          }}>
          <span>{t.recent}</span>
          <button aria-pressed={!byFolder} title={t.time} aria-label={t.time} onClick={() => setByFolder(false)}><ClockIcon /></button>
          <button aria-pressed={byFolder} title={t.folder} aria-label={t.folder} onClick={() => setByFolder(true)}><FolderOpenIcon /></button>
        </div>
        {history}
      </div>
      {selection && <div className="batch-tools">
        <label><input type="checkbox" checked={!!listed.length && selected.length === listed.length}
          onChange={event => setSelection(event.target.checked ? listed : [])} /> {t.all}</label>
        <button id="batch-delete" type="button" disabled={locked || !selected.length} aria-label={t.remove} title={t.remove}
          onClick={event => setDeleting({ owner: sessionId, ids: selected, batch: true, trigger: event.currentTarget })}>
          <TrashIcon aria-hidden="true" />{selected.length || ''}
        </button>
        <button onClick={() => setSelection(undefined)}>{t.cancel}</button>
      </div>}
      <dialog className="model-settings find-chats" ref={search} onCancel={closeSearch}>
        <form onSubmit={event => {
          event.preventDefault();
          const first = [...results.values()].find(hit => openable(hit.id));
          if (first) openResult(first);
          else if (externalMatches[0]) {
            closeSearch();
            onExternalSelect(externalMatches[0]);
          }
        }}>
          <label className="search"><MagnifyingGlassIcon />
            <input id="session-search" type="search" value={query} placeholder={t.search} aria-label={t.search}
              autoFocus maxLength={200} onChange={event => {
                if (event.target.value.trim() !== term) setHits(undefined);
                setQuery(event.target.value);
              }} />
          </label>
          <button type="button" onClick={closeSearch}>{t.cancel}</button>
        </form>
        {!results.size && !externalMatches.length && <p>{term && sessionId && !hits ? t.searching : t.empty}</p>}
        {[...results.values()].map(hit => {
          const row = searchable.get(hit.id)!;
          return <button type="button" className="search-hit" key={hit.id} disabled={locked}
            onClick={() => {
              if (row.archived) onManage(hit.id, { type: 'archive', archived: false });
              else openResult(hit);
            }}>
            {row.title || t.newChat}<small>{row.archived ? t.archived + ' · ' + t.restore : hit.snippet}</small>
          </button>;
        })}
        {externalMatches.map(row => <button type="button" className="search-hit" key={externalViewerKey(row)}
          onClick={() => { closeSearch(); onExternalSelect(row); }}>
          {row.title || t.newChat}<small>{row.source === 'chrome' ? 'Chrome' : t.external}</small>
        </button>)}
      </dialog>
      {creatingGroup && canEditGroups && <CreateGroupDialog colors={groups.map(group => group.color)}
        onDismiss={() => {
          setCreatingGroup(false);
          requestAnimationFrame(() => document.getElementById('new-group')?.focus({ preventScroll: true }));
        }}
        onCreate={value => save([...groups, { ...value, id: crypto.randomUUID(), members: [] }])} />}
      {removedGroup && canEditGroups && <DeleteGroupDialog name={removedGroup.name}
        onDismiss={() => {
          setDeletingGroup(undefined);
          requestAnimationFrame(() => {
            document.querySelector<HTMLElement>(`[data-session-group="${CSS.escape(removedGroup.id)}"] .session-group-header`)
              ?.focus({ preventScroll: true });
          });
        }} onDelete={() => save(groups.filter(group => group.id !== removedGroup.id))} />}
      {!locked && deleting?.owner === sessionId && deleting.ids.every(id => sessions.some(row => row.id === id)) &&
        <SessionDeleteDialog count={deleting.batch ? deleting.ids.length : undefined} onDismiss={() => {
          setDeleting(undefined);
          requestAnimationFrame(() => deleting.trigger.focus({ preventScroll: true }));
        }} onDelete={() => {
          setDeleting(undefined);
          if (deleting.batch) setSelection(undefined);
          onDelete(deleting.ids);
        }} />}
      {menu && menuRow && !selection && (!locked || busy) && <SessionMenu key={menu.id} anchor={menu.anchor} label={t.more}
        labels={{ ...t, pin: menuRow.pinned ? t.unpin : t.pinChat, archive: menuRow.archived ? t.restore : t.archive,
          unread: menuRow.unread ? t.read : t.unread }} pinned={!!menuRow.pinned}
        hidden={menuRow.archived ? ['unread', 'pin', 'duplicate'] : undefined}
        groups={!menuRow.source && !locked && canEditGroups ? groups : []}
        groupId={menuRow.source ? undefined : assigned.get(menuRow.id)}
        disabled={{
          ...(locked && { batch: t.busy, pin: t.busy, rename: t.busy, export: t.busy, delete: t.busy, archive: t.busy, unread: t.busy }),
          ...(!branchAvailable && { duplicate: t.busy }),
        }}
        onDismiss={() => setMenu(undefined)} onAction={type => action(menu, menuRow, type)}
        onMove={id => {
          setMenu(undefined);
          if (!locked && (id === '' || groups.some(group => group.id === id))) move(menuRow.id, id);
        }} />}
      {actions && dialogRow && (!locked || actions.dialog === 'details' || actions.dialog === 'diagnostics') &&
        <SessionDialog key={`${actions.dialog}-${dialogRow.id}`} kind={actions.dialog} row={dialogRow} sessionId={sessionId}
          folder={folder} group={groups.find(group => group.id === assigned.get(dialogRow.id))?.name}
          onDismiss={() => {
            setActions(undefined);
            requestAnimationFrame(() => actions.target.anchor.trigger.focus({ preventScroll: true }));
          }} onExport={format => {
            setActions(undefined);
            if (!locked) void window.harness.exportSession(sessionId, dialogRow.id, format).then(saved => {
              if (saved) showToast(t.exported, 'success');
            }, () => showToast(t.failure, 'error')).finally(() => {
              if (document.activeElement === document.body) actions.target.anchor.trigger.focus({ preventScroll: true });
            });
          }} />}
    </aside>}
  </>;
}
