import { escapeHtml } from '../../../../shared/markdown/escapeHtml';
import { normalizeToolEvent } from '../../../../shared/openclaw/messageDomain';
import { MAX_TERMINAL_STYLE_SPANS, terminalSegments } from '../../../../shared/openclaw/terminalOutput';
import {
  asToolRecord,
  isExecToolCall,
  readToolOutputValue,
  readToolResult,
} from '../../../../shared/openclaw/toolResultDisplay';

function textFromMediaBlocks(blocks: readonly Record<string, unknown>[]): string | null {
  const text = blocks.flatMap(block => {
    const value = typeof block.text === 'string' && block.text ? block.text : block.content;
    return typeof value === 'string' && value ? [value] : [];
  }).join('\n');
  return text || null;
}

function terminalDisplay(value: string | null): { text: string | null; html?: string } {
  if (value === null) return { text: null };
  const segments = terminalSegments(value);
  let styled = 0;
  const html = segments.map(segment => {
    const text = escapeHtml(segment.text);
    // Do not interpolate source CSS. These are the shared ANSI palette's fixed
    // hexadecimal colors; the desktop's semantic colors depend on its theme.
    const color = /^#[a-f0-9]{6}$/iu.test(segment.color) ? segment.color : undefined;
    if ((!color && !segment.bold) || styled >= MAX_TERMINAL_STYLE_SPANS) return text;
    styled++;
    return `<span style="color:${color ?? 'inherit'};font-weight:${segment.bold ? '600' : 'inherit'}">${text}</span>`;
  }).join('');
  return { text: segments.map(segment => segment.text).join(''), ...(styled ? { html } : {}) };
}

/** Project a generic, display-admitted tool result. Native surfaces are handled separately. */
export function readSessionExportToolResult(
  value: Record<string, unknown>,
  { name, input, mediaContent, pairedExec }: {
    name: string;
    input?: unknown;
    mediaContent?: readonly Record<string, unknown>[];
    pairedExec?: boolean;
  },
): { output: string | null; error: string | null; failed: boolean; outputHtml?: string; errorHtml?: string } {
  const exec = pairedExec || isExecToolCall(name, input);
  const result = readToolResult(value, exec);
  const legacy = result.output === null && value.summary !== undefined ? normalizeToolEvent(value, name) : undefined;
  const raw = readToolOutputValue(value);
  const sourceContent = value.content ?? asToolRecord(value.result)?.content;
  const outputFromMedia = Boolean(mediaContent && Array.isArray(sourceContent) &&
    (raw === sourceContent || asToolRecord(raw)?.content === sourceContent));
  const output = outputFromMedia && mediaContent
    ? textFromMediaBlocks(mediaContent)
    : (result.output ?? legacy?.output ?? null);
  const error = result.error.message;
  const failed = result.error.failed || legacy?.failed === true;
  if (!exec) return { output, error, failed };

  const terminalOutput = terminalDisplay(output);
  const terminalError = terminalDisplay(error);
  return {
    output: terminalOutput.text,
    error: terminalError.text,
    failed,
    outputHtml: terminalOutput.html,
    errorHtml: terminalError.html,
  };
}
