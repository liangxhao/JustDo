import {
  AutomaticErrorRetryDisposition as Disposition,
  AutomaticErrorRetryPhase as Phase,
  type AutomaticErrorRetryPresentation,
  type AutomaticErrorRetryRunMetadata,
} from '@shared/cowork/automaticErrorRetry';
import type { SessionRunTiming } from '@shared/cowork/sessionRun';
import { normalizeMessageSessionKey } from '@shared/openclaw/messageDomain';

import type { AssistantTurn } from '../model/chat-transcript-state';
import {
  hasExactFinalRetryTiming,
  isFinalRetryTiming,
  isRetryFailureMessage,
  isRetryFailureTurn,
  retryMessageRunId,
} from '../pipeline/automatic-error-retry-display';

type Binding = { sessionKey: string; nativeSessionId: string | null };
type RetryApi = {
  getAutomaticErrorRetry(sessionId: string): Promise<{
    success: boolean;
    presentation?: AutomaticErrorRetryPresentation | null;
    presentations?: AutomaticErrorRetryPresentation[];
  }>;
  onAutomaticErrorRetryChanged(callback: (value: AutomaticErrorRetryPresentation) => void): () => void;
};

const HYDRATION_TIMEOUT_MS = 5_000;

function matchesBinding(run: AutomaticErrorRetryRunMetadata, binding: Binding): boolean {
  return run.nativeSessionId === binding.nativeSessionId &&
    normalizeMessageSessionKey(run.sessionKey) === normalizeMessageSessionKey(binding.sessionKey);
}

function confirmsRetrySuccessor(timing: SessionRunTiming): boolean {
  return isFinalRetryTiming(timing) || (timing.state === 'completed' && Boolean(timing.executionTiming));
}

function failedRunIds(messages: unknown[], turn: AssistantTurn | null): Set<string> {
  const runs = new Set<string>();
  for (const message of messages) {
    const runId = retryMessageRunId(message);
    if (runId && isRetryFailureMessage(message)) runs.add(runId);
  }
  if (turn && isRetryFailureTurn(turn)) runs.add(turn.runId);
  return runs;
}

/** View-owned metadata projection. Never changes transcript state or execution outcomes. */
export class AutomaticErrorRetryPresentationController {
  private sessionId: string | null = null;
  private generation = 0;
  private snapshots = new Map<string, AutomaticErrorRetryPresentation>();
  private supersededRuns = new Map<string, AutomaticErrorRetryRunMetadata>();
  private refreshedRunIds = new Set<string>();
  private removeListener?: () => void;
  private hydrationTimer?: ReturnType<typeof setTimeout>;
  private loading = false;
  private api?: RetryApi;

  constructor(private readonly changed: () => void, private readonly readApi: () => RetryApi | undefined =
    () => typeof window === 'undefined' ? undefined : window.electron?.cowork) {}

  get hydrating(): boolean { return this.loading; }

  selectSession(sessionId: string | null): void {
    if (this.sessionId === sessionId) return;
    this.dispose();
    this.sessionId = sessionId;
    this.api = this.readApi();
    if (!sessionId || !this.api?.getAutomaticErrorRetry || !this.api.onAutomaticErrorRetryChanged) return;
    const generation = this.generation;
    this.loading = true;
    this.removeListener = this.api.onAutomaticErrorRetryChanged(value => this.accept(value));
    this.hydrationTimer = setTimeout(() => {
      if (generation !== this.generation) return;
      this.loading = false;
      this.changed();
    }, HYDRATION_TIMEOUT_MS);
    void this.readSnapshots().catch(() => {}).finally(() => {
      if (generation !== this.generation) return;
      clearTimeout(this.hydrationTimer);
      this.loading = false;
      this.changed();
    });
  }

  private async readSnapshots(): Promise<void> {
    const { api, sessionId, generation } = this;
    if (!api || !sessionId) return;
    const result = await api.getAutomaticErrorRetry(sessionId);
    if (generation !== this.generation || !result.success) return;
    for (const value of result.presentations ?? (result.presentation ? [result.presentation] : [])) this.accept(value);
  }

  refreshSettledChain(binding: Binding, timings: readonly SessionRunTiming[]): void {
    if (this.loading || !this.api?.getAutomaticErrorRetry || !binding.nativeSessionId) return;
    let settled: SessionRunTiming | undefined;
    for (let index = timings.length - 1; index >= 0; index--) {
      const timing = timings[index];
      const retry = timing.automaticErrorRetry;
      if (timing.sessionId === this.sessionId && confirmsRetrySuccessor(timing) &&
          retry?.predecessorRunId && matchesBinding(retry, binding)) {
        settled = timing;
        break;
      }
    }
    const retry = settled?.automaticErrorRetry;
    if (!settled || !retry?.predecessorRunId) return;
    const runId = settled.rootRunId ?? settled.clientTurnId;
    if (this.refreshedRunIds.has(runId)) return;
    const snapshot = this.snapshots.get(retry.chainId);
    const lastRun = snapshot?.runs[snapshot.runs.length - 1];
    if (snapshot && lastRun?.runId === runId && lastRun.disposition === Disposition.Final &&
        snapshot.runs.some(run => run.runId === retry.predecessorRunId && run.disposition === Disposition.Superseded)) return;
    // A timing proves the final link. Main retains the complete chain even when
    // its earlier live notifications did not reach this view.
    this.refreshedRunIds.add(runId);
    void this.readSnapshots().catch(() => {});
  }

  private accept(value: AutomaticErrorRetryPresentation): void {
    if (value.sessionId !== this.sessionId || !Number.isSafeInteger(value.revision) ||
      !Array.isArray(value.runs)) return;
    let hiddenChanged = false;
    for (const run of value.runs) {
      if (run.disposition !== Disposition.Superseded || this.supersededRuns.has(run.runId)) continue;
      // Durable history has revision zero. Confirmed supersession can fill a
      // gap in a newer live snapshot without replacing its progress.
      this.supersededRuns.set(run.runId, run);
      hiddenChanged = true;
    }
    const previous = this.snapshots.get(value.chainId);
    const newer = !previous || previous.revision < value.revision;
    if (newer) this.snapshots.set(value.chainId, value);
    if (newer || hiddenChanged) this.changed();
  }

  private latestSnapshot(binding: Binding): AutomaticErrorRetryPresentation | undefined {
    let latest: AutomaticErrorRetryPresentation | undefined;
    for (const snapshot of this.snapshots.values()) {
      if ((!latest || snapshot.revision > latest.revision) && snapshot.runs.some(run => matchesBinding(run, binding)))
        latest = snapshot;
    }
    return latest;
  }

  hiddenRuns(
    binding: Binding, messages: unknown[], turn: AssistantTurn | null, timings: readonly SessionRunTiming[] = [],
  ): ReadonlySet<string> {
    const hidden = new Set<string>();
    if (!binding.nativeSessionId) return hidden;
    for (const [runId, run] of this.supersededRuns) {
      if (matchesBinding(run, binding)) hidden.add(runId);
    }
    for (const timing of timings) {
      const retry = timing.automaticErrorRetry;
      if (!retry || timing.sessionId !== this.sessionId || !matchesBinding(retry, binding)) continue;
      if (retry.disposition === Disposition.Superseded) hidden.add(timing.rootRunId ?? timing.clientTurnId);
      // The latest timing can arrive before the predecessor's updated receipt.
      if (confirmsRetrySuccessor(timing) && retry.predecessorRunId)
        hidden.add(retry.predecessorRunId);
    }
    const snapshot = this.latestSnapshot(binding);
    if (!snapshot) return hidden;
    const failedRuns = failedRunIds(messages, turn);
    for (const run of snapshot.runs) {
      if (!matchesBinding(run, binding)) continue;
      if ((run.disposition === Disposition.Pending ||
          (run.disposition === Disposition.Candidate && failedRuns.has(run.runId))) &&
          !hasExactFinalRetryTiming(snapshot.sessionId, run, timings)) {
        hidden.add(run.runId);
      }
    }
    return hidden;
  }

  checkingRuns(
    binding: Binding, messages: unknown[], turn: AssistantTurn | null, timings: readonly SessionRunTiming[] = [],
  ): ReadonlySet<string> {
    if (!this.loading) return new Set();
    const checking = failedRunIds(messages, turn);
    for (const timing of timings) {
      const retry = timing.automaticErrorRetry;
      if (timing.sessionId === this.sessionId && retry && matchesBinding(retry, binding) && isFinalRetryTiming(timing))
        checking.delete(timing.rootRunId ?? timing.clientTurnId);
    }
    const latest = this.latestSnapshot(binding);
    // A live snapshot can settle the display before the initial read resolves.
    for (const snapshot of this.snapshots.values()) {
      for (const run of snapshot.runs) {
        if (matchesBinding(run, binding) && (snapshot === latest ||
          run.disposition === Disposition.Final || run.disposition === Disposition.Superseded)) {
          checking.delete(run.runId);
        }
      }
    }
    return checking;
  }

  progress(
    binding: Binding, hiddenRuns: ReadonlySet<string>, timings: readonly SessionRunTiming[] = [],
  ): AutomaticErrorRetryPresentation | undefined {
    const value = this.latestSnapshot(binding);
    if (!value || hasExactFinalRetryTiming(value.sessionId, value.runs[value.runs.length - 1], timings)) return;
    if (value.runs.some(run =>
      matchesBinding(run, binding) &&
      ([Phase.Checking, Phase.Preparing, Phase.Running].some(phase => phase === value.phase) ||
        (value.phase === Phase.Eligible && run.disposition === Disposition.Candidate && hiddenRuns.has(run.runId)) ||
        ((value.phase === Phase.Unknown || value.phase === Phase.Cancelled) && run.disposition === Disposition.Pending)),
    )) return value;
  }

  dispose(): void {
    this.generation++;
    this.removeListener?.();
    this.removeListener = undefined;
    clearTimeout(this.hydrationTimer);
    this.snapshots.clear();
    this.supersededRuns.clear();
    this.refreshedRunIds.clear();
    this.loading = false;
    this.sessionId = null;
  }
}
