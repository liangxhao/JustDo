import type { Context } from '@deepseek-ai/cordis';
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent';
import { type Session, type SessionEvent, type SessionHeader, type SessionLogOffset, SessionId } from '@deepseek-ai/dsh-session';

import { SessionSubtaskStatus, type SubtaskViewUpdate, type SubtaskWatch, SubtaskWatchAction } from '../../shared/protocol.js';
import { MessageProjection } from './projection.js';

type Open = Extract<SubtaskWatch, { action: typeof SubtaskWatchAction.Open }>;
type Active = {
  request: Open;
  status: SessionSubtaskStatus;
  projection?: MessageProjection;
  session?: Session;
  baseline?: { end: SessionLogOffset; pending: SessionEvent[] };
  read?: AbortController;
  turn?: number;
  frameTimer?: ReturnType<typeof setTimeout>;
};

function belongs(header: SessionHeader, request: Open) {
  return header.origin === 'subagent' && header.id === request.childId && header.parentSession === request.sessionId;
}

export function subtaskView(ctx: Context, provider: string, tools: readonly string[],
  statusFor: (parentId: string, childId: string) => SessionSubtaskStatus | undefined, send: (update: SubtaskViewUpdate) => void) {
  let active: Active | undefined;

  function clear() {
    if (!active) return;
    clearTimeout(active.frameTimer);
    active.read?.abort();
    active = undefined;
  }

  function append(view: Active, event: SessionEvent) {
    if (event.type === 'turn/start') {
      view.turn = event.data.turn;
      return true;
    }
    if (event.type === 'turn/end' && view.turn === event.data.turn) {
      view.turn = undefined;
      return true;
    }
    return view.projection?.append(event);
  }

  function publish(view: Active, source: 'stream' | 'committed' | 'error' = 'stream') {
    if (view !== active) return;
    clearTimeout(view.frameTimer);
    view.frameTimer = undefined;
    const live = view.status === SessionSubtaskStatus.Running || view.status === SessionSubtaskStatus.Pending;
    const projection = source === 'error' ? undefined : view.projection;
    const messages = live ? (source === 'stream' ? projection?.streamingSnapshot() : undefined) ?? projection?.snapshot() : projection?.finish();
    const runId = live && view.turn !== undefined ? messages?.findLast(row => row.role === 'user')?.id : undefined;
    send({ subtaskWatchId: view.request.watchId, parentId: view.request.sessionId, childId: view.request.childId,
      view: messages === undefined ? undefined : { messages, runId } });
    if (source === 'error' || !live) clear();
  }

  async function load(view: Active) {
    const { request } = view;
    const id = SessionId(request.childId);
    const session = ctx.sessions.get(id);
    let events: readonly SessionEvent[];
    if (session) {
      if (!belongs(session.header, request)) throw new Error('Invalid delegated session');
      view.session = session;
      view.baseline = { end: session.seq, pending: [] };
      events = await session.readEvents(session.inheritedEventCount, view.baseline.end);
    } else {
      view.read = new AbortController();
      const stored = await ctx.sessionData.open(id, { mode: 'read', signal: view.read.signal });
      if (view !== active) return;
      if (!belongs(stored.header, request)) throw new Error('Invalid delegated session');
      events = await stored.readEvents(stored.inheritedEventCount, stored.persistedEventCount);
      view.read = undefined;
    }
    if (view !== active) return;
    view.projection = new MessageProjection(id, provider, tools, [], request.sessionId);
    for (const event of events) append(view, event);
    for (const event of view.baseline?.pending ?? []) append(view, event);
    view.baseline = undefined;
    publish(view);
  }

  return {
    watch(request: SubtaskWatch) {
      if (request.action === SubtaskWatchAction.Close) {
        if (active?.request.watchId === request.watchId && active.request.sessionId === request.sessionId) clear();
        return true;
      }
      const status = statusFor(request.sessionId, request.childId);
      if (status === undefined) return false;
      clear();
      const view: Active = { request, status };
      active = view;
      void load(view).catch(() => publish(view, 'error'));
      return true;
    },
    clear,
    sync() {
      const view = active;
      if (!view) return;
      const status = statusFor(view.request.sessionId, view.request.childId);
      if (status === undefined) clear();
      else if (status !== view.status) {
        view.status = status;
        if (view.projection) publish(view);
      }
    },
    event(session: Session, event: SessionEvent) {
      if (!active || active.session !== session) return;
      if (active.baseline) {
        if (event.seq >= active.baseline.end) active.baseline.pending.push(event);
      } else if (append(active, event)) {
        // Harness commits assistant/message just before ending its transient attempt.
        publish(active, event.type === 'assistant/message' ? 'committed' : 'stream');
      }
    },
    frame(session: Session, frame: AssistantStreamFrame) {
      const view = active;
      if (!view || view.session !== session) return;
      const change = view.projection?.frame(frame);
      if (change === 'reset') publish(view);
      else if (change === 'changed' && view.frameTimer === undefined) view.frameTimer = setTimeout(() => publish(view), 32);
    },
  };
}
