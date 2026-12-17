import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { localHtmlNavigationSuffix } from '../../shared/network/browser-link.js';

import { app, clipboard, dialog, shell, type BrowserWindow, type Session, WebContentsView } from 'electron';

import { type BrowserBounds, BrowserChannel, type BrowserState, type BrowserVisit, type RecordingOpenedRevision, type RecordingReviewSource,
  browserAddressQueryLimit, defaultBrowserProfile } from '../../shared/browser/browser.js';
import { webAddress } from '../../shared/network/web-address.js';
import { AnnotationChannel } from '../../shared/browser/browser-annotation.js';
import { BrowserCredentialGuestChannel } from '../../shared/browser/browser-import.js';
import { browserLocalFile, localHtmlAddress } from '../../shared/browser/local-html.js';
import { browserRecordingDirectory } from '../../shared/browser/recording-reference.js';
import type { ProxyConfig } from '../../shared/network/proxy.js';
import type { SelectedAttachment } from '../../shared/protocol.js';
import { browserDiagnostics } from './agent/browser-diagnostics.js';
import { browserEmulationDevices } from './agent/browser-emulation.js';
import { browserProfileTools } from './agent/browser-profile-tools.js';
import { browserTools, type BrowserWorkspaceFor } from './agent/browser-tools.js';
import { createBrowserWorkspaceFiles } from './agent/browser-workspace-files.js';
import { isBrowserAuthenticationAuthority, registerBrowserAuthenticationPage } from './authentication/browserTransportRequests.js';
import { BROWSER_AUTHENTICATION_LOCAL_ENDPOINT } from './authentication/browserAuthenticationConfig.js';
import { browserHttpAuth } from './authentication/browser-http-auth.js';
import { browserAnnotation } from './browser-annotation.js';
import { connectBrowserOptions } from './browser-options.js';
import { browserDevToolsRequest, browserFrameNavigation, browserPdfViewers } from './browser-navigation.js';
import { browserNetworkPolicy, embeddedBrowserAddress } from './browser-network-policy.js';
import type { connectMessageWebpages } from './message-webpages.js';
import { browserProfiles } from './browser-profile.js';
import { connectBrowserImport } from './data/browser-import.js';
import { browserPopup } from '../core/window/browser-popup.js';
import { mainLog } from '../core/logging/logger.js';
import { browserDownloads } from './downloads/browser-downloads.js';
import { browserDownloadLocation } from './downloads/browser-download-location.js';
import { resolveLocalHtml } from './preview/local-html.js';
import { bindBrowserWorkspacePreview, ownedWorkspaceBrowserAddress, prepareBrowserWorkspacePreview,
  unbindBrowserWorkspacePreview, workspacePreviewNavigation, type WorkspaceBrowserPreview } from './preview/workspace-html.js';
import { browserDemonstration } from './recording/browser-demonstration.js';
import { openBrowserRecording, publishBrowserRecording, type BrowserRecordingArtifact } from './recording/browser-recording-artifact.js';
import { openDevBrowserRecording, publishDevBrowserRecording } from './recording/browser-recording-dev-format.js';
import { selectedBrowserRecording } from './recording/browser-recording-origins.js';
import { selectRecordingEvidence } from './recording/browser-recording-selection.js';
import { loadBrowserFavicon, normalizeBrowserFavicon } from './history/browser-favicon.js';
import { withJsonFile } from '../storage/replace-file.js';

type Listen = (channel: string, handler: (value: unknown, extra: unknown) => unknown) => void;
const recentLimit = 8;
const historyLimit = 500;
const historyFileLimit = 16 * 1024 * 1024;
let proxyLogin: { id: symbol; host: string; port: number; username: string; password: string } | undefined;

// Main awaits this before accepting navigation and before acknowledging a change.
export async function applyBrowserProxy(value: ProxyConfig, browserDirectory: string) {
  proxyLogin = undefined;
  await browserProfiles(browserDirectory).setProxy(value);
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
  const address = embeddedBrowserAddress(url) ?? localHtmlAddress(url);
  if (!address || address.length > 4096 || isBrowserAuthenticationAuthority(address)) return;
  const site = new URL(address);
  // Do not keep common login redirects and signed URLs in the launcher.
  const sensitive = /^(?:(?:access[_-]?|id[_-]?|refresh[_-]?)?token|password|secret|code|api[_-]?key|(?:x-amz-|x-goog-)?signature|sig)$/i;
  const fragment = new URLSearchParams(site.hash.slice(1).replace(/\?/g, '&'));
  for (const key of [...site.searchParams.keys(), ...fragment.keys()]) if (sensitive.test(key)) return;
  const text = typeof title === 'string' ? title.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, '').trim().slice(0, 180) : '';
  return { url: address, title: text || site.host || decodeURIComponent(basename(site.pathname)), pinned: pinned === true };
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
  owner: string;
  profile: string;
  url: string;
  local?: true;
  preview?: WorkspaceBrowserPreview;
  title: string;
  customTitle?: string;
  muted?: boolean;
  faviconUrl?: string;
  view?: WebContentsView;
  popup?: ReturnType<typeof browserPopup>;
  error?: { type: NonNullable<BrowserState['error']>; code?: string };
}

type AdmitPictures = (session: string, collect: () => { name: string; bytes: ArrayBuffer }[] | undefined) =>
  Promise<SelectedAttachment[] | undefined>;
type RecordingWorkspaceLease = { root: string; current(): boolean; files: ReturnType<typeof createBrowserWorkspaceFiles>;
  remember?(reference: string): Promise<void> };
type RecordingAccess = {
  scope(sessionId: string, current: () => boolean): (() => boolean) | undefined;
  workspace(sessionId: string, current: () => boolean, write: boolean): RecordingWorkspaceLease | undefined;
  history(sessionId: string, messageId: string, reference: string, current: () => boolean):
    Promise<RecordingWorkspaceLease | null | undefined>;
};

export function connectBrowser(win: BrowserWindow, listen: Listen, browserDirectory: string, testing: boolean,
  language: () => string, tabLimit: () => number,
  admitPictures: AdmitPictures, onControlInvalidated: () => void, backgroundNetwork?: {
    started(details: Electron.OnBeforeRequestListenerDetails): void;
    finished(details: Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails): void;
  }, workspaceFor?: BrowserWorkspaceFor, recordingAccess?: RecordingAccess,
  workspaceHtml?: (workspace: unknown, path: unknown) => Promise<string | undefined>,
  messageWebpageRequest?: ReturnType<typeof connectMessageWebpages>['guard'], openPasswordManager?: () => Promise<boolean>) {
  const file = resolve(browserDirectory, 'browser-visits.json');
  const profiles = browserProfiles(browserDirectory);
  const isolated = profiles.get();

  let visits = readVisits(file);
  let recent = recentSites(visits);
  const historyFaviconRequests = new Map<string, Promise<string | undefined>>();
  const historyFaviconLifetime = new AbortController();
  const tabs = new Map<string, Tab>();
  const pageTabs = new WeakMap<Electron.WebContents, Tab>();
  let active: Tab | undefined;
  let documentRevision = 0;
  let viewportRevision = 0;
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
    if (page && active?.owner === sessionId && bounds && !active.error && !demonstration.isRecording() && !annotation.active() &&
        !page.isLoadingMainFrame() && page.getURL() === active.url) return page;
  }
  let sessionId = '';
  let openingRecordingPicker = false;
  let recordingOpenRequest: symbol | undefined;
  let openedRecording: { source: RecordingReviewSource; artifact: BrowserRecordingArtifact; readOnly: boolean; current(): boolean } | undefined;
  const started = new Set<string>();
  const diagnostics = browserDiagnostics();
  const httpAuth = browserHttpAuth(publish);
  const protectedRecordingAddress = (value: string) => isBrowserAuthenticationAuthority(value) ||
    URL.parse(value)?.origin === BROWSER_AUTHENTICATION_LOCAL_ENDPOINT.origin;
  const demonstration = browserDemonstration({
    win, current: () => active?.owner === sessionId && (testing || win.isFocused()) ? visiblePage() : undefined,
    address: url => visit(url, '', false)?.url,
    protectedNetworkAddress: protectedRecordingAddress,
    publish, zh: () => language() === 'zh',
  });
  const observedProfiles = new WeakSet<Session>();
  function observeProfile(profile: Session) {
    if (observedProfiles.has(profile)) return;
    observedProfiles.add(profile);
    const opensPdfViewer = browserPdfViewers(profile);
    const allowNetwork = browserNetworkPolicy(profile);
    profile.webRequest.onBeforeRequest((details, next) => {
      if (messageWebpageRequest?.(profile, details, next)) return;
      if (details.url.startsWith('devtools:')) {
        next({ cancel: !browserDevToolsRequest(details, profile) });
        return;
      }
      if (details.url.startsWith('file:')) {
        const tab = details.webContents && pageTabs.get(details.webContents);
        let allowed = false;
        try {
          if (tab?.local && tab.owner === sessionId && browserLocalFile(details.url)) {
            if (details.resourceType === 'mainFrame') {
              const address = localHtmlAddress(details.url);
              allowed = !!address && (address.split('#', 1)[0] === tab.url.split('#', 1)[0] ||
                !!localHtmlAddress(details.frame?.url));
            } else allowed = !!localHtmlAddress(details.frame?.top?.url);
          }
        } catch { /* Chromium may already have destroyed the frame. */ }
        next({ cancel: !allowed });
        return;
      }
      const frame = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
      if (!isBrowserAuthenticationAuthority(details.url)) {
        if (details.resourceType === 'xhr' || (details.resourceType === 'mainFrame' && webAddress(details.url))) demonstration.begin(details);
        if (details.resourceType !== 'mainFrame') {
          backgroundNetwork?.started(details);
          const page = active?.view?.webContents;
          if (page && active?.owner === sessionId && page.id === details.webContentsId) diagnostics.begin(page, details);
        }
      }
      const viewer = opensPdfViewer(details);
      if (frame && !viewer && !browserFrameNavigation(details.url, details.resourceType === 'mainFrame', details.frame)) {
        next({ cancel: true });
        return;
      }
      const allowed = allowNetwork(details.url);
      if (typeof allowed === 'boolean') next({ cancel: !allowed });
      else void allowed.then(ok => next({ cancel: !ok }));
    });
    const finishRequest = (details: Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails) => {
      demonstration.finish(details);
      backgroundNetwork?.finished(details);
      diagnostics.finish(details);
    };
    profile.webRequest.onCompleted(finishRequest);
    profile.webRequest.onErrorOccurred(finishRequest);
    profile.webRequest.onBeforeRedirect(details => demonstration.finish(details));
    downloads.attach(profile);
  }
  async function prepareProfile(name: string) {
    const profile = await profiles.prepare(name);
    observeProfile(profile);
    return profile;
  }
  const shareableTab = (tab: Tab) => tab.owner === sessionId &&
    (!tab.preview ? !tab.local : tab.preview.grant.document.connected());
  const tools = browserProfileTools(prepareProfile, (profile, id) => {
    const tab = tabs.get(id);
    return !!tab && tab.profile === profile && shareableTab(tab);
  }, toolProfile => browserTools({
    workspaceFor,
    onExecute: page => downloadIntents.delete(page),
    testing, get zh() { return language() === 'zh'; },
    async navigate(address) {
      const tab = active;
      if (tab?.profile !== toolProfile) return;
      if (tab.preview) {
        throw Object.assign(new Error('Open external destinations in a new tab.'), { code: 'BROWSER_NOT_DISPATCHED' });
      }
      if (!navigate(tab, address)) return;
      const ready = (await waitForToolPage(tab)) === 'ready';
      return { ...targetSummary(tab), ready };
    },
    canUseTabs: () => !!sessionId && windowVisible() && !demonstration.isRecording() && !annotation.active(),
    currentTab: () => active?.profile === toolProfile && shareableTab(active) ? targetSummary(active) : undefined,
    tabs: () => [...tabs.values()].filter(tab => tab.profile === toolProfile && shareableTab(tab)).map(targetSummary),
    async openTab(address) {
      const tab = openApproved(address, toolProfile);
      if (!tab) return;
      const ready = (await waitForToolPage(tab)) === 'ready';
      return { ...targetSummary(tab), ready };
    },
    async openWorkspacePage(grant) {
      const owner = sessionId;
      const revision = documentRevision;
      const preview = await prepareBrowserWorkspacePreview(grant);
      if (owner !== sessionId || revision !== documentRevision) return;
      grant.admit();
      const tab = openApproved(preview.url, toolProfile, preview);
      if (!tab) return;
      const ready = (await waitForToolPage(tab)) === 'ready';
      return { ...targetSummary(tab), ready };
    },
    focusTab: id => {
      const tab = tabs.get(id);
      if (tab?.owner !== sessionId || tab.profile !== toolProfile) return false;
      select(tab);
      approvedTab = { sessionId, tabId: tab.id };
      publish();
      return true;
    },
    closeTab: id => {
      const tab = tabs.get(id);
      if (tab?.owner !== sessionId || tab.profile !== toolProfile) return false;
      closeTab(tab);
      return true;
    },
    start: () => { started.add(toolProfile); },
    stop: () => {
      started.delete(toolProfile);
      if (active?.owner === sessionId && active.profile === toolProfile) select(undefined);
      for (const tab of tabs.values()) {
        if (tab.owner !== sessionId || tab.profile !== toolProfile) continue;
        tabs.delete(tab.id);
        release(tab);
      }
      capacity = false;
      publish();
    },
    diagnostics: diagnostics.read,
    networkIdle: diagnostics.idle,
    canOpenFirst: () => !!sessionId && ![...tabs.values()].some(tab => tab.profile === toolProfile) &&
      windowVisible() && !demonstration.isRecording(),
    async openFirst(address) {
      const tab = openApproved(address, toolProfile);
      if (!tab) throw new Error('Could not open the browser tab');
      const state = await waitForToolPage(tab);
      if (state === 'failed') return 'Opened the first browser tab, but the page failed to load.';
      if (state === 'ready') return 'The first browser tab is ready. Request a separate snapshot to read it.';
      return 'The first browser tab was opened. Ask the user to confirm the page is visible and loaded before requesting a snapshot.';
    },
    address: value => webAddress(value) ? visit(value, '', false)?.url : undefined,
    pageAddress: page => ownedWorkspaceBrowserAddress(page, page.getURL()),
    current: () => active?.profile === toolProfile && shareableTab(active) ? readyPage() : undefined,
  }));
  const location = browserDownloadLocation(win, browserDirectory, language);
  const downloads = browserDownloads(isolated, (page, initialURL) => {
    const view = active?.view;
    const intent = downloadIntents.get(page);
    downloadIntents.delete(page);
    return !!intent && intent.until > performance.now() && view?.webContents === page &&
      (intent.target ? webAddress(initialURL) === intent.target : view.getVisible()) &&
      !win.isDestroyed() && !win.isMinimized() && (testing || win.isFocused()) && !tools.automating();
  }, publish, location, resolve(browserDirectory, 'browser-download-history.json'),
  testing ? app.getPath('userData') : undefined);
  observeProfile(isolated);
  if (profiles.selected() !== defaultBrowserProfile) observeProfile(profiles.get(profiles.selected()));
  function optionTarget() {
    const web = active?.view?.webContents;
    if (!active || active.owner !== sessionId || !web || web.isDestroyed() || active.error || web.isLoadingMainFrame() ||
        web.getURL() !== active.url || (active.preview && !ownedWorkspaceBrowserAddress(web, active.url)) ||
        !windowVisible() || tools.automating()) return;
    return { id: active.id, profile: active.profile, web, document: sessionId + ':' + documentRevision, revision: documentRevision,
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
    if (frame) invalidateControl();
    return frame;
  });
  listen(AnnotationChannel.Inspect, annotation.inspect);
  listen(AnnotationChannel.End, annotation.end);

  const currentBrowserOption = () => annotation.active() ? undefined : optionTarget();
  const imports = connectBrowserImport({
    win, listen, credentialDirectory: profiles.credentialDirectory, profiles: profiles.names, openPasswordManager,
    current: () => demonstration.isRecording() ? undefined : currentBrowserOption(), language,
    async importHistory(rows, current) {
      let imported = 0;
      await save(items => {
        if (!current()) return;
        const existing = new Set(items.map(item => item.url));
        const added = new Map<string, BrowserVisit>();
        for (const { url, title, lastVisitAt } of rows) {
          const raw = webAddress(url);
          if (!raw || raw.length > 4096 || lastVisitAt <= 0 || lastVisitAt > Date.now()) continue;
          const link = new URL(raw);
          link.search = '';
          link.hash = '';
          const item = visit(link.href, title, false);
          if (item && !existing.has(item.url) && !added.has(item.url))
            added.set(item.url, { ...item, lastVisitAt });
        }
        const next = retainedVisits([...items, ...added.values()]
          .sort((left, right) => (right.lastVisitAt ?? 0) - (left.lastVisitAt ?? 0)));
        imported = next.filter(item => added.has(item.url)).length;
        return imported ? next : undefined;
      });
      return imported;
    },
  });
  const options = connectBrowserOptions({
    win, listen, browserSession: isolated, storageSessions: profiles.storageSessions, current: currentBrowserOption,
    clearHistory: () => removeVisits(undefined), clearDownloads: downloads.clear, clearPasswords: imports.clearPasswords,
    language, downloadPath: location.defaultPath,
  });
  function changeDocument(keepEmulation = false, sameDocument = false) {
    httpAuth.cancel();
    documentRevision++;
    options.invalidate();
    annotation.clear();
    invalidateControl(keepEmulation, sameDocument);
  }

  function invalidateControl(keepEmulation = false, sameDocument = false) {
    tools.invalidate(keepEmulation, sameDocument);
    onControlInvalidated();
  }

  listen(BrowserChannel.Download, (id, action) => downloads.act(id, action));
  listen(BrowserChannel.DownloadClear, downloads.clear);
  listen(BrowserChannel.DownloadLocation, location.change);
  listen(BrowserChannel.Demonstration, async (id, action) => {
    if (!active || active.owner !== sessionId || id !== active.id || tools.automating() || annotation.active()) return false;
    if (action === 'capture') return demonstration.capture();
    const capture = demonstration.state();
    const session = sessionId;
    const saveBase = action === 'stop' && capture.network && !!recordingAccess;
    if (!await demonstration.act(action)) return false;
    if (demonstration.isRecording()) invalidateControl();
    if (saveBase && session === sessionId && demonstration.isReview(capture.id)) {
      const revision = demonstration.reviewRevision();
      const current = () => session === sessionId && demonstration.isReview(capture.id) &&
        demonstration.reviewRevision() === revision;
      const workspace = recordingAccess?.workspace(session, current, true);
      if (workspace?.current()) {
        const stopped = demonstration.state();
        const artifact = demonstration.exportSelection({
          title: language() === 'zh' ? '操作演示' : 'Browser demonstration',
          steps: stopped.steps.map(({ id }) => ({ id })),
          requests: stopped.requests.map(({ id }) => id),
        });
        if (artifact) void publishNativeRecording(workspace, artifact).then(path => {
          if (workspace.current()) demonstration.savedBase(path);
        }).catch(() => {});
      }
    }
    return true;
  });
  function currentReview(input: unknown): input is RecordingReviewSource {
    const source = input as Partial<RecordingReviewSource> | null;
    return !!sessionId && source?.sessionId === sessionId && source.revisionToken === undefined &&
      demonstration.isReview(source.recordingId);
  }
  async function publishNativeRecording(workspace: RecordingWorkspaceLease, artifact: BrowserRecordingArtifact) {
    const reference = await publishBrowserRecording(workspace.files, artifact);
    await workspace.remember?.(reference).catch(() => {
      if (workspace.current()) mainLog.warn('Browser', 'Could not save recording origin');
    });
    return reference;
  }
  function openedReview(input: unknown) {
    const source = input as Partial<RecordingReviewSource> | null;
    const opened = openedRecording;
    if (source?.recordingId === 0 && source.sessionId === sessionId && opened?.source.sessionId === sessionId &&
        source.revisionToken === opened.source.revisionToken && opened.current()) return opened;
  }
  listen(BrowserChannel.RecordingReview, (source, action) => currentReview(source) && demonstration.review(action));
  listen(BrowserChannel.RecordingBody, (source, input) => {
    if (!input || typeof input !== 'object') return;
    const { row, direction } = input as { row?: unknown; direction?: unknown };
    if (typeof row !== 'number' || (direction !== 'request' && direction !== 'response')) return;
    const opened = openedReview(source);
    if (opened) return opened.artifact.bodies?.get(row)?.[direction];
    if (currentReview(source)) return demonstration.body(row, direction);
  });
  listen(BrowserChannel.RecordingOpen, async (id, value): Promise<RecordingOpenedRevision | null | undefined> => {
    if (typeof id !== 'string' || !id || id !== sessionId || win.isDestroyed()) return;
    const history = value && typeof value === 'object' ? value as { reference?: unknown; messageId?: unknown } : undefined;
    const input = history ? history.reference : value;
    const messageId = history?.messageId;
    if (input !== undefined && typeof input !== 'string') return null;
    if (history && (typeof messageId !== 'string' || !messageId || messageId.length > 128 || input === undefined)) return null;
    const picker = input === undefined;
    if (picker && openingRecordingPicker) return;
    const scope = () => id === sessionId && !win.isDestroyed();
    const dialogScope = picker ? recordingAccess?.scope(id, scope) : undefined;
    if (picker && !dialogScope?.()) return;
    const request = Symbol();
    recordingOpenRequest = request;
    let workspace: RecordingWorkspaceLease | undefined;
    const current = () => recordingOpenRequest === request && (dialogScope ?? scope)() && (!workspace || workspace.current());
    let external = false;
    if (picker) openingRecordingPicker = true;
    try {
      if (typeof messageId === 'string' && typeof input === 'string') {
        const origin = await recordingAccess?.history(id, messageId, input, scope);
        if (!current()) return;
        if (origin === null) return null;
        workspace = origin;
      }
      workspace ??= recordingAccess?.workspace(id, scope, false);
      let reference = input;
      if (reference === undefined && dialogScope) {
        const result = await dialog.showOpenDialog(win, {
          title: language() === 'zh' ? '打开已保存的录制版本' : 'Open saved recording revision',
          ...(workspace && { defaultPath: resolve(workspace.root, browserRecordingDirectory) }),
          filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['openFile'],
        });
        if (result.canceled || result.filePaths.length !== 1 || !current()) return;
        const selected = selectedBrowserRecording(result.filePaths[0], dialogScope);
        if (!selected) return null;
        reference = selected.reference;
        const active = workspace;
        if (active && !relative(active.root, selected.workspace)) {
          workspace = { ...active, current: () => active.current() && selected.current() };
        } else {
          external = true;
          workspace = { root: selected.workspace, current: selected.current,
            files: createBrowserWorkspaceFiles({ workspace: selected.workspace, canWrite: false, current: selected.current }) };
        }
      }
      if (!workspace || reference === undefined) return null;
      if (!current()) return;
      const native = await openBrowserRecording(workspace.files, reference);
      const artifact = native ?? (picker && current()
        ? await openDevBrowserRecording(workspace.files, reference, protectedRecordingAddress) : undefined);
      if (!current()) return;
      if (!artifact) return null;
      const source = { sessionId: id, recordingId: 0, revisionToken: randomUUID() };
      const readOnly = !picker || external;
      openedRecording = { source, artifact, readOnly, current: workspace.current };
      return {
        source, title: artifact.title, note: artifact.note, reference,
        ...(readOnly && { readOnly: true }), ...(external && { external: true }),
        recording: { id: 0, recording: false, pictures: false, network: artifact.requests.length > 0,
          steps: [...artifact.steps], requests: [...artifact.requests] },
      };
    } catch { return current() ? null : undefined; }
    finally { if (picker) openingRecordingPicker = false; }
  });
  listen(BrowserChannel.RecordingExport, async (source, selection) => {
    const opened = openedReview(source);
    if (opened?.readOnly || (!opened && !currentReview(source))) return;
    const format = (selection as { format?: unknown } | null)?.format;
    if (format !== undefined && format !== 'dev') return;
    const revision = demonstration.reviewRevision();
    const recording = opened ? selectRecordingEvidence({
      ...opened.artifact, body: (row, direction) => opened.artifact.bodies?.get(row)?.[direction],
    }, selection) : demonstration.exportSelection(selection);
    const id = opened?.source.sessionId ?? sessionId;
    const workspace = recording && recordingAccess?.workspace(id, () => opened ? openedReview(source) === opened :
      currentReview(source) && demonstration.reviewRevision() === revision, true);
    if (!workspace || !recording) return;
    try {
      return format === 'dev'
        ? await publishDevBrowserRecording(workspace.files, recording, protectedRecordingAddress)
        : await publishNativeRecording(workspace, recording);
    }
    catch { return; }
  });
  listen(BrowserChannel.Picture, (source, step) => currentReview(source) ? demonstration.preview(step) : undefined);
  listen(BrowserChannel.Pictures, async (source, steps) => {
    if (!currentReview(source)) return;
    try {
      return await admitPictures(source.sessionId, () => currentReview(source) ? demonstration.collect(steps) : undefined);
    } catch { return; }
  });

  function snapshot(): BrowserState {
    const page = active?.view?.webContents;
    const history = page?.navigationHistory;
    return {
      tabs: [...tabs.values()].map(({ id, profile, url, title, faviconUrl, customTitle, muted }) => ({
        id, profile, url, title, faviconUrl, customTitle, muted,
      })),
      profiles: profiles.names(), newTabProfile: profiles.selected(),
      activeId: active?.id, documentRevision, viewportRevision, approvedTab, capacity, recent,
      downloads: downloads.list(), demonstration: demonstration.state(),
      url: active?.url ?? '', title: active?.title ?? '', error: active?.error?.type, errorCode: active?.error?.code,
      httpAuth: httpAuth.request(),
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
    }).catch(() => mainLog.warn('Browser', 'Could not save recent visit'));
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
    }).catch(() => mainLog.warn('Browser', 'Could not save site icon'));
  }
  function applyNavigationAddress(tab: Tab, address: string) {
    if (tab.faviconUrl && new URL(tab.url).origin !== new URL(address).origin) tab.faviconUrl = undefined;
    tab.url = address;
    tab.local = localHtmlAddress(address) ? true : undefined;
  }
  function tabAddress(tab: Tab, value: string) {
    if (tab.preview) return tab.view && ownedWorkspaceBrowserAddress(tab.view.webContents, value);
    return embeddedBrowserAddress(value) ?? (tab.local ? localHtmlAddress(value) : undefined);
  }
  function position() {
    const view = active?.view;
    if (!view || win.isDestroyed()) return;
    const wasVisible = view.getVisible();
    const frame = win.getContentBounds();
    const zoom = win.webContents.getZoomFactor();
    let visible = false;
    if (bounds && !active?.error) {
      const x = Math.max(0, Math.ceil(bounds.x * zoom));
      const y = Math.max(0, Math.ceil(bounds.y * zoom));
      const width = Math.min(frame.width, Math.floor((bounds.x + bounds.width) * zoom)) - x;
      const height = Math.min(frame.height, Math.floor((bounds.y + bounds.height) * zoom)) - y;
      if (width > 0 && height > 0) {
        const previous = view.getBounds();
        if (previous.x !== x || previous.y !== y || previous.width !== width || previous.height !== height)
          view.setBounds({ x, y, width, height });
        visible = true;
      }
    }
    if (!visible && wasVisible) {
      invalidateControl();
      demonstration.invalidate();
      downloadIntents.delete(view.webContents);
      active?.popup?.close();
    }
    if (visible !== wasVisible) view.setVisible(visible);
    if (visible) httpAuth.present(view.webContents);
    if (visible && !wasVisible && !view.webContents.isLoadingMainFrame()) demonstration.page(view.webContents);
    const muted = !visible || active?.muted === true;
    if (view.webContents.isAudioMuted() !== muted) view.webContents.setAudioMuted(muted);
    if (!visible && view.webContents.isFocused()) win.webContents.focus();
  }
  // Only the newly selected tab can receive its next viewport. Delayed layout
  // messages from another tab cannot expose a different WebContentsView.
  function select(tab?: Tab, kind: 'openTab' | 'switchTab' = 'switchTab') {
    capacity = false;
    if (tab === active) return;
    approvedTab = undefined;
    bounds = undefined;
    changeDocument();
    position();
    active = tab;
    viewportRevision++;
    if (tab) demonstration.selectPage(kind);
  }
  function release(tab: Tab) {
    tab.popup?.close();
    tab.popup = undefined;
    const view = tab.view;
    tab.view = undefined;
    if (!view) return;
    httpAuth.cancel(view.webContents);
    if (tab.preview) unbindBrowserWorkspacePreview(view.webContents);
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  }
  function dispose() {
    demonstration.clear();
    invalidateControl();
    select(undefined);
    for (const tab of tabs.values()) release(tab);
    tabs.clear();
    notifyFirstPage?.();
  }
  function createPage(tab: Tab) {
    const profile = tab.preview?.partition ?? profiles.get(tab.profile);
    const current = new WebContentsView({ webPreferences: {
      session: profile, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
      preload: resolve(__dirname, 'browser-recording-guest.cjs'),
      webSecurity: true, allowRunningInsecureContent: false, navigateOnDragDrop: false, plugins: true,
      disableDialogs: true, autoplayPolicy: 'document-user-activation-required',
    } });
    tab.view = current;
    current.setVisible(false);
    win.contentView.addChildView(current);
    const page = current.webContents;
    const passwordOffer = new AbortController();
    page.once('destroyed', () => passwordOffer.abort());
    page.on('render-process-gone', () => passwordOffer.abort());
    page.ipc.on(BrowserCredentialGuestChannel.Submitted, (event, origin: unknown, username: unknown, password: unknown) => {
      const owned = () => active === tab && tab.owner === sessionId && tab.view === current && !page.isDestroyed() &&
        windowVisible() && !tools.automating() && !demonstration.isRecording();
      if (event.sender !== page || !event.senderFrame || event.senderFrame !== page.mainFrame ||
        event.senderFrame.origin !== origin || !owned() || visiblePage() !== page ||
        (!testing && (!page.isFocused() || !win.isFocused()))) return;
      void imports.offerPassword(tab.profile, { origin, username, password }, owned, passwordOffer.signal);
    });
    pageTabs.set(page, tab);
    if (tab.preview) bindBrowserWorkspacePreview(page, tab.preview);
    else registerBrowserAuthenticationPage(page, () =>
      !win.isDestroyed() && tabs.get(tab.id) === tab && tab.view === current && tab.error?.type !== 'crash');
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
      void loadBrowserFavicon(profile, address, next, request.signal, proxyCredentials, true).then(icon => {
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
    page.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat) return;
      if (input.key === 'Enter' || input.key === ' ') userInput();
      else if ((input.control || input.meta) && !input.shift && !input.alt && input.key.toLowerCase() === 'l' &&
        visiblePage() === page && (testing || (win.isFocused() && page.isFocused())) && !tools.automating()) {
        event.preventDefault();
        win.webContents.focus();
        win.webContents.send(BrowserChannel.FocusAddress, tab.id);
      }
    });
    demonstration.bind(page);
    diagnostics.bind(page);
    page.setAudioMuted(true);
    let pendingMainAddress: string | undefined;
    function authenticate(contents: Electron.WebContents) {
      let answered: symbol | undefined;
      contents.on('login', (event, details, info, respond) => {
        event.preventDefault();
        if (tab.view !== current || contents.isDestroyed() || contents.session !== profile) {
          respond();
          return;
        }
        if (info.isProxy) {
          const auth = proxyCredentials(info);
          if (!auth || answered === auth.id) { respond(); return; }
          // Chromium caches accepted credentials. A repeated challenge must not loop.
          answered = auth.id;
          respond(auth.username, auth.password);
          return;
        }
        const target = webAddress(details.url)?.split('#', 1)[0];
        const ownsPage = () => tab === active && tab.owner === sessionId && tab.view === current &&
          pendingMainAddress === target && !page.isDestroyed() && windowVisible() && !tools.automating();
        if (contents !== page || !target || !page.isLoadingMainFrame() || !ownsPage()) { respond(); return; }
        httpAuth.begin(page, new URL(target).origin, info.realm, ownsPage, respond);
        if (current.getVisible()) httpAuth.present(page);
      });
    }
    authenticate(page);
    const allowed = () => tab === active && tab.view === current && current.getVisible() &&
      !win.isDestroyed() && !win.isMinimized() && (testing || win.isVisible());
    const popup = tab.popup = browserPopup(win, page, allowed, tools.automating, authenticate);
    page.on('destroyed', () => {
      cancelIcon();
      if (tab.view !== current) return;
      tab.view = undefined;
      if (tab === active) changeDocument();
      if (!win.isDestroyed()) win.contentView.removeChildView(current);
      tab.error = { type: 'crash' };
      publish();
    });
    page.setWindowOpenHandler(details => {
      if (tab.preview) return { action: 'deny' };
      const response = popup.handle(details);
      if (response) return response;
      const address = embeddedBrowserAddress(details.url);
      if (address && !details.postBody && allowed()) {
        queueMicrotask(() => { if (allowed()) open(address, details.disposition === 'background-tab', false, tab.profile); });
      }
      return { action: 'deny' };
    });
    function allowNavigation(event: Electron.Event & {
      url: string; isMainFrame: boolean; frame: Electron.WebFrameMain | null;
    }) {
      if (tab.preview) {
        if (!workspacePreviewNavigation(page, event.url, event.isMainFrame)) event.preventDefault();
        return;
      }
      const local = tab.local && (event.isMainFrame ? localHtmlAddress(event.url) : browserLocalFile(event.url));
      if (!local && !browserFrameNavigation(event.url, event.isMainFrame, event.frame)) event.preventDefault();
    }
    page.on('will-frame-navigate', allowNavigation);
    page.on('will-redirect', allowNavigation);
    page.on('did-redirect-navigation', event => {
      if (tab.view === current && event.isMainFrame) {
        httpAuth.cancel(page);
        pendingMainAddress = embeddedBrowserAddress(event.url)?.split('#', 1)[0];
      }
    });
    page.on('will-prevent-unload', event => event.preventDefault());
    page.on('did-start-navigation', event => {
      if (tab.view !== current || !event.isMainFrame) return;
      if (!event.isSameDocument) {
        pendingMainAddress = embeddedBrowserAddress(event.url)?.split('#', 1)[0];
        diagnostics.reset(page);
      }
      if (tab === active) {
        changeDocument(true, event.isSameDocument);
        demonstration.invalidate(page);
      }
      const address = tabAddress(tab, event.url);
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
      const address = tabAddress(tab, page.getURL());
      if (!address) return;
      applyNavigationAddress(tab, address);
      tab.title = page.getTitle();
      remember(tab);
      demonstration.page(page);
      publish();
    }
    page.on('did-navigate', (_event, url) => {
      const address = tabAddress(tab, url);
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
      if (tab === active) changeDocument(false, true);
      committed();
    });
    page.on('did-stop-loading', () => {
      if (tab.view !== current) return;
      const address = tabAddress(tab, page.getURL());
      if (!tab.error) {
        if (address) {
          applyNavigationAddress(tab, address);
          if (!iconCandidates) requestIcon([]);
          demonstration.page(page);
        } else if (!page.isLoadingMainFrame()) {
          // A cancelled first navigation can leave Chromium on its initial blank document.
          tab.error = { type: 'not-loaded' };
          if (tab === active) position();
        }
      }
      publish();
    });
    page.on('did-fail-load', (_event, code, description, _url, main) => {
      if (tab.view !== current || !main || code === -3) return;
      tab.error = { type: 'load', code: /^ERR_[A-Z0-9_]{1,60}$/u.exec(description)?.[0] };
      if (tab === active) { changeDocument(); position(); }
      publish();
    });
    page.on('render-process-gone', () => {
      if (tab.view !== current) return;
      tab.error = { type: 'crash' };
      if (tab === active) { changeDocument(); position(); }
      publish();
    });
    return current;
  }
  function navigate(tab: Tab, value: unknown, fromAddressBar = false) {
    const address = embeddedBrowserAddress(value) ?? ((fromAddressBar || tab.local) ? resolveLocalHtml(value) : undefined);
    if (!address) return false;
    if (tab.preview) {
      release(tab);
      tab.preview = undefined;
    }
    return navigateResolved(tab, address, fromAddressBar);
  }
  function navigateResolved(tab: Tab, address: string, fromAddressBar: boolean) {
    if (tab === active) changeDocument(!!tab.view);
    const view = tab.view ?? createPage(tab);
    applyNavigationAddress(tab, address);
    tab.error = undefined;
    if (tab === active) position();
    if (fromAddressBar) grantDownload(view.webContents, address);
    // did-fail-load reports failures. A superseding navigation also rejects this promise.
    void view.webContents.loadURL(address).catch(() => {});
    return true;
  }
  function open(value: unknown, background = false, fromAddressBar = false, profile = profiles.selected(),
    preview?: WorkspaceBrowserPreview) {
    const url = preview?.url ?? embeddedBrowserAddress(value) ?? (fromAddressBar ? resolveLocalHtml(value) : undefined);
    if (!url || win.isDestroyed()) return false;
    if (tabs.size >= tabLimit()) {
      capacity = true;
      publish();
      return false;
    }
    const tab: Tab = { id: randomUUID(), owner: sessionId, profile, url, title: '', preview };
    tabs.set(tab.id, tab);
    if (!background) select(tab, 'openTab');
    navigateResolved(tab, url, fromAddressBar);
    publish();
    return tab;
  }

  function targetSummary(tab: Tab) {
    return { targetId: tab.id, profile: tab.profile, url: tab.url, title: tab.title };
  }

  function openApproved(address: string, profile: string, preview?: WorkspaceBrowserPreview) {
    const tab = open(address, false, false, profile, preview);
    if (!tab) return;
    approvedTab = { sessionId, tabId: tab.id };
    publish();
    return tab;
  }

  function waitForToolPage(tab: Tab) {
    const owner = sessionId;
    // Native load completion and Renderer viewport updates can arrive in either order.
    const deadline = performance.now() + 5000;
    return new Promise<'ready' | 'failed' | 'unconfirmed'>(resolve => {
      let timer: NodeJS.Timeout | undefined;
      function finish(result: 'ready' | 'failed' | 'unconfirmed') {
        clearTimeout(timer);
        if (notifyFirstPage === check) notifyFirstPage = undefined;
        resolve(result);
      }
      function check() {
        if (active !== tab || sessionId !== owner || !windowVisible() || performance.now() >= deadline) finish('unconfirmed');
        else if (tab.error) finish('failed');
        else if (readyPage()) finish('ready');
      }
      notifyFirstPage = check;
      check();
      if (notifyFirstPage === check) timer = setTimeout(() => finish('unconfirmed'), 5000);
    });
  }

  function closeTab(tab: Tab) {
    if (tab === active) {
      if (tab.view) demonstration.closePage(tab.view.webContents);
      const order = [...tabs.values()];
      const index = order.indexOf(tab);
      select(order[index + 1] ?? order[index - 1]);
    }
    tabs.delete(tab.id);
    release(tab);
    capacity = false;
    if (!tabs.size && demonstration.isRecording()) void demonstration.act('stop');
    publish();
  }

  listen(BrowserChannel.State, snapshot);
  listen(BrowserChannel.Profile, async (value, create) => {
    try {
      if (create === true && !profiles.create(value)) return false;
      if (!profiles.has(value)) return false;
      observeProfile(await profiles.select(value));
      publish();
      return true;
    } catch { return false; }
  });
  function openAddressBar(url: unknown) {
    const tab = open(url, false, true);
    return tab ? tab.id : undefined;
  }
  listen(BrowserChannel.Open, input => {
    if (typeof input !== 'object' || !input || !('workspace' in input) || !('localHtml' in input)) return openAddressBar(input);
    const owner = sessionId;
    const suffix = 'navigationSuffix' in input ? localHtmlNavigationSuffix(input.navigationSuffix) : undefined;
    return workspaceHtml?.(input.workspace, input.localHtml).then(file => {
      if (owner !== sessionId || !file) return;
      return openAddressBar(suffix ? new URL(suffix, pathToFileURL(file)).href : file);
    });
  });
  listen(BrowserChannel.Duplicate, id => {
    const tab = typeof id === 'string' ? tabs.get(id) : undefined;
    if (!tab || tab.owner !== sessionId) return;
    const page = tab.view?.webContents;
    const url = page && !page.isDestroyed() && tabAddress(tab, page.getURL()) || tab.url;
    const copy = open(url, false, !!localHtmlAddress(url), tab.profile);
    return copy ? copy.id : undefined;
  });
  listen(BrowserChannel.Navigate, (url, id) => !!active && active.id === id && navigate(active, url, true));
  listen(BrowserChannel.Layout, (id, update) => {
    if (!active || id !== active.id || !update || typeof update !== 'object' ||
        !('revision' in update) || update.revision !== viewportRevision || !('bounds' in update)) return false;
    const next = viewport(update.bounds);
    if (!next && update.bounds !== null) return false;
    bounds = next;
    position();
    notifyFirstPage?.();
    return true;
  });
  listen(BrowserChannel.HttpAuthAnswer, httpAuth.answer);
  listen(BrowserChannel.Action, (action, id) => {
    if (action === 'dispose') {
      dispose();
      publish();
      return;
    }
    const tab = typeof id === 'string' ? tabs.get(id) : undefined;
    if (!tab) return;
    if (action === 'open-local-external') {
      if (tab.owner !== sessionId || !tab.local) return false;
      const address = resolveLocalHtml(tab.url);
      return address ? shell.openPath(fileURLToPath(address)).then(error => !error) : false;
    }
    if (action === 'select') {
      select(tab);
      publish();
      return;
    }
    if (action === 'close') {
      closeTab(tab);
      return;
    }
    if (action && typeof action === 'object' && 'type' in action) {
      if (tab.owner !== sessionId) return;
      if (action.type === 'rename' && 'title' in action && typeof action.title === 'string' &&
          action.title.length <= 180 && !/[\p{Cc}\p{Cf}]/u.test(action.title)) {
        tab.customTitle = action.title.trim() || undefined;
        publish();
      }
      if (action.type === 'mute' && 'muted' in action && typeof action.muted === 'boolean') {
        tab.muted = action.muted;
        if (tab === active) position();
        publish();
      }
      return;
    }
    const page = tab.view?.webContents;
    if (action === 'reload') {
      if (tab.owner !== sessionId) return;
      if (tab.preview && tab.preview.grant.document.current() && (tab.error || !page || page.isDestroyed()))
        navigateResolved(tab, tab.url, false);
      else if (tab.error || !page || page.isDestroyed()) navigate(tab, tab.url);
      else page.reload();
      return;
    }
    if (tab !== active) return;
    if (!page) return;
    const history = page.navigationHistory;
    if ((action === 'back' && history.canGoBack()) || (action === 'forward' && history.canGoForward())) {
      const offset = action === 'back' ? -1 : 1;
      const target = history.getEntryAtIndex(history.getActiveIndex() + offset)?.url;
      const local = localHtmlAddress(target);
      if (local) applyNavigationAddress(tab, local);
      history.goToOffset(offset);
    }
    if (action === 'stop') page.stop();
  });
  listen(BrowserChannel.HistoryList, value => {
    if (value === undefined) return visits;
    if (typeof value !== 'string' || value.length > browserAddressQueryLimit) return [];
    const query = value.trim().toLowerCase();
    if (!query) return [];
    return visits.filter(item => item.url.toLowerCase().includes(query) || item.title.toLowerCase().includes(query))
      .slice(0, 6).map(({ url, title }) => ({ url, title }));
  });
  listen(BrowserChannel.AddressPaste, () => !win.isDestroyed() && (testing || win.isFocused())
    ? clipboard.readText().slice(0, 16_384).replace(/[\r\n]/gu, '') : '');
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
    const address = webAddress(entry?.url);
    if (!entry || !address || entry.faviconUrl || historyFaviconLifetime.signal.aborted) return;
    const { origin } = new URL(address);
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
  const suspendRecording = () => demonstration.invalidate();
  const continueRecording = () => {
    const page = visiblePage();
    if (page) demonstration.page(page);
  };
  win.on('blur', suspendRecording);
  win.on('focus', continueRecording);
  win.on('restore', continueRecording);
  const onWindowHidden = () => {
    suspendRecording();
    httpAuth.cancel();
    active?.popup?.close();
    invalidateControl();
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
    openedRecording = undefined;
    sessionId = id;
    started.clear();
    approvedTab = undefined;
    changeDocument();
    demonstration.clear();
    publish();
  }
  return {
    prepare: tools.prepare, execute: tools.execute, cancel: tools.cancel, invalidate: tools.invalidate, finishRun: tools.finishRun, sync,
    profile: () => isolated, prepareProfile, profileNames: profiles.names, proxyCredentials,
    emulationDevices: browserEmulationDevices,
    flushProfile: profiles.flush,
    safeTarget: (value: unknown) => webAddress(value) ? visit(value, '', false)?.url : undefined,
    tabStatus(profile?: string) {
      const tabCount = [...tabs.values()].filter(tab => tab.owner === sessionId && (profile === undefined || tab.profile === profile)).length;
      return { tabCount, running: tabCount > 0 || (profile === undefined ? started.size > 0 : started.has(profile)) };
    },
  };
}
