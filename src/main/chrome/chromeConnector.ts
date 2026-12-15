import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

import manifest from '../../../plugins/chrome-extensions/browser-control/manifest.json';
import {
  chromeAddress, chromeFrameLimit, chromeImageLimit, chromeMessageLimit, chromeOpenedTabs, chromeOperationTimeout, chromeProtocol,
  chromeSocketPath, chromeTitle,
  type ChromeAccessMode, type ChromeClientMessage, type ChromeDocument, type ChromeHostMessage, type ChromeImage, type ChromeReply,
  type ChromeRequest,
} from '../../../plugins/chrome-extensions/browser-control/contract.js';
import type { PageTask } from '../../../plugins/extensions/browser-control/browserPage.js';
import type { DeviceJob } from '../../shared/protocol.js';
import { browserOperationWrites, browserProbeRequest, isPageOperation, parseBrowserOperation, previewBrowserOperation } from '../browser/agent/browser-tools.js';

const loopback = '127.0.0.1';
export const chromeExtensionOrigin = 'chrome-extension://' + createHash('sha256').update(Buffer.from(manifest.key, 'base64'))
  .digest('hex').slice(0, 32).replace(/./g, digit => String.fromCharCode(97 + Number.parseInt(digit, 16)));
const pairingTimeout = 5000;
const maximumPages = 32;
const uuid = /^[a-f0-9-]{36}$/i;
const documentToken = /^[a-f0-9-]{16,64}$/i;

export interface ChromeConnectionState {
  connected: boolean;
  page?: { url: string; title: string };
  accessMode?: ChromeAccessMode;
  screenshot?: boolean;
}

interface Pairing { endpoint: string; code: string; expiresAt: number }
interface ChromeTurn {
  selected?: ChromeDocument;
  requireActive: boolean;
  taskOnly: boolean;
  usedShared?: true;
  current?: string;
}
interface Admission { scope: string; run: string; turn?: ChromeTurn; requireActive?: true }
type Pending = Admission & (
  | { kind: 'open'; url: string }
  | { kind: 'tabs'; pages: ChromeDocument[] }
  | { kind: 'focus'; target: ChromeDocument }
  | { kind: 'screenshot'; target: ChromeDocument; format: 'png' | 'jpeg' }
  | { kind: 'page'; target: ChromeDocument; task: Omit<PageTask, 'approved' | 'expires'> }
);
type Command = ChromeRequest extends infer Request ? Request extends ChromeRequest ? Omit<Request, 'id'> : never : never;
type OperationResult = { text: string; image?: ChromeImage };

class ChromeOperationError extends Error {
  constructor(readonly code: 'TOOL_OUTCOME_UNKNOWN' | 'BROWSER_TARGET_UNAVAILABLE' | 'BROWSER_CONNECTION_UNAVAILABLE' | 'BROWSER_NOT_DISPATCHED', message: string) {
    super(message);
  }
}

const unavailable = () => new ChromeOperationError('BROWSER_TARGET_UNAVAILABLE', 'Connect Chrome and share a tab, or open a new Chrome task tab.');
const disconnectedBeforeOpen = () => new ChromeOperationError('BROWSER_CONNECTION_UNAVAILABLE', 'The Chrome extension is disconnected. No task tab was created.');
const stale = () => new ChromeOperationError('BROWSER_NOT_DISPATCHED', 'The shared Chrome page changed or the extension rejected the action before dispatch. Request a new snapshot.');
const unknown = () => new ChromeOperationError('TOOL_OUTCOME_UNKNOWN', 'Chrome action unconfirmed. Check the page before doing it again.');
const sameDocument = (a: ChromeDocument | undefined, b: ChromeDocument | undefined) =>
  a?.grant === b?.grant && a?.document === b?.document && a?.url === b?.url && a?.taskRun === b?.taskRun;

function readPage(value: unknown): ChromeDocument | undefined {
  if (!value || typeof value !== 'object') return;
  const { grant, document, url, title, taskRun } = value as Record<string, unknown>;
  const address = chromeAddress(url);
  if (!address || typeof grant !== 'string' || typeof document !== 'string' || !uuid.test(grant) || !documentToken.test(document) ||
      (taskRun !== undefined && (typeof taskRun !== 'string' || !taskRun || taskRun.length > 144))) return;
  return { grant, document, url: address, title: chromeTitle(title, address), ...(taskRun && { taskRun }) };
}

function readImage(image: unknown): ChromeImage | undefined {
  if (!image || typeof image !== 'object') return;
  const { data, mimeType } = image as Record<string, unknown>;
  if ((mimeType !== 'image/png' && mimeType !== 'image/jpeg') || typeof data !== 'string' || !data ||
      data.length > chromeImageLimit || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return;
  const bytes = Buffer.from(data, 'base64');
  const signature = bytes.subarray(0, 8).toString('hex');
  if (mimeType === 'image/png' ? signature !== '89504e470d0a1a0a' : !signature.startsWith('ffd8ff')) return;
  return { data, mimeType };
}

export function createChromeConnector({ changed }: { changed?(state: ChromeConnectionState, documentChanged: boolean): void } = {}) {
  const server = createServer((_request, response) => response.writeHead(404).end());
  const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: chromeFrameLimit });
  let listening: Promise<string> | undefined;
  let closed = false;
  let pairing: Pairing | undefined;
  let peer: WebSocket | undefined;
  let pages: ChromeDocument[] = [];
  let active: string | undefined;
  let accessMode: ChromeAccessMode | undefined;
  let scope = randomUUID();
  const pending = new Map<string, Pending>();
  const turns = new Map<string, ChromeTurn>();
  let call: { id: string; reply(value: ChromeReply): void; disconnected(): void } | undefined;

  function visible(run?: string, taskOnly = false) {
    return pages.filter(page => page.taskRun === undefined ? !taskOnly : page.taskRun === run);
  }

  function state(): ChromeConnectionState {
    const page = pages.find(item => item.grant === active) ?? (pages.length === 1 ? pages[0] : undefined);
    return { connected: !!peer, accessMode, screenshot: !!peer, page: page && { url: page.url, title: page.title } };
  }

  function invalidate() {
    scope = randomUUID();
    pending.clear();
    turns.clear();
  }

  function updatePages(message: Extract<ChromeClientMessage, { type: 'pages' }>) {
    if (!Array.isArray(message.pages) || message.pages.length > maximumPages ||
        (message.accessMode !== 'selected' && message.accessMode !== 'all')) return;
    const next = message.pages.map(readPage);
    if (next.some(page => !page) || new Set(next.map(page => page?.grant)).size !== next.length) return;
    const checkedPages = next as ChromeDocument[];
    const nextActive = typeof message.active === 'string' && checkedPages.some(page => page.grant === message.active) ? message.active : undefined;
    const documentChanged = pages.some(page => !checkedPages.some(item => sameDocument(item, page)));
    const changedState = documentChanged || checkedPages.length !== pages.length || nextActive !== active ||
      accessMode !== message.accessMode || checkedPages.some(page => !pages.some(item => sameDocument(item, page) && item.title === page.title));
    if (documentChanged) {
      for (const [ticket, entry] of pending) {
        if ('target' in entry && !checkedPages.some(item => sameDocument(item, entry.target))) pending.delete(ticket);
      }
    }
    pages = checkedPages;
    active = nextActive;
    accessMode = message.accessMode;
    if (changedState) changed?.(state(), documentChanged);
  }

  function disconnect(explicit = false) {
    const previous = peer;
    if (!previous) return;
    peer = undefined;
    pages = [];
    active = undefined;
    accessMode = undefined;
    invalidate();
    call?.disconnected();
    if (explicit && previous.readyState === WebSocket.OPEN) previous.close(4001);
    else previous.terminate();
    changed?.(state(), true);
  }

  function send(socket: WebSocket, message: ChromeHostMessage) {
    socket.send(JSON.stringify(message));
  }

  server.on('upgrade', (request, socket, head) => {
    const offer = pairing;
    const endpoint = offer && new URL(offer.endpoint);
    if (!offer || offer.expiresAt <= Date.now() || peer || request.url !== chromeSocketPath ||
        request.headers.origin !== chromeExtensionOrigin || request.headers.host !== endpoint?.host || sockets.clients.size >= 4) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, client => {
      const timer = setTimeout(() => { if (client !== peer) client.terminate(); }, pairingTimeout);
      client.on('error', () => { if (client === peer) disconnect(); });
      client.on('close', () => {
        clearTimeout(timer);
        if (client === peer) disconnect();
      });
      client.on('message', (raw, binary) => {
        let message: ChromeClientMessage;
        try {
          const json = raw.toString();
          if (binary || (peer !== client && json.length > chromeMessageLimit)) throw new Error('Expected a bounded text message');
          message = JSON.parse(json) as ChromeClientMessage;
          if (!message || typeof message.type !== 'string' ||
              (json.length > chromeMessageLimit && (message.type !== 'reply' || !('image' in message)))) throw new Error('Invalid message');
        } catch {
          client.terminate();
          return;
        }
        if (peer !== client) {
          if (peer || pairing !== offer || offer.expiresAt <= Date.now() || message.type !== 'pair' ||
              message.version !== chromeProtocol || typeof message.code !== 'string' || !/^[a-f0-9]{32}$/.test(message.code) ||
              !timingSafeEqual(Buffer.from(message.code, 'hex'), Buffer.from(offer.code, 'hex'))) {
            client.terminate();
            return;
          }
          clearTimeout(timer);
          pairing = undefined;
          peer = client;
          send(client, { type: 'paired', version: chromeProtocol });
          changed?.(state(), false);
          return;
        }
        if (message.type === 'pages') updatePages(message);
        else if (message.type === 'reply' && message.id === call?.id) call.reply(message);
      });
    });
  });

  async function startPairing(reuse = false): Promise<Pairing> {
    if (closed || peer) throw unavailable();
    const endpoint = await (listening ??= new Promise<string>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, loopback, () => {
        server.off('error', reject);
        const address = server.address();
        if (!address || typeof address === 'string') reject(unavailable());
        else resolve('http://' + loopback + ':' + address.port);
      });
    }).catch(error => { listening = undefined; throw error; }));
    if (closed || peer) throw unavailable();
    if (reuse && pairing && pairing.expiresAt > Date.now()) return pairing;
    pairing = { endpoint, code: randomBytes(16).toString('hex'), expiresAt: Date.now() + 120000 };
    return pairing;
  }

  function remote(request: Command, mutation = false): Promise<OperationResult> {
    const socket = peer;
    if (!socket || socket.readyState !== WebSocket.OPEN) throw request.type === 'open' ? disconnectedBeforeOpen() : unavailable();
    if ('target' in request && !pages.some(page => sameDocument(page, request.target))) throw stale();
    if (call) throw new ChromeOperationError('BROWSER_TARGET_UNAVAILABLE', 'A Chrome page request is already in progress.');
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const finish = (error?: Error, result?: OperationResult) => {
        clearTimeout(timer);
        call = undefined;
        if (error || !result) reject(error ?? stale());
        else resolve(result);
      };
      const disconnected = () => finish(mutation ? unknown() : stale());
      const timer = setTimeout(disconnected, chromeOperationTimeout + 1000);
      call = { id, disconnected, reply(message) {
        if ('failure' in message) finish(message.failure === 'unknown' && mutation ? unknown() : stale());
        else if (typeof message.result !== 'string') disconnected();
        else if (request.type === 'screenshot') {
          const image = readImage(message.image);
          if (!image) finish(stale());
          else finish(undefined, { text: message.result, image });
        } else if ('image' in message) disconnected();
        else finish(undefined, { text: message.result });
      } };
      try { send(socket, { id, ...request } as ChromeRequest); } catch { disconnected(); }
    });
  }

  function readClickResult(text: string) {
    let value: { clicked?: unknown; trustedInput?: unknown; openedTabs?: unknown } | undefined;
    try { value = JSON.parse(text); } catch { /* An invalid receipt does not confirm the action. */ }
    if (value?.clicked !== true || value.trustedInput !== true) throw unknown();
    const openedTabs = chromeOpenedTabs(value.openedTabs);
    return JSON.stringify({ clicked: true, trustedInput: true, ...(openedTabs.length && { openedTabs }) });
  }

  function findTarget(id: unknown, run?: string, taskOnly = false) {
    const eligible = visible(run, taskOnly);
    if (id !== undefined) return eligible.find(page => page.grant === id);
    return eligible.find(page => page.grant === active) ??
      (eligible.length === 1 ? eligible[0] : undefined);
  }

  function turnFor(run: string, taskOnly: boolean) {
    let turn = turns.get(run);
    if (!turn) {
      const shared = taskOnly ? [] : visible();
      const selected = shared.find(page => page.grant === active) ?? (shared.length === 1 ? shared[0] : undefined);
      turn = { selected, requireActive: shared.length > 1, taskOnly };
      turns.set(run, turn);
    }
    if (turn.taskOnly !== taskOnly) throw stale();
    return turn;
  }

  function turnPages(run: string, turn: ChromeTurn, includeUnusedShared = false) {
    const taskPages = visible(run, true);
    const shared = turn.selected;
    if (shared && (turn.usedShared || includeUnusedShared) && (!turn.requireActive || active === shared.grant) &&
        pages.some(page => sameDocument(page, shared))) return [shared, ...taskPages];
    return taskPages;
  }

  function selectTurnPage(entry: Admission, id: string) {
    const turn = entry.turn;
    if (!turn || entry.scope !== scope || turns.get(entry.run) !== turn) return;
    turn.current = id;
    if (turn.selected?.grant === id) turn.usedShared = true;
  }

  async function prepare(value: unknown, zh = false, job?: Pick<DeviceJob, 'runId'> & { source?: 'schedule' }) {
    const command = (value ?? {}) as Record<string, unknown>;
    if (peer?.readyState !== WebSocket.OPEN) throw command.action === 'open' ? disconnectedBeforeOpen() : unavailable();
    const nested = command.request && typeof command.request === 'object' ? command.request as Record<string, unknown> : undefined;
    const run = job?.runId ?? scope;
    const taskOnly = job?.source === 'schedule';
    const turn = job && turnFor(run, taskOnly);
    const admission: Admission = { scope, run, turn };
    const id = randomUUID();
    const proposal = (entry: Pending, path: string, content: string) => {
      if (admission.scope !== scope || (turn && turns.get(run) !== turn)) throw stale();
      pending.set(id, entry);
      return { id, path, content };
    };
    if (command.action === 'tabs') {
      const listed = turn ? turnPages(run, turn, !turn.current) : visible(run, taskOnly);
      return proposal({ ...admission, kind: 'tabs', pages: listed }, 'Chrome',
        zh ? '将已授权标签页的标题和网址分享给模型。' : 'Share the titles and addresses of authorized Chrome tabs with the model.');
    }
    if (command.action === 'open') {
      const url = chromeAddress(command.url ?? command.targetUrl);
      if (!url) throw stale();
      return proposal({ ...admission, kind: 'open', url }, 'Chrome · ' + url,
        (zh ? '在 Chrome 中打开独立的任务标签页\n' : 'Open a new Chrome task tab\n') + url);
    }

    const requestedTarget = nested?.targetId ?? command.targetId;
    const target = turn ? turnPages(run, turn, !turn.current).find(
      page => page.grant === (requestedTarget ?? turn.current ?? turn.selected?.grant),
    ) : findTarget(requestedTarget, run, taskOnly);
    if (!target) throw unavailable();
    const requireActive = turn?.requireActive && turn.selected?.grant === target.grant ? true : undefined;
    admission.requireActive = requireActive;
    if (command.action === 'focus') {
      return proposal({ ...admission, kind: 'focus', target }, 'Chrome · ' + target.url,
        zh ? '聚焦这张 Chrome 标签页。' : 'Focus this Chrome tab.');
    }
    if (command.action === 'screenshot') {
      if (command.fullPage || command.labels || command.selector !== undefined || command.frame !== undefined || command.ref !== undefined ||
          command.element !== undefined || (command.type !== undefined && command.type !== 'png' && command.type !== 'jpeg')) throw stale();
      const format = command.type === 'png' ? 'png' : 'jpeg';
      return proposal({ ...admission, kind: 'screenshot', target, format }, 'Chrome · ' + target.url,
        zh ? '截取当前 Chrome 页面视口并把图像发送给模型。' : 'Capture the current Chrome viewport and share the image with the model.');
    }
    const request = parseBrowserOperation(command, chromeAddress);
    if (!isPageOperation(request) || request.action === 'drag' || request.action === 'hover' ||
        (request.action === 'type' && request.submit)) {
      throw new ChromeOperationError('BROWSER_NOT_DISPATCHED', 'The Chrome extension does not support that input option. Check browser status for supported actions.');
    }
    if (request.action === 'navigate' && new URL(request.url).origin !== new URL(target.url).origin) {
      throw new ChromeOperationError('BROWSER_NOT_DISPATCHED', 'Use browser open to visit another origin in a new Chrome task tab.');
    }
    const task = { scope: scope + ':' + run, url: target.url, request, id, testing: false };
    // The page only receives input values after the desktop approval.
    const result = await remote({ type: 'page', run, target, requireActive,
      task: { ...task, request: browserProbeRequest(request), approved: false, expires: Date.now() + chromeOperationTimeout } });
    if (!pages.some(page => sameDocument(page, target))) throw stale();
    const content = previewBrowserOperation(request, result.text, zh, chromeAddress);
    return proposal({ ...admission, kind: 'page', target, task }, 'Chrome · ' + target.url, content);
  }

  async function execute(id: string): Promise<string | OperationResult> {
    const entry = pending.get(id);
    pending.delete(id);
    if (!entry || entry.scope !== scope || (entry.turn && turns.get(entry.run) !== entry.turn)) throw stale();
    const expires = Date.now() + chromeOperationTimeout;
    if (entry.kind === 'open') {
      const result = (await remote({ type: 'open', run: entry.run, url: entry.url, expires }, true)).text;
      let opened: { targetId?: unknown } | undefined;
      try { opened = JSON.parse(result); } catch { /* No reliable task tab receipt. */ }
      if (typeof opened?.targetId !== 'string' || !uuid.test(opened.targetId)) throw unknown();
      selectTurnPage(entry, opened.targetId);
      return result;
    }
    if (entry.kind === 'tabs') {
      const candidates = entry.pages.map(({ grant, document }) => ({ grant, document,
        requireActive: entry.turn?.requireActive && grant === entry.turn.selected?.grant ? true as const : undefined,
      }));
      const result = await remote({ type: 'tabs', run: entry.run, candidates, expires });
      if (entry.scope !== scope) throw stale();
      const approved: unknown = JSON.parse(result.text);
      if (!Array.isArray(approved) || approved.length > maximumPages) throw stale();
      const grants = new Set(approved);
      const current = entry.turn ? turnPages(entry.run, entry.turn, !entry.turn.current) : visible(entry.run);
      const tabs = entry.pages.filter(page => grants.has(page.grant) && current.some(target => sameDocument(page, target)))
        .map(({ grant: targetId, url, title }) => ({ targetId, url, title }));
      const selected = entry.turn?.selected;
      if (selected && !entry.turn?.current && tabs.some(tab => tab.targetId === selected.grant))
        selectTurnPage(entry, selected.grant);
      return JSON.stringify({ tabs });
    }
    const { target, run, requireActive } = entry;
    if (entry.kind === 'focus') {
      const result = await remote({ type: 'focus', target, run }, true);
      selectTurnPage(entry, target.grant);
      return result.text;
    }
    if (entry.kind === 'screenshot') {
      const result = await remote({ type: 'screenshot', target, run, format: entry.format, expires, requireActive });
      selectTurnPage(entry, target.grant);
      return result;
    }
    const action = entry.task.request.action;
    const result = await remote({
      type: 'page', target, run, requireActive, task: { ...entry.task, approved: true, expires },
    }, browserOperationWrites(entry.task.request));
    if (action === 'click') {
      const receipt = readClickResult(result.text);
      selectTurnPage(entry, target.grant);
      return receipt;
    }
    selectTurnPage(entry, target.grant);
    if (!['snapshot', 'text'].includes(action)) return result.text;
    if (entry.scope !== scope || !pages.some(page => sameDocument(page, target))) throw stale();
    const description = { targetId: target.grant, url: target.url, title: target.title };
    try {
      const observed: unknown = JSON.parse(result.text);
      if (observed && typeof observed === 'object' && !Array.isArray(observed)) return JSON.stringify({ ...observed, ...description });
    } catch { /* Plain text is a valid browser result. */ }
    return JSON.stringify({ text: result.text, ...description });
  }

  function revoke() {
    pairing = undefined;
    const previous = peer;
    disconnect(true);
    for (const client of sockets.clients) if (client !== previous) client.terminate();
  }

  return {
    state, startPairing, prepare, execute, invalidate, revoke,
    cancel(id: string) { pending.delete(id); },
    finishRun(run: string) {
      turns.delete(run);
      for (const [ticket, entry] of pending) if (entry.run === run) pending.delete(ticket);
      const socket = peer;
      if (socket?.readyState === WebSocket.OPEN) send(socket, { type: 'release', run });
    },
    async focus() {
      const target = findTarget(undefined);
      if (!target) return false;
      try { await remote({ type: 'focus', target }); return true; } catch { return false; }
    },
    async dispose() {
      closed = true;
      pairing = undefined;
      disconnect();
      for (const client of sockets.clients) client.terminate();
      await listening?.catch(() => undefined);
      await new Promise<void>(resolve => server.close(() => resolve()));
      sockets.close();
    },
  };
}
