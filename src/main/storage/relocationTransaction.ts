import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import JSON5 from 'json5';

import { StorageMaintenancePhase, type StorageRelocationCopyProgress } from '../../shared/storage/storageRelocation';
import { writeStartupText } from '../startup/routing/startupState';
import { NativeDatabaseUpgradeRuntime } from '../startup/upgrade/nativeDatabaseUpgradeRuntime';
import { cleanRelocationSource, type RelocationCleanupProtectedPaths } from './relocationCleanup';
import { writeRelocationCleanupReceipt } from './relocationCleanupReceipt';
import {
  checkRelocationTargetContents,
  copyRelocationFiles,
  type RelocationManifest,
  relocationPhysicalIdentity,
  sameRelocationPhysical,
  StorageRelocationFileFailure,
  StorageRelocationFileFailureReason,
} from './relocationFiles';
import { NativeRelocationSource, type NativeRelocationTargetPlan } from './relocationNativeRuntime';
import { prepareRelocatedOpenClawConfig } from './relocationPaths';
import { readStorageProcessIdentity } from './relocationProcessRetirement';
import {
  captureExcludedBrowserCaches,
  retainedSourceConfigPaths,
  selectCopiedSourceCleanupEntries,
  type SourceCleanupEntry,
} from './relocationSourceCleanupSelection';
import {
  assertCanonicalDirectory,
  isTerminalRelocationStage,
  readRelocationJournal,
  readStorageDirectoryIdentity,
  readStorageLocator,
  RELOCATION_SOURCE_CLEANUP_RETAINED,
  type RelocationJournal,
  RelocationStage,
  StorageRelocationFile,
  writeRelocationJournal,
  writeStorageLocator,
} from './relocationState';

const configFor = (root: string) => path.join(root, 'openclaw', 'state', 'openclaw.json');
const generatedSkillDirectory = 'openclaw/state/plugin-skills';

type OwnedDirectory = { path: string; identity: string };

function assertOwnedDirectory(directory: OwnedDirectory): void {
  if (readStorageDirectoryIdentity(directory.path) !== directory.identity)
    throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.TargetChanged, directory.path);
}

function createTransferDirectory(parent: OwnedDirectory, name: string): OwnedDirectory {
  assertOwnedDirectory(parent);
  const directory = path.join(parent.path, name);
  fs.mkdirSync(directory, { mode: 0o700 });
  return { path: directory, identity: readStorageDirectoryIdentity(directory) };
}

function removeVerifiedSnapshots(manifest: RelocationManifest, snapshots: OwnedDirectory): void {
  for (const { provenance, physical } of manifest.entries) {
    const filename = provenance?.snapshotPath;
    if (!filename || path.dirname(filename) !== snapshots.path) continue;
    try {
      assertOwnedDirectory(snapshots);
      const entry = fs.lstatSync(filename, { bigint: true });
      if (entry.isFile() && entry.nlink === 1n && sameRelocationPhysical(physical, relocationPhysicalIdentity(entry), true))
        fs.unlinkSync(filename);
    } catch {
      // A locked or changed transfer file is left in the protected scratch directory.
    }
  }
  removeEmptyOwnedDirectory(snapshots);
}

function removeEmptyOwnedDirectory(directory: OwnedDirectory): void {
  try {
    assertOwnedDirectory(directory);
    fs.rmdirSync(directory.path);
  } catch {
    // Preserve changed directories and any remaining entries.
  }
}

function generatedSkillLinks(root: string): string[] {
  const directory = path.join(root, generatedSkillDirectory);
  if (!fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isSymbolicLink())
    .map(entry => path.join(generatedSkillDirectory, entry.name));
}

function preserveFilesInGeneratedSkillDirectory(journal: RelocationJournal): void {
  const directory = path.join(journal.targetRoot, generatedSkillDirectory);
  if (!fs.existsSync(directory) || !fs.readdirSync(directory).length) return;
  // Native publication may remove ordinary subdirectories from this reserved cache on Windows.
  const retained = path.join(journal.targetRoot, 'openclaw', 'retained-plugin-skills');
  fs.mkdirSync(retained, { recursive: true });
  fs.renameSync(directory, path.join(retained, journal.transactionId));
}

async function withResourceRetirement(
  operation: () => Promise<void>,
  retire: () => Promise<void>,
): Promise<void> {
  try {
    await operation();
  } finally {
    // A retirement failure must fence recovery even when the operation also failed.
    await retire();
  }
}
export async function prepareRelocationNativeTarget(
  runtimeRoot: string,
  targetRoot: string,
  signal?: AbortSignal,
  trackedSpawn?: typeof spawn,
  relocationPlan?: NativeRelocationTargetPlan,
): Promise<void> {
  signal?.throwIfAborted();
  const runtime = new NativeDatabaseUpgradeRuntime({
    getRuntimeRoot: () => runtimeRoot,
    stateDir: path.join(targetRoot, 'openclaw', 'state'),
    configPath: configFor(targetRoot),
    gatewayStopped: () => true,
    spawn: trackedSpawn,
    relocationPlan,
    relocationFailureRoot: targetRoot,
  });
  const abort = () => {
    void runtime.stop().catch(() => {});
  };
  signal?.addEventListener('abort', abort, { once: true });
  await withResourceRetirement(
    async () => {
      signal?.throwIfAborted();
      // The prepare worker inspects the target and refuses pending schema upgrades.
      await runtime.prepareCanonical();
      signal?.throwIfAborted();
    },
    async () => {
      signal?.removeEventListener('abort', abort);
      let stopFailed = false;
      let failure: unknown;
      try {
        await runtime.stop();
      } catch (error) {
        stopFailed = true;
        failure = error;
      }
      if (!runtime.retirementConfirmed)
        throw Object.assign(new Error('Target process retirement is unconfirmed.'), {
          code: 'retirement-unconfirmed',
        });
      if (stopFailed) throw failure;
    },
  );
}

/** Caller owns the fixed bootstrap singleton and has confirmed the old process tree retired. */
export async function executeStorageRelocation(options: {
  bootstrapRoot: string;
  runtimeRoot: string;
  signal: AbortSignal;
  getProtectedPaths: (targetRoot: string) => RelocationCleanupProtectedPaths;
  projectProfilePaths?: (sourceRoot: string, targetRoot: string) => void;
  onPhase?: (phase: StorageMaintenancePhase) => void;
  onCopyProgress?: (progress: StorageRelocationCopyProgress) => void;
  onTemporaryDirectory?: (directory: string) => void;
  createSource?: (
    options: ConstructorParameters<typeof NativeRelocationSource>[0],
  ) => NativeRelocationSource;
  prepareTarget?: typeof prepareRelocationNativeTarget;
}): Promise<void> {
  options.signal.throwIfAborted();
  let journal = readRelocationJournal(options.bootstrapRoot);
  const locator = readStorageLocator(options.bootstrapRoot);
  if (!journal || !locator || isTerminalRelocationStage(journal.stage) || journal.profileId !== locator.profileId)
    throw new Error('No migration is available.');
  let cleanupInventoryIncomplete = false;
  const retainOldCopy = () => {
    if (journal!.errorCode === RELOCATION_SOURCE_CLEANUP_RETAINED) return;
    const updated = {
      ...journal!,
      updatedAt: Math.max(Date.now(), journal!.updatedAt),
      errorCode: RELOCATION_SOURCE_CLEANUP_RETAINED,
    };
    writeRelocationJournal(options.bootstrapRoot, updated);
    journal = updated;
  };
  const finish = async (cleanSource = true) => {
    let oldCopyRetained = !cleanSource;
    if (cleanSource) {
      options.onPhase?.(StorageMaintenancePhase.CleaningSource);
      try {
        const cleanup = await cleanRelocationSource({
          bootstrapRoot: options.bootstrapRoot,
          activeRoot: journal!.targetRoot,
          signal: options.signal,
          getProtectedPaths: options.getProtectedPaths,
          onOpenClawRetained: retainOldCopy,
        });
        oldCopyRetained = cleanup.pending;
      } catch {
        oldCopyRetained = true;
        console.warn('[StorageRelocation] Old data cleanup could not finish.');
      }
    }
    writeRelocationJournal(options.bootstrapRoot, {
      ...journal!,
      stage: RelocationStage.Activated,
      updatedAt: Math.max(Date.now(), journal!.updatedAt),
      errorCode: oldCopyRetained || cleanupInventoryIncomplete || journal!.errorCode === RELOCATION_SOURCE_CLEANUP_RETAINED
        ? RELOCATION_SOURCE_CLEANUP_RETAINED
        : undefined,
    });
  };
  // The locator only switches after the target is prepared. Maintenance has
  // already verified any prior child processes retired before calling here.
  if (
    locator.activeRoot === journal.targetRoot &&
    locator.activeRootId === journal.targetRootId &&
    locator.revision === journal.sourceRevision + 1
  ) {
    await finish();
    return;
  }
  const shutdown = journal.cleanShutdown ?? journal.forcedShutdown;
  if (
    locator.activeRoot !== journal.sourceRoot ||
    locator.activeRootId !== journal.sourceRootId ||
    locator.revision !== journal.sourceRevision ||
    !shutdown
  )
    throw new Error('Source retirement handoff is not confirmed.');

  options.onPhase?.(StorageMaintenancePhase.PreparingData);
  // A partial destination cannot be reused. Only this invocation can admit its own new scratch directory.
  const targetRoot = assertCanonicalDirectory(journal.targetRoot);
  const targetIdentity = { profileId: journal.profileId, rootId: journal.targetRootId };
  checkRelocationTargetContents(targetRoot, targetIdentity);
  const target = { path: targetRoot, identity: readStorageDirectoryIdentity(targetRoot) };

  let nativeScratch: OwnedDirectory | undefined;
  // Maintenance has already joined prior workers. Only carry forward this invocation's live owners.
  const maintenanceProcesses: NonNullable<RelocationJournal['maintenanceProcesses']> = [];
  const trackedSpawn = ((...args: Parameters<typeof spawn>) => {
    const [command, parameters, settings] = args;
    if (!Array.isArray(parameters) || parameters[0] !== '--input-type=module')
      throw new Error('Unsupported native launch.');
    const fromEval = parameters[1] === '-e' &&
      typeof parameters[2] === 'string' && typeof parameters[3] === 'string';
    const fromStdin = parameters.length === 2 && parameters[1] === '-' &&
      Array.isArray(settings?.stdio) && settings.stdio[0] === 'pipe' && settings.stdio[3] === 'ipc';
    if (!fromEval && !fromStdin) throw new Error('Unsupported native launch.');

    // A new child cannot open state until its actual OS identity has been durably recorded.
    // Both worker inputs stay below the Windows command-line limit by using IPC or stdin.
    const runAdmitted = fromStdin ? `
      const chunks = [];
      const stopInput = () => process.stdin.destroy();
      const abortInput = message => { if (message?.type === 'abort') stopInput(); };
      process.on('message', abortInput);
      process.once('disconnect', stopInput);
      try {
        for await (const chunk of process.stdin) chunks.push(chunk);
      } finally {
        process.off('message', abortInput);
        process.off('disconnect', stopInput);
      }
      if (!process.connected || globalThis.storageOwnerAbortedBeforeStart)
        throw new Error('Storage owner was interrupted before admission.');
      await import('data:text/javascript;base64,' + Buffer.concat(chunks).toString('base64'));
    ` : `
      process.argv[1] = start.input;
      await import('data:text/javascript;base64,' + Buffer.from(start.source).toString('base64'));
    `;
    const waitForAdmission = `
      process.on('message', message => {
        if (message?.type === 'abort') globalThis.storageOwnerAbortedBeforeStart = true;
      });
      const start = await new Promise((resolve, reject) => {
        process.once('disconnect', () => reject(new Error('Storage owner disconnected before admission.')));
        process.once('message', message => message?.type === 'storage-owner-start'
          ? resolve(message) : reject(new Error('Storage owner was not admitted.')));
      });
      if (!process.connected || globalThis.storageOwnerAbortedBeforeStart)
        throw new Error('Storage owner was interrupted before admission.');
      ${runAdmitted}
    `;
    if (nativeScratch) assertOwnedDirectory(nativeScratch);
    else nativeScratch = createTransferDirectory(transfer, 'cache');
    const child = spawn(
      command,
      ['--input-type=module', '-e', waitForAdmission],
      { ...settings, env: { ...(settings?.env ?? process.env), XDG_CACHE_HOME: nativeScratch.path } },
    );
    try {
      if (!child.pid) throw new Error('Native process identity is unavailable.');
      const identity = readStorageProcessIdentity(child.pid);
      journal = {
        ...journal!,
        updatedAt: Date.now(),
        maintenanceProcesses: [...maintenanceProcesses, identity],
      };
      writeRelocationJournal(options.bootstrapRoot, journal);
      maintenanceProcesses.push(identity);
      const admission = fromStdin ? { type: 'storage-owner-start' } :
        { type: 'storage-owner-start', source: parameters[2], input: parameters[3] };
      child.send(admission, error => {
        if (error && child.connected) child.disconnect();
      });
    } catch {
      // Do not throw and lose custody: the native owner must observe this child's real close.
      if (child.connected) child.disconnect();
    }
    return child;
  }) as typeof spawn;
  options.signal.throwIfAborted();
  const sourceState = path.join(journal.sourceRoot, 'openclaw', 'state');
  for (const directory of [path.dirname(sourceState), sourceState]) {
    if (fs.lstatSync(directory, { throwIfNoEntry: false })) assertCanonicalDirectory(directory);
  }
  const sourceConfig = configFor(journal.sourceRoot);
  const configStat = fs.lstatSync(sourceConfig, { throwIfNoEntry: false });
  if (configStat && !configStat.isFile())
    throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.UnsupportedEntry, sourceConfig);
  options.signal.throwIfAborted();
  // The same reserved name is excluded if this destination later becomes a relocation source.
  const transfer = createTransferDirectory(target, StorageRelocationFile.ControlDirectory);
  const snapshots = createTransferDirectory(transfer, 'snapshots');
  options.onTemporaryDirectory?.(transfer.path);
  assertOwnedDirectory(transfer);
  const source = (options.createSource ?? (settings => new NativeRelocationSource(settings)))({
    runtimeRoot: options.runtimeRoot,
    profileRoot: journal.sourceRoot,
    stateDir: sourceState,
    configPath: sourceConfig,
    snapshotDir: snapshots.path,
    spawn: trackedSpawn,
  });
  let released = false;
  const abort = () => {
    void source.abort().catch(() => {});
  };
  options.signal.addEventListener('abort', abort, { once: true });
  await withResourceRetirement(
    async () => {
      options.signal.throwIfAborted();
      const native = await source.acquire();
      options.signal.throwIfAborted();
      const managedPlugins = native.managedPlugins;
      const credentialFiles: string[] = [];
      let config: Record<string, unknown> | undefined;
      if (fs.existsSync(sourceConfig)) {
        const originalConfig = JSON5.parse(await fsp.readFile(sourceConfig, 'utf8'));
        config = prepareRelocatedOpenClawConfig(
          originalConfig, journal.sourceRoot, journal.targetRoot,
          filename => credentialFiles.push(filename),
        );
      }
      options.signal.throwIfAborted();
      options.onPhase?.(StorageMaintenancePhase.CopyingData);
      const manifest = await copyRelocationFiles({
        sourceRoot: journal.sourceRoot,
        targetRoot: journal.targetRoot,
        targetIdentity,
        targetScratch: transfer,
        excludeRelativePaths: [
          ...native.excludeRelativePaths,
          ...(managedPlugins?.peers ?? []).map(relative => path.join('openclaw', 'state', relative)),
          ...generatedSkillLinks(journal.sourceRoot),
        ],
        replaceFiles: new Map(Object.entries(native.replaceFiles)),
        credentialFiles,
        signal: options.signal,
        onProgress: options.onCopyProgress,
      });
      options.signal.throwIfAborted();
      options.onPhase?.(StorageMaintenancePhase.PreparingDestination);
      preserveFilesInGeneratedSkillDirectory(journal);
      options.projectProfilePaths?.(journal.sourceRoot, journal.targetRoot);
      const targetConfig = configFor(journal.targetRoot);
      let protectedPaths: string[] = [];
      if (config) {
        let needsJson5 = false;
        const json = JSON.stringify(config, (_key, value: unknown) => {
          if (typeof value === 'number' && !Number.isFinite(value)) needsJson5 = true;
          return value;
        }, 2);
        writeStartupText(targetConfig, `${needsJson5 ? JSON5.stringify(config, null, 2) : json}\n`);
        protectedPaths = retainedSourceConfigPaths(config, journal.sourceRoot);
      }
      options.signal.throwIfAborted();
      await (options.prepareTarget ?? prepareRelocationNativeTarget)(
        options.runtimeRoot,
        journal.targetRoot,
        options.signal,
        trackedSpawn,
        managedPlugins || native.sourceSharedFile
          ? { managedPlugins, sourceSharedFile: native.sourceSharedFile, sourceStateDir: sourceState }
          : undefined,
      );
      options.signal.throwIfAborted();
      assertOwnedDirectory(transfer);
      let excludedCaches: SourceCleanupEntry[] = [];
      try {
        excludedCaches = await captureExcludedBrowserCaches(manifest, protectedPaths, options.signal);
      } catch {
        options.signal.throwIfAborted();
        cleanupInventoryIncomplete = true;
        console.warn('[StorageRelocation] Old browser cache cleanup inventory is unavailable.');
      }
      options.signal.throwIfAborted();
      try {
        const copied = selectCopiedSourceCleanupEntries(manifest, protectedPaths);
        writeRelocationCleanupReceipt(journal, manifest.sourcePhysical, [...copied, ...excludedCaches], 'copied');
      } catch {
        cleanupInventoryIncomplete = true;
        console.warn('[StorageRelocation] Old copied data cleanup receipt is unavailable.');
      }
      const openclaw = manifest.entries.find(entry =>
        entry.kind === 'directory' && entry.relativePath.toLowerCase() === 'openclaw',
      );
      if (openclaw) {
        try {
          writeRelocationCleanupReceipt(journal, manifest.sourcePhysical, [openclaw], 'openclaw');
        } catch {
          cleanupInventoryIncomplete = true;
          console.warn('[StorageRelocation] Old OpenClaw data cleanup receipt is unavailable.');
        }
      }
      options.signal.throwIfAborted();
      await source.assertHeld();
      options.signal.throwIfAborted();
      assertOwnedDirectory(target);
      options.onPhase?.(StorageMaintenancePhase.SwitchingLocation);
      // Synchronous revision-checked replacement is the only activation commit point.
      writeStorageLocator(
        options.bootstrapRoot,
        {
          ...locator,
          revision: locator.revision + 1,
          activeRoot: journal.targetRoot,
          activeRootId: journal.targetRootId,
        },
        locator.revision,
      );
      let cleanSource = true;
      try {
        await source.release();
      } catch (error) {
        if (!source.retirementConfirmed) throw error;
        // The process exited without a clean release receipt. The target was
        // already verified and committed, while the old tree should be kept.
        cleanSource = false;
      }
      released = true;
      removeVerifiedSnapshots(manifest, snapshots);
      if (nativeScratch) removeEmptyOwnedDirectory(nativeScratch);
      await finish(cleanSource);
      // Source cleanup receipts share this reserved directory until finish retires them.
      removeEmptyOwnedDirectory(transfer);
    },
    async () => {
      options.signal.removeEventListener('abort', abort);
      if (!released) {
        await source.abort().catch(() => {});
        if (!source.retirementConfirmed)
          throw Object.assign(new Error('Source process retirement is unconfirmed.'), {
            code: 'retirement-unconfirmed',
          });
      }
    },
  );
}
