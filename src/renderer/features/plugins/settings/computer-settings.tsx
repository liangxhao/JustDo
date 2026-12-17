import {
  ComputerDesktopIcon,
  ExclamationCircleIcon,
  ExclamationTriangleIcon,
} from '@heroicons/react/24/outline';
import { useLanguage } from '@/services/i18n';
import type { ComputerSettingsControl } from './useComputerSettings';
import './computer-settings.css';

const labels = {
  zh: {
    enable: '允许助手操控电脑',
    description: '在 Windows 主对话中使用 DeepSeek Harness 官方组件操作应用窗口。',
    loading: '正在读取设置…',
    saving: '正在保存设置…',
    loadFailed: '无法读取自动电脑操作设置。',
    saveFailed: '无法保存自动电脑操作设置，请重试。',
    unavailable: '未能加载官方 Windows 电脑操控组件。',
    reset: '重置为关闭',
  },
  en: {
    enable: 'Allow computer control',
    description: 'Use the official DeepSeek Harness components to operate app windows in the main chat on Windows.',
    loading: 'Loading settings…',
    saving: 'Saving settings…',
    loadFailed: 'Could not load computer control settings.',
    saveFailed: 'Could not save computer control settings. Try again.',
    unavailable: 'The official Windows computer control provider could not load.',
    reset: 'Reset to off',
  },
};

export function ComputerSettings({ busy, control, unavailable, lock }: {
  busy: boolean; control: ComputerSettingsControl; unavailable?: true; lock(value: boolean): void;
}) {
  const t = labels[useLanguage()];
  const { enabled, failure, saving, supported } = control;

  async function update(value: boolean) {
    lock(true);
    try { await control.update(value); }
    finally { lock(false); }
  }

  const pending = saving ? t.saving : enabled === undefined && !failure ? t.loading : undefined;

  return <div className="computer-settings">
    <section className="computer-settings-toggle" aria-labelledby="computer-control-label">
      <span className="computer-settings-device"><ComputerDesktopIcon aria-hidden="true" /></span>
      <div>
        <h2 id="computer-control-label">{t.enable}</h2>
        <p id="computer-control-description">{t.description}</p>
        <p className="computer-settings-progress" role="status">{pending}</p>
      </div>
      {enabled === undefined ? <span className="computer-settings-switch-placeholder" aria-hidden="true" /> :
        <input id="computer-enabled" type="checkbox" role="switch" className="pref-switch"
          data-dialog-focus
          aria-labelledby="computer-control-label" aria-describedby="computer-control-description"
          checked={enabled} disabled={busy || saving || !supported}
          onChange={event => void update(event.currentTarget.checked)} />}
    </section>
    {failure && <div className="computer-settings-notice" data-tone="error">
      <ExclamationCircleIcon aria-hidden="true" />
      <span role="alert">{failure === 'load' ? t.loadFailed : t.saveFailed}</span>
      {enabled === undefined && <button type="button" disabled={busy || saving} onClick={() => void update(false)}>{t.reset}</button>}
    </div>}
    {enabled && unavailable && <div className="computer-settings-notice" data-tone="warning">
      <ExclamationTriangleIcon aria-hidden="true" />
      <span role="alert">{t.unavailable}</span>
    </div>}
  </div>;
}
