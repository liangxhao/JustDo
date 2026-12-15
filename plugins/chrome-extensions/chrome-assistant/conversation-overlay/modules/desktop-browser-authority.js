import { browserPageUrl } from './sidepanel-browser-background.js';
import {
  BROWSER_ACTION_REQUEST,
  BROWSER_CLAIM_REQUEST,
  BROWSER_RELEASE_REQUEST,
} from './sidepanel-browser-client.js';

const failure = (error, code) => ({ ok: false, error, ...(code ? { code } : {}) });

function locator(tab, requireActive = false) {
  return { tabId: tab.id, windowId: tab.windowId, requireActive };
}

async function selectSharedTab(chromeApi, policy, assertCurrent) {
  const tabs = (await policy.listAccessibleTabs()).filter(tab => !tab.pendingUrl && browserPageUrl(tab.url));
  assertCurrent();
  if (!tabs.length) return { error: 'Share an eligible Chrome tab to use the current page.' };
  const multiple = tabs.length > 1;
  let tab = tabs[0];
  if (multiple) {
    const revision = policy.discoveryRevision;
    const [active] = await chromeApi.tabs.query({ active: true, lastFocusedWindow: true });
    assertCurrent();
    tab = revision === policy.discoveryRevision ? tabs.find(candidate => candidate.id === active?.id) : undefined;
  }
  if (!tab)
    return { error: 'Select the shared Chrome tab you want the assistant to use.' };
  return { locator: { ...locator(tab, multiple), epoch: policy.capture(tab.id) } };
}

function waitForTaskTab(tabs, tabId, signal, assertCurrent) {
  assertCurrent();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (complete, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      tabs.onUpdated.removeListener(onUpdated);
      tabs.onRemoved.removeListener(onRemoved);
      complete(value);
    };
    const fail = error => finish(reject, error);
    const check = tab => {
      if (settled || tab.pendingUrl || !browserPageUrl(tab.url)) return;
      try {
        assertCurrent();
        finish(resolve, locator(tab));
      } catch (error) {
        fail(error);
      }
    };
    const onUpdated = (id, _changes, tab) => { if (id === tabId) check(tab); };
    const onRemoved = id => {
      if (id === tabId) fail(new Error('The Chrome task tab was closed.'));
    };
    const onAbort = () => fail(new Error('The Chrome extension disconnected or the action was cancelled.'));
    const timer = setTimeout(() => fail(new Error(
      'Chrome opened the task tab but the document is still loading. Check the tab before opening it again.',
    )), 10_000);
    tabs.onUpdated.addListener(onUpdated);
    tabs.onRemoved.addListener(onRemoved);
    signal.addEventListener('abort', onAbort, { once: true });
    // The page may have committed before the creation handoff.
    void tabs.get(tabId).then(check, fail);
  });
}

async function createTaskTab(chromeApi, policy, owner, url, signal, isCurrent, assertCurrent) {
  if (!owner?.isCurrent()) throw new Error('The Chrome extension disconnected.');
  let tabId;
  try {
    await policy.createTab({ url }, {
      attachDebugger: owner.attach,
      handoff: tab => { tabId = tab.tabId; },
      isCurrent: () => isCurrent() && owner.isCurrent(),
    });
  } catch {
    throw new Error('Chrome could not confirm opening the task tab. Check Chrome before opening it again.');
  }
  return waitForTaskTab(chromeApi.tabs, tabId, signal, assertCurrent);
}

export function createDesktopBrowserAuthority({
  chromeApi = chrome, broker, policy, getRelayGeneration, getRelayOwner,
}) {
  const grants = new Map();
  let relayGeneration;
  return {
    clear: () => grants.clear(),
    async request({ method, params }, signal) {
      const generation = getRelayGeneration();
      if (relayGeneration !== generation) {
        grants.clear();
        relayGeneration = generation;
      }
      if (!generation) return failure('Reconnect the Chrome extension to continue.', 'connection-unavailable');
      const { threadId, grant: id, command } = params ?? {};
      if (typeof threadId !== 'string' || !threadId || threadId.length > 512)
        return failure('Invalid Chrome conversation identity.');
      const isConnected = () => !signal.aborted && generation === getRelayGeneration();
      const assertConnected = () => {
        if (!isConnected())
          throw new Error('The Chrome extension disconnected or the action was cancelled.');
      };
      try {
        assertConnected();
        if (method === BROWSER_CLAIM_REQUEST) {
          // Selection is read-only. A future open can create its own task tab even
          // when the user has not shared an existing tab.
          const selected = await selectSharedTab(chromeApi, policy, assertConnected);
          const grantId = crypto.randomUUID();
          grants.set(grantId, { threadId, selected, targets: new Map(), targetId: undefined, busy: false });
          return { ok: true, grant: grantId };
        }
        const entry = grants.get(id);
        if (!entry || entry.threadId !== threadId) return failure('The Chrome tab grant is unavailable.');
        if (method === BROWSER_RELEASE_REQUEST) {
          grants.delete(id);
          return { ok: true, result: { released: true } };
        }
        if (method !== BROWSER_ACTION_REQUEST || entry.busy)
          return failure('Another Chrome request is active for this page.');
        entry.busy = true;
        const isCurrent = () => isConnected() && grants.get(id) === entry;
        const assertCurrent = () => {
          assertConnected();
          if (grants.get(id) !== entry) throw new Error('The Chrome tab grant was released.');
        };
        const reserve = async (selected, taskTab = false) => {
          const targetId = crypto.randomUUID();
          const document = await broker.reserve({ ...selected, targetId }, assertCurrent);
          assertCurrent();
          const target = { document, taskTab };
          entry.targets.set(targetId, target);
          entry.targetId = targetId;
          return target;
        };
        const execute = async (target, command) => {
          if (target.taskTab && ['tabs', 'snapshot', 'text', 'screenshot'].includes(command?.action)) {
            // Only a task-created tab can follow a navigation. Preserve the original
            // sharing and tab revisions, and give the new document fresh refs.
            const { tabId, windowId, targetId, epoch } = target.document;
            const { documentRevision } = policy.capture(tabId);
            if (documentRevision !== epoch.documentRevision) {
              target.document = await broker.reserve({
                tabId, windowId, targetId, epoch: { ...epoch, documentRevision },
              }, assertCurrent);
            }
          }
          return broker.execute(target.document, command, assertCurrent);
        };
        try {
          if (command?.headless === true || (command?.browser !== undefined && command.browser !== 'chrome'))
            return failure('The shared Chrome page requires the foreground Chrome browser.');
          if (command?.action === 'open') {
            const url = browserPageUrl(command.url ?? command.targetUrl);
            if (!url) return failure('Opening a Chrome tab requires an HTTP(S) URL.');
            const tab = await createTaskTab(chromeApi, policy, getRelayOwner(), url.href, signal, isCurrent, assertCurrent);
            try {
              const target = await reserve(tab, true);
              const result = await broker.execute(target.document, { action: 'tabs' }, assertCurrent);
              if (result.ok) return { ok: true, result: { ok: true, ...result.result.tabs[0] } };
            } catch {
              assertCurrent();
            }
            return failure('Chrome opened the task tab but could not inspect it. Check the tab before opening it again.');
          }
          if (command?.action === 'status') {
            assertCurrent();
            return { ok: true, result: {
              enabled: true, running: true, browser: 'chrome', connection: 'extension', viewportScreenshot: true,
            } };
          }
          if (command?.action === 'tabs') {
            if (!entry.targetId && entry.selected.locator) await reserve(entry.selected.locator);
            const tabs = [];
            for (const target of entry.targets.values()) {
              try {
                const result = await execute(target, { action: 'tabs' });
                if (result.ok) tabs.push(...result.result.tabs);
              } catch {
                assertCurrent();
              }
            }
            return { ok: true, result: { ok: true, tabs, tabCount: tabs.length } };
          }
          const askedTarget = command?.action === 'act' ? command.request?.targetId : command?.targetId;
          const targetId = askedTarget ?? entry.targetId;
          const target = targetId !== undefined
            ? entry.targets.get(targetId)
            : entry.selected.locator && await reserve(entry.selected.locator);
          if (!target) {
            return targetId === undefined
              ? failure(entry.selected.error, 'target-unavailable')
              : failure('Choose a Chrome tab from this task.');
          }
          return await execute(target, command);
        } finally {
          entry.busy = false;
        }
      } catch (error) {
        return failure(error.message);
      }
    },
  };
}
