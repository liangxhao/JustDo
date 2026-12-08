import { escapeHtml } from '../../../../shared/markdown/escapeHtml';
import { readMcpAppDescriptor } from '../../../../shared/plugins/mcpApps';
import {
  type NativeInteractiveHistoryResult,
  readNativeWidgetHistoryInvocation,
} from './interactiveHistory';

type RecordValue = Record<string, unknown>;
type SurfaceValue = string | number | boolean | null | SurfaceValue[] | { [name: string]: SurfaceValue };

export type SurfaceCall = {
  kind: 'widget' | 'mcp-app';
  toolName: string;
  catalogId?: string;
  parameters: SurfaceValue | undefined;
};
export type SurfaceResult = Pick<NativeInteractiveHistoryResult, 'kind' | 'title' | 'catalogId'>;

type SurfaceCardLabels = {
  widget: string;
  mcpApp: string;
  preview: string;
  parameters: string;
  output: string;
  viewValue: string;
  unavailable: string;
};

const MAX_VALUE_DEPTH = 20;
const MAX_DISCLOSURE_DEPTH = 4;
const MAX_INLINE_CHARS = 160;
const credentialFields = new Set([
  'authorization', 'apikey', 'accesstoken', 'refreshtoken', 'authtoken', 'bearertoken',
  'token', 'password', 'secret', 'clientsecret', 'credential', 'credentials', 'cookie', 'setcookie',
]);
const widgetTransportFields = new Set([
  'widgetcode', 'html', 'code', 'capabilities', 'grant', 'grants', 'grantstate', 'ticket', 'receipt', 'receipts',
  'node', 'canvas', 'board', 'view', 'nodeid', 'docid', 'boardid', 'viewid', 'viewurl', 'documenturl', 'ticketurl',
]);
const NATIVE_REFERENCE = /(^|[\s("'=])(?:ui:\/\/|(?:https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?)?\/(?:__openclaw__|api\/chat\/media)\/)[^\s"'<>`]+/giu;

function asRecord(value: unknown): RecordValue | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as RecordValue : undefined;
}

function cleanText(value: string): string {
  return value.replace(NATIVE_REFERENCE, '$1…');
}

export function surfaceTitle(value: string): string {
  return cleanText(value).trim().slice(0, 200);
}

function fieldName(value: string): string {
  return value.replace(/[_\s-]/gu, '').toLowerCase();
}

function publicValue(value: unknown, output = false, depth = 0): SurfaceValue | undefined {
  if (depth > MAX_VALUE_DEPTH) return '…';
  if (value === null) return null;
  if (typeof value === 'string') return cleanText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    const items = value.map(item => publicValue(item, output, depth + 1));
    return output ? items.filter(item => item !== undefined) : items.map(item => item ?? null);
  }
  const object = asRecord(value);
  if (!object || (output && isNativeTransport(object))) return;
  return Object.fromEntries(Object.entries(object).flatMap(([name, item]) => {
    if (credentialFields.has(fieldName(name))) return [];
    const displayName = cleanText(name).trim();
    const displayValue = publicValue(item, output, depth + 1);
    return displayName && displayValue !== undefined ? [[displayName, displayValue]] : [];
  }));
}

function widgetParameters(value: RecordValue): RecordValue {
  return Object.fromEntries(Object.entries(value).flatMap(([name, item]) => {
    const key = fieldName(name);
    if (widgetTransportFields.has(key)) return [];
    if (key !== 'presentation') return [[name, item]];
    const presentation = asRecord(item);
    if (!presentation) return [];
    const fields = Object.entries(presentation).filter(([name]) => name === 'target' || name === 'frame');
    return fields.length ? [[name, Object.fromEntries(fields)]] : [];
  }));
}

export function readSurfaceCall(toolName: string, input: unknown): SurfaceCall | undefined {
  const dispatcher = toolName === 'tool_call' ? asRecord(input) : undefined;
  const catalogId = typeof dispatcher?.id === 'string' ? dispatcher.id : undefined;
  const widget = readNativeWidgetHistoryInvocation(toolName, input);
  if (widget) return { kind: 'widget', toolName, catalogId, parameters: publicValue(widgetParameters(widget)) };
  if (catalogId?.startsWith('mcp:')) {
    return { kind: 'mcp-app', toolName, catalogId, parameters: publicValue(dispatcher?.args) };
  }
  if (/^[A-Za-z0-9_-]+__.+$/u.test(toolName)) return { kind: 'mcp-app', toolName, parameters: publicValue(input) };
}

export function matchesSurfaceResult(
  call: SurfaceCall | undefined,
  result: SurfaceResult,
  resultToolName: string | undefined,
): boolean {
  if (!call || call.kind !== result.kind || call.toolName !== resultToolName) return false;
  return call.toolName !== 'tool_call' || Boolean(call.catalogId && call.catalogId === result.catalogId);
}

function renderValue(value: SurfaceValue, labels: SurfaceCardLabels, depth: number): string {
  if (value === null || typeof value !== 'object' && typeof value !== 'string')
    return `<code>${escapeHtml(String(value))}</code>`;
  if (typeof value === 'string' && value.length <= MAX_INLINE_CHARS && !/[\r\n]/u.test(value))
    return value ? `<span>${escapeHtml(value)}</span>` : '<code>""</code>';
  if (typeof value === 'object' && Object.keys(value).length === 0)
    return `<code>${Array.isArray(value) ? '[]' : '{}'}</code>`;

  let body: string;
  if (typeof value === 'string' || depth >= MAX_DISCLOSURE_DEPTH) {
    const code = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    body = `<pre><code>${escapeHtml(code)}</code></pre>`;
  } else if (Array.isArray(value)) {
    body = `<ol>${value.map(item => `<li>${renderValue(item, labels, depth + 1)}</li>`).join('')}</ol>`;
  } else {
    body = parameterList(value, labels, depth + 1);
  }
  return `<details class="markdown-disclosure"><summary>${labels.viewValue}</summary>${body}</details>`;
}

function parameterList(
  value: { [name: string]: SurfaceValue },
  labels: SurfaceCardLabels,
  depth: number,
): string {
  return `<dl class="surface-parameters">${Object.entries(value).map(([name, item]) =>
    `<div><dt>${escapeHtml(name)}</dt><dd>${renderValue(item, labels, depth)}</dd></div>`
  ).join('')}</dl>`;
}

function readPreviewDescriptor(value: unknown): RecordValue | undefined {
  const preview = asRecord(value);
  const descriptor = asRecord(preview?.mcpApp);
  if (preview?.kind === 'canvas' && typeof descriptor?.viewId === 'string' &&
    descriptor.viewId === asRecord(preview.view)?.id) return descriptor;
}

function readNativeMcpResultDetails(value: RecordValue | undefined) {
  const descriptor = readMcpAppDescriptor(readPreviewDescriptor(value?.mcpAppPreview));
  if (!descriptor || (value?.mcpServer !== undefined && value.mcpServer !== descriptor.serverName) ||
    (value?.mcpTool !== undefined && value.mcpTool !== descriptor.toolName)) return;
  return descriptor;
}

function isNativeTransport(item: RecordValue): boolean {
  if (readPreviewDescriptor(item)) return true;
  const ownDescriptor = readNativeMcpResultDetails(item);
  if (ownDescriptor && item.mcpServer === ownDescriptor.serverName && item.mcpTool === ownDescriptor.toolName)
    return true;

  const details = asRecord(item.details);
  const resultDescriptor = readNativeMcpResultDetails(details);
  if (resultDescriptor && Array.isArray(item.content) && (
    (details?.mcpServer === resultDescriptor.serverName && details.mcpTool === resultDescriptor.toolName) ||
    (typeof item.role === 'string' && /^tool_?result$/iu.test(item.role) &&
      resultDescriptor.toolCallId && item.toolCallId === resultDescriptor.toolCallId)
  )) return true;

  const tool = asRecord(item.tool);
  if (typeof tool?.id === 'string' && asRecord(item.result) && (
    (tool.source === 'mcp' && tool.id.startsWith('mcp:')) ||
    (tool.source === 'openclaw' && tool.id.startsWith('openclaw:'))
  )) return true;

  const presentation = asRecord(item.presentation);
  const view = asRecord(item.view);
  const target = presentation?.target;
  if (item.kind === 'canvas' && presentation?.sandbox === 'scripts' && typeof view?.id === 'string' &&
    (target === 'assistant_message' || target === 'node_panel')) return true;
  if (item.kind === 'widget' && target === 'current_channel' && asRecord(presentation?.receipt)) return true;
  const boardName = item.boardWidgetName ?? view?.boardWidgetName;
  return (item.kind === 'canvas' || item.kind === 'widget') &&
    typeof boardName === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/u.test(boardName);
}

export function projectSurfaceOutput(content: readonly unknown[] | undefined): string {
  return (content ?? []).flatMap(value => {
    const block = asRecord(value);
    const text = typeof value === 'string' ? value : block?.type === 'text' ? block.text : undefined;
    if (typeof text !== 'string' || !text.trim()) return [];
    const source = text.trim();
    const structured = /^structuredContent:\s*/u.exec(source);
    const payload = structured ? source.slice(structured[0].length) : source;
    if (payload.startsWith('{') || payload.startsWith('[')) {
      try {
        const safe = publicValue(JSON.parse(payload), true);
        return safe && typeof safe === 'object' && Object.keys(safe).length ? [JSON.stringify(safe, null, 2)] : [];
      } catch {
        if (structured) return [];
      }
    }
    return [cleanText(source)];
  }).join('\n');
}

export function renderSurfaceCard(
  options: {
    kind: 'widget' | 'mcp-app';
    parameters?: SurfaceValue;
    output?: string;
  },
  labels: SurfaceCardLabels,
): string {
  const type = options.kind === 'widget' ? labels.widget : labels.mcpApp;
  const { parameters } = options;
  const parameterBody = parameters && typeof parameters === 'object' &&
    !Array.isArray(parameters) && Object.keys(parameters).length
    ? parameterList(parameters, labels, 0)
    : parameters === undefined ? `<p class="surface-card-note">${labels.unavailable}</p>`
      : renderValue(parameters, labels, 0);
  const output = options.output;
  return `<section class="surface-card" aria-label="${type}"><div class="surface-card-heading">` +
    `<strong>${type}</strong></div>` +
    `<h3>${labels.parameters}</h3>${parameterBody}` +
    (output ? `<h3>${labels.output}</h3><pre><code>${escapeHtml(output)}</code></pre>` : '') +
    '</section>';
}

export function renderSurfacePlaceholder(
  title: string,
  labels: SurfaceCardLabels,
  kind?: SurfaceCall['kind'],
): string {
  const type = kind === 'widget' ? labels.widget : kind === 'mcp-app' ? labels.mcpApp : labels.preview;
  const safeTitle = surfaceTitle(title);
  return `<section class="surface-card" aria-label="${type}"><div class="surface-card-heading">` +
    `<strong>${type}</strong>${safeTitle && safeTitle !== type ? `<span>${escapeHtml(safeTitle)}</span>` : ''}</div>` +
    `<p class="surface-card-note">${labels.unavailable}</p></section>`;
}
