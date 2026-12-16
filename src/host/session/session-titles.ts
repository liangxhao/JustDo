import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import { foldSessionTitle } from '@deepseek-ai/dsh-session-title';

export const maxSessionTitleBytes = 80;

export function liveSessionTitle(ctx: Context, id: string) {
  const session = ctx.sessions.get(SessionId(id));
  return session ? ctx.sessionTitle.get(session)?.title ?? '' : undefined;
}

export async function readStoredTitle(ctx: Context, id: string, signal?: AbortSignal) {
  const options = signal && { signal };
  await using reader = await ctx.sessionPersistence.open(SessionId(id), 'read', options);
  return foldSessionTitle((await reader.read(undefined, undefined, options)).events)?.title ?? '';
}

export async function renameStoredSession(ctx: Context, id: SessionId, title: string) {
  const data = await ctx.sessionData.open(id, { mode: 'write' });
  try {
    const session = ctx.sessions.prepare(data, { mode: 'restore' });
    await data.flush();
    const detach = ctx.sessions.enter(session);
    try {
      ctx.sessions.announce(session);
      ctx.sessionTitle.rename(session, title);
      if (!await ctx.sessions.flush(session)) throw new Error('Could not save the conversation title');
    } finally {
      detach();
    }
  } finally {
    await data.close();
  }
}
