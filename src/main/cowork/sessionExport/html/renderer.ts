import { app, BrowserWindow, session } from 'electron';

import {
  SESSION_EXPORT_HTML_PREVIEW_ASSET_LIMIT,
  SESSION_EXPORT_HTML_PREVIEW_OUTPUT_LIMIT,
  SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT,
  type SessionExportHtmlResource,
  type SessionExportHtmlResourceReference,
} from '../../../../shared/cowork/sessionExportHtmlPreview';
import {
  SESSION_DIAGRAM_CSP,
  SESSION_DIAGRAM_DOCUMENT,
} from '../../../core/window/renderer/applicationRendererHost';
import { isRecord } from '../messages';
import {
  readSessionExportAppReferenceDisplay,
  type SessionExportAppReference,
  type SessionExportAppReferenceScope,
} from './appReference';
import type { SessionExportHtmlPreviewRender } from './htmlPreview';

const TIMEOUT_MS = 8_000;
const MAX_CONSECUTIVE_FAILURES = 2;
const MAX_SOURCE_CHARS = 20_000;
const MAX_SVG_CHARS = 2 * 1024 * 1024;

type RendererKind = 'diagram' | 'history';
type RendererOptions = { applicationUrl: string | undefined; signal: AbortSignal; assertCurrent: () => void };
type HistoryPresentationEntry = { hash: string; entry: string };
type RendererBinding = {
  documentUrl: string;
  origin: string;
  development: boolean;
  kind: RendererKind;
  presentationRoots: readonly string[];
};
type RendererAttempt = { window?: BrowserWindow; loading?: Promise<BrowserWindow> };
type RendererSession = { value: Electron.Session; proxyReady?: Promise<void> };

const bindings = new Map<number, RendererBinding>();
const rendererSessions = new Map<RendererKind, RendererSession>();

function describeRenderer(
  applicationUrl: string | undefined,
  kind: RendererKind,
  presentationRoots: readonly string[] = [],
): RendererBinding | undefined {
  if (!applicationUrl || !URL.canParse(applicationUrl)) return;
  const source = new URL(applicationUrl);
  if (
    source.protocol !== 'http:' || source.username || source.password || source.search ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(source.hostname) ||
    !['/', '/index.html'].includes(source.pathname)
  ) return;
  return {
    origin: source.origin,
    documentUrl: new URL(`/${SESSION_DIAGRAM_DOCUMENT}`, source.origin).href,
    development: !app.isPackaged,
    kind,
    presentationRoots,
  };
}

function allowsRequest(binding: RendererBinding, request: Electron.OnBeforeRequestListenerDetails): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  if (request.resourceType === 'mainFrame') return request.url === binding.documentUrl;
  if (!['script', 'stylesheet', 'font'].includes(request.resourceType)) return false;
  if (!URL.canParse(request.url)) return false;
  const url = new URL(request.url);
  if (url.origin !== binding.origin || url.username || url.password) return false;
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return false;
  }
  if (pathname.startsWith('/assets/app-plugins/')) {
    // The development asset middleware strips only Vite's static import marker.
    return request.resourceType === 'script' &&
      (!url.search || (binding.development && url.search === '?import')) &&
      url.pathname === pathname &&
      binding.presentationRoots.some(root => pathname.startsWith(root)) &&
      /^[a-zA-Z0-9_./-]+\.(?:mjs|js)$/u.test(pathname) && !pathname.includes('..');
  }
  // Vite serves source modules and its own dependencies locally in development.
  return binding.development ||
    (!url.search && /^\/assets\/.+\.(?:m?js|css|woff2?|ttf|otf)$/iu.test(pathname));
}

function getRendererSession(kind: RendererKind): RendererSession {
  const existing = rendererSessions.get(kind);
  if (existing) return existing;
  const value = session.fromPartition(`session-export-${kind}`, { cache: false });
  value.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  value.setPermissionCheckHandler(() => false);
  value.on('will-download', event => event.preventDefault());
  value.webRequest.onBeforeRequest((request, callback) => {
    const binding = request.webContentsId === undefined ? undefined : bindings.get(request.webContentsId);
    callback({ cancel: binding?.kind !== kind || !allowsRequest(binding, request) });
  });
  value.webRequest.onHeadersReceived((request, callback) => {
    const binding = request.webContentsId === undefined ? undefined : bindings.get(request.webContentsId);
    if (binding?.kind !== kind || !binding.development ||
      request.url !== binding.documentUrl || request.resourceType !== 'mainFrame') {
      callback({});
      return;
    }
    // The packaged host supplies this policy itself; Vite does not.
    const responseHeaders = Object.fromEntries(Object.entries(request.responseHeaders ?? {})
      .filter(([name]) => name.toLowerCase() !== 'content-security-policy'));
    callback({ responseHeaders: { ...responseHeaders, 'Content-Security-Policy': [SESSION_DIAGRAM_CSP] } });
  });
  const configured = { value };
  rendererSessions.set(kind, configured);
  return configured;
}

async function loadRenderer(
  target: RendererBinding,
  attempt: RendererAttempt,
  isCurrent: () => boolean,
  onGone: () => void,
): Promise<BrowserWindow> {
  const renderer = getRendererSession(target.kind);
  renderer.proxyReady ??= renderer.value.setProxy({ mode: 'direct' }).catch((error: unknown): never => {
    renderer.proxyReady = undefined;
    throw error;
  });
  await renderer.proxyReady;
  if (!isCurrent()) throw new Error('Session export renderer ended');
  const child = new BrowserWindow({
    show: false,
    width: 1000,
    height: 720,
    webPreferences: {
      session: renderer.value,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      webviewTag: false,
      plugins: false,
      disableDialogs: true,
      navigateOnDragDrop: false,
      backgroundThrottling: false,
    },
  });
  attempt.window = child;
  const contents = child.webContents;
  const contentsId = contents.id;
  bindings.set(contentsId, target);
  contents.once('destroyed', () => bindings.delete(contentsId));
  contents.once('render-process-gone', onGone);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-frame-navigate', event => event.preventDefault());
  contents.on('will-redirect', event => event.preventDefault());
  await child.loadURL(target.documentUrl);
  return child;
}

function assertRendererWindow(child: BrowserWindow, binding: RendererBinding, isCurrent: () => boolean): void {
  if (!isCurrent() || child.isDestroyed() || child.webContents.getURL() !== binding.documentUrl)
    throw new Error('Session export renderer unavailable');
}

async function rendererRequest<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort = () => {};
  try {
    const interruption = new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => reject(new Error('Session export renderer timed out')), TIMEOUT_MS);
    });
    return await Promise.race([run(), interruption]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

export function createSessionExportDiagramRenderer(options: RendererOptions): {
  renderDiagram: (source: string) => Promise<string | undefined>;
  collectHtmlResources: (
    source: string, styles?: readonly SessionExportHtmlResource[],
  ) => Promise<SessionExportHtmlResourceReference[]>;
  prepareHtmlPreview: SessionExportHtmlPreviewRender;
  close: () => void;
} {
  const { signal, assertCurrent } = options;
  // The IPC handler has already authenticated the main frame on this origin.
  const binding = describeRenderer(options.applicationUrl, 'diagram');
  let current: RendererAttempt | undefined;
  let consecutiveFailures = 0;
  let closed = false;

  const retire = (attempt: RendererAttempt) => {
    if (current !== attempt) return;
    current = undefined;
    const child = attempt.window;
    if (child && !child.isDestroyed()) child.destroy();
  };
  const fail = (attempt: RendererAttempt) => {
    if (current !== attempt) return;
    consecutiveFailures++;
    retire(attempt);
  };
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', close);
    if (current) retire(current);
  };

  const evaluate = async (expression: string | undefined): Promise<unknown> => {
    assertCurrent();
    if (closed || signal.aborted || consecutiveFailures >= MAX_CONSECUTIVE_FAILURES || !binding || !expression) return;
    const attempt = current ??= {};
    signal.addEventListener('abort', close, { once: true });
    const isCurrent = () => current === attempt;
    const result = await rendererRequest(signal, async () => {
      const child = await (attempt.loading ??= loadRenderer(binding, attempt, isCurrent, () => fail(attempt)));
      assertRendererWindow(child, binding, isCurrent);
      const value: unknown = await child.webContents.executeJavaScript(expression);
      assertRendererWindow(child, binding, isCurrent);
      consecutiveFailures = 0;
      return value;
    }).catch((): undefined => {
      fail(attempt);
      return undefined;
    });
    assertCurrent();
    return result;
  };
  return {
    close,
    async renderDiagram(source) {
      const value = await evaluate(source.trim() && source.length <= MAX_SOURCE_CHARS
        ? `window.renderSessionExportDiagram(${JSON.stringify(source)}).catch(() => undefined)` : undefined);
      if (typeof value === 'string' && value.length <= MAX_SVG_CHARS && /^\s*<svg(?:\s|>)/u.test(value)) return value;
    },
    async collectHtmlResources(source, styles = []) {
      const value = await evaluate(source.length <= SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT
        ? `window.collectSessionExportHtmlResources(${JSON.stringify(source)}, ${JSON.stringify(styles)}).catch(() => undefined)`
        : undefined);
      return Array.isArray(value) ? value.slice(0, SESSION_EXPORT_HTML_PREVIEW_ASSET_LIMIT).flatMap(resource => {
        if (!isRecord(resource)) return [];
        const { kind, reference, stylesheet } = resource;
        if ((kind !== 'asset' && kind !== 'stylesheet') || typeof reference !== 'string') return [];
        if (typeof stylesheet === 'string') return [{ kind, reference, stylesheet }];
        return stylesheet === undefined ? [{ kind, reference }] : [];
      }) : [];
    },
    async prepareHtmlPreview(source, resources = []) {
      const value = await evaluate(source.length <= SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT
        ? `window.prepareSessionExportHtmlPreview(${JSON.stringify(source)}, ${JSON.stringify(resources)}).catch(() => undefined)`
        : undefined);
      if (!isRecord(value)) return;
      const { htmlOpen, head, body } = value;
      if (typeof htmlOpen !== 'string' || typeof head !== 'string' || typeof body !== 'string' ||
        !/^<html(?:\s|>)/u.test(htmlOpen) || !/^<body(?:\s|>)/u.test(body) || !body.endsWith('</body>') ||
        htmlOpen.length + head.length + body.length > SESSION_EXPORT_HTML_PREVIEW_OUTPUT_LIMIT) return;
      return { htmlOpen, head, body };
    },
  };
}

export function createSessionExportHistoryRenderer(options: RendererOptions & {
  presentations: readonly HistoryPresentationEntry[];
}): {
  hiddenMessages: (serializedMessages: string) => Promise<readonly boolean[]>;
  appReferences: (
    serializedMessages: string,
    scope: SessionExportAppReferenceScope,
  ) => Promise<readonly (SessionExportAppReference | null)[] | undefined>;
  close: () => void;
} {
  const { signal, assertCurrent, presentations } = options;
  const roots = presentations.map(({ hash, entry }) => {
    const root = `/assets/app-plugins/${hash}/presentation/`;
    if (!/^[a-f0-9]{64}$/u.test(hash) || !entry.startsWith(root) || entry.includes('..') ||
      !/^[a-zA-Z0-9_./-]+\.(?:mjs|js)$/u.test(entry))
      throw new Error('Invalid history presentation entry');
    return root;
  });
  const binding = describeRenderer(options.applicationUrl, 'history', roots);
  const attempt: RendererAttempt = {};
  let canProjectAppReferences = true;
  let closed = false;
  const isCurrent = () => !closed && !signal.aborted;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', close);
    if (attempt.window && !attempt.window.isDestroyed()) attempt.window.destroy();
  };
  const loadHistory = async (target: RendererBinding): Promise<BrowserWindow> => {
    const child = await loadRenderer(target, attempt, isCurrent, close);
    assertRendererWindow(child, target, isCurrent);
    const entries = JSON.stringify(presentations.map(({ entry }) => entry));
    const ready: unknown = await child.webContents.executeJavaScript(
      `window.initializeSessionExportHistory(${JSON.stringify(entries)})`,
    );
    assertRendererWindow(child, target, isCurrent);
    if (ready !== true) throw new Error('History presentation unavailable');
    return child;
  };

  return {
    close,
    async appReferences(serializedMessages, { sessionKey, sessionId }) {
      assertCurrent();
      signal.throwIfAborted();
      if (!isCurrent() || !binding || !canProjectAppReferences) return;
      signal.addEventListener('abort', close, { once: true });
      try {
        return await rendererRequest(signal, async () => {
          const child = await (attempt.loading ??= loadHistory(binding));
          assertRendererWindow(child, binding, isCurrent);
          const args = [serializedMessages, sessionKey, sessionId].map(value => JSON.stringify(value)).join(',');
          const result: unknown = await child.webContents.executeJavaScript(
            `window.projectSessionExportAppReferences(${args})`,
          );
          assertRendererWindow(child, binding, isCurrent);
          if (!Array.isArray(result)) throw new Error('Invalid history App reference outcome');
          return Array.from(result, value => {
            if (value === null) return null;
            const reference = readSessionExportAppReferenceDisplay(value);
            if (!reference) throw new Error('Invalid history App reference');
            return reference;
          });
        });
      } catch {
        // App reference enrichment is optional. Keep mandatory visibility available for other pages.
        canProjectAppReferences = false;
      } finally {
        assertCurrent();
        signal.throwIfAborted();
      }
    },
    async hiddenMessages(serializedMessages) {
      assertCurrent();
      if (!isCurrent() || !binding) throw new Error('History presentation unavailable');
      signal.addEventListener('abort', close, { once: true });
      try {
        const mask = await rendererRequest(signal, async () => {
          const child = await (attempt.loading ??= loadHistory(binding));
          assertRendererWindow(child, binding, isCurrent);
          const result: unknown = await child.webContents.executeJavaScript(
            `window.hiddenSessionExportMessages(${JSON.stringify(serializedMessages)})`,
          );
          assertRendererWindow(child, binding, isCurrent);
          if (!Array.isArray(result) || Array.from(result).some(hidden => typeof hidden !== 'boolean'))
            throw new Error('Invalid history presentation outcome');
          return result as boolean[];
        });
        assertCurrent();
        return mask;
      } catch (error) {
        close();
        throw error;
      }
    },
  };
}
