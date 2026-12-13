import type { SessionEvent } from '@deepseek-ai/dsh-session';

// Account for the exact native inbox occurrences owned by this run. Requeued
// claims are allowed only for the same known identity and must leave the inbox.
export function accountedGuidance(events: readonly SessionEvent[], root: string, guides: readonly string[], completed: boolean) {
  const expected = new Set([root, ...guides]);
  const inserted = new Set<string>();
  const visible = new Set<string>();
  const cancelled = new Set<string>();
  const queues: Record<'next-turn' | 'next-step', string[]> = { 'next-turn': [], 'next-step': [] };
  for (const event of events) {
    if (event.type === 'agent/inbox/spliced') {
      const { start, removedCount = 0, inserted: inputs, target, outcome } = event.data;
      const queue = queues[target];
      if (start < 0 || start + removedCount > queue.length) return false;
      const dropped = queue.splice(start, removedCount);
      if (outcome === 'canceled') {
        for (const id of dropped) cancelled.add(id);
      }
      for (const { id, source } of inputs) {
        if (source.kind !== 'user' || !expected.has(id) || cancelled.has(id) || visible.has(id) ||
            queues['next-turn'].includes(id) || queues['next-step'].includes(id)) return false;
        if (!inserted.has(id) && target !== (id === root ? 'next-turn' : 'next-step')) return false;
        inserted.add(id);
      }
      queue.splice(start, 0, ...inputs.map(input => input.id));
    } else if (event.type === 'user/message' && event.data.source.kind === 'user') {
      const { id } = event.data;
      if (!inserted.has(id) || visible.has(id) || cancelled.has(id) || queues['next-turn'].includes(id) ||
          queues['next-step'].includes(id) || (!visible.has(root) && id !== root)) return false;
      visible.add(id);
    }
  }
  return !queues['next-turn'].length && !queues['next-step'].length && visible.has(root) &&
    guides.every(id => visible.has(id) || (!completed && cancelled.has(id)));
}
