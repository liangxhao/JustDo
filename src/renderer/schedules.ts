export const Delivery = { Sent: 'sent', Skipped: 'skipped', Unknown: 'unknown' } as const;
export type Delivery = typeof Delivery[keyof typeof Delivery];

export interface Schedule {
  id: string;
  text: string;
  at: number;
  daily: boolean;
  last?: { at: number; status: Delivery; unread: boolean };
}

export function loadSchedules(key: string): Schedule[] {
  const value = localStorage.getItem(key);
  if (value === null) return [];
  const rows: Schedule[] = JSON.parse(value);
  const timestamp = (value: number) => Number.isSafeInteger(value) && Number.isFinite(new Date(value).getTime());
  if (!Array.isArray(rows) || rows.some(task =>
    !task || !task.id || typeof task.id !== 'string' || typeof task.text !== 'string' || !task.text.trim() ||
    !timestamp(task.at) || typeof task.daily !== 'boolean' ||
    (task.last !== undefined && (!task.last || !timestamp(task.last.at) ||
      !Object.values(Delivery).includes(task.last.status) || typeof task.last.unread !== 'boolean'))) ||
    new Set(rows.map(task => task.id)).size !== rows.length) throw new Error('Invalid schedule');
  return rows;
}

export function pending(task: Schedule) {
  return task.daily || !task.last;
}

// Advance in local calendar time, skipping all missed days even after a long shutdown.
function nextDay(at: number, now: number) {
  const next = new Date(now);
  const previous = new Date(at);
  next.setHours(previous.getHours(), previous.getMinutes(), previous.getSeconds(), 0);
  if (next.getTime() <= now) next.setDate(next.getDate() + 1);
  return next.getTime();
}

// One foreground conversation can accept at most one turn. Consume all due slots
// before IPC. A renderer restart must never replay an uncertain submission.
export function advance(tasks: Schedule[], now: number, openedAt: number, ready: boolean) {
  let send: Schedule | undefined;
  const rows = tasks.map(task => {
    if (!pending(task) || task.at > now) return task;
    if (ready && !send && task.at > openedAt && now - task.at < 5000) send = task;
    return {
      ...task,
      at: task.daily ? nextDay(task.at, now) : task.at,
      last: { at: task.at, status: send === task ? Delivery.Unknown : Delivery.Skipped, unread: true },
    };
  });
  return { rows, send };
}
