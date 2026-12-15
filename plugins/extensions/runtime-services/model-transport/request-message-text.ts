export const WEBCHAT = 'webchat';
export const SHARED_OWNER_ID = 'gateway-owner';
export const CONVERSATION_INFO_LABEL = 'Conversation info: ⟦openclaw:ctx⟧';
export const CONVERSATION_INFO = CONVERSATION_INFO_LABEL + '\n```json\n';
export const JSON_BLOCK_END = '\n```';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function readTextContent(content: unknown): string | undefined {
  if (typeof content === 'string') return content.replace(/\p{Cs}/gu, '');
  if (!Array.isArray(content)) return;
  const parts: string[] = [];
  for (const part of content) {
    if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') return;
    parts.push(part.text);
  }
  // The completion transport strips invalid Unicode and can flatten user text blocks.
  return parts.join('\n').replace(/\p{Cs}/gu, '');
}
