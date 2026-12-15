import {
  BROWSER_TOOL_NAME,
  type BrowserExecutionRun,
  type BrowserReleasedEvent,
  type BrowserRevokedEvent,
  readBrowserExecutionRun,
} from './browserExecutionContract.js';

const MAX_RUNS = 4_096;
const MAX_CALLS = 8_192;
const UNAVAILABLE = 'The browser call has no current native execution authority.';

type NativeEntry = { sessionId?: string; lifecycleRevision?: string; pluginOwnerId?: string };
type PreparedEntry = {
  entry: NativeEntry | undefined;
  source(): void;
  release(): void;
};
type RunContext = Omit<Partial<BrowserExecutionRun>, 'trigger'> & {
  trigger?: string;
  toolAuthority?: { allows(name: string): boolean; assertActive(): void };
  hookInvocation?: { assertActive(): void };
};
type ToolContext = {
  sessionKey?: string;
  sessionId?: string;
  runId?: string;
  toolCallId?: string;
  abortSignal?: AbortSignal;
  requester?: { deviceId?: string };
};
type Run = {
  identity: BrowserExecutionRun & { lifecycleRevision: string | null };
  admissionRevision: number;
  nativeOwnerPluginId?: string;
  usedCallIds: Set<string>;
  cancellationListeners: Map<AbortSignal, () => void>;
  prepared?: Pick<PreparedEntry, 'source' | 'release'>;
};
type Call = {
  run: Run;
  toolCallId: string;
  requesterDeviceId?: string;
  signal?: AbortSignal;
  claimed: boolean;
};

export type AdmittedBrowserCall = {
  run: BrowserExecutionRun;
  admissionRevision: number;
  nativeOwnerPluginId?: string;
  toolCallId: string;
  requesterDeviceId?: string;
  signal?: AbortSignal;
  assertCurrent(): void;
  retainCancellation(signal?: AbortSignal): void;
  release(): void;
};

const runKey = (
  identity: Pick<BrowserExecutionRun, 'sessionKey' | 'sessionId' | 'runId'>,
): string => JSON.stringify([identity.sessionKey, identity.sessionId, identity.runId]);

const callKey = (sessionKey: string, sessionId: string, toolCallId: string): string =>
  JSON.stringify([sessionKey, sessionId, toolCallId]);

const isDesktopSession = (sessionKey: string): boolean =>
  /^justdo:[^:]+$/u.test(sessionKey) || /^agent:[^:]+:justdo:[^:]+$/u.test(sessionKey);

// Session-key syntax limits the directory candidate. It never grants execution;
// only native trigger, exact incarnation, final tool authority and invocation do.
export const isBrowserSessionCandidate = (sessionKey: string): boolean =>
  isDesktopSession(sessionKey) || /^agent:[^:\s]+:[^\s]+$/u.test(sessionKey);

export class BrowserRunAdmission {
  private active = false;
  private readonly runs = new Map<string, Run>();
  private readonly calls = new Map<string, Call>();
  private readonly closedRuns = new Set<string>();
  private readonly preparing = new Map<string, object>();

  constructor(
    private readonly prepareNativeEntry: (sessionKey: string) => Promise<PreparedEntry>,
    private readonly onRelease: (event: BrowserReleasedEvent) => void,
    private readonly onRevoke: (event: BrowserRevokedEvent) => void,
  ) {}

  activate(): void {
    this.active = true;
  }

  revokeAll(): void {
    this.active = false;
    this.preparing.clear();
    for (const run of [...this.runs.values()]) this.closeRun(run, 'revoked');
    this.calls.clear();
  }

  async observeRun(context: RunContext): Promise<void> {
    if (!this.active) return;
    const observed = readBrowserExecutionRun(context);
    if (!observed || !isBrowserSessionCandidate(observed.sessionKey)) return;
    if (observed.trigger === 'user' && /^agent:[^:]+:cron:/u.test(observed.sessionKey)) return;
    const key = runKey(observed);
    if (this.closedRuns.has(key)) return;
    const hookIsCurrent = () => {
      try {
        context.hookInvocation?.assertActive();
        return true;
      } catch {
        return false;
      }
    };
    if (!hookIsCurrent()) return;
    const assertToolAuthority = () => {
      const authority = context.toolAuthority;
      authority?.assertActive();
      if (!authority?.allows(BROWSER_TOOL_NAME)) throw new Error(UNAVAILABLE);
    };
    const matchesRun = (run: Run) =>
      run.identity.trigger === observed.trigger &&
      run.identity.workspaceDir === observed.workspaceDir &&
      run.identity.jobId === observed.jobId &&
      (observed.lifecycleRevision === undefined ||
        run.identity.lifecycleRevision === observed.lifecycleRevision);
    const previous = this.runs.get(key);
    if (previous?.prepared) {
      try {
        assertToolAuthority();
        if (!matchesRun(previous)) throw new Error(UNAVAILABLE);
        this.assertRunCurrent(previous);
      } catch {
        this.closeRun(previous, 'revoked');
      }
      return;
    }
    if (
      (this.runs.size >= MAX_RUNS && !previous) ||
      (this.preparing.size >= MAX_RUNS && !this.preparing.has(key))
    ) return;
    const preparation = {};
    this.preparing.set(key, preparation);
    let prepared: PreparedEntry | undefined;
    try {
      // This capability closes at hook return. Do not retain it for execution.
      assertToolAuthority();
      prepared = await this.prepareNativeEntry(observed.sessionKey);
      if (this.preparing.get(key) !== preparation || !hookIsCurrent()) return;
      assertToolAuthority();
      const { entry, source, release } = prepared;
      source();
      if (entry?.sessionId !== observed.sessionId) throw new Error(UNAVAILABLE);
      if (
        observed.lifecycleRevision !== undefined &&
        observed.lifecycleRevision !== (entry.lifecycleRevision ?? null)
      )
        throw new Error(UNAVAILABLE);
      const delegated = observed.trigger !== 'cron' && !isDesktopSession(observed.sessionKey);
      if (delegated && !entry.lifecycleRevision) throw new Error(UNAVAILABLE);
      const identity = { ...observed, lifecycleRevision: entry.lifecycleRevision ?? null };
      if (
        previous &&
        (previous.identity.lifecycleRevision !== identity.lifecycleRevision || !matchesRun(previous))
      )
        throw new Error(UNAVAILABLE);
      if (this.runs.size >= MAX_RUNS && !previous) throw new Error(UNAVAILABLE);
      const admissionRevision = previous ? previous.admissionRevision + 1 : 1;
      if (!Number.isSafeInteger(admissionRevision)) throw new Error(UNAVAILABLE);
      this.runs.set(key, {
        identity,
        admissionRevision,
        nativeOwnerPluginId: entry.pluginOwnerId,
        // A new authorized attempt must never replay an earlier invocation.
        usedCallIds: previous?.usedCallIds ?? new Set(),
        cancellationListeners: new Map(),
        prepared: { source, release },
      });
      prepared = undefined;
    } catch {
      const previous = this.runs.get(key);
      if (previous && this.preparing.get(key) === preparation) this.closeRun(previous, 'revoked');
    } finally {
      prepared?.release();
      if (this.preparing.get(key) === preparation) this.preparing.delete(key);
    }
  }

  prepareToolCall(context: ToolContext): void {
    // A delayed old hook cannot bind an already-retired source to a successor.
    context.abortSignal?.throwIfAborted();
    const run = this.findRun(context);
    this.assertRunCurrent(run);
    const toolCallId = context.toolCallId;
    if (!toolCallId || toolCallId.length > 512 || /[\u0000-\u001f\u007f]/u.test(toolCallId))
      throw new Error(UNAVAILABLE);
    const key = callKey(run.identity.sessionKey, run.identity.sessionId, toolCallId);
    if (
      this.calls.has(key) ||
      run.usedCallIds.has(toolCallId) ||
      run.usedCallIds.size >= MAX_CALLS ||
      this.calls.size >= MAX_CALLS
    )
      throw new Error(UNAVAILABLE);
    this.retainRunCancellation(run, context.abortSignal);
    run.usedCallIds.add(toolCallId);
    this.calls.set(key, {
      run,
      toolCallId,
      requesterDeviceId: context.requester?.deviceId,
      signal: context.abortSignal,
      claimed: false,
    });
  }

  claimToolCall(
    sessionKey: string,
    sessionId: string,
    toolCallId: string,
    assertInvocationCurrent: () => void,
  ): AdmittedBrowserCall {
    const key = callKey(sessionKey, sessionId, toolCallId);
    const call = this.calls.get(key);
    if (!call || call.claimed) throw new Error(UNAVAILABLE);
    const assertCurrent = () => {
      assertInvocationCurrent();
      this.assertRunCurrent(call.run);
      call.signal?.throwIfAborted();
      if (this.calls.get(key) !== call) throw new Error(UNAVAILABLE);
    };
    assertCurrent();
    call.claimed = true;
    return {
      run: call.run.identity,
      admissionRevision: call.run.admissionRevision,
      nativeOwnerPluginId: call.run.nativeOwnerPluginId,
      toolCallId,
      requesterDeviceId: call.requesterDeviceId,
      signal: call.signal,
      assertCurrent,
      retainCancellation: signal => {
        assertCurrent();
        this.retainRunCancellation(call.run, signal);
      },
      release: () => {
        if (this.calls.get(key) === call) this.calls.delete(key);
      },
    };
  }

  finishToolCall(context: ToolContext): void {
    if (!context.sessionKey || !context.sessionId || !context.toolCallId) return;
    const key = callKey(context.sessionKey, context.sessionId, context.toolCallId);
    const call = this.calls.get(key);
    if (call?.run.identity.runId === context.runId) this.calls.delete(key);
  }

  observeLifecycle(event: {
    sessionKey?: string;
    sessionId?: string;
    runId?: string;
    stream?: string;
    data?: Record<string, unknown>;
  }): void {
    if (
      event.stream !== 'lifecycle' ||
      event.data?.executionSettled !== true ||
      !['end', 'error'].includes(String(event.data.phase))
    )
      return;
    const run = this.findRunOrNull(event);
    if (run) {
      this.closeRun(run, 'settled', event.data.phase === 'error' || event.data.aborted === true);
    } else if (event.sessionKey && event.sessionId && event.runId) {
      const key = runKey({ sessionKey: event.sessionKey, sessionId: event.sessionId, runId: event.runId });
      if (this.preparing.has(key)) this.retireKey(key);
    }
  }

  private findRunOrNull(context: ToolContext): Run | undefined {
    return context.sessionKey && context.sessionId && context.runId
      ? this.runs.get(
          runKey({
            sessionKey: context.sessionKey,
            sessionId: context.sessionId,
            runId: context.runId,
          }),
        )
      : undefined;
  }

  private findRun(context: ToolContext): Run {
    const run = this.findRunOrNull(context);
    if (!run) throw new Error(UNAVAILABLE);
    return run;
  }

  private assertRunCurrent(run: Run): void {
    if (!this.active || !run.prepared || this.runs.get(runKey(run.identity)) !== run)
      throw new Error(UNAVAILABLE);
    try {
      run.prepared.source();
    } catch {
      this.closeRun(run, 'revoked');
      throw new Error(UNAVAILABLE);
    }
  }

  private retainRunCancellation(run: Run, signal?: AbortSignal): void {
    if (!signal) return;
    // An armed upload/dialog can outlive the tool response. Its native source
    // cancellation must still revoke Main's effect authority before a terminal
    // arrives. Native tool-generation cleanup also aborts this signal after a
    // successful attempt, so retain identity until the actual settled terminal.
    const revoke = () => this.revokeEffects(run);
    if (!run.cancellationListeners.has(signal) && !signal.aborted) {
      const remove = () => signal.removeEventListener('abort', revoke);
      run.cancellationListeners.set(signal, remove);
      signal.addEventListener('abort', revoke, { once: true });
    }
    if (signal.aborted) {
      revoke();
      signal.throwIfAborted();
    }
  }

  private invalidateEffects(run: Run): void {
    const prepared = run.prepared;
    if (!prepared) return;
    run.prepared = undefined;
    prepared.release();
    for (const remove of run.cancellationListeners.values()) remove();
    run.cancellationListeners.clear();
    for (const [key, call] of this.calls) {
      if (call.run === run) this.calls.delete(key);
    }
  }

  private revokeEffects(run: Run): void {
    if (!run.prepared || this.runs.get(runKey(run.identity)) !== run) return;
    this.invalidateEffects(run);
    this.onRevoke({ run: run.identity, admissionRevision: run.admissionRevision });
  }

  private closeRun(run: Run, reason: BrowserReleasedEvent['reason'], discardPages = true): void {
    const key = runKey(run.identity);
    if (this.runs.get(key) !== run) return;
    this.runs.delete(key);
    this.invalidateEffects(run);
    this.retireKey(key);
    this.onRelease({ run: run.identity, reason, discardPages });
  }

  private retireKey(key: string): void {
    this.preparing.delete(key);
    this.closedRuns.add(key);
    // Tombstones are an additional replay guard, not the retained invocation
    // authority. Native v2 still rejects every effect after its run closes.
    if (this.closedRuns.size > MAX_RUNS) {
      const oldest = this.closedRuns.values().next().value;
      if (oldest) this.closedRuns.delete(oldest);
    }
  }
}
