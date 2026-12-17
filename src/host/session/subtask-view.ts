import { randomUUID } from 'node:crypto';

import type { Context } from '@deepseek-ai/cordis';
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent';
import { type Session, type SessionEvent, type SessionHeader, type SessionLogOffset, SessionId } from '@deepseek-ai/dsh-session';
import type { SubagentPromptRequest } from '@deepseek-ai/dsh-subagent';

import { type SessionSubtask, SessionSubtaskStatus, SubtaskAction, type SubtaskControl,
  type SubtaskViewUpdate, type SubtaskWatch, SubtaskWatchAction } from '../../shared/protocol.js';
import { MessageProjection } from './projection.js';

type Open = Extract<SubtaskWatch, { action: typeof SubtaskWatchAction.Open }>;
type Active = {
  request: Open;
  status: SessionSubtaskStatus;
  projection?: MessageProjection;
  session?: Session;
  baseline?: { end: SessionLogOffset; pending: ({ event: SessionEvent } | { frame: AssistantStreamFrame })[] };
  read?: AbortController;
  admission?: AbortController;
  turn?: number;
  frameTimer?: ReturnType<typeof setTimeout>;
};

function belongs(header: SessionHeader, request: Open) {
  return header.origin === 'subagent' && header.id === request.childId && header.parentSession === request.sessionId;
}

type Access = {
  taskFor(parentId: string, childId: string): SessionSubtask | undefined;
  activationFor(childId: SessionId): string | undefined;
  canSend(): boolean;
  continuing(active: boolean): void;
  update(update: SubtaskViewUpdate): void;
};

export function subtaskView(ctx: Context, provider: string, tools: readonly string[], access: Access) {
  let active: Active | undefined;
  let continuation: { id: SessionId; admitting: boolean } | undefined;

  function releaseContinuation() {
    if (!continuation || continuation.admitting || access.activationFor(continuation.id)) return;
    continuation = undefined;
    access.continuing(false);
  }

  function clear() {
    if (!active) return;
    clearTimeout(active.frameTimer);
    active.read?.abort();
    active.admission?.abort();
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
    const activationId = view.status === SessionSubtaskStatus.Running && view.session && !view.baseline
      ? access.activationFor(view.session.id) : undefined;
    access.update({ subtaskWatchId: view.request.watchId, parentId: view.request.sessionId, childId: view.request.childId,
      view: messages === undefined ? undefined : { messages, runId, activationId } });
    if (source === 'error') clear();
    else if (!live && !view.baseline) view.session = undefined;
  }

  async function load(view: Active) {
    view.read?.abort();
    const read = new AbortController();
    view.read = read;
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
      view.session = undefined;
      view.baseline = undefined;
      const stored = await ctx.sessionData.open(id, { mode: 'read', signal: read.signal });
      if (read.signal.aborted) return;
      if (!belongs(stored.header, request)) throw new Error('Invalid delegated session');
      events = await stored.readEvents(stored.inheritedEventCount, stored.persistedEventCount);
    }
    if (read.signal.aborted) return;
    view.read = undefined;
    view.turn = undefined;
    view.projection = new MessageProjection(id, provider, tools, [], request.sessionId);
    for (const event of events) append(view, event);
    for (const item of view.baseline?.pending ?? []) {
      if ('event' in item) append(view, item.event);
      else view.projection.frame(item.frame);
    }
    view.baseline = undefined;
    publish(view);
  }

  function loadCurrent(view: Active) {
    const loading = load(view);
    const read = view.read;
    void loading.catch(() => {
      if (!read?.signal.aborted) publish(view, 'error');
    });
  }

  return {
    watch(request: SubtaskWatch) {
      if (request.action === SubtaskWatchAction.Close) {
        if (active?.request.watchId === request.watchId && active.request.sessionId === request.sessionId) clear();
        return true;
      }
      const task = access.taskFor(request.sessionId, request.childId);
      if (!task) return false;
      clear();
      const view: Active = { request, status: task.status };
      active = view;
      loadCurrent(view);
      return true;
    },
    async control(input: SubtaskControl) {
      const view = active;
      const subagents = ctx.get('subagents');
      if (!view?.projection || !subagents || input.sessionId !== view.request.sessionId ||
          input.watchId !== view.request.watchId || input.childId !== view.request.childId) return false;
      const task = access.taskFor(input.sessionId, input.childId);
      if (!task?.continuable) return false;
      const id = SessionId(input.childId);
      if (input.action === SubtaskAction.Stop) {
        if (access.activationFor(id) !== input.activationId) return false;
        subagents.interruptByUser(id);
        return true;
      }
      if (continuation || !access.canSend() || access.activationFor(id)) return false;
      const admission = new AbortController();
      view.admission = admission;
      continuation = { id, admitting: true };
      access.continuing(true);
      try {
        await subagents.prompt({
          requestId: randomUUID() as SubagentPromptRequest['requestId'],
          childSessionId: id, delivery: 'queue', content: [{ type: 'text', text: input.text }],
        }, admission.signal);
        return true;
      } finally {
        view.admission = undefined;
        continuation.admitting = false;
        releaseContinuation();
      }
    },
    clear,
    releaseContinuation,
    sync() {
      const view = active;
      if (!view) return;
      const task = access.taskFor(view.request.sessionId, view.request.childId);
      if (!task) clear();
      else if (task.status !== view.status) {
        view.status = task.status;
        if (task.status === SessionSubtaskStatus.Running && ctx.sessions.get(SessionId(task.id)) !== view.session) loadCurrent(view);
        else if (view.projection) publish(view);
      }
    },
    event(session: Session, event: SessionEvent) {
      if (!active || active.session !== session) return;
      if (active.baseline) {
        if (event.seq >= active.baseline.end) active.baseline.pending.push({ event });
      } else if (append(active, event)) {
        // Harness commits assistant/message just before ending its transient attempt.
        publish(active, event.type === 'assistant/message' ? 'committed' : 'stream');
      }
    },
    frame(session: Session, frame: AssistantStreamFrame) {
      const view = active;
      if (!view || view.session !== session) return;
      if (view.baseline) {
        view.baseline.pending.push({ frame });
        return;
      }
      const change = view.projection?.frame(frame);
      if (change === 'reset') publish(view);
      else if (change === 'changed' && view.frameTimer === undefined) view.frameTimer = setTimeout(() => publish(view), 32);
    },
  };
}
