import { isNativeToolDispatcherName, NativeWidgetToolIdentity } from '@shared/plugins/nativeIds';

import { stripEmbedShortcodes } from './embed-shortcodes';

/** Native descriptors are admitted only from an identified show_widget result. */
export type NativeCanvasPreview = {
  kind: 'canvas';
  surface: 'assistant_message';
  render: 'native';
  docId: string;
  viewId: string;
  toolCallId: string;
  title?: string;
  preferredHeight?: number;
};

const nativePreviews = new WeakSet<object>();
const DOCUMENT_ID = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,256}$/;
const MAX_DESCRIPTOR_CHARS = 32_768;
const FAILED_STATUSES = new Set([
  'error',
  'failed',
  'failure',
  'timeout',
  'timed_out',
  'blocked',
  'denied',
  'forbidden',
  'approval-unavailable',
  'disabled',
  'aborted',
  'cancelled',
  'canceled',
  'interrupted',
  'killed',
  'invalid',
  'unavailable',
]);

export function isNativeCanvasPreview(value: unknown): value is NativeCanvasPreview {
  return Boolean(value && typeof value === 'object' && nativePreviews.has(value));
}

export function isNativeWidgetFallbackPreview(
  value: unknown,
  docIds: ReadonlySet<string>,
): boolean {
  const preview = record(value);
  if (
    preview?.kind !== 'canvas' ||
    preview.render !== 'url' ||
    Object.prototype.hasOwnProperty.call(preview, 'mcpApp') ||
    typeof preview.url !== 'string'
  )
    return false;
  const document = preview.url.match(
    /^\/__openclaw__\/canvas\/documents\/([A-Za-z0-9._-]{1,256})\/index\.html$/,
  );
  return Boolean(document && DOCUMENT_ID.test(document[1]) && docIds.has(document[1]));
}

/** Suppress only exact Widget fallbacks; ambiguous bare references remain visible. */
export function stripNativeWidgetFallbacks(
  text: string,
  docIds: ReadonlySet<string>,
  appIds: ReadonlySet<string> = new Set(),
): string {
  if (!docIds.size || !text.toLowerCase().includes('[embed')) return text;
  return stripEmbedShortcodes(text, attributes =>
    isNativeWidgetFallbackAttributes(attributes, docIds, appIds),
  );
}

export function isNativeWidgetFallbackAttributes(
  attributes: Readonly<Record<string, string>>,
  docIds: ReadonlySet<string>,
  appIds: ReadonlySet<string>,
): boolean {
  const ref = attributes.ref ?? attributes.viewid;
  const url = attributes.url;
  if (url === undefined) return Boolean(ref && docIds.has(ref) && !appIds.has(ref));
  const document = url.match(
    /^\/__openclaw__\/canvas\/documents\/([A-Za-z0-9._-]{1,256})\/index\.html$/,
  );
  return Boolean(document && DOCUMENT_ID.test(document[1]) && docIds.has(document[1]));
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function jsonRecord(text: string): Record<string, unknown> | undefined {
  try {
    return record(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function failed(value: Record<string, unknown> | undefined): boolean {
  return Boolean(
    value &&
    (value.isError === true ||
      value.ok === false ||
      value.success === false ||
      value.timedOut === true ||
      value.error ||
      (typeof value.status === 'string' &&
        FAILED_STATUSES.has(value.status.trim().toLowerCase())) ||
      (value.exitCode !== undefined && value.exitCode !== 0)),
  );
}

export function isNativeWidgetDispatch(name: unknown, args: unknown): boolean {
  return name === 'dispatch_action' && record(args)?.id === NativeWidgetToolIdentity.catalogId;
}

/** The locked dispatcher projects exactly one native Widget text block. */
export function readDispatchedWidgetOutput(content: unknown): string | undefined {
  if (!Array.isArray(content) || content.length !== 1) return;
  const block = record(content[0]);
  return block?.type === 'text' && typeof block.text === 'string' ? block.text : undefined;
}

/** Callers must be the canonical Tool timeline or a tool-role history record. */
export function decodeNativeWidgetPayload(
  output: string | undefined,
  toolName: string | undefined,
  toolCallId: string | undefined,
  widgetDispatchSucceeded = false,
): Record<string, unknown> | undefined {
  const dispatcher = isNativeToolDispatcherName(toolName);
  if (
    (toolName !== NativeWidgetToolIdentity.directName && !dispatcher) ||
    !toolCallId?.trim() ||
    toolCallId.length > 256 ||
    !output ||
    output.length > MAX_DESCRIPTOR_CHARS
  )
    return;
  let payload = jsonRecord(output);
  if (failed(payload)) return;
  // The caller attests an exact successful Widget dispatch with the same outer call ID.
  const pairedNativeOutput = toolName === 'dispatch_action' && widgetDispatchSucceeded &&
    payload && !('tool' in payload) && !('result' in payload);
  if (dispatcher && !pairedNativeOutput) {
    // Only the native dispatch result from the exact core tool grants Canvas authority.
    const tool = record(payload?.tool);
    const result = record(payload?.result);
    if (
      tool?.id !== NativeWidgetToolIdentity.catalogId ||
      tool.name !== NativeWidgetToolIdentity.directName ||
      tool.source !== NativeWidgetToolIdentity.catalogSource ||
      !Array.isArray(result?.content) ||
      failed(result)
    )
      return;
    payload = record(result.details);
    // The persisted dispatch_action result omits details. show_widget returns its
    // descriptor as one native JSON text item in this projection.
    if (toolName === 'dispatch_action' && result.details === undefined && result.content.length === 1) {
      const item = record(result.content[0]);
      if (item?.type === 'text' && typeof item.text === 'string') payload = jsonRecord(item.text);
    }
  }
  if (failed(payload)) return;
  return payload;
}

export function decodeNativeCanvasResult(
  output: string | undefined,
  toolName: string | undefined,
  toolCallId: string | undefined,
  widgetDispatchSucceeded = false,
): NativeCanvasPreview | undefined {
  const payload = decodeNativeWidgetPayload(output, toolName, toolCallId, widgetDispatchSucceeded);
  const presentation = record(payload?.presentation);
  const view = record(payload?.view);
  if (
    payload?.boardWidgetName !== undefined ||
    view?.boardWidgetName !== undefined ||
    payload?.kind !== 'canvas' ||
    presentation?.target !== 'assistant_message' ||
    presentation.sandbox !== 'scripts' ||
    typeof view?.id !== 'string' ||
    !DOCUMENT_ID.test(view.id)
  )
    return;
  // A URL is informational. Never navigate to it or derive document authority from it.
  const preview: NativeCanvasPreview = {
    kind: 'canvas',
    surface: 'assistant_message',
    render: 'native',
    docId: view.id,
    viewId: view.id,
    toolCallId: toolCallId!,
    ...(typeof presentation.title === 'string' ? { title: presentation.title.slice(0, 200) } : {}),
  };
  nativePreviews.add(preview);
  return preview;
}
