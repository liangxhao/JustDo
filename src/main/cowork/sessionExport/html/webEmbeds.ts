import {
  isRecordingCredentialName,
  isRecordingCredentialValue,
  sanitizeRecordingNetworkAddress,
} from '../../../../shared/browser/browserRecordingNetwork';
import type { WebpageEmbedRequest } from '../../../../shared/browser/webpageEmbed';
import {
  classifyEmbedPresentation,
  previewFromEmbedShortcode,
  readWebpageEmbedPreview,
  type WebpageEmbedPreview,
} from '../../../../shared/openclaw/embedPresentation';
import { scanEmbedShortcodes } from '../../../../shared/openclaw/embedShortcodes';
import { isBlockedWebpageEmbedHost } from '../../../core/window/browserPanelSecurity';
import { isRecord } from '../messages';

export type SessionExportWebEmbed = { title?: string; fallbackText?: string } & (
  | { kind: 'webpage'; url: string }
  | { kind: 'hosted'; target: Pick<WebpageEmbedRequest, 'url' | 'ref'>; preferredHeight?: number }
  | { kind: 'unavailable' }
);

type WebEmbedSegment = { type: 'text'; text: string } | { type: 'embed'; embed: SessionExportWebEmbed };

const privateGatewayRoute = /(?:https?:\/\/[^/\s'"<>`]+)?\/__openclaw__\/[^\s'"<>`)]+/giu;
const privateGatewayPath = /^\/(?:__openclaw__|api\/chat\/media|mcp-app-sandbox)(?:\/|$)/iu;

function displayText(value: string | undefined): string | undefined {
  return value?.replace(privateGatewayRoute, '…');
}

function isPrivateGatewayPath(pathname: string): boolean {
  try {
    return privateGatewayPath.test(decodeURIComponent(pathname));
  } catch {
    return privateGatewayPath.test(pathname);
  }
}

function hasCredential(url: URL): boolean {
  if (sanitizeRecordingNetworkAddress(url.href)?.urlRedacted) return true;
  const fragment = url.hash.slice(1);
  const queryStart = fragment.indexOf('?');
  const fragmentParams = new URLSearchParams(queryStart >= 0 && !fragment.slice(0, queryStart).includes('=')
    ? fragment.slice(queryStart + 1) : fragment);
  return [url.searchParams, fragmentParams].some(params => [...params].some(([name, value]) =>
    isRecordingCredentialName(name) || isRecordingCredentialValue(value) ||
    /(?:token|ticket|signature|credential)$/iu.test(name.replace(/[^a-z0-9]/giu, '')) || /^(?:auth|sig)$/iu.test(name),
  ));
}

/** Admit a click-only webpage link without a guest, DNS lookup or HTTP request. */
export function shareableSessionExportEmbedLink(value: string): string | undefined {
  if (value.length > 8192 || /[\\\u0000-\u0020\u007f]/u.test(value)) return;
  const url = URL.parse(value);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password ||
    isBlockedWebpageEmbedHost(url.hostname) || isPrivateGatewayPath(url.pathname) || hasCredential(url)) return;
  return url.href;
}

function projectEmbed(preview: WebpageEmbedPreview): SessionExportWebEmbed {
  const title = displayText(preview.title)?.trim();
  const fallbackText = displayText(preview.fallbackText);
  const display = { ...(title ? { title } : {}), ...(fallbackText?.trim() ? { fallbackText } : {}) };
  const source = classifyEmbedPresentation(preview);
  if (source.kind === 'hosted' || (source.kind === 'webpage' &&
    classifyEmbedPresentation({ ...preview, url: new URL(source.url).pathname }).kind === 'hosted')) {
    // Keep the original locator private until Main can compare it with the authenticated Gateway.
    const target = preview.url === undefined ? { ref: preview.ref ?? preview.viewId } : { url: preview.url };
    return { ...display, kind: 'hosted', target, preferredHeight: preview.preferredHeight };
  }
  if (source.kind === 'webpage' && !isPrivateGatewayPath(new URL(source.url).pathname)) {
    return { ...display, kind: 'webpage', url: source.url };
  }
  return { ...display, kind: 'unavailable' };
}

/** Split visible assistant text before interpreting attachment directives or Markdown. */
export function splitSessionExportWebEmbeds(text: string): WebEmbedSegment[] {
  return scanEmbedShortcodes(text).map(segment => segment.type === 'text'
    ? { type: 'text', text: segment.text }
    : { type: 'embed', embed: projectEmbed(previewFromEmbedShortcode(segment)) });
}

/** Read only ordinary URL Canvases. Native Widgets and MCP Apps retain their own presentation. */
export function readSessionExportCanvasEmbed(block: unknown): SessionExportWebEmbed | undefined {
  if (!isRecord(block) || block.type !== 'canvas') return;
  const preview = readWebpageEmbedPreview(block.preview);
  if (preview && preview.mcpApp === undefined) return projectEmbed(preview);
}
