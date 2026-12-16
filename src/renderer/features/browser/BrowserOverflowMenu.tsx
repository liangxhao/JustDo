import {
  ArrowDownTrayIcon, ArrowPathIcon, CameraIcon, ChevronDownIcon, ChevronUpIcon, CircleStackIcon, ClockIcon,
  CodeBracketSquareIcon, Cog6ToothIcon, EllipsisVerticalIcon, KeyIcon, MagnifyingGlassIcon, MinusIcon, PlusIcon,
  PrinterIcon, TrashIcon, VideoCameraIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  BrowserClearCategory, BrowserOption, type BrowserFindResult, type BrowserOptionRequest, browserZoom,
} from '@shared/browser/browser-options.js';
import type { BrowserState } from '@shared/browser/browser.js';
import { BrowserImportDialog, BrowserLoginFillDialog } from '@/features/browser/data/browser-import';
import { useLanguage } from '@/services/i18n';

export type BrowserSettingsTarget = 'browser' | 'browser-history' | 'browser-downloads';

const labels = {
  zh: {
    open: '更多浏览器选项', menu: '浏览器菜单', find: '在页面中查找', query: '输入查找内容', previous: '上一个匹配项',
    next: '下一个匹配项', closeFind: '关闭查找', print: '打印', zoom: '缩放', zoomOut: '缩小', zoomIn: '放大',
    zoomReset: '恢复默认缩放', tools: '开发者工具', screenshot: '截取屏幕截图', saved: '网页截图已保存',
    printFromPdfToolbar: '请使用 PDF 查看器工具栏中的打印按钮。',
    import: '导入 Cookie 和密码', downloads: '下载', history: '历史记录', clear: '清除浏览数据', settings: '浏览器设置',
    logins: '填入已保存的密码', recording: '录制设置',
    cancel: '取消', erase: '删除数据', cleared: '已清除所选浏览数据', failed: '操作未完成，请重试。',
    clearing: '正在删除…', scope: '清除内置浏览器中所选类别的全部数据。已下载的文件会保留。',
    categories: { history: '浏览历史记录', 'site-data': 'Cookie 和站点数据', cache: '缓存的图片和文件',
      downloads: '下载历史记录', passwords: '已保存的密码' },
  },
  en: {
    open: 'More browser options', menu: 'Browser menu', find: 'Find in page', query: 'Find text', previous: 'Previous match',
    next: 'Next match', closeFind: 'Close find', print: 'Print', zoom: 'Zoom', zoomOut: 'Zoom out', zoomIn: 'Zoom in',
    zoomReset: 'Reset zoom', tools: 'Developer tools', screenshot: 'Take screenshot', saved: 'Page screenshot saved',
    printFromPdfToolbar: 'Use the print button in the PDF viewer toolbar.',
    import: 'Import cookies and passwords', downloads: 'Downloads', history: 'History', clear: 'Clear browsing data', settings: 'Browser settings',
    logins: 'Fill saved login', recording: 'Recording settings',
    cancel: 'Cancel', erase: 'Delete data', cleared: 'Selected browsing data cleared', failed: 'The action could not be completed. Try again.',
    clearing: 'Deleting…', scope: 'Clear all data in the selected categories from the embedded browser. Downloaded files are kept.',
    categories: { history: 'Browsing history', 'site-data': 'Cookies and site data', cache: 'Cached images and files',
      downloads: 'Download history', passwords: 'Saved passwords' },
  },
};
type Copy = typeof labels.en | typeof labels.zh;
type Request = BrowserOptionRequest extends infer R ? R extends BrowserOptionRequest ? Omit<R, 'tabId' | 'url' | 'revision'> : never : never;
type Target = { tabId: string; url: string; revision: number };

async function previewFrame(target: Target) {
  let timeout = 0;
  const pending = window.harness.browser.options.command({ ...target, type: BrowserOption.MenuPreview }).then(async reply => {
    if (!reply.previewImage) return;
    const decoded = new Image();
    decoded.src = reply.previewImage;
    await decoded.decode();
    return reply.previewImage;
  }).catch(() => undefined);
  try {
    return await Promise.race([pending, new Promise<undefined>(resolve => {
      timeout = window.setTimeout(resolve, 350);
    })]);
  } finally { window.clearTimeout(timeout); }
}

function BrowserFindBar({ target, t, close }: { target: Target; t: Copy; close(): void }) {
  const api = window.harness.browser.options;
  const input = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  const [text, setText] = useState('');
  const [result, setResult] = useState<BrowserFindResult>();
  const { tabId, url, revision } = target;
  useLayoutEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const unsubscribe = api.onFindResult(row => {
      if (row.tabId === tabId && row.sequence === sequence.current) setResult(row);
    });
    return () => {
      unsubscribe();
      void api.command({ tabId, url, revision, type: BrowserOption.StopFind }).catch(() => {});
    };
  }, [api, tabId, url, revision]);

  function search(value: string, forward = true, next = false) {
    const requestId = ++sequence.current;
    setResult(undefined);
    if (!value.trim()) {
      void api.command({ ...target, type: BrowserOption.StopFind }).catch(() => {});
      return;
    }
    void api.command({ ...target, type: BrowserOption.Find, text: value, sequence: requestId, forward, next }).catch(() => {});
  }

  return <form id="browser-find-bar" role="search" aria-label={t.find}
    onSubmit={event => { event.preventDefault(); search(text, true, true); }}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key === 'Enter' && event.shiftKey) { event.preventDefault(); search(text, false, true); }
    }}>
    <MagnifyingGlassIcon aria-hidden="true" />
    <input ref={input} id="browser-find-text" value={text} maxLength={500} placeholder={t.query} aria-label={t.query}
      onChange={event => { setText(event.target.value); search(event.target.value); }} />
    <output id="browser-find-matches" aria-live="polite">{result ? result.activeMatch + '/' + result.matches : ''}</output>
    <button type="button" title={t.previous} aria-label={t.previous} disabled={!text.trim()} onClick={() => search(text, false, true)}><ChevronUpIcon /></button>
    <button type="submit" title={t.next} aria-label={t.next} disabled={!text.trim()}><ChevronDownIcon /></button>
    <button type="button" title={t.closeFind} aria-label={t.closeFind} onClick={close}><XMarkIcon /></button>
  </form>;
}

function ClearBrowserData({ t, target, done, close }: { t: Copy; target: Target; done(): void; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [categories, setCategories] = useState<BrowserClearCategory[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);

  async function clear(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !categories.length) return;
    setBusy(true);
    const result = await window.harness.browser.options.command({ ...target, type: BrowserOption.ClearData, categories })
      .catch(() => undefined);
    if (result?.ok) { done(); return; }
    setCategories(result?.failedCategories ?? categories);
    setBusy(false);
    setFailed(true);
  }

  return <dialog className="model-settings browser-clear-dialog" id="browser-clear-dialog" ref={dialog}
    aria-labelledby="browser-clear-title" onClose={close} onCancel={event => { if (busy) event.preventDefault(); }}>
    <form onSubmit={event => void clear(event)}>
      <h2 id="browser-clear-title">{t.clear}</h2>
      <p>{t.scope}</p>
      {Object.values(BrowserClearCategory).map(category => <label key={category}>
        <input type="checkbox" name={category} disabled={busy} checked={categories.includes(category)}
          onChange={event => setCategories(event.target.checked ? [...categories, category] : categories.filter(item => item !== category))} />
        {t.categories[category]}
      </label>)}
      {failed && <p role="alert">{t.failed}</p>}
      <footer>
        <button type="button" disabled={busy} onClick={close}>{t.cancel}</button>
        <button id="browser-clear-submit" type="submit" className="primary-action"
          disabled={busy || !categories.length}>{busy ? t.clearing : t.erase}</button>
      </footer>
    </form>
  </dialog>;
}

export function useBrowserMenu({ state, active, blocked, onSettings, onRecording }: {
  state?: BrowserState; active: boolean; blocked: boolean;
  onSettings(section: BrowserSettingsTarget): void; onRecording(): void;
}) {
  const t = labels[useLanguage()];
  const id = state?.activeId;
  const url = state?.url;
  const key = id && url && active ? id + ':' + state.documentRevision + ':' + url : undefined;
  const pageRevision = state?.documentRevision;
  const target = id && url && key && pageRevision !== undefined ? { tabId: id, url, revision: pageRevision } : undefined;
  const tracked = useRef(key);
  const opening = useRef<symbol>();
  const sequence = useRef(0);
  const [anchor, openMenu] = useState<{ key: string; element: HTMLButtonElement; docked: boolean }>();
  const [preview, setPreview] = useState<{ key: string; image: string }>();
  const clearPreview = useCallback(() => setPreview(undefined), []);
  const [panel, showPanel] = useState<{ key: string; type: 'find' | 'clear' | 'import' | 'logins' }>();
  const [zoom, setZoom] = useState<number>(browserZoom.default);
  const [feedback, report] = useState<{ key: string; message: string; error?: true }>();
  const menu = key && anchor?.key === key ? anchor : undefined;
  const menuTarget = menu?.element;
  const shown = key && panel?.key === key ? panel.type : undefined;
  const available = !!target && !state?.loading && !state?.error && !blocked;
  const importAvailable = available && !state?.demonstration.recording;
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    tracked.current = key;
    openMenu(undefined);
    clearPreview();
    showPanel(undefined);
    sequence.current++;
    return () => { opening.current = undefined; };
  }, [key, blocked, clearPreview]);

  useLayoutEffect(() => {
    if (!menuTarget) return;
    popup.current?.querySelector<HTMLButtonElement>('[role=menuitem]:enabled')?.focus();
  }, [menuTarget]);
  useEffect(() => {
    if (!menuTarget || !available || !id || !url || pageRevision === undefined) return;
    let current = true;
    void window.harness.browser.options.command({ tabId: id, url, revision: pageRevision, type: BrowserOption.Zoom }).then(reply => {
      if (current && reply.ok && reply.zoomFactor !== undefined) setZoom(reply.zoomFactor);
    }).catch(() => {});
    return () => { current = false; };
  }, [menuTarget, available, id, url, pageRevision]);

  function dismiss(restoreFocus = true) {
    openMenu(undefined);
    if (restoreFocus) menu?.element.focus();
  }

  async function toggleMenu(element: HTMLButtonElement) {
    if (menu) { dismiss(); return; }
    if (opening.current) { opening.current = undefined; return; }
    if (!key || !target) return;
    const token = Symbol();
    opening.current = token;
    const image = blocked ? undefined : await previewFrame(target);
    if (opening.current !== token || tracked.current !== key || !element.isConnected) return;
    opening.current = undefined;
    setPreview(image ? { key, image } : undefined);
    openMenu({ key, element, docked: !image && !blocked && !state?.error });
  }

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') { event.preventDefault(); dismiss(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled):not([tabindex="-1"])')];
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  async function command(request: Request) {
    if (!target || !key) return;
    const revision = ++sequence.current;
    if (request.type !== BrowserOption.Zoom) {
      dismiss();
      report(undefined);
      // File capture and printing use the native guest after the overlapping menu is gone.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    }
    if (tracked.current !== key || revision !== sequence.current) return;
    const reply = await window.harness.browser.options.command({ ...target, ...request }).catch(() => undefined);
    if (tracked.current !== key || revision !== sequence.current) return;
    if (!reply?.ok && !reply?.cancelled) report({ key, message: t.failed, error: true });
    else if (reply?.printFromPdfToolbar) report({ key, message: t.printFromPdfToolbar });
    else if (reply?.zoomFactor !== undefined) {
      setZoom(reply.zoomFactor);
      if (request.type === BrowserOption.Zoom && request.factor !== undefined && reply.zoomFactor !== zoom && menu && !menu.docked)
        openMenu(current => current === menu ? { ...menu, docked: true } : current);
    }
    else if (reply?.ok && request.type === BrowserOption.Screenshot) report({ key, message: t.saved });
  }

  function show(type: NonNullable<typeof panel>['type']) {
    dismiss(false);
    report(undefined);
    if (key) showPanel({ key, type });
  }

  const row = (id: string, label: string, Icon: typeof CameraIcon, action: () => void, disabled = false) =>
    <button id={id} type="button" role="menuitem" disabled={disabled} onClick={action}>
      <Icon aria-hidden="true" /><span>{label}</span>
    </button>;
  const anchorBounds = menu?.element.getBoundingClientRect();
  const panelRight = menu?.docked ? menu.element.closest('.web-panel')?.getBoundingClientRect().right : undefined;
  const menuLeft = panelRight === undefined ? (anchorBounds?.right ?? 0) - 256 : panelRight - 264;
  const toolbar = <button ref={button} id="browser-more" type="button" title={t.open} aria-label={t.open}
    aria-haspopup="menu" aria-expanded={!!menu} onClick={event => void toggleMenu(event.currentTarget)}>
    <EllipsisVerticalIcon aria-hidden="true" />
  </button>;

  const menuNode = menu && anchorBounds && createPortal(<>
    <button type="button" className="browser-option-dismiss" tabIndex={-1} aria-hidden="true" onClick={() => dismiss()} />
    <div id="browser-options-menu" ref={popup} role="menu" aria-label={t.menu} onKeyDown={keys}
      onBlur={event => {
        if (menu.docked && !event.currentTarget.contains(event.relatedTarget)) dismiss(false);
      }}
      style={{ left: Math.max(8, Math.min(menuLeft, window.innerWidth - 264)),
        top: Math.max(8, Math.min(anchorBounds.bottom + 6, window.innerHeight - 536)) }}>
      {row('browser-option-find', t.find, MagnifyingGlassIcon, () => show('find'), !available)}
      {row('browser-option-print', t.print, PrinterIcon, () => void command({ type: BrowserOption.Print }), !available)}
      <div className="browser-menu-zoom">
        <span>{t.zoom}</span>
        <div>
          <button id="browser-zoom-out" type="button" disabled={!available || zoom <= browserZoom.min}
            aria-label={t.zoomOut} onClick={() => void command({ type: BrowserOption.Zoom,
              factor: Math.round(Math.max(browserZoom.min, zoom - browserZoom.step) * 10) / 10 })}><MinusIcon /></button>
          <button id="browser-zoom-value" type="button" disabled={!available} aria-label={t.zoomReset}
            onClick={() => void command({ type: BrowserOption.Zoom, factor: 1 })}>{Math.round(zoom * 100)}%</button>
          <button id="browser-zoom-in" type="button" disabled={!available || zoom >= browserZoom.max}
            aria-label={t.zoomIn} onClick={() => void command({ type: BrowserOption.Zoom,
              factor: Math.round(Math.min(browserZoom.max, zoom + browserZoom.step) * 10) / 10 })}><PlusIcon /></button>
        </div>
        <button type="button" tabIndex={-1} aria-label={t.zoomReset} disabled={!available || zoom === 1}
          onClick={() => void command({ type: BrowserOption.Zoom, factor: 1 })}><ArrowPathIcon /></button>
      </div>
      {row('browser-option-devtools', t.tools, CodeBracketSquareIcon, () => void command({ type: BrowserOption.DevTools }), !available)}
      {row('browser-option-screenshot', t.screenshot, CameraIcon, () => void command({ type: BrowserOption.Screenshot }), !available)}
      {row('browser-import-data', t.import, CircleStackIcon, () => show('import'), !importAvailable)}
      {row('browser-download-button', t.downloads, ArrowDownTrayIcon, () => { dismiss(false); onSettings('browser-downloads'); })}
      {row('browser-option-history', t.history, ClockIcon, () => { dismiss(false); onSettings('browser-history'); })}
      {row('browser-option-clear', t.clear, TrashIcon, () => show('clear'), !available)}
      {row('browser-option-settings', t.settings, Cog6ToothIcon, () => { dismiss(false); onSettings('browser'); })}
      <div className="browser-menu-extra">
        {row('browser-saved-logins', t.logins, KeyIcon, () => show('logins'), !importAvailable)}
        {row('browser-option-recording', t.recording, VideoCameraIcon, () => { dismiss(false); onRecording(); },
          !available || !!state?.demonstration.recording)}
      </div>
    </div>
  </>, document.body);

  function closePanel() {
    showPanel(undefined);
    button.current?.focus();
  }

  const content = <>
    {shown === 'find' && target && <BrowserFindBar key={key} t={t} target={target} close={closePanel} />}
    {shown === 'clear' && target && key && <ClearBrowserData t={t} target={target} close={closePanel}
      done={() => { closePanel(); report({ key, message: t.cleared }); }} />}
    {shown === 'import' && target && <BrowserImportDialog {...target} profile={state?.tabs.find(tab => tab.id === target.tabId)?.profile}
      bridge={window.harness.browser.imports} close={closePanel} />}
    {shown === 'logins' && target && <BrowserLoginFillDialog {...target} bridge={window.harness.browser.imports} close={closePanel} />}
    {key && feedback?.key === key && <p className="browser-option-feedback" role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
    {menuNode}
  </>;
  return { toolbar, content, docked: !!menu?.docked, obscuresPage: !!menu && !menu.docked,
    image: preview && preview.key === key ? preview.image : undefined, clearPreview };
}
