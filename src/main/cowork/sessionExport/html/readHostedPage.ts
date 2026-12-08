import { addAbortListener } from 'node:events';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';

import type { WebpageEmbedRequest } from '../../../../shared/browser/webpageEmbed';
import {
  SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT,
  type SessionExportHtmlResourceReference,
} from '../../../../shared/cowork/sessionExportHtmlPreview';
import { canonicalHostedCanvasResource, hostedCanvasEntryResource } from '../../../chat/embed/hostedCanvasPaths';
import type { HostedCanvasBinding } from '../../../chat/embed/hostedCanvasSurface';
import { resolveHostedCanvasUpstream } from '../../../chat/embed/hostedCanvasUpstream';
import { resolveWebpageEmbedTarget, type WebpageEmbedConnection } from '../../../chat/embed/webpageEmbedMounts';

const ASSET_LIMIT = 8 * 1024 * 1024;
const READ_TIMEOUT_MS = 10_000;
const passiveAssetMime = /^(?:image|audio|video|font)\/[a-z\d.+-]+$/u;
const OCTET_STREAM_MIME = 'application/octet-stream';
const fontFormats = [
  { extension: '.woff', mime: 'font/woff', signatures: ['wOFF'], minBytes: 44 },
  { extension: '.woff2', mime: 'font/woff2', signatures: ['wOF2'], minBytes: 48 },
  { extension: '.ttf', mime: 'font/ttf', signatures: ['\u0000\u0001\u0000\u0000', 'true'], minBytes: 12 },
  { extension: '.otf', mime: 'font/otf', signatures: ['OTTO'], minBytes: 12 },
];

export type SessionExportHostedPageReader = (
  target: Pick<WebpageEmbedRequest, 'url' | 'ref'>,
  signal: AbortSignal,
) => Promise<{
  source: string;
  readResource: (resource: SessionExportHtmlResourceReference, signal: AbortSignal) => Promise<string | undefined>;
} | undefined>;

type StaticBody = { mime: string; bytes: Buffer };

function utf8(bytes: Buffer): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function octetStreamAssetMime(resource: string, bytes?: Buffer): string | undefined {
  const path = resource.split('?', 1)[0].toLowerCase();
  // Native Canvas serves unrecognized asset suffixes as octet-stream.
  if (path.endsWith('.vtt')) {
    if (!bytes || /^\uFEFF?WEBVTT(?:[ \t\r\n]|$)/u.test(bytes.toString('utf8', 0, 64))) return 'text/vtt';
    return;
  }
  const font = fontFormats.find(format => path.endsWith(format.extension));
  if (font && (!bytes || (bytes.length >= font.minBytes && font.signatures.includes(bytes.toString('latin1', 0, 4))))) {
    return font.mime;
  }
}

function embeddedAsset(data: StaticBody, resource: string): string | undefined {
  const mime = data.mime === OCTET_STREAM_MIME ? octetStreamAssetMime(resource, data.bytes) : data.mime;
  if (!mime) return;
  // The preview uses these data URLs only as passive resources in its sandbox.
  return `data:${mime};base64,${data.bytes.toString('base64')}`;
}

function resolveAssetPath(reference: string, base: string, origin: string, documentId: string): string | null {
  const source = reference.trim();
  const rawPath = source.split(/[?#]/u, 1)[0];
  if (!rawPath || source.length > 8192 || /[\\\u0000-\u001f\u007f]/u.test(source) ||
    rawPath.split('/').some(segment => /%2e/iu.test(segment) && /^(?:\.|%2e){1,2}$/iu.test(segment))) return null;
  const url = URL.parse(source, new URL(base, origin));
  if (!url || url.origin !== origin || url.username || url.password) return null;
  return canonicalHostedCanvasResource(`${url.pathname}${url.search}`, documentId);
}

async function readResponse(
  response: IncomingMessage,
  accept: (mime: string) => boolean,
  limit: number,
  isCurrent: () => boolean,
): Promise<StaticBody | undefined> {
  const mime = response.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  const length = response.headers['content-length'];
  const encoding = response.headers['content-encoding'];
  if (response.statusCode !== 200 || !mime || !accept(mime) ||
    (encoding !== undefined && encoding !== 'identity') ||
    (length !== undefined && (!/^\d+$/u.test(length) || Number(length) > limit))) return;

  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit || !isCurrent()) return;
    chunks.push(chunk);
  }
  if (size && (length === undefined || Number(length) === size) && isCurrent()) {
    return { mime, bytes: Buffer.concat(chunks, size) };
  }
}

async function readStaticResource(
  binding: HostedCanvasBinding,
  isConnectionCurrent: () => boolean,
  resource: string,
  mime: 'text/html' | 'text/css' | 'asset',
  signal: AbortSignal,
): Promise<StaticBody | undefined> {
  if (signal.aborted || !isConnectionCurrent() || !binding.isCurrent()) return;
  const retirement = new AbortController();
  const requestSignal = AbortSignal.any([signal, retirement.signal, AbortSignal.timeout(READ_TIMEOUT_MS)]);
  const isCurrent = () => !requestSignal.aborted && isConnectionCurrent() && binding.isCurrent();
  const stopRetirement = binding.onRetired(() => retirement.abort());
  const cancellation = Promise.withResolvers<never>();
  const abortListener = addAbortListener(requestSignal, () => cancellation.reject(requestSignal.reason));
  try {
    const upstream = await Promise.race([resolveHostedCanvasUpstream(binding, resource, isCurrent), cancellation.promise]);
    const transport = upstream.protocol === 'https:' ? https : http;
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = transport.request(upstream, {
        method: 'GET', agent: false, signal: requestSignal,
        headers: { accept: mime === 'asset' ? '*/*' : mime, 'accept-encoding': 'identity' },
      }, resolve);
      request.once('error', reject);
      request.end();
    });
    try {
      const accept = mime === 'asset' ? (value: string) => passiveAssetMime.test(value) || value === 'text/vtt' ||
        (value === OCTET_STREAM_MIME && Boolean(octetStreamAssetMime(resource)))
        : (value: string) => value === mime;
      const result = await readResponse(response, accept, mime === 'asset' ? ASSET_LIMIT : SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT, isCurrent);
      const capability = upstream.pathname.split('/')[3];
      if (result && isCurrent() && !result.bytes.includes(capability)) return result;
    } finally {
      response.destroy();
    }
  } catch {
    // A missing resource or retired lease must never expose transport details.
  } finally {
    abortListener[Symbol.dispose]();
    stopRetirement();
  }
}

/** Use the current desktop Canvas lease without starting a guest or reading a profile file. */
export function createSessionExportHostedPageReader(
  connection: WebpageEmbedConnection,
  assertCurrent: () => void,
): SessionExportHostedPageReader {
  const { canvas, gatewayOrigin, isCurrent } = connection;
  async function read(resource: string, mime: 'text/html' | 'text/css' | 'asset', signal: AbortSignal): Promise<StaticBody | undefined> {
    if (!canvas) return;
    assertCurrent();
    try {
      return await readStaticResource(canvas, isCurrent, resource, mime, signal);
    } finally {
      assertCurrent();
    }
  }

  return async (input, signal) => {
    let target;
    try { target = resolveWebpageEmbedTarget(input, gatewayOrigin); } catch { return; }
    if (target.kind !== 'hosted') return;
    const entry = hostedCanvasEntryResource(target.documentId, target.entryPath);
    if (!entry) return;
    const html = await read(entry, 'text/html', signal);
    if (!html) return;
    let source: string;
    try { source = utf8(html.bytes); } catch { return; }
    const linkedStylesheets = new Map<string, string>();
    return {
      source,
      async readResource({ kind, reference, stylesheet }, resourceSignal) {
        const base = kind === 'asset' && stylesheet !== undefined ? linkedStylesheets.get(stylesheet) : entry;
        if (!base) return;
        const resource = resolveAssetPath(reference, base, gatewayOrigin, target.documentId);
        if (!resource) return;
        const data = await read(resource, kind === 'stylesheet' ? 'text/css' : 'asset', resourceSignal);
        if (!data) return;
        try {
          if (kind === 'asset') return embeddedAsset(data, resource);
          const css = utf8(data.bytes);
          linkedStylesheets.set(reference, resource);
          return css;
        } catch {
          return;
        }
      },
    };
  };
}
