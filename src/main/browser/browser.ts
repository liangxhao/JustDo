import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { app, type BrowserWindow, session, WebContentsView } from 'electron';

import { type BrowserBounds, BrowserChannel, type BrowserState, type BrowserVisit, webAddress } from '../../shared/browser/browser.js';
import { AnnotationChannel } from '../../shared/browser/browser-annotation.js';
import type { ProxyConfig } from '../../shared/network/proxy.js';
import type { SelectedAttachment } from '../../shared/protocol.js';
import { browserTools } from './agent/browser-tools.js';
import { browserAnnotation } from './browser-annotation.js';
import { connectBrowserOptions } from './browser-options.js';
import { connectBrowserImport } from './data/browser-import.js';
import { browserPopup } from '../core/window/browser-popup.js';
import { browserDownloads } from './downloads/browser-downloads.js';
import { browserDownloadLocation } from './downloads/browser-download-location.js';
import { browserDemonstration } from './recording/browser-demonstration.js';
import { loadBrowserFavicon, normalizeBrowserFavicon } from './history/browser-favicon.js';
import { withJsonFile } from '../storage/replace-file.js';

type Listen = (channel: string, handler: (value: unknown, extra: unknown) => unknown) => void;
const recentLimit = 8;
const historyLimit = 500;
const historyFileLimit = 16 * 1024 * 1024;
const partition = 'embedded-browser';
let proxyLogin: { id: symbol; host: string; port: number; username: string; password: string } | undefined;

// Main awaits this before accepting navigation and before acknowledging a change.
export async function applyBrowserProxy(value: ProxyConfig) {
  const isolated = session.fromPartition(partition);
  proxyLogin = undefined;
  // A changed account or an unauthenticated route must never reuse an earlier challenge.
  await isolated.clearAuthCache();
  await isolated.setProxy(value.mode === 'manual' ? {
    mode: 'fixed_servers', proxyRules: value.url, proxyBypassRules: ['<local>', value.bypass].filter(Boolean).join(','),
  } : { mode: value.mode });
  // Chromium otherwise reuses sockets opened through the previous route.
  await isolated.closeAllConnections();
  if (value.mode === 'manual' && value.username && value.password) {
    const endpoint = new URL(value.url);
    proxyLogin = {
      id: Symbol(), host: endpoint.hostname.replace(/^\[|\]$/g, ''),
      port: Number(endpoint.port || (endpoint.protocol === 'https:' ? 443 : 80)),
      username: value.username, password: value.password,
    };
  }
}

function visit(url: unknown, title: unknown, pinned: unknown): BrowserVisit | undefined {
  const address = webAddress(url);
  if (!address || address.length > 4096) return;
  const site = new URL(address);
  // Do not keep common login redirects and signed URLs in the launcher.
  const sensitive = /^(?:(?:access[_-]?|id[_-]?|refresh[_-]?)?token|password|secret|code|api[_-]?key|(?:x-amz-|x-goog-)?signature|sig)$/i;
  const fragment = new URLSearchParams(site.hash.slice(1).replace(/\?/g, '&'));
  for (const key of [...site.searchParams.keys(), ...fragment.keys()]) if (sensitive.test(key)) return;
  const text = typeof title === 'string' ? title.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, '').trim().slice(0, 180) : '';
  return { url: address, title: text || site.host, pinned: pinned === true };
}

function recentSites(entries: BrowserVisit[]) {
  return entries.toSorted((a, b) => Number(b.pinned) - Number(a.pinned)).slice(0, recentLimit);
}

function retainedVisits(entries: BrowserVisit[]) {
  const retained = new Set(entries.filter(entry => entry.pinned).map(entry => entry.url));
  const icons = new Set(recentSites(entries).map(entry => entry.url));
  for (const entry of entries) {
    if (retained.size === historyLimit) break;
    retained.add(entry.url);
  }
  return entries.filter(entry => retained.has(entry.url)).map(entry => {
    if (!entry.faviconUrl || icons.has(entry.url)) return entry;
    const { url, title, pinned, lastVisitAt } = entry;
    return { url, title, pinned, ...(lastVisitAt ? { lastVisitAt } : {}) };
  });
}

function readVisits(file: string) {
  const items = new Map<string, BrowserVisit>();
  try {
    if (statSync(file).size > historyFileLimit) return [];
    const records = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(records)) {
      let pinned = 0;
      for (const item of records) {
        const valid = visit(item?.url, item?.title, item?.pinned === true && pinned < recentLimit);
        if (!valid || items.has(valid.url)) continue;
        if (valid.pinned) pinned++;
        const faviconUrl = normalizeBrowserFavicon(item?.faviconUrl);
        const lastVisitAt: unknown = item?.lastVisitAt;
        items.set(valid.url, {
          ...valid, ...(faviconUrl ? { faviconUrl } : {}),
          ...(typeof lastVisitAt === 'number' && Number.isSafeInteger(lastVisitAt) &&
            lastVisitAt > 0 && lastVisitAt <= 8.64e15 ? { lastVisitAt } : {}),
        });
      }
    }
  } catch {
    // Missing or invalid optional history does not block the desktop.
  }
  return retainedVisits([...items.values()]);
}

function viewport(input: unknown): BrowserBounds | undefined {
  const area = input as BrowserBounds | null;
  if (!area || ![area.x, area.y, area.width, area.height].every(Number.isFinite) || area.width <= 0 || area.height <= 0) return;
  return area;
}

interface Tab {
  id: string;
  url: string;
  title: string;
  faviconUrl?: string;
  view?: WebContentsView;
  popup?: ReturnType<typeof browserPopup>;
  error?: BrowserState['error'];
}

type AdmitPictures = (session: string, collect: () => { name: string; bytes: ArrayBuffer }[] | undefined) =>
  Promise<SelectedAttachment[] | undefined>;

export function connectBrowser(win: BrowserWindow, listen: Listen, browserDirectory: string, testing: boolean,
  language: () => string, tabLimit: () => number,
  admitPictures: AdmitPictures) {
  const file = resolve(browserDirectory, 'browser-visits.json');
  const isolated = session.fromPartition(partition);
  isolated.setPermissionRequestHandler((_sender, _permission, respond) => respond(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.setDevicePermissionHandler(() => false);

  let visits = readVisits(file);
  let recent = recentSites(visits);
  const historyFaviconRequests = new Map<string, Promise<string | undefined>>();
  const historyFaviconLifetime = new AbortController();
  const tabs = new Map<string, Tab>();
  let active: Tab | undefined;
  let documentRevision = 0;
  let approvedTab: BrowserState['approvedTab'];
  let notifyFirstPage: (() => void) | undefined;
  let bounds: BrowserBounds | undefined;
  let capacity = false;
  const downloadIntents = new WeakMap<Electron.WebContents, { until: number; target?: string }>();
  const grantDownload = (page: Electron.WebContents, target?: string) => {
    downloadIntents.set(page, { until: performance.now() + (target ? 15000 : 3500), target });
  };
  const windowVisible = () => !win.isDestroyed() && !win.isMinimized() && (testing || win.isVisible());
  function visiblePage() {
    const view = active?.view;
    if (!view?.getVisible() || !windowVisible()) return;
    if (!view.webContents.isDestroyed()) return view.webContents;
  }
  function readyPage() {
    const page = visiblePage();
    if (page && active && bounds && !active.error && !demonstration.isRecording() && !annotation.active() &&
        !page.isLoadingMainFrame() && page.getURL() === active.url) return page;
  }
  let sessionId = '';
  const demonstration = browserDemonstration({
    win, requests: isolated.webRequest, current: () => (testing || win.isFocused()) ? visiblePage() : undefined,
    address: url => visit(url, '', false)?.url, publish, zh: () => language() === 'zh',
  });
  isolated.webRequest.onBeforeRequest((details, next) => {
    const frame = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
    if (!frame) demonstration.begin(details);
    next({ cancel: frame && !webAddress(details.url) });
  });
  const tools = browserTools({
    onExecute: page => downloadIntents.delete(page),
    testing, get zh() { return language() === 'zh'; },
    navigate: address => !!active && navigate(active, address),
    canOpenFirst: () => !!sessionId && tabs.size === 0 && windowVisible() && !demonstration.isRecording(),
    async openFirst(address) {
      if (!open(address) || !active) throw new Error('Could not open the browser tab');
      const tab = active;
      const owner = sessionId;
      approvedTab = { sessionId: owner, tabId: tab.id };
      publish();
      // The native load and Renderer viewport can become ready in either order.
      const fallback = 'The first browser tab was opened. Ask the user to confirm the page is visible and loaded before requesting a snapshot.';
      const deadline = performance.now() + 5000;
      return new Promise<string>(resolve => {
        let timer: NodeJS.Timeout | undefined;
        function finish(result: string) {
          clearTimeout(timer);
          if (notifyFirstPage === check) notifyFirstPage = undefined;
          resolve(result);
        }
        function check() {
          if (active !== tab || sessionId !== owner || !windowVisible() || performance.now() >= deadline) finish(fallback);
          else if (tab.error) finish('Opened the first browser tab, but the page failed to load.');
          else if (readyPage()) finish('The first browser tab is ready. Request a separate snapshot to read it.');
        }
        notifyFirstPage = check;
        check();
        if (notifyFirstPage === check) timer = setTimeout(() => finish(fallback), 5000);
      });
    },
    address: value => visit(value, '', false)?.url,
    current: readyPage,
  });
  const location = browserDownloadLocation(win, browserDirectory, language);
  const downloads = browserDownloads(isolated, (page, initialURL) => {
    const view = active?.view;
    const intent = downloadIntents.get(page);
    downloadIntents.delete(page);
    return !!intent && intent.until > performance.now() && view?.webContents === page &&
      (intent.target ? webAddress(initialURL) === intent.target : view.getVisible()) &&
      !win.isDestroyed() && !win.isMinimized() && (testing || win.isFocused()) && !tools.automating();
  }, publish, location, testing ? app.getPath('userData') : undefined);
  function optionTarget() {
    const web = active?.view?.webContents;
    if (!active || !web || web.isDestroyed() || active.error || web.isLoadingMainFrame() ||
        web.getURL() !== active.url || !windowVisible() || tools.automating()) return;
    return { id: active.id, web, document: sessionId + ':' + documentRevision, revision: documentRevision,
      visible: active.view?.getVisible() === true };
  }

  const annotation = browserAnnotation((id, requireVisible) => {
    const target = optionTarget();
    if (target?.id !== id || demonstration.isRecording() || (requireVisible && target.web !== visiblePage())) return;
    return { web: target.web, scope: JSON.stringify([target.document, active?.view?.getBounds(), target.web.getZoomFactor()]) };
  });
  listen(AnnotationChannel.Start, async (id, revision) => {
    if (revision !== documentRevision) return;
    const frame = await annotation.start(id);
    if (frame) tools.invalidate();
    return frame;
  });
  listen(AnnotationChannel.Inspect, annotation.inspect);
  listen(AnnotationChannel.End, annotation.end);

  const currentBrowserOption = () => annotation.active() ? undefined : optionTarget();
  const imports = connectBrowserImport({
    win, listen, browserDirectory, browserSession: isolated,
    current: () => demonstration.isRecording() ? undefined : currentBrowserOption(), language,
  });
  const options = connectBrowserOptions({
    win, listen, browserSession: isolated, current: currentBrowserOption,
    clearHistory: () => removeVisits(undefined), clearDownloads: downloads.clear, clearPasswords: imports.clearPasswords,
    language, downloadPath: location.defaultPath,
  });
  function changeDocument() {
    documentRevision++;
    options.invalidate();
    annotation.clear();
    tools.invalidate();
  }

  listen(BrowserChannel.Download, (id, action) => downloads.act(id, action));
  listen(BrowserChannel.DownloadClear, downloads.clear);
  listen(BrowserChannel.DownloadLocation, location.change);
  listen(BrowserChannel.Demonstration, (id, action) => {
    if (!active || id !== active.id || tools.automating() || annotation.active()) return false;
    if (action === 'capture') return demonstration.capture();
    if (!demonstration.act(action)) return false;
    if (demonstration.isRecording()) tools.invalidate();
    return true;
  });
  listen(BrowserChannel.Picture, (id, step) => active?.id === id && active ? demonstration.preview(step) : undefined);
  listen(BrowserChannel.Pictures, async (id, input) => {
    const source = input as { sessionId?: string; steps?: unknown };
    if (!active || id !== active.id || !sessionId || source?.sessionId !== sessionId) return;
    try {
      return await admitPictures(sessionId, () => active?.id === id && sessionId === source.sessionId
        ? demonstration.collect(source.steps) : undefined);
    } catch { return; }
  });

  function snapshot(): BrowserState {
    const page = active?.view?.webContents;
    const history = page?.navigationHistory;
    return {
      tabs: [...tabs.values()].map(({ id, url, title, faviconUrl }) => ({
        id, url, title, ...(faviconUrl ? { faviconUrl } : {}),
      })),
      activeId: active?.id, documentRevision, approvedTab, capacity, recent, downloads: downloads.list(), demonstration: demonstration.state(),
      url: active?.url ?? '', title: active?.title ?? '', error: active?.error,
      loading: !!page?.isLoadingMainFrame(),
      canBack: !!history?.canGoBack(), canForward: !!history?.canGoForward(),
    };
  }
  function publish() {
    notifyFirstPage?.();
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(BrowserChannel.Update, snapshot());
  }
  function save(change: (items: BrowserVisit[]) => BrowserVisit[] | undefined) {
    return withJsonFile(file, async commit => {
      const items = change(visits);
      if (!items) return;
      const next = retainedVisits(items);
      await commit(next);
      visits = next;
      recent = recentSites(next);
      publish();
    });
  }
  function removeVisits(urls: unknown) {
    if (urls === undefined) return save(items => items.length ? [] : undefined);
    if (!Array.isArray(urls) || urls.length > historyLimit)
      throw new Error('Invalid visit selection');
    const selected = new Set<string>();
    for (const url of urls) {
      const address = visit(url, '', false)?.url;
      if (!address) throw new Error('Invalid visit selection');
      selected.add(address);
    }
    return save(items => {
      const remaining = items.filter(item => !selected.has(item.url));
      if (remaining.length !== items.length) return remaining;
    });
  }
  function remember({ url, title, faviconUrl }: Tab) {
    const current = visit(url, title, false);
    if (!current) return;
    const lastVisitAt = Date.now();
    void save(items => {
      const existing = items.find(item => item.url === current.url);
      const icon = faviconUrl ?? existing?.faviconUrl;
      const entry = { ...current, pinned: existing?.pinned ?? false, lastVisitAt, ...(icon ? { faviconUrl: icon } : {}) };
      return [entry, ...items.filter(item => item.url !== current.url)];
    }).catch(() => console.warn('[Browser] Could not save recent visit'));
  }
  function proxyCredentials(info: Electron.AuthInfo) {
    const config = proxyLogin;
    if (!config || !info.isProxy || info.scheme.toLowerCase() !== 'basic' ||
        info.host.toLowerCase().replace(/^\[|\]$/g, '') !== config.host || info.port !== config.port) return;
    return config;
  }
  function rememberFavicon(url: string, faviconUrl: string, onlyMissing = false) {
    return save(items => {
      const entry = items.find(item => item.url === url);
      if (!entry || entry.faviconUrl === faviconUrl || (onlyMissing && entry.faviconUrl) || !recent.includes(entry)) return;
      return items.map(item => item === entry ? { ...item, faviconUrl } : item);
    }).catch(() => console.warn('[Browser] Could not save site icon'));
  }
  function applyNavigationAddress(tab: Tab, address: string) {
    if (tab.faviconUrl && new URL(tab.url).origin !== new URL(address).origin) tab.faviconUrl = undefined;
    tab.url = address;
  }
  function position() {
    const view = active?.view;
    if (!view || win.isDestroyed()) return;
    const frame = win.getContentBounds();
    const zoom = win.webContents.getZoomFactor();
    let visible = false;
    if (bounds && !active?.error) {
      const x = Math.max(0, Math.ceil(bounds.x * zoom));
      const y = Math.max(0, Math.ceil(bounds.y * zoom));
      const width = Math.min(frame.width, Math.floor((bounds.x + bounds.width) * zoom)) - x;
      const height = Math.min(frame.height, Math.floor((bounds.y + bounds.height) * zoom)) - y;
      if (width > 0 && height > 0) {
        view.setBounds({ x, y, width, height });
        visible = true;
      }
    }
    if (!visible && view.getVisible()) {
      tools.invalidate();
      demonstration.invalidate();
      downloadIntents.delete(view.webContents);
      active?.popup?.close();
    }
    const revealed = visible && !view.getVisible();
    view.setVisible(visible);
    if (revealed && !view.webContents.isLoadingMainFrame()) demonstration.page(view.webContents);
    view.webContents.setAudioMuted(!visible);
    if (!visible && view.webContents.isFocused()) win.webContents.focus();
  }
  // Only the newly selected tab can receive its next viewport. Delayed layout
  // messages from another tab cannot expose a different WebContentsView.
  function select(tab?: Tab) {
    capacity = false;
    if (tab === active) return;
    approvedTab = undefined;
    bounds = undefined;
    changeDocument();
    position();
    active = tab;
  }
  function release(tab: Tab) {
    tab.popup?.close();
    tab.popup = undefined;
    const view = tab.view;
    tab.view = undefined;
    if (!view) return;
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  }
  function dispose() {
    demonstration.clear();
    tools.invalidate();
    select(undefined);
    for (const tab of tabs.values()) release(tab);
    tabs.clear();
    notifyFirstPage?.();
  }
  function createPage(tab: Tab) {
    const current = new WebContentsView({ webPreferences: {
      session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
      webSecurity: true, allowRunningInsecureContent: false, navigateOnDragDrop: false,
      disableDialogs: true, autoplayPolicy: 'document-user-activation-required',
    } });
    tab.view = current;
    current.setVisible(false);
    win.contentView.addChildView(current);
    const page = current.webContents;
    let iconRequest: AbortController | undefined;
    let iconCandidates: string[] | undefined;
    function cancelIcon() {
      iconRequest?.abort();
      iconRequest = undefined;
    }
    function requestIcon(candidates: readonly string[]) {
      if (tab.view !== current || tab.error || page.isDestroyed()) return;
      const address = webAddress(page.getURL());
      if (!address) return;
      const next = candidates.slice(0, 3);
      if (iconCandidates && iconCandidates.length === next.length && iconCandidates.every((url, index) => url === next[index]))
        return;
      iconCandidates = next;
      cancelIcon();
      const request = new AbortController();
      iconRequest = request;
      void loadBrowserFavicon(isolated, address, next, request.signal, proxyCredentials, true).then(icon => {
        if (!icon || request.signal.aborted || tab.view !== current || page.isDestroyed() || tab.error ||
            webAddress(page.getURL()) !== tab.url || new URL(address).origin !== new URL(tab.url).origin) return;
        if (tab.faviconUrl !== icon) {
          tab.faviconUrl = icon;
          publish();
        }
        void rememberFavicon(tab.url, icon);
      }).catch(() => {}).finally(() => {
        if (iconRequest === request) iconRequest = undefined;
      });
    }
    function userInput() {
      if (visiblePage() === page && (testing || (win.isFocused() && page.isFocused())) && !tools.automating())
        grantDownload(page);
    }
    page.on('before-mouse-event', (_event, input) => {
      if (input.type === 'mouseDown' && input.button === 'left') userInput();
    });
    page.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && !input.isAutoRepeat && (input.key === 'Enter' || input.key === ' ')) userInput();
    });
    demonstration.bind(page);
    page.setAudioMuted(true);
    function authenticate(contents: Electron.WebContents) {
      let answered: symbol | undefined;
      contents.on('login', (event, _details, info, respond) => {
        event.preventDefault();
        const auth = proxyCredentials(info);
        if (tab.view !== current || contents.isDestroyed() || contents.session !== isolated || !auth || answered === auth.id) {
          respond();
          return;
        }
        // Chromium caches accepted credentials. A repeated challenge must not loop.
        answered = auth.id;
        respond(auth.username, auth.password);
      });
    }
    authenticate(page);
    const allowed = () => tab === active && tab.view === current && current.getVisible() &&
      !win.isDestroyed() && !win.isMinimized() && (testing || win.isVisible());
    const popup = tab.popup = browserPopup(win, page, allowed, tools.automating, authenticate);
    page.on('destroyed', () => {
      cancelIcon();
      if (tab.view !== current) return;
      if (tab === active) changeDocument();
      tab.view = undefined;
      if (!win.isDestroyed()) win.contentView.removeChildView(current);
      tab.error = 'crash';
      publish();
    });
    page.setWindowOpenHandler(details => {
      const response = popup.handle(details);
      if (response) return response;
      const address = webAddress(details.url);
      if (address && !details.postBody && allowed()) {
        queueMicrotask(() => { if (allowed()) open(address, details.disposition === 'background-tab'); });
      }
      return { action: 'deny' };
    });
    page.on('will-frame-navigate', event => { if (!webAddress(event.url)) event.preventDefault(); });
    page.on('will-redirect', event => { if (!webAddress(event.url)) event.preventDefault(); });
    page.on('will-prevent-unload', event => event.preventDefault());
    page.on('did-start-navigation', event => {
      if (tab.view !== current || !event.isMainFrame) return;
      if (tab === active) {
        changeDocument();
        demonstration.invalidate();
      }
      const address = webAddress(event.url);
      if (!address) return;
      applyNavigationAddress(tab, address);
      if (!event.isSameDocument) {
        cancelIcon();
        iconCandidates = undefined;
        tab.title = '';
      }
      tab.error = undefined;
      if (tab === active) position();
      publish();
    });
    function committed() {
      if (tab.view !== current || tab.error) return;
      const address = webAddress(page.getURL());
      if (!address) return;
      applyNavigationAddress(tab, address);
      tab.title = page.getTitle();
      remember(tab);
      demonstration.page(page);
      publish();
    }
    page.on('did-navigate', (_event, url) => {
      const address = webAddress(url);
      if (tab.view !== current || !address) return;
      cancelIcon();
      iconCandidates = undefined;
      applyNavigationAddress(tab, address);
      publish();
    });
    page.on('did-finish-load', committed);
    page.on('page-favicon-updated', (_event, candidates) => requestIcon(candidates));
    page.on('did-navigate-in-page', (_event, _url, main) => {
      if (!main || tab.view !== current) return;
      if (tab === active) changeDocument();
      committed();
    });
    page.on('did-stop-loading', () => {
      if (tab.view !== current) return;
      const address = webAddress(page.getURL());
      if (!tab.error && address) {
        applyNavigationAddress(tab, address);
        if (!iconCandidates) requestIcon([]);
      }
      publish();
    });
    page.on('did-fail-load', (_event, code, _description, _url, main) => {
      if (tab.view !== current || !main || code === -3) return;
      tab.error = 'load';
      if (tab === active) { changeDocument(); position(); }
      publish();
    });
    page.on('render-process-gone', () => {
      if (tab.view !== current) return;
      tab.error = 'crash';
      if (tab === active) { changeDocument(); position(); }
      publish();
    });
    return current;
  }
  function navigate(tab: Tab, value: unknown, fromAddressBar = false) {
    const address = webAddress(value);
    if (!address) return false;
    if (tab === active) changeDocument();
    const view = tab.view ?? createPage(tab);
    applyNavigationAddress(tab, address);
    tab.error = undefined;
    if (tab === active) position();
    if (fromAddressBar) grantDownload(view.webContents, address);
    // did-fail-load reports failures. A superseding navigation also rejects this promise.
    void view.webContents.loadURL(address).catch(() => {});
    return true;
  }
  function open(value: unknown, background = false, fromAddressBar = false) {
    const url = webAddress(value);
    if (!url || win.isDestroyed()) return false;
    if (tabs.size >= tabLimit()) {
      capacity = true;
      publish();
      return false;
    }
    const tab: Tab = { id: randomUUID(), url, title: '' };
    tabs.set(tab.id, tab);
    if (!background) select(tab);
    navigate(tab, url, fromAddressBar);
    publish();
    return tab;
  }

  listen(BrowserChannel.State, snapshot);
  listen(BrowserChannel.Open, url => {
    const tab = open(url, false, true);
    return tab ? tab.id : undefined;
  });
  listen(BrowserChannel.Navigate, (url, id) => !!active && active.id === id && navigate(active, url, true));
  listen(BrowserChannel.Layout, (id, value) => {
    if (!active || id !== active.id) return;
    bounds = viewport(value);
    position();
    notifyFirstPage?.();
  });
  listen(BrowserChannel.Action, (action, id) => {
    if (action === 'dispose') {
      dispose();
      publish();
      return;
    }
    const tab = typeof id === 'string' ? tabs.get(id) : undefined;
    if (!tab) return;
    if (action === 'select') {
      select(tab);
      publish();
      return;
    }
    if (action === 'close') {
      const order = [...tabs.values()];
      const index = order.indexOf(tab);
      if (tab === active) select(order[index + 1] ?? order[index - 1]);
      tabs.delete(tab.id);
      release(tab);
      capacity = false;
      if (!tabs.size && demonstration.isRecording()) demonstration.act('stop');
      publish();
      return;
    }
    if (tab !== active) return;
    if (action === 'reload' && tab.error) {
      navigate(tab, tab.url);
      return;
    }
    const page = tab.view?.webContents;
    if (!page) return;
    const history = page.navigationHistory;
    if (action === 'back' && history.canGoBack()) history.goBack();
    if (action === 'forward' && history.canGoForward()) history.goForward();
    if (action === 'stop') page.stop();
    if (action === 'reload') page.reload();
  });
  listen(BrowserChannel.HistoryList, () => visits);
  listen(BrowserChannel.HistoryRemove, removeVisits);
  listen(BrowserChannel.History, (url, action) => {
    const address = visit(url, '', false)?.url;
    if (!address || (action !== 'delete' && action !== 'pin' && action !== 'unpin'))
      throw new Error('Invalid visit');
    if (action === 'delete') return removeVisits([address]);
    const pinned = action === 'pin';
    return save(items => {
      const entry = items.find(item => item.url === address);
      if (!entry || entry.pinned === pinned) return;
      if (pinned && items.filter(item => item.pinned).length >= recentLimit)
        throw new Error('Recent visit pin limit reached');
      return items.map(item => item === entry ? { ...item, pinned } : item);
    });
  });
  listen(BrowserChannel.HistoryFavicon, async url => {
    const entry = recent.find(item => item.url === url);
    if (!entry || entry.faviconUrl || historyFaviconLifetime.signal.aborted) return;
    const { origin } = new URL(entry.url);
    let operation = historyFaviconRequests.get(origin);
    if (!operation) {
      if (historyFaviconRequests.size >= recentLimit) return;
      operation = loadBrowserFavicon(isolated, origin, [], historyFaviconLifetime.signal, proxyCredentials)
        .finally(() => historyFaviconRequests.delete(origin));
      historyFaviconRequests.set(origin, operation);
    }
    const icon = await operation;
    if (icon && !historyFaviconLifetime.signal.aborted) await rememberFavicon(entry.url, icon, true);
  });
  win.on('closed', () => {
    historyFaviconLifetime.abort();
    dispose();
  });
  win.on('blur', demonstration.invalidate);
  win.on('hide', demonstration.invalidate);
  win.on('minimize', demonstration.invalidate);
  const onWindowHidden = () => {
    tools.invalidate();
    notifyFirstPage?.();
  };
  win.on('hide', onWindowHidden);
  win.on('minimize', onWindowHidden);
  win.webContents.on('render-process-gone', dispose);
  win.webContents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) dispose();
  });
  function sync(id: string) {
    if (sessionId === id) return;
    sessionId = id;
    approvedTab = undefined;
    changeDocument();
    demonstration.clear();
    publish();
  }
  return { prepare: tools.prepare, execute: tools.execute, cancel: tools.cancel, sync };
}
