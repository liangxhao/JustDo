import { createHash } from 'node:crypto';

import { DRAWIO_EDIT_TOOL, DRAWIO_RESOURCE, DRAWIO_SERVER, DRAWIO_TOOL } from './contracts';
import type { SnapshotIdentity } from './snapshot-storage';
import { readDiagramReference, readDiagramUpdate } from './update-result';

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Accept only the exact native child result, never assistant text or a wrapper's prose. */
export function selectDiagramResult(messages: unknown[], viewId: string, sessionKey: string) {
  for (const value of messages.toReversed()) {
    const message = record(value);
    if (
      message?.role !== 'custom' ||
      message.customType !== 'openclaw.nested-tool.v1' ||
      message.display !== true ||
      message.excludeFromContext !== true
    )
      continue;
    const activity = record(message.details);
    const result = record(activity?.result);
    const details = record(result?.details);
    const descriptor = record(record(details?.mcpAppPreview)?.mcpApp);
    if (descriptor?.viewId !== viewId) continue;
    if (
      activity?.isError !== false ||
      typeof activity.runId !== 'string' ||
      !activity.runId.trim() ||
      typeof activity.toolCallId !== 'string' ||
      !activity.toolCallId.trim() ||
      activity.toolCallId.length > 512 ||
      typeof activity.parentToolCallId !== 'string' ||
      !activity.parentToolCallId ||
      activity.toolName !== `${DRAWIO_SERVER}__${DRAWIO_TOOL}` ||
      activity.toolCallId !== descriptor.toolCallId ||
      descriptor.serverName !== DRAWIO_SERVER ||
      descriptor.toolName !== DRAWIO_TOOL ||
      descriptor.uiResourceUri !== DRAWIO_RESOURCE ||
      descriptor.originSessionKey !== sessionKey ||
      descriptor.resultMetaState !== undefined ||
      details?.mcpServer !== DRAWIO_SERVER ||
      details.mcpTool !== DRAWIO_TOOL ||
      result?.isError === true ||
      details.status === 'error' ||
      details.status === 'failed'
    )
      return;
    const diagram = record(details.structuredContent);
    if (!diagram || typeof diagram.xml !== 'string' || typeof diagram.title !== 'string') return;
    return { toolCallId: activity.toolCallId, diagram };
  }
}

type Reference = NonNullable<ReturnType<typeof readDiagramReference>>;
type ConfirmedUpdate = Pick<Reference, 'diagramId' | 'title' | 'toolCallId' | 'source'> & {
  xml: string;
  recoveredFromInput?: true;
};

const isDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function matchesRun(message: Record<string, unknown>, runId: string) {
  return [message.runId, record(message.__openclaw)?.runId].every(
    recorded => recorded === undefined || recorded === runId,
  );
}

function readUpdateInput(
  messages: unknown[],
  resultIndex: number,
  reference: Reference,
  details: Record<string, unknown> | undefined,
) {
  const digest = details?.diagramUpdateInputSha256;
  if (digest !== undefined) {
    if (!isDigest(digest)) return;
  } else if (
    details?.persistedDetailsTruncated !== true ||
    !Array.isArray(details.originalDetailKeys) ||
    !details.originalDetailKeys.includes('diagramUpdate')
  ) {
    return;
  }

  // Stay in the result's own batch when native history reuses a tool call ID.
  for (let index = resultIndex - 1; index >= 0; index--) {
    const message = record(messages[index]);
    if (
      message?.role === 'toolResult' ||
      (message?.role === 'custom' && message.excludeFromContext === true)
    )
      continue;
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) return;
    if (!matchesRun(message, reference.runId)) return;
    const calls = message.content.map(record).filter(
      block => block?.type === 'toolCall' && block.id === reference.toolCallId,
    );
    if (calls.length !== 1 || calls[0]?.name !== DRAWIO_EDIT_TOOL) return;
    const args = record(calls[0].arguments);
    if (
      args?.action !== 'update' ||
      args.diagramId !== reference.diagramId ||
      typeof args.xml !== 'string' ||
      !args.xml ||
      args.xml.length > 1024 * 1024 ||
      (digest !== undefined && createHash('sha256').update(args.xml).digest('hex') !== digest)
    )
      return;
    return args.xml;
  }
}

export async function selectConfirmedDiagramUpdate(
  messages: unknown[],
  target: {
    viewId: string;
    sessionKey: string;
    sessionId: string;
    agentId: string;
    diagramId?: string;
    allowInputRecovery?: boolean;
  },
  readSnapshot: (identity: SnapshotIdentity, digest: string) => Promise<string | undefined>,
): Promise<ConfirmedUpdate | undefined> {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = record(messages[index]);
    if (
      !message ||
      !['tool', 'toolresult', 'tool_result', 'function'].includes(String(message.role).toLowerCase()) ||
      message.toolName !== DRAWIO_EDIT_TOOL ||
      typeof message.toolCallId !== 'string'
    )
      continue;
    const inline = readDiagramUpdate(message, DRAWIO_EDIT_TOOL, message.toolCallId);
    const receipt = inline ?? readDiagramReference(message, message.toolCallId);
    if (
      !receipt ||
      !matchesRun(message, receipt.runId) ||
      receipt.source.originViewId !== target.viewId ||
      receipt.source.sessionKey !== target.sessionKey ||
      receipt.source.sessionId !== target.sessionId ||
      receipt.source.agentId !== target.agentId ||
      (target.diagramId && receipt.diagramId !== target.diagramId)
    )
      continue;
    if (inline) return inline;
    if (message.role !== 'toolResult' || message.isError !== false) return;
    const details = record(message.details);
    const snapshotDigest = details?.diagramUpdateSnapshotSha256;
    if (isDigest(snapshotDigest)) {
      const xml = await readSnapshot(receipt, snapshotDigest);
      if (xml) return { ...receipt, xml };
    }
    if (!target.allowInputRecovery) return;
    const xml = readUpdateInput(messages, index, receipt, details);
    if (xml) return { ...receipt, xml, recoveredFromInput: true };
    return;
  }
}
