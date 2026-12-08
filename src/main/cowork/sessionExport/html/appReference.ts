import type { McpAppDescriptor } from '../../../../shared/plugins/mcpApps';
import { isRecord } from '../messages';

const referenceKey = 'sessionExportAppReference';

export type SessionExportAppReferenceScope = { sessionKey: string; sessionId: string };
export type SessionExportAppReference = {
  title: string;
  status: 'updated';
  appIdentity?: Pick<McpAppDescriptor, 'serverName' | 'toolName' | 'uiResourceUri'>;
};

const isLabel = (value: unknown, maxLength: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= maxLength &&
  value === value.trim() && !/\p{Cc}/u.test(value);

export function readSessionExportAppReferenceDisplay(value: unknown): SessionExportAppReference | undefined {
  if (!isRecord(value) || value.status !== 'updated' || typeof value.title !== 'string' || value.title.length > 200)
    return;
  const identity = isRecord(value.appIdentity) ? value.appIdentity : undefined;
  const { serverName, toolName, uiResourceUri } = identity ?? {};
  const appIdentity = isLabel(serverName, 256) && isLabel(toolName, 256) &&
    isLabel(uiResourceUri, 2_048) && uiResourceUri.startsWith('ui://')
    ? { serverName, toolName, uiResourceUri }
    : undefined;
  return { title: value.title, status: value.status, ...(appIdentity ? { appIdentity } : {}) };
}

export function readSessionExportAppReference(value: unknown): SessionExportAppReference | undefined {
  return readSessionExportAppReferenceDisplay(isRecord(value) ? value[referenceKey] : undefined);
}

export function stripSessionExportAppReference(value: unknown): unknown {
  if (!isRecord(value) || !Object.hasOwn(value, referenceKey)) return value;
  const { [referenceKey]: _untrustedReference, ...row } = value;
  return row;
}

export function markSessionExportAppReference(
  row: Record<string, unknown>,
  reference: SessionExportAppReference,
): Record<string, unknown> {
  return { ...row, [referenceKey]: reference };
}

/** A bounded prefilter for the isolated adapter, which alone validates a receipt. */
export function isSessionExportAppReferenceCandidate(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || value.display === false || typeof value.role !== 'string' ||
    !['tool', 'toolresult', 'tool_result', 'function'].includes(value.role.toLowerCase())) return false;
  const isReference = (receipt: unknown) => isRecord(receipt) && typeof receipt.toolCallId === 'string' &&
    (isRecord(receipt.source) || typeof receipt.sessionId === 'string');
  if (isRecord(value.details) && Object.values(value.details).some(isReference)) return true;
  const content = value.content;
  if (!Array.isArray(content) || content.length !== 1) return false;
  const [block] = content;
  if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string' ||
    block.text.length > 4_096 || !block.text.trimStart().startsWith('{')) return false;
  try {
    return isReference(JSON.parse(block.text));
  } catch {
    return false;
  }
}
