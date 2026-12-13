import { ChevronDownIcon, PlusIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';

import { useLanguage } from './i18n';

const labels = {
  zh: { workspace: '工作区', tabs: '所有标签页', close: '关闭标签页', hide: '关闭工作区', expand: '展开面板', restore: '还原面板' },
  en: { workspace: 'Workspace', tabs: 'All tabs', close: 'Close tab', hide: 'Close workspace', expand: 'Expand panel', restore: 'Restore panel' },
};

export interface WorkspaceTab {
  id: string;
  title: string;
  detail?: string;
  icon: ReactNode;
  tool?: string;
  filePath?: string;
  browserId?: string;
  select(): void;
  close?(): boolean | void;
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

export function WorkspaceTabs({ tabs, selected, newTab, hide, expanded, toggle, disabled }: {
  tabs: readonly WorkspaceTab[];
  selected: string;
  newTab: { title: string; select(): void };
  hide(): void;
  expanded: boolean;
  toggle(): void;
  disabled: boolean;
}) {
  const t = labels[useLanguage()];
  const cluster = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const home = useRef<HTMLButtonElement>(null);
  const listButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  const [open, setOpen] = useState(false);
  const overflow = tabs.length * minTabWidth > available && available > 0;
  const width = Math.max(minTabWidth, Math.min(maxTabWidth,
    Math.floor((available - (overflow ? listWidth : 0)) / Math.max(1, tabs.length))));
  const focusTab = tabs.some(tab => tab.id === selected) ? selected : tabs[0]?.id;
  const showList = open && overflow;
  useLayoutEffect(() => {
    const node = cluster.current!;
    const measure = () => setAvailable(Math.max(0, node.clientWidth - listWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected, width, available]);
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
    if (!showList) return;
    list.current?.querySelector<HTMLElement>('[aria-current=true]')?.focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !list.current?.contains(event.target) &&
          !listButton.current?.contains(event.target)) setOpen(false);
    };
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, [showList]);
  return <header className="panel-tabs" data-has-tabs={tabs.length > 0}>
    <div className="panel-tab-cluster" ref={cluster}>
      <div className="panel-tab-strip" role="tablist" aria-label={t.workspace} ref={strip} hidden={!tabs.length}
        onKeyDown={event => {
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]'));
          const index = items.indexOf(event.target as HTMLButtonElement);
          if (index < 0) return;
          const target = event.key === 'ArrowLeft' ? (index + items.length - 1) % items.length
            : event.key === 'ArrowRight' ? (index + 1) % items.length
              : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : -1;
          if (target < 0) return;
          event.preventDefault();
          items[target].click();
          items[target].focus();
        }}>
        {tabs.map(tab => {
          const active = tab.id === selected;
          return <div key={tab.id} className="panel-tab" data-selected={active} data-browser-tab={tab.browserId}
            data-file-tab={tab.filePath} style={{ width }}>
            <button type="button" className="panel-tab-select" role="tab" data-panel-tab={tab.tool}
              aria-selected={active} tabIndex={tab.id === focusTab ? 0 : -1} title={tab.detail ?? tab.title} onClick={tab.select}>
              <span className="panel-tab-icon" aria-hidden="true">{tab.icon}</span><bdi>{tab.title}</bdi>
            </button>
            {tab.close && <button type="button" className="panel-tab-close" id={active ? 'panel-close' : undefined}
              aria-label={t.close + ': ' + tab.title} title={t.close} onClick={event => {
                const closed = tab.close?.() !== false;
                if (!closed || document.activeElement !== event.currentTarget) return;
                requestAnimationFrame(() => {
                  if (document.activeElement !== document.body) return;
                  (strip.current?.querySelector<HTMLElement>('[aria-selected=true]') ?? home.current)?.focus();
                });
              }}><XMarkIcon /></button>}
          </div>;
        })}
      </div>
      <button type="button" className="panel-tab-action" id="panel-home" title={newTab.title} ref={home}
        aria-label={newTab.title} onClick={() => { setOpen(false); newTab.select(); }}><PlusIcon /></button>
      {overflow && <button type="button" className="panel-tab-action" id="panel-tab-list" title={t.tabs}
        aria-label={t.tabs} aria-expanded={showList} ref={listButton} onClick={() => setOpen(current => !current)}>
        <ChevronDownIcon />
      </button>}
    </div>
    <button type="button" className="panel-window-action" id="panel-expand" aria-pressed={expanded}
      aria-label={expanded ? t.restore : t.expand} title={expanded ? t.restore : t.expand}
      disabled={disabled} onClick={toggle}><FullscreenIcon expanded={expanded} /></button>
    <button type="button" className="panel-window-action" id="panel-hide"
      aria-label={t.hide} title={t.hide} onClick={() => { setOpen(false); hide(); }}><WorkspaceSidebarIcon /></button>
    <div className="panel-tab-list" aria-label={t.tabs} hidden={!showList} ref={list} onKeyDown={event => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      listButton.current?.focus();
    }}>
      {tabs.map(tab => <button type="button" key={tab.id} aria-current={tab.id === selected} onClick={() => {
        setOpen(false);
        tab.select();
        listButton.current?.focus();
      }}><span className="panel-tab-icon" aria-hidden="true">{tab.icon}</span><bdi>{tab.title}</bdi></button>)}
    </div>
  </header>;
}
