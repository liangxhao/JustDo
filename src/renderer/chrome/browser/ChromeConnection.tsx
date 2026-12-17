import { ArrowPathIcon, ClipboardDocumentIcon } from '@heroicons/react/24/outline';
import { useEffect, useState } from 'react';

import type { BrowserControl } from '@/features/browser-control/BrowserControl';
import { useLanguage } from '@/services/i18n';
import { useToast } from '@/app/shell/toast-context';
import './chrome-connection.css';

const labels = {
  zh: {
    chrome: 'Chrome', loading: '正在读取连接状态…', unavailable: '无法读取浏览器控制状态。',
    chromeTitle: 'Chrome 网页控制', connected: '已连接', disconnected: '未连接', noTab: '尚未共享标签页。',
    settings: '连接设置', share: '请在要共享的 HTTP(S) 网页上打开扩展，并点按「共享当前标签页」。',
    refresh: '刷新连接状态', focus: '在 Chrome 中查看', disconnect: '断开连接',
    rotate: '生成配对信息', pairHelp: '在 Chrome 中加载随应用提供的扩展，再从扩展的「设置 → 手动连接」粘贴配对信息。也可使用本地自动连接。',
    pairingReady: '配对信息已生成，请在到期前粘贴到扩展的「手动连接」。', copy: '复制配对信息', copied: '已复制',
    failed: '操作未完成，请重试。', expired: '配对码已过期，请重新生成。',
  },
  en: {
    chrome: 'Chrome', loading: 'Reading connection status…', unavailable: 'Could not read browser control status.',
    chromeTitle: 'Chrome web control', connected: 'Connected', disconnected: 'Disconnected', noTab: 'No tab is shared yet.',
    settings: 'Connection settings', share: 'On the HTTP(S) page, open the extension and choose “Share current tab”.',
    refresh: 'Refresh connection status', focus: 'View in Chrome', disconnect: 'Disconnect',
    rotate: 'Generate pairing information', pairHelp: 'Load the bundled extension in Chrome. Use automatic local pairing, or paste the pairing information into Manual Connection in the extension settings.',
    pairingReady: 'Paste the pairing information into Manual Connection in the extension settings before it expires.', copy: 'Copy pairing information', copied: 'Copied',
    failed: 'The action did not complete. Try again.', expired: 'This pairing code expired. Generate a new one.',
  },
};

type Pairing = Awaited<ReturnType<Window['harness']['chrome']['pairing']>>;

export function ChromeConnection({ control, onSettings }: {
  control: BrowserControl;
  onSettings?(): void;
}) {
  const t = labels[useLanguage()];
  const { sessionId, view, pending } = control;
  const showToast = useToast();
  const [pairing, setPairing] = useState<{ sessionId: string; value: Pairing }>();
  const [activity, setActivity] = useState<'pairing' | 'focus' | 'disconnect'>();
  const [feedback, setFeedback] = useState<'failed' | 'expired'>();
  const connected = !!view?.chrome.connected;
  const shared = view?.chrome.page;
  const api = window.harness.chrome;
  const displayed = pairing?.sessionId === sessionId && !connected && pairing.value.expiresAt > Date.now()
    ? pairing.value : undefined;
  const frozen = pending || activity !== undefined;

  useEffect(() => {
    if (connected && pairing) setPairing(undefined);
  }, [connected, pairing]);

  useEffect(() => {
    if (!displayed) return;
    const expire = window.setTimeout(() => {
      setPairing(undefined);
      setFeedback('expired');
    }, Math.max(0, displayed.expiresAt - Date.now()));
    return () => window.clearTimeout(expire);
  }, [displayed]);

  async function pair() {
    setFeedback(undefined);
    setActivity('pairing');
    try {
      setPairing({ sessionId, value: await api.pairing() });
    } catch {
      setFeedback('failed');
    } finally {
      setActivity(undefined);
    }
  }

  async function connectionAction(action: 'focus' | 'disconnect') {
    setFeedback(undefined);
    setActivity(action);
    try {
      const ok = action === 'focus' ? await api.focusChrome(sessionId) : await control.apply(() => api.disconnect());
      if (!ok) setFeedback('failed');
      if (ok && action === 'disconnect') setPairing(undefined);
    } catch {
      setFeedback('failed');
    } finally {
      setActivity(undefined);
    }
  }

  return <section className="browser-chrome-connection" aria-label={t.chromeTitle} aria-busy={frozen}
    data-connected={connected} data-shared={!!shared}>
    <div className="browser-chrome-heading">
      <strong>{t.chromeTitle}</strong>
      <span role="status">{!view ? control.error ? t.unavailable : t.loading : connected ? t.connected : t.disconnected}</span>
    </div>
    {shared ? <p className="browser-chrome-page"><strong>{shared.title || t.chrome}</strong><bdi title={shared.url}>{shared.url}</bdi></p> :
      <p>{connected ? t.noTab + ' ' + t.share : t.pairHelp}</p>}
    {displayed && <div className="browser-chrome-pairing">
      <p>{t.pairingReady}</p>
      <button type="button" data-chrome-action="copy-pairing" disabled={frozen} onClick={async () => {
        if (displayed.expiresAt <= Date.now()) { setFeedback('expired'); return; }
        try {
          await navigator.clipboard.writeText(displayed.endpoint + '/' + displayed.code);
          setFeedback(undefined);
          showToast(t.copied, 'success');
        } catch { showToast(t.failed, 'error'); }
      }}><ClipboardDocumentIcon aria-hidden="true" />{t.copy}</button>
    </div>}
    <div className="browser-chrome-actions">
      {onSettings && <button type="button" onClick={onSettings}>{t.settings}</button>}
      <button type="button" data-chrome-action="refresh" disabled={frozen} onClick={() => void control.refresh()}>
        <ArrowPathIcon aria-hidden="true" />{t.refresh}
      </button>
      {!connected && <button type="button" data-chrome-action="pair" disabled={frozen || !view}
        onClick={() => void pair()}>{t.rotate}</button>}
      {shared && <button type="button" data-chrome-action="focus" disabled={frozen}
        onClick={() => void connectionAction('focus')}>{t.focus}</button>}
      {connected && <button type="button" data-chrome-action="disconnect" disabled={frozen}
        onClick={() => void connectionAction('disconnect')}>{t.disconnect}</button>}
    </div>
    {feedback && <p role="alert">{t[feedback]}</p>}
  </section>;
}
