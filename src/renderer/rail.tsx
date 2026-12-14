import './rail.css';

import {
  ClockIcon, Cog6ToothIcon, EllipsisHorizontalIcon, FolderIcon, HomeIcon, PuzzlePieceIcon,
} from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';

import { DrawioIcon } from './drawio-icon';
import { i18nService } from './i18n';

const labels = {
  zh: {
    nav: '主导航', home: '首页', plugins: '插件', settings: '设置', more: '更多',
    schedules: '定时任务', newResults: '条新记录', scheduleError: '定时任务存储不可用',
    pin: '固定到侧边栏', unpin: '取消固定', workspace: '工作区', draw: '新建 Draw.io 画布',
    failed: '无法保存固定入口，请检查本地存储。',
  },
  en: {
    nav: 'Main navigation', home: 'Home', plugins: 'Plugins', settings: 'Settings', more: 'More',
    schedules: 'Scheduled tasks', newResults: 'new entries', scheduleError: 'Scheduled-task storage unavailable',
    pin: 'Pin to sidebar', unpin: 'Unpin', workspace: 'Workspace', draw: 'New Draw.io diagram',
    failed: 'Cannot save pinned items. Check local storage.',
  },
};

const pinKey = 'sidebar.pins';
type Feature = 'workspace' | 'draw';

function readPins(): Feature[] {
  try {
    const saved = JSON.parse(localStorage.getItem(pinKey) ?? '[]');
    if (Array.isArray(saved)) return [...new Set(saved.filter(id => id === 'workspace' || id === 'draw'))];
  } catch { /* Keep navigation usable if preferences are unavailable. */ }
  return [];
}

export type DesktopPage = 'chat' | 'plugins' | 'schedules';

export interface RailProps {
  visible: boolean;
  page: DesktopPage;
  scheduleBadge: { unread: number; failed: boolean };
  onHome(): void;
  onPlugins(): void;
  onSchedules(): void;
  onSettings(): void;
  onWorkspace(): void;
  onDraw?(): void;
}

export function Rail({ visible, page, onHome, onPlugins, onSchedules, onSettings, onWorkspace, onDraw,
  scheduleBadge: { unread, failed: scheduleFailed } }: RailProps) {
  const t = labels[i18nService.getLanguage()];
  const scheduleLabel = scheduleFailed ? t.scheduleError : unread ? t.schedules + ' · ' + unread + ' ' + t.newResults : t.schedules;
  const [pins, setPins] = useState(readPins);
  const [failed, setFailed] = useState(false);
  const [more, showMore] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!more) return;
    menu.current?.querySelector('button')?.focus();
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target) &&
          !trigger.current?.contains(event.target)) showMore(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        showMore(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [more]);

  const features = {
    workspace: { Icon: FolderIcon, open: onWorkspace },
    draw: { Icon: DrawioIcon, open: onDraw },
  };
  function toggle(id: Feature) {
    const next = pins.includes(id) ? pins.filter(pin => pin !== id) : [...pins, id];
    try {
      localStorage.setItem(pinKey, JSON.stringify(next));
      setPins(next);
      setFailed(false);
    } catch { setFailed(true); }
  }

  return <>
    <nav className="rail" aria-label={t.nav}>
      <button id="nav-home" title={t.home} aria-label={t.home} aria-expanded={visible} aria-controls="session-list"
        aria-current={page === 'chat' ? 'page' : undefined} onClick={onHome}><HomeIcon /></button>
      <button type="button" id="nav-schedules" title={scheduleLabel} aria-label={scheduleLabel}
        aria-current={page === 'schedules' ? 'page' : undefined} onClick={onSchedules}>
        <ClockIcon strokeWidth={2} />
        {(scheduleFailed || unread > 0) && <span aria-hidden="true">{scheduleFailed ? '!' : unread > 99 ? '99+' : unread}</span>}
      </button>
      <button id="nav-plugins" title={t.plugins} aria-label={t.plugins} aria-current={page === 'plugins' ? 'page' : undefined}
        onClick={onPlugins}><PuzzlePieceIcon strokeWidth={2} /></button>
      <button ref={trigger} id="nav-more" title={t.more} aria-label={t.more} aria-expanded={more}
        aria-haspopup="dialog" aria-controls={more ? 'rail-menu' : undefined}
        onClick={() => showMore(open => !open)}><EllipsisHorizontalIcon /></button>
      {pins.map(id => {
        const { Icon, open } = features[id];
        return open && <button key={id} id={`nav-${id}`} title={t[id]} aria-label={t[id]} onClick={open}>
          <Icon />
        </button>;
      })}
      <button id="nav-settings" title={t.settings} aria-label={t.settings} onClick={onSettings}><Cog6ToothIcon /></button>
    </nav>
    {more && <div ref={menu} id="rail-menu" role="dialog" aria-label={t.more}>
      <h2>{t.more}</h2>
      {(Object.keys(features) as Feature[]).map(id => {
        const { Icon, open } = features[id];
        const pinned = pins.includes(id);
        const action = pinned ? t.unpin : t.pin;
        return open && <div key={id}>
          <button onClick={() => { showMore(false); open(); }}><Icon />{t[id]}</button>
          <button id={`pin-${id}`} title={action} aria-label={`${action} · ${t[id]}`} aria-pressed={pinned}
            onClick={() => toggle(id)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m16 3 5 5-4 2-3 5-5-5 5-3 2-4Z" fill={pinned ? 'currentColor' : 'none'} />
              <path d="m9 15-6 6" />
            </svg>
          </button>
        </div>;
      })}
      {failed && <p role="alert">{t.failed}</p>}
    </div>}
  </>;
}
