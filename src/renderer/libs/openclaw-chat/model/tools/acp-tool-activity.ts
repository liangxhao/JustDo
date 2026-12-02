const ACP_TOOL_ACTIVITY_TYPE = 'acp-tool-activity';
const MAX_TOOL_CALL_ID_LENGTH = 512;

export function readAcpToolCallId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TOOL_CALL_ID_LENGTH &&
    value.trim() === value ? value : undefined;
}

export function isAcpToolActivityMessage(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.role === 'custom' && record.customType === ACP_TOOL_ACTIVITY_TYPE &&
    record.display === true && record.excludeFromContext === true;
}
