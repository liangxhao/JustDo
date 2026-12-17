import {
  ArrowDownTrayIcon, ArrowPathIcon, CheckCircleIcon, ExclamationTriangleIcon, InformationCircleIcon,
} from '@heroicons/react/24/outline';
import { useEffect, useState } from 'react';

import {
  AppUpdateCheckFrequency, type AppUpdatePreferences, type AppUpdateState,
} from '@shared/app/appUpdate.js';
import { useLanguage } from '@/services/i18n';
import { ReleaseHistoryControl } from './app-release-history';

const labels = {
  zh: {
    title: '软件更新', description: '检查新版本，下载后可选择重启安装。',
    loading: '正在读取更新状态…', unavailable: '暂时无法读取更新状态。',
    idle: '可以检查新版本', checking: '正在检查更新…', available: '发现新版本',
    downloading: '正在下载更新…', downloaded: '更新已下载', installing: '正在启动安装程序…', latest: '当前已是最新版本',
    unsupported: '当前安装方式不支持自动更新。', development: '开发版不支持自动更新。',
    unconfigured: '此安装包未配置更新源。', checkFailed: '检查更新失败，请重试。',
    downloadFailed: '未能下载或验证更新，请重试。', installFailed: '未能启动更新安装，请重试。',
    current: '当前版本', newVersion: '可用版本', check: '检查更新', download: '下载更新', install: '重启并安装',
    progress: '下载进度', notes: '版本说明', frequency: '自动检查更新',
    frequencyDescription: '应用运行时按所选频率检查，并提示可用更新。',
    never: '从不', daily: '每天', weekly: '每周', preferenceFailed: '未能读取或保存检查频率。',
  },
  en: {
    title: 'Software updates', description: 'Check for a new version, then download it and restart to install.',
    loading: 'Loading update status…', unavailable: 'Update status is unavailable.',
    idle: 'Ready to check for updates', checking: 'Checking for updates…', available: 'A new version is available',
    downloading: 'Downloading update…', downloaded: 'Update downloaded', installing: 'Starting the installer…', latest: 'You’re up to date',
    unsupported: 'This installation does not support automatic updates.', development: 'Automatic updates are unavailable in development.',
    unconfigured: 'No update source is configured for this installer.', checkFailed: 'Could not check for updates. Try again.',
    downloadFailed: 'Could not download or verify the update. Try again.', installFailed: 'Could not start the installer. Try again.',
    current: 'Current version', newVersion: 'Available version', check: 'Check for updates', download: 'Download update',
    install: 'Restart and install', progress: 'Download progress', notes: 'Release notes', frequency: 'Automatically check for updates',
    frequencyDescription: 'The app checks on this schedule while it’s running and alerts you when an update is available.',
    never: 'Never', daily: 'Daily', weekly: 'Weekly', preferenceFailed: 'Could not read or save the update schedule.',
  },
};

const frequencies = [AppUpdateCheckFrequency.Daily, AppUpdateCheckFrequency.Weekly, AppUpdateCheckFrequency.Never];
type Action = 'check' | 'download' | 'install';

export function AppUpdateSection({ state }: { state: AppUpdateState | null | undefined }) {
  const t = labels[useLanguage()];
  const [preferences, setPreferences] = useState<AppUpdatePreferences>();
  const [preferenceError, setPreferenceError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<Action>();
  const [actionError, setActionError] = useState<Action>();
  const bridge = window.harness.appUpdate;

  useEffect(() => {
    let active = true;
    void bridge.preferences().then(result => {
      if (active) setPreferences(result);
    }).catch(() => {
      if (active) setPreferenceError(true);
    });
    return () => { active = false; };
  }, [bridge]);

  async function changeFrequency(frequency: AppUpdateCheckFrequency) {
    setSaving(true);
    setPreferenceError(false);
    try { setPreferences(await bridge.setCheckFrequency(frequency)); }
    catch { setPreferenceError(true); }
    finally { setSaving(false); }
  }

  async function run(action: Action) {
    setPending(action);
    setActionError(undefined);
    try { await bridge[action](); }
    catch { setActionError(action); }
    finally { setPending(undefined); }
  }

  const phase = state?.phase;
  const unavailable = preferences?.unavailableReason;
  const statusText = {
    idle: t.idle, checking: t.checking, available: t.available, downloading: t.downloading,
    downloaded: t.downloaded, installing: t.installing, 'up-to-date': t.latest,
    error: state?.errorCode === 'DOWNLOAD_FAILED' ? t.downloadFailed
      : state?.errorCode === 'INSTALL_FAILED' ? t.installFailed : t.checkFailed,
    unsupported: unavailable ? t[unavailable] : t.unsupported,
  };
  const errors = { check: t.checkFailed, download: t.downloadFailed, install: t.installFailed };
  const completed = phase === 'up-to-date' || phase === 'downloaded';
  const checking = phase === 'checking';
  const unsupported = phase === 'unsupported';
  const error = !!actionError || phase === 'error' || state === null;
  const StatusIcon = error ? ExclamationTriangleIcon : completed ? CheckCircleIcon : checking ? ArrowPathIcon
    : phase === 'available' || phase === 'downloading' ? ArrowDownTrayIcon : InformationCircleIcon;
  const canCheck = phase === 'idle' || phase === 'available' || phase === 'up-to-date' || phase === 'error';
  const canDownload = phase === 'available' || (phase === 'error' && state?.errorCode === 'DOWNLOAD_FAILED');
  const canInstall = phase === 'downloaded';
  const percent = phase === 'downloading' ? state?.downloadPercent : undefined;

  return <section className="about-section" aria-labelledby="app-update-title">
    <div>
      <h2 id="app-update-title">{t.title}</h2>
      <p>{t.description}</p>
    </div>
    <div className="about-card app-update-card">
      <div className="app-update-row">
        <div className="app-update-summary">
          <span className="app-update-icon" data-tone={error ? 'error' : completed ? 'success' : unsupported ? 'muted' : 'accent'}>
            <StatusIcon aria-hidden="true" data-spinning={checking || undefined} />
          </span>
          <div>
            <div id="app-update-status" data-phase={phase} role="status">
              {actionError ? errors[actionError] : phase ? statusText[phase] : state === null ? t.unavailable : t.loading}
            </div>
            <div className="app-update-versions">
              {state?.currentVersion && <span>{t.current} <bdi>{state.currentVersion}</bdi></span>}
              {state?.availableVersion && <span>{t.newVersion} <bdi>{state.availableVersion}</bdi></span>}
            </div>
          </div>
        </div>
        <div className="app-update-actions">
          {(canCheck || checking || unsupported) && <button type="button" id="app-update-check"
            disabled={!canCheck || !!pending} onClick={() => void run('check')}>
            <ArrowPathIcon aria-hidden="true" data-spinning={checking || undefined} />{t.check}
          </button>}
          {canDownload && <button type="button" id="app-update-download" className="primary-action"
            disabled={!!pending} onClick={() => void run('download')}>
            <ArrowDownTrayIcon aria-hidden="true" />{t.download}
          </button>}
          {canInstall && <button type="button" id="app-update-install" className="primary-action"
            disabled={!!pending} onClick={() => void run('install')}>{t.install}</button>}
        </div>
      </div>
      {phase === 'downloading' && <div className="app-update-progress">
        <progress value={percent} max={100} aria-label={t.progress} />
        {percent !== undefined && <span aria-hidden="true">{Math.round(percent)}%</span>}
      </div>}
      {(state?.releaseNotes || preferences?.supported) && <div className="app-update-notes">
        <header className="app-update-notes-heading">
          {state?.releaseNotes && <h3>{t.notes}</h3>}
          {preferences?.supported && <ReleaseHistoryControl />}
        </header>
        {state?.releaseNotes && <p>{state.releaseNotes}</p>}
      </div>}
      {preferences?.supported && <div className="app-update-frequency">
        <div>
          <label htmlFor="app-update-frequency">{t.frequency}</label>
          <p id="app-update-frequency-description">{t.frequencyDescription}</p>
        </div>
        <select id="app-update-frequency" aria-describedby="app-update-frequency-description"
          value={preferences.checkFrequency} disabled={saving}
          onChange={event => {
            const frequency = frequencies.find(value => value === event.currentTarget.value);
            if (frequency) void changeFrequency(frequency);
          }}>
          {frequencies.map(frequency => <option key={frequency} value={frequency}>{t[frequency]}</option>)}
        </select>
      </div>}
      {preferenceError && <p role="alert">{t.preferenceFailed}</p>}
    </div>
  </section>;
}
