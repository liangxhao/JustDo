import {
  ChevronRightIcon, ClockIcon, FolderOpenIcon, MagnifyingGlassIcon, PencilSquareIcon, PlusIcon,
} from '@heroicons/react/24/outline';
import { type ComponentProps, useEffect, useRef, useState } from 'react';

import { i18nService } from './i18n';
import { Rail, type DesktopPage } from './rail';
import { defaultShortcuts, keyBinding } from '../shortcuts.js';
import { usePreferences } from './preferences-store';
import type { ChatGroup, SessionAction, SessionMatch } from '../protocol.js';
import './sidebar.css';

const labels = {
  zh: {
    groups: '对话分组', add: '新建分组', edit: '编辑分组', move: '移动到分组', none: '未分组', save: '保存',
    up: '上移', down: '下移', drop: '删除分组并保留其中的对话？', time: '按时间分组', folder: '按工作区分组',
    noFolder: '未设置工作区', days: ['今天', '昨天', '过去 7 天', '过去 30 天', '更早'],
    batch: '批量操作', all: '全选可见项', copy: '复制对话', copyId: '复制会话 ID', export: '导出对话', details: '会话详情',
    failure: '操作失败，请重试', color: '分组颜色', moreRows: '加载更多', searching: '搜索中…',
    more: '管理对话', rename: '重命名', pin: '置顶', unpin: '取消置顶', remove: '删除',
    confirm: '移入最近删除？未发送的草稿会丢失。', cancel: '取消', trash: '最近删除', restore: '恢复',
    resize: '调整会话列表宽度', recent: '最近对话', search: '搜索对话', empty: '没有匹配的对话', draft: '草稿',
    working: '运行中', busy: '请先等待当前回复结束或点击停止。', newChat: '新对话',
  },
  en: {
    groups: 'Chat groups', add: 'New group', edit: 'Edit group', move: 'Move to group', none: 'Ungrouped', save: 'Save',
    up: 'Move up', down: 'Move down', drop: 'Remove this group and keep its chats?', time: 'Group by time',
    folder: 'Group by workspace', noFolder: 'No workspace', days: ['Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days', 'Earlier'],
    batch: 'Batch actions', all: 'Select visible', copy: 'Duplicate chat', copyId: 'Copy session ID', export: 'Export chat', details: 'Chat details',
    failure: 'Action failed. Try again.', color: 'Group color', moreRows: 'Load more', searching: 'Searching…',
    more: 'Manage chat', rename: 'Rename', pin: 'Pin', unpin: 'Unpin', remove: 'Delete',
    confirm: 'Move to Recently deleted? Unsent drafts will be lost.', cancel: 'Cancel', trash: 'Recently deleted', restore: 'Restore',
    resize: 'Resize chat list', recent: 'Recent chats', search: 'Search chats', empty: 'No matching chats', draft: 'Draft',
    working: 'Running', busy: 'Wait for a reply or stop it first.', newChat: 'New chat',
  },
};

type Rows = NonNullable<Snapshot['sessions']>;
type RailActions = Omit<ComponentProps<typeof Rail>, 'visible' | 'page' | 'onHome' | 'onPlugins' | 'onSchedules' | 'onSettings'>;
interface SidebarProps {
  rail: RailActions;
  folder?: string;
  deleted: NonNullable<Snapshot['deletedSessions']>;
  onManage(id: string, action: SessionAction): void;
  onDelete(ids: string[]): void;
  sessionId: string;
  sessions: Rows;
  hasDraft(id: string): boolean;
  locked: boolean;
  busy: boolean;
  page: DesktopPage;
  minContent: number;
  onPage(page: DesktopPage): void;
  onSettings(): void;
  onNew(): void;
  onSelect(id: string, hit?: { messageId: string; query: string }): void;
}

function dayIndex(timestamp: number) {
  const date = new Date(timestamp);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}

export function Sidebar({ sessionId, sessions, hasDraft, locked, busy, page, minContent, folder, rail,
  onPage, onSettings, onNew, onSelect, deleted, onManage, onDelete }: SidebarProps) {
  const home = page === 'chat';
  const dialog = useRef<HTMLDialogElement>(null);
  const { shortcuts } = usePreferences();
  const searchKey = shortcuts.search ?? defaultShortcuts.search;
  const newKey = shortcuts.newChat ?? defaultShortcuts.newChat;
  const settingsKey = shortcuts.settings ?? defaultShortcuts.settings;
  const search = useRef<HTMLDialogElement>(null);
  const editor = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState('');
  const [title, setTitle] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState(false);
  const [groups, setGroups] = useState<ChatGroup[]>([]);
  const [loaded, setLoaded] = useState('');
  const saving = useRef(false);
  const version = useRef(0);
  const [editing, setEditing] = useState<ChatGroup>();
  const [folded, setFolded] = useState<string[]>([]);
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [selection, setSelection] = useState<string[]>();
  const [byFolder, setByFolder] = useState(() => localStorage.getItem('sidebar.groupBy') === 'workspace');
  const [hits, setHits] = useState<SessionMatch[]>();
  const chosen = sessions.find(row => row.id === target);
  const submit = (action: SessionAction) => {
    if (!chosen || locked) return;
    dialog.current?.close();
    onManage(chosen.id, action);
  };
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
  const drag = useRef(0);
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => {
    try { localStorage.setItem('sidebar.width', String(preferredWidth)); } catch { setError(true); }
  }, [preferredWidth]);
  useEffect(() => {
    try { localStorage.setItem('sidebar.groupBy', byFolder ? 'workspace' : 'time'); } catch { setError(true); }
  }, [byFolder]);
  const active = sessions.some(row => row.id === sessionId);
  useEffect(() => {
    version.current++;
    saving.current = false;
    let stale = false;
    setSelection(undefined);
    setLoaded('');
    setGroups([]);
    if (active) void window.harness.groups(sessionId).then(list => {
      if (!stale) { setGroups(list); setLoaded(sessionId); }
    }).catch(() => { if (!stale) setError(true); });
    return () => { stale = true; };
  }, [sessionId, active]);
  const term = finding && active && home && !collapsed ? query.trim() : '';
  useEffect(() => {
    if (finding && (!active || !search.current?.open)) closeSearch();
  }, [active, finding, home, collapsed, viewport]);
  useEffect(() => {
    setHits(undefined);
    if (!term) return;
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
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || document.querySelector('dialog[open]')) return;
      if (e.key === 'Escape') setSelection(undefined);
      const binding = keyBinding(e);
      if (binding === settingsKey) { e.preventDefault(); onSettings(); return; }
      if (!visible) return;
      if (binding === searchKey) { e.preventDefault(); openSearch(); }
      if (binding === newKey && !locked) { e.preventDefault(); onNew(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [visible, locked, onNew, onSettings, searchKey, newKey, settingsKey]);

  function save(next: ChatGroup[]) {
    if (!loaded || loaded !== sessionId || saving.current) return;
    const generation = version.current;
    saving.current = true;
    setLoaded('');
    void window.harness.groups(sessionId, next).then(saved => {
      if (generation === version.current) setGroups(saved);
    }).catch(() => setError(true)).finally(() => {
      if (generation !== version.current) return;
      saving.current = false;
      setLoaded(sessionId);
    });
  }
  function move(id: string, destination: string) {
    save(groups.map(group => ({ ...group, members: group.id === destination ?
      [...new Set([...group.members, id])] : group.members.filter(item => item !== id) })));
  }
  function edit(group?: ChatGroup) {
    setEditing(group ?? { id: crypto.randomUUID(), name: '', color: '#647bea', members: [] });
    editor.current?.showModal();
  }
  function manage(row: Rows[number]) {
    setTarget(row.id);
    setConfirm(false);
    setTitle(row.title);
    dialog.current?.showModal();
  }
  const today = dayIndex(Date.now());
  const assigned = new Map(groups.flatMap(group => group.members.map(id => [id, group.id] as const)));
  const buckets = new Map<string, Rows>();
  for (const row of sessions) {
    const age = today - dayIndex(row.updatedAt);
    const key = assigned.get(row.id) ?? (row.pinned ? 'pin' : byFolder ? 'folder' :
      String(age <= 0 ? 0 : age === 1 ? 1 : age <= 7 ? 2 : age <= 30 ? 3 : 4));
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(row);
  }
  const toggle = (id: string) => setSelection(current => current?.includes(id) ?
    current.filter(item => item !== id) : [...current ?? [], id]);
  const listed: string[] = [];
  function section(key: string, name: string, group?: ChatGroup) {
    const rows = buckets.get(key) ?? [];
    if (!rows.length && !group) return null;
    const open = !folded.includes(key);
    const limit = limits[key] ?? 30;
    const shown = open ? rows.slice(0, limit) : [];
    listed.push(...shown.map(row => row.id));
    return <section key={key} className="chat-section"
      onDragOver={event => event.preventDefault()} onDrop={event => {
        const id = event.dataTransfer.getData('application/x-session-id');
        if (sessions.some(row => row.id === id)) move(id, group?.id ?? '');
      }}>
      <div className="group-line">
        <button aria-expanded={open} onClick={() => setFolded(open ? [...folded, key] : folded.filter(k => k !== key))}>
          {group ? <i style={{ background: group.color }} /> : <ChevronRightIcon />}
          {key === 'folder' && <FolderOpenIcon />}
          <span title={key === 'folder' ? folder : name}>{name}</span>
          <small>{rows.length}</small>{group && <ChevronRightIcon />}
        </button>
        {group && <button disabled={loaded !== sessionId} title={t.edit} aria-label={t.edit} onClick={() => edit(group)}>•••</button>}
      </div>
      {shown.map(row => {
        const selected = row.id === sessionId;
        const date = new Date(row.updatedAt);
        return <div className="session-item" key={row.id} draggable={!locked && !selection}
          onDragStart={event => event.dataTransfer.setData('application/x-session-id', row.id)}
          onContextMenu={event => { event.preventDefault(); if (!locked && !selection) manage(row); }}>
          {selection && <input type="checkbox" aria-label={row.title || t.newChat} checked={selection.includes(row.id)}
            onChange={() => toggle(row.id)} />}
          <button data-session-id={row.id} disabled={locked} aria-current={selected ? 'page' : undefined}
            title={busy ? t.busy : (row.title || t.newChat) + ' · ' + date.toLocaleString(language)} onClick={() => {
              if (selection) toggle(row.id);
              else if (!selected) onSelect(row.id);
            }}>
            <span>{row.pinned && <b aria-label={t.pin}>★ </b>}{row.title || t.newChat}</span>
            {selected && busy ? <i aria-label={t.working} /> : hasDraft(row.id) && <small>{t.draft}</small>}
          </button>
          {!selection && <button className="manage-chat" aria-label={t.more} title={t.more} disabled={locked}
            onClick={() => manage(row)}>•••</button>}
        </div>;
      })}
      {open && rows.length > limit && <button onClick={() => setLimits({ ...limits, [key]: limit + 30 })}>{t.moreRows}</button>}
    </section>;
  }
  const custom = groups.map(group => section(group.id, group.name, group));
  const pinned = section('pin', t.pin);
  const history = byFolder ? section('folder', folder?.split(/[\\/]/).pop() || t.noFolder) :
    t.days.map((name, index) => section(String(index), name));
  const selected = listed.filter(id => selection?.includes(id));
  const index = groups.findIndex(group => group.id === editing?.id);
  const titles = new Map(finding ? sessions.map(row => [row.id, row.title]) : []);
  const results = !finding ? [] : term ? hits : sessions.map(row => ({ id: row.id, snippet: '' }));
  function openResult(hit: SessionMatch) {
    closeSearch();
    onSelect(hit.id, hit.messageId ? { messageId: hit.messageId, query: term } : undefined);
  }
  return <>
    <Rail {...rail} visible={visible} page={page} onHome={() => {
      setCollapsed(home && !collapsed);
      onPage('chat');
    }} onPlugins={() => onPage('plugins')} onSchedules={() => onPage('schedules')} onSettings={onSettings} />
    {visible && <aside id="session-list" style={{ width }}>
      <div role="separator" tabIndex={0} aria-label={t.resize} aria-orientation="vertical"
        aria-valuenow={width} aria-valuemin={minWidth} aria-valuemax={maxWidth}
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          drag.current = event.clientX - width;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            setPreferredWidth(clamp(Math.round(event.clientX - drag.current)));
          }
        }}
        onKeyDown={event => {
          const action = { ArrowLeft: width - 24, ArrowRight: width + 24, Home: minWidth, End: maxWidth };
          if (!Object.hasOwn(action, event.key)) return;
          event.preventDefault();
          setPreferredWidth(clamp(action[event.key as keyof typeof action]));
        }} />
      <div className="session-tools">
        <button id="new-session" disabled={locked} title={busy ? t.busy : t.newChat + (newKey ? ' (' + newKey + ')' : '')} onClick={onNew}>
          <PencilSquareIcon />{t.newChat}</button>
        <button id="open-search" aria-label={t.search} title={t.search + (searchKey ? ' (' + searchKey + ')' : '')} onClick={openSearch}>
          <MagnifyingGlassIcon /></button>
      </div>
      {error && <button role="alert" onClick={() => setError(false)}>{t.failure}</button>}
      <div className="sessions">
        <div className="list-heading"><span>{t.groups}</span>
          <button id="new-group" aria-label={t.add} title={t.add} disabled={!loaded || loaded !== sessionId} onClick={() => edit()}>
            <PlusIcon /></button>
        </div>
        {custom}
        {pinned}
        <div className="list-heading" onDragOver={event => event.preventDefault()} onDrop={event => {
          const id = event.dataTransfer.getData('application/x-session-id');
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
        <button disabled={locked || !selected.length} onClick={() => {
          if (window.confirm(selected.length + ' · ' + t.confirm)) { setSelection(undefined); onDelete(selected); }
        }}>{t.remove} ({selected.length})</button>
        <button onClick={() => setSelection(undefined)}>{t.cancel}</button>
      </div>}
      <dialog className="model-settings find-chats" ref={search} onCancel={closeSearch}>
        <form onSubmit={event => {
          event.preventDefault();
          if (results?.length && !locked) openResult(results[0]);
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
        {!results ? <p>{t.searching}</p> : !results.length ? <p>{t.empty}</p> : results.map(hit =>
          <button type="button" className="search-hit" key={hit.id} disabled={locked}
            onClick={() => openResult(hit)}>
            {titles.get(hit.id) || t.newChat}<small>{hit.snippet}</small>
          </button>)}
      </dialog>
      <dialog className="model-settings group-editor" ref={editor} aria-label={index < 0 ? t.add : t.edit}>
        {editing && <form onSubmit={event => {
          event.preventDefault();
          if (!editing.name.trim()) return;
          const value = { ...editing, name: editing.name.trim() };
          save(index < 0 ? [...groups, value] : groups.map(g => g.id === value.id ? value : g));
          editor.current?.close();
        }}>
          <h2>{index < 0 ? t.add : t.edit}</h2>
          <div className="group-fields">
            <input id="group-name" autoFocus required maxLength={60} aria-label={t.groups} value={editing.name}
              onChange={event => setEditing({ ...editing, name: event.target.value })} />
            <input type="color" aria-label={t.color} value={editing.color}
              onChange={event => setEditing({ ...editing, color: event.target.value })} />
          </div>
          <footer>
            {index >= 0 && <>
              <button type="button" onClick={() => {
                if (window.confirm(t.drop)) { save(groups.filter(g => g.id !== editing.id)); editor.current?.close(); }
              }}>{t.remove}</button>
              {[-1, 1].map(delta => <button type="button" key={delta} disabled={!groups[index + delta]} onClick={() => {
                const next = [...groups];
                next.splice(index, 1);
                next.splice(index + delta, 0, editing);
                save(next);
                editor.current?.close();
              }}>{delta < 0 ? t.up : t.down}</button>)}
            </>}
            <button type="button" onClick={() => editor.current?.close()}>{t.cancel}</button>
            <button className="primary-action" disabled={!editing.name.trim()}>{t.save}</button>
          </footer>
        </form>}
      </dialog>
      {!!deleted.length && <details className="chat-trash">
        <summary>{t.trash} ({deleted.length})</summary>
        {deleted.map(row => <button key={row.id} disabled={locked}
          onClick={() => onManage(row.id, { type: 'restore' })}>
          <span>{row.title || t.newChat}</span>{t.restore}
        </button>)}
      </details>}
      <dialog className="model-settings chat-actions" ref={dialog} aria-label={t.more}>
        {chosen && <form onSubmit={event => {
          event.preventDefault();
          if (!confirm && title.trim()) submit({ type: 'rename', title });
        }}>
          <h2>{t.more}</h2>
          {confirm ? <p>{t.confirm}</p> : <label>{t.rename}
            <input id="chat-title" value={title} onChange={event => setTitle(event.target.value)} maxLength={120} />
          </label>}
          {!confirm && <>
            <div className="chat-menu">
              <button type="button" id="duplicate-chat" onClick={() => submit({ type: 'duplicate' })}>{t.copy}</button>
              <button type="button" id="export-chat" onClick={() => {
                dialog.current?.close();
                void window.harness.exportSession(sessionId, target).catch(() => setError(true));
              }}>{t.export}</button>
              <button type="button" id="batch-select" onClick={() => {
                dialog.current?.close(); setSelection([target]);
              }}>{t.batch}</button>
              <button type="button" onClick={() => {
                void navigator.clipboard.writeText(target).then(() => dialog.current?.close()).catch(() => setError(true));
              }}>{t.copyId}</button>
            </div>
            <label>{t.move} <select id="move-group" value={assigned.get(target) ?? ''} disabled={loaded !== sessionId}
              onChange={event => { move(target, event.target.value); dialog.current?.close(); }}>
              <option value="">{t.none}</option>
              {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select></label>
            <details><summary>{t.details}</summary><p>{chosen.id}<br />{new Date(chosen.updatedAt).toLocaleString(language)}
              <br />{folder ?? t.noFolder}</p></details>
          </>}
          <footer>
            <button type="button" onClick={() => dialog.current?.close()}>{t.cancel}</button>
            <button className="chat-delete" type="button" disabled={locked}
              onClick={() => confirm ? submit({ type: 'delete' }) : setConfirm(true)}>{t.remove}</button>
            {!confirm && <>
              <button type="button" id="pin-chat" disabled={locked}
                onClick={() => submit({ type: 'pin', pinned: !chosen.pinned })}>{chosen.pinned ? t.unpin : t.pin}</button>
              <button className="primary-action" disabled={locked || !title.trim()}>{t.rename}</button>
            </>}
          </footer>
        </form>}
      </dialog>
    </aside>}
  </>;
}
