import {
  ArrowPathIcon, ArrowTopRightOnSquareIcon, CheckIcon, ChevronDownIcon, DocumentDuplicateIcon, LinkIcon, PencilIcon,
  PlusIcon, SpeakerWaveIcon, SpeakerXMarkIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { type KeyboardEvent, type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useLanguage } from '@/services/i18n';

const labels = {
  zh: {
    workspace: '内容预览', tabs: '所有标签页', menu: '标签页菜单', close: '关闭',
    others: '关闭其他标签页', right: '关闭右侧标签页', hide: '关闭侧边栏',
    expand: '全屏显示', restore: '退出全屏显示',
    newRight: '在右侧打开新标签页', reload: '重新加载页面', duplicate: '复制标签页', copyUrl: '复制 URL',
    openExternal: '在外部浏览器中打开', rename: '重命名', renameInput: '重命名标签页',
    mute: '将标签页静音', unmute: '取消标签页静音', muted: '标签页已静音',
  },
  en: {
    workspace: 'Content preview', tabs: 'All tabs', menu: 'Tab menu', close: 'Close',
    others: 'Close other tabs', right: 'Close tabs to the right', hide: 'Close sidebar',
    expand: 'Fill workspace', restore: 'Restore sidebar size',
    newRight: 'New tab to the right', reload: 'Reload', duplicate: 'Duplicate tab', copyUrl: 'Copy URL',
    openExternal: 'Open in external browser', rename: 'Rename', renameInput: 'Rename tab',
    mute: 'Mute tab', unmute: 'Unmute tab', muted: 'Tab muted',
  },
};

export interface WorkspaceTab {
  id: string;
  title: string;
  detail?: string;
  closeLabel?: string;
  reference?: boolean;
  icon: ReactNode;
  tool?: string;
  filePath?: string;
  browserId?: string;
  browserActions?: {
    canAdd: boolean;
    muted: boolean;
    newRight(): void;
    reload(): Promise<void>;
    duplicate(): Promise<void>;
    copyUrl(): Promise<void>;
    openExternal(): Promise<boolean>;
    rename(title: string): Promise<void>;
    toggleMute(): Promise<void>;
  };
  select(): boolean | void;
  close?(): boolean | void | Promise<boolean | void>;
}

export function WorkspaceSidebarIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="1.5" y="2" width="13" height="12" rx="2" /><path d="M10.5 2v12" />
  </svg>;
}

function FullscreenIcon({ expanded }: { expanded: boolean }) {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {expanded ? <path d="M13.5 6.25H9.75V2.5m0 3.75L13.5 2.5M2.5 9.75h3.75v3.75m0-3.75L2.5 13.5" />
      : <path d="M9.75 2.5h3.75v3.75M13.5 2.5 9.75 6.25M6.25 13.5H2.5V9.75M2.5 13.5l3.75-3.75" />}
  </svg>;
}

const minTabWidth = 88;
const maxTabWidth = 192;
const listWidth = 32;
const menuInset = 8;
type TabMenu = { kind: 'list' } | { kind: 'context'; id: string; x: number; y: number };

function reveal(container: HTMLElement, item: HTMLElement, axis: 'inline' | 'block') {
  const viewport = container.getBoundingClientRect();
  const bounds = item.getBoundingClientRect();
  if (axis === 'inline') {
    if (bounds.left < viewport.left) container.scrollLeft += bounds.left - viewport.left;
    else if (bounds.right > viewport.right) container.scrollLeft += bounds.right - viewport.right;
  } else {
    if (bounds.top < viewport.top) container.scrollTop += bounds.top - viewport.top;
    else if (bounds.bottom > viewport.bottom) container.scrollTop += bounds.bottom - viewport.bottom;
  }
}

function focusMenuItem(menu: HTMLElement, item?: HTMLButtonElement | null) {
  if (!item) return;
  item.focus({ preventScroll: true });
  reveal(menu, item, 'block');
}

function menuKeys(event: KeyboardEvent<HTMLElement>, dismiss: () => void) {
  if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault();
    dismiss();
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')];
  if (!items.length) return;
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  const direction = event.key === 'ArrowDown' ? 1 : -1;
  const start = current === -1 && direction < 0 ? 0 : current;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
    : (start + direction + items.length) % items.length;
  focusMenuItem(event.currentTarget, items[next]);
}

export function WorkspaceTabs({ tabs, selected, newTab, hide, expanded, toggle, disabled, visible = true, closeTabs }: {
  tabs: readonly WorkspaceTab[];
  selected: string;
  newTab: { title: string; hint?: string; disabled?: boolean; select(): void };
  hide(): void;
  expanded: boolean;
  toggle(): void;
  disabled: boolean;
  visible?: boolean;
  closeTabs(ids: readonly string[]): boolean | void | Promise<boolean | void>;
}) {
  const t = labels[useLanguage()];
  const listId = useId();
  const cluster = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const home = useRef<HTMLButtonElement>(null);
  const listButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const context = useRef<HTMLDivElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const [available, setAvailable] = useState(0);
  const [menu, setMenu] = useState<TabMenu>();
  const [renaming, setRenaming] = useState<string>();
  const overflow = tabs.length * minTabWidth > available && available > 0;
  const width = Math.max(minTabWidth, Math.min(maxTabWidth,
    Math.floor((available - (overflow ? listWidth : 0)) / Math.max(1, tabs.length))));
  const focusTab = tabs.some(tab => tab.id === selected) ? selected : tabs[0]?.id;
  const showList = visible && menu?.kind === 'list' && overflow;
  const menuIndex = menu?.kind === 'context' ? tabs.findIndex(tab => tab.id === menu.id) : -1;
  const showContext = visible && menuIndex >= 0;

  useLayoutEffect(() => {
    renameInput.current?.focus({ preventScroll: true });
    renameInput.current?.select();
  }, [renaming]);

  useLayoutEffect(() => {
    const node = cluster.current!;
    const action = home.current!;
    const measure = () => setAvailable(Math.max(0, node.clientWidth - action.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(action);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const scroller = strip.current;
    const tab = scroller?.querySelector<HTMLElement>('.panel-tab[data-selected=true]');
    if (scroller && tab) reveal(scroller, tab, 'inline');
  }, [selected, width, available, visible, tabs.length]);
  useLayoutEffect(() => {
    const node = strip.current;
    if (!node || !overflow) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.deltaX || !event.deltaY) return;
      const left = node.scrollLeft;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientWidth : 1;
      node.scrollLeft += event.deltaY * unit;
      if (left !== node.scrollLeft) event.preventDefault();
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [overflow]);

  useLayoutEffect(() => {
    if (!menu) return;
    const node = showList ? list.current : showContext ? context.current : null;
    if (!node) {
      setMenu(undefined);
      if (visible && menu.kind === 'list') {
        strip.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus({ preventScroll: true });
      }
      return;
    }
    const panel = cluster.current?.closest<HTMLElement>('.workspace');
    const viewport = panel?.querySelector<HTMLElement>('#browser-viewport');
    const webPanel = viewport?.parentElement;
    const place = () => {
      const anchor = listButton.current?.getBoundingClientRect();
      const menuWidth = Math.max(0, Math.min(menu.kind === 'list' ? 320 : 288, window.innerWidth - 2 * menuInset));
      const maxHeight = Math.max(0, Math.min(menu.kind === 'list' ? 360 : Infinity, window.innerHeight - 2 * menuInset));
      node.style.width = menuWidth + 'px';
      node.style.maxHeight = maxHeight + 'px';
      const x = menu.kind === 'context' ? menu.x : (anchor?.right ?? menuInset) - menuWidth;
      const y = menu.kind === 'context' ? menu.y : (anchor?.bottom ?? menuInset) + 4;
      const height = Math.min(node.offsetHeight, maxHeight);
      const rightLimit = window.innerWidth - menuInset;
      let left = Math.max(menuInset, Math.min(x, rightLimit - menuWidth));
      const top = Math.max(menuInset, Math.min(y, window.innerHeight - height - menuInset));
      let inset = 0;
      if (webPanel && viewport?.checkVisibility()) {
        const view = viewport.getBoundingClientRect();
        // Measure against the full browser area so placing the menu never feeds back into its next placement.
        const right = Math.floor(webPanel.getBoundingClientRect().right);
        if (left < right && left + menuWidth > view.left && top < view.bottom && top + height > view.top) {
          const before = Math.floor(view.left) - menuWidth - menuInset;
          const after = right + menuInset;
          if (before >= menuInset) left = before;
          else if (after + menuWidth <= rightLimit) left = after;
          else {
            // In a full workspace, reserve just enough room to keep the live page and menu side by side.
            left = Math.min(right, rightLimit) - menuWidth;
            inset = right - left + menuInset;
          }
        }
      }
      node.style.left = left + 'px';
      node.style.top = top + 'px';
      if (inset) panel?.style.setProperty('--browser-tab-menu-inset', inset + 'px');
      else panel?.style.removeProperty('--browser-tab-menu-inset');
    };
    place();
    if (!node.contains(document.activeElement)) {
      const item = node.querySelector<HTMLButtonElement>('[aria-checked=true]')
        ?? node.querySelector<HTMLButtonElement>('button:enabled');
      if (item) focusMenuItem(node, item);
      else node.focus({ preventScroll: true });
    }
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !node.contains(event.target) &&
          !(showList && listButton.current?.contains(event.target))) setMenu(undefined);
    };
    const resize = new ResizeObserver(place);
    resize.observe(node);
    if (viewport) resize.observe(viewport);
    if (showList && cluster.current) resize.observe(cluster.current);
    if (showList && listButton.current) resize.observe(listButton.current);
    const dismiss = () => setMenu(undefined);
    window.addEventListener('resize', place);
    window.addEventListener('blur', dismiss);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      panel?.style.removeProperty('--browser-tab-menu-inset');
      resize.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('blur', dismiss);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [menu, showList, showContext, selected, tabs.length, visible, width]);

  function restoreTabFocus(id?: string) {
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const buttons = strip.current;
      const target = id ? buttons?.querySelector<HTMLButtonElement>(
        `[data-tab-id="${CSS.escape(id)}"] [role=tab]`,
      ) : undefined;
      (target ?? buttons?.querySelector<HTMLButtonElement>('[aria-selected=true]') ?? home.current)
        ?.focus({ preventScroll: true });
    });
  }

  const closeItems = menuIndex < 0 ? [] : [
    { action: 'close', label: tabs[menuIndex].closeLabel ?? t.close, tabs: [tabs[menuIndex]] },
    { action: 'close-others', label: t.others, tabs: tabs.filter((_, index) => index !== menuIndex) },
    { action: 'close-right', label: t.right, tabs: tabs.slice(menuIndex + 1) },
  ];
  const menuTab = tabs[menuIndex];
  const browser = menuTab?.browserActions;
  const browserItems = browser ? [
    { action: 'new-right', label: t.newRight, Icon: PlusIcon, invoke: browser.newRight, unavailable: !browser.canAdd },
    { action: 'reload', label: t.reload, Icon: ArrowPathIcon, invoke: browser.reload },
    { action: 'duplicate', label: t.duplicate, Icon: DocumentDuplicateIcon, invoke: browser.duplicate, unavailable: !browser.canAdd },
    { action: 'copy-url', label: t.copyUrl, Icon: LinkIcon, invoke: browser.copyUrl },
    { action: 'open-external', label: t.openExternal, Icon: ArrowTopRightOnSquareIcon, invoke: browser.openExternal },
    { action: 'rename', label: t.rename, Icon: PencilIcon, invoke: () => setRenaming(menuTab.id) },
    { action: 'toggle-mute', label: browser.muted ? t.unmute : t.mute,
      Icon: browser.muted ? SpeakerWaveIcon : SpeakerXMarkIcon, invoke: browser.toggleMute },
  ] : [];

  return <header className="panel-tabs" data-has-tabs={tabs.length > 0}>
    <div className="panel-tab-cluster" ref={cluster}>
      <div className="panel-tab-strip" role="tablist" aria-label={t.workspace} ref={strip}
        style={{ width: tabs.length * width }} hidden={!tabs.length}
        onKeyDown={event => {
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]'));
          const index = items.indexOf(event.target as HTMLButtonElement);
          if (index < 0) return;
          const target = event.key === 'ArrowLeft' ? (index + items.length - 1) % items.length
            : event.key === 'ArrowRight' ? (index + 1) % items.length
              : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : -1;
          if (target < 0) return;
          event.preventDefault();
          if (tabs[target].select() !== false) items[target].focus({ preventScroll: true });
        }}>
        {tabs.map(tab => {
          const active = tab.id === selected;
          return <div key={tab.id} className="panel-tab" data-selected={active} data-browser-tab={tab.browserId}
            data-tab-id={tab.id} data-file-tab={tab.filePath} style={{ width }} onContextMenu={event => {
              event.preventDefault();
              const bounds = event.currentTarget.getBoundingClientRect();
              const pointer = event.clientX || event.clientY;
              setMenu({ kind: 'context', id: tab.id, x: pointer ? event.clientX : bounds.left,
                y: pointer ? event.clientY : bounds.bottom });
            }}>
            {renaming === tab.id && tab.browserActions ? <input ref={renameInput} className="panel-tab-rename"
              aria-label={t.renameInput} defaultValue={tab.title} maxLength={180}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  setRenaming(undefined);
                  restoreTabFocus(tab.id);
                }
              }}
              onBlur={event => {
                const title = event.currentTarget.value.trim();
                setRenaming(undefined);
                if (title !== tab.title) void tab.browserActions?.rename(title).catch(() => {});
                restoreTabFocus(tab.id);
              }} /> : <button type="button" className="panel-tab-select" role="tab" data-panel-tab={tab.tool}
              aria-selected={active} tabIndex={tab.id === focusTab ? 0 : -1}
              title={tab.reference ? tab.title : tab.detail ?? tab.title} onClick={tab.select}>
              <span className="panel-tab-icon" aria-hidden="true">{tab.icon}</span><bdi>{tab.title}</bdi>
              {tab.reference && <span className="panel-tab-reference" role="img" aria-label={tab.detail} title={tab.detail}>
                <WorkspaceSidebarIcon />
              </span>}
              {tab.browserActions?.muted && <span className="panel-tab-muted" role="img" aria-label={t.muted} title={t.muted}>
                <SpeakerXMarkIcon />
              </span>}
            </button>}
            {tab.close && <button type="button" className="panel-tab-close" id={active ? 'panel-close' : undefined}
              aria-label={(tab.closeLabel ?? t.close) + ': ' + tab.title} title={tab.closeLabel ?? t.close} onClick={event => {
                const restore = document.activeElement === event.currentTarget;
                void Promise.resolve(closeTabs([tab.id])).then(closed => {
                  if (restore) restoreTabFocus(closed === false ? tab.id : undefined);
                }, () => { if (restore) restoreTabFocus(tab.id); });
              }}><XMarkIcon /></button>}
          </div>;
        })}
      </div>
      <button type="button" className="panel-tab-action" id="panel-home" title={newTab.hint ?? newTab.title} ref={home}
        disabled={newTab.disabled} aria-label={newTab.title} onClick={() => { setMenu(undefined); newTab.select(); }}><PlusIcon /></button>
      {overflow && <button type="button" className="panel-tab-action" id="panel-tab-list" title={t.tabs}
        aria-label={t.tabs} aria-haspopup="menu" aria-controls={showList ? listId : undefined}
        aria-expanded={showList} ref={listButton} onClick={() => setMenu(showList ? undefined : { kind: 'list' })}>
        <ChevronDownIcon />
      </button>}
    </div>
    <button type="button" className="panel-window-action" id="panel-expand" aria-pressed={expanded}
      aria-label={expanded ? t.restore : t.expand} title={expanded ? t.restore : t.expand}
      disabled={disabled} onClick={toggle}><FullscreenIcon expanded={expanded} /></button>
    <button type="button" className="panel-window-action" id="panel-hide"
      aria-label={t.hide} title={t.hide} onClick={() => { setMenu(undefined); hide(); }}><WorkspaceSidebarIcon /></button>
    {createPortal(<>
      <div className="panel-tab-list" id={listId} aria-label={t.tabs} role="menu" hidden={!showList} ref={list}
        onContextMenu={event => event.preventDefault()} onKeyDown={event => menuKeys(event, () => {
          setMenu(undefined);
          listButton.current?.focus({ preventScroll: true });
        })}>
        {showList && tabs.map(tab => <button type="button" key={tab.id} role="menuitemradio" tabIndex={-1}
          aria-checked={tab.id === selected} aria-current={tab.id === selected} title={tab.title} onClick={() => {
            setMenu(undefined);
            restoreTabFocus(tab.select() === false ? undefined : tab.id);
          }}><span className="panel-tab-icon" aria-hidden="true">{tab.icon}</span><bdi>{tab.title}</bdi>
          <span className="panel-tab-icon" aria-hidden="true">{tab.id === selected && <CheckIcon />}</span>
        </button>)}
      </div>
      {showContext && <div className="panel-tab-list panel-tab-context" aria-label={t.menu} ref={context} role="menu" tabIndex={-1}
        onContextMenu={event => event.preventDefault()} onKeyDown={event => menuKeys(event, () => {
          setMenu(undefined);
          restoreTabFocus(tabs[menuIndex].id);
        })}>
        {browserItems.map(item => <button key={item.action} type="button" role="menuitem" tabIndex={-1}
          data-tab-action={item.action} disabled={disabled || item.unavailable} onClick={() => {
            setMenu(undefined);
            void Promise.resolve(item.invoke()).then(() => {
              if (item.action !== 'rename' && item.action !== 'new-right')
                restoreTabFocus(item.action === 'duplicate' ? undefined : menuTab.id);
            }, () => restoreTabFocus(menuTab.id));
          }}><item.Icon aria-hidden="true" /><span>{item.label}</span></button>)}
        {!!browserItems.length && <hr role="separator" />}
        {closeItems.map(item => {
          const ids = item.tabs.filter(tab => tab.close).map(tab => tab.id);
          return <button key={item.action} type="button" role="menuitem" tabIndex={-1}
            data-tab-action={item.action} disabled={!ids.length} onClick={() => {
              setMenu(undefined);
              const trigger = tabs[menuIndex].id;
              void Promise.resolve(closeTabs(ids)).then(closed => {
                restoreTabFocus(closed !== false && ids.includes(trigger) ? undefined : trigger);
              }, () => restoreTabFocus(trigger));
            }}><XMarkIcon aria-hidden="true" /><span>{item.label}</span></button>;
        })}
      </div>}
    </>, document.body)}
  </header>;
}
