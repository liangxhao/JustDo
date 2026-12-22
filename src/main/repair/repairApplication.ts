import { app, type BrowserWindow, dialog, shell } from 'electron';

import { RepairFindingCode, RepairMode, RepairModeIpc, RepairStartupVerificationOutcome } from '../../shared/app/repairMode';
import { type AppShutdownController } from '../core/app/appShutdown';
import { freezeStorageExecutionAdmission, isStorageExecutionFrozen } from '../storage/relocationAdmission';
import { findStorageProcessIdentity, readStorageProcessIdentity } from '../storage/relocationProcessRetirement';
import { getStorageBootstrapContext, readRelocationJournal, RelocationStage } from '../storage/relocationState';
import { createGatewayConfigRecovery } from './gatewayConfigRecovery';
import { getRepairEnvironment, relaunchRepairApplication } from './repairEnvironment';
import {
  confirmRepairShutdown,
  ensureRepairControlRoot,
  findRepairControlRoot,
  finishBootRepairVerification,
  getProfileRepairBlocker,
  getRepairStartupVerification,
  prepareRepairHandoff,
  REPAIR_MODE_SWITCH,
  retireRepairHandoff,
  takeStartupVerification,
} from './repairHandoff';
import { registerRepairModeIpc } from './repairIpc';
import { type RepairHandoffPlan, RepairService } from './repairService';

const VERIFICATION_TIMEOUT_MS = 7 * 60_000;

function captureRepairWriters(gatewayPid: number | null | undefined) {
  const metrics = app.getAppMetrics().find(({ pid }) => pid === process.pid);
  const main = metrics
    ? { pid: metrics.pid, creationTime: Math.trunc(metrics.creationTime) }
    : readStorageProcessIdentity(process.pid);
  const gateway = gatewayPid && gatewayPid !== main.pid ? findStorageProcessIdentity(gatewayPid) : null;
  return gateway ? [main, gateway] : [main];
}

export function createRepairApplication(deps: {
  shutdown: AppShutdownController;
  getWindow: () => BrowserWindow | null;
  getLanguage: () => 'zh' | 'en';
  getDevelopmentUrl: () => string | undefined;
  getTrustedUrl: () => string | undefined;
  getGatewayPid: () => number | null | undefined;
  getGatewayFailed: () => boolean;
  gatewayConfigRecoveryAvailable: () => boolean;
}) {
  const environment = getRepairEnvironment(deps.getDevelopmentUrl());
  const dataRoot = app.getPath('userData');
  const bootstrapRoot = getStorageBootstrapContext()?.bootstrapRoot ?? dataRoot;
  const controlRoot = findRepairControlRoot(bootstrapRoot);
  const canRecoverGatewayConfig = () => !deps.shutdown.isQuitting() && !isStorageExecutionFrozen() &&
    deps.gatewayConfigRecoveryAvailable();
  const getWriteBlocker = (): RepairFindingCode | undefined => {
    if (deps.shutdown.isQuitting() || isStorageExecutionFrozen()) return RepairFindingCode.CheckUnavailable;
    return getProfileRepairBlocker(dataRoot);
  };

  async function enterMaintenance(plan?: RepairHandoffPlan, stage?: (directory: string) => void): Promise<boolean> {
    const currentEnvironment = getRepairEnvironment(deps.getDevelopmentUrl());
    if (!currentEnvironment || deps.shutdown.isQuitting() || isStorageExecutionFrozen()) return false;
    if (plan && getWriteBlocker()) return false;
    const unfreeze = freezeStorageExecutionAdmission();
    let prepared: string | undefined;
    try {
      const relocation = readRelocationJournal(bootstrapRoot);
      if (relocation && relocation.stage !== RelocationStage.Cancelled &&
          relocation.stage !== RelocationStage.Activated) {
        unfreeze();
        return false;
      }
      const directory = ensureRepairControlRoot(bootstrapRoot);
      prepared = prepareRepairHandoff(directory, {
        appVersion: app.getVersion(), dataRoot, language: deps.getLanguage(),
        processes: captureRepairWriters(deps.getGatewayPid()), plan,
      });
      stage?.(directory);
      const id = prepared;
      // Even a failed cleanup may open diagnostics. Only its confirmed success can authorize the plan.
      await relaunchRepairApplication(currentEnvironment, [REPAIR_MODE_SWITCH]);
      deps.shutdown.quitForRepair(() => confirmRepairShutdown(directory, id));
      return true;
    } catch {
      if (prepared) {
        try { retireRepairHandoff(controlRoot, prepared); }
        catch { /* Preserve a blocked handoff if its exact identity is no longer readable. */ }
      }
      unfreeze();
      return false;
    }
  }

  let service: RepairService | undefined;
  const getService = (): RepairService => {
    if (service) return service;
    service = new RepairService({
      mode: RepairMode.Application,
      language: deps.getLanguage(),
      dataRoot,
      controlRoot,
      runtimeRoot: environment?.runtimeRoot,
      developmentRuntime: !!environment?.devServerUrl,
      getGatewayFailed: deps.getGatewayFailed,
      getWriteBlocker,
      canRecoverGatewayConfig,
      onEnterMaintenance: enterMaintenance,
    });
    service.subscribe(status => {
      const window = deps.getWindow();
      if (!window || window.isDestroyed() || window.webContents.isDestroyed() ||
          window.webContents.getURL() !== deps.getTrustedUrl()) return;
      try { window.webContents.send(RepairModeIpc.Changed, status); }
      catch { /* The window may have retired while the scan completed. */ }
    });
    return service;
  };
  if (environment) {
    registerRepairModeIpc({
      getService,
      getWindow: deps.getWindow,
      isTrustedUrl: url => url === deps.getTrustedUrl(),
      gatewayConfigRecovery: createGatewayConfigRecovery({
        dataRoot,
        controlRoot,
        runtimeRoot: environment.runtimeRoot,
        available: canRecoverGatewayConfig,
        getWriteBlocker,
        selectFile: async () => {
          const window = deps.getWindow();
          if (!window || window.isDestroyed()) return undefined;
          const result = await dialog.showOpenDialog(window, { properties: ['openFile'] });
          return window === deps.getWindow() && !window.isDestroyed() && !result.canceled
            ? result.filePaths[0] : undefined;
        },
        openFile: async filename => (await shell.openPath(filename)) === '',
        enterMaintenance: (plan, stage) => deps.gatewayConfigRecoveryAvailable()
          ? enterMaintenance(plan, stage) : Promise.resolve(false),
      }),
      takeStartupVerification: () => {
        try { return takeStartupVerification(controlRoot, app.getVersion(), dataRoot); }
        catch { return null; }
      },
    });
  }

  const verification = getRepairStartupVerification();
  let verifying = !!verification;
  const verifyGateway = !!verification?.verifyGateway;
  const verifyProductDatabase = !!verification?.verifyProductDatabase;
  let verificationWindowReady = false;
  let verificationInitializationReady = false;
  let productDatabaseReady = false;
  let gatewayReady: boolean | undefined;
  let verificationTimeout: ReturnType<typeof setTimeout> | undefined;
  if (verifying) {
    app.once('before-quit', () => finishVerification(RepairStartupVerificationOutcome.Unconfirmed));
    verificationTimeout = setTimeout(() =>
      finishVerification(RepairStartupVerificationOutcome.Unconfirmed), VERIFICATION_TIMEOUT_MS);
    verificationTimeout.unref();
  }
  function finishVerification(outcome: RepairStartupVerificationOutcome): void {
    if (!verifying) return;
    clearTimeout(verificationTimeout);
    try {
      finishBootRepairVerification(outcome);
      const window = deps.getWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed() &&
          window.webContents.getURL() === deps.getTrustedUrl())
        window.webContents.send(RepairModeIpc.StartupVerificationReady);
    }
    catch { console.warn('[RepairMode] Startup verification could not be saved.'); }
    verifying = false;
  }
  function evaluateVerification(): void {
    if (verifying && verificationWindowReady && verificationInitializationReady &&
        (!verifyGateway || gatewayReady !== undefined)) {
      finishVerification((!verifyGateway || gatewayReady) && (!verifyProductDatabase || productDatabaseReady)
        ? RepairStartupVerificationOutcome.Passed : RepairStartupVerificationOutcome.Failed);
    }
  }
  return {
    enterMaintenance: environment ? () => enterMaintenance() : undefined,
    markWindowReady: () => {
      verificationWindowReady = true;
      evaluateVerification();
    },
    markInitializationReady: (readProductDatabase: () => void) => {
      verificationInitializationReady = true;
      if (verifying && verifyProductDatabase) {
        try {
          readProductDatabase();
          productDatabaseReady = true;
        } catch {
          productDatabaseReady = false;
        }
      }
      evaluateVerification();
    },
    markGatewayFinished: (ready: boolean) => {
      gatewayReady = ready;
      evaluateVerification();
    },
    markInitializationFailed: () => finishVerification(RepairStartupVerificationOutcome.Failed),
  };
}
