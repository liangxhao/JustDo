import { randomUUID } from 'node:crypto';

import { BrowserWindow, type Session, type WebContents } from 'electron';

import { webAddress } from '../../../shared/browser/browser.js';
import type { DeviceJob } from '../../../shared/protocol.js';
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
}

const loadTimeout = 9000;
const unavailable = () => Object.assign(new Error('The background browser task has changed or is unavailable.'),
  { code: 'BROWSER_NOT_DISPATCHED' });
const unconfirmed = () => Object.assign(new Error('The background page did not confirm navigation. Check the result before trying again.'),
  { code: 'TOOL_OUTCOME_UNKNOWN' });

/** Hidden tabs borrow the browser profile. Each task retains exclusive ownership of its windows and approvals. */
export function createBackgroundBrowser(options: {
  profile(): Session;
  language(): string;
  maxTabs(): number;
  workspaceFor?: BrowserWorkspaceFor;
  address?(value: unknown): string | undefined;
  proxyCredentials?(info: Electron.AuthInfo): { id: symbol; username: string; password: string } | undefined;
}) {
  const address = options.address ?? webAddress;
  const runs = new Map<string, ReturnType<typeof createRun>>();
  const tickets = new Map<string, ReturnType<typeof createRun>>();
  const pages = new Map<number, WebContents>();
  const privatePages = new WeakSet<WebContents>();
  const downloadGuards = new Set<Session>();
  const diagnostics = browserDiagnostics();
  let disposed = false;

  function denyDownload(event: Electron.Event, item: Electron.DownloadItem, page: WebContents) {
    if (privatePages.has(page) && !claimBrowserFileDownload(event, item, page)) event.preventDefault();
  }

  function createRun(sessionId: string) {
    const tabs = new Map<string, TaskTab>();
    let active: TaskTab | undefined;
    let live = true;
    let started = false;

    function summary(tab: TaskTab) {
      const url = address(tab.page.getURL()) ?? '';
      const title = url ? tab.page.getTitle().replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 180) || new URL(url).host : '';
      return { targetId: tab.id, url, title };
    }

    function uses(tab: TaskTab) {
      return live && tabs.get(tab.id) === tab && !tab.window.isDestroyed() && !tab.page.isDestroyed();
    }

    function current() {
      if (active && uses(active) && !active.loading && !active.failed &&
          !active.page.isLoadingMainFrame() && address(active.page.getURL())) return active.page;
    }

    function remove(tab: TaskTab) {
      if (tabs.get(tab.id) !== tab) return;
      tabs.delete(tab.id);
      pages.delete(tab.contentsId);
      if (active === tab) {
        active = [...tabs.values()].at(-1);
        tools.invalidate();
      }
      if (!tab.window.isDestroyed()) tab.window.destroy();
    }

    function createTab(profile: Session) {
      if (!downloadGuards.has(profile)) {
        profile.on('will-download', denyDownload);
        downloadGuards.add(profile);
      }
      const window = new BrowserWindow({
        show: false, focusable: false, skipTaskbar: true, paintWhenInitiallyHidden: true,
        width: 1280, height: 800, useContentSize: true,
        webPreferences: {
          session: profile, sandbox: true, contextIsolation: true, nodeIntegration: false,
          webSecurity: true, backgroundThrottling: false, offscreen: true, disableDialogs: true,
          navigateOnDragDrop: false,
        },
      });
      const page = window.webContents;
      const tab = { id: randomUUID(), window, page, contentsId: page.id, loading: false, failed: false };
      tabs.set(tab.id, tab);
      pages.set(tab.contentsId, page);
      privatePages.add(page);
      active = tab;
      tools.invalidate();
      diagnostics.bind(page);
      page.setAudioMuted(true);
      page.setWindowOpenHandler(() => ({ action: 'deny' }));
      page.on('will-frame-navigate', event => { if (!uses(tab) || !webAddress(event.url)) event.preventDefault(); });
      page.on('will-redirect', event => { if (!uses(tab) || !webAddress(event.url)) event.preventDefault(); });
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
        if (tab === active) tools.invalidate(true);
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

    async function open(url: string) {
      if (!live || tabs.size >= options.maxTabs()) return;
      const tab = createTab(options.profile());
      started = true;
      return load(tab, url);
    }

    const tools = browserTools({
      testing: false, background: true, workspaceFor: options.workspaceFor, get zh() { return options.language() === 'zh'; },
      address, current,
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
      async navigate(url) {
        if (!active) return;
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
    });
    return {
      sessionId, tools, status: () => ({ tabCount: tabs.size, running: started }),
      dispose() {
        live = false;
        tools.invalidate();
        for (const tab of tabs.values()) remove(tab);
      },
    };
  }

  function finishRun(runId: string) {
    const run = runs.get(runId);
    if (!run) return;
    runs.delete(runId);
    for (const [ticket, owner] of tickets) if (owner === run) tickets.delete(ticket);
    run.dispose();
  }

  function invalidate() {
    for (const runId of runs.keys()) finishRun(runId);
  }

  return {
    async prepare(input: unknown, job: DeviceJob) {
      if (disposed) throw unavailable();
      const run = runs.get(job.runId) ?? createRun(job.sessionId);
      if (run.sessionId !== job.sessionId) throw unavailable();
      runs.set(job.runId, run);
      const proposal = await run.tools.prepare(input, job);
      if (runs.get(job.runId) !== run) throw unavailable();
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
    tabStatus(runId: string) { return runs.get(runId)?.status() ?? { tabCount: 0, running: false }; },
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
