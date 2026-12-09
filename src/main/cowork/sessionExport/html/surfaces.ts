import {
  SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT,
  type SessionExportHtmlPreview,
} from '../../../../shared/cowork/sessionExportHtmlPreview';
import { escapeHtml } from '../../../../shared/markdown/escapeHtml';
import { readMcpAppDescriptor } from '../../../../shared/plugins/mcpApps';
import { isNativeToolDispatcherName } from '../../../../shared/plugins/nativeIds';
import { prepareSessionExportDiagram } from './diagram';
import { renderSessionExportHtmlFrame } from './htmlPreview';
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
  svgPreview?: string;
  htmlSource?: string;
};
export type SurfaceResult = Pick<
  NativeInteractiveHistoryResult, 'kind' | 'title' | 'catalogId' | 'appIdentity' | 'reference'
>;

type SurfaceKind = SurfaceCall['kind'] | 'webpage' | 'preview';

type SurfaceCardLabels = {
  widget: string;
  mcpApp: string;
  webpage: string;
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
  return value.replace(NATIVE_REFERENCE, '$1…').replace(/openclaw-file:\/\/[^\s"'<>]+/giu, '…');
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
  const dispatcher = isNativeToolDispatcherName(toolName) ? asRecord(input) : undefined;
  const catalogId = typeof dispatcher?.id === 'string' ? dispatcher.id : undefined;
  const widget = readNativeWidgetHistoryInvocation(toolName, input);
  if (widget) {
    const source = typeof widget.widget_code === 'string' &&
      widget.widget_code.length <= SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT ? widget.widget_code : undefined;
    const svg = prepareSessionExportDiagram(source, 64 * 1024);
    // Only a complete passive SVG can be reused. Keep its IDs inside the image.
    const svgPreview = svg && 'svg' in svg
      ? `data:image/svg+xml;base64,${Buffer.from(svg.svg, 'utf8').toString('base64')}` : undefined;
    return {
      kind: 'widget', toolName, catalogId, parameters: publicValue(widgetParameters(widget)),
      svgPreview, htmlSource: source,
    };
  }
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
  return !isNativeToolDispatcherName(call.toolName) || Boolean(call.catalogId && call.catalogId === result.catalogId);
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
    kind: SurfaceKind;
    title?: string;
    icons?: { light?: string; dark?: string };
    status?: { kind: 'failed' | 'cancelled' | 'completed'; label: string };
    parameters?: SurfaceValue;
    output?: string;
    media?: string;
    svgPreview?: string;
    htmlPreview?: SessionExportHtmlPreview;
    previewHeight?: number;
    fallback?: string;
    notice?: string;
    link?: { href: string; label: string };
  },
  labels: SurfaceCardLabels,
): string {
  const { kind, icons, status, parameters, output, media, svgPreview, fallback, notice, link } = options;
  const type = labels[kind === 'mcp-app' ? 'mcpApp' : kind];
  const title = surfaceTitle(options.title ?? '') || type;
  const htmlFrame = options.htmlPreview
    ? renderSessionExportHtmlFrame(options.htmlPreview, title, { widget: kind === 'widget', height: options.previewHeight })
    : '';
  const params = parameters && typeof parameters === 'object' &&
    !Array.isArray(parameters) && Object.keys(parameters).length
    ? parameterList(parameters, labels, 0)
    : parameters === undefined ? '' : renderValue(parameters, labels, 0);
  const outputSection = output || media || svgPreview
    ? `<div class="surface-card-section"><h3>${labels.output}</h3>${media ?? ''}` +
      (svgPreview ? `<img class="surface-card-preview" src="${escapeHtml(svgPreview)}" alt="${escapeHtml(title)}" loading="lazy">` : '') +
      (output ? `<pre><code>${escapeHtml(output)}</code></pre>` : '') + '</div>' : '';
  const missingParameters = (kind === 'widget' || kind === 'mcp-app') && parameters === undefined;
  const copy = notice ?? (missingParameters || (!params && !outputSection && !fallback && !link && !htmlFrame)
    ? labels.unavailable : undefined);
  return `<section class="surface-card" aria-label="${type}"><header class="surface-card-heading">` +
    `<span class="surface-card-icon" aria-hidden="true">${renderSurfaceIcon(kind, icons)}</span>` +
    `<div class="surface-card-title"><strong>${escapeHtml(title)}</strong>` +
    (title === type ? '' : `<span>${type}</span>`) + '</div>' +
    (status ? `<span class="surface-card-status ${status.kind}">${status.label}</span>` : '') +
    (link ? `<a class="surface-card-link" href="${escapeHtml(link.href)}" target="_blank" rel="noopener noreferrer">${link.label}</a>` : '') +
    '</header>' + htmlFrame +
    (copy ? `<p class="surface-card-note">${copy}</p>` : '') + (fallback ?? '') +
    (params ? `<div class="surface-card-section"><h3>${labels.parameters}</h3>${params}</div>` : '') +
    outputSection + '</section>';
}

function renderSurfaceIcon(kind: SurfaceKind, icons?: { light?: string; dark?: string }): string {
  const light = icons?.light;
  const dark = icons?.dark;
  const image = (src: string, css = '') => `<img${css ? ` class="${css}"` : ''} src="${escapeHtml(src)}" alt="" width="20" height="20">`;
  if (light && dark && light !== dark) return image(light, 'surface-icon-light') + image(dark, 'surface-icon-dark');
  const src = light ?? dark;
  if (src) return image(src);
  const art = kind === 'webpage' ? '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18Z"/>'
    : kind === 'mcp-app' ? '<rect x="4" y="4" width="6" height="6" rx="1.4"/><rect x="14" y="4" width="6" height="6" rx="1.4"/>' +
      '<rect x="4" y="14" width="6" height="6" rx="1.4"/><rect x="14" y="14" width="6" height="6" rx="1.4"/>'
      : '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18m-13 6h3m3 0h2"/>';
  return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" ' +
    `stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${art}</svg>`;
}

export function renderSurfacePlaceholder(
  title: string,
  labels: SurfaceCardLabels,
  kind?: SurfaceCall['kind'],
): string {
  return renderSurfaceCard({ kind: kind ?? 'preview', title }, labels);
}
