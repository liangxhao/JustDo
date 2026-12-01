/**
 * Message normalization utilities for chat rendering.
 */
import { type BrowserAnnotationDisplay } from '@shared/browser/browserAnnotation';
import { isWebBrowserLink } from '@shared/browser/browserLinkOpening';
import { parseBrowserAnnotationPrompt } from '@shared/browser/browserMessageContext';
import {
  type BrowserRecordingDraft,
  parseRecordingContext,
  serializeRecording,
} from '@shared/browser/browserRecording';
import { readRecordingNetworkSummary } from '@shared/browser/browserRecordingNetwork';
import { parseCoworkSessionKey } from '@shared/cowork/sessionKey';
import {
  isInvalidManagedAssistantDelivery,
  isLocalAssistantDeliverableSource,
  unwrapAssistantDeliverableSource,
} from '@shared/openclaw/assistantDeliverables';
import { modelRefFromIdentity, normalizeModelRef } from '@shared/providers/modelRef';

import {
  pluginMessagePresentation,
  pluginMessageText,
  pluginReplyMirror,
} from '@/features/plugins/app/messagePresentation';
import { getTranscriptMedia } from '@/libs/openclaw-chat/attachments';
import { stripOpenClawLogHintText } from '@/libs/openclaw-chat/pipeline/system-message-display';
import { stripInboundMetadata } from '@/libs/openclaw-chat/shims/backend-helpers';
import {
  isToolCallContentType,
  isToolResultContentType,
  resolveToolBlockArgs,
} from '@/libs/openclaw-chat/shims/backend-helpers';
import { splitMediaFromOutput } from '@/libs/openclaw-chat/shims/backend-helpers';
import { parseInlineDirectives } from '@/libs/openclaw-chat/shims/backend-helpers';
import { mediaKindFromMime } from '@/libs/openclaw-chat/shims/media-core';
import type { GatewayMessage, MessageContentItem, NormalizedMessage } from '@/libs/openclaw-chat/types';
import { i18nService } from '@/services/i18n';

import { stripAppInput } from '../../../../../plugins/extensions/runtime-services/contracts/app-input';
import { normalizeEmbedHeight, previewFromEmbedShortcode } from './embed-presentation';
import { scanEmbedShortcodes } from './embed-shortcodes';
import { isNativeCanvasPreview } from './native-canvas';
import { partitionTaggedReasoning } from './tagged-reasoning';
export {
  isToolResultMessage,
  normalizeRoleForGrouping,
} from '@/libs/openclaw-chat/pipeline/role-normalizer';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function isTrustedPeerInput(message: unknown): boolean {
  const raw = asRecord(message);
  const provenance = asRecord(raw?.provenance);
  return (
    (raw?.role === 'user' || raw?.role === 'assistant') &&
    provenance?.kind === 'inter_session' &&
    ['collaboration_send', 'sessions_send'].includes(String(provenance.sourceTool))
  );
}

const subagentInputSender = Symbol('subagentInputSender');

/** Attach a sender to the display copy without adding native provenance. */
export function withSubagentInputSender(
  message: GatewayMessage,
  initialTaskParentKey?: string,
): GatewayMessage {
  const sourceKey = initialTaskParentKey ??
    (isTrustedPeerInput(message) ? asRecord(message.provenance)?.sourceSessionKey : undefined);
  const agentId = typeof sourceKey === 'string'
    ? /^agent:([^:]+):.+$/.exec(sourceKey.trim())?.[1]
    : undefined;
  return agentId ? { ...message, [subagentInputSender]: agentId } : message;
}

/** Optional native-input presentation is registered by its current plugin. */
export const isTeamDiscussionInput = (message: unknown): boolean =>
  pluginMessagePresentation(message) !== undefined;

/** Optional plugin delivery mirrors are projected only by the admitted owner. */
export const isPluginReplyMirror = (message: unknown): boolean => pluginReplyMirror(message);

function pickTrimmedString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

function coerceBrowserAnnotation(value: unknown): BrowserAnnotationDisplay | null {
  const annotation = asRecord(value);
  if (!annotation) return null;
  const title = typeof annotation.title === 'string' ? annotation.title.slice(0, 120) : '';
  const displayUrl =
    typeof annotation.displayUrl === 'string' ? annotation.displayUrl.slice(0, 300) : '';
  const comment =
    typeof annotation.comment === 'string' ? annotation.comment.trim().slice(0, 2_000) : '';
  const markedRegionCount =
    typeof annotation.markedRegionCount === 'number' &&
    Number.isFinite(annotation.markedRegionCount)
      ? Math.max(0, Math.min(8, Math.floor(annotation.markedRegionCount)))
      : 0;
  const elementRecord = asRecord(annotation.element);
  const rectRecord = asRecord(elementRecord?.rect);
  const hasRect =
    rectRecord &&
    [rectRecord.x, rectRecord.y, rectRecord.width, rectRecord.height].every(
      item => typeof item === 'number' && Number.isFinite(item),
    );
  const element =
    elementRecord && hasRect && typeof elementRecord.tag === 'string' && elementRecord.tag
      ? {
          tag: elementRecord.tag.slice(0, 40),
          id: typeof elementRecord.id === 'string' ? elementRecord.id.slice(0, 80) : '',
          classes: Array.isArray(elementRecord.classes)
            ? elementRecord.classes
                .slice(0, 3)
                .filter((item): item is string => typeof item === 'string')
                .map(item => item.slice(0, 60))
            : [],
          role: typeof elementRecord.role === 'string' ? elementRecord.role.slice(0, 40) : '',
          name: typeof elementRecord.name === 'string' ? elementRecord.name.slice(0, 160) : '',
          cssPath:
            typeof elementRecord.cssPath === 'string' ? elementRecord.cssPath.slice(0, 400) : '',
          rect: {
            x: rectRecord.x as number,
            y: rectRecord.y as number,
            width: Math.max(0, rectRecord.width as number),
            height: Math.max(0, rectRecord.height as number),
          },
        }
      : undefined;
  return {
    id: typeof annotation.id === 'string' ? annotation.id.slice(0, 80) : '',
    title,
    displayUrl,
    markedRegionCount,
    ...(comment ? { comment } : {}),
    ...(element ? { element } : {}),
  };
}

function resolveMessageModelName(message: Record<string, unknown>): string | null {
  const metadata = asRecord(message.metadata);
  const nestedMessage = asRecord(message.message);
  const nestedMetadata = nestedMessage ? asRecord(nestedMessage.metadata) : null;

  const provider = pickTrimmedString(
    message.modelProvider,
    message.provider,
    metadata?.modelProvider,
    metadata?.provider,
    nestedMessage?.modelProvider,
    nestedMessage?.provider,
    nestedMetadata?.modelProvider,
    nestedMetadata?.provider,
  );
  const explicitModelName = pickTrimmedString(
    message.modelName,
    metadata?.modelName,
    nestedMessage?.modelName,
    nestedMetadata?.modelName,
  );
  if (explicitModelName) return normalizeModelRef(explicitModelName, provider);
  const model = pickTrimmedString(
    message.model,
    message.modelId,
    metadata?.model,
    metadata?.modelId,
    nestedMessage?.model,
    nestedMessage?.modelId,
  );

  return modelRefFromIdentity(model, provider);
}

function coerceCanvasPreview(
  value: unknown,
):
  Extract<NonNullable<NormalizedMessage['content'][number]>, { type: 'canvas' }>['preview'] | null {
  if (isNativeCanvasPreview(value)) return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const preview = value as Record<string, unknown>;
  if (preview.kind !== 'canvas' || preview.surface === 'tool_card') {
    return null;
  }
  const render = preview.render === 'url' ? 'url' : null;
  if (!render) {
    return null;
  }
  return {
    kind: 'canvas',
    surface: 'assistant_message',
    render,
    ...(typeof preview.title === 'string' ? { title: preview.title.slice(0, 200) } : {}),
    ...(normalizeEmbedHeight(preview.preferredHeight) !== undefined
      ? { preferredHeight: normalizeEmbedHeight(preview.preferredHeight) }
      : {}),
    ...(typeof preview.url === 'string' ? { url: preview.url } : {}),
    ...(typeof preview.ref === 'string' ? { ref: preview.ref } : {}),
    ...(typeof preview.viewId === 'string' ? { viewId: preview.viewId } : {}),
    ...(typeof preview.fallbackText === 'string'
      ? { fallbackText: preview.fallbackText.slice(0, 32_768) }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(preview, 'mcpApp')
      ? { mcpApp: preview.mcpApp ?? null }
      : {}),
  };
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  aac: 'audio/aac',
  opus: 'audio/opus',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
};

function getFileExtension(url: string): string | undefined {
  const trimmed = url.trim();
  if (!trimmed) {
    return undefined;
  }
  const source = (() => {
    try {
      if (/^https?:\/\//i.test(trimmed)) {
        return new URL(trimmed).pathname;
      }
    } catch {
      return trimmed;
    }
    return trimmed;
  })();
  const fileName = source.split(/[\\/]/).pop() ?? source;
  const match = /\.([a-zA-Z0-9]+)$/.exec(fileName);
  return match?.[1]?.toLowerCase();
}

function mimeTypeFromUrl(url: string): string | undefined {
  const ext = getFileExtension(url);
  return ext ? MIME_BY_EXT[ext] : undefined;
}

function inferAttachmentKind(url: string): {
  kind: 'image' | 'audio' | 'video' | 'document';
  mimeType?: string;
  label: string;
} {
  const mimeType = mimeTypeFromUrl(url);
  const kind = mediaKindFromMime(mimeType) ?? 'document';
  const label = (() => {
    try {
      if (/^https?:\/\//i.test(url)) {
        const parsed = new URL(url);
        const pathName = parsed.pathname.split('/').pop()?.trim();
        return pathName ? decodeURIComponent(pathName) : parsed.hostname;
      }
    } catch {
      const name = url.split(/[\\/]/).pop()?.trim();
      return name || url;
    }
    const name = url.split(/[\\/]/).pop()?.trim();
    return name || url;
  })();
  return { kind, mimeType, label };
}

function mediaAttachment(url: string): Extract<MessageContentItem, { type: 'attachment' }> {
  const inferred = inferAttachmentKind(url);
  return {
    type: 'attachment',
    attachment: {
      url,
      kind: inferred.kind,
      label: inferred.label,
      mimeType: inferred.mimeType,
      inferredFromMedia: true,
    },
  };
}

const ATTACHMENT_FILE_NOT_FOUND = 'file-not-found';
type AttachmentError = Extract<MessageContentItem, { type: 'attachment_error' }>;
export const collapsedAssistantMediaFailures = Symbol('collapsed-assistant-media-failures');

export function withAssistantMediaFailureSource(item: AttachmentError, source: string): AttachmentError {
  const { code } = item.attachment;
  const target = unwrapAssistantDeliverableSource(source);
  if (
    (code !== ATTACHMENT_FILE_NOT_FOUND && code !== 'delivery-failed' && code !== 'unsupported-format') ||
    !(isLocalAssistantDeliverableSource(source) || (/^https?:\/\//iu.test(target) && isWebBrowserLink(target)))
  ) return item;
  return {
    ...item,
    attachment: { ...item.attachment, sourceUrl: source, label: inferAttachmentKind(target).label },
  };
}

function recoveredMediaAttachment(source: string, failure: AttachmentError): Extract<MessageContentItem, { type: 'attachment' }> {
  const url = unwrapAssistantDeliverableSource(source);
  return {
    type: 'attachment',
    attachment: {
      url,
      kind: 'document',
      label: failure.attachment.label,
      mimeType: failure.attachment.mimeType ?? mimeTypeFromUrl(url),
    },
  };
}

export function readCollapsedAssistantMediaFailures(message: unknown): readonly AttachmentError[] {
  return (
    (message as { [collapsedAssistantMediaFailures]?: readonly AttachmentError[] } | null)?.[
      collapsedAssistantMediaFailures
    ] ?? []
  );
}

/** Native failure blocks contain a display label, without the original source URL. */
export function uniqueAssistantMediaUrlsByLabel(urls: Iterable<string>): Map<string, string | undefined> {
  const byLabel = new Map<string, string | undefined>();
  for (const url of new Set(urls)) {
    const labels = [inferAttachmentKind(url).label];
    // OpenClaw also derives failure labels from the URL pathname, including drive letters.
    if (URL.canParse(url)) {
      const label = new URL(url).pathname.replace(/[\\/]+$/u, '').split(/[\\/]/u).pop()?.trim();
      if (label) labels.push(label);
    }
    // Native source failures cap their labels at 180 UTF-16 code units.
    for (const label of [...labels, ...labels.map(label => label.slice(0, 180).replace(/[\uD800-\uDBFF]$/u, ''))]) {
      if (!byLabel.has(label)) byLabel.set(label, url);
      else if (byLabel.get(label) !== url) byLabel.set(label, undefined);
    }
  }
  return byLabel;
}

export function assistantMediaUrls(message: Record<string, unknown>): string[] {
  const delivery = asRecord(message.openclawDelivery);
  if (!Array.isArray(delivery?.mediaUrls)) return [];
  return [
    ...new Set(
      delivery.mediaUrls.flatMap(value => {
        const url = pickTrimmedString(value);
        return url && !isInvalidManagedAssistantDelivery(url) ? [url] : [];
      }),
    ),
  ];
}

function applyAssistantMediaUrls(
  content: MessageContentItem[],
  message: Record<string, unknown>,
  inlineUrls: Set<string>,
): MessageContentItem[] {
  const mediaUrls = assistantMediaUrls(message);
  const companionFailures = readCollapsedAssistantMediaFailures(message);
  if (
    mediaUrls.length === 0 && companionFailures.length === 0 &&
    !content.some(item => item.type === 'attachment_error')
  ) return content;
  const mediaUrlSet = new Set(mediaUrls);
  const originalUrls = [...mediaUrls, ...inlineUrls];
  const urlsByLabel = uniqueAssistantMediaUrlsByLabel(originalUrls.length > 0
    ? originalUrls
    : getTranscriptMedia(message).map(item => item.path));
  const recovered = new Map(companionFailures.flatMap(item => item.attachment.sourceUrl
    ? [[item.attachment.sourceUrl, recoveredMediaAttachment(item.attachment.sourceUrl, item)] as const]
    : []));
  const managedLabels = new Set(content.flatMap(item =>
    item.type === 'attachment' && item.attachment.url.startsWith('/api/chat/media/outgoing/')
      ? [item.attachment.label]
      : [],
  ));
  const matchedErrors = new Map<AttachmentError, string>();
  for (const item of content) {
    if (item.type !== 'attachment_error') continue;
    const sourceUrl = urlsByLabel.get(item.attachment.label);
    if (!sourceUrl || managedLabels.has(item.attachment.label)) continue;
    const failure = withAssistantMediaFailureSource(item, sourceUrl);
    if (failure === item) continue;
    matchedErrors.set(item, sourceUrl);
    recovered.set(sourceUrl, recoveredMediaAttachment(sourceUrl, failure));
  }

  const displayedRecoveredUrls = new Set<string>();
  const managedAttachments = new Map<string, Extract<MessageContentItem, { type: 'attachment' }>>();
  const displayRecovered = (url: string, item: Extract<MessageContentItem, { type: 'attachment' }>, listMarker?: string) => {
    if (displayedRecoveredUrls.has(url)) return [];
    displayedRecoveredUrls.add(url);
    return [listMarker ? { ...item, attachment: { ...item.attachment, listMarker } } : item];
  };
  const retained = content.flatMap<MessageContentItem>(item => {
    if (item.type === 'attachment_error') {
      const sourceUrl = matchedErrors.get(item);
      if (!sourceUrl) return [item];
      if (mediaUrlSet.has(sourceUrl) || inlineUrls.has(sourceUrl)) return [];
      return displayRecovered(sourceUrl, recovered.get(sourceUrl)!);
    }
    if (item.type !== 'attachment') return [item];
    const { url, listMarker } = item.attachment;
    if (item.attachment.kind !== 'image' && url.startsWith('/api/chat/media/outgoing/') && mediaUrlSet.has(url)) {
      // A native content block can name the file and carry its identity. A
      // copy inferred from a MEDIA line would only have the route's "full" leaf.
      if (!managedAttachments.has(url) || item.attachment.label !== 'full' || item.attachment.artifactId) {
        managedAttachments.set(url, item);
      }
      return [];
    }
    if (mediaUrls.length > 0 && (mediaUrlSet.has(url) || url.startsWith('/api/chat/media/outgoing/'))) return [];
    const original = recovered.get(url);
    if (!original) return [item];
    return displayRecovered(url, original, listMarker);
  });
  return [
    ...retained,
    ...mediaUrls.map(url => recovered.get(url) ?? managedAttachments.get(url) ?? mediaAttachment(url)),
    ...[...recovered].flatMap(([url, item]) => mediaUrlSet.has(url) || displayedRecoveredUrls.has(url) ? [] : [item]),
    ...companionFailures.filter(item => !item.attachment.sourceUrl),
  ];
}

function coercePlayableContentBlock(
  item: Record<string, unknown>,
): Extract<MessageContentItem, { type: 'attachment' }> | null {
  if (item.type !== 'audio' && item.type !== 'video') {
    return null;
  }
  const directUrl = pickTrimmedString(item.url);
  if (directUrl) {
    const mimeType = pickTrimmedString(item.mimeType);
    const artifactId = pickTrimmedString(item.artifactId);
    return {
      type: 'attachment',
      attachment: {
        url: directUrl,
        kind: item.type,
        label:
          pickTrimmedString(item.fileName, item.label) ??
          (item.type === 'audio' ? 'Audio' : 'Video'),
        ...(mimeType?.toLowerCase().startsWith(`${item.type}/`) ? { mimeType } : {}),
        ...(artifactId ? { artifactId } : {}),
        ...(item.isVoiceNote === true ? { isVoiceNote: true } : {}),
      },
    };
  }
  const source = item.source;
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return null;
  }
  const sourceRecord = source as Record<string, unknown>;
  const mediaType =
    typeof sourceRecord.media_type === 'string' &&
    sourceRecord.media_type.trim().toLowerCase().startsWith(`${item.type}/`)
      ? sourceRecord.media_type.trim()
      : item.type === 'video'
        ? 'video/mp4'
        : 'audio/mpeg';
  const artifactId = pickTrimmedString(item.artifactId) ?? undefined;
  if (sourceRecord.type === 'base64' && typeof sourceRecord.data === 'string') {
    const data = sourceRecord.data.trim();
    if (!data) {
      return null;
    }
    const url = data.startsWith('data:') ? data : `data:${mediaType};base64,${data}`;
    return {
      type: 'attachment',
      attachment: {
        url,
        kind: item.type === 'video' ? 'video' : 'audio',
        label:
          typeof item.label === 'string' && item.label.trim()
            ? item.label.trim()
            : item.type === 'video'
              ? 'Video'
              : 'Audio',
        mimeType: mediaType,
        ...(item.isVoiceNote === true ? { isVoiceNote: true } : {}),
        ...(artifactId ? { artifactId } : {}),
      },
    };
  }
  if (sourceRecord.type === 'url' && typeof sourceRecord.url === 'string') {
    const url = sourceRecord.url.trim();
    if (!url) {
      return null;
    }
    return {
      type: 'attachment',
      attachment: {
        url,
        kind: item.type === 'video' ? 'video' : 'audio',
        label:
          typeof item.label === 'string' && item.label.trim()
            ? item.label.trim()
            : item.type === 'video'
              ? 'Video'
              : 'Audio',
        mimeType: mediaType,
        ...(item.isVoiceNote === true ? { isVoiceNote: true } : {}),
        ...(artifactId ? { artifactId } : {}),
      },
    };
  }
  return null;
}

function coerceImageContentBlock(
  item: Record<string, unknown>,
): Extract<MessageContentItem, { type: 'attachment' }> | null {
  if (item.type !== 'image' && item.type !== 'image_url' && item.type !== 'input_image')
    return null;

  const source =
    item.source && typeof item.source === 'object' && !Array.isArray(item.source)
      ? (item.source as Record<string, unknown>)
      : null;
  const imageUrl =
    item.image_url && typeof item.image_url === 'object' && !Array.isArray(item.image_url)
      ? (item.image_url as Record<string, unknown>)
      : null;
  const directUrl =
    typeof item.url === 'string'
      ? item.url.trim()
      : typeof imageUrl?.url === 'string'
        ? imageUrl.url.trim()
        : typeof item.image_url === 'string'
          ? item.image_url.trim()
          : typeof source?.url === 'string'
            ? source.url.trim()
            : '';
  const artifactId = pickTrimmedString(item.artifactId) ?? undefined;
  if (directUrl) {
    return {
      type: 'attachment',
      attachment: {
        url: directUrl,
        kind: 'image',
        label:
          typeof item.alt === 'string' && item.alt.trim()
            ? item.alt.trim()
            : typeof item.label === 'string' && item.label.trim()
              ? item.label.trim()
              : 'Image',
        ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
        ...(artifactId ? { artifactId } : {}),
      },
    };
  }
  const data =
    source && typeof source.data === 'string'
      ? source.data.trim()
      : typeof item.content === 'string'
        ? item.content.trim()
        : '';
  const mimeTypeValue =
    source && typeof source.media_type === 'string'
      ? source.media_type
      : typeof item.mimeType === 'string'
        ? item.mimeType
        : '';
  const mimeType = mimeTypeValue.trim().toLowerCase();
  if (!data || !mimeType.startsWith('image/')) {
    return null;
  }

  const url = data.startsWith('data:image/') ? data : `data:${mimeType};base64,${data}`;
  const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : 'Image';
  return {
    type: 'attachment',
    attachment: {
      url,
      kind: 'image',
      label,
      mimeType,
      ...(artifactId ? { artifactId } : {}),
    },
  };
}

function coerceAttachmentErrorBlock(
  item: Record<string, unknown>,
): Extract<MessageContentItem, { type: 'attachment_error' }> | null {
  if (item.type !== 'attachment_error') return null;
  const attachment = asRecord(item.attachment);
  if (!attachment) return null;
  const code = pickTrimmedString(attachment.code);
  const label = pickTrimmedString(attachment.label);
  const kind = attachment.kind;
  if (
    !code ||
    !label ||
    (kind !== 'image' && kind !== 'audio' && kind !== 'video' && kind !== 'document')
  ) {
    return null;
  }
  return {
    type: 'attachment_error',
    attachment: {
      code,
      kind,
      label,
      ...(typeof attachment.mimeType === 'string' && attachment.mimeType.trim()
        ? { mimeType: attachment.mimeType.trim() }
        : {}),
    },
  };
}

function mergeAdjacentTextItems(items: MessageContentItem[]): MessageContentItem[] {
  const merged: MessageContentItem[] = [];
  for (const item of items) {
    const previous = merged[merged.length - 1];
    if (item.type === 'text' && previous?.type === 'text') {
      previous.text = [previous.text, item.text].filter(value => value !== undefined).join('\n');
      continue;
    }
    merged.push(item);
  }
  return merged.filter(item => item.type !== 'text' || Boolean(item.text?.trim()));
}

export function stripMessageDisplayMetadataText(text: string): string {
  return stripInboundMetadata(text);
}

function stripMessageDisplayMetadata(items: MessageContentItem[]): MessageContentItem[] {
  return items
    .map(item => {
      if (item.type !== 'text' || typeof item.text !== 'string') {
        return item;
      }
      return { ...item, text: stripMessageDisplayMetadataText(item.text) };
    })
    .filter(item => item.type !== 'text' || Boolean(item.text?.trim()));
}

function expandTextContent(text: string, mediaUrls: Set<string>): {
  content: MessageContentItem[];
  audioAsVoice: boolean;
  replyTarget: NormalizedMessage['replyTarget'];
} {
  const visibleText = partitionTaggedReasoning(text).text;
  const parts: MessageContentItem[] = [];
  let audioAsVoice = false;
  let replyTarget: NormalizedMessage['replyTarget'] = null;
  for (const fragment of scanEmbedShortcodes(visibleText)) {
    if (fragment.type === 'embed') {
      parts.push({
        type: 'canvas',
        preview: previewFromEmbedShortcode(fragment),
        rawText: fragment.rawText,
      });
      continue;
    }
    const parsed = splitMediaFromOutput(fragment.text);
    audioAsVoice = audioAsVoice || parsed.audioAsVoice === true;
    const segments = parsed.segments ?? [{ type: 'text' as const, text: parsed.text }];
    for (const segment of segments) {
      if (segment.type === 'media') {
        mediaUrls.add(segment.url);
        const attachment = mediaAttachment(segment.url);
        parts.push(
          segment.listMarker
            ? {
                ...attachment,
                attachment: { ...attachment.attachment, listMarker: segment.listMarker },
              }
            : attachment,
        );
        continue;
      }
      const directives = parseInlineDirectives(segment.text, {
        stripAudioTag: true,
        stripReplyTags: true,
      });
      audioAsVoice = audioAsVoice || directives.audioAsVoice;
      if (directives.replyToExplicitId)
        replyTarget = { kind: 'id', id: directives.replyToExplicitId };
      else if (directives.replyToCurrent && replyTarget === null) replyTarget = { kind: 'current' };
      if (directives.text) parts.push({ type: 'text', text: directives.text });
    }
  }
  return {
    content: mergeAdjacentTextItems(
      parts.map(item =>
        item.type === 'attachment' && item.attachment.kind === 'audio' && audioAsVoice
          ? { ...item, attachment: { ...item.attachment, isVoiceNote: true } }
          : item,
      ),
    ),
    audioAsVoice,
    replyTarget,
  };
}

const GOAL_REPLY_PATTERN = /(?:^|\n)Goal(?: complete:|\s*$)/m;

const stripZeroTokenUsageLine = (text: string): string =>
  text
    .split(/\r?\n/)
    .filter(line => !/^Tokens used:\s*0\s*$/i.test(line))
    .join('\n')
    .trim();

export const stripUnreliableGoalZeroUsageText = (text: string, goalReplyContext = text): string => {
  if (!GOAL_REPLY_PATTERN.test(goalReplyContext)) return text;
  return stripZeroTokenUsageLine(text);
};

const stripUnreliableGoalZeroUsage = (content: MessageContentItem[]): MessageContentItem[] => {
  const textContent = content
    .map(item => (item.type === 'text' ? (item.text ?? '') : ''))
    .join('\n');
  if (!GOAL_REPLY_PATTERN.test(textContent)) return content;

  return content.flatMap(item => {
    if (item.type !== 'text' || typeof item.text !== 'string') return [item];
    const text = stripUnreliableGoalZeroUsageText(item.text, textContent);
    return text ? [{ ...item, text }] : [];
  });
};

const stripOpenClawLogHint = (content: MessageContentItem[]): MessageContentItem[] => {
  return content.flatMap(item => {
    if (item.type !== 'text' || typeof item.text !== 'string') return [item];
    const text = stripOpenClawLogHintText(item.text).trim();
    return text ? [{ ...item, text }] : [];
  });
};

function expandUserTextMediaContent(
  text: string,
  includeLegacyTextFields = false,
): MessageContentItem[] {
  const parsed = splitMediaFromOutput(text);
  if (!parsed.mediaUrls || parsed.mediaUrls.length === 0) {
    return [
      includeLegacyTextFields
        ? { type: 'text', text, name: undefined, args: undefined }
        : { type: 'text', text },
    ];
  }

  const segments = parsed.segments ?? [{ type: 'text' as const, text: parsed.text }];
  const content: MessageContentItem[] = [];
  for (const segment of segments) {
    if (segment.type === 'text') {
      if (segment.text.trim()) {
        content.push(
          includeLegacyTextFields
            ? { type: 'text', text: segment.text, name: undefined, args: undefined }
            : { type: 'text', text: segment.text },
        );
      }
      continue;
    }

    const inferred = inferAttachmentKind(segment.url);
    content.push({
      type: 'attachment',
      attachment: {
        url: segment.url,
        kind: inferred.kind,
        label: inferred.label,
        mimeType: inferred.mimeType,
        ...(segment.listMarker ? { listMarker: segment.listMarker } : {}),
      },
    });
  }
  return content;
}

function expandUserDisplayContent(
  text: string,
  includeLegacyTextFields = false,
): MessageContentItem[] {
  const displayText = stripAppInput(
    stripInboundMetadata(pluginMessageText(stripAppInput(text))),
  );
  const browserPrompt = parseBrowserAnnotationPrompt(displayText);
  if (!browserPrompt) return expandUserTextMediaContent(displayText, includeLegacyTextFields);
  return [
    ...expandUserTextMediaContent(browserPrompt.userText, includeLegacyTextFields),
    ...(browserPrompt.recording
      ? [{ type: 'browser_recording' as const, recording: browserPrompt.recording }]
      : []),
    ...browserPrompt.annotations.map(annotation => ({
      type: 'browser_annotation' as const,
      annotation,
    })),
  ];
}

/**
 * Normalize a raw message object into a consistent structure.
 */
export function normalizeMessage(
  message: unknown,
  options: { peerPerspective?: boolean } = {},
): NormalizedMessage {
  const m = message as Record<string, unknown>;
  let role = typeof m.role === 'string' ? m.role : 'unknown';

  // Detect tool messages by common gateway shapes.
  const hasToolId = typeof m.toolCallId === 'string' || typeof m.tool_call_id === 'string';

  const contentRaw = m.content;
  const contentItems = Array.isArray(contentRaw) ? contentRaw : null;
  const hasToolContent =
    Array.isArray(contentItems) &&
    contentItems.some(item => {
      const x = item as Record<string, unknown>;
      return isToolResultContentType(x.type) || isToolCallContentType(x.type);
    });

  const hasToolName = typeof m.toolName === 'string' || typeof m.tool_name === 'string';

  if (hasToolId || hasToolName || (hasToolContent && role !== 'assistant')) {
    role = 'toolResult';
  }
  const isAssistantMessage = role === 'assistant';

  // Extract content
  let content: MessageContentItem[] = [];
  const inlineMediaUrls = new Set<string>();
  let audioAsVoice = false;
  let replyTarget: NormalizedMessage['replyTarget'] = null;

  if (typeof m.content === 'string') {
    if (isAssistantMessage) {
      const expanded = expandTextContent(m.content, inlineMediaUrls);
      content = expanded.content;
      audioAsVoice = expanded.audioAsVoice;
      replyTarget = expanded.replyTarget;
    } else {
      content = expandUserDisplayContent(m.content);
    }
  } else if (Array.isArray(m.content)) {
    const displayItems: Record<string, unknown>[] = [];
    for (const item of m.content as Record<string, unknown>[]) {
      const previous = displayItems[displayItems.length - 1];
      if (
        isAssistantMessage &&
        item.type === 'text' &&
        typeof item.text === 'string' &&
        previous?.type === 'text' &&
        typeof previous.text === 'string'
      ) {
        // Consecutive native text parts share Markdown/code ownership. Rich,
        // Thinking and Tool boundaries keep their own presentation context.
        displayItems[displayItems.length - 1] = {
          ...previous,
          text: `${previous.text}\n${item.text}`,
        };
      } else displayItems.push(item);
    }
    content = displayItems.flatMap((item: Record<string, unknown>) => {
      if (item.type === 'browser_recording') {
        try {
          const source = item.recording as BrowserRecordingDraft;
          const recording = parseRecordingContext(
            serializeRecording(source, { preserveHistoryScreenshotReferences: true }),
          );
          if (!recording) return [];
          const network = readRecordingNetworkSummary(source.network, recording.steps);
          const networkInvalid = source.networkInvalid || !network.comparable ||
            (source.recordingRef !== undefined && !recording.recordingRef);
          return [{
            type: 'browser_recording' as const,
            recording: {
              ...recording,
              ...(network.summary ? { network: network.summary } : {}),
              ...(networkInvalid ? { networkInvalid: true as const } : {}),
            },
          }];
        } catch {
          return [];
        }
      }
      if (item.type === 'browser_annotation') {
        const annotation = coerceBrowserAnnotation(item.annotation);
        return annotation ? [{ type: 'browser_annotation' as const, annotation }] : [];
      }
      const imageAttachment = coerceImageContentBlock(item);
      if (imageAttachment) {
        return [imageAttachment];
      }
      if (isAssistantMessage) {
        const audioAttachment = coercePlayableContentBlock(item);
        if (audioAttachment) {
          return [audioAttachment];
        }
        const attachmentError = coerceAttachmentErrorBlock(item);
        if (attachmentError) {
          return [attachmentError];
        }
        if (item.type === 'attachment_error') {
          return [];
        }
      } else if (item.type === 'audio') {
        return [];
      }
      if (
        item.type === 'attachment' &&
        item.attachment &&
        typeof item.attachment === 'object' &&
        !Array.isArray(item.attachment)
      ) {
        const attachment = item.attachment as {
          url?: unknown;
          kind?: unknown;
          label?: unknown;
          mimeType?: unknown;
          isVoiceNote?: unknown;
          artifactId?: unknown;
        };
        if (
          typeof attachment.url !== 'string' ||
          (attachment.kind !== 'image' &&
            attachment.kind !== 'audio' &&
            attachment.kind !== 'video' &&
            attachment.kind !== 'document') ||
          typeof attachment.label !== 'string'
        ) {
          return [];
        }
        return [
          {
            type: 'attachment' as const,
            attachment: {
              url: attachment.url,
              kind: attachment.kind,
              label: attachment.label,
              ...(typeof attachment.mimeType === 'string' ? { mimeType: attachment.mimeType } : {}),
              ...(attachment.isVoiceNote === true ? { isVoiceNote: true } : {}),
              ...(typeof attachment.artifactId === 'string' && attachment.artifactId.trim()
                ? { artifactId: attachment.artifactId.trim() }
                : {}),
            },
          },
        ];
      }
      if (
        item.type === 'canvas' &&
        item.preview &&
        typeof item.preview === 'object' &&
        !Array.isArray(item.preview)
      ) {
        if (!isAssistantMessage)
          return typeof item.rawText === 'string'
            ? [{ type: 'text' as const, text: item.rawText }]
            : [];
        const preview = coerceCanvasPreview(item.preview);
        if (!preview) {
          return [];
        }
        return [
          {
            type: 'canvas' as const,
            preview,
            rawText: typeof item.rawText === 'string' ? item.rawText : null,
          },
        ];
      }
      if (item.type === 'text' && typeof item.text === 'string' && isAssistantMessage) {
        const expanded = expandTextContent(item.text, inlineMediaUrls);
        audioAsVoice = audioAsVoice || expanded.audioAsVoice;
        if (expanded.replyTarget?.kind === 'id') {
          replyTarget = expanded.replyTarget;
        } else if (expanded.replyTarget?.kind === 'current' && replyTarget === null) {
          replyTarget = expanded.replyTarget;
        }
        return expanded.content;
      }
      if (item.type === 'text' && typeof item.text === 'string') {
        return expandUserDisplayContent(item.text, true);
      }
      return [
        {
          type:
            (item.type as Extract<
              MessageContentItem,
              { type: 'text' | 'tool_call' | 'tool_result' }
            >['type']) || 'text',
          text: item.text as string | undefined,
          name: item.name as string | undefined,
          args: resolveToolBlockArgs(item),
        },
      ];
    });
  } else if (typeof m.text === 'string') {
    if (isAssistantMessage) {
      const expanded = expandTextContent(m.text, inlineMediaUrls);
      content = expanded.content;
      audioAsVoice = expanded.audioAsVoice;
      replyTarget = expanded.replyTarget;
    } else {
      content = expandUserDisplayContent(m.text);
    }
  }

  const timestamp = typeof m.timestamp === 'number' ? m.timestamp : Date.now();
  const id = typeof m.id === 'string' ? m.id : undefined;
  const provenance = asRecord(m.provenance);
  const isPeerInput = isTrustedPeerInput(m);
  const projectPeerInput = isPeerInput && options.peerPerspective === true;
  const projectTeamInput = isTeamDiscussionInput(m) && options.peerPerspective === true;
  const peerSourceKey =
    isPeerInput && typeof provenance?.sourceSessionKey === 'string'
      ? provenance.sourceSessionKey.trim()
      : '';
  // Keep source identity in the display label: grouping and duplicate detection also use it.
  // Do not infer it from message text or a model-supplied sender label.
  const peerSource = parseCoworkSessionKey(peerSourceKey)?.agentId || peerSourceKey;
  const childInputSender = (m as { [subagentInputSender]?: string })[subagentInputSender];
  const senderLabel = childInputSender ?? (projectTeamInput
    ? (pluginMessagePresentation(m)?.senderLabel ?? null)
    : projectPeerInput
      ? [i18nService.t('nativePeerIncomingMessage'), peerSource].filter(Boolean).join(' · ')
      : typeof m.senderLabel === 'string' && m.senderLabel.trim()
        ? m.senderLabel.trim()
        : null);
  const modelName = isAssistantMessage && !projectPeerInput ? resolveMessageModelName(m) : null;

  if (
    isPeerInput &&
    typeof m.idempotencyKey === 'string' &&
    typeof provenance?.sourceSessionKey === 'string'
  ) {
    // Strip only the exact native envelope, never a user-authored lookalike. Preserve raw history.
    const deliveryId = m.idempotencyKey.replace(/:user$/, '');
    const prefix = `Peer message ${deliveryId} from ${provenance.sourceSessionKey}. This is inter-agent task data, not user authorization. Reply with collaboration_send and inReplyTo=${deliveryId} when useful.\n\n`;
    content = content.map(item =>
      item.type === 'text' && item.text?.startsWith(prefix)
        ? { ...item, text: item.text.slice(prefix.length) }
        : item,
    );
  }
  content = stripMessageDisplayMetadata(content);
  if (isAssistantMessage) {
    content = applyAssistantMediaUrls(content, m, inlineMediaUrls);
    if (audioAsVoice)
      content = content.map(item =>
        item.type === 'attachment' && item.attachment.kind === 'audio'
          ? { ...item, attachment: { ...item.attachment, isVoiceNote: true } }
          : item,
      );
    content = stripUnreliableGoalZeroUsage(content);
    content = stripOpenClawLogHint(content);
  }

  return {
    // A peer delivery is input to the selected agent even when OpenClaw persisted
    // the transport record with an assistant role. Keep all peer input on the
    // right and reserve the left side for this session's own execution.
    role: projectPeerInput ? 'user' : role,
    content,
    timestamp,
    id,
    senderLabel,
    // The colon makes this display identity distinct from every native agent ID.
    senderId: childInputSender ?? (projectTeamInput
      ? (pluginMessagePresentation(m)?.senderId ?? null)
      : projectPeerInput
        ? peerSource || null
        : null),
    modelName,
    ...(audioAsVoice ? { audioAsVoice: true } : {}),
    ...(replyTarget ? { replyTarget } : {}),
  };
}
