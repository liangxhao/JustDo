import { app, type BrowserWindow, session, WebContentsView } from 'electron';

import { type McpUiBounds, McpUiChannel, type McpUiDocument, type McpUiState, type McpUiTarget } from '../../../shared/plugins/mcp-ui.js';
import { PRODUCT_NAME } from '../../../shared/productMetadata.js';
import { OpenedFileMethod } from '../../../shared/preview/file-apps.js';
import type { OpenedFileAsset } from '../../ipc/app/file-app-asset.js';

type Listen = (channel: string, handler: (value: unknown, extra: unknown) => unknown) => void;
interface Services {
  language(): string;
  load(target: McpUiTarget): Promise<McpUiDocument & { openedFile?: OpenedFileAsset }>;
  call(target: McpUiTarget, server: string, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
}

interface Instance {
  id: string;
  controller: AbortController;
  view?: WebContentsView;
  bounds?: McpUiBounds;
  initialized?: boolean;
  pending?: boolean;
  resources?: () => Promise<McpUiState | null>;
}

// The top document contains no service HTML, permissions or preload. The guest
// can only post JSON-RPC to it from its own opaque-origin, sandboxed iframe.
const shell = `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src about:; child-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data:; font-src data:; media-src data:; base-uri 'none'; connect-src 'none'; form-action 'none'; worker-src 'none'">
<meta name="referrer" content="no-referrer">
<style>html,body,iframe{margin:0;width:100%;height:100%;display:block;border:0;overflow:hidden}</style>
<body><script>
const child = document.createElement('iframe');
child.sandbox = 'allow-scripts';
child.allow = "camera 'none'; microphone 'none'; geolocation 'none'; fullscreen 'none'; clipboard-read 'none'; clipboard-write 'none'";
let waiter;
const queue = [];
window.receive = () => queue.length ? queue.shift() : new Promise(resolve => { waiter = resolve; });
window.respond = data => child.contentWindow.postMessage(data, '*');
function parse(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const nodes = Array.from(doc.querySelectorAll('script[src],link[rel~="stylesheet"][href],img[src]')).slice(0, 128);
  return { doc, nodes };
}
const attr = node => node.localName === 'link' ? 'href' : 'src';
window.references = html => parse(html).nodes.map(node => ({
  tag: node.localName, path: node.getAttribute(attr(node))
}));
window.mount = (prefix, html, assets) => {
  if (assets.length) {
    const { doc, nodes } = parse(html);
    for (const [index, value] of assets) nodes[index].setAttribute(attr(nodes[index]), value);
    html = doc.documentElement.outerHTML;
  }
  child.srcdoc = prefix + html;
  document.body.append(child);
};
window.addEventListener('message', event => {
  if (event.origin !== 'null' || event.source !== child.contentWindow || queue.length >= 8) return;
  try {
    const data = JSON.stringify(event.data);
    if (!data || data.length > 65536) return;
    if (waiter) { waiter(data); waiter = undefined; }
    else queue.push(data);
  } catch { /* cyclic or non-JSON input */ }
});
</script>`;
const shellURL = 'data:text/html;charset=utf-8;base64,' + Buffer.from(shell).toString('base64');
const guard = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="frame-src 'none'; object-src 'none'; worker-src 'none'">
<meta http-equiv="x-dns-prefetch-control" content="off">
<script>
for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport']) {
  Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false });
}
for (const event of ['dragover', 'drop']) window.addEventListener(event, e => {
  if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
</script>`;

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

interface Asset { index: number; url: string; mime: RegExp }
const types = {
  script: { path: /\.m?js$/i, mime: /^(?:text|application)\/(?:javascript|ecmascript)$/ },
  link: { path: /\.css$/i, mime: /^text\/css$/ },
  img: { path: /\.(?:png|jpe?g|webp|gif|avif)$/i, mime: /^image\/(?:png|jpeg|webp|gif|avif)$/ },
};

// Build the one-shot offer from the original resource, never the live guest DOM.
// Only these exact URLs can be fetched after the user inspects the list.
async function available(view: WebContentsView, doc: McpUiDocument) {
  const origin = doc.resourceOrigin;
  if (!origin) return [];
  const server = new URL(doc.server);
  if (server.origin !== origin || !/^https?:$/.test(server.protocol) || server.username || server.password) return [];
  const references: unknown = await view.webContents.executeJavaScript('window.references(' + JSON.stringify(doc.html) + ')');
  if (!Array.isArray(references)) return [];
  const assets: Asset[] = [];
  for (const [index, ref] of references.entries()) {
    if (!object(ref) || typeof ref.tag !== 'string' || !Object.hasOwn(types, ref.tag) ||
        typeof ref.path !== 'string' || ref.path.length > 1024 || /[?#\\\p{Cc}\p{Cf}]/u.test(ref.path)) continue;
    const url = URL.parse(ref.path, origin + '/');
    const kind = types[ref.tag as keyof typeof types];
    if (!url || url.origin !== origin || url.username || url.password || url.protocol !== server.protocol ||
        url.pathname === server.pathname || !kind.path.test(url.pathname) ||
        /%(?:00|25|2f|3f|23|5c)/i.test(url.pathname)) continue;
    assets.push({ index, url: url.href, mime: kind.mime });
    if (assets.length === 12) break;
  }
  return assets;
}

const MAX_ASSET = 1024 * 1024;
async function download(assets: Asset[], signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  let remaining = 4 * MAX_ASSET;
  const loaded: [number, string][] = [];
  for (const asset of assets) {
    if (remaining <= 0 || deadline.aborted) break;
    try {
      const response = await fetch(asset.url, {
        method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: deadline,
      });
      const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (!response.body) continue;
      if (response.status !== 200 || !mime || !asset.mime.test(mime)) {
        await response.body.cancel();
        continue;
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) {
          loaded.push([asset.index, 'data:' + mime + ';base64,' + Buffer.concat(chunks).toString('base64')]);
          break;
        }
        remaining -= value.length;
        size += value.length;
        if (size > MAX_ASSET || remaining < 0) {
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
    } catch { /* A refused redirect or unreachable asset leaves the guest offline. */ }
  }
  return loaded;
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

function target(value: unknown): value is McpUiTarget {
  return object(value) && text(value.sessionId) && text(value.appId) && text(value.tool) &&
    (value.seq === undefined || (typeof value.seq === 'number' && Number.isSafeInteger(value.seq) && value.seq >= 0)) &&
    (value.file === undefined || value.seq === undefined && object(value.file) &&
      typeof value.file.workspace === 'string' && value.file.workspace.length <= 4096 &&
      typeof value.file.path === 'string' && value.file.path.length <= 4096);
}

function bounds(value: unknown): value is McpUiBounds {
  const box = value as McpUiBounds | null;
  return !!box && [box.x, box.y, box.width, box.height].every(Number.isFinite) &&
    box.width > 0 && box.height > 0 && (box.theme === 'light' || box.theme === 'dark');
}

function context(locale: string, box?: McpUiBounds) {
  return {
    theme: box?.theme ?? 'light', platform: 'desktop', displayMode: 'inline',
    availableDisplayModes: ['inline'], locale,
    containerDimensions: box && { width: Math.floor(box.width), height: Math.floor(box.height) },
  };
}

async function send(view: WebContentsView, message: object) {
  const data = JSON.stringify({ jsonrpc: '2.0', ...message });
  // Use a JSON parser rather than evaluating keys such as __proto__ as object literals.
  await view.webContents.executeJavaScript('window.respond(JSON.parse(' + JSON.stringify(data) + '))');
}

export function connectMcpUi(win: BrowserWindow, listen: Listen, services: Services) {
  const isolated = session.fromPartition('mcp-ui', { cache: false });
  isolated.setPermissionRequestHandler((_sender, _permission, respond) => respond(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.setDevicePermissionHandler(() => false);
  isolated.on('will-download', event => event.preventDefault());
  isolated.webRequest.onBeforeRequest((details, next) => {
    const local = details.resourceType === 'mainFrame' && details.url === shellURL ||
      details.resourceType === 'subFrame' && details.url === 'about:srcdoc' ||
      ['image', 'font', 'media', 'script', 'stylesheet'].includes(details.resourceType) && details.url.startsWith('data:');
    next({ cancel: !local });
  });
  let active: Instance | undefined;
  let suspended = false;

  function close() {
    const instance = active;
    active = undefined;
    instance?.controller.abort();
    const view = instance?.view;
    if (!view) return;
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  }

  function failed(instance: Instance) {
    if (active !== instance) return;
    close();
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(McpUiChannel.Failed, instance.id);
  }

  function position() {
    if (!active?.view || win.isDestroyed()) return;
    const { view, bounds: box, pending } = active;
    let visible = false;
    if (box && !pending && !suspended) {
      const frame = win.getContentBounds();
      const zoom = win.webContents.getZoomFactor();
      const x = Math.max(0, Math.ceil(box.x * zoom));
      const y = Math.max(0, Math.ceil(box.y * zoom));
      const width = Math.min(frame.width, Math.floor((box.x + box.width) * zoom)) - x;
      const height = Math.min(frame.height, Math.floor((box.y + box.height) * zoom)) - y;
      if (width > 0 && height > 0) {
        view.setBounds({ x, y, width, height });
        visible = true;
      }
    }
    view.setVisible(visible);
    if (!visible && view.webContents.isFocused()) win.webContents.focus();
  }

  async function receive(instance: Instance, view: WebContentsView, source: McpUiTarget,
    doc: McpUiDocument & { openedFile?: OpenedFileAsset }) {
    const page = view.webContents;
    let negotiated = false;
    while (active === instance) {
      const data: unknown = await page.executeJavaScript('window.receive()');
      if (active !== instance || typeof data !== 'string') return;
      const message: unknown = JSON.parse(data);
      if (!object(message) || message.jsonrpc !== '2.0') continue;
      const { id, method, params } = message;
      if (id === undefined) {
        if (method === 'ui/notifications/initialized' && negotiated && !instance.initialized) {
          instance.initialized = true;
          await send(view, { method: 'ui/notifications/tool-input', params: { arguments: doc.input ?? {} } });
          if (doc.result !== undefined) await send(view, { method: 'ui/notifications/tool-result', params: doc.result });
        }
        continue;
      }
      if (!(text(id) || Number.isSafeInteger(id))) continue;
      const reject = (code: number, reason: string) => send(view, { id, error: { code, message: reason } });
      if (method === 'ping') await send(view, { id, result: {} });
      else if (method === 'ui/initialize' && !negotiated) {
        negotiated = true;
        await send(view, { id, result: {
          protocolVersion: '2026-01-26', hostInfo: { name: PRODUCT_NAME, version: app.getVersion() },
          hostCapabilities: {
            serverTools: {}, sandbox: { permissions: {}, csp: {} },
            ...(doc.openedFile?.current() && { experimental: { [OpenedFileMethod]: doc.openedFile.info } }),
          },
          hostContext: context(services.language(), instance.bounds),
        } });
      } else if (method === OpenedFileMethod && instance.initialized && doc.openedFile) {
        if (!object(params) || instance.pending || !view.getVisible() || !doc.openedFile.current()) {
          await reject(-32000, 'File unavailable');
          continue;
        }
        const bytes = await doc.openedFile.read(params.offset, params.length).catch(() => null);
        if (active !== instance) return;
        if (!bytes || !view.getVisible() || !doc.openedFile.current()) {
          await reject(-32000, 'File unavailable');
          continue;
        }
        const envelope = JSON.stringify({ jsonrpc: '2.0', id });
        await page.executeJavaScript('window.respond({...JSON.parse(' + JSON.stringify(envelope) +
          '), result:{bytes: Uint8Array.from(atob(' + JSON.stringify(bytes.toString('base64')) + '), byte => byte.charCodeAt(0))}})');
      } else if (method === 'tools/call' && instance.initialized) {
        if (!object(params) || !text(params.name) || params.arguments !== undefined && !object(params.arguments)) {
          await reject(-32602, 'Invalid arguments');
          continue;
        }
        if (instance.pending || !view.getVisible() || !doc.callable.includes(params.name)) {
          await reject(-32000, 'App unavailable');
          continue;
        }
        instance.pending = true;
        position();
        void services.call(source, doc.server, params.name, params.arguments ?? {}, instance.controller.signal)
          .then(result => { if (active === instance) return send(view, { id, result }); },
            () => { if (active === instance) return reject(-32000, 'Tool request declined or outcome unknown. Do not retry automatically.'); })
          .catch(() => failed(instance)).finally(() => {
            instance.pending = false;
            if (active === instance) position();
          });
      } else await reject(-32601, 'Unsupported method');
    }
  }

  async function open(id: string, source: McpUiTarget, approved?: {
    doc: McpUiDocument & { openedFile?: OpenedFileAsset }; assets: Asset[]; bounds?: McpUiBounds;
  }): Promise<McpUiState | null> {
    close();
    const instance: Instance = { id, controller: new AbortController(), bounds: approved?.bounds };
    active = instance;
    try {
      const doc = approved?.doc ?? await services.load(source);
      const loaded = approved ? await download(approved.assets, instance.controller.signal) : [];
      if (active !== instance) return null;
      if (!doc.html || Buffer.byteLength(doc.html) > 2 * 1024 * 1024) throw new Error('Invalid resource');
      const view = new WebContentsView({ webPreferences: {
        session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
        webSecurity: true, allowRunningInsecureContent: false, navigateOnDragDrop: false,
        disableDialogs: true, spellcheck: false, devTools: false, autoplayPolicy: 'document-user-activation-required',
      } });
      instance.view = view;
      view.setVisible(false);
      win.contentView.addChildView(view);
      const page = view.webContents;
      page.setAudioMuted(true);
      page.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      page.setWindowOpenHandler(() => ({ action: 'deny' }));
      page.on('will-redirect', event => event.preventDefault());
      page.on('will-frame-navigate', event => {
        if (event.isMainFrame || event.url !== 'about:srcdoc') {
          event.preventDefault();
          queueMicrotask(() => failed(instance));
        }
      });
      // Chromium can replace a blocked iframe with its internal error document
      // before will-frame-navigate. Never leave that document on the RPC bridge.
      page.on('did-fail-load', () => failed(instance));
      page.on('did-start-navigation', event => {
        if (!event.isMainFrame && !event.isSameDocument && event.url !== 'about:srcdoc' &&
            event.url !== 'about:blank') queueMicrotask(() => failed(instance));
      });
      page.on('will-prevent-unload', event => event.preventDefault());
      page.on('render-process-gone', () => failed(instance));
      page.on('destroyed', () => failed(instance));
      await page.loadURL(shellURL);
      if (active !== instance) return null;
      const assets = approved ? [] : await available(view, doc);
      if (active !== instance) return null;
      if (assets.length) instance.resources = () => open(id, source, { doc, assets, bounds: instance.bounds });
      await page.executeJavaScript('window.mount(...' + JSON.stringify([guard, doc.html, loaded]) + ')');
      if (active !== instance) return null;
      position();
      void receive(instance, view, source, doc).catch(() => failed(instance));
      return { resources: assets.map(asset => asset.url), partial: approved && loaded.length !== approved.assets.length };
    } catch {
      failed(instance);
      return null;
    }
  }
  listen(McpUiChannel.Open, (id, source) => text(id) && target(source) && !win.isDestroyed() ? open(id, source) : null);
  listen(McpUiChannel.Resources, id => {
    if (!active || active.id !== id || active.pending || suspended || !active.resources) return null;
    return active.resources();
  });
  listen(McpUiChannel.Layout, (id, value) => {
    const instance = active;
    if (!instance || instance.id !== id) return;
    instance.bounds = bounds(value) ? value : undefined;
    position();
    if (instance.view && instance.initialized && instance.bounds)
      void send(instance.view, { method: 'ui/notifications/host-context-changed', params: context(services.language(), instance.bounds) })
        .catch(() => failed(instance));
  });
  listen(McpUiChannel.Close, id => { if (active?.id === id) close(); });
  win.webContents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) close();
  });
  win.webContents.on('render-process-gone', close);
  const suspend = () => { suspended = true; position(); };
  const resume = () => { suspended = false; position(); };
  win.on('hide', suspend);
  win.on('minimize', suspend);
  win.on('show', resume);
  win.on('restore', resume);
  win.on('resize', position);
  win.once('closed', close);
  return { close };
}
