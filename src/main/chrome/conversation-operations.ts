import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { extname, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dialog, shell, type BrowserWindow } from 'electron';
import MarkdownIt from 'markdown-it';

import { sameConversationBinding, type ExternalConversationBinding, type ExternalConversationEvent, type ExternalWorkspaceEvent } from '../../shared/external-conversations.js';
import { webAddress } from '../../shared/network/web-address.js';
import { installMessageFileLinks, messageFileTarget } from '../../shared/chat/markdown-file-links.js';
import { parseMessageFileUrl } from '../../shared/chat/markdown-file-paths.js';
import { previewAssetMime } from '../../shared/preview/file-preview.js';
import type { DeviceAnswer, DeviceJob } from '../../shared/protocol.js';
import type { ChromeAppServerOptions, AppServerPeer } from '../clients/appServer/binding.js';
import { AppServerErrorCode, AppServerRpcError, isAppServerRecord, type AppServerOperation } from '../clients/appServer/protocol/appServerProtocol.js';
import { detectedImageMime } from '../core/network/remote-image.js';
import { passiveWorkspaceFile, readWorkspaceFile } from '../storage/workspace-file.js';

const passive = new Set(('.txt .log .md .markdown .pdf .csv .tsv .docx .xls .xlsx .pptx .json .yaml .yml ' +
  '.zip .7z .tar .gz .tif .tiff .drawio').split(' '));
const localImageLimit = 8 * 1024 * 1024;
const markdown = new MarkdownIt();
installMessageFileLinks(markdown);
const actions = new Set(['tabs', 'status', 'snapshot', 'screenshot', 'text', 'open', 'navigate', 'act']);
const lifetimeMs = 30_000;

function openable(path: string) {
  const mime = previewAssetMime(path);
  return passive.has(extname(path).toLowerCase()) || Boolean(mime &&
    (/^(?:audio|video)\//u.test(mime) || (mime.startsWith('image/') && mime !== 'image/svg+xml')));
}

function localPath(value: string, uri: boolean) {
  if (!value || value.length > 4096 || /\p{Cc}/u.test(value)) return;
  try {
    if (/^file:/iu.test(value)) {
      const url = parseMessageFileUrl(value);
      return url && !url.navigationSuffix ? fileURLToPath(url.target) : undefined;
    }
    if (/^[a-z][a-z0-9+.-]*:/iu.test(value) && !/^[a-z]:[\\/]/iu.test(value)) return;
    if (!uri) return value;
    if (/%(?:2f|5c)/iu.test(value) || /[?#]/u.test(value)) return;
    return decodeURIComponent(value);
  } catch { return; }
}

type Turn = {
  peer: AppServerPeer;
  owner: ActiveBinding;
  child: ChildProcess;
  run?: string;
  grant: string;
  clientTurnId: string;
  lifetime: AbortController;
  accepted: Promise<string | undefined>;
  confirm(run?: string): void;
  deadline: ReturnType<typeof setTimeout>;
};
type ActiveBinding = NonNullable<ReturnType<AppServerPeer['owner']>>;

export function chromeConversationOperations(options: {
  window(): BrowserWindow | undefined;
  workspace(): string | undefined;
  hostProcess(owner: ActiveBinding): ChildProcess | undefined;
  selectRecentWorkspace?(path: string): string | undefined;
  rememberWorkspace?(path: string): void;
}) {
  const turns = new Map<string, Turn>();
  const selections = new Map<string, { client: string; draft?: string; session?: string; cwd: string; expires: number }>();
  const tickets = new Map<string, { turn: Turn; sessionId: string; callId: string; command: Record<string, unknown> }>();
  const fileAuthorities = new Map<string, Set<AbortController>>();
  let pairing: (() => Promise<{ endpoint: string; code: string }>) | undefined;

  function retire(sessionId: string, turn: Turn) {
    if (turns.get(sessionId) !== turn) return;
    turns.delete(sessionId);
    clearTimeout(turn.deadline);
    turn.lifetime.abort();
    turn.confirm();
    for (const [id, ticket] of tickets) if (ticket.turn === turn) tickets.delete(id);
  }

  function ownsTurn(sessionId: string, turn: Turn) {
    return turns.get(sessionId) === turn && !turn.lifetime.signal.aborted && !turn.peer.context.isClosed() &&
      sameConversationBinding(turn.owner, turn.peer.owner(sessionId)) && options.hostProcess(turn.owner) === turn.child;
  }

  function hostLost(child: ChildProcess) {
    for (const [id, turn] of turns) if (turn.child === child) retire(id, turn);
  }

  const prepare: NonNullable<ChromeAppServerOptions['prepareChromeSend']> = (peer, params, input) => {
    const grant = params.browserGrant;
    const previous = turns.get(input.sessionId);
    const owner = peer.owner(input.sessionId);
    const child = owner && options.hostProcess(owner);
    if (owner && child && peer.context.request && typeof grant === 'string' && /^[A-Za-z0-9_-]{16,256}$/.test(grant) &&
        (!previous || !ownsTurn(input.sessionId, previous))) {
      if (previous) retire(input.sessionId, previous);
      let confirm!: (run?: string) => void;
      const accepted = new Promise<string | undefined>(resolve => { confirm = resolve; });
      const turn: Turn = {
        peer, owner, child, grant, clientTurnId: input.clientTurnId,
        lifetime: new AbortController(), accepted, confirm,
        deadline: setTimeout(() => retire(input.sessionId, turn), lifetimeMs),
      };
      turns.set(input.sessionId, turn);
    }
    const context = isAppServerRecord(params.pageContext) ? params.pageContext : undefined;
    const address = webAddress(context?.url);
    const location = address ? new URL(address) : undefined;
    const selected = typeof context?.selectedText === 'string' ? context.selectedText.slice(0, 4000) : '';
    const visible = typeof context?.pageText === 'string' ? context.pageText : '';
    const pageContext = context && {
      title: typeof context.title === 'string' ? context.title.slice(0, 240) : undefined,
      url: location && (location.origin + location.pathname).slice(0, 4000),
      text: [selected, visible].filter(Boolean).join('\n\n').slice(0, 24_000) || undefined,
    };
    return pageContext ? { ...input, pageContext } : input;
  };

  function observe(event: ExternalConversationEvent, binding?: ExternalConversationBinding) {
    if (event.source !== 'chrome') return;
    const turn = turns.get(event.sessionId);
    if (!turn || !sameConversationBinding(turn.owner, binding) || turn.clientTurnId !== event.clientTurnId ||
        turn.peer.clientId !== event.clientId) return;
    if (event.executionSettled || !ownsTurn(event.sessionId, turn)) { retire(event.sessionId, turn); return; }
    if (turn.run !== undefined) return;
    turn.run = event.runId;
    clearTimeout(turn.deadline);
    turn.confirm(event.runId);
  }

  function answer(child: ChildProcess, payload: DeviceAnswer) {
    if (child.connected) child.send(payload, () => {});
  }

  async function browserJob(child: ChildProcess, job: DeviceJob) {
    const send = (reply: Omit<DeviceAnswer, 'type' | 'id'>) => answer(child, { type: 'deviceAnswer', id: job.deviceJob, ...reply });
    const unavailable = () => send({ error: { code: 'BROWSER_NOT_DISPATCHED', message: 'This Chrome tab grant expired or was not available.' } });
    const turn = turns.get(job.sessionId);
    if (!turn || turn.child !== child || !ownsTurn(job.sessionId, turn) || await turn.accepted !== job.runId ||
        !ownsTurn(job.sessionId, turn)) return unavailable();
    if (job.step === 'prepare') {
      if (!isAppServerRecord(job.input) || typeof job.input.action !== 'string' || !actions.has(job.input.action))
        return send({ error: { code: 'BROWSER_NOT_DISPATCHED', message: 'This action is unavailable on the authorized Chrome page.' } });
      if (job.input.action === 'status' || job.input.action === 'tabs' || job.input.action === 'text' || job.input.action === 'snapshot')
        return dispatch(job.input);
      const id = randomUUID();
      tickets.set(id, { turn, sessionId: job.sessionId, callId: job.callId, command: job.input });
      return send({ proposal: { id, path: 'Chrome', content: JSON.stringify(job.input).slice(0, 8000) } });
    }
    const ticket = tickets.get(job.ticket);
    if (!ticket || ticket.turn !== turn || ticket.sessionId !== job.sessionId || ticket.callId !== job.callId)
      return unavailable();
    tickets.delete(job.ticket);
    if (job.step === 'cancel') return send({});
    return dispatch(ticket.command);

    async function dispatch(command: Record<string, unknown>) {
      if (!turn || !ownsTurn(job.sessionId, turn)) return unavailable();
      const request = turn.peer.context.request;
      if (!request) return unavailable();
      try {
        const response = await request('chrome/browser/action', {
          threadId: job.sessionId, grant: turn.grant, command,
        }, { signal: turn.lifetime.signal, timeoutMs: 25000 });
        if (!isAppServerRecord(response) || typeof response.ok !== 'boolean' || !ownsTurn(job.sessionId, turn))
          throw new Error('Chrome response unavailable');
        if (response.ok !== true) return send({ error: {
          code: response.code === 'target-unavailable' || response.code === 'connection-unavailable'
            ? 'BROWSER_NOT_DISPATCHED' : 'BROWSER_ACTION_FAILED',
          message: typeof response.error === 'string' ? response.error.slice(0, 1000) : 'Chrome could not complete this action.',
        } });
        const result = response.result;
        const images = isAppServerRecord(result) && Array.isArray(result.content) ? result.content : [];
        const image = images.find(value => isAppServerRecord(value) && value.type === 'image' && typeof value.data === 'string' &&
          value.data.length <= 6 * 1024 * 1024 && (value.mimeType === 'image/png' || value.mimeType === 'image/jpeg'));
        send({ result: image ? { text: 'Chrome viewport screenshot.', image: { mimeType: image.mimeType, data: image.data } }
          : { text: JSON.stringify(result ?? null).slice(0, 256 * 1024) } });
      } catch {
        send({ error: { code: 'TOOL_OUTCOME_UNKNOWN', message: 'Chrome did not confirm this operation. Check the page before trying again.' } });
      }
    }
  }

  function observeWorkspace(event: ExternalWorkspaceEvent) {
    if (event.source !== 'chrome') return;
    const pending = fileAuthorities.get(event.sessionId);
    for (const authority of pending ?? []) authority.abort();
  }

  async function messageFile<T>(peer: AppServerPeer, params: Record<string, unknown>, kind: 'delivery' | 'link' | 'image',
    operate: (file: NonNullable<Awaited<ReturnType<typeof passiveWorkspaceFile>>>) => Promise<T | undefined>) {
    const { threadId, sourceId } = params;
    if (typeof threadId !== 'string' || typeof sourceId !== 'string' || sourceId.length > 512) return;
    const link = kind === 'link' && isAppServerRecord(params.link) ? params.link : undefined;
    const requested = kind === 'link' ? link?.target : params.source;
    if (typeof requested !== 'string' || !requested || requested.length > 4096) return;
    const owner = peer.owner(threadId);
    if (!owner) return;
    const host = options.hostProcess(owner);
    if (!host) return;
    const pending = fileAuthorities.get(threadId) ?? new Set<AbortController>();
    fileAuthorities.set(threadId, pending);
    const authority = new AbortController();
    pending.add(authority);
    const current = () => !authority.signal.aborted && !peer.context.isClosed() &&
      sameConversationBinding(owner, peer.owner(threadId)) && options.hostProcess(owner) === host;
    try {
      const reply = await peer.request({ kind: 'file-message', sessionId: threadId, messageId: sourceId });
      const reference = reply.fileMessage;
      if (!reference || !current()) return;
      const { cwd, message: row } = reference;

      const delivered = kind !== 'link' && row.delivery?.files.some(file => file.path === requested);
      const linkOrImage = !delivered && kind !== 'delivery' && (row.role === 'user' || row.role === 'assistant') &&
        markdown.parse(row.text, { workspace: true }).some(token => token.children?.some(child => {
          if (kind === 'image') return child.type === 'image' && child.attrGet('src') === requested;
          const reference = messageFileTarget(child);
          return reference?.target === requested && reference.sourceKind === link?.sourceKind && !reference.navigationSuffix;
        }));
      if (!delivered && !linkOrImage) return;
      const path = localPath(requested, !delivered && link?.sourceKind !== 'native-path');
      if (!path || (kind !== 'image' && !openable(path))) return;
      const lease = await passiveWorkspaceFile(cwd, path);
      if (!lease || !current()) return;
      const result = await operate({ ...lease, current: async () => current() && await lease.current() && current() });
      return current() ? result : undefined;
    } finally {
      pending.delete(authority);
      if (!pending.size) fileAuthorities.delete(threadId);
    }
  }

  async function openMessagePath(peer: AppServerPeer, params: Record<string, unknown>, delivery: boolean) {
    try {
      const opened = await messageFile(peer, params, delivery ? 'delivery' : 'link', async file =>
        await file.current() && await shell.openPath(file.file) === '');
      return { opened: Boolean(opened) };
    } catch { return { opened: false }; }
  }

  async function workspaceImage(peer: AppServerPeer, params: Record<string, unknown>) {
    try {
      return await messageFile(peer, params, 'image', async file => {
        if (file.info.size > localImageLimit || !await file.current()) return;
        const mime = previewAssetMime(file.file);
        if (!mime?.startsWith('image/')) return;
        const bytes = await readWorkspaceFile(file.file, file.info);
        if (mime === detectedImageMime(bytes) && await file.current()) return `data:${mime};base64,${bytes.toString('base64')}`;
      });
    } catch { /* Invalid, stale and inaccessible images have the same public outcome. */ }
  }

  function selection(peer: AppServerPeer, token: unknown, draft?: unknown, session?: unknown) {
    if (typeof token !== 'string') return;
    const saved = selections.get(token);
    if (!saved || saved.client !== peer.clientId || saved.draft !== draft || saved.session !== session) return;
    selections.delete(token);
    if (saved.expires > Date.now()) return saved;
  }

  const prepareCreate: NonNullable<ChromeAppServerOptions['prepareChromeCreate']> = (peer, params, input) => {
    if (params.workspaceSelectionToken !== undefined) {
      const saved = selection(peer, params.workspaceSelectionToken, params.draftId);
      if (!saved || input.cwd !== saved.cwd) throw new AppServerRpcError(AppServerErrorCode.InvalidParams, 'The workspace selection expired.');
      return { ...input, workspaceSelected: true };
    }
    return input;
  };

  const operations = (peer: AppServerPeer): Readonly<Record<string, AppServerOperation>> => ({
    'chrome/extension/pair': async () => {
      if (!pairing) throw new AppServerRpcError(AppServerErrorCode.Internal, 'Chrome pairing is unavailable.');
      const pair = await pairing();
      return { pairingString: pair.endpoint + '/' + pair.code };
    },
    'chrome/workspace/select': async params => {
      const win = options.window();
      if (!win || win.isDestroyed() || peer.context.isClosed()) return { cancelled: true };
      const sessionId = typeof params.threadId === 'string' ? params.threadId : undefined;
      const draft = typeof params.draftId === 'string' ? params.draftId : undefined;
      if ((!draft && !sessionId) || (draft && sessionId)) return { cancelled: true };
      if (sessionId && !peer.isSubscribed(sessionId)) return { cancelled: true };
      const current = sessionId ? (await peer.thread(sessionId)).cwd : options.workspace();
      const chosen = typeof params.recentCwd === 'string'
        ? options.selectRecentWorkspace?.(params.recentCwd)
        : (await dialog.showOpenDialog(win, {
          defaultPath: current, properties: ['openDirectory', 'dontAddToRecent'],
        })).filePaths[0];
      if (!chosen || peer.context.isClosed() ||
          sessionId && !peer.isSubscribed(sessionId)) return { cancelled: true };
      const cwd = await realpath(chosen);
      if (parse(cwd).root === cwd) throw new AppServerRpcError(AppServerErrorCode.InvalidParams, 'Choose a folder inside a drive.');
      for (const [key, record] of selections) {
        if (record.expires <= Date.now() || record.client === peer.clientId) selections.delete(key);
      }
      if (selections.size >= 64) return { cancelled: true };
      const selectionToken = randomUUID();
      selections.set(selectionToken, { client: peer.clientId, draft, session: sessionId, cwd, expires: Date.now() + 60_000 });
      options.rememberWorkspace?.(cwd);
      return { cwd, selectionToken };
    },
    'chrome/thread/workspace/set': async params => {
      const sessionId = params.threadId;
      if (typeof sessionId !== 'string' || !peer.isSubscribed(sessionId)) return { success: false, reason: 'unavailable' };
      const saved = selection(peer, params.selectionToken, undefined, sessionId);
      if (!saved || (params.expectedCwd != null && typeof params.expectedCwd !== 'string'))
        return { success: false, reason: 'changed' };
      try {
        const result = await peer.request({ kind: 'setWorkspace', sessionId, cwd: saved.cwd,
          expectedCwd: typeof params.expectedCwd === 'string' && params.expectedCwd ? params.expectedCwd : undefined });
        return { success: true, cwd: result.thread?.cwd ?? saved.cwd };
      } catch (error) {
        const code = error instanceof AppServerRpcError ? error.data?.code : undefined;
        return { success: false, reason: code === 'busy' ? 'busy' : code === 'unknown' ? 'unknown' : 'unavailable' };
      }
    },
    'chrome/thread/image': async params => {
      const sessionId = params.threadId;
      const parsed = typeof params.source === 'string' && /^attachment:([^:\s]{1,128}):(\d{1,2})$/u.exec(params.source);
      if (!parsed) {
        const dataUrl = await workspaceImage(peer, params);
        if (dataUrl) return { dataUrl };
        throw new AppServerRpcError(AppServerErrorCode.InvalidParams, 'This image is no longer available.');
      }
      if (typeof sessionId !== 'string' || !peer.isObserved(sessionId))
        throw new AppServerRpcError(AppServerErrorCode.InvalidParams, 'Subscribe to the conversation before reading its images.');
      const key = parsed[1]!;
      const number = Number(key);
      const messageId = /^\d+$/u.test(key) && Number.isSafeInteger(number) ? number : key;
      const { preview } = await peer.request({ kind: 'preview', sessionId, messageId, index: Number(parsed[2]) });
      if (!preview || !peer.isObserved(sessionId) || !/^image\/(?:png|jpe?g|gif|webp)$/u.test(preview.mediaType))
        throw new AppServerRpcError(AppServerErrorCode.InvalidParams, 'This image is no longer available.');
      return { dataUrl: 'data:' + preview.mediaType + ';base64,' + preview.data };
    },
    'chrome/thread/openDelivery': params => openMessagePath(peer, params, true),
    'chrome/thread/openMessageFile': params => openMessagePath(peer, params, false),
  });

  return { operations, prepare, prepareCreate, observe, observeWorkspace, browserJob, hostLost,
    setPairing(value: typeof pairing) { pairing = value; } };
}
