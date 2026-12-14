import MarkdownIt from 'markdown-it';

import { parseStagedBrowserScreenshotSource } from './assistantMedia';
import { isHiddenNativeMessage } from './messageVisibility';

const markdown = new MarkdownIt();
const validateLink = markdown.validateLink.bind(markdown);
markdown.validateLink = source =>
  parseStagedBrowserScreenshotSource(source) !== null || validateLink(source);

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

export function readStagedBrowserScreenshotMessageId(message: unknown): string | undefined {
  const row = record(message);
  if (row?.role !== 'assistant' || isHiddenNativeMessage(row)) return undefined;
  const id = record(row.__openclaw)?.id;
  return typeof id === 'string' && id.trim() ? id.trim() : undefined;
}

export function readStagedBrowserScreenshotMarkdown(message: unknown) {
  const content = record(message)?.content;
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.flatMap(block => {
          const value = record(block);
          return value?.type === 'text' && typeof value.text === 'string' ? [value.text] : [];
        }).join('\n')
      : '';
  if (!text.toLowerCase().includes('embedded-browser-screenshot---')) return [];
  return markdown.parse(text, {}).flatMap(block => (block.children ?? []).flatMap(token => {
    if (token.type !== 'image') return [];
    const source = token.attrGet('src');
    const path = parseStagedBrowserScreenshotSource(source);
    return source && path ? [{ source, path, label: token.content.trim() }] : [];
  }));
}
