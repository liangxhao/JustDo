import { randomUUID } from 'node:crypto';
import { type BrowserWindow, protocol, session, WebContentsView } from 'electron';

import { previewAssetMime } from '../../../shared/preview/file-preview.js';
import type { FilePreviewBounds, MessageMediaKind } from '../../../shared/preview/files.js';
import { workspaceBrowserScheme } from '../../../shared/browser/local-html.js';
import { previewFileResponse, type PreviewFileLease } from '../../storage/preview-file.js';

const scheme = 'workspace-file';
const pdfViewer = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai';
const capLimit = 128;

export function registerFilePreviewScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme, privileges: { secure: true, standard: true, stream: true } },
    { scheme: workspaceBrowserScheme, privileges: { secure: true, standard: true, stream: true,
      supportFetchAPI: true, corsEnabled: true } },
  ]);
}

function pathFromURL(url: URL) {
  if (url.protocol !== scheme + ':' || !/^[a-f0-9-]{36}$/.test(url.hostname) || url.port || url.username || url.password) return;
  try {
    const parts = url.pathname.slice(1).split('/').map(decodeURIComponent);
    if (parts.every(part => part && !/[\\/]/.test(part) && part !== '.' && part !== '..')) return parts.join('/');
  } catch { /* Reject malformed escapes. */ }
}

function sameDocument(a: string, b: string) {
  return a.split('#', 1)[0] === b.split('#', 1)[0];
}

const htmlPolicy = "default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; font-src 'self' data:; media-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";

type AssetKind = 'pdf' | 'html' | MessageMediaKind;
type Asset = {
  url: string;
  path: string;
  kind: AssetKind;
  mime: string;
  lease: PreviewFileLease;
  resource?(name: string): Promise<PreviewFileLease | null>;
};

export function connectFilePreviewAssets(win: BrowserWindow) {
  const caps = new Map<string, Asset>();
  const messageCaps = new Map<string, Asset>();
  // Electron 42 cannot initialize the native PDF component in an in-memory partition.
  // The dedicated profile keeps its cache disabled, and only its current document may load.
  const partition = session.fromPartition('persist:workspace-documents', { cache: false });
  const owner = win.webContents;
  const renderer = owner.session;
  const ownerId = owner.id;
  let active: { id: string; asset: Asset; view: WebContentsView; ready: Promise<boolean> } | undefined;

  async function serve(request: Request, document: boolean) {
    const url = URL.parse(request.url);
    const path = url && pathFromURL(url);
    const asset = url && path ? caps.get(url.hostname) ?? messageCaps.get(url.hostname) : undefined;
    if (!path || !asset || !asset.lease.connected() ||
        (document ? active?.asset !== asset : !['audio', 'video', 'image'].includes(asset.kind)))
      return new Response(null, { status: 404 });
    if (path === asset.path) return previewFileResponse(request, asset.lease, asset.mime, asset.kind === 'html' ? htmlPolicy : undefined);
    if (asset.kind !== 'html' || !asset.resource || !asset.lease.current()) return new Response(null, { status: 404 });
    const mime = previewAssetMime(path);
    // Local HTML is a static sandbox. A prepared page may request only passive local assets.
    if (!mime || (!mime.startsWith('image/') && !mime.startsWith('font/') && mime !== 'text/css' &&
        !mime.startsWith('audio/') && !mime.startsWith('video/')))
      return new Response(null, { status: 404 });
    const resource = await asset.resource(path);
    if (!resource || active?.asset !== asset) return new Response(null, { status: 404 });
    return previewFileResponse(request, resource, mime);
  }

  renderer.protocol.handle(scheme, request => serve(request, false));
  renderer.webRequest.onBeforeRequest({ urls: [scheme + '://*/*'] }, (details, finish) => {
    const url = URL.parse(details.url);
    const kind = url && (caps.get(url.hostname) ?? messageCaps.get(url.hostname))?.kind;
    const type = kind === 'image' ? 'image' : kind === 'audio' || kind === 'video' ? 'media' : undefined;
    finish({ cancel: !type || details.resourceType !== type || owner.isDestroyed() ||
      details.webContentsId !== ownerId || details.frame !== owner.mainFrame });
  });
  partition.protocol.handle(scheme, request => serve(request, true));
  partition.setPermissionCheckHandler(() => false);
  partition.setPermissionRequestHandler((_sender, _permission, finish) => finish(false));
  partition.setDevicePermissionHandler(() => false);

  function pdfResource(url: string) {
    return url.startsWith(pdfViewer + '/');
  }

  partition.webRequest.onBeforeRequest((details, finish) => {
    const current = active;
    const source = URL.parse(details.url);
    const owned = current && details.webContentsId === current.view.webContents.id && current.asset.lease.connected();
    const viewerResource = pdfResource(details.url) ||
      (details.frame?.url === pdfViewer + '/index.html' && details.url.startsWith('chrome://resources/') &&
        /^(?:stylesheet|script|font|image)$/.test(details.resourceType));
    const appropriate = current && (
      details.resourceType === 'mainFrame' ? sameDocument(details.url, current.asset.url) :
        (current.asset.kind === 'pdf' && viewerResource) ||
        (current.asset.kind === 'html' && source?.protocol === scheme + ':' && source.hostname === current.id &&
          details.resourceType !== 'subFrame'));
    finish({ cancel: !owned || !appropriate });
  });

  partition.on('will-download', (event, item, page) => {
    const current = active;
    const urls = item.getURLChain();
    if (current?.asset.kind !== 'pdf' || current.view.webContents !== page || !current.view.getVisible() ||
        !current.asset.lease.current() || !urls.length || !urls.every(url =>
          sameDocument(url, current.asset.url) || url.startsWith('blob:' + pdfViewer + '/'))) {
      event.preventDefault();
      return;
    }
    item.setSaveDialogOptions({ defaultPath: current.asset.path.split('/').at(-1), properties: ['showOverwriteConfirmation'] });
  });

  function dispose() {
    const current = active;
    if (!current) return;
    active = undefined;
    if (!win.isDestroyed()) win.contentView.removeChildView(current.view);
    if (!current.view.webContents.isDestroyed()) current.view.webContents.close();
  }

  function clear() {
    dispose();
    caps.clear();
    messageCaps.clear();
  }

  function prepare(assets: Map<string, Asset>, path: string, kind: AssetKind, mime: string, lease: PreviewFileLease,
    resource?: Asset['resource']) {
    const id = randomUUID();
    const url = scheme + '://' + id + '/' + path.split('/').map(encodeURIComponent).join('/');
    const source = assets === messageCaps ? {
      ...lease,
      connected: () => assets.has(id) && lease.connected(),
      current: () => assets.has(id) && lease.current(),
    } : lease;
    assets.set(id, { url, path, kind, mime, lease: source, resource });
    if (assets.size > capLimit) {
      const oldest = [...assets.keys()].find(key => key !== active?.id);
      if (oldest) assets.delete(oldest);
    }
    return url;
  }

  owner.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) clear();
  });
  owner.on('render-process-gone', clear);
  win.once('closed', () => {
    clear();
    renderer.webRequest.onBeforeRequest(null);
    renderer.protocol.unhandle(scheme);
    partition.protocol.unhandle(scheme);
  });

  function position(bounds: FilePreviewBounds) {
    if (!active) return;
    const size = win.getContentBounds();
    const zoom = owner.getZoomFactor();
    const x = Math.max(0, Math.ceil(bounds.x * zoom));
    const y = Math.max(0, Math.ceil(bounds.y * zoom));
    const width = Math.min(size.width, Math.floor((bounds.x + bounds.width) * zoom)) - x;
    const height = Math.min(size.height, Math.floor((bounds.y + bounds.height) * zoom)) - y;
    const visible = width > 0 && height > 0;
    if (visible) active.view.setBounds({ x, y, width, height });
    active.view.setVisible(visible);
  }

  return {
    clear,
    prepare(path: string, kind: AssetKind, mime: string, lease: PreviewFileLease, resource: Asset['resource']) {
      return prepare(caps, path, kind, mime, lease, resource);
    },
    prepareMessageMedia(path: string, kind: MessageMediaKind, mime: string, lease: PreviewFileLease) {
      return prepare(messageCaps, path, kind, mime, lease);
    },
    releaseMessageMedia(input: unknown) {
      if (typeof input !== 'string') return;
      const id = URL.parse(input)?.hostname;
      if (id && messageCaps.get(id)?.url === input) messageCaps.delete(id);
    },
    layout(input: unknown, bounds: unknown, permitted: boolean) {
      if (win.isDestroyed() || typeof input !== 'string') return false;
      const url = URL.parse(input);
      const id = url?.hostname;
      const asset = id ? caps.get(id) : undefined;
      if (bounds === null) {
        if (active?.asset.url === input) active.view.setVisible(false);
        return true;
      }
      if (!permitted || !id || asset?.url !== input || (asset.kind !== 'html' && asset.kind !== 'pdf') || !asset.lease.current()) {
        if (active?.asset.url === input) dispose();
        return false;
      }
      const area = bounds as FilePreviewBounds | undefined;
      if (!area || ![area.x, area.y, area.width, area.height].every(Number.isFinite) ||
          area.width <= 0 || area.height <= 0) return false;
      if (active?.id !== id) {
        dispose();
        const view = new WebContentsView({ webPreferences: {
          session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false,
          webSecurity: true, plugins: asset.kind === 'pdf', javascript: asset.kind === 'pdf',
        } });
        const page = view.webContents;
        page.setWindowOpenHandler(() => ({ action: 'deny' }));
        page.on('will-frame-navigate', event => {
          const parent = event.frame?.parent?.url;
          const viewerChild = !event.isMainFrame && asset.kind === 'pdf' && pdfResource(event.url) &&
            (parent === asset.url || parent === pdfViewer + '/index.html');
          if ((!event.isMainFrame || !sameDocument(event.url, asset.url)) && !viewerChild) event.preventDefault();
        });
        page.on('will-redirect', event => event.preventDefault());
        page.on('render-process-gone', () => { if (active?.view === view) dispose(); });
        view.setVisible(false);
        win.contentView.addChildView(view);
        const ready = page.loadURL(asset.url).then(() => active?.view === view, () => {
          if (active?.view === view) dispose();
          return false;
        });
        active = { id, asset, view, ready };
      }
      position(area);
      return active.ready;
    },
  };
}
