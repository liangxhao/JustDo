import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export const Delivery = { Sent: 'sent', Skipped: 'skipped', Unknown: 'unknown' } as const;
export type Delivery = typeof Delivery[keyof typeof Delivery];

export type ScheduleRule =
  | { kind: 'once' | 'daily' | 'weekdays' | 'weekly' | 'monthly' }
  | { kind: 'interval'; minutes: number };

export interface Schedule {
  id: string;
  sessionId: string;
  sessionTitle: string;
  name: string;
  text: string;
  startsAt: number;
  at: number;
  rule: ScheduleRule;
  enabled: boolean;
}

export interface ScheduleDraft {
  id?: string;
  sessionId?: string;
  sessionTitle?: string;
  name: string;
  text: string;
  at: number;
  rule: ScheduleRule;
  enabled?: boolean;
}

export interface ScheduleResult {
  id: string;
  taskId: string;
  sessionId: string;
  sessionTitle: string;
  name: string;
  at: number;
  status: Delivery;
  unread: boolean;
  trigger: 'schedule' | 'manual';
}

interface ScheduleDocument {
  autoEnabled: boolean;
  tasks: Schedule[];
  results: ScheduleResult[];
}

interface LegacySchedule {
  id: string;
  text: string;
  at: number;
  daily: boolean;
  last?: { at: number; status: Delivery; unread: boolean };
}

const storageKey = 'schedule-center';
const legacyPrefix = 'schedules.';
const receiptLimit = 300;
const minute = 60_000;
const sendWindow = 5000;
export const maxScheduleName = 120;
export const maxScheduleText = 16_384;
export const maxScheduleInterval = 525_600;

const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && Number.isFinite(new Date(value).getTime());

const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const validDelivery = (value: unknown): value is Delivery => Object.values(Delivery).some(status => status === value);

function validRule(rule: ScheduleRule | undefined): boolean {
  if (!rule) return false;
  switch (rule.kind) {
    case 'once':
    case 'daily':
    case 'weekdays':
    case 'weekly':
    case 'monthly': return true;
    case 'interval': return Number.isInteger(rule.minutes) && rule.minutes > 0 && rule.minutes <= maxScheduleInterval;
    default: return false;
  }
}

function unique(rows: Array<{ id: string }>) {
  return new Set(rows.map(row => row.id)).size === rows.length;
}

function validDocument(value: ScheduleDocument) {
  return !!value && typeof value.autoEnabled === 'boolean' && Array.isArray(value.tasks) && Array.isArray(value.results) &&
    value.tasks.every(task => !!task && nonempty(task.id) && nonempty(task.sessionId) &&
      typeof task.sessionTitle === 'string' && nonempty(task.name) && nonempty(task.text) &&
      timestamp(task.at) && timestamp(task.startsAt) && task.at >= task.startsAt &&
      validRule(task.rule) && typeof task.enabled === 'boolean') &&
    value.results.every(result => !!result && nonempty(result.id) && nonempty(result.taskId) &&
      nonempty(result.sessionId) && typeof result.sessionTitle === 'string' && nonempty(result.name) &&
      timestamp(result.at) && validDelivery(result.status) && typeof result.unread === 'boolean' &&
      (result.trigger === 'schedule' || result.trigger === 'manual')) &&
    unique(value.tasks) && unique(value.results);
}

function readLegacy(storage: Storage): ScheduleDocument {
  const tasks: Schedule[] = [];
  const results: ScheduleResult[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(legacyPrefix)) continue;
    const sessionId = key.slice(legacyPrefix.length);
    if (!sessionId) continue;
    const rows: LegacySchedule[] = JSON.parse(storage.getItem(key) ?? '[]');
    if (!Array.isArray(rows) || !rows.every(row => !!row && nonempty(row.id) && nonempty(row.text) &&
        timestamp(row.at) && typeof row.daily === 'boolean' && (row.last === undefined ||
        (!!row.last && timestamp(row.last.at) && validDelivery(row.last.status) && typeof row.last.unread === 'boolean'))) ||
        !unique(rows)) throw new Error('Invalid schedule');

    for (const row of rows) {
      const id = JSON.stringify([sessionId, row.id]);
      const name = row.text.trim().split(/\r?\n/)[0].trim().slice(0, maxScheduleName);
      const last = row.last;
      // Retain the old next occurrence as the recurrence anchor.
      const task: Schedule = {
        id, name, sessionId, sessionTitle: '', text: row.text, startsAt: row.at, at: row.at,
        rule: { kind: row.daily ? 'daily' : 'once' }, enabled: row.daily || !last,
      };
      tasks.push(task);
      if (last) results.push({ ...receipt(task, last.at, 'schedule', last.status), id, unread: last.unread });
    }
  }
  return { autoEnabled: true, tasks, results: recent(results) };
}

function load() {
  const openedAt = Date.now();
  try {
    const value = localStorage.getItem(storageKey);
    const saved: ScheduleDocument = value === null ? readLegacy(localStorage) : JSON.parse(value);
    if (!validDocument(saved)) throw new Error('Invalid schedule');
    return { openedAt, saved, failed: false };
  } catch {
    return { openedAt, saved: { autoEnabled: true, tasks: [], results: [] } as ScheduleDocument, failed: true };
  }
}

// Recurring calendar rules keep the original local wall time. A fixed interval
// follows elapsed time, even across a daylight saving transition.
function nextOccurrence(startsAt: number, rule: ScheduleRule, after: number): number | undefined {
  if (rule.kind === 'once') return startsAt > after ? startsAt : undefined;
  if (rule.kind === 'interval') {
    const step = rule.minutes * minute;
    const next = startsAt + Math.max(0, Math.floor((after - startsAt) / step) + 1) * step;
    return timestamp(next) ? next : undefined;
  }

  const anchor = new Date(startsAt);
  const base = new Date(Math.max(after, startsAt));
  const limit = rule.kind === 'monthly' ? 12 : 7;
  for (let offset = 0; offset <= limit; offset++) {
    const next = new Date(base);
    if (rule.kind === 'monthly') {
      next.setDate(1);
      next.setMonth(next.getMonth() + offset);
      const month = next.getMonth();
      next.setDate(anchor.getDate());
      if (next.getMonth() !== month) continue;
    } else {
      next.setDate(next.getDate() + offset);
      if (rule.kind === 'weekly' && next.getDay() !== anchor.getDay()) continue;
      if (rule.kind === 'weekdays' && (next.getDay() === 0 || next.getDay() === 6)) continue;
    }
    next.setHours(anchor.getHours(), anchor.getMinutes(), anchor.getSeconds(), anchor.getMilliseconds());
    const at = next.getTime();
    if (timestamp(at) && at > after && at >= startsAt) return at;
  }
}

function receipt(task: Schedule, at: number, trigger: ScheduleResult['trigger'], status: Delivery): ScheduleResult {
  return {
    id: crypto.randomUUID(), taskId: task.id, sessionId: task.sessionId, sessionTitle: task.sessionTitle,
    name: task.name, at, status, unread: true, trigger,
  };
}

function recent(results: ScheduleResult[]) {
  return results.toSorted((a, b) => b.at - a.at).slice(0, receiptLimit);
}

interface ScheduleOptions {
  sessionId: string;
  sessionTitle: string;
  ready: boolean;
  onRun(text: string, sessionId: string): Promise<boolean>;
}

export function useSchedules(options: ScheduleOptions) {
  const [initial] = useState(load);
  const [document, setDocument] = useState(initial.saved);
  const [failed, setFailed] = useState(initial.failed);
  const unableToSave = useRef(initial.failed);
  const active = useRef(false);
  const latest = useRef({ options, document });
  const inFlight = useRef(false);
  const admittedAfter = useRef(initial.openedAt);

  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useLayoutEffect(() => { latest.current.options = options; }, [options]);

  const persist = useCallback((value: ScheduleDocument) => {
    if (!active.current || unableToSave.current) return false;
    try {
      localStorage.setItem(storageKey, JSON.stringify(value));
      latest.current.document = value;
      setDocument(value);
      return true;
    } catch {
      unableToSave.current = true;
      setFailed(true);
      return false;
    }
  }, []);

  const dispatch = useCallback(async (task: Schedule, id: string) => {
    inFlight.current = true;
    try {
      const options = latest.current.options;
      const accepted = options.ready && options.sessionId === task.sessionId && await options.onRun(task.text, task.sessionId);
      const current = latest.current.document;
      if (current.results.some(row => row.id === id)) {
        persist({ ...current, results: current.results.map(row => row.id === id
          ? { ...row, status: accepted ? Delivery.Sent : Delivery.Skipped } : row) });
      }
      return accepted;
    } catch {
      // An uncertain send has consumed its slot. Preserve the receipt and never retry it.
      return false;
    } finally {
      inFlight.current = false;
    }
  }, [persist]);

  useLayoutEffect(() => {
    if (failed || !document.autoEnabled || !document.tasks.some(task => task.enabled)) return;
    let timer: number;
    function tick() {
      const current = latest.current;
      if (!current.document.autoEnabled) return;
      const now = Date.now();
      const due = current.document.tasks.filter(task => task.enabled && task.at <= now);
      if (!due.length) {
        const next = current.document.tasks.reduce((at, task) => task.enabled ? Math.min(at, task.at) : at, Infinity);
        if (Number.isFinite(next)) timer = window.setTimeout(tick, Math.min(next - now, minute));
        return;
      }

      const { sessionId, ready } = current.options;
      const nextSend = ready && !inFlight.current ? due.toSorted((a, b) => a.at - b.at).find(task =>
        task.sessionId === sessionId && task.at > admittedAfter.current && now - task.at < sendWindow) : undefined;
      const attempts = due.map(task => receipt(task.sessionId === sessionId
        ? { ...task, sessionTitle: current.options.sessionTitle } : task, task.at, 'schedule',
        task === nextSend ? Delivery.Unknown : Delivery.Skipped));
      const passed = new Set(due.map(task => task.id));
      const tasks = current.document.tasks.map(task => {
        if (!passed.has(task.id)) return task;
        const at = nextOccurrence(task.startsAt, task.rule, now);
        return at === undefined ? { ...task, enabled: false } : { ...task, at };
      });

      // Commit every elapsed slot before making an IPC request.
      if (!persist({ ...current.document, tasks, results: recent([...attempts, ...current.document.results]) }) || !nextSend) return;
      const attempt = attempts[due.indexOf(nextSend)];
      void dispatch(nextSend, attempt.id);
    }
    tick();
    return () => window.clearTimeout(timer);
  }, [document.tasks, document.autoEnabled, failed, dispatch, persist]);

  function save(draft: ScheduleDraft) {
    const { document: current, options: context } = latest.current;
    const previous = current.tasks.find(task => task.id === draft.id);
    if ((draft.id && !previous) || (!previous && (!context.sessionId || (draft.sessionId && draft.sessionId !== context.sessionId))))
      return false;
    const name = draft.name.trim();
    const text = draft.text.trim();
    if (!name || name.length > maxScheduleName || !text || (text.length > maxScheduleText && text !== previous?.text.trim()) ||
        (draft.enabled !== undefined && typeof draft.enabled !== 'boolean') ||
        !timestamp(draft.at) || !validRule(draft.rule)) return false;
    const now = Date.now();
    const sameTime = !!previous && draft.at === previous.at && draft.rule.kind === previous.rule.kind &&
      (draft.rule.kind !== 'interval' || (previous.rule.kind === 'interval' && draft.rule.minutes === previous.rule.minutes));
    if (!sameTime && draft.at <= now) return false;
    // Preserve the recurrence anchor and next slot when editing only the task's display or message.
    const startsAt = sameTime ? previous.startsAt : draft.at;
    const enabled = draft.enabled ?? previous?.enabled ?? true;
    let at = sameTime ? previous.at : nextOccurrence(startsAt, draft.rule, draft.at - 1);
    if (sameTime && enabled && !previous.enabled && previous.at <= now) at = nextOccurrence(startsAt, draft.rule, now);
    if (at === undefined) return false;
    const task: Schedule = {
      id: previous?.id ?? crypto.randomUUID(),
      sessionId: previous?.sessionId ?? context.sessionId,
      sessionTitle: previous && previous.sessionId !== context.sessionId ? previous.sessionTitle : context.sessionTitle,
      name, text, startsAt, at, rule: draft.rule, enabled,
    };
    const tasks = previous ? current.tasks.map(item => item.id === previous.id ? task : item) : [...current.tasks, task];
    return persist({ ...current, tasks });
  }

  function setEnabled(id: string, enabled: boolean) {
    const current = latest.current.document;
    const task = current.tasks.find(item => item.id === id);
    if (!task || enabled === task.enabled) return false;
    const now = Date.now();
    const at = enabled && task.at <= now ? nextOccurrence(task.startsAt, task.rule, now) : task.at;
    if (at === undefined) return false;
    return persist({ ...current, tasks: current.tasks.map(item => item === task ? { ...item, at, enabled } : item) });
  }

  function remove(id: string) {
    const current = latest.current.document;
    return persist({ ...current, tasks: current.tasks.filter(task => task.id !== id) });
  }

  async function runNow(id: string): Promise<boolean> {
    const { document: current, options: context } = latest.current;
    const task = current.tasks.find(item => item.id === id);
    if (!task || !context.ready || task.sessionId !== context.sessionId || inFlight.current) return false;
    const attempt = receipt({ ...task, sessionTitle: context.sessionTitle }, Date.now(), 'manual', Delivery.Unknown);
    if (!persist({ ...current, results: recent([attempt, ...current.results]) })) return false;
    return dispatch(task, attempt.id);
  }

  function markRead(id?: string) {
    const current = latest.current.document;
    if (!current.results.some(row => row.unread && (!id || row.id === id))) return true;
    return persist({ ...current, results: current.results.map(row =>
      row.unread && (!id || row.id === id) ? { ...row, unread: false } : row) });
  }

  function removeResult(id: string) {
    const current = latest.current.document;
    return persist({ ...current, results: current.results.filter(row => row.id !== id) });
  }

  function setAutoEnabled(enabled: boolean) {
    const current = latest.current.document;
    if (enabled === current.autoEnabled) return true;
    if (enabled) admittedAfter.current = Date.now();
    return persist({ ...current, autoEnabled: enabled });
  }

  function refresh() {
    const next = load();
    if (!next.failed) {
      const current = latest.current.document;
      if (unableToSave.current || (next.saved.autoEnabled && !current.autoEnabled)) admittedAfter.current = next.openedAt;
      latest.current.document = next.saved;
      setDocument(next.saved);
    }
    unableToSave.current = next.failed;
    setFailed(next.failed);
    return !next.failed;
  }

  return {
    tasks: document.tasks, results: document.results, autoEnabled: document.autoEnabled, failed,
    unread: document.results.filter(row => row.unread).length,
    save, setEnabled, remove, runNow, markRead, removeResult, setAutoEnabled, refresh,
  };
}

export type ScheduleController = ReturnType<typeof useSchedules>;
