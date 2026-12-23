import { randomUUID } from 'node:crypto';
import fs from 'node:fs';

import type { IpcMainInvokeEvent } from 'electron';

import type {
  ExtensionFileLockOffer,
  ExtensionLockProcessTerminationResult,
} from '../../../shared/plugins/extensions';
import {
  findWindowsLockingProcesses,
  terminateWindowsBlockingProcesses,
  terminateWindowsLockingProcess,
  type WindowsLockingProcess,
} from '../../core/filesystem/windowsFileLockDiagnostics';
import { t } from '../../core/i18n';

const MAX_PENDING_ACTIONS = 256;

export type ExtensionFileLockTarget = {
  directory: string;
  device: bigint;
  inode: bigint;
  processes?: readonly WindowsLockingProcess[];
  autoReleaseAttempted?: true;
};

/** Capture only an exact installed directory, before another mutation can replace it. */
export function captureExtensionFileLockTarget(
  directory: string,
): ExtensionFileLockTarget | undefined {
  if (process.platform !== 'win32') return;
  try {
    const info = fs.lstatSync(directory, { bigint: true });
    if (info.isDirectory() && info.ino !== 0n) {
      return { directory, device: info.dev, inode: info.ino };
    }
  } catch {
    // A removed or unresolved target cannot authorize terminating a process.
  }
}

export function isExtensionFileLockTargetCurrent(target: ExtensionFileLockTarget): boolean {
  const current = captureExtensionFileLockTarget(target.directory);
  return current?.device === target.device && current.inode === target.inode;
}

const canTerminateLockOwner = (owner: WindowsLockingProcess, isProtectedProcess: (pid: number) => boolean) =>
  Boolean(owner.path && owner.creationTime && !owner.serviceName && owner.pid !== process.pid &&
    !isProtectedProcess(owner.pid));

export async function releaseExtensionInstallBlockingProcesses(
  target: ExtensionFileLockTarget,
  isProtectedProcess: (pid: number) => boolean,
): Promise<boolean> {
  const owners = target.processes?.filter(owner => canTerminateLockOwner(owner, isProtectedProcess));
  if (!owners?.length) return false;
  const ended = await terminateWindowsBlockingProcesses(target.directory, owners, target, { ancestorRenameRefused: true });
  return ended.size > 0;
}

type LockAction = {
  frame: NonNullable<IpcMainInvokeEvent['senderFrame']>;
  url: string;
  target: ExtensionFileLockTarget;
  process: WindowsLockingProcess;
};

type LockRecoveryResult = {
  released: boolean;
  offer?: ExtensionFileLockOffer;
};

export function createExtensionFileLockRecovery(deps: {
  isApplicationFrame: (event: IpcMainInvokeEvent) => boolean;
  isProtectedProcess: (pid: number) => boolean;
}) {
  const pending = new Map<string, LockAction>();
  const terminating = new Set<number>();
  const canTerminate = (owner: WindowsLockingProcess) => canTerminateLockOwner(owner, deps.isProtectedProcess);

  const recoverLocks = async (
    event: IpcMainInvokeEvent,
    target: ExtensionFileLockTarget | undefined,
    autoRelease: boolean,
  ): Promise<LockRecoveryResult | undefined> => {
    const frame = event.senderFrame;
    if (!target || !frame || !deps.isApplicationFrame(event) || !isExtensionFileLockTargetCurrent(target)) return;
    const url = frame.url;
    const isCurrent = () => event.senderFrame === frame && !frame.detached && frame.url === url &&
      deps.isApplicationFrame(event) && isExtensionFileLockTargetCurrent(target);
    let processes = target.processes;
    if (!processes) {
      processes = (await findWindowsLockingProcesses(target.directory, { includeProcessIdentity: true })).processes;
      if (!isCurrent()) return;
    }
    if (!processes.length) return;

    let terminated: ReadonlySet<number> | undefined;
    const candidates = autoRelease && !target.autoReleaseAttempted ? processes.filter(canTerminate) : [];
    if (candidates.length) {
      try {
        terminated = await terminateWindowsBlockingProcesses(target.directory, candidates, target);
      } catch {
        // Leave an unconfirmed exit available for manual recovery.
      }
      if (!isCurrent()) return;
    }
    const remaining = processes.filter(candidate => !terminated?.has(candidate.pid));
    const released = Boolean(terminated?.size);
    if (remaining.length === 0) return { released };

    for (const [token, action] of pending) {
      if (action.frame.detached) pending.delete(token);
    }
    const rows = remaining.map(candidate => {
      const row = { pid: candidate.pid, name: candidate.name, path: candidate.path ?? target.directory };
      if (!canTerminate(candidate)) return row;
      if (pending.size >= MAX_PENDING_ACTIONS) {
        const oldest = pending.keys().next();
        if (!oldest.done) pending.delete(oldest.value);
      }
      const token = randomUUID();
      pending.set(token, { frame, url, target, process: candidate });
      return { ...row, token };
    });
    return { released, offer: { processes: rows } };
  };

  const terminate = async (
    event: IpcMainInvokeEvent,
    token: unknown,
  ): Promise<ExtensionLockProcessTerminationResult> => {
    const unavailable = () => ({ success: false, error: t('extensionLockProcessUnavailable') });
    if (typeof token !== 'string') return unavailable();
    const action = pending.get(token);
    const frame = event.senderFrame;
    if (!action || frame !== action.frame || frame.detached || frame.url !== action.url ||
        !deps.isApplicationFrame(event)) return unavailable();
    const { process: owner, target } = action;
    const isCurrent = () => pending.get(token) === action && event.senderFrame === frame && !frame.detached &&
      frame.url === action.url && deps.isApplicationFrame(event) && canTerminate(owner) &&
      isExtensionFileLockTargetCurrent(target);
    const expire = () => {
      pending.delete(token);
      return unavailable();
    };
    if (!isCurrent()) return expire();
    const retryable = { success: false, error: t('extensionLockProcessEndFailed'), retryable: true } as const;
    if (terminating.has(owner.pid)) return retryable;
    terminating.add(owner.pid);
    try {
      if (await terminateWindowsLockingProcess(target.directory, owner, target)) {
        pending.delete(token);
        return { success: true };
      }
    } catch {
      // The helper can lose access or time out as an external process exits.
    } finally {
      terminating.delete(owner.pid);
    }
    return isCurrent() ? retryable : expire();
  };

  // Optional diagnostics never replace the original package operation result.
  const recover = (event: IpcMainInvokeEvent, target?: ExtensionFileLockTarget, autoRelease = true) =>
    recoverLocks(event, target, autoRelease).catch((): undefined => undefined);
  const offer = async (event: IpcMainInvokeEvent, target?: ExtensionFileLockTarget, autoRelease = true) =>
    (await recover(event, target, autoRelease))?.offer;
  return { recover, offer, terminate };
}

export type ExtensionFileLockRecovery = ReturnType<typeof createExtensionFileLockRecovery>;
