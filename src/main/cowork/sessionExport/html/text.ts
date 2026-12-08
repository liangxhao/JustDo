import { partitionTaggedReasoning } from '../../../../shared/openclaw/taggedReasoning';

export function stripInboundMetadata(text: string): string {
  return text.replace(/\[\[inbound:[\s\S]*?\]\]/g, '').trim();
}

export function stripInternalRuntimeContext(text: string): string {
  return text
    .replace(/<<<BEGIN_OPENCLAW_INTERNAL_CONTEXT>>>[\s\S]*?<<<END_OPENCLAW_INTERNAL_CONTEXT>>>/g, '')
    .trim();
}

export function stripEnvelope(text: string): string {
  return text.replace(/^\[WebChat[^\]]*\]\s*/i, '').trim();
}

export function partitionAssistantDisplayText(value: string): { text: string; thinking: string } {
  const { text, thinking } = partitionTaggedReasoning(value);
  return {
    text: stripInternalRuntimeContext(text.replace(/<memory>[\s\S]*?<\/memory>/g, '')),
    thinking,
  };
}

export function stripAssistantControlReply(text: string, onlyProse: boolean): string {
  const visible = text.replace(/\s*NO_REPLY\s*$/u, '').trimEnd();
  return onlyProse && /^(?:\*+|\x60+)?HEARTBEAT_OK(?:\*+|\x60+)?$/u.test(visible.trim()) ? '' : visible;
}

export function isTrustedPeerInput(message: Record<string, unknown>): boolean {
  const provenance = message.provenance;
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) return false;
  const { kind, sourceTool } = provenance as Record<string, unknown>;
  return (message.role === 'user' || message.role === 'assistant') && kind === 'inter_session' &&
    (sourceTool === 'collaboration_send' || sourceTool === 'sessions_send');
}
