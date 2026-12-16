import { createContext, type ReactNode, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { PanelApp } from '@shared/protocol.js';
import type { useDrawioEditors } from './drawio-editors';

export type MessageAppTab = `message-app:${string}`;

interface Entry {
  sessionId: string;
  app: PanelApp;
  title: string;
  viewport?: HTMLElement;
}

type DisplayRequest = { id: MessageAppTab; mode?: 'inline' | 'fullscreen' };

function useMessageAppScope() {
  const [tabs, setTabs] = useState<ReadonlyMap<MessageAppTab, Entry>>(() => new Map());
  const [request, setRequest] = useState<DisplayRequest>();
  const instances = useRef(new Map<MessageAppTab, number>());
  const counts = useRef(new Map<string, number>());
  const number = useCallback((id: MessageAppTab, session: string, app: string) => {
    const existing = instances.current.get(id);
    if (existing) return existing;
    const key = JSON.stringify([session, app]);
    const next = (counts.current.get(key) ?? 0) + 1;
    counts.current.set(key, next);
    instances.current.set(id, next);
    return next;
  }, []);
  const show = useCallback((id: MessageAppTab, mode?: DisplayRequest['mode']) => setRequest({ id, mode }), []);
  const pin = useCallback((id: MessageAppTab, sessionId: string, app: PanelApp, title: string) => {
    setTabs(current => current.has(id) ? current : new Map(current).set(id, { sessionId, app, title }));
    show(id);
  }, [show]);
  const unpin = useCallback((id: MessageAppTab) => {
    setTabs(current => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);
  const attach = useCallback((id: MessageAppTab, viewport: HTMLElement | null) => {
    setTabs(current => {
      const entry = current.get(id);
      if (!entry || entry.viewport === (viewport ?? undefined)) return current;
      return new Map(current).set(id, { ...entry, viewport: viewport ?? undefined });
    });
  }, []);
  const updateTitle = useCallback((id: MessageAppTab, title: string) => {
    setTabs(current => {
      const entry = current.get(id);
      return entry && entry.title !== title ? new Map(current).set(id, { ...entry, title }) : current;
    });
  }, []);
  const reconcile = useCallback((sessions: readonly string[]) => {
    const live = new Set(sessions);
    setTabs(current => {
      const surviving = [...current].filter(([, entry]) => live.has(entry.sessionId));
      return surviving.length === current.size ? current : new Map(surviving);
    });
  }, []);
  return useMemo(() => ({ tabs, request, pin, unpin, attach, show, number, updateTitle, reconcile }),
    [tabs, request, pin, unpin, attach, show, number, updateTitle, reconcile]);
}

type EditorNavigation = ReturnType<typeof useDrawioEditors>;
const MessageApps = createContext<(ReturnType<typeof useMessageAppScope> & { editors: EditorNavigation }) | null>(null);

export function MessageAppProvider({ children, editors, liveSessions }: {
  children: ReactNode; editors: EditorNavigation; liveSessions?: readonly string[];
}) {
  const scope = useMessageAppScope();
  const reconcile = scope.reconcile;
  useLayoutEffect(() => { if (liveSessions) reconcile(liveSessions); }, [liveSessions, reconcile]);
  const value = useMemo(() => ({ ...scope, editors }), [scope, editors]);
  return <MessageApps.Provider value={value}>{children}</MessageApps.Provider>;
}

export function useMessageApps() {
  return useContext(MessageApps);
}
