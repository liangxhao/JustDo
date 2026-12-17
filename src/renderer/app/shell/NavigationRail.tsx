import './rail.css';

import { ClockIcon, Cog6ToothIcon, EllipsisHorizontalIcon, HomeIcon, PuzzlePieceIcon } from '@heroicons/react/24/outline';

import { i18nService } from '@/services/i18n';

const labels = {
  zh: {
    nav: '主导航', home: '首页', plugins: '插件', settings: '设置', more: '更多', external: '外部会话',
    schedules: '定时任务', newResults: '条新记录', scheduleError: '定时任务存储不可用',
  },
  en: {
    nav: 'Main navigation', home: 'Home', plugins: 'Plugins', settings: 'Settings', more: 'More', external: 'External conversations',
    schedules: 'Scheduled tasks', newResults: 'new entries', scheduleError: 'Scheduled-task storage unavailable',
  },
};

export type DesktopPage = 'chat' | 'plugins' | 'schedules' | 'external';

interface RailProps {
  visible: boolean;
  page: DesktopPage;
  scheduleBadge: { unread: number; failed: boolean };
  onHome(): void;
  onPlugins(): void;
  onSchedules(): void;
  onSettings(): void;
  onExternal(): void;
}

export function Rail({ visible, page, onHome, onPlugins, onSchedules, onSettings, onExternal,
  scheduleBadge: { unread, failed: scheduleFailed } }: RailProps) {
  const t = labels[i18nService.getLanguage()];
  const scheduleLabel = scheduleFailed ? t.scheduleError : unread ? t.schedules + ' · ' + unread + ' ' + t.newResults : t.schedules;

  return (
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
      <details className="rail-more" onKeyDown={event => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }
      }} onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false;
      }}>
        <summary title={t.more} aria-label={t.more}><EllipsisHorizontalIcon /></summary>
        <button type="button" aria-current={page === 'external' ? 'page' : undefined} onClick={event => {
          const menu = event.currentTarget.closest('details');
          if (menu) menu.open = false;
          onExternal();
        }}>{t.external}</button>
      </details>
      <button id="nav-settings" title={t.settings} aria-label={t.settings} onClick={onSettings}><Cog6ToothIcon /></button>
    </nav>
  );
}
