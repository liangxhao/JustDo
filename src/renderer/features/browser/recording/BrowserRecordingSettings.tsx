import { CameraIcon, GlobeAltIcon, VideoCameraIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { type FormEvent, useLayoutEffect, useRef, useState } from 'react';

import { demoLimit, type DemonstrationAction } from '@shared/browser/browser.js';
import { useLanguage } from '@/services/i18n';

import './browser-recording-settings.css';

type RecordingOptions = Omit<Extract<DemonstrationAction, { type: 'start' }>, 'type'>;

const labels = {
  zh: {
    title: '录制设置',
    scope: '记录前台网页的操作，包括点击、输入、选择和滚动。',
    pictures: '允许截取关键画面',
    picturesHelp: `录制时自动截取关键步骤，也可手动截取当前可见网页，最多保留 ${demoLimit.pictures} 张。`,
    network: '记录网络请求明细',
    networkHelp: `记录最多 ${demoLimit.requests} 条前台网页请求和经过过滤的同源 JSON 或表单正文。停止时会在可写工作目录保存审阅版本。`,
    cancel: '取消',
    start: '开始录制',
    resume: '继续录制',
    busy: '正在开始录制…',
    error: '无法开始录制，请确认当前网页可用后重试。',
    openSaved: '打开录制版本', openFailed: '无法打开录制版本。请选择一个有效的本应用或 JustDo 录制版本文件。',
  },
  en: {
    title: 'Recording settings',
    scope: 'Recording captures actions on the active page, including clicks, input, selection, and scrolling.',
    pictures: 'Allow screenshots',
    picturesHelp: `Automatically capture key steps or take a screenshot of the visible page, up to ${demoLimit.pictures} images.`,
    network: 'Record network details',
    networkHelp: `Record up to ${demoLimit.requests} requests and sanitized same-origin JSON or form bodies. Stopping saves a review revision in a writable working folder.`,
    cancel: 'Cancel',
    start: 'Start recording',
    resume: 'Continue recording',
    busy: 'Starting recording…',
    error: 'Could not start recording. Check the active page and try again.',
    openSaved: 'Open recording revision', openFailed: 'Could not open the recording. Select a valid revision file from this app or JustDo.',
  },
};

export function BrowserRecordingSettings({ append, onStart, onClose, onOpenSaved }: {
  append: boolean;
  onStart(options: RecordingOptions): Promise<boolean>;
  onClose(): void;
  onOpenSaved?(): Promise<'opened' | 'cancelled' | 'failed'>;
}) {
  const t = labels[useLanguage()];
  const dialog = useRef<HTMLDialogElement>(null);
  const [pictures, setPictures] = useState(false);
  const [network, setNetwork] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<'start' | 'open'>();

  useLayoutEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
  }, []);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(undefined);
    const started = await onStart({ pictures, network }).catch(() => false);
    if (started) dialog.current?.close();
    else {
      setBusy(false);
      setFailed('start');
    }
  }

  async function openSaved() {
    if (busy || !onOpenSaved) return;
    setBusy(true);
    setFailed(undefined);
    const result = await onOpenSaved().catch(() => 'failed' as const);
    if (result === 'opened') dialog.current?.close();
    else {
      setBusy(false);
      if (result === 'failed') setFailed('open');
    }
  }

  return <dialog id="browser-recording-settings" ref={dialog} aria-labelledby="browser-recording-settings-title"
    aria-describedby="browser-recording-settings-scope" onClose={onClose}
    onCancel={event => { if (busy) event.preventDefault(); }}>
    <form onSubmit={event => void start(event)} aria-busy={busy}>
      <header>
        <VideoCameraIcon className="browser-recording-settings-symbol" aria-hidden="true" />
        <h2 id="browser-recording-settings-title">{t.title}</h2>
        <button type="button" className="browser-recording-settings-close" aria-label={t.cancel} disabled={busy}
          onClick={() => dialog.current?.close()}><XMarkIcon aria-hidden="true" /></button>
      </header>
      <p id="browser-recording-settings-scope">{t.scope}</p>
      <fieldset disabled={busy}>
        <label className="browser-recording-setting">
          <CameraIcon aria-hidden="true" />
          <span>
            <span id="browser-recording-setting-pictures">{t.pictures}</span>
            <small id="browser-recording-setting-pictures-help">{t.picturesHelp}</small>
          </span>
          <input type="checkbox" role="switch" id="browser-allow-pictures" checked={pictures}
            aria-labelledby="browser-recording-setting-pictures" aria-describedby="browser-recording-setting-pictures-help"
            onChange={event => setPictures(event.currentTarget.checked)} />
        </label>
        <label className="browser-recording-setting">
          <GlobeAltIcon aria-hidden="true" />
          <span>
            <span id="browser-recording-setting-network">{t.network}</span>
            <small id="browser-recording-setting-network-help">{t.networkHelp}</small>
          </span>
          <input type="checkbox" role="switch" id="browser-allow-network" checked={network}
            aria-labelledby="browser-recording-setting-network" aria-describedby="browser-recording-setting-network-help"
            onChange={event => setNetwork(event.currentTarget.checked)} />
        </label>
      </fieldset>
      {failed && <p role="alert">{failed === 'open' ? t.openFailed : t.error}</p>}
      <footer>
        {onOpenSaved && <button type="button" id="browser-open-recording" disabled={busy}
          onClick={() => void openSaved()}>{t.openSaved}</button>}
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>{t.cancel}</button>
        <button type="submit" id="browser-start-demonstration" disabled={busy}>{busy ? t.busy : append ? t.resume : t.start}</button>
      </footer>
    </form>
  </dialog>;
}
