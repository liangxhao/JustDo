import { initializeChromeAssistant } from './chromeAssistant.js';
import { createSidePanelDocumentAccess } from './sidePanelDocuments.js';
import { chromeApi } from './chromeApi.js';
import { withChromeDocument } from './chromeDocument.js';
import {
  chromeAddress, chromeFrameLimit, chromeMessageLimit, chromeOperationTimeout,
  chromeProtocol, chromeSocketPath,
  type ChromeClientMessage, type ChromeDocument, type ChromeHostMessage, type ChromeReply, type ChromeRequest,
} from './contract.js';
import { createTabAccess } from './tabAccess.js';

declare const __CHROME_NATIVE_HOST__: string;

interface Connection {
  socket: WebSocket;
  connected: boolean;
  busy?: { abort: AbortController; run?: string };
}

type PairingSource = 'automatic' | 'manual';
type BootstrapState = 'waiting' | 'retrying' | 'manual_required' | 'ready';
type BootstrapResult = BootstrapState | 'paired' | 'existing' | 'disabled' | 'superseded';
type Pairing = { port: number; code: string };

const access = createTabAccess();
const automaticKey = 'browserControlAutomatic';
const discoveryKey = 'browserControlLocalDiscovery';
const retryAlarm = 'browser-control-reconnect';
const retryDelays = [0.5, 1, 2, 4, 8];
let connection: Connection | undefined;
let activePage: ChromeDocument | undefined;
let refreshRevision = 0;
let lastPublished = '';
let automatic = false;
let connectionRevision = 0;
let pairedBy: PairingSource | undefined;
let bootstrapState: BootstrapState = 'waiting';
let discovery: Promise<BootstrapResult> | undefined;
let attempts = 0;
let lastDiscovery = 0;
let nativeHostSeen = false;

const isPaired = () => !!connection?.connected;
const relayIdentity = () => connection?.connected ? connection.socket : undefined;
const assistant = initializeChromeAssistant({
  ...createSidePanelDocumentAccess(access, relayIdentity), isConnected: isPaired, relayIdentity,
});

function send(socket: WebSocket, message: ChromeClientMessage) {
  const encoded = JSON.stringify(message);
  const limit = message.type === 'reply' && 'image' in message ? chromeFrameLimit : chromeMessageLimit;
  if (socket.readyState === WebSocket.OPEN && new TextEncoder().encode(encoded).length <= limit) socket.send(encoded);
}

async function refresh() {
  const owner = connection;
  if (!owner?.connected) return;
  const generation = ++refreshRevision;
  const state = await access.pages();
  if (connection !== owner || generation !== refreshRevision) return;
  activePage = state.pages.find(page => page.grant === state.active);
  const next = JSON.stringify(state);
  if (next === lastPublished) return;
  lastPublished = next;
  send(owner.socket, { type: 'pages', ...state });
}

function refreshSoon() { void refresh().catch(() => {}); }

async function handle(owner: Connection, command: ChromeRequest): Promise<ChromeReply> {
  const { id } = command;
  const fail = (failure: 'stale' | 'unknown'): ChromeReply => ({ type: 'reply', id, failure });
  if (connection !== owner || owner.busy) return fail('stale');
  const abort = new AbortController();
  const expires = command.type === 'page' ? command.task?.expires :
    command.type === 'focus' ? Date.now() + 5_000 : command.expires;
  if (!Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now() + chromeOperationTimeout + 1000) return fail('stale');
  const timeout = setTimeout(() => abort.abort(), expires - Date.now());
  owner.busy = { abort, run: command.run };
  let dispatched = false;
  const markDispatch = () => { dispatched = true; };
  const assertSocket = () => {
    abort.signal.throwIfAborted();
    if (connection !== owner || !owner.connected) throw new Error('Browser connection was replaced');
  };
  try {
    if (command.type === 'tabs') {
      if (!Array.isArray(command.candidates) || command.candidates.length > 32) return fail('stale');
      const { pages, active } = await access.pages();
      assertSocket();
      const grants = pages.filter(page => (page.taskRun === undefined || page.taskRun === command.run) &&
        command.candidates.some(candidate => candidate.grant === page.grant && candidate.document === page.document &&
          (!candidate.requireActive || active === page.grant)));
      return { type: 'reply', id, result: JSON.stringify(grants.map(page => page.grant)) };
    }
    if (command.type === 'open') {
      const url = chromeAddress(command.url);
      if (!url || typeof command.run !== 'string' || !command.run || command.run.length > 144) return fail('stale');
      const page = await access.open(url, command.run, abort.signal, markDispatch);
      assertSocket();
      await refresh();
      return { type: 'reply', id, result: JSON.stringify({ targetId: page.grant, title: page.title, url: page.url }) };
    }
    const { target } = command;
    if (!target || (target.taskRun !== undefined && target.taskRun !== command.run)) return fail('stale');
    const check = async () => {
      assertSocket();
      const entry = await access.requirePage(target);
      assertSocket();
      if ('requireActive' in command && command.requireActive && !entry.tab.active)
        throw new Error('The selected shared Chrome tab is no longer active.');
      return entry;
    };
    const { tab } = await check();
    if (command.type === 'focus') {
      markDispatch();
      await chromeApi.tabs.update(tab.id, { active: true });
      await check();
      await chromeApi.windows.update(tab.windowId, { focused: true });
      return { type: 'reply', id, result: 'Chrome tab focused.' };
    }
    if (command.type === 'screenshot') {
      if (command.format !== 'png' && command.format !== 'jpeg') return fail('stale');
      const image = await withChromeDocument(tab.id, target, check,
        () => { void access.pause(tab.id, false).then(refreshSoon, refreshSoon); },
        document => document.screenshot(command.format));
      return { type: 'reply', id, result: 'Captured Chrome viewport.', image };
    }
    const { task } = command;
    if (!task || task.url !== target.url || task.testing) return fail('stale');
    if (task.request.action === 'navigate') {
      const destination = chromeAddress(task.request.url);
      if (!destination || new URL(destination).origin !== new URL(target.url).origin) return fail('stale');
      if (!task.approved) return { type: 'reply', id, result: 'ready' };
      await check();
      markDispatch();
      await chromeApi.tabs.update(tab.id, { url: destination });
      return { type: 'reply', id, result: 'Navigation requested. Request a new snapshot after the page loads.' };
    }
    const result = await withChromeDocument(tab.id, target, check,
      () => { void access.pause(tab.id, false).then(refreshSoon, refreshSoon); }, document => {
        if (task.approved && task.request.action === 'click') return document.click(task, markDispatch, abort.signal);
        const write = task.approved && !['snapshot', 'text', 'wait'].includes(task.request.action);
        return document.evaluate(task, write ? markDispatch : undefined);
      });
    if (!dispatched) await check();
    return result !== null ? { type: 'reply', id, result } : fail(dispatched ? 'unknown' : 'stale');
  } catch {
    return fail(dispatched ? 'unknown' : 'stale');
  } finally {
    owner.busy = undefined;
    clearTimeout(timeout);
  }
}

function scheduleRetry() {
  const delay = retryDelays[Math.max(0, attempts - 1)];
  if (automatic && !connection && pairedBy !== 'manual' && bootstrapState === 'retrying' && nativeHostSeen && delay !== undefined)
    chromeApi.alarms.create(retryAlarm, { delayInMinutes: delay });
}

const storeDiscovery = () => chromeApi.storage.session.set({
  [discoveryKey]: { attempts, lastDiscovery, nativeHostSeen, bootstrapState, pairedBy },
});
const notifyConnection = () => {
  void chromeApi.runtime.sendMessage({ type: 'browser-control:state-changed' }).catch(() => {});
};

function readPairing(input: unknown): Pairing | undefined {
  const match = typeof input === 'string' && /^http:\/\/127\.0\.0\.1:(\d{1,5})\/([a-f0-9]{32})$/.exec(input.trim());
  if (!match) return;
  const port = Number(match[1]);
  return port > 0 && port <= 65535 ? { port, code: match[2] } : undefined;
}

async function connect({ port, code }: Pairing, source: PairingSource, generation: number): Promise<boolean> {
  if (connection || generation !== connectionRevision) return false;
  const socket = new WebSocket('ws://127.0.0.1:' + port + chromeSocketPath);
  const incoming: Connection = { socket, connected: false };
  connection = incoming;
  notifyConnection();
  return await new Promise<boolean>(resolve => {
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const timeout = setTimeout(() => socket.close(), 5000);
    socket.addEventListener('open', () => send(socket, { type: 'pair', code, version: chromeProtocol }), { once: true });
    socket.addEventListener('error', () => socket.close(), { once: true });
    socket.addEventListener('close', event => {
      clearTimeout(timeout);
      clearInterval(heartbeat);
      incoming.busy?.abort.abort();
      if (connection === incoming) {
        connection = undefined;
        activePage = undefined;
        lastPublished = '';
        access.releaseAll();
        if (incoming.connected && event.code === 4001) {
          connectionRevision++;
          discovery = undefined;
          pairedBy = undefined;
          bootstrapState = 'waiting';
          void setAutomatic(false).catch(() => {});
          void storeDiscovery().catch(() => {});
        } else if (incoming.connected && source === 'automatic' && automatic) {
          bootstrapState = 'retrying';
          void storeDiscovery().catch(() => {});
          scheduleRetry();
        }
        assistant.relayChanged();
      }
      resolve(false);
    }, { once: true });
    socket.addEventListener('message', event => {
      let message: ChromeHostMessage;
      try {
        if (typeof event.data !== 'string' || event.data.length > chromeMessageLimit || generation !== connectionRevision) throw new Error();
        message = JSON.parse(event.data) as ChromeHostMessage;
        if (!message || typeof message.type !== 'string') throw new Error();
      } catch {
        socket.close();
        return;
      }
      if (!incoming.connected) {
        if (message.type !== 'paired' || message.version !== chromeProtocol) return socket.close();
        clearTimeout(timeout);
        incoming.connected = true;
        pairedBy = source;
        bootstrapState = 'ready';
        attempts = 0;
        if (source === 'manual') void storeDiscovery().catch(() => {});
        // The WebSocket heartbeat keeps the MV3 worker alive only while paired.
        heartbeat = setInterval(() => send(socket, { type: 'keepalive' }), 20000);
        assistant.relayChanged();
        void chromeApi.alarms.clear(retryAlarm).catch(() => {});
        refreshSoon();
        resolve(true);
        return;
      }
      if (message.type === 'release') {
        if (incoming.busy?.run === message.run) incoming.busy.abort.abort();
        access.release(message.run);
        refreshSoon();
      } else if (message.type === 'page' || message.type === 'focus' || message.type === 'open' ||
          message.type === 'screenshot' || message.type === 'tabs') {
        void handle(incoming, message).then(reply => send(socket, reply), () => socket.close());
      }
    });
  });
}

async function findNativePairing(generation: number): Promise<BootstrapResult> {
  let sawNativeHost = false;
  let state: BootstrapState = 'retrying';
  try {
    const reply = await chromeApi.runtime.sendNativeMessage(__CHROME_NATIVE_HOST__, { type: 'pair', version: chromeProtocol })
      .catch(() => undefined) as { pairing?: unknown; error?: unknown } | undefined;
    if (!automatic || generation !== connectionRevision) return 'superseded';
    sawNativeHost = reply !== undefined;
    const offer = readPairing(reply?.pairing);
    if (offer) {
      const connected = await connect(offer, 'automatic', generation);
      if (generation !== connectionRevision) return 'superseded';
      if (connected) {
        state = 'ready';
        return 'paired';
      }
    } else if (sawNativeHost && reply?.error !== 'unavailable') {
      state = 'manual_required';
    }
    return state;
  } finally {
    if (generation === connectionRevision) {
      bootstrapState = state;
      nativeHostSeen ||= sawNativeHost;
      discovery = undefined;
      notifyConnection();
      await storeDiscovery().catch(() => {});
      if (generation === connectionRevision) scheduleRetry();
    }
  }
}

function discover(restart = false): Promise<BootstrapResult> {
  if (!automatic) return Promise.resolve('disabled');
  if (connection?.connected) return Promise.resolve('existing');
  if (discovery) return discovery;
  if (connection || pairedBy === 'manual') return Promise.resolve('waiting');
  if (restart) attempts = 0;
  else if (bootstrapState === 'manual_required' || attempts > retryDelays.length) return Promise.resolve(bootstrapState);
  attempts++;
  lastDiscovery = Date.now();
  discovery = findNativePairing(connectionRevision);
  notifyConnection();
  return discovery;
}

function disconnect() {
  connectionRevision++;
  discovery = undefined;
  connection?.socket.close();
  connection?.busy?.abort.abort();
  connection = undefined;
  activePage = undefined;
  lastPublished = '';
  access.releaseAll();
}

const initialized = Promise.all([chromeApi.storage.local.get(automaticKey), chromeApi.storage.session.get(discoveryKey)])
  .then(([settings, session]) => {
    automatic = settings[automaticKey] !== false;
    const previous = session[discoveryKey] as Record<string, unknown> | undefined;
    if (typeof previous?.attempts === 'number') attempts = previous.attempts;
    if (typeof previous?.lastDiscovery === 'number') lastDiscovery = previous.lastDiscovery;
    nativeHostSeen = previous?.nativeHostSeen === true;
    if (previous?.pairedBy === 'manual' || previous?.pairedBy === 'automatic') pairedBy = previous.pairedBy;
    if (previous?.bootstrapState === 'manual_required') bootstrapState = 'manual_required';
    else if (pairedBy === 'manual') bootstrapState = 'ready';
    else if (lastDiscovery) bootstrapState = 'retrying';
  });

async function setAutomatic(value: boolean) {
  automatic = value;
  const saved = chromeApi.storage.local.set({ [automaticKey]: value });
  if (!value) await Promise.all([saved, chromeApi.alarms.clear(retryAlarm)]);
  else await saved;
  notifyConnection();
}

interface PopupRequest { action?: string; pairing?: unknown; tabId?: unknown; windowId?: unknown; mode?: unknown }

async function popup(message: PopupRequest) {
  await initialized;
  const tabId = typeof message.tabId === 'number' && Number.isSafeInteger(message.tabId) ? message.tabId : undefined;
  switch (message.action) {
    case 'connect': {
      const offer = readPairing(message.pairing);
      if (!offer) return { ok: false, error: 'Invalid pairing string.' };
      disconnect();
      const generation = connectionRevision;
      pairedBy = undefined;
      bootstrapState = 'waiting';
      lastDiscovery = Date.now();
      assistant.relayChanged();
      void chromeApi.alarms.clear(retryAlarm).catch(() => {});
      void storeDiscovery().catch(() => {});
      const connected = await connect(offer, 'manual', generation);
      if (!connected || generation !== connectionRevision)
        return { ok: false, error: 'Invalid pairing string.' };
      await setAutomatic(true);
      return { ok: generation === connectionRevision };
    }
    case 'automatic': {
      const generation = connectionRevision;
      await setAutomatic(true);
      if (generation !== connectionRevision) return { ok: false };
      if (!connection && pairedBy === 'manual') {
        pairedBy = undefined;
        bootstrapState = 'waiting';
        void storeDiscovery().catch(() => {});
      }
      return { ok: true, result: await discover(true) };
    }
    case 'share': {
      const windowId = message.windowId;
      if (!connection?.connected || tabId === undefined || typeof windowId !== 'number' || !Number.isSafeInteger(windowId)) return {};
      const shared = await access.resume(tabId, windowId);
      refreshSoon();
      return { shared };
    }
    case 'unshare':
    case 'pause': {
      if (tabId === undefined) return {};
      await access.pause(tabId, message.action === 'unshare');
      refreshSoon();
      return {};
    }
    case 'disconnect':
      disconnect();
      pairedBy = undefined;
      bootstrapState = 'waiting';
      assistant.relayChanged();
      await Promise.all([setAutomatic(false), storeDiscovery().catch(() => {})]);
      return { ok: true };
    case 'mode':
      if (!pairedBy || (message.mode !== 'selected' && message.mode !== 'all')) return { ok: false };
      await access.changeMode(message.mode);
      refreshSoon();
      notifyConnection();
      return { ok: true };
    case 'state': {
      if (automatic && !connection && pairedBy !== 'manual' && Date.now() - lastDiscovery >= 30_000)
        void discover().catch(() => {});
      const connected = isPaired();
      const connecting = !!discovery || (!!connection && !connected);
      return { connected, connecting, paired: pairedBy !== undefined,
        state: connected ? 'on' : connecting ? 'connecting' : 'off',
        nativeBootstrap: { disabled: !automatic, state: bootstrapState },
        page: activePage?.title, ...await access.state(tabId) };
    }
  }
  return {};
}

function isTrustedRelayPage(sender: { url?: string; id?: string; tab?: unknown }) {
  if (sender.id !== chromeApi.runtime.id || !sender.url) return false;
  const root = chromeApi.runtime.getURL('');
  return sender.url === root + 'options.html' ||
    (!sender.tab && (sender.url === root + 'sidepanel.html' || sender.url.startsWith(root + 'sidepanel.html?tabId=')));
}

chromeApi.runtime.onMessage.addListener((message, sender, reply) => {
  if (assistant.handleMessage(message, sender, reply)) return true;
  if (!message || typeof message !== 'object' || !isTrustedRelayPage(sender)) return;
  if (!('action' in message) || typeof message.action !== 'string') return;
  void popup(message as PopupRequest).then(reply, () => reply({}));
  return true;
});

chromeApi.tabs.onUpdated.addListener((tabId, change) => {
  if (change.groupId !== undefined || change.discarded) access.invalidate(tabId);
  if (change.status || change.url || change.title !== undefined || change.groupId !== undefined || change.discarded !== undefined) refreshSoon();
});
chromeApi.tabs.onActivated.addListener(refreshSoon);
chromeApi.tabs.onRemoved.addListener(tabId => { access.remove(tabId); refreshSoon(); });
chromeApi.tabs.onReplaced.addListener((added, removed) => { access.replace(added, removed); refreshSoon(); });
chromeApi.tabs.onDetached.addListener(tabId => { access.detach(tabId); refreshSoon(); });
chromeApi.windows.onFocusChanged.addListener(refreshSoon);
chromeApi.webNavigation.onCommitted.addListener(({ frameId, tabId }) => {
  if (frameId === 0) {
    access.observeDocument(tabId);
    refreshSoon();
  }
});
chromeApi.runtime.onStartup.addListener(() => { void initialized.then(() => discover(true)).catch(() => {}); });
chromeApi.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === retryAlarm) void initialized.then(() => discover()).catch(() => {});
});
void initialized.then(() => { if (!lastDiscovery) return discover(); }).catch(() => {});
