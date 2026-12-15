import type { Context } from '@deepseek-ai/cordis';
import { type SessionEvent, SessionId } from '@deepseek-ai/dsh-session';
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import type { SubagentRunId } from '@deepseek-ai/dsh-subagent';

import { SessionSubtaskStatus } from '../../shared/protocol.js';

const terminalStatuses = [
  SessionSubtaskStatus.Completed, SessionSubtaskStatus.Stopped, SessionSubtaskStatus.Failed, SessionSubtaskStatus.Unknown,
] as const;
type TerminalSubtaskStatus = typeof terminalStatuses[number];
const settlementEvent = 'plugin:subtasks/settled';

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    [settlementEvent]: { id: SessionId; status: TerminalSubtaskStatus };
  }
}

function terminalSubtaskStatus(reason: string): TerminalSubtaskStatus {
  switch (reason) {
    case 'completed': return SessionSubtaskStatus.Completed;
    case 'aborted': return SessionSubtaskStatus.Stopped;
    case 'error':
    case 'refusal':
    case 'max-tokens': return SessionSubtaskStatus.Failed;
    default: return SessionSubtaskStatus.Unknown;
  }
}

export function trackSubtasks(ctx: Context,
  onStatus: (parentId: SessionId, id: SessionId, status: SessionSubtaskStatus) => void) {
  const active = new Map<SessionId, SubagentRunId>();
  ctx.on('subagent/start', ({ id, parentSessionId, runId }) => {
    active.set(id, runId);
    onStatus(parentSessionId, id, SessionSubtaskStatus.Running);
  }, { global: true });
  ctx.on('subagent/end', ({ id, parentSessionId, runId, stopReason }) => {
    if (active.get(id) !== runId) return;
    active.delete(id);
    const status = terminalSubtaskStatus(stopReason);
    try {
      // Caller-delivered results have no automatic native parent notice.
      // Retain the exact lifecycle terminal without changing model context.
      const parent = ctx.agents.get(parentSessionId);
      if (parent) appendPluginRecord(parent.session, settlementEvent, { id, status });
    } catch {
      console.warn('[Subtasks] Could not record the delegated agent outcome');
    }
    onStatus(parentSessionId, id, status);
  }, { global: true });
  return active;
}

export function readSubtaskStatuses(events: readonly SessionEvent[]) {
  const statuses = new Map<SessionId, TerminalSubtaskStatus>();
  for (const event of events) {
    const record = pluginRecordOf(event);
    if (record?.type !== settlementEvent || !record.data || typeof record.data !== 'object') continue;
    const { id, status } = record.data as { id?: unknown; status?: unknown };
    if (typeof id === 'string' && terminalStatuses.some(allowed => allowed === status))
      statuses.set(SessionId(id), status as TerminalSubtaskStatus);
  }
  return statuses;
}
