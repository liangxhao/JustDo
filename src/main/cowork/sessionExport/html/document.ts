import { formatRunProcessSummary, readRunProcessSummary, type RunProcessSummary } from '../../../../shared/cowork/runProcessSummary';
import type { SessionExportHtmlPreview } from '../../../../shared/cowork/sessionExportHtmlPreview';
import {
  resolveSessionExportMcpAppIcons,
  type SessionExportMcpAppBranding,
} from '../../../../shared/cowork/sessionExportMcpAppBranding';
import type { SessionRunTiming } from '../../../../shared/cowork/sessionRun';
import { escapeHtml } from '../../../../shared/markdown/escapeHtml';
import { readCompactionDisplay } from '../../../../shared/openclaw/compactionDisplay';
import { stripOpenClawLogHintText } from '../../../../shared/openclaw/errorDisplay';
import {
  normalizeToolEvent,
  normalizeToolTerminalStatus,
  readNativeMessageRunIds,
  readToolEventInvocation,
} from '../../../../shared/openclaw/messageDomain';
import { isNativeFailedRunMessage, projectProviderFailureText } from '../../../../shared/openclaw/runFailureDisplay';
import { compactToolDisplayText, resolveToolDisplay, toolDisplayTarget } from '../../../../shared/openclaw/toolDisplay';
import { isExecToolCall } from '../../../../shared/openclaw/toolResultDisplay';
import { isNativeToolDispatcherName } from '../../../../shared/plugins/nativeIds';
import { isGatewayInjectedModelRef, readModelRef } from '../../../../shared/providers/modelRef';
import { resolveToolArguments } from '../messages';
import { readSessionExportAppReference } from './appReference';
import { readSessionExportAttachmentCompanions } from './attachmentCompanions';
import {
  mediaSourceKey,
  type RenderedMedia,
  renderSessionExportMedia,
  renderSessionExportMediaRows,
} from './attachmentPresentation';
import type { SessionExportAttachmentResolver } from './attachments';
import { renderSessionExportCompaction } from './compaction';
import { createSessionExportCompactionIndex } from './compactionTimeline';
import {
  renderSessionExportProcessToggle,
  sessionExportDisclosureScript,
  sessionExportDisclosureScriptHash,
} from './disclosure';
import { sessionExportHtmlStyles } from './document.styles';
import { createSessionExportErrorIndex, readSessionExportErrorText } from './errorRows';
import { readSessionExportFailure } from './historyFailures';
import type { SessionExportHostedPreviewRender } from './hostedPagePreview';
import type { SessionExportHtmlPreviewRender } from './htmlPreview';
import {
  isInteractiveHistoryToolName,
  isNativeMcpDispatcherTransport,
  type NativeInteractiveHistoryResult,
  readNativeInteractiveHistoryResult,
  readNativeNestedInteractiveToolPairs,
  readPairedWidgetResultCandidate,
} from './interactiveHistory';
import { renderSessionExportMarkdown, renderSessionExportMarkdownWithDiagrams } from './markdown';
import {
  type AttachmentPresentation,
  type ExportMedia,
  readSessionExportHtmlMedia,
  readToolImageReference,
} from './media';
import {
  completesBufferedToolPair,
  groupSessionExportProcessParts,
  type PairedToolPart,
  type SessionExportProcessPart,
  type SessionExportToolPart,
  type SessionExportToolResultView,
} from './processItems';
import { readSessionExportReset } from './reset';
import {
  projectSurfaceOutput,
  readSurfaceCall,
  renderSurfaceCard,
  renderSurfacePlaceholder,
  surfaceTitle,
} from './surfaces';
import {
  isTrustedPeerInput,
  partitionAssistantDisplayText,
  stripAssistantControlReply,
  stripEnvelope,
  stripInboundMetadata,
  stripInternalRuntimeContext,
} from './text';
import {
  renderSessionExportErrorPreview,
  renderSessionExportThinking,
  renderSessionExportToolOutput,
} from './textPreview';
import { renderSessionExportThemePicker } from './theme';
import { readSessionExportToolResult } from './toolResult';
import { assistantMediaUrls, getTranscriptMedia, splitExportMedia } from './transcriptMedia';
import {
  readSessionExportCanvasEmbed,
  type SessionExportWebEmbed,
  shareableSessionExportEmbedLink,
  splitSessionExportWebEmbeds,
} from './webEmbeds';

const copy = {
  zh: {
    user: '用户', assistant: '助手', system: '系统',
    messageSender: { user: 'You', assistant: 'Assistant' },
    details: '查看详情',
    expandAllProcessDetails: '展开所有过程详情', collapseAllProcessDetails: '折叠所有过程详情',
    themePicker: { label: '页面配色', light: '浅色主题', dark: '深色主题' },
    diagram: { image: 'Mermaid 图', source: '查看 Mermaid 源码' },
    thinking: 'Thinking', thinkingExpand: '展开思考内容', thinkingCollapse: '收起思考内容',
    errorDetails: '错误详情', errorCollapse: '收起详情',
    expand: '展开', collapse: '收起',
    tool: 'Tool', input: '工具参数', output: '执行结果', noParameters: '无参数', noOutput: '无输出',
    unknownOutcome: '结果未知', toolError: '错误', interrupted: '已中断', codeMode: '编排工具调用',
    failed: '失败', cancelled: '已取消', completed: '已完成',
    image: '图片', video: '视频', audio: '音频', file: '附件',
    downloadAttachment: '下载附件', unavailableAttachment: '附件不可用', downloadAlternateAttachment: '下载交付副本',
    preview: '交互内容', empty: '没有可分享的消息',
    widget: 'Widget', mcpApp: 'MCP App', webpage: '内嵌网页', parameters: '参数',
    openWebpage: '打开网页', hostedWebpage: '此网页由原会话托管。', unavailableWebpage: '此网页没有可分享的链接。',
    appUpdated: '已保存的应用更新。',
    unavailable: '此历史记录没有可显示的参数。', viewValue: '参数值',
  },
  en: {
    user: 'User', assistant: 'Assistant', system: 'System',
    messageSender: { user: 'You', assistant: 'Assistant' },
    details: 'View details',
    expandAllProcessDetails: 'Expand all process details', collapseAllProcessDetails: 'Collapse all process details',
    themePicker: { label: 'Page theme', light: 'Light themes', dark: 'Dark themes' },
    diagram: { image: 'Mermaid diagram', source: 'View Mermaid source' },
    thinking: 'Thinking', thinkingExpand: 'Expand thinking', thinkingCollapse: 'Collapse thinking',
    errorDetails: 'Error details', errorCollapse: 'Show less',
    expand: 'Expand', collapse: 'Collapse',
    tool: 'Tool', input: 'Tool Input', output: 'Result', noParameters: 'No parameters', noOutput: 'No output',
    unknownOutcome: 'Outcome unknown', toolError: 'Error', interrupted: 'Interrupted', codeMode: 'Orchestrate tool calls',
    failed: 'Failed', cancelled: 'Cancelled', completed: 'Completed',
    image: 'Image', video: 'Video', audio: 'Audio', file: 'Attachment',
    downloadAttachment: 'Download attachment', unavailableAttachment: 'Attachment unavailable', downloadAlternateAttachment: 'Download delivered copy',
    preview: 'Interactive content', empty: 'No messages to share',
    widget: 'Widget', mcpApp: 'MCP App', webpage: 'Embedded webpage', parameters: 'Parameters',
    openWebpage: 'Open webpage', hostedWebpage: 'This page is hosted by the original session.',
    unavailableWebpage: 'This webpage has no shareable link.', appUpdated: 'Saved app update.',
    unavailable: 'No parameters are available in this history.', viewValue: 'Value',
  },
};

type Labels = (typeof copy)[keyof typeof copy];
type RecordValue = Record<string, unknown>;
type HtmlPart = { kind: 'message'; html: string; ordinaryReply: boolean }
  | { kind: 'divider' | 'error'; html: string } | SessionExportProcessPart;
type MessageSegment = ReturnType<typeof splitExportMedia>[number] | { type: 'embed'; embed: SessionExportWebEmbed };
export type SessionExportDiagramRender = (source: string) => Promise<string | undefined>;

const record = (value: unknown): RecordValue | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as RecordValue
    : undefined;
const text = (...values: unknown[]): string =>
  values.find((value): value is string => typeof value === 'string' && Boolean(value.trim())) ?? '';
const kind = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/[_-]/gu, '').toLowerCase() : '';
const records = (values: unknown): RecordValue[] =>
  Array.isArray(values) ? values.map(record).filter((value): value is RecordValue => Boolean(value)) : [];

function attachmentPresentation(resolve?: SessionExportAttachmentResolver): AttachmentPresentation {
  return { resolve, links: new Set(), previews: new Set() };
}

const toolCalls = new Set(['toolcall', 'tooluse', 'functioncall']);
const toolResults = new Set(['tool', 'toolresult', 'toolresponse', 'function']);
const chevron = '<svg class="process-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
const assistantIcon = '<svg viewBox="0 0 24 24" fill="currentColor" width="19" height="19" aria-hidden="true">' +
  '<path d="M10.5 3C11.8 8.8 13.2 10.2 19 11.5C13.2 12.8 11.8 14.2 10.5 20C9.2 14.2 7.8 12.8 2 11.5C7.8 10.2 9.2 8.8 10.5 3Z"/>' +
  '<path d="M19 2L19.9 4.6L22.5 5.5L19.9 6.4L19 9L18.1 6.4L15.5 5.5L18.1 4.6Z" opacity="0.65"/></svg>';
const userIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round" width="18" height="18" aria-hidden="true">' +
  '<circle cx="12" cy="8" r="3.25"/><path d="M5.5 20v-1.25a6.5 6.5 0 0 1 13 0V20"/></svg>';
const errorIcon = '<svg viewBox="0 0 24 24" fill="none" width="18" height="18" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/>' +
  '<path d="M12 7.5v6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
  '<circle cx="12" cy="17" r="1.2" fill="currentColor"/></svg>';

/** A reset clears the earlier desktop history. */
export async function inspectSessionExportHtml(
  messages: AsyncIterable<unknown>, { indexErrors, indexCompactions }: { indexErrors: boolean; indexCompactions: boolean },
) {
  let count = 0;
  let skip = 0;
  const errors = indexErrors ? createSessionExportErrorIndex() : undefined;
  const compactions = indexCompactions ? createSessionExportCompactionIndex() : undefined;
  for await (const value of messages) {
    count++;
    const row = record(value);
    if (!row || isTrustedPeerInput(row)) continue;
    if (readSessionExportReset(row)) {
      skip = count;
      errors?.clear();
      compactions?.clear();
      continue;
    }
    compactions?.add(row, count - 1);
    errors?.add(row, count - 1);
  }
  return { skip, errors, compactions };
}

function timeTag(value: unknown, formatter: Intl.DateTimeFormat): string {
  if (typeof value !== 'number' && typeof value !== 'string') return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return `<time datetime="${date.toISOString()}">${escapeHtml(formatter.format(date))}</time>`;
}

async function renderMarkdown(
  value: string,
  labels: Labels,
  renderDiagram?: SessionExportDiagramRender,
  attachments?: AttachmentPresentation,
): Promise<string> {
  const content = renderDiagram || attachments?.resolve
    ? await renderSessionExportMarkdownWithDiagrams(
        value, labels.image, labels.details, renderDiagram, labels.diagram, attachments,
      )
    : renderSessionExportMarkdown(value, labels.image, labels.details);
  return `<div class="markdown" dir="auto">${content}</div>`;
}

async function renderWebEmbed(
  embed: SessionExportWebEmbed, labels: Labels, renderHostedPreview?: SessionExportHostedPreviewRender,
): Promise<string> {
  const href = embed.kind === 'webpage' ? shareableSessionExportEmbedLink(embed.url) : undefined;
  const fallback = embed.fallbackText?.trim();
  const htmlPreview = embed.kind === 'hosted' ? await renderHostedPreview?.(embed.target) : undefined;
  return renderSurfaceCard({
    kind: 'webpage',
    title: embed.title || (href ? new URL(href).hostname : undefined),
    link: href ? { href, label: labels.openWebpage } : undefined,
    notice: htmlPreview || href ? undefined : embed.kind === 'hosted' ? labels.hostedWebpage : labels.unavailableWebpage,
    htmlPreview,
    previewHeight: embed.kind === 'hosted' ? embed.preferredHeight : undefined,
    fallback: fallback && !htmlPreview
      ? `<div class="surface-card-fallback markdown" dir="auto">${renderSessionExportMarkdown(fallback, labels.image, labels.details)}</div>`
      : undefined,
  }, labels);
}

function toolText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  return JSON.stringify(value, null, 2) ?? '';
}

function processCard(
  title: string,
  label: string,
  body: string,
  status?: SessionExportToolPart['status'],
  preview?: string,
): string {
  const caption = preview ?? label;
  const indicatorLabel = label ? ` role="img" aria-label="${escapeHtml(label)}"` : ' aria-hidden="true"';
  const titleText = escapeHtml(title);
  const captionText = escapeHtml(caption);
  return `<details class="process-item"><summary class="process-item-toggle">` +
    `<span class="process-status${status ? ` ${status === 'failed' ? 'error' : status}` : ''}"${indicatorLabel}></span>` +
    `<strong class="process-item-title" title="${titleText}">${titleText}</strong>` +
    (caption || preview !== undefined ? `<span class="process-item-summary" title="${captionText}">${captionText}</span>` : '') +
    `</summary><div class="disclosure-content"><div class="process-item-body">${body}</div></div></details>\n`;
}

const readRunId = (row: RecordValue) => {
  const marker = record(row.__openclaw);
  const metadata = record(row.metadata);
  return text(row.runId, row.run_id, marker?.runId, marker?.run_id, metadata?.runId, metadata?.run_id).trim() || undefined;
};

async function renderTool(
  value: RecordValue,
  result: boolean,
  labels: Labels,
  resolveAttachment?: SessionExportAttachmentResolver,
  parentRunId?: string,
  recordedSurface?: NativeInteractiveHistoryResult,
): Promise<SessionExportToolPart> {
  // A result's own message ID is not an invocation ID.
  const invocation = readToolEventInvocation(value, labels.tool);
  const metadata = record(value.metadata);
  const id = (result
    ? text(value.toolCallId, value.tool_call_id, value.toolUseId, value.tool_use_id, value.callId,
      metadata?.toolCallId, metadata?.tool_call_id, metadata?.toolUseId, metadata?.tool_use_id)
    : invocation.toolCallId)?.trim() || undefined;
  const runId = readRunId(value) ?? parentRunId;
  const name = invocation.name;
  const inputValue = invocation.input ?? resolveToolArguments(value);
  const inputRecord = record(inputValue);
  const title = text(value.title, inputRecord?.title) || name;
  if (!result) {
    const surfaceCall = readSurfaceCall(name, inputValue);
    if (surfaceCall?.kind === 'widget') return {
      kind: 'tool', phase: 'call', id, runId, title, body: '', surfaceCall,
      ...(id && value.id === id && value.name === 'dispatch_action' ? { nativeWidgetDispatch: true } : {}),
      parameterChars: toolText(surfaceCall.parameters).length + (surfaceCall.svgPreview?.length ?? 0) +
        (surfaceCall.htmlSource?.length ?? 0),
    };
    const displayInput = surfaceCall
      ? (surfaceCall.catalogId
        ? { id: surfaceCall.catalogId, args: surfaceCall.parameters }
        : surfaceCall.parameters)
      : inputValue;
    const displayRecord = record(displayInput);
    const input = typeof displayInput === 'object' && displayInput !== null && !Object.keys(displayInput).length
      ? ''
      : toolText(displayInput);
    const codeModeInput = name.toLowerCase() === 'exec' ? displayRecord
      : isNativeToolDispatcherName(name.toLowerCase()) && displayRecord?.id === 'openclaw:core:exec' ? record(displayRecord.args) : undefined;
    const summary = compactToolDisplayText(text(displayRecord?.title)) ||
      (typeof codeModeInput?.code === 'string' ? labels.codeMode : toolDisplayTarget(name, displayInput)) ||
      compactToolDisplayText(input);
    return {
      kind: 'tool', phase: 'call', id, runId, title, toolName: name, summary,
      body: input ? `<pre>${escapeHtml(input)}</pre>` : '',
      ...(isExecToolCall(name, inputValue) ? { nativeExec: true } : {}),
      ...(surfaceCall ? { surfaceCall } : {}),
    };
  }
  const normalized = !recordedSurface && id && isInteractiveHistoryToolName(name)
    ? normalizeToolEvent(value, name) : undefined;
  const surface = recordedSurface ?? readNativeInteractiveHistoryResult(value, name, id, normalized);
  const pairedWidget = surface ? undefined : readPairedWidgetResultCandidate(value, id, normalized);
  const content = surface
    ? surface.failed || surface.reference ? [] : [...records(surface.businessContent), ...records(value.content)]
    : records(value.content ?? record(value.result)?.content);
  const messageSeq = record(value.__openclaw)?.seq;
  const media = content.flatMap(block => {
    const item = readSessionExportHtmlMedia(block, true);
    if (!item) return [];
    const toolImage = readToolImageReference(block, messageSeq);
    // A surface can carry saved media, but an App's own paths are not attachment references.
    if (surface && !item.dataUrl && !toolImage) return [];
    return [{ media: surface ? { ...item, source: item.dataUrl, inlineSource: item.dataUrl } : item, toolImage }];
  });
  const hideTransport = !surface && isNativeMcpDispatcherTransport(value, name, id, normalized);
  const phase = normalizeToolTerminalStatus(value.phase ?? value.status, false);
  const statusFor = (failed: boolean | undefined, hasText = false): SessionExportToolPart['status'] => {
    if (failed && !(surface && phase === 'cancelled')) return 'failed';
    if (phase !== 'running') return phase;
    return name === 'sessions_yield' && !hasText ? undefined : 'completed';
  };
  const tool = { kind: 'tool', phase: 'result', id, runId, title, toolName: name } as const;
  const renderedMedia: RenderedMedia[] = [];
  const attachments = attachmentPresentation(resolveAttachment);
  for (const item of media) {
    const rendered = await renderSessionExportMedia(item.media, labels, attachments, { origin: item.toolImage });
    if (rendered) renderedMedia.push(rendered);
  }
  const mediaRows = renderSessionExportMediaRows(renderedMedia);
  if (surface) {
    const { businessContent, failed, ...surfaceResult } = surface;
    return {
      ...tool, body: mediaRows, status: statusFor(normalized?.failed || failed),
      surfaceResult, surfaceOutput: projectSurfaceOutput(businessContent),
    };
  }
  if (pairedWidget) {
    const { businessContent, failed, ...surfaceResult } = pairedWidget;
    const status = phase === 'cancelled' ? phase : failed || value.isError === false ? statusFor(failed) : undefined;
    return {
      ...tool, body: mediaRows, status,
      ...(status ? { pairedWidget: { surfaceResult, surfaceOutput: projectSurfaceOutput(businessContent) } } : {}),
    };
  }
  const projectResult = (pairedExec = false): SessionExportToolResultView => {
    if (hideTransport) return { body: mediaRows, status: statusFor(normalized?.failed) };
    const output = readSessionExportToolResult(value, {
      name, input: inputValue, mediaContent: media.length ? content : undefined, pairedExec,
    });
    const displayed = output.output ? `<pre>${output.outputHtml ?? escapeHtml(output.output)}</pre>` : '';
    const error = output.error && output.error !== output.output
      ? `<pre class="tool-error">${output.errorHtml ?? escapeHtml(output.error)}</pre>`
      : '';
    const outputText = displayed + error;
    const status = statusFor(output.failed, Boolean(output.output?.trim() || output.error?.trim()));
    return outputText
      ? { status, body: renderSessionExportToolOutput(outputText, labels) + mediaRows, textPreview: true }
      : { status, body: mediaRows };
  };
  // An outer dispatcher result may have the exec identity only on its paired call.
  const usePairedExec = !hideTransport && id && isNativeToolDispatcherName(name) && inputValue === undefined;
  return {
    ...tool, ...projectResult(),
    ...(usePairedExec ? { pairedExecView: () => projectResult(true) } : {}),
    ...(renderedMedia.some(item => item.hasNativeImageArtifact) ? { hasNativeImageArtifact: true } : {}),
  };
}

function renderInteractiveTool(
  { title, call, result }: PairedToolPart, labels: Labels, branding?: SessionExportMcpAppBranding,
  htmlPreview?: SessionExportHtmlPreview,
): string {
  const surface = result?.surfaceResult;
  const status = result?.status;
  return renderSurfaceCard({
    kind: surface?.kind ?? 'widget',
    title: text(surface?.title, title !== call?.surfaceCall?.toolName ? title : ''),
    icons: surface?.appIdentity ? resolveSessionExportMcpAppIcons(branding, surface.appIdentity) : undefined,
    status: status ? { kind: status, label: labels[status] } : undefined,
    parameters: call?.surfaceCall?.parameters,
    output: result?.surfaceOutput,
    media: surface ? result?.body : undefined,
    svgPreview: !htmlPreview && surface?.kind === 'widget' && status === 'completed' ? call?.surfaceCall?.svgPreview : undefined,
    htmlPreview,
    notice: surface?.reference ? labels.appUpdated : undefined,
  }, labels);
}

function renderProcessTool(
  { title, call, result }: PairedToolPart, labels: Labels, markTextPreview: () => void,
): string {
  const resultView = call?.nativeExec && result?.pairedExecView ? result.pairedExecView() : result;
  const resultStatus = resultView?.status;
  if (call?.surfaceCall?.kind === 'widget') {
    return processCard(
      surfaceTitle(text(title !== call.surfaceCall.toolName ? title : '')) || labels.widget,
      resultStatus ? labels[resultStatus] : '',
      renderInteractiveTool({ kind: 'tool', title, call, result }, labels),
      resultStatus,
    );
  }
  const input = call?.body || `<p class="process-tool-empty">${labels.noParameters}</p>`;
  const output = resultView?.body || `<p class="process-tool-empty">${labels.noOutput}</p>`;
  const body = `<section><h3>${labels.input}</h3>${input}</section>` +
    (result ? `<section${resultStatus === 'failed' ? ' class="failed-tool-result"' : ''}><h3>${labels.output}</h3>${output}</section>` : '');
  const displayTitle = resolveToolDisplay(call?.toolName ?? result?.toolName ?? title).title;
  const stateLabel = resultStatus === 'failed' ? labels.toolError
    : resultStatus === 'cancelled' ? labels.interrupted
      : resultStatus === 'completed' ? labels.completed : labels.unknownOutcome;
  if (resultView?.textPreview) markTextPreview();
  return processCard(displayTitle, stateLabel, body, resultStatus, call?.summary ?? '');
}

function* renderProcessItems(
  parts: readonly SessionExportProcessPart[], labels: Labels, markTextPreview: () => void,
): Generator<string | PairedToolPart> {
  for (const group of groupSessionExportProcessParts(parts)) {
    if (group.kind === 'surface') {
      yield group.item;
      continue;
    }
    if (group.kind === 'process') {
      yield group.html;
      continue;
    }
    // The outer process disclosure already covers native artifact previews in desktop history.
    const showSummary = !group.items.some(item => item.kind === 'tool' && item.result?.hasNativeImageArtifact);
    if (showSummary) {
      const thinking = group.items.filter(item => item.kind === 'thinking').length;
      const metrics = [[labels.thinking, thinking], [labels.tool, group.items.length - thinking]] as const;
      yield '<details class="process-summary-group"><summary class="process-summary-group-toggle">' +
        '<span class="process-summary-metrics">' +
        metrics.filter(([, count]) => count > 0).map(([label, count]) =>
          `<span class="process-summary-metric"><span>${label}</span> <span class="process-summary-count">${count}</span></span>`,
        ).join(' ') + `</span>${chevron}</summary><div class="disclosure-content">`;
    }
    yield '<div class="process-summary-group-items" role="list">';
    for (const item of group.items) {
      if (item.kind === 'thinking') markTextPreview();
      yield '<div role="listitem">' +
        (item.kind === 'thinking' ? item.html : renderProcessTool(item, labels, markTextPreview)) + '</div>';
    }
    yield showSummary ? '</div></div></details>\n' : '</div>\n';
  }
}

async function* renderMessage(
  value: RecordValue,
  labels: Labels,
  timeFormat: Intl.DateTimeFormat,
  includeError: (diagnostic: string) => boolean,
  renderDiagram?: SessionExportDiagramRender,
  resolveAttachment?: SessionExportAttachmentResolver,
  renderHostedPreview?: SessionExportHostedPreviewRender,
): AsyncGenerator<HtmlPart> {
  const marker = record(value.__openclaw);
  const roleName = kind(value.role);
  const runId = readRunId(value);
  const timestamp = timeTag(value.timestamp ?? marker?.recordTimestampMs ?? marker?.timestamp, timeFormat);
  const diagnostic = readSessionExportErrorText(value);
  const errorRow = (): HtmlPart => ({
    kind: 'error',
    html: `<article class="message message-error" aria-label="${labels.toolError}">` +
      `<span class="avatar error-avatar" aria-hidden="true">${errorIcon}</span><div class="message-body">` +
      renderSessionExportErrorPreview(diagnostic, labels) +
      (timestamp ? `<footer class="message-meta">${timestamp}</footer>` : '') + '</div></article>\n',
  });
  async function* renderAttachedTools(): AsyncGenerator<HtmlPart> {
    for (const attached of records(value.__justdoAttachedToolMessages)) {
      if (toolResults.has(kind(attached.role)))
        yield await renderTool(attached, true, labels, resolveAttachment, runId);
    }
  }
  const failure = readSessionExportFailure(value);
  if (isNativeFailedRunMessage(value) || failure?.emptyContent) {
    yield* renderAttachedTools();
    if (diagnostic && includeError(diagnostic)) yield errorRow();
    return;
  }
  if (roleName === 'custom') {
    for (const { call, result, interactive } of readNativeNestedInteractiveToolPairs(value)) {
      yield await renderTool(call, false, labels, resolveAttachment, runId);
      yield await renderTool(result, true, labels, resolveAttachment, runId, interactive);
    }
    return;
  }
  if (toolResults.has(roleName) || toolCalls.has(roleName)) {
    const isResult = toolResults.has(roleName);
    const reference = isResult ? readSessionExportAppReference(value) : undefined;
    const surface: NativeInteractiveHistoryResult | undefined = reference && {
      kind: 'mcp-app', title: reference.title, appIdentity: reference.appIdentity, reference: true,
    };
    yield await renderTool(value, isResult, labels, resolveAttachment, runId, surface);
    return;
  }
  if (roleName !== 'user' && roleName !== 'assistant' && roleName !== 'system') return;
  const role = roleName;
  const roleIcon = role === 'assistant' ? assistantIcon : role === 'user' ? userIcon : '';
  const avatar = roleIcon ? `<span class="avatar" aria-hidden="true">${roleIcon}</span>` : '';
  const stopReason = kind(value.stopReason ?? value.stop_reason);
  let projectFailureSummary = role === 'assistant' && stopReason === 'error' && !failure?.restoredPartial;
  const commentary = role === 'assistant' && kind(value.phase) !== 'finalanswer' &&
    stopReason !== 'error' && stopReason !== 'aborted' &&
    (value.phase === 'commentary' || record(value.openclawStreamFallback)?.source === 'segment' ||
      stopReason === 'tooluse');
  const modelName = role === 'assistant' && value.openclawDeliveryMirror === undefined
    ? readModelRef(value)
    : null;
  const defaultSender = role === 'system' ? labels.system : labels.messageSender[role];
  const sender = escapeHtml(modelName && !isGatewayInjectedModelRef(modelName) ? modelName : defaultSender);
  const footer = timestamp
    ? `<footer class="message-meta"><span class="message-sender" title="${sender}">${sender}</span>` +
      `<span aria-hidden="true">·</span>${timestamp}</footer>`
    : '';
  const attachments = attachmentPresentation(resolveAttachment);
  const blocks = records(value.content);
  const ordinaryReply = role === 'assistant' && !commentary && !failure?.restoredPartial &&
    record(value.openclawStreamFallback)?.source !== 'segment' &&
    stopReason !== 'tooluse' && stopReason !== 'error' && stopReason !== 'aborted' &&
    value.endTurn !== false && value.channel !== 'commentary' && value.openclawDeliveryMirror === undefined &&
    !runId?.startsWith('announce:v1:') && !isGatewayInjectedModelRef(modelName) &&
    !blocks.some(block => toolCalls.has(kind(block.type)));
  const fallbackText = Array.isArray(value.content) ? '' : text(value.content, value.text);
  const mediaByBlock = new Map(blocks.flatMap(block => {
    const media = readSessionExportHtmlMedia(block, true);
    return media ? [[block, media] as const] : [];
  }));
  type MediaOrigin = 'inbound' | 'delivery';
  const declaredMedia: { attachment: RecordValue; origin?: MediaOrigin }[] = [
    ...records(value.attachments).map(attachment => ({ attachment })),
    ...getTranscriptMedia(value).map(({ path, inbound, ...metadata }) => ({
      attachment: { ...metadata, url: value.role === 'user' && inbound ? inbound : path },
      origin: value.role === 'user' && inbound ? 'inbound' as const : undefined,
    })),
    ...(role === 'assistant' ? assistantMediaUrls(value).map(url => ({ attachment: { url }, origin: 'delivery' as const })) : []),
  ];
  const references = declaredMedia.flatMap(({ attachment, origin }) => {
    const media = readSessionExportHtmlMedia({ type: 'attachment', attachment }, true);
    return media ? [{ media, origin }] : [];
  });
  const companions = new Map(readSessionExportAttachmentCompanions(value).map(item => [item.originalPath, item]));
  const inboundBySource = new Map(references.filter(item => item.origin === 'inbound').map(({ media }) => [media.source, media]));
  const preferredMedia = new Map<string, ExportMedia>();
  for (const media of [...mediaByBlock.values(), ...references.map(item => item.media)]) {
    const key = mediaSourceKey(media.source);
    if (!key) continue;
    const previous = preferredMedia.get(key);
    if (!previous) preferredMedia.set(key, media);
    else preferredMedia.set(key, {
      ...previous,
      label: previous.label ?? media.label,
      filename: previous.filename ?? media.filename,
      mimeType: previous.mimeType ?? media.mimeType,
      kind: previous.kind === 'file' ? media.kind : previous.kind,
    });
  }
  const projectText = (raw: string) => {
    const projection = role === 'assistant'
      ? partitionAssistantDisplayText(raw)
      : { text: stripInboundMetadata(stripEnvelope(stripInternalRuntimeContext(raw))), thinking: '' };
    const visible = role === 'assistant' ? stripOpenClawLogHintText(projection.text) : projection.text;
    const displayText = visible.replaceAll('[[audio_as_voice]]', '');
    // The optional recovery is a public text/Thinking projection, without file access.
    const segments: MessageSegment[] = failure?.restoredPartial
      ? [{ type: 'text' as const, text: displayText }]
      : role === 'assistant'
        ? splitSessionExportWebEmbeds(displayText).flatMap<MessageSegment>(segment =>
            segment.type === 'embed' ? [segment] : splitExportMedia(segment.text),
          )
        : splitExportMedia(displayText);
    return { thinking: projection.thinking, segments };
  };
  const readBlockText = (block: RecordValue) => ['text', 'inputtext', 'outputtext'].includes(kind(block.type))
    ? text(block.text, block.content) : undefined;
  const readThought = (block: RecordValue, type: string) => type === 'thinking' || type === 'reasoning'
    ? stripInternalRuntimeContext(text(block.thinking, block.reasoning, block.text, block.content))
    : '';
  const isSurface = (type: string) => type === 'widget' || type === 'canvas' || type === 'mcpapp';
  const listedSources = new Set<string>();
  const listLine = /(?:^|\n) {0,3}(?:-|\d+\.)[\t ]+MEDIA[\t ]*:/iu;
  if (!failure?.restoredPartial && (listLine.test(fallbackText) || blocks.some(block => listLine.test(readBlockText(block) ?? '')))) {
    const continuous: string[] = [];
    if (fallbackText) continuous.push(fallbackText);
    const noteListed = () => {
      if (!continuous.length) return;
      for (const segment of projectText(continuous.join('\n')).segments) {
        if (segment.type === 'media' && segment.listMarker) listedSources.add(segment.url);
      }
      continuous.length = 0;
    };
    for (const block of blocks) {
      const raw = readBlockText(block);
      if (raw !== undefined) {
        continuous.push(raw);
        continue;
      }
      const type = kind(block.type);
      if (mediaByBlock.has(block) || isSurface(type) ||
        (role === 'assistant' && (toolCalls.has(type) || toolResults.has(type) || readThought(block, type)))) noteListed();
    }
    noteListed();
  }
  const body: string[] = [];
  const pendingMedia: RenderedMedia[] = [];
  const pendingText: string[] = [];
  const thoughts: SessionExportProcessPart[] = [];
  let hasMedia = false;
  let hasText = false;
  const appendMedia = async (media: ExportMedia, origin?: MediaOrigin, listMarker?: string) => {
    const key = mediaSourceKey(media.source);
    if (key && !listMarker && listedSources.has(key) && !media.inlineSource && !media.dataUrl) return;
    const canonicalInbound = listMarker && inboundBySource.get(key);
    const item = await renderSessionExportMedia(canonicalInbound || media, labels, attachments, {
      origin: canonicalInbound ? 'inbound' : origin, listMarker, companion: key ? companions.get(key) : undefined,
    });
    if (!item) return;
    hasMedia = true;
    pendingMedia.push(item);
  };
  const flushMedia = () => {
    if (!pendingMedia.length) return;
    body.push(renderSessionExportMediaRows(pendingMedia));
    pendingMedia.length = 0;
  };
  const flushText = async () => {
    if (!pendingText.length) return;
    const projection = projectText(pendingText.join('\n'));
    const thought = stripInternalRuntimeContext(projection.thinking);
    if (thought) thoughts.push({
      kind: 'thinking',
      html: renderSessionExportThinking(await renderMarkdown(thought, labels, renderDiagram), labels),
    });
    const segments = projection.segments;
    if (role === 'assistant') {
      const prose = segments.filter(segment => segment.type === 'text');
      const first = prose[0];
      if (first && projectFailureSummary) {
        first.text = projectProviderFailureText(first.text);
        projectFailureSummary = false;
      }
      const last = prose.at(-1);
      if (last) last.text = stripAssistantControlReply(last.text, prose.length === 1);
    }
    for (const segment of segments) {
      if (segment.type === 'media') {
        const media = readSessionExportHtmlMedia({ type: 'attachment', url: segment.url }, true);
        const preferred = preferredMedia.get(segment.url);
        if (media) await appendMedia(preferred ? {
          ...media, label: preferred.label ?? media.label, filename: preferred.filename,
          mimeType: preferred.mimeType, kind: preferred.kind,
        } : media, undefined, segment.listMarker);
      } else if (segment.type === 'embed') {
        flushMedia();
        hasMedia = true;
        body.push(await renderWebEmbed(segment.embed, labels, renderHostedPreview));
      } else if (segment.text.trim()) {
        flushMedia();
        hasText = true;
        body.push(await renderMarkdown(segment.text, labels, renderDiagram, failure?.restoredPartial ? undefined : attachments));
      }
    }
    pendingText.length = 0;
  };
  const renderBubble = async (): Promise<HtmlPart[]> => {
    await flushText();
    flushMedia();
    const parts: HtmlPart[] = thoughts.splice(0);
    if (!body.length) return parts;
    const contents = body.join('');
    body.length = 0;
    const textReply = ordinaryReply && hasText && !hasMedia;
    hasText = false;
    if (commentary && !hasMedia) {
      parts.push({ kind: 'process', html: `<div class="process-commentary">${contents}</div>\n` });
      return parts;
    }
    const html = `<article class="message ${role}" aria-label="${labels[role]}">${avatar}` +
      `<div class="message-body"><div class="bubble">${contents}</div>${footer}</div></article>\n`;
    hasMedia = false;
    parts.push({ kind: 'message', html, ordinaryReply: textReply });
    return parts;
  };
  if (fallbackText) pendingText.push(fallbackText);
  for (const block of blocks) {
    const type = kind(block.type);
    const raw = readBlockText(block);
    if (raw !== undefined) {
      pendingText.push(raw);
      continue;
    }
    if (role === 'assistant') {
      const isCall = toolCalls.has(type);
      const isResult = toolResults.has(type);
      const thought = readThought(block, type);
      if (isCall || isResult || thought) {
        yield* await renderBubble();
        yield thought
          ? {
            kind: 'thinking',
            html: renderSessionExportThinking(await renderMarkdown(thought, labels, renderDiagram), labels),
          }
          : await renderTool(block, isResult, labels, resolveAttachment, runId);
        continue;
      }
    }
    const media = mediaByBlock.get(block);
    if (media) {
      await flushText();
      await appendMedia(media);
    } else if (isSurface(type)) {
      await flushText();
      flushMedia();
      hasMedia = true;
      const surfaceKind = type === 'widget' ? 'widget' : type === 'mcpapp' ? 'mcp-app' : undefined;
      const webpage = role === 'assistant' ? readSessionExportCanvasEmbed(block) : undefined;
      body.push(webpage ? await renderWebEmbed(webpage, labels, renderHostedPreview)
        : renderSurfacePlaceholder(text(block.title, block.name), labels, surfaceKind));
    }
  }
  await flushText();
  for (const { media, origin } of references) {
    await appendMedia(media, origin);
  }
  flushMedia();
  yield* await renderBubble();
  yield* renderAttachedTools();
  if (diagnostic && includeError(diagnostic)) yield errorRow();
}

export async function* renderSessionExportHtml(
  { title, createdAt, language, renderDiagram, resolveAttachment, presentation, mcpAppBranding, renderHtmlPreview, renderHostedPreview, runTimings }: {
    title: string;
    createdAt: number;
    language: 'zh' | 'en';
    renderDiagram?: SessionExportDiagramRender;
    renderHtmlPreview?: SessionExportHtmlPreviewRender;
    renderHostedPreview?: SessionExportHostedPreviewRender;
    resolveAttachment?: SessionExportAttachmentResolver;
    presentation?: Awaited<ReturnType<typeof inspectSessionExportHtml>>;
    mcpAppBranding?: SessionExportMcpAppBranding;
    runTimings?: readonly SessionRunTiming[];
  },
  messages: AsyncIterable<unknown>,
): AsyncGenerator<string> {
  const labels = copy[language];
  const heading = escapeHtml(title);
  const locale = language === 'zh' ? 'zh-CN' : 'en';
  const headerTime = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const messageTime = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
  const csp = `default-src 'none'; script-src '${sessionExportDisclosureScriptHash}'; style-src 'unsafe-inline'; ` +
    "img-src data: file:; media-src data: file:; font-src data:; base-uri 'none'; form-action 'none'";
  yield `<!doctype html>\n<html lang="${locale}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer">` +
    `<title>${heading}</title><style>${sessionExportHtmlStyles}</style></head><body>\n` +
    `<header class="titlebar"><div class="titlebar-inner"><div class="titlebar-info"><h1>${heading}</h1>` +
    `${timeTag(createdAt, headerTime)}</div><div class="titlebar-actions">` +
    renderSessionExportThemePicker(labels.themePicker, language) + renderSessionExportProcessToggle(labels) +
    `</div></div></header><main class="chat" id="chat-content">\n`;
  const processParts: SessionExportProcessPart[] = [];
  let processChars = 0;
  let processRunId: string | undefined;
  const summaries = new Map<string, RunProcessSummary | undefined>();
  for (const receipt of runTimings ?? []) {
    if (receipt.rootRunId) {
      summaries.set(receipt.rootRunId, summaries.has(receipt.rootRunId) || receipt.state === 'running'
        ? undefined : readRunProcessSummary(receipt));
    }
  }
  for (const [runId, summary] of summaries) if (!summary) summaries.delete(runId);
  let openProcess = false;
  let hasContent = false;
  let hasDisclosureControls = false;
  const markTextPreview = () => { hasDisclosureControls = true; };
  function* closeProcess() {
    if (!openProcess) return;
    openProcess = false;
    yield '</div></div></details>\n';
  }
  async function* flushProcessItems(replyRunId?: string) {
    // A surface opens its own visible row. A long batch may already have
    // streamed its heading before the next visible reply reaches the exporter.
    const summary = !openProcess && replyRunId && replyRunId === processRunId &&
      !processParts.some(part => part.kind === 'tool' && (part.surfaceResult || part.pairedWidget))
      ? summaries.get(replyRunId) : undefined;
    for (const item of renderProcessItems(processParts, labels, markTextPreview)) {
      if (typeof item !== 'string') {
        yield* closeProcess();
        const source = item.result?.surfaceResult?.kind === 'widget' && item.result.status === 'completed' &&
          !item.result.body ? item.call?.surfaceCall?.htmlSource : undefined;
        const preview = source ? await renderHtmlPreview?.(source) : undefined;
        yield `<div class="timeline-surface">${renderInteractiveTool(item, labels, mcpAppBranding, preview)}</div>\n`;
        continue;
      }
      if (!openProcess) {
        hasDisclosureControls = true;
        if (summary) summaries.delete(summary.runId);
        yield '<details class="process"><summary class="process-toggle">' +
          `<span class="avatar process-avatar" aria-hidden="true">${assistantIcon}</span>` +
          `<span class="process-trigger"><span>${escapeHtml(formatRunProcessSummary(summary, language))}</span>` +
          `${chevron}</span></summary>` +
          '<div class="disclosure-content"><div class="process-items">\n';
        openProcess = true;
      }
      yield item;
    }
    processParts.length = 0;
    processChars = 0;
    processRunId = undefined;
  }
  let messageIndex = presentation?.skip ?? 0;
  for await (const message of messages) {
    const index = messageIndex++;
    const row = record(message);
    if (!row || isTrustedPeerInput(row)) continue;
    const runIds = summaries.size ? readNativeMessageRunIds(row) : [];
    const nativeRunId = runIds.length === 1 && summaries.get(runIds[0]) &&
      [...records(row.content), ...records(row.__justdoAttachedToolMessages)].every(child =>
        readNativeMessageRunIds(row, child).length === 1,
      ) ? runIds[0] : undefined;
    const includeError = (diagnostic: string) => presentation?.errors?.includes(row, index, diagnostic) ?? true;
    const compaction = readCompactionDisplay(row.__openclaw);
    const parts: AsyncIterable<HtmlPart> | readonly HtmlPart[] = compaction
      ? [{ kind: presentation?.compactions?.folds(index) ? 'process' : 'divider', html: renderSessionExportCompaction(compaction, language) }]
      : renderMessage(row, labels, messageTime, includeError, renderDiagram, resolveAttachment, renderHostedPreview);
    for await (const part of parts) {
      hasContent = true;
      if (part.kind === 'error') markTextPreview();
      if (part.kind === 'process' || part.kind === 'thinking' || part.kind === 'tool') {
        const size = part.kind === 'tool'
          ? part.body.length + (part.surfaceOutput?.length ?? 0) + (part.parameterChars ?? 0)
          : part.html.length;
        // Keep large histories streamed even when many tools belong to one turn.
        const full = processParts.length > 0 && (processParts.length >= 128 || processChars + size >= 8_000_000);
        const completesPair = full && completesBufferedToolPair(processParts, part);
        if (full && !completesPair)
          yield* flushProcessItems();
        processRunId = !processParts.length || processRunId === nativeRunId ? nativeRunId : undefined;
        processParts.push(part);
        processChars += size;
        if (completesPair) yield* flushProcessItems();
        continue;
      }
      yield* flushProcessItems(part.kind === 'message' && part.ordinaryReply ? nativeRunId : undefined);
      yield* closeProcess();
      yield part.html;
    }
  }
  yield* flushProcessItems();
  yield* closeProcess();
  if (!hasContent) yield `<p class="empty">${labels.empty}</p>\n`;
  yield '</main>';
  if (hasDisclosureControls) yield `<script>${sessionExportDisclosureScript}</script>`;
  yield '</body></html>\n';
}
