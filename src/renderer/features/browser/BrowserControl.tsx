import { ArrowPathIcon, ClipboardDocumentIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';

import type { BrowserControlView } from '@shared/browser/browser.js';
import { useLanguage } from '@/services/i18n';
import { useToast } from '@/app/shell/toast-context';
import './browser-control.css';

const labels = {
  zh: {
    chrome: 'Chrome', switchPending: '正在确认上一个浏览器操作…', loading: '正在读取连接状态…',
    unavailable: '无法读取浏览器控制状态。',
    chromeTitle: 'Chrome 网页控制', connected: '已连接', disconnected: '未连接', noTab: '尚未共享标签页。',
    settings: '连接设置', share: '请在要共享的 HTTP(S) 网页上打开扩展，并点按「共享当前标签页」。',
    refresh: '刷新连接状态', focus: '在 Chrome 中查看', disconnect: '断开连接',
    rotate: '生成配对信息', pairHelp: '在 Chrome 中加载随应用提供的扩展，再从扩展的「设置 → 手动连接」粘贴配对信息。也可使用本地自动连接。',
    pairingReady: '配对信息已生成，请在到期前粘贴到扩展的「手动连接」。', copy: '复制配对信息', copied: '已复制',
    failed: '操作未完成，请重试。', expired: '配对码已过期，请重新生成。',
  },
  en: {
    chrome: 'Chrome', switchPending: 'Confirming the previous browser action…', loading: 'Reading connection status…',
    unavailable: 'Could not read browser control status.',
    chromeTitle: 'Chrome web control', connected: 'Connected', disconnected: 'Disconnected', noTab: 'No tab is shared yet.',
    settings: 'Connection settings', share: 'On the HTTP(S) page, open the extension and choose “Share current tab”.',
    refresh: 'Refresh connection status', focus: 'View in Chrome', disconnect: 'Disconnect',
    rotate: 'Generate pairing information', pairHelp: 'Load the bundled extension in Chrome. Use automatic local pairing, or paste the pairing information into Manual Connection in the extension settings.',
    pairingReady: 'Paste the pairing information into Manual Connection in the extension settings before it expires.', copy: 'Copy pairing information', copied: 'Copied',
    failed: 'The action did not complete. Try again.', expired: 'This pairing code expired. Generate a new one.',
  },
};

export function useBrowserControl(sessionId: string) {
  const [view, setView] = useState<BrowserControlView>();
  const [working, setWorking] = useState<string>();
  const [errorSession, setErrorSession] = useState<string>();
  const request = useRef<symbol>();
  const version = useRef(0);
  const api = window.harness.browser.control;

  useEffect(() => {
    let mounted = true;
    const initial = ++version.current;
    const unsubscribe = api.subscribe(next => {
      if (!mounted || next.sessionId !== sessionId) return;
      version.current++;
      setErrorSession(undefined);
      setView(next);
    });
    void api.state(sessionId).then(next => {
      if (mounted && version.current === initial && next.sessionId === sessionId) setView(next);
    }, () => {
      if (mounted && version.current === initial) setErrorSession(sessionId);
    });
    return () => {
      mounted = false;
      request.current = undefined;
      unsubscribe();
    };
  }, [api, sessionId]);

  async function apply(operation: () => Promise<BrowserControlView>) {
    if (request.current) return false;
    const token = Symbol();
    const current = version.current;
    request.current = token;
    setWorking(sessionId);
    setErrorSession(undefined);
    try {
      const next = await operation();
      if (request.current !== token || next.sessionId !== sessionId) return;
      if (version.current === current) setView(next);
      return next;
    } catch {
      return request.current === token ? false : undefined;
    } finally {
      if (request.current === token) {
        request.current = undefined;
        setWorking(undefined);
      }
    }
  }

  const currentView = view?.sessionId === sessionId ? view : undefined;
  return {
    view: currentView, pending: (working === sessionId && !!request.current) || !!currentView?.switching,
    error: errorSession === sessionId, sessionId,
    async setEmbeddedAllowed(allowed: boolean) { return apply(() => api.setEmbeddedAllowed(allowed)); },
    async setAutomaticPairing(allowed: boolean) { return apply(() => api.setAutomaticPairing(allowed)); },
    async refresh({ reportFailure = true } = {}) {
      if (request.current) return;
      const next = await apply(() => api.state(sessionId));
      if (next === false && reportFailure) setErrorSession(sessionId);
      return next || undefined;
    },
    async disconnect() { return apply(() => api.disconnect(sessionId)); },
  };
}

export type BrowserControl = ReturnType<typeof useBrowserControl>;

export function BrowserControlFeedback({ control }: { control: BrowserControl }) {
  const t = labels[useLanguage()];
  if (control.view?.switching) return <p className="browser-option-feedback browser-control-notice" role="status">{t.switchPending}</p>;
  if (!control.error) return null;
  return <p className="browser-option-feedback browser-control-notice" role="alert">{t.unavailable}</p>;
}

type Pairing = Awaited<ReturnType<Window['harness']['browser']['control']['pairing']>>;

export function ChromeConnection({ control, onSettings, presentation = 'sidebar' }: {
  control: BrowserControl;
  onSettings?(): void;
  presentation?: 'sidebar' | 'settings';
}) {
  const t = labels[useLanguage()];
  const { sessionId, view, pending } = control;
  const showToast = useToast();
  const [pairing, setPairing] = useState<{ sessionId: string; value: Pairing }>();
  const [activity, setActivity] = useState<'pairing' | 'focus' | 'disconnect'>();
  const [feedback, setFeedback] = useState<'failed' | 'expired'>();
  const connected = !!view?.chrome.connected;
  const shared = view?.chrome.page;
  const api = window.harness.browser.control;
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
      setPairing({ sessionId, value: await api.pairing(sessionId) });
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
      const ok = action === 'focus' ? await api.focusChrome(sessionId) : await control.disconnect();
      if (!ok) setFeedback('failed');
      if (ok && action === 'disconnect') setPairing(undefined);
    } catch {
      setFeedback('failed');
    } finally {
      setActivity(undefined);
    }
  }

  return <section className="browser-chrome-connection" data-presentation={presentation} aria-label={t.chromeTitle} aria-busy={frozen}
    data-connected={connected} data-shared={!!shared}>
    {presentation === 'sidebar' && <div className="browser-chrome-heading">
      <strong>{t.chromeTitle}</strong>
      <span role="status">{!view ? control.error ? t.unavailable : t.loading : connected ? t.connected : t.disconnected}</span>
    </div>}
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
      {presentation === 'sidebar' && <button type="button" data-chrome-action="refresh" disabled={frozen} onClick={() => void control.refresh()}>
        <ArrowPathIcon aria-hidden="true" />{t.refresh}
      </button>}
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
