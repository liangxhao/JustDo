import {
  EngineStartupOutcome,
  type EngineStartupProgress,
  EngineStartupStage,
} from '../../../shared/openclaw/engineStartupProgress';
import { EnginePhase, type OpenClawEngineStatus } from '../../../shared/openclaw/engineStatus';

const MAX_STARTUP_STEPS = 32;

/** Display evidence for the current attempt. It never grants engine admission. */
export class EngineStartupProgressTracker {
  private snapshot?: EngineStartupProgress;
  private nextAttemptId = 0;
  private verifyAdmission = false;
  private initialAdmissionId?: number;
  private onChanged?: (snapshot: EngineStartupProgress) => void;

  bind(onChanged: (snapshot: EngineStartupProgress) => void): void {
    this.onChanged = onChanged;
    if (this.snapshot) onChanged(this.snapshot);
  }

  requireAdmission(): void {
    this.verifyAdmission = true;
  }

  get activeId(): number | undefined {
    return this.snapshot?.outcome === undefined ? this.snapshot?.attemptId : undefined;
  }

  get activeStage(): EngineStartupStage | undefined {
    const step = this.snapshot?.steps.at(-1);
    return step?.finishedAt === undefined ? step?.stage : undefined;
  }

  startStage(stage: EngineStartupStage): number {
    const attemptId = this.activeId;
    if (attemptId !== undefined) {
      this.advance(attemptId, stage);
      return attemptId;
    }
    return this.startAttempt(stage);
  }

  startAttempt(stage: EngineStartupStage): number {
    const startedAt = Date.now();
    const id = ++this.nextAttemptId;
    this.publish({ attemptId: id, startedAt, steps: [{ stage, startedAt }] });
    return id;
  }

  advance(attemptId: number | undefined, stage: EngineStartupStage, observedAt = Date.now()): void {
    const snapshot = this.active(attemptId);
    if (!snapshot || this.activeStage === stage) return;
    const startedAt = this.stepTime(snapshot, observedAt);
    this.publish({
      ...snapshot,
      steps: [...this.closeStep(snapshot, startedAt), { stage, startedAt }].slice(-MAX_STARTUP_STEPS),
    });
  }

  completeStep(attemptId: number, stage: EngineStartupStage): void {
    const snapshot = this.active(attemptId);
    if (!snapshot || this.activeStage !== stage) return;
    this.publish({ ...snapshot, steps: this.closeStep(snapshot, this.stepTime(snapshot, Date.now())) });
  }

  gatewayRunning(): void {
    const attemptId = this.activeId;
    if (attemptId === undefined) return;
    if (this.verifyAdmission || this.initialAdmissionId === attemptId) {
      this.advance(attemptId, EngineStartupStage.VerifyingPermissions);
    } else {
      this.finish(attemptId, EngineStartupOutcome.Ready);
    }
  }

  async trackInitialAdmission(attemptId: number, prepare: () => Promise<OpenClawEngineStatus>): Promise<OpenClawEngineStatus> {
    if (!this.active(attemptId)) return prepare();
    this.initialAdmissionId = attemptId;
    this.advance(attemptId, EngineStartupStage.WaitingForConfiguration);
    let status: OpenClawEngineStatus | undefined;
    try {
      status = await prepare();
      return status;
    } finally {
      this.initialAdmissionId = undefined;
      this.finish(attemptId, status?.phase === EnginePhase.Running
        ? EngineStartupOutcome.Ready : EngineStartupOutcome.Failed);
    }
  }

  finish(attemptId: number | undefined, outcome: EngineStartupOutcome): void {
    const snapshot = this.active(attemptId);
    if (!snapshot) return;
    const finishedAt = this.stepTime(snapshot, Date.now());
    this.publish({ ...snapshot, steps: this.closeStep(snapshot, finishedAt), finishedAt, outcome });
  }

  private active(attemptId: number | undefined): EngineStartupProgress | undefined {
    return attemptId !== undefined && this.activeId === attemptId ? this.snapshot : undefined;
  }

  private stepTime(snapshot: EngineStartupProgress, observedAt: number): number {
    const step = snapshot.steps.at(-1);
    return Math.max(observedAt, step?.finishedAt ?? step?.startedAt ?? snapshot.startedAt);
  }

  private closeStep(snapshot: EngineStartupProgress, finishedAt: number): EngineStartupProgress['steps'] {
    const step = snapshot.steps.at(-1);
    return step && step.finishedAt === undefined
      ? [...snapshot.steps.slice(0, -1), { ...step, finishedAt }]
      : snapshot.steps;
  }

  private publish(snapshot: EngineStartupProgress): void {
    this.snapshot = snapshot;
    this.onChanged?.(snapshot);
  }
}
