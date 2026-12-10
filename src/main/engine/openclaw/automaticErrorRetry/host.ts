import { setTimeout as delay } from 'node:timers/promises';

import { randomUUID } from 'crypto';
import { BrowserWindow } from 'electron';

import {
  AutomaticErrorRetryIpc,
  AutomaticErrorRetryPhase,
  type AutomaticErrorRetryPresentation,
  isAutomaticErrorRetryActive,
} from '../../../../shared/cowork/automaticErrorRetry';
import { SessionGoalStatus } from '../../../../shared/cowork/sessionGoal';
import { assertUnboundSessionExecution } from '../../../agents/sessionExecutionPreparation';
import { coworkLog } from '../../../cowork/coworkLogger';
import type { CoworkStore } from '../../../data/coworkStore';
import { readPublishedRetryBudget } from '../../../openclaw/config/retryBudgetPublication';
import { assertStorageExecutionAdmission } from '../../../storage/relocationAdmission';
import { isRecord } from '../../gateway/helpers';
import type { GatewayClientLike, NativeRunTerminalReceipt } from '../../gateway/types';
import type { CoworkAutomaticErrorRetryOwner, CoworkNativeAcceptedBinding } from '../../types';
import type { ExecutionSuccessorClaims } from '../executionSuccessorClaims';
import {
  type AutomaticErrorRetryBinding,
  AutomaticErrorRetryCoordinator,
  type AutomaticErrorRetryLaunchRequest,
  type AutomaticErrorRetrySettledReceipt,
  type AutomaticErrorRetryWaitReceipt,
} from './coordinator';
import { readAutomaticErrorRetryFailureCode } from './failureCode';
import { CONTEXT_OVERFLOW_ERROR_CODE, REPLY_GENERATION_EXHAUSTED_CODE, SESSION_READER_RETRY_RULE_ID } from './rules';
import { logSessionReaderRecovery } from './sessionReaderRecoveryLog';

const SUCCESSOR_ADMISSION_TIMEOUT_MS = 30_000;
const PREDECESSOR_RELEASE_TIMEOUT_MS = 5_000;
const PREDECESSOR_RELEASE_POLL_MS = 500;

interface HostDependencies {
  store: CoworkStore;
  successorClaims: Pick<ExecutionSuccessorClaims, 'claim' | 'release'>;
  getClient: () => GatewayClientLike | null;
  getGeneration: () => number;
  sessionKey: (sessionId: string) => string;
  isBlocked: (sessionId: string) => boolean;
  prepare: (sessionId: string) => Promise<void>;
  beforeSuccessor: (sessionId: string, predecessorRunId: string) => void;
  beginRun: (sessionId: string, binding: AutomaticErrorRetryBinding, runId: string) => void;
  confirmed: (sessionId: string, runId: string) => void;
  finalResponseObserved: (sessionId: string, runId: string) => void;
  rejected: (sessionId: string, runId: string, predecessorRunId: string) => void;
  unknown: (sessionId: string, runId: string) => void;
  adoptTechnicalRun: (
    sessionId: string, predecessorRunId: string, runId: string, nativeSessionId: string,
    currentPredecessorWithoutGoal: boolean,
  ) => boolean;
  unclaimed: (receipt: AutomaticErrorRetrySettledReceipt) => void;
  isResponseError: (error: unknown) => boolean;
  onPresentation?: (presentation: AutomaticErrorRetryPresentation) => void;
  retryDelayMs?: number;
}

const sourceIdentity = (store: CoworkStore, sessionId: string): string => {
  const session = store.getSession(sessionId);
  return JSON.stringify(session && [session.agentId, session.cwd, session.permissionMode,
    session.modelRef, session.activeSkillIds, session.nativeSessionKey, session.historyBinding, session.external,
    session.nativeParentSessionId, session.executionSelection]);
};

/** Application transport adapter. The policy coordinator has no Goal dependencies. */
export class AutomaticErrorRetryHost {
  readonly coordinator: AutomaticErrorRetryCoordinator;
  private readonly sources = new Map<string, {
    client: GatewayClientLike; generation: number; identity: string;
    owner?: CoworkAutomaticErrorRetryOwner;
    confirmedSuccessors: Set<string>;
    finalResponseWait?: { runId: string; controller: AbortController };
  }>();
  private readonly presentations = new Map<string, AutomaticErrorRetryPresentation>();
  private revision = Date.now();

  constructor(private readonly dependencies: HostDependencies) {
    this.coordinator = new AutomaticErrorRetryCoordinator({
      retryDelayMs: dependencies.retryDelayMs,
      readFailureCode: (binding, receipt, signal) => {
        const client = dependencies.getClient();
        return client ? readAutomaticErrorRetryFailureCode(client, binding, receipt, signal,
          { userInputRunId: binding.clientTurnId })
          : Promise.resolve(null);
      },
      isCurrent: binding => this.isCurrent(binding),
      reserveSuccessor: (binding, predecessor) => dependencies.successorClaims.claim(predecessor, binding.sessionId),
      releaseSuccessor: (binding, predecessor) => dependencies.successorClaims.release(predecessor, binding.sessionId),
      launchSuccessor: async request => {
        const result = await this.launch(request);
        if (request.ruleId === SESSION_READER_RETRY_RULE_ID) {
          logSessionReaderRecovery({
            sessionId: request.binding.sessionId,
            runId: request.predecessorRunId,
            successorRunId: request.runId,
          }, { stage: 'continuation', outcome: result.status });
        }
        return result;
      },
      onChanged: presentation => {
        this.publish(presentation);
        const { sessionId, chainId, phase } = presentation;
        const source = this.sources.get(sessionId);
        const pending = source?.finalResponseWait;
        if (pending && this.coordinator.getSettledReceipt(pending.runId)) pending.controller.abort();
        if ((phase === AutomaticErrorRetryPhase.Completed || phase === AutomaticErrorRetryPhase.Failed ||
            phase === AutomaticErrorRetryPhase.Cancelled) && source?.owner &&
            !this.coordinator.getTurn(sessionId, chainId)?.outstandingLaunch) this.sources.delete(sessionId);
      },
      onUnclaimedSettled: receipt => dependencies.unclaimed(receipt),
      createRunId: () => randomUUID(),
    });
  }

  async arm(sessionId: string, clientTurnId: string, expectedNativeSessionId?: string, owner?: CoworkAutomaticErrorRetryOwner): Promise<void> {
    this.cancel(sessionId);
    const { store } = this.dependencies;
    const session = store.getSession(sessionId);
    const maxContinuations = readPublishedRetryBudget(store);
    const client = this.dependencies.getClient();
    if (!client || !maxContinuations || !session || session.external || session.executionSelection ||
      session.nativeParentSessionId || session.branchCreationPending || !expectedNativeSessionId ||
      this.dependencies.isBlocked(sessionId) || (owner && !owner.isCurrent())) return;
    const sessionKey = this.dependencies.sessionKey(sessionId);
    if (!/^agent:[^:]+:justdo:[^:]+$/i.test(sessionKey)) return;
    const captured = {
      client, generation: this.dependencies.getGeneration(),
      identity: sourceIdentity(store, sessionId),
      owner,
      confirmedSuccessors: new Set<string>(),
    };
    this.sources.set(sessionId, captured);
    try {
      const result = await client.request<{ session?: Record<string, unknown> }>(
        'sessions.describe', { key: sessionKey },
      );
      const native = result.session;
      if (this.sources.get(sessionId) !== captured || captured.client !== this.dependencies.getClient() ||
        captured.generation !== this.dependencies.getGeneration() ||
        captured.identity !== sourceIdentity(store, sessionId) || (owner && !owner.isCurrent()) ||
        store.getLatestSessionRun(sessionId)?.clientTurnId !== clientTurnId ||
        native?.key !== sessionKey || native.sessionId !== expectedNativeSessionId ||
        typeof native.lifecycleRevision !== 'string' || !native.lifecycleRevision ||
        native.spawnedBy || native.subagentRole || native.inheritedToolAllow ||
        native.inheritedToolDeny || native.toolsAllow) {
        if (this.sources.get(sessionId) === captured) this.sources.delete(sessionId);
        return;
      }
      assertUnboundSessionExecution(native);
      const armed = this.coordinator.arm({
        sessionId, clientTurnId, runId: clientTurnId, sessionKey,
        nativeSessionId: native.sessionId as string,
        lifecycleRevision: native.lifecycleRevision,
        clientGeneration: captured.generation, maxContinuations,
      });
      if (!armed && this.sources.get(sessionId) === captured) this.sources.delete(sessionId);
    } catch {
      // Read-only eligibility failure must not break the user's ordinary send.
      if (this.sources.get(sessionId) === captured) this.sources.delete(sessionId);
    }
  }

  acceptInitialRun(sessionId: string, accepted: CoworkNativeAcceptedBinding): boolean {
    if (!this.sources.get(sessionId)?.owner) return false;
    return this.coordinator.rebindInitialRun({
      sessionId,
      sessionKey: accepted.sessionKey,
      nativeSessionId: accepted.nativeSessionId,
      lifecycleRevision: accepted.lifecycleRevision,
      clientGeneration: accepted.clientGeneration,
      clientTurnId: accepted.clientTurnId,
      runId: accepted.nativeRunId,
    });
  }

  cancel(sessionId: string): void {
    const source = this.sources.get(sessionId);
    const owner = source?.owner;
    const turn = owner ? this.coordinator.getPresentation(sessionId) : null;
    this.sources.delete(sessionId);
    source?.finalResponseWait?.controller.abort();
    if (turn) this.coordinator.cancelTurn(sessionId, turn.chainId);
    else this.coordinator.cancel(sessionId);
  }

  clear(): void {
    for (const source of this.sources.values()) source.finalResponseWait?.controller.abort();
    this.sources.clear();
    this.coordinator.clear();
    for (const [sessionId, presentation] of this.presentations) {
      if (!isAutomaticErrorRetryActive(presentation.phase)) this.presentations.delete(sessionId);
    }
  }

  adoptBusinessRun(
    sessionId: string, predecessorRunId: string, runId: string,
    nativeSessionId: string, businessRetry: boolean,
  ): void {
    const source = this.sources.get(sessionId);
    const previous = this.coordinator.getRunMetadata(predecessorRunId);
    if (!source || !previous || previous.nativeSessionId !== nativeSessionId) return;
    this.coordinator.adoptBusinessRun({
      sessionId, sessionKey: previous.sessionKey, nativeSessionId,
      lifecycleRevision: previous.lifecycleRevision, clientGeneration: source.generation,
      clientTurnId: runId, runId, predecessorRunId, businessRetry,
      maxContinuations: readPublishedRetryBudget(this.dependencies.store),
    });
  }

  getPresentation(sessionId: string): AutomaticErrorRetryPresentation | null {
    return this.presentations.get(sessionId) ?? null;
  }

  observeSettled(sessionId: string, receipt: NativeRunTerminalReceipt): void {
    const source = this.sources.get(sessionId);
    this.coordinator.observeSettled(receipt);
    if (source && this.coordinator.isTechnicalRun(receipt.runId) &&
        this.coordinator.getSettledReceipt(receipt.runId)?.clientGeneration === receipt.clientGeneration) {
      if (source.finalResponseWait?.runId === receipt.runId) source.finalResponseWait.controller.abort();
      this.confirmOwnerSuccessor(source, receipt.runId);
    }
  }

  observeWaitSettled(
    sessionId: string,
    receipt: AutomaticErrorRetryWaitReceipt,
    identity: Pick<AutomaticErrorRetryBinding, 'sessionKey' | 'nativeSessionId' | 'lifecycleRevision'>,
  ): boolean {
    const source = this.sources.get(sessionId);
    this.coordinator.retireWaitSettled(receipt, identity);
    const held = this.coordinator.observeWaitSettled(receipt);
    if (source && this.coordinator.isTechnicalRun(receipt.runId) &&
        this.coordinator.getSettledReceipt(receipt.runId)?.clientGeneration === receipt.clientGeneration)
      this.confirmOwnerSuccessor(source, receipt.runId);
    return held;
  }

  getActivitySnapshot() {
    const sessionIds: string[] = [];
    for (const [sessionId, presentation] of this.presentations) {
      if (isAutomaticErrorRetryActive(presentation.phase)) sessionIds.push(sessionId);
    }
    return { revision: this.revision, sessionIds };
  }

  forgetPresentation(sessionId: string): void {
    this.presentations.delete(sessionId);
  }

  publish(value: Omit<AutomaticErrorRetryPresentation, 'revision'>, notifyLifecycle = true): void {
    const presentation = { ...value, revision: ++this.revision };
    this.presentations.set(presentation.sessionId, presentation);
    const identity = JSON.stringify({ sessionId: presentation.sessionId, chainId: presentation.chainId });
    // The backoff update changes only the deadline. Phase changes publish run metadata.
    const backoffUpdate = presentation.retryAt !== undefined;
    if (!backoffUpdate) {
      let writeFailed = false;
      for (const { runId: _runId, clientTurnId, ...metadata } of presentation.runs) {
        try {
          this.dependencies.store.setSessionRunAutomaticErrorRetry?.(clientTurnId, metadata);
        } catch {
          writeFailed = true;
        }
      }
      if (writeFailed) coworkLog('WARN', 'AutomaticErrorRetry', `Could not persist retry display metadata ${identity}`);
    }
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        if (!window.isDestroyed()) window.webContents.send(AutomaticErrorRetryIpc.Changed, presentation);
      } catch {
        coworkLog('WARN', 'AutomaticErrorRetry', `Could not deliver retry display update ${identity}`);
      }
    }
    if (notifyLifecycle && !backoffUpdate) {
      try {
        this.dependencies.onPresentation?.(presentation);
      } catch {
        coworkLog('WARN', 'AutomaticErrorRetry', `Could not deliver retry lifecycle display update ${identity}`);
      }
    }
  }

  private isCurrent(binding: AutomaticErrorRetryBinding): boolean {
    const owner = this.sources.get(binding.sessionId)?.owner;
    return this.isSourceCurrent(binding) &&
      (!owner || owner.isCurrent()) &&
      readPublishedRetryBudget(this.dependencies.store) > 0 &&
      !this.dependencies.isBlocked(binding.sessionId);
  }

  private isSourceCurrent(binding: AutomaticErrorRetryBinding): boolean {
    const source = this.sources.get(binding.sessionId);
    return !!source && source.client === this.dependencies.getClient() &&
      source.generation === binding.clientGeneration &&
      source.generation === this.dependencies.getGeneration() &&
      source.identity === sourceIdentity(this.dependencies.store, binding.sessionId);
  }

  private async launch(request: AutomaticErrorRetryLaunchRequest) {
    const { binding, predecessorRunId, runId } = request;
    const { store } = this.dependencies;
    const sessionId = binding.sessionId;
    const source = this.sources.get(sessionId);
    const owner = source?.owner;
    let sent = false;
    let finalResponseController: AbortController | undefined;
    let admissionTimer: ReturnType<typeof setTimeout> | undefined;
    let observingFinalResponse = false;
    try {
      request.assertCurrent();
      assertStorageExecutionAdmission();
      await this.dependencies.prepare(sessionId);
      request.assertCurrent();
      const client = this.dependencies.getClient();
      if (!client || !source) return { status: 'rejected' as const };
      const predecessor = this.coordinator.getPresentation(sessionId)?.runs.find(run => run.runId === predecessorRunId);
      const predecessorClientTurnId = predecessor?.clientTurnId ?? predecessorRunId;
      const previousTerminal = this.coordinator.getSettledReceipt(predecessorRunId);
      const requiresNativeHead = owner || request.ruleId === SESSION_READER_RETRY_RULE_ID ||
        (previousTerminal && ('source' in previousTerminal ||
          previousTerminal.observedFailureCode === CONTEXT_OVERFLOW_ERROR_CODE ||
          previousTerminal.observedFailureCode === REPLY_GENERATION_EXHAUSTED_CODE));
      let releaseDeadline: number | undefined;
      let native: Record<string, unknown>;
      for (;;) {
        const remaining = releaseDeadline === undefined ? undefined : releaseDeadline - Date.now();
        if (remaining !== undefined && remaining <= 0) return { status: 'rejected' as const };
        const { session: entry } = await client.request<{ session?: Record<string, unknown> }>(
          'sessions.describe', { key: binding.sessionKey },
          { signal: request.signal, timeoutMs: remaining },
        );
        request.assertCurrent();
        if (releaseDeadline !== undefined && Date.now() >= releaseDeadline) return { status: 'rejected' as const };
        if (entry?.key !== binding.sessionKey || entry.sessionId !== binding.nativeSessionId ||
            entry.lifecycleRevision !== binding.lifecycleRevision || entry.spawnedBy ||
            entry.subagentRole || entry.inheritedToolAllow ||
            entry.inheritedToolDeny || entry.toolsAllow ||
            ((requiresNativeHead || releaseDeadline !== undefined) && entry.lastRunId !== predecessorClientTurnId) ||
            !Array.isArray(entry.activeRunIds)) return { status: 'rejected' as const };
        assertUnboundSessionExecution(entry);
        if (!owner && binding.lifecycleRevision && entry.lastRunId === predecessorClientTurnId) {
          const goal = isRecord(entry.goal) ? entry.goal : undefined;
          const continuation = isRecord(entry.goalContinuation) ? entry.goalContinuation : undefined;
          const receipt = continuation?.predecessor;
          if (goal?.status === SessionGoalStatus.Active && typeof goal.id === 'string' && goal.id &&
              isRecord(receipt) && receipt.retryableFailure === true && receipt.executionSettled === true &&
              receipt.goalId === goal.id && receipt.sessionId === binding.nativeSessionId &&
              receipt.lifecycleRevision === binding.lifecycleRevision && receipt.runId === predecessorClientTurnId &&
              (receipt.runId === predecessorRunId || receipt.executionRunId === predecessorRunId)) {
            // Return the settled predecessor to Goal through the existing no-send handoff.
            return { status: 'rejected' as const };
          }
        }
        if (entry.activeRunIds.length === 0) {
          native = entry;
          break;
        }
        // Whole-run settlement can arrive before Gateway releases the same
        // execution slot. A competing owner or changed native head ends recovery.
        if (!previousTerminal || entry.lastRunId !== predecessorClientTurnId ||
            entry.activeRunIds.length !== 1 || entry.activeRunIds[0] !== predecessorRunId)
          return { status: 'rejected' as const };
        releaseDeadline ??= Date.now() + PREDECESSOR_RELEASE_TIMEOUT_MS;
        const pause = Math.min(PREDECESSOR_RELEASE_POLL_MS, releaseDeadline - Date.now());
        if (pause <= 0) return { status: 'rejected' as const };
        await delay(pause, undefined, { signal: request.signal });
        request.assertCurrent();
      }
      assertStorageExecutionAdmission();
      this.dependencies.beforeSuccessor(sessionId, predecessorRunId);
      const previous = store.getSessionRunByClientTurnId(predecessorClientTurnId);
      if (previous?.state === 'running') store.finishSessionRun(previous.id, 'failed', previousTerminal?.endedAt ?? Date.now());
      store.beginSessionRun({ sessionId, clientTurnId: runId, startedAt: Date.now() });
      const presentation = this.coordinator.getPresentation(sessionId);
      if (presentation) this.publish(presentation);
      if (!owner && !this.dependencies.adoptTechnicalRun(
        sessionId, predecessorRunId, runId, binding.nativeSessionId,
        native.goal == null && native.lastRunId === predecessorClientTurnId,
      ))
        throw Object.assign(new Error('The business execution owner changed.'), { requestSent: false });
      this.dependencies.beginRun(sessionId, binding, runId);
      request.assertCurrent();
      if (owner) {
        if (!binding.lifecycleRevision) throw new Error('The native lifecycle revision is unavailable.');
        owner.prepareSuccessor({
          sessionKey: binding.sessionKey, nativeSessionId: binding.nativeSessionId,
          lifecycleRevision: binding.lifecycleRevision, clientGeneration: binding.clientGeneration,
          predecessorRunId, runId, attempt: request.attempt,
        });
        request.assertCurrent();
      }
      finalResponseController = new AbortController();
      let acknowledge!: (value: Record<string, unknown>) => void;
      const admission = new Promise<Record<string, unknown>>((resolve, reject) => {
        acknowledge = resolve;
        admissionTimer = setTimeout(() => reject(new Error('Automatic continuation admission was not confirmed.')),
          SUCCESSOR_ADMISSION_TIMEOUT_MS);
      });
      const isAdmission = (value: Record<string, unknown>) =>
        value.runId === runId && (value.status === 'accepted' || value.status === 'in_flight');
      sent = true;
      const finalResponse = client.request<Record<string, unknown>>('agent', {
        sessionKey: binding.sessionKey,
        expectedExistingSessionId: binding.nativeSessionId,
        expectedExistingSessionLifecycleRevision: binding.lifecycleRevision,
        agentId: store.getSession(sessionId)?.agentId,
        message: request.fixedPrompt,
        inputProvenance: { kind: 'internal_system', sourceTool: 'execution-error-retry' },
        deliver: false, suppressPromptPersistence: true, idempotencyKey: runId,
        ...(owner ? { channel: 'webchat' } : {}),
      }, {
        expectFinal: true,
        signal: finalResponseController.signal,
        onAccepted: value => {
          const receipt = value as Record<string, unknown> | null;
          if (receipt?.sessionKey === binding.sessionKey && isAdmission(receipt)) acknowledge(receipt);
        },
      });
      const receipt = await Promise.race([admission, finalResponse]);
      clearTimeout(admissionTimer);
      if (client !== this.dependencies.getClient() || !this.isSourceCurrent(binding))
        return { status: 'unknown' as const };
      if (!isAdmission(receipt)) {
        this.dependencies.unknown(sessionId, runId);
        return { status: 'unknown' as const };
      }
      this.dependencies.confirmed(sessionId, runId);
      this.confirmOwnerSuccessor(source, runId);
      if (!this.coordinator.getSettledReceipt(runId) && this.isSourceCurrent(binding)) {
        const pending = { runId, controller: finalResponseController };
        source.finalResponseWait?.controller.abort();
        source.finalResponseWait = pending;
        observingFinalResponse = true;
        const reconcile = (): void => {
          if (source.finalResponseWait !== pending) return;
          delete source.finalResponseWait;
          // Commit the acceptance before a final response that arrived with the ACK can query it.
          setImmediate(() => {
            if (!pending.controller.signal.aborted && this.isSourceCurrent(binding) &&
                !this.coordinator.getSettledReceipt(runId)) this.dependencies.finalResponseObserved(sessionId, runId);
          });
        };
        // The command's final transport response only wakes the exact wait
        // lookup. Execution settlement still belongs to the native receipt.
        void finalResponse.then(result => {
          if (result.runId === runId && !isAdmission(result)) reconcile();
          else if (source.finalResponseWait === pending) delete source.finalResponseWait;
        }, reconcile).catch(() => {});
      }
      return { status: 'accepted' as const };
    } catch (error) {
      const rejected = !sent || (error instanceof Error &&
        (error as Error & { requestSent?: boolean }).requestSent === false) ||
        (this.dependencies.isResponseError(error) &&
          ['INVALID_REQUEST', 'FORBIDDEN', 'UNAUTHORIZED'].includes(
            String((error as { gatewayCode?: unknown }).gatewayCode)));
      if (rejected) {
        owner?.rejectSuccessor(runId);
        this.dependencies.rejected(sessionId, runId, predecessorRunId);
        const timing = store.getSessionRunByClientTurnId(runId);
        if (timing?.state === 'running') store.finishSessionRun(timing.id, 'failed', Date.now());
        return { status: 'rejected' as const };
      }
      if (this.isSourceCurrent(binding)) this.dependencies.unknown(sessionId, runId);
      return { status: 'unknown' as const };
    } finally {
      clearTimeout(admissionTimer);
      if (!observingFinalResponse) finalResponseController?.abort();
    }
  }

  private confirmOwnerSuccessor(source: { owner?: CoworkAutomaticErrorRetryOwner; confirmedSuccessors: Set<string> }, runId: string): void {
    if (!source.owner || source.confirmedSuccessors.has(runId)) return;
    source.confirmedSuccessors.add(runId);
    source.owner.confirmSuccessor(runId);
  }
}
