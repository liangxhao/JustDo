import { Readable } from 'node:stream';

import { net, session } from 'electron';

import {
  MARKDOWN_IMAGE_ORIGIN,
  MARKDOWN_IMAGE_SCHEME,
  parseMarkdownImageTarget,
} from '../../../shared/preview/markdownImage';
import {
  getBrowserProxyCredentials,
  registerBrowserProxySession,
} from '../network/systemProxyPreference';
import { isBlockedBrowserMetadataHost } from './browserPanelSecurity';
import { isWorkspaceBrowserHost } from './workspaceWindowManager';

const REQUEST_TIMEOUT_MS = 60_000;

export function authorizeMarkdownImageRequest(
  details: Electron.OnBeforeRequestListenerDetails,
  mainWindow: Electron.BrowserWindow | null,
): boolean {
  const contents = details.webContents;
  return Boolean(
    details.method === 'GET' &&
      details.resourceType === 'image' &&
      mainWindow && !mainWindow.isDestroyed() &&
      contents && !contents.isDestroyed() && details.frame === contents.mainFrame &&
      isWorkspaceBrowserHost(mainWindow.webContents.id, contents.id),
  );
}

function getAllowedTarget(value: string): URL | null {
  const target = parseMarkdownImageTarget(value);
  return target && !isBlockedBrowserMetadataHost(target.hostname) ? target : null;
}

function fetchMarkdownImage(
  imageSession: Electron.Session,
  target: URL,
  request: Request,
): Promise<Response> {
  return new Promise(resolve => {
    const upstream = net.request({
      url: target.href,
      session: imageSession,
      credentials: 'omit',
      redirect: 'manual',
    });
    const accept = request.headers.get('accept');
    if (accept) upstream.setHeader('Accept', accept);

    const cleanup = () => {
      clearTimeout(timeout);
      request.signal.removeEventListener('abort', abort);
    };
    const fail = () => {
      cleanup();
      resolve(new Response(null, { status: 502 }));
    };
    const abort = () => {
      fail();
      upstream.abort();
    };
    // The protocol Request may outlive the renderer's load before any body is available.
    const timeout = setTimeout(abort, REQUEST_TIMEOUT_MS);
    request.signal.addEventListener('abort', abort, { once: true });

    let answeredProxy = false;
    upstream.on('login', (authInfo, callback) => {
      const proxy = getBrowserProxyCredentials();
      const host = authInfo.host.replace(/^\[|\]$/gu, '').toLowerCase();
      if (answeredProxy || !authInfo.isProxy || !proxy || host !== proxy.host || authInfo.port !== proxy.port) {
        callback();
        return;
      }
      answeredProxy = true;
      callback(proxy.username, proxy.password);
    });
    upstream.on('redirect', (_status, _method, url) => {
      if (getAllowedTarget(url)) upstream.followRedirect();
      else abort();
    });
    upstream.on('error', fail);
    upstream.on('abort', fail);
    upstream.on('response', response => {
      // Electron's IncomingMessage implements Node Readable.
      const body = response as unknown as Readable;
      body.on('error', fail);
      body.once('end', cleanup);
      body.once('close', () => {
        cleanup();
        if (!body.readableEnded) upstream.abort();
      });

      const header = response.headers['content-type'];
      const contentType = (Array.isArray(header) ? header[0] : header)?.split(';', 1)[0].trim();
      if (response.statusCode < 200 || response.statusCode >= 300 ||
          (contentType && !/^(?:image\/|application\/octet-stream$)/iu.test(contentType))) {
        abort();
        return;
      }

      resolve(new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, {
        headers: {
          'Content-Type': contentType || 'application/octet-stream',
          'Cache-Control': 'no-store',
        },
      }));
    });
    upstream.end();
  });
}

export async function handleMarkdownImageRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  // The default session WebRequest listener authorizes the native destination and frame.
  const target = request.method === 'GET' && `${url.protocol}//${url.host}` === MARKDOWN_IMAGE_ORIGIN
    ? getAllowedTarget(url.searchParams.get('url') ?? '')
    : null;
  if (!target) return new Response(null, { status: 400 });

  try {
    const imageSession = session.fromPartition(MARKDOWN_IMAGE_SCHEME, { cache: false });
    // Chromium can reuse cached proxy credentials even after closing the old connections.
    await registerBrowserProxySession(imageSession, { clearAuthCacheOnApply: true });
    request.signal.throwIfAborted();
    return await fetchMarkdownImage(imageSession, target, request);
  } catch {
    return new Response(null, { status: 502 });
  }
}
