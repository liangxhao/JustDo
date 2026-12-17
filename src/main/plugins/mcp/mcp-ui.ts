import { randomUUID } from 'node:crypto';
import { app, type BrowserWindow, session, WebContentsView } from 'electron';

import {
  type McpUiBounds, type McpUiEditorState, type McpUiEvent, McpUiChannel, type McpUiDocument, type McpUiResourceRequest,
  type McpUiResourceResult, type McpUiState, type McpUiTarget,
  canRetainMcpEditor, mcpAppHeaderCapability, McpUiReadOnly, McpUiSharedHeader,
} from '../../../shared/plugins/mcp-ui.js';
import { readMcpAppIcons } from '../../../shared/plugins/mcp-app-icons.js';
import { PRODUCT_NAME } from '../../../shared/productMetadata.js';
import { OpenedFileMethod } from '../../../shared/preview/file-apps.js';
import type { OpenedFileAsset } from '../../ipc/app/file-app-asset.js';
import { openSystemBrowserLink } from '../../ipc/app/browser-link.js';
import { mainLog } from '../../core/logging/logger.js';
import { readMcpExport } from '../../../node/plugins/mcp-ui-export.js';
import { exportMcpAppFile } from './mcp-ui-export.js';
import { appToolGrant, type AppToolGrant } from '../app/app-permission.js';
import { drawioShellURL, shellURL } from './mcp-ui-shell.js';
import { drawioAssetPolicy, isDrawioDocument, sameEditor } from '../app/drawio-app-policy.js';
import type { createDrawioHost } from '../app/drawioHost.js';
import { drawioAppId, drawioOpenFileMethod, drawioStateNotification } from '../../../../plugins/extensions/drawio/contracts.js';
import { DRAWIO_FILE_MAX_BYTES } from '../../../../plugins/extensions/drawio/file-contracts.mjs';

type Listen = (channel: string, handler: (value: unknown, extra: unknown) => unknown) => void;
interface Services {
  language(): string;
  directory(): string | undefined;
  accessVersion?(): number | null;
  owner(): string;
  drawing: Pick<ReturnType<typeof createDrawioHost>, 'assetBase' | 'open' | 'save'>;
  drawingEnabled(): boolean;
  load(target: McpUiTarget): Promise<McpUiDocument & { openedFile?: OpenedFileAsset }>;
  call(target: McpUiTarget, server: string, name: string, args: Record<string, unknown>, signal: AbortSignal,
    lease: string, grant?: AppToolGrant): Promise<unknown>;
  resource(target: McpUiTarget, server: string, request: McpUiResourceRequest, signal: AbortSignal,
    lease: string, resourceGrant?: string): Promise<McpUiResourceResult>;
}

interface Instance {
  id: string;
  source: McpUiTarget;
  controller: AbortController;
  view?: WebContentsView;
  bounds?: McpUiBounds;
  readOnly?: boolean;
  launchedReadOnly?: boolean;
  sharedHeader?: boolean;
  geometry?: string;
  hostContext?: string;
  initialized?: boolean;
  pending?: boolean;
  modal?: boolean;
  resources?: () => Promise<McpUiState | null>;
  resourceGrants: Map<string, string>;
  toolApprovals: ReturnType<typeof appToolApprovals>;
  editor?: {
    assets: ReturnType<typeof drawioAssetPolicy>;
    state?: McpUiEditorState;
    canvasId?: string;
    detached?: boolean;
    generation: number;
    request?: { id: string; settle(result?: unknown): void };
  };
  openedFile?: OpenedFileAsset;
}

function appToolApprovals() {
  return { controller: new AbortController(), grants: new Set<string>() };
}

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

function resourceRequest(method: unknown, params: unknown): McpUiResourceRequest | undefined {
  if (method === 'resources/read') {
    if (!object(params) || typeof params.uri !== 'string' || !params.uri.length || params.uri.length > 2048 ||
        /[\p{Cc}\p{Cf}]/u.test(params.uri) || !URL.parse(params.uri)) return;
    return { method, uri: params.uri };
  }
  if (method === 'resources/list' || method === 'resources/templates/list') {
    if (params === undefined) return { method };
    if (!object(params) || params.cursor !== undefined &&
        (typeof params.cursor !== 'string' || params.cursor.length > 2048)) return;
    return { method, cursor: params.cursor };
  }
}

function target(value: unknown): value is McpUiTarget {
  return object(value) && text(value.sessionId) && text(value.appId) && text(value.tool) &&
    (value.seq === undefined || (typeof value.seq === 'number' && Number.isSafeInteger(value.seq) && value.seq >= 0)) &&
    (value.resultId === undefined || value.seq !== undefined && typeof value.resultId === 'string' && /^[a-f0-9]{64}$/.test(value.resultId)) &&
    (value.appId !== drawioAppId || value.seq === undefined || value.resultId !== undefined) &&
    (value.file === undefined || value.seq === undefined && object(value.file) &&
      typeof value.file.workspace === 'string' && value.file.workspace.length <= 4096 &&
      typeof value.file.path === 'string' && value.file.path.length <= 4096);
}

function rect(value: unknown): value is Record<string, unknown> & Pick<McpUiBounds, 'x' | 'y' | 'width' | 'height'> {
  if (!object(value)) return false;
  const { x, y, width, height } = value;
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y) &&
    typeof width === 'number' && width > 0 && width <= 16384 && typeof height === 'number' && height > 0 && height <= 16384;
}

const headerActions = new Set(['pin', 'expand', 'close']);

function bounds(value: unknown): McpUiBounds | undefined {
  if (!object(value) || !rect(value) || (value.theme !== 'light' && value.theme !== 'dark') ||
      (value.clip !== undefined && !rect(value.clip)) ||
      (value.allowFullscreen !== undefined && typeof value.allowFullscreen !== 'boolean') ||
      (value.presentation !== undefined && value.presentation !== 'inline' &&
        value.presentation !== 'expanded' && value.presentation !== 'sidebar')) return;
  const box = value as unknown as McpUiBounds;
  const chrome = value.sharedHeader;
  if (!object(chrome) || value.presentation !== 'inline' || chrome.height !== 44 ||
      typeof chrome.left !== 'number' || !Number.isFinite(chrome.left) || chrome.left < 0 ||
      typeof chrome.right !== 'number' || !Number.isFinite(chrome.right) || chrome.right < 0 ||
      chrome.left + chrome.right > box.width ||
      typeof chrome.title !== 'string' || chrome.title.length > 560 ||
      (chrome.notice !== undefined && !text(chrome.notice)) ||
      !Array.isArray(chrome.controls) || chrome.controls.length > headerActions.size ||
      !chrome.controls.every(control => object(control) && typeof control.action === 'string' &&
        headerActions.has(control.action) && text(control.label)) ||
      new Set(chrome.controls.map(control => control.action)).size !== chrome.controls.length) {
    return { ...box, sharedHeader: undefined };
  }
  const { height, left, right, title, notice, controls, initials } = box.sharedHeader!;
  const icon = readMcpAppIcons([{ src: chrome.icon }])?.[0]?.src;
  return { ...box, sharedHeader: {
    height, left, right, title, notice, controls, icon,
    initials: typeof initials === 'string' ? Array.from(initials).slice(0, 2).join('') : undefined,
  } };
}

function header(instance: Instance) {
  return instance.sharedHeader ? instance.bounds?.sharedHeader : undefined;
}

function context(locale: string, instance: Instance) {
  const box = instance.bounds;
  const chrome = header(instance);
  return {
    theme: box?.theme ?? 'light', platform: 'desktop',
    displayMode: box?.presentation === 'expanded' ? 'fullscreen' : 'inline',
    availableDisplayModes: box?.allowFullscreen === false ? ['inline'] : ['inline', 'fullscreen'],
    locale,
    containerDimensions: box && { width: Math.floor(box.width), height: Math.floor(box.height) },
    [McpUiReadOnly]: instance.readOnly === true,
    [McpUiSharedHeader]: chrome ? { height: chrome.height, left: chrome.left, right: chrome.right } : null,
  };
}

async function send(view: WebContentsView, message: object) {
  const data = JSON.stringify({ jsonrpc: '2.0', ...message });
  // Use a JSON parser rather than evaluating keys such as __proto__ as object literals.
  await view.webContents.executeJavaScript('window.respond(JSON.parse(' + JSON.stringify(data) + '))');
}

export function connectMcpUi(win: BrowserWindow, listen: Listen, services: Services) {
  const isolated = session.fromPartition('mcp-ui', { cache: false });
  const routes = new Map<number, { url: string; assets: NonNullable<Instance['editor']>['assets'] }>();
  isolated.setPermissionRequestHandler((_sender, _permission, respond) => respond(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.setDevicePermissionHandler(() => false);
  isolated.on('will-download', event => event.preventDefault());
  isolated.webRequest.onBeforeRequest((details, next) => {
    const route = details.webContentsId === undefined ? undefined : routes.get(details.webContentsId);
    const local = details.resourceType === 'mainFrame' && details.url === (route?.url ?? shellURL) ||
      details.resourceType === 'subFrame' && details.url === 'about:srcdoc' ||
      ['image', 'font', 'media', 'script', 'stylesheet'].includes(details.resourceType) && details.url.startsWith('data:') ||
      route?.assets.request(details.url, details.resourceType, details.method);
    next({ cancel: !local });
  });
  const instances = new Map<string, Instance>();
  const accessVersion = () => services.accessVersion ? services.accessVersion() : 0;
  let suspended = false;

  function current(instance: Instance) {
    return instances.get(instance.id) === instance;
  }

  function editorCurrent(instance: Instance) {
    return current(instance) && !!instance.editor && !instance.editor.detached &&
      instance.source.sessionId === services.owner() && services.drawingEnabled();
  }

  function detach(instance: Instance) {
    if (!instance.editor || !canRetainMcpEditor(instance.editor.state)) return void closeInstance(instance);
    instance.editor.detached = true;
    resetToolApprovals(instance);
    pauseEditor(instance);
    position();
  }

  function resetToolApprovals(instance: Instance) {
    instance.toolApprovals.controller.abort();
    instance.toolApprovals = appToolApprovals();
  }

  function pauseEditor(instance: Instance) {
    if (!instance.editor) return;
    instance.editor.generation++;
    instance.bounds = undefined;
    instance.editor.request?.settle();
  }

  async function closeInstance(instance: Instance, graceful = true) {
    if (!current(instance)) return;
    instances.delete(instance.id);
    instance.editor?.request?.settle();
    instance.controller.abort();
    const view = instance.view;
    if (!view) return;
    const page = view.webContents;
    if (!page.isDestroyed()) routes.delete(page.id);
    if (!win.isDestroyed()) {
      view.setVisible(false);
      if (page && !page.isDestroyed() && page.isFocused()) win.webContents.focus();
      win.contentView.removeChildView(view);
    }
    position();
    if (!page || page.isDestroyed()) return;
    const dispose = () => {
      if (!page.isDestroyed()) page.close({ waitForBeforeUnload: false });
    };
    if (graceful && instance.initialized && !win.isDestroyed()) {
      const deadline = setTimeout(dispose, 350);
      try { await page.executeJavaScript('window.teardown("mcp-ui-teardown")'); }
      catch { /* The view may have ended before the App acknowledges cleanup. */ }
      finally { clearTimeout(deadline); }
    }
    dispose();
  }

  function close() {
    for (const instance of [...instances.values()]) void closeInstance(instance);
  }

  function reset() {
    for (const instance of instances.values()) {
      if (instance.editor && services.drawingEnabled()) pauseEditor(instance);
      else void closeInstance(instance);
    }
    position();
  }

  function closeSession(sessionId: string) {
    for (const instance of instances.values()) {
      if (instance.source.sessionId === sessionId) void closeInstance(instance);
    }
  }

  function notify(instance: Instance, event: McpUiEvent) {
    if (current(instance) && !instance.editor?.detached && !win.isDestroyed() && !win.webContents.isDestroyed())
      win.webContents.send(McpUiChannel.Event, instance.id, event);
  }

  async function publishContext(instance: Instance) {
    if (!instance.view || !instance.initialized) return;
    const params = context(services.language(), instance);
    const key = JSON.stringify(params);
    if (key === instance.hostContext) return;
    instance.hostContext = key;
    await send(instance.view, { method: 'ui/notifications/host-context-changed', params });
  }

  function syncAccess() {
    for (const instance of instances.values()) {
      if (instance.editor && !services.drawingEnabled()) {
        void closeInstance(instance);
        continue;
      }
      const readOnly = instance.launchedReadOnly === true || !instance.editor && accessVersion() === null;
      if (readOnly === instance.readOnly) continue;
      instance.readOnly = readOnly;
      if (readOnly) resetToolApprovals(instance);
      notify(instance, { type: 'readOnly', value: readOnly });
      void publishContext(instance).catch(() => failed(instance));
    }
  }

  function failed(instance: Instance) {
    if (!current(instance)) return;
    void closeInstance(instance, false);
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(McpUiChannel.Failed, instance.id);
  }

  function position() {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    const frame = win.getContentBounds();
    const zoom = win.webContents.getZoomFactor();
    const views = [...instances.values()];
    const expanded = views.find(instance => instance.bounds?.presentation === 'expanded');
    const modal = views.some(instance => instance.modal);
    for (const instance of views) {
      const { view, bounds: box } = instance;
      const page = view?.webContents;
      if (!view || !page || page.isDestroyed()) continue;
      let visible = false;
      if (box && !modal && !suspended && (!instance.editor || editorCurrent(instance)) &&
          (!expanded || expanded === instance)) {
        const clip = box.clip ?? box;
        const x = Math.max(0, Math.ceil(Math.max(box.x, clip.x) * zoom));
        const y = Math.max(0, Math.ceil(Math.max(box.y, clip.y) * zoom));
        const width = Math.min(frame.width, Math.floor(Math.min(box.x + box.width, clip.x + clip.width) * zoom)) - x;
        const height = Math.min(frame.height, Math.floor(Math.min(box.y + box.height, clip.y + clip.height) * zoom)) - y;
        if (width > 0 && height > 0) {
          view.setBounds({ x, y, width, height });
          if (page.getZoomFactor() !== zoom) page.setZoomFactor(zoom);
          const geometry = JSON.stringify({
            width: box.width, height: box.height, offsetX: box.x - x / zoom, offsetY: box.y - y / zoom,
            theme: box.theme, chrome: header(instance),
          });
          if (instance.geometry !== geometry && instance.initialized !== undefined) {
            instance.geometry = geometry;
            void page.executeJavaScript('window.setViewport(' + geometry + ')').catch(() => failed(instance));
          }
          visible = instance.initialized !== undefined;
        }
      }
      view.setVisible(visible);
      if (!visible && page.isFocused()) win.webContents.focus();
    }
  }

  function allowed(instance: Instance, view: WebContentsView) {
    return current(instance) && instance.initialized && !instance.pending && view.getVisible();
  }

  async function respondWhilePending(instance: Instance, view: WebContentsView, id: unknown, modal: boolean,
    operation: () => Promise<unknown>, refusal: string) {
    instance.pending = true;
    instance.modal = modal;
    if (modal) position();
    try {
      const reply = await operation().then(
        result => ({ id, result }),
        () => ({ id, error: { code: -32000, message: refusal } }),
      );
      if (current(instance)) await send(view, reply);
    } finally {
      instance.pending = false;
      instance.modal = false;
      if (current(instance)) position();
    }
  }

  async function receive(instance: Instance, view: WebContentsView, source: McpUiTarget,
    doc: McpUiDocument & { openedFile?: OpenedFileAsset }) {
    const page = view.webContents;
    let negotiated = false;
    while (current(instance)) {
      const data: unknown = await page.executeJavaScript('window.receive()');
      if (!current(instance)) return;
      if (object(data) && instance.initialized && view.getVisible()) {
        const action = header(instance)?.controls.find(control => control.action === data.action)?.action;
        if (action) notify(instance, { type: 'header', action });
        continue;
      }
      if (typeof data !== 'string') continue;
      const message: unknown = JSON.parse(data);
      if (!object(message) || message.jsonrpc !== '2.0') continue;
      const { id, method, params } = message;
      const request = instance.editor?.request;
      if (request && id === request.id && method === undefined) {
        request.settle(message.result);
        continue;
      }
      if (id === undefined) {
        if (method === 'ui/notifications/initialized' && negotiated && !instance.initialized) {
          instance.initialized = true;
          await publishContext(instance);
          await send(view, { method: 'ui/notifications/tool-input', params: { arguments: doc.input ?? {} } });
          if (doc.result !== undefined) await send(view, { method: 'ui/notifications/tool-result', params: doc.result });
        } else if (method === drawioStateNotification && instance.editor && instance.initialized && object(params) &&
            typeof params.ready === 'boolean' && typeof params.dirty === 'boolean' && typeof params.busy === 'boolean' &&
            typeof params.title === 'string' && params.title.length <= 160) {
          const state = { ready: params.ready, dirty: params.dirty, busy: params.busy, title: params.title };
          const old = instance.editor.state;
          instance.editor.state = state;
          if (!old || state.ready !== old.ready || state.dirty !== old.dirty || state.busy !== old.busy || state.title !== old.title)
            notify(instance, { type: 'editorState', ...state });
        } else if (method === 'ui/notifications/size-changed' && allowed(instance, view) &&
            object(params) && typeof params.height === 'number' && Number.isFinite(params.height) && params.height > 0) {
          notify(instance, { type: 'resize', height: Math.max(160, Math.min(1200, Math.round(params.height))) });
        } else if (method === 'ui/notifications/request-teardown' && allowed(instance, view)) {
          notify(instance, { type: 'close' });
        }
        continue;
      }
      if (!(text(id) || Number.isSafeInteger(id))) continue;
      const reject = (code: number, reason: string) => send(view, { id, error: { code, message: reason } });
      if (method === 'ping') await send(view, { id, result: {} });
      else if (method === 'ui/initialize' && !negotiated) {
        negotiated = true;
        const capabilities = object(params) && object(params.appCapabilities) ? params.appCapabilities : {};
        const experimental = object(capabilities.experimental) ? capabilities.experimental : {};
        const shared = experimental[McpUiSharedHeader];
        instance.sharedHeader = object(shared) && shared.version === 1;
        if (instance.sharedHeader) position();
        const hostContext = context(services.language(), instance);
        instance.hostContext = JSON.stringify(hostContext);
        await send(view, { id, result: {
          protocolVersion: '2026-01-26', hostInfo: { name: PRODUCT_NAME, version: app.getVersion() },
          hostCapabilities: {
            ...(doc.lease && { serverTools: {}, serverResources: {}, openLinks: {} }),
            ...((doc.lease || instance.editor) && { downloadFile: {} }),
            sandbox: { permissions: {}, csp: {} },
            experimental: {
              [McpUiSharedHeader]: mcpAppHeaderCapability,
              ...((doc.lease || instance.editor) && instance.openedFile && { [OpenedFileMethod]: instance.openedFile.info }),
            },
          },
          hostContext,
        } });
        notify(instance, { type: 'sharedHeader', supported: instance.sharedHeader });
      } else if (method === 'ui/request-display-mode' && allowed(instance, view)) {
        const mode = object(params) && params.mode;
        const hostContext = context(services.language(), instance);
        if (mode !== 'inline' && mode !== 'fullscreen') {
          await reject(-32602, 'Unsupported display mode');
        } else if (!hostContext.availableDisplayModes.includes(mode)) {
          await send(view, { id, result: { mode: hostContext.displayMode } });
        } else {
          await send(view, { id, result: { mode } });
          notify(instance, { type: 'display', mode });
        }
      } else if (method === 'ui/open-link' && !instance.readOnly && doc.lease && allowed(instance, view)) {
        const opened = object(params) && await openSystemBrowserLink(params.url);
        if (current(instance)) await send(view, { id, result: opened ? {} : { isError: true } });
      } else if (method === drawioOpenFileMethod && !instance.readOnly && editorCurrent(instance) && allowed(instance, view)) {
        const generation = instance.editor?.generation;
        const attached = () => editorCurrent(instance) && !suspended && !instance.readOnly && instance.editor?.generation === generation;
        const dirty = instance.editor?.state?.dirty === true || object(params) && params.dirty === true;
        void respondWhilePending(instance, view, id, true, async () => {
          const file = await services.drawing.open(dirty, services.language(), attached);
          if (!file || !attached()) return null;
          instance.openedFile = file;
          return file.info;
        }, 'File unavailable').catch(() => failed(instance));
      } else if (method === 'ui/download-file' && !instance.readOnly && (doc.lease || instance.editor) && allowed(instance, view)) {
        const file = object(params) && readMcpExport(params.contents);
        if (!file) {
          await send(view, { id, result: { isError: true } });
          continue;
        }
        const admittedAccess = accessVersion();
        const generation = instance.editor?.generation;
        void respondWhilePending(instance, view, id, true, () => (instance.editor ?
          services.drawing.save(file, () => editorCurrent(instance) && !suspended && instance.editor?.generation === generation) :
          exportMcpAppFile(win, file, services.directory(), () => current(instance) && !suspended &&
            !instance.readOnly && admittedAccess === accessVersion())).catch(() => ({ isError: true })),
          'Export unavailable').catch(() => failed(instance));
      } else if (method === OpenedFileMethod && instance.initialized && instance.openedFile) {
        const file = instance.openedFile;
        const admittedAccess = accessVersion();
        const readable = () => !instance.readOnly && file.current() && (instance.editor ?
          editorCurrent(instance) : admittedAccess === accessVersion() && view.getVisible());
        if (!object(params) || !readable() || instance.pending) {
          await reject(-32000, 'File unavailable');
          continue;
        }
        const bytes = await file.read(params.offset, params.length).catch(() => null);
        if (!current(instance)) return;
        if (!bytes || !readable() || instance.openedFile !== file) {
          await reject(-32000, 'File unavailable');
          continue;
        }
        const envelope = JSON.stringify({ jsonrpc: '2.0', id });
        await page.executeJavaScript('window.respond({...JSON.parse(' + JSON.stringify(envelope) +
          '), result:{bytes: Uint8Array.from(atob(' + JSON.stringify(bytes.toString('base64')) + '), byte => byte.charCodeAt(0))}})');
      } else if (method === 'tools/list' && !instance.readOnly && doc.lease && allowed(instance, view)) {
        if (object(params) && params.cursor !== undefined) await reject(-32602, 'Invalid tool cursor');
        else await send(view, { id, result: { tools: (doc.tools ?? []).filter(tool => doc.callable.includes(tool.name)) } });
      } else if (method === 'tools/call' && instance.initialized) {
        if (!object(params) || !text(params.name) || params.arguments !== undefined && !object(params.arguments)) {
          await reject(-32602, 'Invalid arguments');
          continue;
        }
        const lease = doc.lease;
        if (!allowed(instance, view) || instance.readOnly || !lease || !doc.callable.includes(params.name)) {
          await reject(-32000, 'App unavailable');
          continue;
        }
        const { name, arguments: args } = params;
        const { controller, grants } = instance.toolApprovals;
        const signal = AbortSignal.any([instance.controller.signal, controller.signal]);
        const grant = appToolGrant(doc, source.appId, name, grants);
        void respondWhilePending(instance, view, id, true,
          () => services.call(source, doc.server, name, args ?? {}, signal, lease, grant),
          'Tool request declined or outcome unknown. Do not retry automatically.').catch(() => failed(instance));
      } else if (method === 'resources/read' || method === 'resources/list' || method === 'resources/templates/list') {
        const request = resourceRequest(method, params);
        if (!request) {
          await reject(-32602, 'Invalid resource request');
          continue;
        }
        const lease = doc.lease;
        if (!allowed(instance, view) || instance.readOnly || !lease) {
          await reject(-32000, 'App unavailable');
          continue;
        }
        const viewResource = request.method === 'resources/read' && request.uri === doc.resourceUri;
        const resourceGrant = request.method === 'resources/read' && !viewResource ? instance.resourceGrants.get(request.uri) : undefined;
        if (request.method === 'resources/read' && !viewResource && !resourceGrant) {
          await reject(-32000, 'Resource was not advertised to this view');
          continue;
        }
        void respondWhilePending(instance, view, id, !!resourceGrant, async () => {
          const { result, grants } = await services.resource(source, doc.server, request, instance.controller.signal, lease, resourceGrant);
          if (current(instance)) {
            for (const { uri, grant } of grants ?? []) {
              if (instance.resourceGrants.size >= 128 && !instance.resourceGrants.has(uri)) break;
              instance.resourceGrants.set(uri, grant);
            }
          }
          return result;
        }, 'Resource request unavailable').catch(() => failed(instance));
      } else await reject(-32601, 'Unsupported method');
    }
  }

  async function open(id: string, source: McpUiTarget, approved?: {
    doc: McpUiDocument & { openedFile?: OpenedFileAsset }; assets: Asset[]; bounds?: McpUiBounds;
  }): Promise<McpUiState | null> {
    if (source.appId === drawioAppId && !approved) {
      if (!services.drawingEnabled() || source.sessionId !== services.owner()) return null;
      // The physical view belongs to the exact native tool/file source. A
      // different workspace cannot reuse a previously granted file path.
      if (source.file && source.file.workspace !== services.directory()) return null;
      const saved = [...instances.values()].find(instance => instance.editor?.detached && sameEditor(instance.source, source));
      if (saved?.editor) {
        instances.delete(saved.id);
        saved.id = id;
        saved.editor.detached = false;
        instances.set(id, saved);
        return { resources: [], readOnly: saved.readOnly, sharedHeader: saved.sharedHeader, editorState: saved.editor.state };
      }
    }
    const instance: Instance = { id, source, controller: new AbortController(), resourceGrants: new Map(),
      toolApprovals: appToolApprovals(), bounds: approved?.bounds };
    instances.set(id, instance);
    let phase = 'resource';
    try {
      const doc = approved?.doc ?? await services.load(source);
      const loaded = approved ? await download(approved.assets, instance.controller.signal) : [];
      if (!current(instance)) return null;
      if (isDrawioDocument(source, doc)) {
        phase = 'editor assets';
        const assets = drawioAssetPolicy(await services.drawing.assetBase());
        if (!current(instance) || source.sessionId !== services.owner() || !services.drawingEnabled()) {
          void closeInstance(instance);
          return null;
        }
        if (doc.openedFile && (doc.openedFile.info.byteLength > DRAWIO_FILE_MAX_BYTES || !doc.openedFile.info.byteLength))
          throw new Error('Invalid draw.io file size');
        instance.editor = { assets, generation: 0 };
      }
      instance.openedFile = doc.openedFile;
      instance.launchedReadOnly = doc.readOnly === true;
      instance.readOnly = instance.launchedReadOnly || !instance.editor && accessVersion() === null;
      if (!doc.html || Buffer.byteLength(doc.html) > 2 * 1024 * 1024) throw new Error('Invalid resource');
      phase = 'sandbox';
      const view = new WebContentsView({ webPreferences: {
        session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
        webSecurity: true, allowRunningInsecureContent: false, navigateOnDragDrop: false,
        disableDialogs: true, spellcheck: false, devTools: false, autoplayPolicy: 'document-user-activation-required',
      } });
      instance.view = view;
      view.setVisible(false);
      win.contentView.addChildView(view);
      const page = view.webContents;
      const editor = instance.editor?.assets;
      const url = editor ? drawioShellURL(editor.prefix) : shellURL;
      if (editor) routes.set(page.id, { url, assets: editor });
      page.setAudioMuted(true);
      page.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      page.setWindowOpenHandler(() => ({ action: 'deny' }));
      page.on('will-redirect', event => event.preventDefault());
      page.on('will-frame-navigate', event => {
        if (event.isMainFrame || event.url !== 'about:srcdoc' && !editor?.navigation(event.url)) {
          event.preventDefault();
          queueMicrotask(() => failed(instance));
        }
      });
      // Chromium can replace a blocked iframe with its internal error document
      // before will-frame-navigate. Never leave that document on the RPC bridge.
      page.on('did-fail-load', () => failed(instance));
      page.on('did-start-navigation', event => {
        if (!event.isMainFrame && !event.isSameDocument && event.url !== 'about:srcdoc' &&
            event.url !== 'about:blank' && !editor?.navigation(event.url)) queueMicrotask(() => failed(instance));
      });
      page.on('will-prevent-unload', event => event.preventDefault());
      page.on('render-process-gone', () => failed(instance));
      const pageId = page.id;
      page.on('destroyed', () => { routes.delete(pageId); failed(instance); });
      await page.loadURL(url);
      if (!current(instance)) return null;
      const assets = approved || editor ? [] : await available(view, doc);
      if (!current(instance)) return null;
      if (assets.length) instance.resources = () => {
        const box = instance.bounds;
        void closeInstance(instance);
        return open(id, source, { doc, assets, bounds: box });
      };
      const prefix = editor ? guard.replace("frame-src 'none'", `frame-src ${editor.prefix}`) + editor.bootstrap : guard;
      phase = 'mount';
      await page.executeJavaScript('window.mount(...' + JSON.stringify([prefix, doc.html, loaded]) + ')');
      if (!current(instance)) return null;
      instance.initialized = false;
      position();
      void receive(instance, view, source, doc).catch(() => failed(instance));
      return {
        resources: assets.map(asset => asset.url), partial: approved && loaded.length !== approved.assets.length,
        readOnly: instance.readOnly || undefined,
      };
    } catch {
      if (source.appId === drawioAppId && current(instance)) mainLog.warn('Drawio', 'Could not open drawing', { phase });
      failed(instance);
      return null;
    }
  }
  listen(McpUiChannel.Open, (id, source) =>
    text(id) && !instances.has(id) && target(source) && !win.isDestroyed() ? open(id, source) : null);
  listen(McpUiChannel.Resources, id => {
    const instance = typeof id === 'string' ? instances.get(id) : undefined;
    if (!instance?.view?.getVisible() || instance.readOnly || instance.pending || suspended || !instance.resources) return null;
    return instance.resources();
  });
  listen(McpUiChannel.Layout, (id, value) => {
    const instance = typeof id === 'string' ? instances.get(id) : undefined;
    if (!instance || instance.editor?.detached) return;
    instance.bounds = bounds(value);
    position();
    if (instance.bounds) void publishContext(instance).catch(() => failed(instance));
  });
  listen(McpUiChannel.Detach, id => {
    const instance = typeof id === 'string' ? instances.get(id) : undefined;
    if (instance) detach(instance);
  });
  listen(McpUiChannel.Close, id => {
    const instance = typeof id === 'string' ? instances.get(id) : undefined;
    return instance ? closeInstance(instance) : undefined;
  });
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
  async function editorTool(sessionId: string, name: string, args: object, deadline: number, signal: AbortSignal) {
    const visible = [...instances.values()].filter(instance => instance.source.sessionId === sessionId &&
      editorCurrent(instance) && instance.editor?.state?.ready && !instance.readOnly && instance.view?.getVisible());
    const expected = 'view' in args && object(args.view) ? args.view.canvasId : undefined;
    const focused = visible.find(instance => instance.view?.webContents.isFocused());
    const sidebar = visible.find(instance => instance.bounds?.presentation === 'sidebar');
    const selected = typeof expected === 'string' ? visible.find(instance => instance.editor?.canvasId === expected) :
      focused ?? sidebar ?? (visible.length === 1 ? visible[0] : undefined);
    if (!selected?.editor || !selected.view || selected.pending || selected.editor.request || signal.aborted || deadline <= Date.now())
      throw new Error('No active drawing');
    const instance = selected;
    const { view, editor } = selected;
    const id = randomUUID();
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    return new Promise<unknown>((resolve, reject) => {
      function settle(value?: unknown) {
        if (editor.request?.id !== id) return;
        editor.request = undefined;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        if (!editorCurrent(instance) || signal.aborted || !object(value) || value.isError || !object(value.structuredContent)) {
          void view.webContents.executeJavaScript(`window.cancelEditor(${JSON.stringify(id)})`).catch(() => {});
          reject(new Error('The drawing changed or is unavailable'));
          return;
        }
        if (typeof value.structuredContent.canvasId === 'string') editor.canvasId = value.structuredContent.canvasId;
        resolve(value.structuredContent);
      }
      const abort = () => settle();
      const timer = setTimeout(abort, deadline - Date.now());
      editor.request = { id, settle };
      signal.addEventListener('abort', abort, { once: true });
      void view.webContents.executeJavaScript('window.callEditor(JSON.parse(' + JSON.stringify(payload) + '))').catch(abort);
    });
  }

  const hasUnsavedEditors = () => [...instances.values()].some(instance => instance.editor?.state?.dirty);
  return { reset, closeSession, syncAccess, editorTool, hasUnsavedEditors };
}
