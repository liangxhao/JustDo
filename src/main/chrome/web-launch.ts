import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import {
  publicWebLaunchArtifact, WebLaunchLimits, WebLaunchMethod, WebLaunchSendMode,
  type WebLaunchActualInput, type WebLaunchArtifact, type WebLaunchExecutionStatus, type WebLaunchMode,
  type WebLaunchOutputStatus, type WebLaunchPermissionMode, type WebLaunchReceipt, type WebLaunchRequestStatus,
  type WebLaunchResultMode, type WebLaunchSendMode as SendMode, type WebLaunchSitePolicy,
} from '../../../plugins/chrome-extensions/browser-control/contracts/webLaunch.js';
import { sameConversationBinding, type ExternalConversationBinding, type ExternalConversationEvent, type WebsiteAdmissionRequest } from '../../shared/external-conversations.js';
import type { SessionView } from '../../shared/protocol.js';
import type { AppServerPeer } from '../clients/appServer/binding.js';
import { AppServerErrorCode, AppServerRpcError, type AppServerOperation } from '../clients/appServer/protocol/appServerProtocol.js';
import { productScopePattern } from '../clients/shared/product-session-catalog.js';
import { writeDocument } from '../storage/replace-file.js';
import {
  ChromeWebLaunchError, assertWebLaunchKeys, buildStrictWebLaunchContext, failWebLaunch, parseWebLaunchActualInput,
  parseWebLaunchPrepare, parseWebLaunchSource, parseWebLaunchSubmit, webLaunchActualDigest, webLaunchBoolean,
  webLaunchDigest, webLaunchInteger, webLaunchOrigin, webLaunchRecord, webLaunchSourceKey, webLaunchString,
} from './web-launch-validation.js';

const SITE_LIMIT = 128;
const RECEIPT_LIMIT = 300;
const METADATA_LIMIT = 4 * 1024 * 1024;
const DOCUMENT_LEASE_MS = 24 * 60 * 60_000;
const WATERMARK_LIMIT = 8192;
const backgroundClientName = 'browser-web-launch-background';

type Receipt = {
  requestId: string;
  launchId: string;
  threadId?: string;
  threadScope?: string;
  sourceKey: string;
  origin: string;
  lease: string;
  payloadDigest: string;
  clickSequence: number;
  bindingRevision: number;
  actualDigest: string;
  inputDigest?: string;
  resultDigest?: string;
  mode: WebLaunchMode;
  result: WebLaunchResultMode;
  permissionMode: WebLaunchPermissionMode;
  revision: number;
  composeRevision: number;
  siteRevision: number;
  createdAt: number;
  deadlineAt: number;
  automaticAllowed: boolean;
  observed: boolean;
  revoked: boolean;
  shareResult: boolean;
  shareInput: boolean;
  requiresUnknownConfirmation?: true;
  replacedDraft?: true;
  status: WebLaunchRequestStatus;
  execution: WebLaunchExecutionStatus;
  settled: boolean;
  owner?: string;
  turn?: string;
  run?: string;
  error?: string;
};

type Lease = { id: string; sourceKey: string; origin: string; highWater: number; expires: number; revoked: boolean };
type State = {
  version: 1;
  revision: number;
  sendMode: SendMode;
  sites: WebLaunchSitePolicy[];
  leases: Lease[];
  watermarks: Record<string, number>;
  receipts: Receipt[];
};

type Output = { text?: string; artifacts?: WebLaunchArtifact[] };
type LiveOwner = Extract<ExternalConversationBinding, { generation: string }>;
type Admission = {
  launchId: string; peer: AppServerPeer; automatic: boolean; granted: boolean; confirmedNewTask: boolean; owner?: LiveOwner;
};
const closedWithoutDispatch = new Set<WebLaunchRequestStatus>(['cancelled', 'expired', 'rejected']);

function fresh(): State {
  return { version: 1, revision: 0, sendMode: WebLaunchSendMode.Website, sites: [], leases: [], watermarks: {}, receipts: [] };
}

function outputOf(view: SessionView, run: string): Output | undefined {
  const rows = view.messages;
  const first = rows.findIndex(row => row.role === 'user' && row.id === run);
  if (first < 0) return;
  const next = rows.findIndex((row, index) => index > first && row.role === 'user' && !row.steering);
  const segment = rows.slice(first + 1, next === -1 ? rows.length : next);
  // Replies preceding a tool are commentary rather than the terminal response.
  const lastTool = segment.findLastIndex(row => row.role === 'tool' || row.role === 'thinking');
  const response = segment.slice(lastTool + 1).filter(row => row.role === 'assistant').map(row => row.text).join('\n').trim();
  const artifacts = segment.flatMap(row => row.delivery?.files ?? [])
    .flatMap(file => {
      const name = basename(file.path);
      const suffix = extname(name).toLowerCase();
      const kind = ['.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(suffix) ? 'image' :
        ['.mp3', '.wav', '.ogg', '.m4a'].includes(suffix) ? 'audio' :
          ['.mp4', '.webm', '.mov'].includes(suffix) ? 'video' : 'document';
      const artifact = publicWebLaunchArtifact({ name, kind });
      return artifact ? [artifact] : [];
    }).slice(0, WebLaunchLimits.resultArtifacts);
  if (Buffer.byteLength(response) > WebLaunchLimits.resultBytes || (!response && !artifacts.length)) return;
  return { ...(response && { text: response }), ...(artifacts.length > 0 && { artifacts }) };
}

export function createChromeWebLaunch(options: { file: string; changed?(): void }) {
  let state: State | undefined;
  let queue = Promise.resolve();
  let closed = false;
  const listeners = new Set<AppServerPeer>();
  const admissions = new Map<string, Admission>();
  const sharedInputs = new Map<string, number>();

  function publish() {
    for (const peer of listeners) {
      if (peer.context.isClosed()) { listeners.delete(peer); continue; }
      try { peer.context.notify('chrome/webLaunch/changed', {}); }
      catch { listeners.delete(peer); }
    }
    options.changed?.();
  }

  function transact<T>(operation: (current: State) => Promise<T> | T): Promise<T> {
    const result = queue.then(async () => {
      if (closed) return failWebLaunch('NATIVE_UNAVAILABLE');
      if (!state) {
        try {
          const raw = await readFile(options.file, 'utf8');
          const candidate = JSON.parse(raw) as State;
          if (Buffer.byteLength(raw) > METADATA_LIMIT || candidate.version !== 1 ||
              !Number.isSafeInteger(candidate.revision) || !Array.isArray(candidate.sites) ||
              !Array.isArray(candidate.receipts) || !Array.isArray(candidate.leases) ||
              !candidate.watermarks || typeof candidate.watermarks !== 'object')
            failWebLaunch('STORAGE_UNAVAILABLE');
          for (const row of candidate.receipts) {
            if (row.settled || closedWithoutDispatch.has(row.status)) continue;
            row.automaticAllowed = false;
            if (row.turn && (row.status === 'submitting' || row.execution === 'running')) {
              row.execution = 'unknown';
              row.error = 'UNKNOWN_EXECUTION';
              row.revision++;
            }
          }
          state = candidate;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return failWebLaunch('STORAGE_UNAVAILABLE');
          state = fresh();
        }
      }
      return operation(state);
    });
    queue = result.then(() => {}, () => {});
    return result;
  }

  async function commit(next: State) {
    const encoded = JSON.stringify(next);
    if (Buffer.byteLength(encoded) > METADATA_LIMIT) failWebLaunch('CAPACITY_EXCEEDED');
    try { await writeDocument(options.file, encoded); }
    catch { return failWebLaunch('STORAGE_UNAVAILABLE'); }
    state = next;
  }

  function site(state: State, origin: string) {
    const policy = state.sites.find(row => row.origin === origin && row.enabled);
    if (!policy) return failWebLaunch('SITE_NOT_ALLOWED');
    return policy;
  }

  const sites = (state: State) => ({ revision: state.revision, sites: state.sites, sendMode: state.sendMode });
  const touch = (receipt: Receipt) => { receipt.revision++; };
  const unknownAt = (state: State, origin: string) =>
    state.receipts.some(row => row.origin === origin && row.execution === 'unknown');
  function locate(state: State, id: string) {
    return state.receipts.find(row => row.launchId === id) ?? failWebLaunch('EXPIRED');
  }
  function leaseFor(state: State, id: string, sourceKey: string) {
    const lease = state.leases.find(row => row.id === id && row.sourceKey === sourceKey);
    if (!lease || lease.revoked || lease.expires <= Date.now()) return failWebLaunch('EXPIRED');
    return lease;
  }

  function findReference(state: State, params: Record<string, unknown>) {
    const source = parseWebLaunchSource(params.source);
    const sourceKey = webLaunchSourceKey(source);
    const receipt = params.launchId === undefined
      ? state.receipts.find(row => row.sourceKey === sourceKey && row.requestId === webLaunchString(params.requestId))
      : locate(state, webLaunchString(params.launchId));
    if (!receipt || receipt.sourceKey !== sourceKey ||
        params.documentLeaseId !== undefined && params.documentLeaseId !== receipt.lease) return failWebLaunch('EXPIRED');
    leaseFor(state, receipt.lease, sourceKey);
    site(state, source.origin);
    return receipt;
  }
  function response(row: Receipt, output?: Output, input?: string) {
    if (!row.threadId) return failWebLaunch('NATIVE_UNAVAILABLE');
    const outputStatus: WebLaunchOutputStatus =
      row.result === 'none' ? 'not-requested' : row.revoked ? 'withheld' :
        row.settled ? output ? 'available' : row.shareResult ? 'unavailable' : 'withheld' :
          row.shareResult ? 'pending' : 'awaiting-consent';
    const receipt: WebLaunchReceipt = {
      requestId: row.requestId, launchId: row.launchId, receiptRevision: row.revision,
      request: { status: row.status }, execution: { status: row.execution, executionSettled: row.settled },
      ...(input !== undefined && { input: { text: input } }),
      output: { status: outputStatus, ...(output?.text && { text: output.text, format: 'text' }),
        ...(output?.artifacts && { artifacts: output.artifacts }) },
      delivery: { status: row.revoked ? 'revoked' : 'connected' },
      ...(row.error && { error: { code: row.error, messageKey: 'webLaunchError' + row.error } }),
    };
    return { receipt, internal: {
      threadId: row.threadId, documentLeaseId: row.lease, composeRevision: row.composeRevision,
      deadlineAt: row.deadlineAt, effectiveMode: row.mode, permissionMode: row.permissionMode,
      requiresSendConfirmation: !row.automaticAllowed, requiresResultConsent: row.result === 'final' && !row.shareResult,
      supportsInputSharing: true, clientTurnId: row.turn, nativeRunId: row.run,
      ...(row.execution === 'not-started' && !row.turn &&
        (closedWithoutDispatch.has(row.status) || row.error || row.replacedDraft) && { notSent: true }),
      ...(row.replacedDraft && { replacedDraft: true }),
      ...((row.execution === 'unknown' || row.requiresUnknownConfirmation) && { requiresUnknownConfirmation: true }),
    } };
  }

  async function prepare(peer: AppServerPeer, params: Record<string, unknown>, current: State) {
    const value = parseWebLaunchPrepare(params);
    buildStrictWebLaunchContext(value.source.origin, value.input.context?.text);
    const policy = site(current, value.source.origin);
    const sourceKey = webLaunchSourceKey(value.source);
    const prior = current.receipts.find(row => row.sourceKey === sourceKey && row.requestId === value.requestId);
    if (prior) {
      leaseFor(current, prior.lease, sourceKey);
      if (prior.payloadDigest !== value.payloadDigest || prior.clickSequence !== value.clickSequence ||
          prior.bindingRevision !== value.bindingRevision || value.documentLeaseId && prior.lease !== value.documentLeaseId ||
          value.connectionOnly && (prior.automaticAllowed || prior.shareResult))
        return failWebLaunch('REQUEST_CONFLICT');
      return response(prior);
    }
    if ((value.expectedPolicyRevision !== undefined && value.expectedPolicyRevision !== current.revision) ||
        (value.expectedQueuedPolicyRevision !== undefined && value.expectedQueuedPolicyRevision !== current.revision))
      return failWebLaunch('POLICY_CONFLICT');
    const now = Date.now();
    const next = structuredClone(current);
    const priorLease = value.documentLeaseId ? leaseFor(next, value.documentLeaseId, sourceKey) :
      next.leases.find(lease => lease.sourceKey === sourceKey && !lease.revoked && lease.expires > now);
    const watermark = webLaunchDigest(sourceKey);
    const lease = priorLease ?? {
      id: randomUUID(), sourceKey, origin: value.source.origin, highWater: 0,
      expires: now + DOCUMENT_LEASE_MS, revoked: false,
    };
    if (Math.max(lease.highWater, next.watermarks[watermark] ?? 0) >= value.clickSequence) return failWebLaunch('EXPIRED');
    if (!(watermark in next.watermarks) && Object.keys(next.watermarks).length >= WATERMARK_LIMIT)
      return failWebLaunch('CAPACITY_EXCEEDED');
    if (!priorLease) {
      if (next.leases.length >= RECEIPT_LIMIT) {
        next.leases = next.leases.filter(item => item.expires > now || next.receipts.some(row => row.lease === item.id));
        if (next.leases.length >= RECEIPT_LIMIT) return failWebLaunch('CAPACITY_EXCEEDED');
      }
      next.leases.push(lease);
    }
    if (next.receipts.length >= RECEIPT_LIMIT) {
      next.receipts = next.receipts.filter(row => row.deadlineAt > now || row.execution === 'unknown' ||
        row.execution === 'running' || row.status === 'submitting');
    }
    if (next.receipts.length >= RECEIPT_LIMIT ||
        next.receipts.filter(row => row.observed && !row.settled && !closedWithoutDispatch.has(row.status) &&
          (row.deadlineAt > now || row.turn)).length >= WebLaunchLimits.activeReceipts)
      return failWebLaunch('CAPACITY_EXCEEDED');
    lease.highWater = value.clickSequence;
    next.watermarks[watermark] = value.clickSequence;
    const mode = current.sendMode === WebLaunchSendMode.Website ? value.input.mode : current.sendMode;
    const unresolved = current.receipts.some(row => row.origin === value.source.origin &&
      (row.execution === 'unknown' || row.status === 'submitting' && !row.run));
    const automaticAllowed = !value.connectionOnly && !unresolved && mode === 'send' && policy.allowSend;
    const receipt: Receipt = {
      requestId: value.requestId, launchId: randomUUID(), sourceKey, origin: value.source.origin,
      lease: lease.id, payloadDigest: value.payloadDigest, clickSequence: value.clickSequence,
      bindingRevision: value.bindingRevision, permissionMode: 'full',
      actualDigest: webLaunchActualDigest({ ...value.input, permissionMode: 'full' }),
      mode, result: value.input.result, revision: 1, composeRevision: 1, siteRevision: policy.revision,
      createdAt: now, deadlineAt: now + WebLaunchLimits.confirmationMs, automaticAllowed,
      observed: true, revoked: false,
      shareResult: automaticAllowed && policy.allowResult && value.input.result === 'final',
      shareInput: false, status: automaticAllowed ? 'drafted' : 'awaiting-confirmation',
      execution: 'not-started', settled: false,
      ...(unknownAt(current, value.source.origin) && { requiresUnknownConfirmation: true }),
    };
    next.receipts.push(receipt);
    // Put the once-only reservation on disk before creating the native draft.
    await commit(next);
    let thread;
    try { thread = (await peer.request({ kind: 'create', chromePermission: 'full' })).thread; }
    catch { return failWebLaunch('NATIVE_UNAVAILABLE'); }
    if (!thread || thread.source !== 'chrome' || !thread.binding || !('generation' in thread.binding))
      return failWebLaunch('NATIVE_UNAVAILABLE');
    const completed = structuredClone(next);
    const row = locate(completed, receipt.launchId);
    row.threadId = thread.id;
    row.threadScope = thread.binding.scope;
    await commit(completed);
    return response(row);
  }

  async function revise(params: Record<string, unknown>, current: State) {
    assertWebLaunchKeys(params, ['launchId', 'expectedComposeRevision', 'composeRevision', 'input', 'shareResult']);
    const next = structuredClone(current);
    const row = locate(next, webLaunchString(params.launchId));
    const input = parseWebLaunchActualInput(params.input);
    if (!row.threadId || row.revoked || row.deadlineAt <= Date.now() || closedWithoutDispatch.has(row.status))
      return failWebLaunch('EXPIRED');
    if (row.execution !== 'not-started' || row.turn) return failWebLaunch('TOO_LATE');
    const expected = webLaunchInteger(params.expectedComposeRevision ?? params.composeRevision);
    buildStrictWebLaunchContext(row.origin, input.context?.text);
    const policy = site(current, row.origin);
    leaseFor(current, row.lease, row.sourceKey);
    const permission = input.permissionMode ?? row.permissionMode;
    const digest = webLaunchActualDigest({ ...input, permissionMode: permission });
    const shareResult = params.shareResult === undefined ? undefined :
      webLaunchBoolean(params.shareResult) && row.result === 'final' && policy.allowResult;
    if (row.composeRevision !== expected) {
      if (row.composeRevision === expected + 1 && row.actualDigest === digest &&
          (shareResult === undefined || shareResult === row.shareResult)) return response(row);
      return failWebLaunch('COMPOSE_CHANGED');
    }
    row.permissionMode = permission;
    row.actualDigest = digest;
    row.automaticAllowed = false;
    row.shareResult = shareResult ?? row.shareResult;
    row.composeRevision++;
    row.status = 'awaiting-confirmation';
    touch(row);
    await commit(next);
    return response(row);
  }

  async function stageSubmission(peer: AppServerPeer, value: ReturnType<typeof parseWebLaunchSubmit>, current: State) {
    const next = structuredClone(current);
    const row = locate(next, value.launchId);
    if (!row.threadId || row.revoked || row.deadlineAt <= Date.now() || closedWithoutDispatch.has(row.status))
      return failWebLaunch('EXPIRED');
    if (row.composeRevision !== value.composeRevision) return failWebLaunch('COMPOSE_CHANGED');
    const input: WebLaunchActualInput = { ...value.input, permissionMode: value.input.permissionMode ?? row.permissionMode };
    const actual = webLaunchActualDigest(input);
    if (row.actualDigest !== actual) return failWebLaunch('COMPOSE_CHANGED');
    const policy = site(next, row.origin);
    leaseFor(current, row.lease, row.sourceKey);
    if (row.turn) return { prior: response(row) };
    if (row.execution !== 'not-started') return failWebLaunch('UNKNOWN_EXECUTION');
    if (!row.threadScope || !productScopePattern.test(row.threadScope)) return failWebLaunch('NATIVE_UNAVAILABLE');
    const automatic = value.submission === 'automatic';
    const confirmedNewTask = !automatic && value.confirmNewTask === true;
    if (unknownAt(current, row.origin) && !confirmedNewTask) return failWebLaunch('UNKNOWN_EXECUTION');
    if (automatic && (!row.automaticAllowed || !policy.allowSend ||
        value.rememberSend || value.rememberResult || input.modelRef ||
        policy.revision !== row.siteRevision || Date.now() - row.createdAt > WebLaunchLimits.automaticAdmissionMs))
      return failWebLaunch('CONFIRMATION_REQUIRED');
    const context = buildStrictWebLaunchContext(row.origin, input.context?.text);
    if ((value.shareResult && (row.result !== 'final' || (automatic && !policy.allowResult))) ||
        (value.shareInput && (automatic || !value.shareResult)) ||
        (value.rememberResult && !value.shareResult)) return failWebLaunch('RESULT_CONSENT_REQUIRED');
    if (value.rememberSend || value.rememberResult) {
      policy.allowSend ||= value.rememberSend === true;
      policy.allowResult ||= value.rememberResult === true;
      policy.revision++;
      next.revision++;
    }
    row.turn = randomUUID();
    row.owner = peer.clientId;
    row.inputDigest = webLaunchDigest(input.prompt.trim());
    row.status = 'submitting';
    row.error = undefined;
    row.requiresUnknownConfirmation = undefined;
    row.shareResult = value.shareResult;
    row.siteRevision = policy.revision;
    row.shareInput = value.submission === 'confirmed' && value.shareResult && value.shareInput === true;
    touch(row);
    await commit(next);
    const admission: Admission = { launchId: row.launchId, peer, automatic, granted: false, confirmedNewTask };
    admissions.set(row.turn, admission);
    return { prepared: { input, context, origin: row.origin, threadId: row.threadId, scope: row.threadScope, turn: row.turn, admission } };
  }

  async function admit(request: WebsiteAdmissionRequest, owner: ExternalConversationBinding | undefined): Promise<boolean> {
    return transact(current => {
      const pending = admissions.get(request.clientTurnId);
      if (!pending || pending.peer.clientId !== request.clientId || pending.peer.context.isClosed()) return false;
      const row = locate(current, pending.launchId);
      if (!owner || !pending.owner || !sameConversationBinding(pending.owner, owner) || row.threadScope !== owner.scope ||
          row.owner !== request.clientId || row.threadId !== request.sessionId || row.turn !== request.clientTurnId ||
          row.status !== 'submitting' || row.revoked || row.deadlineAt <= Date.now()) return false;
      const lease = leaseFor(current, row.lease, row.sourceKey);
      const policy = site(current, row.origin);
      if (policy.revision !== row.siteRevision || (!pending.confirmedNewTask && unknownAt(current, row.origin)) ||
          (pending.automatic && (!row.automaticAllowed || !policy.allowSend ||
            (row.shareResult && !policy.allowResult) ||
            Date.now() - row.createdAt > WebLaunchLimits.automaticAdmissionMs))) return false;
      if (row.shareInput) {
        for (const [id, expires] of sharedInputs) if (expires <= Date.now()) sharedInputs.delete(id);
        sharedInputs.set(request.clientTurnId, lease.expires);
      }
      pending.granted = true;
      admissions.delete(request.clientTurnId);
      return true;
    }).catch(() => false);
  }

  async function submit(peer: AppServerPeer, params: Record<string, unknown>) {
    const value = parseWebLaunchSubmit(params);
    const staged = await transact(current => {
      if (peer.context.isClosed()) return failWebLaunch('NATIVE_UNAVAILABLE');
      return stageSubmission(peer, value, current);
    });
    if (staged.prior) return staged.prior;
    const { input, context, origin, threadId, scope, turn, admission } = staged.prepared;
    let runId: string | undefined;
    let notSent = false;
    try {
      const reply = await peer.withThreadOwner({ kind: 'resume', sessionId: threadId }, scope, owner => {
        admission.owner = owner;
        return peer.request({
          kind: 'send', sessionId: threadId, clientTurnId: turn, text: input.prompt, websiteAdmission: true,
          ...(input.modelRef && { model: input.modelRef }),
          chromePermission: input.permissionMode ?? 'ask',
          ...(context && { pageContext: { url: origin, text: context } }),
        }, owner);
      });
      runId = reply.runId;
    } catch (error) {
      notSent = error instanceof AppServerRpcError && error.data?.requestSent === false;
    } finally {
      admissions.delete(turn);
    }
    return transact(async current => {
      const resolved = structuredClone(current);
      const update = locate(resolved, admission.launchId);
      if (update.turn !== turn || update.settled) return response(update);
      if (runId) {
        update.run = runId;
        update.execution = 'running';
        update.status = 'submitted';
      } else if (notSent || !admission.granted) {
        update.automaticAllowed = false;
        update.turn = undefined;
        update.owner = undefined;
        update.status = update.revoked ? 'cancelled' : 'awaiting-confirmation';
        update.error = update.revoked ? 'EXPIRED' : unknownAt(current, origin) ? 'UNKNOWN_EXECUTION' : 'CONFIRMATION_REQUIRED';
        update.requiresUnknownConfirmation = update.error === 'UNKNOWN_EXECUTION' ? true : undefined;
      } else {
        update.execution = 'unknown';
        update.error = 'UNKNOWN_EXECUTION';
      }
      touch(update);
      await commit(resolved);
      return response(update);
    });
  }

  function mayReadResult(current: State, row: Receipt) {
    const policy = current.sites.find(candidate => candidate.origin === row.origin);
    return !row.revoked && policy?.enabled === true && policy.revision === row.siteRevision && row.shareResult;
  }

  function settle(row: Receipt, run: string, outcome: SessionView['outcome'], view: SessionView, shareResult: boolean) {
    row.run = run;
    row.status = 'submitted';
    row.settled = true;
    row.execution = outcome === 'completed' ? 'completed' : outcome === 'aborted' ? 'interrupted' : 'failed';
    row.error = row.execution === 'completed' ? undefined :
      row.execution === 'interrupted' ? 'EXECUTION_INTERRUPTED' : 'EXECUTION_FAILED';
    const output = row.execution === 'completed' && shareResult ? outputOf(view, run) : undefined;
    row.resultDigest = output ? webLaunchDigest(JSON.stringify(output)) : undefined;
    touch(row);
  }

  async function read(peer: AppServerPeer, params: Record<string, unknown>) {
    const prior = await transact(current => {
      const row = findReference(current, params);
      return { row, allowed: mayReadResult(current, row) };
    });
    const { threadId, threadScope: scope, run, turn } = prior.row;
    const recovering = Boolean(turn && prior.row.execution === 'unknown' && !prior.row.settled);
    if ((!recovering && (!prior.allowed || !run)) || !threadId || !scope ||
        !productScopePattern.test(scope) || peer.context.isClosed())
      return response(prior.row);
    const history = await peer.request({ kind: 'read', sessionId: threadId }, { scope, readOnly: true }).catch(() => undefined);
    const { thread, view } = history ?? {};
    return transact(async current => {
      let row = findReference(current, params);
      if (view?.sessionId !== threadId || thread?.id !== threadId || thread.source !== 'chrome' ||
          thread.binding?.scope !== scope || peer.context.isClosed() ||
          row.threadId !== threadId || row.threadScope !== scope || row.turn !== turn)
        return response(row);
      const terminal = thread.lastTurn;
      if (recovering && !row.settled && row.execution === 'unknown' && terminal?.executionSettled && terminal.clientTurnId === turn &&
          (!row.run || row.run === terminal.runId) && view.messages.some(message =>
            message.role === 'user' && message.id === terminal.runId && webLaunchDigest(message.text.trim()) === row.inputDigest)) {
        const next = structuredClone(current);
        row = locate(next, row.launchId);
        settle(row, terminal.runId, terminal.outcome, view, mayReadResult(next, row));
        await commit(next);
        publish();
      }
      if (!row.run || !mayReadResult(current, row)) return response(row);
      const inputAllowed = row.shareInput && row.turn && (sharedInputs.get(row.turn) ?? 0) > Date.now();
      const submitted = inputAllowed && view.messages.find(message => message.id === row.run && message.role === 'user');
      const input = submitted && webLaunchDigest(submitted.text.trim()) === row.inputDigest ? submitted.text : undefined;
      const candidate = row.settled && row.execution === 'completed' && row.resultDigest ? outputOf(view, row.run) : undefined;
      const output = candidate && webLaunchDigest(JSON.stringify(candidate)) === row.resultDigest ? candidate : undefined;
      return response(row, output, input);
    });
  }

  async function stop(peer: AppServerPeer, params: Record<string, unknown>, current: State) {
    const row = locate(current, webLaunchString(params.launchId));
    if (!row.threadId || !row.run || row.execution !== 'running' || row.settled) return failWebLaunch('TOO_LATE');
    if (!row.threadScope || !productScopePattern.test(row.threadScope)) return failWebLaunch('NATIVE_UNAVAILABLE');
    const { threadId, run } = row;
    await peer.withThreadOwner({ kind: 'read', sessionId: threadId }, row.threadScope,
      owner => peer.request({ kind: 'stop', sessionId: threadId, runId: run }, owner));
    return response(row);
  }

  function observe(event: ExternalConversationEvent, owner: ExternalConversationBinding | undefined) {
    if (closed || !owner || !('generation' in owner) || event.source !== 'chrome' || !event.executionSettled) return;
    void transact(async current => {
      const prior = current.receipts.find(row => row.threadScope === owner.scope && row.threadId === event.sessionId && row.turn === event.clientTurnId &&
        row.owner === event.clientId && (!row.run || row.run === event.runId) && !row.settled);
      if (!prior) return;
      const next = structuredClone(current);
      const row = locate(next, prior.launchId);
      settle(row, event.runId, event.view.outcome, event.view, mayReadResult(next, row));
      await commit(next);
      publish();
    }).catch(() => {});
  }

  async function writeSite(params: Record<string, unknown>, current: State) {
    assertWebLaunchKeys(params, ['expectedRevision', 'origin', 'enabled', 'allowSend', 'allowResult']);
    if (webLaunchInteger(params.expectedRevision, 0) !== current.revision) return failWebLaunch('POLICY_CONFLICT');
    const origin = webLaunchOrigin(params.origin);
    const enabled = webLaunchBoolean(params.enabled);
    const allowSend = webLaunchBoolean(params.allowSend);
    const allowResult = webLaunchBoolean(params.allowResult);
    const next = structuredClone(current);
    const previous = next.sites.find(row => row.origin === origin);
    if (!previous && next.sites.length >= SITE_LIMIT) return failWebLaunch('CAPACITY_EXCEEDED');
    const policy = { origin, enabled, allowSend, allowResult, revision: (previous?.revision ?? 0) + 1 };
    if (previous) Object.assign(previous, policy);
    else next.sites.push(policy);
    next.revision++;
    for (const row of next.receipts.filter(row => row.origin === origin)) {
      row.automaticAllowed = false;
      if (!enabled || !allowResult) {
        row.shareResult = false;
        row.shareInput = false;
      }
      if (!enabled) {
        row.revoked = true;
        if (row.execution === 'not-started' && !row.turn) row.status = 'cancelled';
      }
      touch(row);
    }
    if (!enabled) {
      for (const lease of next.leases) if (lease.origin === origin) lease.revoked = true;
    }
    await commit(next);
    return sites(next);
  }

  async function setSendMode(params: Record<string, unknown>, current: State) {
    assertWebLaunchKeys(params, ['expectedRevision', 'sendMode']);
    if (webLaunchInteger(params.expectedRevision, 0) !== current.revision) return failWebLaunch('POLICY_CONFLICT');
    const mode = params.sendMode;
    if (mode !== 'website' && mode !== 'draft' && mode !== 'send') return failWebLaunch('INVALID_REQUEST');
    if (mode === current.sendMode) return sites(current);
    const next: State = { ...current, sendMode: mode, revision: current.revision + 1,
      receipts: current.receipts.map(row => row.automaticAllowed && row.execution === 'not-started'
        ? { ...row, automaticAllowed: false, revision: row.revision + 1 } : row) };
    await commit(next);
    return sites(next);
  }

  async function cancel(params: Record<string, unknown>, current: State) {
    const next = structuredClone(current);
    const row = findReference(next, params);
    if (params.replacement !== undefined) {
      const replacement = webLaunchRecord(params.replacement);
      assertWebLaunchKeys(replacement, ['clickSequence', 'expectedPolicyRevision']);
      if (webLaunchInteger(replacement.expectedPolicyRevision, 0) !== current.revision)
        return failWebLaunch('POLICY_CONFLICT');
      if (webLaunchInteger(replacement.clickSequence) <= (next.leases.find(lease => lease.id === row.lease)?.highWater ?? 0))
        return failWebLaunch('EXPIRED');
      if (row.automaticAllowed || row.execution !== 'not-started' || row.turn ||
          closedWithoutDispatch.has(row.status)) return response(row);
      row.replacedDraft = true;
    }
    row.revoked = true;
    const pending = row.turn ? admissions.get(row.turn) : undefined;
    if (row.execution === 'not-started' && (!row.turn || pending)) {
      row.turn = undefined;
      row.owner = undefined;
      row.status = 'cancelled';
    }
    else if (!row.settled) row.error = 'TOO_LATE';
    touch(row);
    await commit(next);
    return response(row);
  }

  async function revoke(params: Record<string, unknown>, current: State) {
    const source = parseWebLaunchSource(params.source);
    const id = webLaunchString(params.documentLeaseId);
    const next = structuredClone(current);
    const lease = next.leases.find(candidate => candidate.id === id && candidate.sourceKey === webLaunchSourceKey(source));
    if (!lease) return failWebLaunch('EXPIRED');
    lease.revoked = true;
    for (const row of next.receipts.filter(row => row.lease === id)) {
      row.revoked = true;
      if (row.execution === 'not-started' && !row.turn) row.status = 'cancelled';
      touch(row);
    }
    await commit(next);
    return {};
  }

  async function abandon(params: Record<string, unknown>, current: State) {
    assertWebLaunchKeys(params, ['launchId', 'confirm']);
    if (params.confirm !== true) return failWebLaunch('CONFIRMATION_REQUIRED');
    const next = structuredClone(current);
    const row = locate(next, webLaunchString(params.launchId));
    row.observed = false;
    row.revoked = true;
    if (row.execution === 'not-started' && !row.turn) row.status = 'cancelled';
    touch(row);
    await commit(next);
    return { requestId: row.requestId, launchId: row.launchId };
  }

  function operations(peer: AppServerPeer): Readonly<Record<string, AppServerOperation>> {
    const instrument = (operation: (params: Record<string, unknown>) => object | Promise<object>,
      mutation = false): AppServerOperation => async params => {
      const owner = peer.context.getClientName?.() === backgroundClientName;
      if (!owner || peer.context.isClosed())
        throw new AppServerRpcError(AppServerErrorCode.MethodNotFound, 'Method not found.');
      listeners.add(peer);
      try {
        if (Buffer.byteLength(JSON.stringify(params)) > WebLaunchLimits.requestBytes)
          return failWebLaunch('REQUEST_TOO_LARGE');
        const result = await operation(params);
        if (mutation) publish();
        return { ...result };
      } catch (error) {
        const code = error instanceof ChromeWebLaunchError ? error.code : 'INTERNAL_ERROR';
        throw new AppServerRpcError(AppServerErrorCode.Console, code, { code, messageKey: 'webLaunchError' + code });
      }
    };
    const serialized = (operation: (params: Record<string, unknown>, current: State) => object | Promise<object>,
      mutation = false): AppServerOperation => instrument(params => transact(current => {
        if (peer.context.isClosed()) return failWebLaunch('NATIVE_UNAVAILABLE');
        return operation(params, current);
      }), mutation);
    return {
      [WebLaunchMethod.SitesRead]: serialized((_params, current) => sites(current)),
      [WebLaunchMethod.SitesWrite]: serialized(writeSite, true),
      [WebLaunchMethod.SendModeSet]: serialized(setSendMode, true),
      [WebLaunchMethod.Prepare]: serialized((params, current) => prepare(peer, params, current), true),
      [WebLaunchMethod.Revise]: serialized(revise, true),
      [WebLaunchMethod.Submit]: instrument(params => submit(peer, params), true),
      [WebLaunchMethod.Read]: instrument(params => read(peer, params)),
      [WebLaunchMethod.Cancel]: serialized(cancel, true),
      [WebLaunchMethod.Stop]: serialized((params, current) => stop(peer, params, current)),
      [WebLaunchMethod.Abandon]: serialized(abandon, true),
      [WebLaunchMethod.Observations]: serialized((_params, current) => ({ observations: current.receipts
        .filter(row => row.observed && row.threadId)
        .map(row => ({ ...response(row), origin: row.origin, createdAt: row.createdAt })) })),
      [WebLaunchMethod.RevokeDocument]: serialized(revoke, true),
    };
  }

  return {
    operations, observe, admit,
    async close() {
      closed = true;
      admissions.clear();
      sharedInputs.clear();
      await queue;
      listeners.clear();
    },
  };
}
