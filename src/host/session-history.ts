import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';

import type { MessageHistoryAction, SessionMatch, SessionView } from '../protocol.js';
import { project } from './projection.js';
import { historyPoints } from './history-points.js';

type Entry = { id: string; title: string };
type Rows = SessionView['messages'];

export async function storedMessages(ctx: Context, id: string) {
  const source = await ctx.sessionData.open(SessionId(id), { mode: 'read' });
  return project(id, await source.readEvents(undefined, source.persistedEventCount));
}

export async function forkData(ctx: Context, parent: string, child: string, action?: MessageHistoryAction) {
  const source = await ctx.sessionData.open(SessionId(parent), { mode: 'read' });
  const events = await source.readEvents();
  let at = events.at(-1)?.seq;
  // A fork inherits durable inbox splices too. Never let an unclaimed input
  // become a new request just because someone copied its conversation.
  let queued = 0;
  for (const event of events) {
    if (event.type === 'agent/inbox/spliced') queued += event.data.inserted.length - (event.data.removedCount ?? 0);
  }
  if (queued || source.persistedEventCount !== source.seq) throw new Error('Unsettled conversation');
  if (action) {
    const points = historyPoints(events);
    if (action.type === 'edit') {
      if (points?.edit?.messageId !== action.messageId) throw new Error('Message is not editable');
      at = points.edit.at;
    } else {
      at = points?.replies.get(action.messageId);
      if (at === undefined) throw new Error('Reply is not forkable');
    }
  }
  if (at === undefined) return; // An empty prefix has no inclusive fork point.
  return source.fork(SessionId(child), { at, meta: { parentSession: source.header.id } });
}

function snippet(value: string, query: string) {
  const text = value.replace(/\s+/g, ' ').trim();
  const index = text.toLowerCase().indexOf(query);
  if (index < 0) return;
  const from = Math.max(0, index - 36);
  const to = from + 140;
  return (from ? '…' : '') + text.slice(from, to) + (to < text.length ? '…' : '');
}

export async function searchSessions(entries: Entry[], query: string, read: (id: string) => Promise<Rows>,
  current: () => boolean): Promise<SessionMatch[]> {
  const key = query.trim().replace(/\s+/g, ' ').toLowerCase();
  const matches: SessionMatch[] = [];
  if (!key) return matches;
  for (const { id, title } of entries) {
    if (!current()) return [];
    const titleMatch = snippet(title, key) !== undefined;
    let hit: SessionMatch | undefined;
    const messages = await read(id);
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

// Keep untrusted message text literal, even if a tool returned HTML, a
// remote image or a Markdown closing fence.
function block(text: string) {
  let fence = '~~~';
  for (const [run] of text.matchAll(/~{3,}/g)) {
    if (run.length >= fence.length) fence = run + '~';
  }
  return fence + '\n' + text + '\n' + fence;
}

export function exportMarkdown(entry: Entry, rows: Rows, language: 'zh' | 'en') {
  const zh = language === 'zh';
  const labels = zh ? { user: '用户', assistant: '助手', thinking: '思考', tool: '工具' } :
    { user: 'User', assistant: 'Assistant', thinking: 'Thinking', tool: 'Tool' };
  const title = entry.title || (zh ? '新对话' : 'New chat');
  const heading = title.replace(/\s+/g, ' ').replace(/[\\<>[\]*_!~]/g, '\\$&');
  const sections = ['# ' + heading];
  for (const row of rows) {
    const date = row.timestamp === undefined ? '' : ' · ' + new Date(row.timestamp).toISOString();
    sections.push('## ' + labels[row.role] + date);
    if (row.role === 'tool') {
      sections.push(block([row.toolName, row.phase, row.args].filter(Boolean).join('\n')));
    }
    if (row.text) sections.push(block(row.text));
    if (row.attachments?.length) {
      sections.push(zh ? '附件' : 'Attachments', block(row.attachments.map(file => file.name).join('\n')));
    }
  }
  return { title, markdown: sections.join('\n\n') + '\n' };
}
