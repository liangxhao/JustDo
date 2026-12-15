import { chromeApi } from './chromeApi.js';
import { withChromeDocument } from './chromeDocument.js';
import {
  chromeAddress, chromeDevNativeHost, chromeFrameLimit, chromeMessageLimit, chromeNativeHost, chromeOperationTimeout,
  chromeProtocol, chromeSocketPath,
  type ChromeClientMessage, type ChromeDocument, type ChromeHostMessage, type ChromeReply, type ChromeRequest,
} from './contract.js';
import { createTabAccess } from './tabAccess.js';

interface Connection {
  socket: WebSocket;
  connected: boolean;
  busy?: { abort: AbortController; run?: string };
}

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
let discovering = false;
let attempts = 0;
let lastDiscovery = 0;
let nativeHostSeen = false;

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
  if (automatic && !connection && nativeHostSeen && delay !== undefined)
    chromeApi.alarms.create(retryAlarm, { delayInMinutes: delay });
}

const storeDiscovery = () => chromeApi.storage.session.set({ [discoveryKey]: { attempts, lastDiscovery, nativeHostSeen } });

async function connect(input: unknown, generation = connectionRevision): Promise<boolean> {
  const match = typeof input === 'string' && /^http:\/\/127\.0\.0\.1:(\d{1,5})\/([a-f0-9]{32})$/.exec(input.trim());
  if (!match || Number(match[1]) > 65535 || Number(match[1]) === 0 || connection || generation !== connectionRevision) return false;
  const socket = new WebSocket('ws://127.0.0.1:' + match[1] + chromeSocketPath);
  const incoming: Connection = { socket, connected: false };
  connection = incoming;
  return await new Promise<boolean>(resolve => {
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const timeout = setTimeout(() => socket.close(), 5000);
    socket.addEventListener('open', () => send(socket, { type: 'pair', code: match[2], version: chromeProtocol }), { once: true });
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
        void chromeApi.action.setBadgeText({ text: '' }).catch(() => {});
        if (event.code === 4001) void setAutomatic(false).catch(() => {});
        else if (incoming.connected && automatic) {
          nativeHostSeen = true;
          scheduleRetry();
        }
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
        attempts = 0;
        void storeDiscovery().catch(() => {});
        // The WebSocket heartbeat keeps the MV3 worker alive only while paired.
        heartbeat = setInterval(() => send(socket, { type: 'keepalive' }), 20000);
        void chromeApi.action.setBadgeText({ text: 'ON' }).catch(() => {});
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

async function discover(restart = false) {
  if (!automatic || connection || discovering) return !!connection?.connected;
  if (restart) attempts = 0;
  if (attempts > retryDelays.length) return false;
  discovering = true;
  attempts++;
  lastDiscovery = Date.now();
  const generation = connectionRevision;
  let sawNativeHost = false;
  try {
    await storeDiscovery().catch(() => {});
    for (const host of [chromeNativeHost, chromeDevNativeHost]) {
      if (!automatic || generation !== connectionRevision) return false;
      const reply = await chromeApi.runtime.sendNativeMessage(host, { type: 'pair', version: chromeProtocol })
        .catch(() => undefined) as { pairing?: unknown } | undefined;
      sawNativeHost ||= reply !== undefined;
      if (reply?.pairing && await connect(reply.pairing, generation)) return true;
    }
    return false;
  } finally {
    discovering = false;
    if (generation === connectionRevision) {
      nativeHostSeen = sawNativeHost;
      await storeDiscovery().catch(() => {});
      scheduleRetry();
    }
  }
}

function disconnect() {
  connectionRevision++;
  connection?.socket.close();
  connection?.busy?.abort.abort();
  connection = undefined;
  activePage = undefined;
  lastPublished = '';
  access.releaseAll();
  void chromeApi.action.setBadgeText({ text: '' }).catch(() => {});
}

const initialized = Promise.all([chromeApi.storage.local.get(automaticKey), chromeApi.storage.session.get(discoveryKey)])
  .then(([settings, session]) => {
    automatic = settings[automaticKey] !== false;
    const discovery = session[discoveryKey] as { attempts?: unknown; lastDiscovery?: unknown; nativeHostSeen?: unknown } | undefined;
    if (typeof discovery?.attempts === 'number') attempts = discovery.attempts;
    if (typeof discovery?.lastDiscovery === 'number') lastDiscovery = discovery.lastDiscovery;
    nativeHostSeen = discovery?.nativeHostSeen === true;
  });

async function setAutomatic(value: boolean) {
  automatic = value;
  await chromeApi.storage.local.set({ [automaticKey]: value });
  if (!value) await chromeApi.alarms.clear(retryAlarm);
}

interface PopupRequest { action?: string; pairing?: unknown; tabId?: unknown; windowId?: unknown; mode?: unknown }

async function popup(message: PopupRequest) {
  await initialized;
  const tabId = typeof message.tabId === 'number' && Number.isSafeInteger(message.tabId) ? message.tabId : undefined;
  switch (message.action) {
    case 'connect': {
      if (connection?.connected) return { connected: true };
      disconnect();
      return { connected: await connect(message.pairing) };
    }
    case 'automatic': {
      await setAutomatic(true);
      return { connected: await discover(true) };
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
      await setAutomatic(false);
      return {};
    case 'mode':
      if (message.mode === 'selected' || message.mode === 'all') {
        await access.changeMode(message.mode);
        refreshSoon();
      }
      return {};
    case 'state':
      if (automatic && !connection && Date.now() - lastDiscovery >= 30_000) void discover(true).catch(() => {});
      return { connected: !!connection?.connected, automatic, page: activePage?.title, ...await access.state(tabId) };
  }
  return {};
}

chromeApi.runtime.onMessage.addListener((message, sender, reply) => {
  if ((sender.url !== chromeApi.runtime.getURL('popup.html') && sender.url !== chromeApi.runtime.getURL('options.html')) ||
      !message || typeof message !== 'object') return;
  void popup(message).then(reply, () => reply({}));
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
chromeApi.webNavigation.onCommitted.addListener(({ frameId }) => {
  if (frameId === 0) refreshSoon();
});
chromeApi.runtime.onStartup.addListener(() => { void initialized.then(() => discover(true)).catch(() => {}); });
chromeApi.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === retryAlarm) void initialized.then(() => discover()).catch(() => {});
});
void initialized.then(() => { if (!lastDiscovery) return discover(); }).catch(() => {});
