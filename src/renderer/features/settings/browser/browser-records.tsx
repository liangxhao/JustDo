import {
  ArrowDownTrayIcon, ArrowLeftIcon, BookmarkIcon, ChevronDownIcon, ChevronUpIcon, DocumentIcon,
  FolderOpenIcon, GlobeAltIcon, MagnifyingGlassIcon, PauseIcon, PlayIcon, TrashIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { type ReactNode, useEffect, useState } from 'react';

import { type BrowserDownload, type BrowserVisit, type DownloadAction, isBrowserFaviconDataUrl } from '@shared/browser/browser.js';
import { useLanguage } from '@/services/i18n';
import './browser-records.css';

const labels = {
  zh: {
    settings: '设置', browser: '浏览器', back: '返回浏览器设置', loading: '正在读取…',
    history: '浏览历史', historySearch: '搜索浏览历史', historyAll: '全部历史记录',
    historyEmpty: '还没有浏览历史', historyNoResults: '没有匹配的历史记录', historyError: '无法加载浏览历史。',
    historyDeleteError: '无法更新浏览历史。', historyClear: '清除浏览数据', historyDelete: '删除此条历史记录',
    historySelected: (count: number) => '删除所选（' + count + '）', historySelect: '选择', unknownDate: '日期未知',
    pin: '固定到最近访问', unpin: '取消固定',
    downloads: '下载历史记录', downloadsSearch: '搜索下载历史记录', downloadsAll: '全部下载记录',
    downloadsEmpty: '暂无下载内容', downloadsEmptyHint: '从内置浏览器下载的文件将显示在这里',
    downloadsNoResults: '没有匹配的下载记录', downloadsError: '无法加载下载记录。',
    downloadError: '无法处理此下载，请检查文件或下载状态。', downloadsClear: '清除全部',
    open: '打开文件', reveal: '在文件夹中显示', remove: '删除此条下载记录',
    pause: '暂停下载', resume: '继续下载', cancel: '取消下载', confirmClear: '再次点击以清空',
    states: { progressing: '正在下载', paused: '已暂停', completed: '已完成', cancelled: '已取消', interrupted: '已中断' },
  },
  en: {
    settings: 'Settings', browser: 'Browser', back: 'Back to browser settings', loading: 'Loading…',
    history: 'Browsing history', historySearch: 'Search browsing history', historyAll: 'All history',
    historyEmpty: 'No browsing history yet', historyNoResults: 'No matching history entries', historyError: 'Unable to load browsing history.',
    historyDeleteError: 'Unable to update browsing history.', historyClear: 'Clear browsing data', historyDelete: 'Delete this history entry',
    historySelected: (count: number) => 'Delete selected (' + count + ')', historySelect: 'Select', unknownDate: 'Unknown date',
    pin: 'Pin to recent visits', unpin: 'Unpin',
    downloads: 'Download history', downloadsSearch: 'Search download history', downloadsAll: 'All downloads',
    downloadsEmpty: 'No downloads yet', downloadsEmptyHint: 'Files downloaded from the built-in browser appear here',
    downloadsNoResults: 'No matching downloads', downloadsError: 'Unable to load downloads.',
    downloadError: 'Unable to perform this action. Check the file or download status.', downloadsClear: 'Clear all',
    open: 'Open file', reveal: 'Show in folder', remove: 'Delete this download record',
    pause: 'Pause download', resume: 'Resume download', cancel: 'Cancel download', confirmClear: 'Click again to clear',
    states: { progressing: 'Downloading', paused: 'Paused', completed: 'Completed', cancelled: 'Cancelled', interrupted: 'Interrupted' },
  },
};

type Labels = (typeof labels)[keyof typeof labels];
type Format = (date: number | undefined) => string | undefined;

function formattedDate(language: string, options: Intl.DateTimeFormatOptions): Format {
  const format = new Intl.DateTimeFormat(language, options);
  return value => value !== undefined && Number.isFinite(new Date(value).getTime()) ? format.format(value) : undefined;
}

function RecordHeader({ title, search, id, value, onSearch, onBack, t }: {
  title: string; search: string; id: string; value: string; onSearch(value: string): void; onBack(): void; t: Labels;
}) {
  return <>
    <nav className="browser-record-breadcrumb" aria-label={title}>
      <button id="browser-record-back" type="button" onClick={onBack} title={t.back} aria-label={t.back}>
        <ArrowLeftIcon aria-hidden="true" />
      </button>
      <span>{t.settings}</span><b aria-hidden="true">›</b>
      <button type="button" onClick={onBack}>{t.browser}</button>
      <b aria-hidden="true">›</b><span aria-current="page">{title}</span>
    </nav>
    <h2 id="browser-record-title">{title}</h2>
    <label className="browser-record-search">
      <MagnifyingGlassIcon aria-hidden="true" />
      <input id={id} type="search" value={value} placeholder={search} aria-label={search}
        onChange={event => onSearch(event.currentTarget.value)} />
    </label>
  </>;
}

function ClearButton({ id, label, confirm, disabled, onClear }: {
  id: string; label: string; confirm: string; disabled: boolean; onClear(): void;
}) {
  const [armed, setArmed] = useState(false);
  return <button id={id} type="button" data-armed={armed} disabled={disabled}
    onBlur={() => setArmed(false)} onKeyDown={event => {
      if (event.key === 'Escape' && armed) {
        event.stopPropagation();
        setArmed(false);
      }
    }} onClick={() => {
      if (armed) {
        setArmed(false);
        onClear();
      } else setArmed(true);
    }}>{armed ? confirm : label}</button>;
}

function RecordIconButton({ label, children, disabled, onClick, action, pressed, quiet }: {
  label: string; children: ReactNode; disabled: boolean; onClick(): void;
  action: string; pressed?: boolean; quiet?: boolean;
}) {
  return <button type="button" className="browser-record-icon-button" data-record-action={action}
    data-quiet={quiet} title={label} aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
    {children}
  </button>;
}

function recordHost(url: string) {
  return URL.parse(url)?.hostname.replace(/^www\./, '') ?? url;
}

export function BrowserHistoryPage({ onBack, onOpen }: { onBack(): void; onOpen(url: string): void }) {
  const language = useLanguage();
  const t = labels[language];
  const [records, setRecords] = useState<BrowserVisit[]>();
  const [error, setError] = useState<'load' | 'update'>();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let mounted = true;
    void window.harness.browser.listHistory().then(rows => {
      if (mounted) setRecords(rows);
    }).catch(() => {
      if (mounted) setError('load');
    });
    return () => { mounted = false; };
  }, []);

  const displayDate = formattedDate(language, { dateStyle: 'long' });
  const displayTime = formattedDate(language, { hour: '2-digit', minute: '2-digit' });
  const needle = query.trim().toLowerCase();
  const groups = new Map<string, BrowserVisit[]>();
  for (const row of records ?? []) {
    if (!(row.title + ' ' + row.url).toLowerCase().includes(needle)) continue;
    const day = displayDate(row.lastVisitAt) ?? t.unknownDate;
    const items = groups.get(day);
    if (items) items.push(row);
    else groups.set(day, [row]);
  }

  async function update(change: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      if (await change() === false) throw new Error('History update declined');
      const rows = await window.harness.browser.listHistory();
      setRecords(rows);
      setSelected(current => {
        const retained = new Set(rows.map(row => row.url));
        return new Set([...current].filter(url => retained.has(url)));
      });
    } catch {
      setError('update');
    } finally {
      setBusy(false);
    }
  }

  function toggle(set: Set<string>, item: string) {
    const next = new Set(set);
    if (next.has(item)) next.delete(item);
    else next.add(item);
    return next;
  }

  return <section id="browser-history-page" className="browser-record-page" aria-labelledby="browser-record-title">
    <RecordHeader title={t.history} search={t.historySearch} id="history-search" value={query} onSearch={setQuery} onBack={onBack} t={t} />
    <div className="browser-record-heading">
      <h3>{t.historyAll}</h3>
      <div>
        {selected.size > 0 && <button type="button" id="browser-history-delete-selected" disabled={busy}
          onClick={() => void update(() => window.harness.browser.removeHistory([...selected]))}>{t.historySelected(selected.size)}</button>}
        <ClearButton id="browser-history-clear" label={t.historyClear} confirm={t.confirmClear} disabled={busy || !records?.length}
          onClear={() => void update(() => window.harness.browser.removeHistory())} />
      </div>
    </div>
    {error && <p className="browser-record-error" role="alert">{error === 'load' ? t.historyError : t.historyDeleteError}</p>}
    {!records && !error && <p className="browser-record-loading" role="status">{t.loading}</p>}
    {records && !groups.size && <p className="browser-record-empty" role="status">{needle ? t.historyNoResults : t.historyEmpty}</p>}
    {[...groups].map(([day, items]) => <section key={day} className="browser-record-group">
      <button type="button" className="browser-record-group-toggle" aria-expanded={!collapsed.has(day)}
        onClick={() => setCollapsed(current => toggle(current, day))}>
        {day}
        {collapsed.has(day) ? <ChevronDownIcon aria-hidden="true" /> : <ChevronUpIcon aria-hidden="true" />}
      </button>
      {!collapsed.has(day) && <div className="browser-record-items">
        {items.map(entry => {
          const when = displayTime(entry.lastVisitAt);
          const name = entry.title || entry.url;
          return <div key={entry.url} className="browser-record-entry" data-history-url={entry.url}>
            <input type="checkbox" aria-label={t.historySelect + ' ' + name} checked={selected.has(entry.url)}
              disabled={busy} onChange={() => setSelected(current => toggle(current, entry.url))} />
            {isBrowserFaviconDataUrl(entry.faviconUrl) ? <img className="browser-history-icon" src={entry.faviconUrl} alt="" /> :
              <GlobeAltIcon className="browser-history-icon" aria-hidden="true" />}
            <button type="button" className="browser-record-site" title={entry.url} onClick={() => onOpen(entry.url)}>
              <span><bdi>{name}</bdi></span><small><bdi>{recordHost(entry.url)}</bdi></small>
            </button>
            {entry.lastVisitAt !== undefined && when && <time dateTime={new Date(entry.lastVisitAt).toISOString()}>{when}</time>}
            <div className="browser-record-row-actions">
              <RecordIconButton label={entry.pinned ? t.unpin : t.pin} action="pin" pressed={entry.pinned} quiet={!entry.pinned}
                disabled={busy} onClick={() => void update(() => window.harness.browser.history(entry.url, entry.pinned ? 'unpin' : 'pin'))}>
                <BookmarkIcon aria-hidden="true" />
              </RecordIconButton>
              <RecordIconButton label={t.historyDelete} action="delete" quiet disabled={busy}
                onClick={() => void update(() => window.harness.browser.removeHistory([entry.url]))}>
                <TrashIcon aria-hidden="true" />
              </RecordIconButton>
            </div>
          </div>;
        })}
      </div>}
    </section>)}
  </section>;
}

function bytes(value: number, language: string) {
  const groups = ['B', 'KB', 'MB', 'GB'];
  const unit = value > 0 ? Math.max(0, Math.min(groups.length - 1, Math.floor(Math.log(value) / Math.log(1024)))) : 0;
  return new Intl.NumberFormat(language, { maximumFractionDigits: 1 })
    .format(Math.max(0, value) / (1024 ** unit)) + ' ' + groups[unit];
}

export function BrowserDownloadsPage({ onBack }: { onBack(): void }) {
  const language = useLanguage();
  const t = labels[language];
  const [records, setRecords] = useState<BrowserDownload[]>();
  const [query, setQuery] = useState('');
  const [error, setError] = useState<'load' | 'action'>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let mounted = true;
    const api = window.harness.browser;
    const unsubscribe = api.subscribe(state => {
      setRecords(state.downloads);
      setError(current => current === 'load' ? undefined : current);
    });
    void api.state().then(state => {
      if (mounted) setRecords(current => current ?? state.downloads);
    }).catch(() => {
      if (mounted) setError('load');
    });
    return () => { mounted = false; unsubscribe(); };
  }, []);

  async function runAction(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      if (await action() === false) setError('action');
    } catch {
      setError('action');
    } finally {
      setBusy(false);
    }
  }

  const needle = query.trim().toLowerCase();
  const entries = records?.filter(entry => (entry.filename + ' ' + (entry.host ?? '')).toLowerCase().includes(needle));
  const displayTime = formattedDate(language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  function control(entry: BrowserDownload, action: DownloadAction, label: string, icon: ReactNode, quiet = false) {
    return <RecordIconButton label={label} action={action} quiet={quiet} disabled={busy}
      onClick={() => void runAction(() => window.harness.browser.download(entry.id, action))}>{icon}</RecordIconButton>;
  }
  return <section id="browser-downloads-page" className="browser-record-page" aria-labelledby="browser-record-title">
    <RecordHeader title={t.downloads} search={t.downloadsSearch} id="download-search" value={query} onSearch={setQuery} onBack={onBack} t={t} />
    <div className="browser-record-heading">
      <h3>{t.downloadsAll}</h3>
      <div><ClearButton id="browser-downloads-clear" label={t.downloadsClear} confirm={t.confirmClear} disabled={busy || !records?.some(row => !row.pending)}
        onClear={() => void runAction(() => window.harness.browser.clearDownloads())} /></div>
    </div>
    {error && <p className="browser-record-error" role="alert">{error === 'load' ? t.downloadsError : t.downloadError}</p>}
    {!records && !error && <p className="browser-record-loading" role="status">{t.loading}</p>}
    {entries && !entries.length && <div className="browser-record-empty browser-downloads-empty" role="status">
      <ArrowDownTrayIcon aria-hidden="true" />
      <strong>{needle ? t.downloadsNoResults : t.downloadsEmpty}</strong>
      {!needle && <p>{t.downloadsEmptyHint}</p>}
    </div>}
    {!!entries?.length && <section id="browser-download-settings-list" className="browser-record-group browser-record-items" aria-label={t.downloadsAll}>
      {entries.map(entry => {
        const status = t.states[entry.status];
        const when = displayTime(entry.updatedAt);
        const received = bytes(entry.received, language);
        const progress = entry.total > 0 ? Math.min(1, entry.received / entry.total) : undefined;
        return <article key={entry.id} className="browser-record-entry" data-download-status={entry.status}>
          <span className="browser-download-document"><DocumentIcon aria-hidden="true" /></span>
          <div className="browser-record-file">
            <strong title={entry.filename}><bdi>{entry.filename}</bdi></strong>
            <small>
              {entry.host && <><bdi>{entry.host}</bdi>{' · '}</>}
              {status}
              {entry.pending && (' · ' + received + (entry.total > 0 ? ' / ' + bytes(entry.total, language) : ''))}
            </small>
            {entry.pending && <progress value={progress} max={1} aria-label={status + ' ' + entry.filename} />}
          </div>
          {entry.updatedAt !== undefined && when && <time dateTime={new Date(entry.updatedAt).toISOString()}>{when}</time>}
          <div className="browser-record-row-actions">
            {entry.fileAvailable && control(entry, 'open', t.open, <PlayIcon aria-hidden="true" />)}
            {entry.fileAvailable && control(entry, 'reveal', t.reveal, <FolderOpenIcon aria-hidden="true" />)}
            {entry.pending && entry.status === 'progressing' && control(entry, 'pause', t.pause, <PauseIcon aria-hidden="true" />)}
            {entry.pending && entry.resumable && (entry.status === 'paused' || entry.status === 'interrupted') &&
              control(entry, 'resume', t.resume, <PlayIcon aria-hidden="true" />)}
            {entry.pending ? control(entry, 'cancel', t.cancel, <XMarkIcon aria-hidden="true" />) :
              control(entry, 'delete', t.remove, <TrashIcon aria-hidden="true" />, true)}
          </div>
        </article>;
      })}
    </section>}
  </section>;
}
