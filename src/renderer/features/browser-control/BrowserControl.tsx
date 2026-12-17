import { useEffect, useRef, useState } from 'react';

import type { BrowserControlView } from '@shared/browser-control/browser-control.js';
import { useLanguage } from '@/services/i18n';
import './browser-control.css';

const labels = {
  zh: {
    switchPending: '正在确认上一个浏览器操作…',
    unavailable: '无法读取浏览器控制状态。',
  },
  en: {
    switchPending: 'Confirming the previous browser action…',
    unavailable: 'Could not read browser control status.',
  },
};

export function useBrowserControl(sessionId: string) {
  const [view, setView] = useState<BrowserControlView>();
  const [working, setWorking] = useState<string>();
  const [errorSession, setErrorSession] = useState<string>();
  const request = useRef<symbol>();
  const version = useRef(0);
  const api = window.harness.browserControl;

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
    async refresh({ reportFailure = true } = {}) {
      if (request.current) return;
      const next = await apply(() => api.state(sessionId));
      if (next === false && reportFailure) setErrorSession(sessionId);
      return next || undefined;
    },
    apply,
  };
}

export type BrowserControl = ReturnType<typeof useBrowserControl>;

export function BrowserControlFeedback({ control }: { control: BrowserControl }) {
  const t = labels[useLanguage()];
  if (control.view?.switching) return <p className="browser-option-feedback browser-control-notice" role="status">{t.switchPending}</p>;
  if (!control.error) return null;
  return <p className="browser-option-feedback browser-control-notice" role="alert">{t.unavailable}</p>;
}
