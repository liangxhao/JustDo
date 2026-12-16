import { randomUUID } from 'node:crypto';

import { session, type Session, type WebContents } from 'electron';

import { workspaceBrowserAddress, workspaceBrowserScheme } from '../../../shared/browser/local-html.js';
import { previewAssetMime } from '../../../shared/preview/file-preview.js';
import { previewFileResponse, type PreviewFileLease } from '../../storage/preview-file.js';
import type { BrowserWorkspacePage } from '../agent/browser-workspace-files.js';
import { browserDevToolsRequest } from '../browser-navigation.js';

export type WorkspaceBrowserPreview = { grant: BrowserWorkspacePage; url: string; partition: Session };
type Preview = WorkspaceBrowserPreview & { page: WebContents };
const previews = new Map<string, Preview>();
const owned = new WeakMap<WebContents, Preview>();
const htmlPolicy = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
  "connect-src 'self'; img-src 'self' data:; font-src 'self' data:; media-src 'self'; frame-src 'self'; " +
  "object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";
let prepared: Promise<Session> | undefined;

function resourcePath(url: URL) {
  try {
    const parts = url.pathname.slice(1).split('/').map(decodeURIComponent);
    if (parts.every(part => part && part !== '.' && part !== '..' && !/[\\/]/u.test(part))) return parts.join('/');
  } catch { /* Invalid percent encoding. */ }
}

function sameDocument(a: string, b: string) {
  return a.split('#', 1)[0] === b.split('#', 1)[0];
}

function assetMime(path: string) {
  const known = previewAssetMime(path);
  if (known && known !== 'application/pdf') return known;
  if (/\.(?:js|mjs)$/iu.test(path)) return 'text/javascript';
  if (/\.json$/iu.test(path)) return 'application/json';
}

function current(entry: Preview) {
  return owned.get(entry.page) === entry && !entry.page.isDestroyed() && entry.grant.document.connected();
}

function serve(request: Request) {
  const url = workspaceBrowserAddress(request.url);
  const entry = url && previews.get(url.hostname);
  const name = url && resourcePath(url);
  if (!entry || !name || !current(entry)) return new Response(null, { status: 404 });
  const { grant } = entry;
  const document = name === grant.path;
  const mime = document ? grant.mime : assetMime(name);
  const lease = document ? grant.document : mime && grant.resource(name);
  if (!mime || !lease) return new Response(null, { status: 404 });
  const bound: PreviewFileLease = {
    ...lease, current: () => current(entry) && lease.current(), connected: () => current(entry),
  };
  return previewFileResponse(request, bound, mime, htmlPolicy);
}

function browserWorkspacePreviewSession() {
  prepared ??= (async () => {
    const partition = session.fromPartition('workspace-browser-previews', { cache: false });
    // The isolated preview has no direct network route.
    await partition.setProxy({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:1', proxyBypassRules: '<-loopback>' });
    partition.protocol.handle(workspaceBrowserScheme, serve);
    partition.setPermissionCheckHandler(() => false);
    partition.setPermissionRequestHandler((_sender, _permission, answer) => answer(false));
    partition.setDevicePermissionHandler(() => false);
    partition.on('will-download', event => event.preventDefault());
    partition.webRequest.onBeforeRequest((details, answer) => {
      if (details.url.startsWith('devtools:')) {
        answer({ cancel: !browserDevToolsRequest(details, partition) });
        return;
      }
      const url = workspaceBrowserAddress(details.url);
      const entry = url && previews.get(url.hostname);
      const ok = entry && details.webContentsId === entry.page.id && current(entry) &&
        (details.resourceType !== 'mainFrame' || sameDocument(details.url, entry.url));
      answer({ cancel: !ok });
    });
    return partition;
  })().catch(() => {
    prepared = undefined;
    throw Object.assign(new Error('The isolated workspace preview could not be initialized.'), { code: 'BROWSER_NOT_DISPATCHED' });
  });
  return prepared;
}

export async function prepareBrowserWorkspacePreview(grant: BrowserWorkspacePage): Promise<WorkspaceBrowserPreview> {
  const partition = await browserWorkspacePreviewSession();
  const host = randomUUID();
  const url = workspaceBrowserScheme + '://' + host + '/' + grant.path.split('/').map(encodeURIComponent).join('/');
  return { grant, url, partition };
}

export function bindBrowserWorkspacePreview(page: WebContents, preview: WorkspaceBrowserPreview) {
  const host = new URL(preview.url).hostname;
  const entry = { ...preview, page };
  previews.set(host, entry);
  owned.set(page, entry);
  page.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  page.once('destroyed', () => unbindBrowserWorkspacePreview(page));
}

export function unbindBrowserWorkspacePreview(page: WebContents) {
  const entry = owned.get(page);
  if (!entry) return;
  owned.delete(page);
  const host = new URL(entry.url).hostname;
  if (previews.get(host) === entry) previews.delete(host);
}

export function ownedWorkspaceBrowserAddress(page: WebContents, address: string) {
  const entry = owned.get(page);
  return entry && current(entry) && sameDocument(address, entry.url) ? address : undefined;
}

export function workspacePreviewNavigation(page: WebContents, value: string, mainFrame: boolean) {
  const entry = owned.get(page);
  if (!entry || !current(entry)) return false;
  if (mainFrame) return sameDocument(value, entry.url);
  const frame = workspaceBrowserAddress(value);
  return !!frame && frame.host === workspaceBrowserAddress(entry.url)?.host;
}
