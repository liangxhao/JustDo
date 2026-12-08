import { stripAppInput } from '../../../../plugins/extensions/runtime-services/contracts/app-input';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function projectSessionExportMessage(value: unknown): unknown {
  if (!isRecord(value) || value.role !== 'user') return value;
  const stripTrailer = (text: string) => {
    const comparable = text.replace(/\[\[inbound:[\s\S]*?\]\]/g, '').trim();
    const display = stripAppInput(comparable);
    return display === comparable ? text : display;
  };
  const content = typeof value.content === 'string'
    ? stripTrailer(value.content)
    : Array.isArray(value.content)
      ? value.content.map(block => isRecord(block) && block.type === 'text' && typeof block.text === 'string'
        ? { ...block, text: stripTrailer(block.text) }
        : block)
      : value.content;
  return {
    ...value,
    ...(Object.prototype.hasOwnProperty.call(value, 'content') ? { content } : {}),
    ...(typeof value.text === 'string' ? { text: stripTrailer(value.text) } : {}),
  };
}

function hasMeaningfulArguments(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') {
    const normalized = value.trim();
    return normalized !== '' && normalized !== '{}';
  }
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  return true;
}

export function resolveToolArguments(block: Record<string, unknown>): unknown {
  const argumentsValue = block.arguments ?? block.input ?? block.args;
  return hasMeaningfulArguments(argumentsValue) || block.partialArgs === undefined
    ? argumentsValue
    : block.partialArgs;
}
