import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';

import {
  isInvalidManagedAssistantDelivery,
  unwrapAssistantDeliverableSource,
} from '../../../../shared/openclaw/assistantDeliverables';
import type { ParsedMediaSegment } from '../../../../shared/openclaw/mediaDirectives';

type TranscriptMedia = {
  path: string;
  mimeType?: string;
  fileName?: string;
  kind?: string;
  inbound?: string;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

const readSource = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined;

const readTrimmedString = (value: unknown): string | undefined => readSource(value)?.trim();

function readArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function getTranscriptMedia(message: unknown): TranscriptMedia[] {
  const record = asRecord(message);
  if (!record) return [];
  const canonical = readArray(asRecord(record.__openclaw)?.media);
  const paths = readArray(record.MediaPaths);
  const urls = readArray(record.MediaUrls);
  const types = readArray(record.MediaTypes);
  const count = Math.max(
    canonical.length, paths.length, urls.length, types.length,
    record.MediaPath || record.MediaUrl || record.MediaType ? 1 : 0,
  );

  return Array.from({ length: count }, (_, index): TranscriptMedia | undefined => {
    const fact = asRecord(canonical[index]);
    const nativePath = readSource(fact?.path);
    const nativeUrl = readSource(fact?.url);
    const path = nativePath || nativeUrl ||
      readSource(paths[index] ?? (index === 0 ? record.MediaPath : null)) ||
      readSource(urls[index] ?? (index === 0 ? record.MediaUrl : null));
    if (!path) return undefined;
    const mimeType = readTrimmedString(fact?.contentType) ||
      readTrimmedString(types[index] ?? (index === 0 ? record.MediaType : null));
    const fileName = readTrimmedString(fact?.fileName);
    const kind = readTrimmedString(fact?.kind);
    const inbound = [nativeUrl, nativePath].find(source => source?.startsWith('media://inbound/'));
    return { path, mimeType, fileName, kind, inbound };
  }).filter((media): media is TranscriptMedia => media !== undefined);
}

export function assistantMediaUrls(message: Record<string, unknown>): string[] {
  return [...new Set(readArray(asRecord(message.openclawDelivery)?.mediaUrls).flatMap(value => {
    const url = readSource(value);
    return url && !isInvalidManagedAssistantDelivery(url) ? [url] : [];
  }))];
}

// This parser only identifies source ranges. Export rendering disables raw HTML.
const literalParser = new MarkdownIt('commonmark', { html: true });
const mediaLine = /^ {0,3}(?:(-|\d+\.)[\t ]+)?MEDIA[\t ]*:[\t ]*(.+)$/imu;

/** Keep attachment positions and protect literal Markdown fences and indented code. */
export function splitExportMedia(text: string): ParsedMediaSegment[] {
  if (!mediaLine.test(text)) return text.trim() ? [{ type: 'text', text }] : [];
  const lines = text.split(/\r?\n/u);
  const literals = new Uint8Array(lines.length);
  const tokens: Token[] = [];
  literalParser.block.parse(lines.join('\n'), literalParser, {}, tokens);
  for (const token of tokens) {
    if ((token.type === 'fence' || token.type === 'code_block' || token.type === 'html_block') && token.map)
      literals.fill(1, token.map[0], token.map[1]);
  }

  const segments: ParsedMediaSegment[] = [];
  const pending: string[] = [];
  const flushText = () => {
    const content = pending.join('\n');
    if (content.trim()) segments.push({ type: 'text', text: content });
    pending.length = 0;
  };
  for (const [index, line] of lines.entries()) {
    const match = !literals[index] ? mediaLine.exec(line) : null;
    const source = match?.[2].trim();
    if (source) {
      flushText();
      const listMarker = match?.[1];
      segments.push({ type: 'media', url: unwrapAssistantDeliverableSource(source), listMarker });
    } else {
      pending.push(line);
    }
  }
  flushText();
  return segments;
}
