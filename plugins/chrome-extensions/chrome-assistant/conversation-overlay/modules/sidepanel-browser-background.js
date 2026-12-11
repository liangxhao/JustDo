import { BROWSER_ACTION_PORT, CHROME_ACTION_UNCONFIRMED } from './sidepanel-browser-client.js';
import { GLOBAL_SIDE_PANEL_PATH, tabIdFromSidePanelUrl } from './tab-side-panel.js';

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const errorResult = error => ({ ok: false, error });
const validId = value => Number.isSafeInteger(value) && value >= 0;
const TARGET_ID = 'chrome-page';

function needsScriptHostPermission(error) {
  return typeof error?.message === 'string' &&
    /(?:Extension manifest must request permission to access this host\.|^Missing host permission for the tab\.?)$/u
      .test(error.message);
}

export function browserPageUrl(value) {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password)
      return url;
  } catch {
    // The page may be closing or a destination may be malformed.
  }
  return undefined;
}

function readCommand(raw, origin, targetId) {
  if (!record(raw)) return undefined;
  if (raw.headless === true || (raw.browser !== undefined && raw.browser !== 'chrome'))
    return { error: 'The shared Chrome page requires the foreground Chrome browser.' };
  const { action } = raw;
  if (raw.targetId !== undefined && raw.targetId !== targetId) return undefined;
  if (action === 'status' || action === 'tabs') return { action };
  if (action === 'text' || action === 'snapshot') {
    if (raw.frame) return { error: 'Chrome extension reads are limited to the main frame.' };
    return {
      action,
      ...(typeof raw.selector === 'string' && { selector: raw.selector.trim() }),
      ...(Number.isInteger(raw.maxChars) && { maxChars: Math.max(0, raw.maxChars) }),
    };
  }
  if (action === 'open' || action === 'navigate') {
    const url = browserPageUrl(raw.url ?? raw.targetUrl);
    if (url?.origin === origin) return { action: 'navigate', url: url.href };
  }
  if (action !== 'act' || !record(raw.request)) return undefined;
  const { kind, ref, text, button, doubleClick, modifiers, submit, slowly } = raw.request;
  if (raw.request.targetId !== undefined && raw.request.targetId !== targetId) return undefined;
  if (typeof ref !== 'string' || !/^e[1-9][0-9]{0,2}$/u.test(ref)) return undefined;
  if (kind === 'click') {
    if (doubleClick || (button !== undefined && button !== 'left') || modifiers?.length)
      return { error: 'Use a regular left click on an element from the current Chrome snapshot.' };
    return { action, kind, ref };
  }
  if (kind === 'type' && typeof text === 'string' && text.length <= 4_096) {
    if (submit || slowly)
      return { error: 'Type the text first, then click the submit control in a separate Chrome action.' };
    return { action, kind, ref, text };
  }
  return undefined;
}

// Runs in Chrome's isolated extension world. The page never receives tool code or ref state.
function executePageAction(grant, command) {
  const clean = (value, limit) => (value || '').replace(/\s+/gu, ' ').trim().slice(0, limit);
  const exposed = element => element.isConnected && element.getClientRects().length > 0 &&
    !element.matches(':disabled,[aria-hidden="true"]');
  const tab = { title: clean(document.title, 240), url: location.href };
  let root = document.body;
  if (command.selector) {
    try {
      root = document.querySelector(command.selector);
    } catch {
      return { error: 'Invalid Chrome page selector.' };
    }
    if (!root) return { error: 'No element matches the Chrome page selector.' };
  }
  if (command.action === 'text') {
    const limit = Math.min(command.maxChars ?? 24_000, 24_000);
    const text = clean(root?.innerText, limit + 1);
    return { ...tab, text: text.slice(0, limit), truncated: text.length > limit };
  }
  if (command.action === 'navigate') {
    if (new URL(command.url).origin !== location.origin)
      return { error: 'Chrome navigation requires the same site as the shared page.' };
    if (command.url === location.href) return { ...tab, alreadyOpen: true };
    location.assign(command.url);
    return { requestedUrl: command.url, navigationRequested: true };
  }
  // A new snapshot replaces the last set of refs. A different document has a new isolated world.
  const stateKey = Symbol.for('side-panel-browser-references');
  const grants = (globalThis[stateKey] ??= new Map());
  if (command.action === 'snapshot') {
    const refs = new Map();
    const controls = 'a[href],button,input:not([type="hidden"]),textarea,select,summary,[role="button"],[contenteditable="true"]';
    const scope = root ?? document;
    const matches = scope.querySelectorAll(controls);
    const elements = root?.matches(controls) ? [root, ...matches] : matches;
    const limit = command.maxChars ?? 50_000;
    let snapshot = '';
    let truncated = false;
    for (const element of elements) {
      if (!exposed(element)) continue;
      const ref = `e${refs.size + 1}`;
      const label = element.getAttribute('aria-label') || element.labels?.[0]?.textContent ||
        element.getAttribute('placeholder') || element.innerText || element.getAttribute('title');
      const role = element.getAttribute('role') || element.tagName.toLowerCase();
      const type = element instanceof HTMLInputElement ? ` (${element.type})` : '';
      const line = `${snapshot ? '\n' : ''}[ref=${ref}] ${role}${type}${label ? ` ${clean(label, 200)}` : ''}`;
      if (refs.size >= 150 || snapshot.length + line.length > limit) {
        truncated = true;
        break;
      }
      refs.set(ref, new WeakRef(element));
      snapshot += line;
    }
    grants.delete(grant);
    grants.set(grant, refs);
    if (grants.size > 32) grants.delete(grants.keys().next().value);
    return { ...tab, snapshot, truncated };
  }
  const element = grants.get(grant)?.get(command.ref)?.deref();
  if (!element || !exposed(element)) return { error: 'Inspect the current page before using a reference.' };
  if (command.kind === 'click') {
    if (typeof element.click !== 'function') return { error: 'This Chrome element cannot be clicked.' };
    element.click();
    return { clicked: true };
  }
  const editableInput = element instanceof HTMLInputElement &&
    ['text', 'search', 'email', 'tel', 'url', 'number'].includes(element.type);
  if (!(editableInput || element instanceof HTMLTextAreaElement) || element.readOnly)
    return { error: 'This Chrome reference is not an editable text field.' };
  element.focus();
  const prototype = editableInput ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, command.text);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
  return { typed: true };
}

export function createBrowserActionBroker({
  chromeApi = chrome, accessReady, policy, requireAutomationAllowed, desktopDocuments,
}) {
  const activeTabs = new Set();
  const relayDocuments = new WeakMap();
  const assertGrant = (grant, assertCurrent) => {
    assertCurrent();
    if (grant.sidePanel) {
      // A live panel only authorizes its current document. Relay enablement and
      // group membership govern desktop discovery, while a tab pause still applies.
      const current = policy.capture(grant.tabId);
      if (policy.isDenied(grant.tabId) || current.tabRevision !== grant.epoch.tabRevision ||
          current.documentRevision !== grant.epoch.documentRevision)
        throw new Error('Chrome page access was paused or the document changed.');
    }
    if ((!grant.sidePanel || grant.relayUrl) && !policy.epochIsCurrent(grant.tabId, grant.epoch)) {
      throw new Error('Chrome page access was revoked or the document changed.');
    }
  };
  const readTab = grant => grant.sidePanel && !grant.relayUrl
    ? chromeApi.tabs.get(grant.tabId)
    : policy.requireTab(grant.tabId, grant.epoch);
  const tabMatchesGrant = (tab, grant) => !tab.pendingUrl && !tab.incognito && !tab.discarded &&
    tab.windowId === grant.windowId && (!grant.requireActive || tab.active);
  const hasGrantedPage = (tab, grant) => {
    const url = browserPageUrl(tab.url);
    return tabMatchesGrant(tab, grant) && url?.origin === grant.origin &&
      (!grant.relayUrl || relayDocuments.has(grant) || url.href === grant.relayUrl);
  };
  const getRelayDocument = async (grant, assertCurrent) => {
    const existing = relayDocuments.get(grant);
    if (existing) return existing;
    const assertRelayGrant = () => assertGrant(grant, assertCurrent);
    assertRelayGrant();
    const relayDocument = await desktopDocuments.reserve(grant.tabId, grant.epoch, assertRelayGrant);
    assertRelayGrant();
    if (relayDocument.url !== grant.relayUrl)
      throw new Error('The Chrome page changed while reserving access.');
    relayDocuments.set(grant, relayDocument);
    return relayDocument;
  };
  return {
    async reserve({
      tabId, windowId, targetId = TARGET_ID, requireActive = false, sidePanel = false, epoch: capturedEpoch,
    }, assertCurrent) {
      await accessReady;
      assertCurrent();
      if (sidePanel) await requireAutomationAllowed?.();
      const epoch = capturedEpoch ?? policy.capture(tabId);
      const grant = { id: crypto.randomUUID(), tabId, windowId, targetId, epoch, requireActive, sidePanel };
      assertGrant(grant, assertCurrent);
      const tab = await readTab(grant);
      const url = browserPageUrl(tab.url);
      if (!url || !tabMatchesGrant(tab, grant))
        throw new Error('There is no eligible Chrome page in this window.');
      assertGrant(grant, assertCurrent);
      const relayGrant = { ...grant, origin: url.origin, relayUrl: url.href };
      if (!sidePanel) {
        await getRelayDocument(relayGrant, assertCurrent);
        return relayGrant;
      }
      let document;
      try {
        [document] = await chromeApi.scripting.executeScript({
          target: { tabId }, injectImmediately: true, func: () => location.href,
        });
      } catch (error) {
        // Only the read-only reservation can switch transports. The relay owner
        // independently requires the same tab to already be shared in Tab Access.
        if (!desktopDocuments || !needsScriptHostPermission(error)) throw error;
        assertGrant(relayGrant, assertCurrent);
        const sharedTab = await readTab(relayGrant);
        assertGrant(relayGrant, assertCurrent);
        if (!tabMatchesGrant(sharedTab, relayGrant) || browserPageUrl(sharedTab.url)?.href !== relayGrant.relayUrl)
          throw new Error('The Chrome page changed while reserving access.');
        // Side-panel chat can proceed without attaching a debugger. A real
        // browser action attaches only after rechecking this original grant.
        return relayGrant;
      }
      assertGrant(grant, assertCurrent);
      if (!document?.documentId || document.result !== url.href)
        throw new Error('The Chrome page changed while reserving access.');
      return { ...grant, origin: url.origin, documentId: document.documentId };
    },
    async execute(grant, raw, assertCurrent) {
      const command = readCommand(raw, grant.origin, grant.targetId);
      if (!command)
        return errorResult('This Chrome action is unavailable. Use status, tabs, text, snapshot, click, type or same-site navigation.');
      if (command.error) return errorResult(command.error);
      assertGrant(grant, assertCurrent);
      const tab = await readTab(grant);
      assertGrant(grant, assertCurrent);
      if (!hasGrantedPage(tab, grant))
        return errorResult('The shared Chrome page is no longer available.');
      if (command.action === 'status' || command.action === 'tabs') {
        const target = { targetId: grant.targetId, title: tab.title, url: tab.url };
        return { ok: true, result: command.action === 'tabs'
          ? { tabs: [target] }
          : { enabled: true, running: true, browser: 'chrome', url: tab.url } };
      }
      if (activeTabs.has(grant.tabId))
        return errorResult('Another Chrome action is still running on this page.');
      activeTabs.add(grant.tabId);
      const mutation = command.action === 'act' || command.action === 'navigate';
      const assertOperation = () => assertGrant(grant, assertCurrent);
      const assertResult = mutation ? assertCurrent : assertOperation;
      let dispatched = false;
      const onDispatch = () => { dispatched = true; };
      try {
        let result;
        if (grant.relayUrl) {
          const relayDocument = await getRelayDocument(grant, assertCurrent);
          const beforeDispatch = grant.sidePanel ? async () => {
            // Debugger attachment and frame checks can outlive the current tab selection.
            const currentTab = await chromeApi.tabs.get(grant.tabId);
            assertOperation();
            if (!hasGrantedPage(currentTab, grant))
              throw new Error('The shared Chrome page is no longer available.');
          } : undefined;
          result = await relayDocument.execute(executePageAction, grant.id, command, {
            assertOperationCurrent: assertOperation, assertResultCurrent: assertResult, beforeDispatch, onDispatch,
          });
        } else {
          onDispatch();
          const [execution] = await chromeApi.scripting.executeScript({
            target: { tabId: grant.tabId, documentIds: [grant.documentId] },
            injectImmediately: true,
            func: executePageAction,
            args: [grant.id, command],
          });
          if (execution?.documentId === grant.documentId) result = execution.result;
        }
        assertResult();
        if (!record(result))
          throw new Error('The shared Chrome document is no longer available.');
        if (typeof result.error === 'string') return errorResult(result.error);
        return { ok: true, result: { ...result, targetId: grant.targetId } };
      } catch (error) {
        if (mutation && dispatched) return errorResult(CHROME_ACTION_UNCONFIRMED);
        throw error;
      } finally {
        activeTabs.delete(grant.tabId);
      }
    },
  };
}

export function registerSidePanelBrowser({ chromeApi = chrome, broker }) {
  chromeApi.runtime.onConnect.addListener(port => {
    if (port.name !== BROWSER_ACTION_PORT) return;
    const sender = port.sender;
    const boundTabId = tabIdFromSidePanelUrl(sender?.url, chromeApi);
    const globalPanel = sender?.url === chromeApi.runtime.getURL(GLOBAL_SIDE_PANEL_PATH);
    const extensionOrigin = chromeApi.runtime.getURL('').replace(/\/$/u, '');
    if (sender?.id !== chromeApi.runtime.id || sender.tab ||
        (sender.origin && sender.origin !== extensionOrigin) ||
        (!globalPanel && boundTabId === null)) {
      port.disconnect();
      return;
    }
    let closed = false;
    let grant;
    let panelDocumentId;
    let busy;
    port.onDisconnect.addListener(() => { closed = true; });
    const readPanel = async () => {
      // Chrome does not always put a side panel's documentId in Port.sender.
      // Without it, the exact extension URL must identify one live context.
      const contexts = await chromeApi.runtime.getContexts({
        documentUrls: [sender.url],
        ...(sender.documentId ? { documentIds: [sender.documentId] } : {}),
      });
      const panel = contexts.length === 1 ? contexts[0] : undefined;
      if (panel?.contextType !== 'SIDE_PANEL' || !panel.documentId ||
          (sender.documentId && panel.documentId !== sender.documentId) ||
          (panelDocumentId && panel.documentId !== panelDocumentId))
        throw new Error('The Chrome side panel is unavailable.');
      return panel;
    };
    const handle = async (message, current) => {
      const assertCurrent = () => {
        if (closed || !current.active) throw new Error('Chrome page request was cancelled.');
      };
      if (message.type === 'reserve') {
        const { tabId, windowId } = message;
        if (grant || !validId(tabId) || !validId(windowId) || (!globalPanel && boundTabId !== tabId))
          return errorResult('Invalid Chrome page reservation.');
        assertCurrent();
        const panel = await readPanel();
        if ((validId(panel.windowId) && panel.windowId !== windowId) ||
            (validId(panel.tabId) && panel.tabId !== tabId))
          return errorResult('The Chrome side panel is unavailable.');
        panelDocumentId = panel.documentId;
        grant = await broker.reserve({ tabId, windowId, requireActive: globalPanel, sidePanel: true }, assertCurrent);
        return { ok: true, grant: grant.id };
      }
      if (message.type !== 'action' || !grant || message.grant !== grant.id)
        return errorResult('Chrome page access is unavailable for this turn.');
      await readPanel();
      return broker.execute(grant, message.command, assertCurrent);
    };
    port.onMessage.addListener(message => {
      if (typeof message?.id !== 'string' || message.id.length > 64) return;
      if (message.type === 'cancel') {
        if (busy?.id === message.id) busy.active = false;
        return;
      }
      if (closed) return;
      if (busy) {
        port.postMessage({ id: message.id, response: errorResult('Another Chrome page request is active.') });
        return;
      }
      const current = { id: message.id, active: true };
      busy = current;
      void handle(message, current).catch(error => errorResult(error.message)).then(response => {
        busy = undefined;
        if (!closed && current.active) port.postMessage({ id: message.id, response });
      }).catch(() => { closed = true; });
    });
  });
}
