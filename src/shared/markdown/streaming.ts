import type MarkdownIt from 'markdown-it';

import { constrainDetailsStreamingBoundary } from './details.js';
import { boxDrawingEnd, boxDrawingStart } from './parser.js';

export const markdownParseLimit = 40_000;

const quoteOrListPrefix = /^[ \t]{0,3}(?:>[ \t]?|(?:[-+*]|\d{1,9}[.)])[ \t]+)/;
const fenceOpen = /^[ \t]{0,3}(`{3,}|~{3,})/;
const disclosureTag = /<\/?(?:details|summary)(?=[\s>])/i;

function stripContainers(line: string) {
  for (let index = 0; index < 8; index += 1) {
    const next = line.replace(quoteOrListPrefix, '');
    if (next === line) break;
    line = next;
  }
  return line;
}

export function isMarkdownFenceClose(line: string, markup: string): boolean {
  const content = stripContainers(line);
  const close = fenceOpen.exec(content);
  return !!close && close[1][0] === markup[0] && close[1].length >= markup.length &&
    !content.slice(close[0].length).trim();
}

function defaultBoundary(source: string) {
  let boundary = 0;
  let index = 0;
  let fence: string | undefined;
  let boxDrawing = false;
  while (index < source.length) {
    const breakAt = source.indexOf('\n', index);
    const lineEnd = breakAt === -1 ? source.length : breakAt + 1;
    const line = source.slice(index, breakAt === -1 ? lineEnd : breakAt);
    index = lineEnd;

    if (fence) {
      if (isMarkdownFenceClose(line, fence)) {
        fence = undefined;
        boundary = lineEnd;
      }
    } else if (boxDrawing) {
      if (boxDrawingEnd.test(line)) {
        boxDrawing = false;
        boundary = lineEnd;
      }
    } else {
      fence = fenceOpen.exec(stripContainers(line))?.[1];
      if (!fence) {
        boxDrawing = boxDrawingStart.test(line);
        if (!boxDrawing && !line.trim()) boundary = lineEnd;
      }
    }
  }
  return boundary;
}

function streamingBoundary(source: string, parser: MarkdownIt, allowDetails: boolean) {
  const boundary = defaultBoundary(source);
  return allowDetails && disclosureTag.test(source)
    ? constrainDetailsStreamingBoundary(source, parser, boundary)
    : { boundary, detailsTail: false };
}

export function streamingMarkdownParts(text: string, parser: MarkdownIt, allowDetails = false): {
  stable: string;
  tail: string;
  tailMode: 'plain' | 'markdown';
  streamingDetails: boolean;
} {
  const source = text.replace(/\r\n?/g, '\n');
  if (source.length > markdownParseLimit) return { stable: '', tail: source, tailMode: 'plain', streamingDetails: false };

  const { boundary, detailsTail } = streamingBoundary(source, parser, allowDetails);
  const stable = source.slice(0, boundary);
  const tail = source.slice(boundary);
  const firstLineEnd = tail.indexOf('\n');
  const firstLine = firstLineEnd === -1 ? '' : tail.slice(0, firstLineEnd);
  const opening = fenceOpen.exec(firstLine);
  const info = opening ? firstLine.slice(opening[0].length).trim() : '';
  const language = info.split(/\s+/, 1)[0].toLowerCase();
  // Render a regular open fence once its info line is complete. Mermaid
  // and other incomplete Markdown stay literal until the syntax settles.
  const ordinaryFence = !!opening && language !== 'mermaid' && (opening[1][0] !== '`' || !info.includes('`'));
  return { stable, tail, tailMode: detailsTail || ordinaryFence ? 'markdown' : 'plain', streamingDetails: detailsTail };
}
