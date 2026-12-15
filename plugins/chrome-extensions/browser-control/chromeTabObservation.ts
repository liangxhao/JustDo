import { chromeApi, type ChromeTab } from './chromeApi.js';
import { chromeOpenedTabLimit, chromeOpenedTabs } from './contract.js';

const openingWait = 300;
const commitWait = 800;

export function observeTabOpenings(openerTabId: number, signal: AbortSignal) {
  const children = new Map<number, ChromeTab | undefined>();
  let changed: (() => void) | undefined;

  const created = (tab: ChromeTab) => {
    if (tab.id === undefined || tab.openerTabId !== openerTabId || tab.incognito || children.size >= chromeOpenedTabLimit) return;
    children.set(tab.id, tab);
    changed?.();
  };
  const updated = (id: number, _change: unknown, tab: ChromeTab) => {
    if (!children.has(id)) return;
    children.set(id, tab);
    changed?.();
  };
  const removed = (id: number) => {
    if (!children.has(id)) return;
    children.set(id, undefined);
    changed?.();
  };

  chromeApi.tabs.onCreated.addListener(created);
  chromeApi.tabs.onUpdated.addListener(updated);
  chromeApi.tabs.onRemoved.addListener(removed);

  function waitFor(ready: () => boolean, timeout: number) {
    if (ready() || signal.aborted) return Promise.resolve();
    return new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        changed = undefined;
        resolve();
      };
      const timer = setTimeout(finish, timeout);
      changed = () => { if (ready()) finish(); };
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  return {
    async read() {
      await waitFor(() => children.size > 0, openingWait);
      await waitFor(() => [...children.values()].every(tab => !tab || (!tab.pendingUrl && tab.url && tab.url !== 'about:blank')), commitWait);
      signal.throwIfAborted();
      return chromeOpenedTabs([...children.values()].map(tab => tab && !tab.pendingUrl ? tab : {}));
    },
    dispose() {
      chromeApi.tabs.onCreated.removeListener(created);
      chromeApi.tabs.onUpdated.removeListener(updated);
      chromeApi.tabs.onRemoved.removeListener(removed);
    },
  };
}
