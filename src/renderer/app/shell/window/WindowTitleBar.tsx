import { type ReactNode, useEffect, useState } from 'react';

import { type MainWindowState, WindowAction } from '@shared/protocol';
import { useLanguage } from '@/services/i18n';
import './window-chrome.css';

const copy = {
  zh: { controls: '窗口控制', minimize: '最小化', restore: '还原', maximize: '最大化', close: '关闭' },
  en: { controls: 'Window controls', minimize: 'Minimize', restore: 'Restore', maximize: 'Maximize', close: 'Close' },
};

export function WindowTitleBar({ settings = false }: { settings?: boolean }) {
  const controls = window.harness.windowControls;
  const t = copy[useLanguage()];
  const [state, setState] = useState<MainWindowState>();

  useEffect(() => {
    if (!controls) return;
    let mounted = true;
    const unsubscribe = controls.watch(setState);
    void controls.state().then(current => {
      if (mounted) setState(previous => previous ?? current);
    }).catch(() => {});
    return () => { mounted = false; unsubscribe(); };
  }, [controls]);

  if (!controls) return null;
  const act = (action: WindowAction) => { void controls.act(action).catch(() => {}); };
  const resize = state?.maximized ? t.restore : t.maximize;
  return <div className={`window-chrome${settings ? ' window-chrome--settings' : ''}`}>
    <div className="window-titlebar" data-window-header="true">
      <div className="window-controls" role="group" aria-label={t.controls} data-focused={state?.focused !== false}
        onContextMenu={event => { event.preventDefault(); act(WindowAction.Menu); }}>
        <button type="button" data-window-control="minimize" aria-label={t.minimize} title={t.minimize}
          onClick={() => act(WindowAction.Minimize)}>
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6h8" /></svg>
        </button>
        <button type="button" data-window-control="toggleMaximize" aria-label={resize} title={resize}
          disabled={state?.fullscreen} onClick={() => act(WindowAction.ToggleMaximize)}>
          <svg viewBox="0 0 12 12" aria-hidden="true">
            {state?.maximized ? <><path d="M4 2h6.5v6.5" /><path d="M1.5 4h7v7h-7z" /></> : <path d="M2 2h8v8H2z" />}
          </svg>
        </button>
        <button type="button" data-window-control="close" aria-label={t.close} title={t.close} onClick={() => act(WindowAction.Close)}>
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="m3 3 6 6m0-6L3 9" /></svg>
        </button>
      </div>
    </div>
  </div>;
}

export function WindowShell({ children }: { children?: ReactNode }) {
  if (!window.harness.windowControls) return children;
  return <div className="window-shell">
    <WindowTitleBar />
    <div className="window-shell-content">{children}</div>
  </div>;
}
