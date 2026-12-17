import { chromeApi, type ChromeTab } from './chromeApi.js';
import { chromeAddress, chromeTitle, type ChromeAccessMode, type ChromeDocument } from './contract.js';

const tabGroupKey = 'browserControlTabGroups';
const pauseKey = 'browserControlPausedTabs';
const modeKey = 'browserControlAccessMode';
const taskTabsKey = 'browserControlTaskTabs';
const maximumPages = 32;
const groupTitle = 'Browser Control';

interface DocumentEntry {
  tab: ChromeTab & { id: number };
  page: ChromeDocument;
}

export function createTabAccess() {
  let mode: ChromeAccessMode = 'selected';
  let groups = new Set<number>();
  let paused = new Set<number>();
  let mutation = Promise.resolve();
  const grants = new Map<number, string>();
  const tabEpochs = new Map<number, number>();
  const documentEpochs = new Map<number, number>();
  let revision = 0;
  const tasks = new Map<number, { run: string; windowId?: number; retired?: boolean }>();
  const ready = Promise.all([chromeApi.storage.local.get([modeKey, pauseKey]), chromeApi.storage.session.get([tabGroupKey, taskTabsKey])])
    .then(([settings, session]) => {
      if (settings[modeKey] === 'all') mode = 'all';
      const ids = (value: unknown) => Array.isArray(value) ? value.filter(id => Number.isSafeInteger(id) && id >= 0) as number[] : [];
      groups = new Set(ids(session[tabGroupKey]));
      paused = new Set(ids(settings[pauseKey]));
      for (const id of ids(session[taskTabsKey])) tasks.set(id, { run: '', retired: true });
    });

  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const pending = mutation.then(() => ready).then(fn);
    mutation = pending.then(() => {}, () => {});
    return pending;
  }

  const persistTasks = () => chromeApi.storage.session.set({ [taskTabsKey]: [...tasks.keys()] });

  function permitted(tab: ChromeTab) {
    const id = tab.id;
    if (id === undefined || tab.incognito || tab.discarded || paused.has(id)) return false;
    const task = tasks.get(id);
    return task ? !task.retired && tab.windowId === task.windowId : (mode === 'all' || groups.has(tab.groupId));
  }

  function eligible(tab: ChromeTab): tab is ChromeTab & { id: number } {
    return tab.id !== undefined && permitted(tab) && tab.status === 'complete' && !tab.pendingUrl && !!chromeAddress(tab.url);
  }

  async function entry(tab: ChromeTab): Promise<DocumentEntry | undefined> {
    if (!eligible(tab)) return;
    const tabId = tab.id;
    const url = chromeAddress(tab.url);
    if (!url) return;
    let grant = grants.get(tabId);
    if (!grant) {
      grant = crypto.randomUUID();
      grants.set(tabId, grant);
    }
    const frame = await chromeApi.webNavigation.getFrame({ tabId, frameId: 0 }).catch(() => null);
    if (!frame || frame.errorOccurred || frame.documentLifecycle !== 'active' || chromeAddress(frame.url) !== url ||
        grants.get(tabId) !== grant || !permitted(tab)) return;
    const taskRun = tasks.get(tabId)?.run;
    return {
      tab: { ...tab, id: tabId },
      page: { grant, document: frame.documentId, url, title: chromeTitle(tab.title, url), ...(taskRun && { taskRun }) },
    };
  }

  async function pages() {
    await ready;
    const [tabs, [active]] = await Promise.all([chromeApi.tabs.query({}), chromeApi.tabs.query({ active: true, lastFocusedWindow: true })]);
    const eligibleTabs = tabs.filter(eligible);
    if (active?.id !== undefined) {
      const index = eligibleTabs.findIndex(tab => tab.id === active.id);
      if (index > 0) eligibleTabs.unshift(eligibleTabs.splice(index, 1)[0]);
    }
    const entries = (await Promise.all(eligibleTabs.slice(0, maximumPages).map(tab => entry(tab)))).filter(item => item !== undefined);
    return { pages: entries.map(item => item.page), active: entries.find(item => item.tab.id === active?.id)?.page.grant, accessMode: mode };
  }

  async function requirePage(target: ChromeDocument): Promise<DocumentEntry> {
    await ready;
    const pair = [...grants].find(([, id]) => id === target.grant);
    if (!pair) throw new Error('Chrome tab is no longer shared.');
    const found = await entry(await chromeApi.tabs.get(pair[0]));
    if (!found || found.page.grant !== target.grant || found.page.document !== target.document || found.page.url !== target.url ||
        found.page.taskRun !== target.taskRun) throw new Error('The shared Chrome document changed.');
    return found;
  }

  async function group(tab: ChromeTab & { id: number }) {
    const peers = await chromeApi.tabs.query({});
    const existing = peers.find(item => item.windowId === tab.windowId && groups.has(item.groupId))?.groupId;
    const groupId = await chromeApi.tabs.group({ tabIds: tab.id,
      ...(existing === undefined ? { createProperties: { windowId: tab.windowId } } : { groupId: existing }),
    });
    groups.add(groupId);
    await chromeApi.storage.session.set({ [tabGroupKey]: [...groups] });
    if (existing === undefined) await chromeApi.tabGroups.update(groupId, { title: groupTitle, color: 'orange' });
  }

  function resume(tabId: number, windowId: number) {
    return serialize(async () => {
      const tab = await chromeApi.tabs.get(tabId);
      if (tab.id !== tabId || tab.windowId !== windowId || !tab.active || tab.incognito || !chromeAddress(tab.url)) return false;
      if (mode === 'selected') await group({ ...tab, id: tabId });
      if (tasks.delete(tabId)) await persistTasks();
      paused.delete(tabId);
      grants.delete(tabId);
      await chromeApi.storage.local.set({ [pauseKey]: [...paused] });
      return true;
    });
  }

  function pause(tabId: number, ungroup: boolean) {
    // Revoke before awaiting storage or Chrome's tab group operation.
    invalidate(tabId);
    paused.add(tabId);
    return serialize(async () => {
      paused.add(tabId);
      if (ungroup) {
        const tab = await chromeApi.tabs.get(tabId).catch(() => undefined);
        if (tab && groups.has(tab.groupId)) await chromeApi.tabs.ungroup(tabId);
      }
      await chromeApi.storage.local.set({ [pauseKey]: [...paused] });
    });
  }

  function remove(tabId: number) {
    if (tasks.delete(tabId)) void serialize(persistTasks).catch(() => {});
    grants.delete(tabId);
    tabEpochs.delete(tabId);
    documentEpochs.delete(tabId);
    if (paused.delete(tabId)) void serialize(() => chromeApi.storage.local.set({ [pauseKey]: [...paused] })).catch(() => {});
  }

  function replace(added: number, removed: number) {
    invalidate(removed);
    invalidate(added);
    const task = tasks.get(removed);
    if (task) {
      tasks.delete(removed);
      tasks.set(added, { ...task, retired: true });
      void serialize(persistTasks).catch(() => {});
    }
    if (paused.delete(removed)) {
      paused.add(added);
      void serialize(() => chromeApi.storage.local.set({ [pauseKey]: [...paused] })).catch(() => {});
    }
  }

  function invalidate(tabId: number) {
    grants.delete(tabId);
    tabEpochs.set(tabId, ++revision);
  }

  function observeDocument(tabId: number) {
    documentEpochs.set(tabId, ++revision);
  }

  function capture(tabId: number) {
    return { tabRevision: tabEpochs.get(tabId) ?? 0, documentRevision: documentEpochs.get(tabId) ?? 0 };
  }

  function epochIsCurrent(tabId: number, epoch: ReturnType<typeof capture>) {
    const current = capture(tabId);
    return current.tabRevision === epoch.tabRevision && current.documentRevision === epoch.documentRevision;
  }

  async function sharedDocument(tabId: number, epoch: ReturnType<typeof capture>) {
    await ready;
    if (!epochIsCurrent(tabId, epoch)) throw new Error('Chrome tab access was revoked.');
    const tab = await chromeApi.tabs.get(tabId);
    const found = await entry(tab);
    if (!found || !epochIsCurrent(tabId, epoch)) throw new Error('Chrome tab is no longer shared.');
    return found;
  }

  function detach(tabId: number) {
    const task = tasks.get(tabId);
    if (task) task.retired = true;
    invalidate(tabId);
  }

  function changeMode(value: ChromeAccessMode) {
    return serialize(async () => {
      if (mode === value) return;
      for (const tabId of grants.keys()) invalidate(tabId);
      await chromeApi.storage.local.set({ [modeKey]: value });
      mode = value;
    });
  }

  function release(run: string) {
    for (const [id, task] of tasks) {
      if (task.run !== run) continue;
      task.retired = true;
      invalidate(id);
    }
  }

  function releaseAll() {
    for (const [id, task] of tasks) {
      task.retired = true;
      invalidate(id);
    }
  }

  async function open(url: string, run: string, signal: AbortSignal, onDispatch: () => void): Promise<ChromeDocument> {
    await ready;
    const window = await chromeApi.windows.getLastFocused();
    if (window.id === undefined || window.incognito || window.type !== 'normal') throw new Error('No normal Chrome window is available.');
    signal.throwIfAborted();
    onDispatch();
    // Record the task's ownership before navigating a new tab to a shareable URL.
    const tab = await chromeApi.tabs.create({ url: 'about:blank', active: true, windowId: window.id });
    if (tab.id === undefined) throw new Error('Chrome did not return a task tab.');
    const tabId = tab.id;
    tasks.set(tabId, { run, windowId: window.id, retired: signal.aborted });
    await serialize(persistTasks);
    signal.throwIfAborted();
    try {
      await chromeApi.tabs.update(tabId, { url });
      signal.throwIfAborted();
      return await new Promise<ChromeDocument>((resolve, reject) => {
        let generation = 0;
        const finish = (callback: () => void) => {
          generation++;
          signal.removeEventListener('abort', failed);
          chromeApi.tabs.onUpdated.removeListener(updated);
          chromeApi.tabs.onRemoved.removeListener(removed);
          callback();
        };
        const failed = () => finish(() => reject(new Error('The Chrome task tab is still loading or was closed.')));
        const observe = async (snapshot: ChromeTab) => {
          const sequence = ++generation;
          if (snapshot.status !== 'complete') return;
          const found = await entry(snapshot);
          if (found && sequence === generation && !signal.aborted) finish(() => resolve(found.page));
        };
        const updated = (id: number, _change: unknown, current: ChromeTab) => {
          if (id === tabId) void observe(current).catch(failed);
        };
        const removed = (id: number) => { if (id === tabId) failed(); };
        signal.addEventListener('abort', failed, { once: true });
        chromeApi.tabs.onUpdated.addListener(updated);
        chromeApi.tabs.onRemoved.addListener(removed);
        void chromeApi.tabs.get(tabId).then(current => observe(current), failed).catch(failed);
      });
    } catch (error) {
      release(run);
      throw error;
    }
  }

  return { ready, pages, requirePage, resume, pause, remove, replace, invalidate, detach, changeMode, release, releaseAll, open,
    capture, epochIsCurrent, sharedDocument, observeDocument,
    async listAccessibleTabs() { await ready; return (await chromeApi.tabs.query({})).filter(eligible); },
    get discoveryRevision() { return revision; },
    isDenied: (tabId: number) => paused.has(tabId),
    async state(tabId?: number) {
      await ready;
      const tab = tabId !== undefined ? await chromeApi.tabs.get(tabId).catch(() => undefined) : undefined;
      return { accessMode: mode, shared: !!tab && permitted(tab), paused: tabId !== undefined && paused.has(tabId) };
    },
  };
}
