import { randomUUID } from 'node:crypto';

import { BrowserWindow, type Session, type WebContents } from 'electron';

import { defaultBrowserProfile, isBrowserProfileName } from '../../../shared/browser/browser.js';
import type { DeviceJob } from '../../../shared/protocol.js';
import { registerBrowserAuthenticationPage } from '../authentication/browserTransportRequests.js';
import { browserFrameNavigation } from '../browser-navigation.js';
import { embeddedBrowserAddress } from '../browser-network-policy.js';
import { holdBrowserProfile } from '../data/browser-profile-usage.js';
import { bindBrowserWorkspacePreview, ownedWorkspaceBrowserAddress, prepareBrowserWorkspacePreview,
  unbindBrowserWorkspacePreview, workspacePreviewNavigation, type WorkspaceBrowserPreview } from '../preview/workspace-html.js';
import { browserDiagnostics } from './browser-diagnostics.js';
import { browserTools, type BrowserWorkspaceFor } from './browser-tools.js';
import { claimBrowserFileDownload } from './browser-file-operations.js';

interface TaskTab {
  id: string;
  window: BrowserWindow;
  page: WebContents;
  contentsId: number;
  loading: boolean;
  failed: boolean;
  preview?: WorkspaceBrowserPreview;
}

const loadTimeout = 9000;
const unavailable = () => Object.assign(new Error('The background browser task has changed or is unavailable.'),
  { code: 'BROWSER_NOT_DISPATCHED' });
const unconfirmed = () => Object.assign(new Error('The background page did not confirm navigation. Check the result before trying again.'),
  { code: 'TOOL_OUTCOME_UNKNOWN' });

/** Hidden tabs borrow the browser profile. Each task retains exclusive ownership of its windows and approvals. */
export function createBackgroundBrowser(options: {
  profile(name: string): Session | Promise<Session>;
  language(): string;
  maxTabs(): number;
  workspaceFor?: BrowserWorkspaceFor;
  address?(value: unknown): string | undefined;
  proxyCredentials?(info: Electron.AuthInfo): { id: symbol; username: string; password: string } | undefined;
}) {
  const address = options.address ?? embeddedBrowserAddress;
  const runs = new Map<string, Map<string, ReturnType<typeof createRun>>>();
  const tickets = new Map<string, ReturnType<typeof createRun>>();
  const pages = new Map<number, WebContents>();
  const privatePages = new WeakSet<WebContents>();
  const downloadGuards = new Set<Session>();
  const diagnostics = browserDiagnostics();
  let disposed = false;

  function denyDownload(event: Electron.Event, item: Electron.DownloadItem, page: WebContents) {
    if (privatePages.has(page) && !claimBrowserFileDownload(event, item, page)) event.preventDefault();
  }

  function createRun(sessionId: string, profileName: string, profile: Session, totalTabs: () => number) {
    const tabs = new Map<string, TaskTab>();
    let active: TaskTab | undefined;
    let live = true;
    let started = false;

    const pageAddress = (page: WebContents) => ownedWorkspaceBrowserAddress(page, page.getURL()) ?? address(page.getURL());

    function summary(tab: TaskTab) {
      const url = pageAddress(tab.page) ?? '';
      const title = url ? tab.page.getTitle().replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 180) || new URL(url).host : '';
      return { targetId: tab.id, profile: profileName, url, title };
    }

    function uses(tab: TaskTab) {
      return live && tabs.get(tab.id) === tab && !tab.window.isDestroyed() && !tab.page.isDestroyed();
    }

    function current() {
      if (active && uses(active) && !active.loading && !active.failed &&
          !active.page.isLoadingMainFrame() && pageAddress(active.page)) return active.page;
    }

    function remove(tab: TaskTab) {
      if (tabs.get(tab.id) !== tab) return;
      tabs.delete(tab.id);
      pages.delete(tab.contentsId);
      if (tab.preview) unbindBrowserWorkspacePreview(tab.page);
      if (active === tab) {
        active = [...tabs.values()].at(-1);
        tools.invalidate();
      }
      if (!tab.window.isDestroyed()) tab.window.destroy();
    }

    function createTab(profile: Session, preview?: WorkspaceBrowserPreview) {
      const releaseProfile = preview ? undefined : holdBrowserProfile(profile, 'background');
      if (!preview && !releaseProfile) {
        throw Object.assign(new Error('Browser data is being cleared. Retry after it finishes.'), { code: 'BROWSER_NOT_DISPATCHED' });
      }
      let window: BrowserWindow;
      try {
        if (!preview && !downloadGuards.has(profile)) {
          profile.on('will-download', denyDownload);
          downloadGuards.add(profile);
        }
        window = new BrowserWindow({
          show: false, focusable: false, skipTaskbar: true, paintWhenInitiallyHidden: true,
          width: 1280, height: 800, useContentSize: true,
          webPreferences: {
            session: preview?.partition ?? profile, sandbox: true, contextIsolation: true, nodeIntegration: false,
            webSecurity: true, backgroundThrottling: false, offscreen: true, disableDialogs: true, plugins: true,
            navigateOnDragDrop: false,
          },
        });
      } catch (error) {
        releaseProfile?.();
        throw error;
      }
      const page = window.webContents;
      if (releaseProfile) page.once('destroyed', releaseProfile);
      const tab: TaskTab = { id: randomUUID(), window, page, contentsId: page.id, loading: false, failed: false, preview };
      tabs.set(tab.id, tab);
      if (preview) bindBrowserWorkspacePreview(page, preview);
      else registerBrowserAuthenticationPage(page, () => uses(tab));
      pages.set(tab.contentsId, page);
      privatePages.add(page);
      active = tab;
      tools.invalidate();
      diagnostics.bind(page);
      page.setAudioMuted(true);
      page.setWindowOpenHandler(() => ({ action: 'deny' }));
      function allowNavigation(event: Electron.Event & {
        url: string; isMainFrame: boolean; frame: Electron.WebFrameMain | null;
      }) {
        const permitted = preview ? workspacePreviewNavigation(page, event.url, event.isMainFrame) :
          browserFrameNavigation(event.url, event.isMainFrame, event.frame);
        if (!uses(tab) || !permitted) event.preventDefault();
      }
      page.on('will-frame-navigate', allowNavigation);
      page.on('will-redirect', allowNavigation);
      page.on('will-prevent-unload', event => event.preventDefault());
      let answered: symbol | undefined;
      page.on('login', (event, _details, info, reply) => {
        event.preventDefault();
        const proxy = uses(tab) ? options.proxyCredentials?.(info) : undefined;
        if (!proxy || answered === proxy.id) { reply(); return; }
        answered = proxy.id;
        reply(proxy.username, proxy.password);
      });
      page.on('did-start-navigation', event => {
        if (!event.isMainFrame) return;
        if (!event.isSameDocument) {
          tab.loading = true;
          tab.failed = false;
          diagnostics.reset(page);
        }
        if (tab === active) tools.invalidate(true, event.isSameDocument);
      });
      page.on('did-stop-loading', () => { tab.loading = false; });
      page.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
        if (!mainFrame || code === -3) return;
        tab.failed = true;
        if (tab === active) tools.invalidate();
      });
      window.once('closed', () => remove(tab));
      page.once('render-process-gone', () => remove(tab));
      return tab;
    }

    async function load(tab: TaskTab, url: string) {
      if (!uses(tab)) throw unavailable();
      tab.loading = true;
      tab.failed = false;
      let timer: NodeJS.Timeout | undefined;
      let stop!: () => void;
      const stopped = new Promise<void>(resolve => { stop = resolve; });
      tab.page.once('did-stop-loading', stop);
      tab.page.once('destroyed', stop);
      try {
        const ready = await Promise.race([
          tab.page.loadURL(url).then(async () => {
            if (uses(tab) && tab.page.isLoadingMainFrame()) await stopped;
            return uses(tab) && !tab.page.isLoadingMainFrame();
          }, () => false),
          new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), loadTimeout); }),
        ]);
        if (!uses(tab)) throw unconfirmed();
        if (!ready && tab.page.isLoadingMainFrame()) tab.page.stop();
        tab.loading = false;
        const result = summary(tab);
        tab.failed = !ready || !result.url;
        return { ...result, ready: !tab.failed };
      } finally {
        stop();
        clearTimeout(timer);
        if (!tab.page.isDestroyed()) {
          tab.page.off('did-stop-loading', stop);
          tab.page.off('destroyed', stop);
        }
      }
    }

    async function open(url: string, preview?: WorkspaceBrowserPreview) {
      if (!live || totalTabs() >= options.maxTabs()) return;
      const tab = createTab(profile, preview);
      started = true;
      return load(tab, url);
    }

    const tools = browserTools({
      testing: false, background: true, workspaceFor: options.workspaceFor, get zh() { return options.language() === 'zh'; },
      address, pageAddress, current,
      currentTab: () => active && uses(active) ? summary(active) : undefined,
      tabs: () => [...tabs.values()].filter(uses).map(summary),
      canUseTabs: () => live,
      canOpenFirst: () => live && tabs.size === 0,
      async openFirst(url) {
        const tab = await open(url);
        if (!tab) throw unavailable();
        return JSON.stringify({ ...tab, opened: true });
      },
      openTab: open,
      async openWorkspacePage(grant) {
        const preview = await prepareBrowserWorkspacePreview(grant);
        grant.admit();
        return open(preview.url, preview);
      },
      async navigate(url) {
        if (!active) return;
        if (active.preview) {
          throw Object.assign(new Error('Open external destinations in a new tab.'), { code: 'BROWSER_NOT_DISPATCHED' });
        }
        const tab = await load(active, url);
        if (!tab.ready) throw unconfirmed();
        return tab;
      },
      focusTab(id) {
        const next = tabs.get(id);
        if (!next || !uses(next)) return false;
        if (next !== active) { active = next; tools.invalidate(); }
        return true;
      },
      closeTab(id) {
        const tab = tabs.get(id);
        if (!tab || !uses(tab)) return false;
        remove(tab);
        return true;
      },
      start() { started = true; },
      stop() {
        started = false;
        for (const tab of tabs.values()) remove(tab);
      },
      diagnostics: diagnostics.read,
      networkIdle: diagnostics.idle,
    });
    return {
      sessionId, tools, ownsTarget: (id: string) => tabs.has(id), status: () => ({ tabCount: tabs.size, running: started }),
      dispose() {
        live = false;
        tools.invalidate();
        for (const tab of tabs.values()) remove(tab);
      },
    };
  }

  function finishRun(runId: string) {
    const profiles = runs.get(runId);
    if (!profiles) return;
    runs.delete(runId);
    const owners = new Set(profiles.values());
    for (const [ticket, owner] of tickets) if (owners.has(owner)) tickets.delete(ticket);
    for (const run of owners) run.dispose();
  }

  function invalidate() {
    for (const runId of runs.keys()) finishRun(runId);
  }

  return {
    async prepare(input: unknown, job: DeviceJob) {
      if (disposed || !input || typeof input !== 'object' || Array.isArray(input)) throw unavailable();
      const { profile: profileName = defaultBrowserProfile, ...request } = input as Record<string, unknown>;
      if (!isBrowserProfileName(profileName)) throw unavailable();
      const scope = runs.get(job.runId) ?? new Map<string, ReturnType<typeof createRun>>();
      runs.set(job.runId, scope);
      let run = scope.get(profileName);
      if (!run) {
        let profile: Session;
        try { profile = await options.profile(profileName); }
        catch { throw unavailable(); }
        if (disposed || runs.get(job.runId) !== scope) throw unavailable();
        run = scope.get(profileName) ?? createRun(job.sessionId, profileName, profile,
          () => [...scope.values()].reduce((total, entry) => total + entry.status().tabCount, 0));
        scope.set(profileName, run);
      }
      if (run.sessionId !== job.sessionId || (typeof request.targetId === 'string' && !run.ownsTarget(request.targetId)))
        throw unavailable();
      const proposal = await run.tools.prepare(request, job);
      if (runs.get(job.runId) !== scope) throw unavailable();
      tickets.set(proposal.id, run);
      const label = options.language() === 'zh' ? '后台浏览器' : 'Background browser';
      return { ...proposal, path: label + ' · ' + proposal.path };
    },
    async execute(ticket: string) {
      const owner = tickets.get(ticket);
      if (!owner) throw unavailable();
      tickets.delete(ticket);
      return owner.tools.execute(ticket);
    },
    cancel(ticket: string) {
      tickets.get(ticket)?.tools.cancel(ticket);
      tickets.delete(ticket);
    },
    finishRun, invalidate,
    tabStatus(runId: string, profile?: string) {
      const scope = runs.get(runId);
      const entries = profile === undefined ? [...scope?.values() ?? []] : [scope?.get(profile)];
      return entries.reduce((status, entry) => {
        const next = entry?.status();
        return { tabCount: status.tabCount + (next?.tabCount ?? 0), running: status.running || !!next?.running };
      }, { tabCount: 0, running: false });
    },
    requestStarted(details: Electron.OnBeforeRequestListenerDetails) {
      const page = details.webContentsId === undefined ? undefined : pages.get(details.webContentsId);
      if (page) diagnostics.begin(page, details);
    },
    requestFinished: diagnostics.finish,
    dispose() {
      disposed = true;
      invalidate();
      for (const profile of downloadGuards) profile.off('will-download', denyDownload);
      downloadGuards.clear();
    },
  };
}
