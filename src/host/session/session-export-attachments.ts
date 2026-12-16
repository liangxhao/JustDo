import type { Context } from '@deepseek-ai/cordis';
import { type SessionEvent, SessionId } from '@deepseek-ai/dsh-session';

import { attachmentReferences, browserScreenshot, preview, previewImage } from './attachments.js';
import type { ExportAttachmentResolver } from './session-export.js';

async function readAttachmentEvents(ctx: Context, sessionId: string) {
  const id = SessionId(sessionId);
  const signal = AbortSignal.timeout(4000);
  const size = (await ctx.sessionPersistence.stat(id, { signal }))?.sizeBytes;
  if (size === undefined || size > 32 * 1024 * 1024) return;
  const reader = await ctx.sessionPersistence.open(id, 'read', { signal });
  try {
    const { events } = await reader.read(undefined, 80_001, { signal });
    if (events.length > 80_000) return;
    const users = new Map<string, SessionEvent<'user/message'> | undefined>();
    const eventsBySeq = new Map<number, SessionEvent>();
    for (const event of events) {
      eventsBySeq.set(event.seq, event);
      if (event.type === 'user/message' && event.surfaceOp === 'append') {
        users.set(event.data.id, users.has(event.data.id) ? undefined : event);
      }
    }
    return { users, eventsBySeq };
  } finally {
    await reader.close();
  }
}

export function sessionExportAttachments(ctx: Context, sessionId: string, current: () => boolean): ExportAttachmentResolver {
  // Open the authorized session only once, and only if its exported rows need attachments.
  let stored: ReturnType<typeof readAttachmentEvents> | undefined;
  return async (messageId, index) => {
    if (!current()) return;
    const source = await (stored ??= readAttachmentEvents(ctx, sessionId));
    if (!source || !current()) return;
    if (typeof messageId === 'string') {
      const message = source.users.get(messageId);
      if (!message) return;
      const result = await preview(ctx.attachments, message.data.content, index, attachmentReferences(message.data.source));
      return 'preview' in result ? result.preview : undefined;
    }
    const result = source.eventsBySeq.get(messageId);
    if (index !== 0 || result?.type !== 'tool/result' || result.surfaceOp !== 'append') return;
    const call = result.sourceEventSeqs?.map(seq => source.eventsBySeq.get(seq)).find(event =>
      event?.type === 'tool/call' && event.data.turn === result.data.turn && event.data.step === result.data.step &&
      event.data.callId === result.data.message.toolCallId);
    const screenshot = browserScreenshot(result, call?.type === 'tool/call' ? call : undefined);
    return screenshot && previewImage(ctx.attachments, screenshot.block, screenshot.file);
  };
}
