import { XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';

import type { BrowserDownload, DownloadAction, DownloadLocation, DownloadLocationAction } from '../browser.js';
import { i18nService } from './i18n';

export const downloadCopy = {
  zh: {
    title: '下载', empty: '暂无下载记录', loading: '正在读取下载记录…', close: '关闭', manage: '管理下载',
    paused: '已暂停', completed: '已完成', cancelled: '已取消', progressing: '下载中', interrupted: '已中断',
    pause: '暂停', resume: '继续', cancel: '取消', reveal: '显示所在文件夹', failed: '无法处理该下载，请检查文件或下载状态。',
    folder: '默认下载位置', choose: '更改位置', reset: '恢复系统位置', system: '系统下载文件夹',
    folderNote: '每次下载仍会确认保存位置。',
    unavailable: '此文件夹已不可用，下载时会从系统下载文件夹开始。',
    locationFailed: '无法读取或保存下载位置，请重新选择。',
  },
  en: {
    title: 'Downloads', empty: 'No downloads yet', loading: 'Loading downloads…', close: 'Close', manage: 'Manage downloads',
    paused: 'Paused', completed: 'Completed', cancelled: 'Cancelled', progressing: 'Downloading', interrupted: 'Interrupted',
    pause: 'Pause', resume: 'Resume', cancel: 'Cancel', reveal: 'Show in folder', failed: 'Could not perform this action. Check the file or download status.',
    folder: 'Default download location', choose: 'Change location', reset: 'Use system location', system: 'System downloads folder',
    folderNote: 'Confirm where to save each download.',
    unavailable: 'This folder is unavailable. The save dialog will start in the system downloads folder.',
    locationFailed: 'Could not read or save the download location. Choose a folder again.',
  },
};

export function BrowserDownloadList({ items }: { items?: BrowserDownload[] }) {
  const t = downloadCopy[i18nService.getLanguage()];
  const [failed, report] = useState(false);
  async function act(id: string, action: DownloadAction) {
    report(!await window.harness.browser.download(id, action).catch(() => false));
  }
  return <>
    <div className="browser-download-list">
      {!items?.length && <p role="status">{items ? t.empty : t.loading}</p>}
      {items?.map(item => <article key={item.id} data-download-status={item.status}>
        <strong title={item.filename}>{item.filename}</strong>
        <p>{t[item.status]}{item.total > 0 && item.status === 'progressing' &&
          ' · ' + Math.min(100, Math.floor(100 * item.received / item.total)) + '%'}</p>
        <div>
          {item.status === 'progressing' && <button type="button" onClick={() => void act(item.id, 'pause')}>{t.pause}</button>}
          {item.pending && item.resumable && ['paused', 'interrupted'].includes(item.status) &&
            <button type="button" onClick={() => void act(item.id, 'resume')}>{t.resume}</button>}
          {item.pending && <button type="button" onClick={() => void act(item.id, 'cancel')}>{t.cancel}</button>}
          {item.status === 'completed' && <button type="button" onClick={() => void act(item.id, 'reveal')}>{t.reveal}</button>}
        </div>
      </article>)}
    </div>
    {failed && <p className="browser-download-error" role="alert">{t.failed}</p>}
  </>;
}

export function BrowserDownloadsDialog({ items, close }: { items: BrowserDownload[]; close(): void }) {
  const t = downloadCopy[i18nService.getLanguage()];
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} id="browser-downloads" aria-label={t.title} onClose={close}>
    <header>
      <h2>{t.title}</h2>
      <button type="button" aria-label={t.close} onClick={() => dialog.current?.close()}><XMarkIcon /></button>
    </header>
    <BrowserDownloadList items={items} />
  </dialog>;
}

export function BrowserDownloadLocationSettings() {
  const t = downloadCopy[i18nService.getLanguage()];
  const [location, setLocation] = useState<DownloadLocation>();
  const [busy, setBusy] = useState(true);
  const [failed, report] = useState(false);
  async function update(action?: DownloadLocationAction) {
    setBusy(true);
    report(false);
    try {
      setLocation(await window.harness.browser.downloadLocation(action));
    } catch {
      report(true);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { void update(); }, []);
  return <div className="settings-row">
    <div>
      <strong>{t.folder}</strong>
      <p id="browser-download-location"><bdi>{location?.custom ? location.directory : t.system}</bdi></p>
      <p>{t.folderNote}</p>
      {location?.custom && !location.available && <p id="browser-download-location-unavailable" role="status">{t.unavailable}</p>}
      {failed && <p role="alert">{t.locationFailed}</p>}
    </div>
    <div className="tool-settings-buttons">
      <button id="choose-download-location" type="button" disabled={busy} onClick={() => void update('choose')}>{t.choose}</button>
      {location?.custom && <button id="reset-download-location" type="button" disabled={busy}
        onClick={() => void update('reset')}>{t.reset}</button>}
    </div>
  </div>;
}
