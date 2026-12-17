import type { Context } from '@deepseek-ai/cordis';
import { type SessionEvent, SessionId } from '@deepseek-ai/dsh-session';
import { foldSessionTitle } from '@deepseek-ai/dsh-session-title';

import type { SessionMatch, SessionView } from '../../shared/protocol.js';
import { project } from './projection.js';
import { historyPoints } from './history-points.js';

type Conversation = { title: string; messages: SessionView['messages'] };

export async function storedConversation(ctx: Context, id: string): Promise<Conversation> {
  const source = await ctx.sessionData.open(SessionId(id), { mode: 'read' });
  const events = await source.readEvents(undefined, source.persistedEventCount);
  return { title: foldSessionTitle(events)?.title ?? '', messages: project(id, events, [], { includeArgumentDetails: false }) };
}

export async function forkData(ctx: Context, parent: string, child: SessionId, messageId?: string) {
  const source = await ctx.sessionData.open(SessionId(parent), { mode: 'read' });
  const events = await source.readEvents(undefined, source.persistedEventCount);
  const at = messageId === undefined ? copyBoundary(events) : historyPoints(events)?.replies.get(messageId);
  if (messageId !== undefined && at === undefined) throw new Error('Reply is not forkable');
  const { id: parentSession, agentPreset, cwd } = source.header;
  const meta = { parentSession, agentPreset };
  const data = at === undefined ? await ctx.sessionData.create(child, { ...meta, cwd }) : await source.fork(child, { at, meta });
  return { data, sourceTitle: foldSessionTitle(events)?.title };
}

function copyBoundary(events: readonly SessionEvent[]) {
  // Native forks close open steps in the child, but preserve pending inbox items.
  let queued = 0;
  let at: SessionEvent['seq'] | undefined;
  for (const event of events) {
    if (event.type === 'agent/inbox/spliced') queued += event.data.inserted.length - (event.data.removedCount ?? 0);
    if (!queued) at = event.seq;
  }
  return at;
}

function snippet(value: string, query: string) {
  const text = value.replace(/\s+/g, ' ').trim();
  const index = text.toLowerCase().indexOf(query);
  if (index < 0) return;
  const from = Math.max(0, index - 36);
  const to = from + 140;
  return (from ? '…' : '') + text.slice(from, to) + (to < text.length ? '…' : '');
}

export async function searchSessions(entries: readonly { id: string }[], query: string, read: (id: string) => Promise<Conversation>,
  current: () => boolean): Promise<SessionMatch[]> {
  const key = query.trim().replace(/\s+/g, ' ').toLowerCase();
  const matches: SessionMatch[] = [];
  if (!key) return matches;
  for (const { id } of entries) {
    if (!current()) return [];
    const { messages, title } = await read(id);
    const titleMatch = snippet(title, key) !== undefined;
    let hit: SessionMatch | undefined;
    for (const row of messages) {
      const fields = [row.text, row.toolName, row.args, ...(row.attachments?.map(file => file.name) ?? [])];
      const match = fields.map(field => field && snippet(field, key)).find(Boolean);
      if (match) {
        hit = { id, snippet: match, messageId: row.id };
        break;
      }
    }
    if (hit) matches.push(hit);
    else if (titleMatch) matches.push({ id, snippet: '' });
  }
  return matches;
}
