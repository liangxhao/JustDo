import { useCallback, useEffect, useRef, useState } from 'react';

import type { ScheduleAction, ScheduleDocument, ScheduleDraft } from '@shared/cowork/schedules';

export * from '@shared/cowork/schedules';

const empty: ScheduleDocument = { autoEnabled: true, tasks: [], results: [] };
const storageKey = 'schedule-inbox';
type Seen = Record<string, 'read' | 'dismissed'>;

function readSeen(): Seen {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved as Seen : {};
  } catch { return {}; }
}

export function useSchedules({ sessionId, revision }: { sessionId: string; revision?: number }) {
  const [document, setDocument] = useState(empty);
  const [seen, setSeen] = useState(readSeen);
  const [failed, setFailed] = useState(false);
  const current = useRef(sessionId);
  current.current = sessionId;
  const sequence = useRef(0);
  const count = useRef(0);
  const dispatch = useCallback(async (action: ScheduleAction) => {
    if (!sessionId || current.current !== sessionId) return false;
    const order = ++sequence.current;
    if (action.type !== 'read') count.current++;
    try {
      const next = await window.harness.schedules(sessionId, action);
      if (current.current === sessionId && order === sequence.current) {
        setDocument(next);
        setFailed(false);
      }
      return current.current === sessionId;
    } catch {
      if (current.current === sessionId && order === sequence.current && action.type === 'read') setFailed(true);
      return false;
    } finally {
      if (action.type !== 'read') count.current--;
    }
  }, [sessionId]);

  useEffect(() => {
    if (revision !== undefined && !count.current) void dispatch({ type: 'read' });
  }, [revision, dispatch]);

  const results = document.results.filter(row => seen[row.id] !== 'dismissed')
    .map(row => ({ ...row, unread: row.unread && !seen[row.id] }));
  function mark(ids: string[], status: Seen[string]) {
    const updated = { ...seen };
    for (const id of ids) updated[id] = status;
    for (const id of Object.keys(updated).slice(0, Math.max(0, Object.keys(updated).length - 1000))) delete updated[id];
    try { localStorage.setItem(storageKey, JSON.stringify(updated)); }
    catch { return false; }
    setSeen(updated);
    return true;
  }
  return {
    tasks: document.tasks, results, autoEnabled: document.autoEnabled, confirmationRequired: document.confirmationRequired, failed,
    unread: results.filter(row => row.unread).length,
    refresh: () => dispatch({ type: 'read' }),
    save: (draft: ScheduleDraft) => dispatch({ type: 'save', draft }),
    setEnabled: (id: string, enabled: boolean) => dispatch({ type: 'enable', id, enabled }),
    remove: (id: string) => dispatch({ type: 'remove', id }),
    runNow: (id: string) => dispatch({ type: 'run', id }),
    setAutoEnabled: (enabled: boolean) => dispatch({ type: 'auto', enabled }),
    markRead: (id?: string) => mark(id ? [id] : results.filter(row => row.unread).map(row => row.id), 'read'),
    removeResult: (id: string) => mark([id], 'dismissed'),
  };
}

export type ScheduleController = ReturnType<typeof useSchedules>;
