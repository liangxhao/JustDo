import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  StorageRelocationError,
  type StorageRelocationFailure,
  type StorageRelocationPlan,
  StorageRelocationPlanState,
  type StorageRelocationResult,
  type StorageRelocationStatus,
} from '../../shared/storage/storageRelocation';
import { findFileSystemErrorDetails } from '../core/filesystem/managedDirectoryOperations';
import {
  assertCanonicalDirectory,
  bindInitialStorageRoot,
  isCurrentRelocationSource,
  isCurrentRelocationTarget,
  isRelocationRootPath,
  isTerminalRelocationStage,
  pathsOverlap,
  readRelocationJournal,
  readStorageDirectoryIdentity,
  readStorageLocator,
  readStorageLocatorMetadata,
  readStorageRootIdentity,
  recoverInitialStorageBinding,
  RELOCATION_SOURCE_CLEANUP_RETAINED,
  RelocationStage,
  type StorageLocator,
  StorageRelocationFile,
  writeRelocationJournal,
  writeStorageRootIdentity,
} from './relocationState';
import { describeStorageSystemReason, StorageStartupFailure } from './storageStartupFailure';

type StorageProcessIdentity = { pid: number; creationTime: number };
type PreparedPlan = StorageRelocationPlan & {
  locator: StorageLocator;
  initialDirectoryIdentity?: string;
  targetRootId: string;
  markedTarget?: string;
};
const uniqueProcesses = (processes: StorageProcessIdentity[]) =>
  [...new Map(processes.map(identity => [`${identity.pid}:${identity.creationTime}`, identity])).values()];

/** Online control only records intent; all copying occurs after the application has exited. */
export class StorageRelocationController {
  private plan?: PreparedPlan;
  private busy = false;
  constructor(
    private readonly deps: {
      bootstrapRoot: string;
      getSourceRoot: () => string;
      getLanguage: () => 'zh' | 'en';
      available: () => boolean;
      selectTargetDirectory: () => Promise<string | undefined>;
      isQuitting: () => boolean;
      beginShutdown: (afterCleanup: () => void, afterTimeout: () => void) => void;
      shutdownRuntime: { runtimeRoot: string; appVersion: string };
      relaunch: () => void;
      getProcesses: () => StorageProcessIdentity[];
      captureForceProcesses: () => StorageProcessIdentity[];
      forceProcesses: (processes: StorageProcessIdentity[]) => void;
      freezeAdmission: () => () => void;
    },
  ) {}

  status(planId?: string): StorageRelocationResult<StorageRelocationStatus> {
    if (!this.deps.available()) return { success: true, value: { available: false, pending: false } };
    try {
      const journal = readRelocationJournal(this.deps.bootstrapRoot);
      const pending = !!journal && !isTerminalRelocationStage(journal.stage);
      const value: StorageRelocationStatus = {
        available: true, pending,
        ...(pending && !this.deps.isQuitting() ? { restartRequired: true } : {}),
      };
      if (journal && !pending) {
        const locator = readStorageLocator(this.deps.bootstrapRoot);
        const activated = journal.stage === RelocationStage.Activated;
        if (!(activated ? isCurrentRelocationTarget(locator, journal) : isCurrentRelocationSource(locator, journal))) {
          return { success: false, code: StorageRelocationError.Unavailable };
        }
        value.lastOutcome = {
          state: activated ? StorageRelocationPlanState.Completed : StorageRelocationPlanState.Cancelled,
          sourcePath: journal.sourceRoot,
          targetPath: journal.targetRoot,
          ...(activated && journal.errorCode === RELOCATION_SOURCE_CLEANUP_RETAINED ? { sourceCopyRetained: true } : {}),
        };
      }
      if (planId) {
        if (journal?.transactionId === planId) {
          value.planState = pending ? StorageRelocationPlanState.Accepted : value.lastOutcome?.state;
        } else {
          value.planState = this.plan?.planId === planId
            ? StorageRelocationPlanState.Prepared : StorageRelocationPlanState.Expired;
        }
      }
      return { success: true, value };
    } catch (error) {
      return this.failure(StorageRelocationError.Unavailable, error);
    }
  }

  async prepare(): Promise<StorageRelocationResult<StorageRelocationPlan>> {
    if (!this.deps.available()) return { success: false, code: StorageRelocationError.Unsupported };
    if (this.busy || this.deps.isQuitting()) return { success: false, code: StorageRelocationError.Busy };
    this.busy = true;
    try {
      const targetPath = await this.deps.selectTargetDirectory();
      if (!targetPath) return { success: false, code: StorageRelocationError.Cancelled };
      const currentRoot = fs.realpathSync.native(this.deps.getSourceRoot());
      const locator = readStorageLocatorMetadata(this.deps.bootstrapRoot);
      const sourcePath = locator?.activeRoot ?? currentRoot;
      if (sourcePath !== currentRoot && fs.realpathSync.native(sourcePath) !== currentRoot)
        return { success: false, code: StorageRelocationError.SourceChanged };
      const target = this.validateTarget(sourcePath, targetPath);
      if (target.success === false) return target;
      const initialDirectoryIdentity = locator ? undefined : readStorageDirectoryIdentity(sourcePath);
      const plan: PreparedPlan = {
        planId: randomUUID(),
        sourcePath,
        targetPath,
        initialDirectoryIdentity,
        locator: locator ?? {
          version: 1,
          profileId: randomUUID(),
          revision: 1,
          activeRoot: sourcePath,
          activeRootId: randomUUID(),
        },
        targetRootId: randomUUID(),
      };
      this.plan = plan;
      return { success: true, value: { planId: plan.planId, sourcePath, targetPath } };
    } catch (error) {
      return this.failure(StorageRelocationError.Unavailable, error);
    } finally {
      this.busy = false;
    }
  }

  async commit(planId: string): Promise<StorageRelocationResult<null>> {
    const plan = this.plan;
    if (!this.deps.available()) return { success: false, code: StorageRelocationError.Unsupported };
    if (this.busy || this.deps.isQuitting()) return { success: false, code: StorageRelocationError.Busy };
    if (!plan || planId !== plan.planId) return { success: false, code: StorageRelocationError.PlanExpired };
    this.busy = true;
    let unfreeze = () => {};
    let requested = false;
    let failureCode: StorageRelocationError = StorageRelocationError.Unavailable;
    try {
      const target = this.validateTarget(plan.sourcePath, plan.targetPath);
      if (target.success === false) return target;
      const targetPath = target.value;
      failureCode = StorageRelocationError.Busy;
      unfreeze = this.deps.freezeAdmission();
      failureCode = StorageRelocationError.Unavailable;
      recoverInitialStorageBinding(this.deps.bootstrapRoot);
      const locator = readStorageLocator(this.deps.bootstrapRoot);
      if (
        (locator
          ? locator.revision !== plan.locator.revision || locator.activeRoot !== plan.sourcePath ||
            locator.profileId !== plan.locator.profileId || locator.activeRootId !== plan.locator.activeRootId
          : !plan.initialDirectoryIdentity ||
            readStorageDirectoryIdentity(plan.sourcePath) !== plan.initialDirectoryIdentity)
      )
        return { success: false, code: StorageRelocationError.SourceChanged };
      const previous = readRelocationJournal(this.deps.bootstrapRoot);
      if (previous && !isTerminalRelocationStage(previous.stage))
        return { success: false, code: StorageRelocationError.RestartRequired };
      failureCode = StorageRelocationError.ProcessCheckFailed;
      const processes = uniqueProcesses(this.deps.getProcesses());
      failureCode = StorageRelocationError.TargetWriteFailed;
      writeStorageRootIdentity(targetPath, {
        version: 1,
        profileId: plan.locator.profileId,
        rootId: plan.targetRootId,
      }, 'inherit');
      plan.markedTarget = targetPath;
      failureCode = StorageRelocationError.RequestWriteFailed;
      if (!locator) bindInitialStorageRoot(this.deps.bootstrapRoot, plan.locator, plan.initialDirectoryIdentity);
      const now = Date.now();
      const journal = {
        version: 1 as const,
        transactionId: plan.planId,
        profileId: plan.locator.profileId,
        sourceRoot: plan.sourcePath,
        targetRoot: targetPath,
        sourceRootId: plan.locator.activeRootId,
        targetRootId: plan.targetRootId,
        sourceRevision: plan.locator.revision,
        stage: RelocationStage.Requested,
        createdAt: now,
        updatedAt: now,
        sourceProcesses: processes,
      };
      writeRelocationJournal(this.deps.bootstrapRoot, journal);
      requested = true;
      this.plan = undefined;
      const handoff = (forcedProcesses?: StorageProcessIdentity[]) => {
        const forced = forcedProcesses !== undefined;
        const completedAt = Date.now();
        const receipt = {
          pid: process.pid,
          transactionId: journal.transactionId,
          completedAt,
          // Previous builds still require these fields when reading an activated journal.
          ...this.deps.shutdownRuntime,
          processes: uniqueProcesses([...processes, ...(forcedProcesses ?? this.deps.getProcesses())]),
        };
        writeRelocationJournal(this.deps.bootstrapRoot, {
          ...journal,
          stage: forced ? RelocationStage.Requested : RelocationStage.SourceRetired,
          updatedAt: completedAt,
          ...(forced ? { forcedShutdown: receipt } : { cleanShutdown: receipt }),
        });
      };
      this.deps.beginShutdown(() => {
        try { handoff(); }
        finally { this.deps.relaunch(); }
      }, () => {
        try {
          const owned = this.deps.captureForceProcesses();
          handoff(owned);
          this.deps.forceProcesses(owned);
        }
        finally { this.deps.relaunch(); }
      });
      return { success: true, value: null };
    } catch (error) {
      return this.failure(requested ? StorageRelocationError.RestartRequired : failureCode, error);
    } finally {
      // A persisted request may already own shutdown. The recovery path checks
      // real process retirement before opening the source if that handoff fails.
      if (!requested) {
        this.removeUnusedTargetMarker(plan);
        this.busy = false;
        unfreeze();
      }
    }
  }

  discard(planId: string): StorageRelocationResult<null> {
    const plan = this.plan;
    if (this.busy) return { success: false, code: StorageRelocationError.Busy };
    if (!plan || plan.planId !== planId) return { success: false, code: StorageRelocationError.PlanExpired };
    this.plan = undefined;
    this.removeUnusedTargetMarker(plan);
    return { success: true, value: null };
  }

  private validateTarget(source: string, chosen: string): StorageRelocationResult<string> {
    if (!isRelocationRootPath(chosen)) return { success: false, code: StorageRelocationError.TargetInvalid };
    try {
      const target = assertCanonicalDirectory(chosen);
      if (pathsOverlap(source, target) || pathsOverlap(this.deps.bootstrapRoot, target))
        return { success: false, code: StorageRelocationError.TargetOverlap };
      if (fs.readdirSync(target).length) return { success: false, code: StorageRelocationError.TargetNotEmpty };
      return { success: true, value: target };
    } catch (error) {
      const invalid = error instanceof StorageStartupFailure &&
        (error.location === 'folderAlias' || error.location === 'notFolder');
      return this.failure(invalid ? StorageRelocationError.TargetInvalid : StorageRelocationError.TargetUnavailable, error);
    }
  }

  private failure(code: StorageRelocationError, error: unknown): StorageRelocationFailure {
    const systemCode = findFileSystemErrorDetails(error).code;
    console.warn('[StorageRelocation] ' + JSON.stringify({
      code, systemCode,
    }));
    const detail = describeStorageSystemReason(systemCode, this.deps.getLanguage());
    return { success: false, code, ...(detail ? { detail } : {}) };
  }

  private removeUnusedTargetMarker(plan: PreparedPlan): void {
    const targetPath = plan.markedTarget;
    if (!targetPath) return;
    try {
      const identity = readStorageRootIdentity(targetPath);
      if (
        identity?.rootId === plan.targetRootId &&
        identity.profileId === plan.locator.profileId &&
        fs.readdirSync(targetPath).every(name => name === StorageRelocationFile.RootIdentity)
      ) {
        fs.unlinkSync(path.join(targetPath, StorageRelocationFile.RootIdentity));
        plan.markedTarget = undefined;
      }
    } catch {
      // The target may no longer be available after a failed request.
    }
  }
}
