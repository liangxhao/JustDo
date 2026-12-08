import { normalizeToolTerminalStatus } from '@shared/openclaw/messageDomain';
import { asToolRecord, readToolResult } from '@shared/openclaw/toolResultDisplay';

import {
  readToolCallId,
  readToolName,
} from '@/libs/openclaw-chat/model/tools/tool-message-adapter';
import { decodeNativeAppReference } from '@/libs/openclaw-chat/pipeline/native-app-reference';

export function projectSessionExportAppReference(
  value: unknown,
  scope: { sessionKey: string; sessionId: string },
) {
  const row = asToolRecord(value);
  if (!row || row.display === false || typeof row.role !== 'string' ||
    !['tool', 'toolresult', 'tool_result', 'function'].includes(row.role.toLowerCase())) return null;
  // A transcript row ID alone can't establish the tool invocation.
  const callId = readToolCallId({ ...row, id: undefined });
  if (!callId) return null;
  const { error } = readToolResult(row, false);
  const outcome = normalizeToolTerminalStatus(row.phase ?? row.status, error.failed);
  if (outcome === 'failed' || outcome === 'cancelled') return null;
  const native = asToolRecord(row.__openclaw);
  const metadata = asToolRecord(row.metadata);
  const runIds = [row.runId, row.run_id, native?.runId, native?.run_id, metadata?.runId, metadata?.run_id]
    .filter((runId): runId is string => typeof runId === 'string' && runId.length > 0);
  if (runIds.some(runId => runId !== runIds[0])) return null;
  const toolName = readToolName(row);
  const reference = decodeNativeAppReference(row, toolName, callId, runIds[0]);
  if (!reference || reference.content.sessionKey !== scope.sessionKey ||
    reference.content.sessionId !== scope.sessionId || typeof reference.title !== 'string') return null;
  return {
    title: reference.title.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '').trim().slice(0, 200),
    status: reference.status,
    appIdentity: { serverName: reference.content.serverName, toolName, uiResourceUri: reference.content.uiResourceUri },
  };
}
