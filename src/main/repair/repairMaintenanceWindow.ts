import path from 'node:path';

import { app, BrowserWindow, dialog } from 'electron';

import {
  RepairFindingCode,
  RepairMode,
  RepairModeIpc,
  RepairPhase,
  type RepairStatus,
} from '../../shared/app/repairMode';
import { PRODUCT_NAME } from '../../shared/productMetadata';
import { createInstallerShutdownListener } from '../core/app/installerShutdown';
import { bindDevelopmentParentShutdown, createDevSessionLifecycle } from '../core/development/devSessionLifecycle';
import {
  REPAIR_MODE_DOCUMENT,
  startApplicationRendererHost,
} from '../core/window/renderer/applicationRendererHost';
import { assertStorageProcessesRetired } from '../storage/relocationProcessRetirement';
import { readStorageDirectoryIdentity } from '../storage/relocationState';
import { discardStagedGatewayConfig, isGatewayConfigRecoveryCode } from './gatewayConfigRecovery';
import { relaunchRepairApplication, type RepairEnvironment } from './repairEnvironment';
import {
  consumeRepairHandoffPlan,
  getAuthorizedRepairPlan,
  getProfileRepairBlocker,
  prepareStartupVerification,
  REPAIR_VERIFICATION_SWITCH,
  type RepairHandoff,
  retireRepairHandoff,
} from './repairHandoff';
import { registerRepairModeIpc } from './repairIpc';
import { hasInterruptedRepair } from './repairModePaths';
import { repairFallbackHint } from './repairNativeDialog';
import { probeRepairGatewayRetirement } from './repairProcessRetirement';
import { RepairService } from './repairService';

export async function runRepairMaintenanceWindow(options: {
  environment: RepairEnvironment;
  controlRoot: string;
  dataRoot?: string;
  request: RepairHandoff | null;
  readActiveRoot: () => string | undefined;
  validRecord: boolean;
  allowOrphanGatewayProbe: boolean;
}): Promise<void> {
  const { controlRoot, environment, request, validRecord } = options;
  let dataRoot = options.dataRoot;
  const language = request?.language ?? (app.getSystemLocale().startsWith('zh') ? 'zh' : 'en');
  let profileIdentity: string | undefined;
  try { if (dataRoot) profileIdentity = readStorageDirectoryIdentity(dataRoot); }
  catch { dataRoot = undefined; }
  const ownsApprovedProfile = !request || request.profileIdentity === profileIdentity;
  let knownProcessesRetired = !request;
  let gatewayRetired = request?.cleanShutdown === true;
  let retirementCheck: Promise<void> | undefined;
  let quitPending = false;
  const { devServerUrl, runtimeRoot } = environment;
  const refreshKnownProcesses = async () => {
    if (!validRecord || !request || knownProcessesRetired) return;
    try {
      await assertStorageProcessesRetired(request.processes);
      knownProcessesRetired = true;
    } catch {
      // The user can recheck after the old process exits.
    }
  };
  const refreshRetirement = async (checkKnownProcesses = true): Promise<void> => {
    if (!validRecord || (knownProcessesRetired && gatewayRetired)) return;
    retirementCheck ??= (async () => {
      if (checkKnownProcesses) await refreshKnownProcesses();
      if (knownProcessesRetired && !gatewayRetired && options.allowOrphanGatewayProbe) {
        gatewayRetired = await probeRepairGatewayRetirement(path.join(runtimeRoot, 'node-runtime', 'node.exe'));
      }
    })().finally(() => { retirementCheck = undefined; });
    await retirementCheck;
  };
  const getWriteBlocker = (): RepairFindingCode | undefined => {
    if (!validRecord) return RepairFindingCode.RecoveryRecordUnavailable;
    if (!dataRoot || !profileIdentity) return RepairFindingCode.ProfileUnavailable;
    if (!knownProcessesRetired || !gatewayRetired) return RepairFindingCode.RetirementUnconfirmed;
    try {
      if (!ownsApprovedProfile || options.readActiveRoot() !== dataRoot ||
          readStorageDirectoryIdentity(dataRoot) !== profileIdentity) return RepairFindingCode.ProfileChanged;
    } catch {
      return RepairFindingCode.ProfileUnavailable;
    }
    return getProfileRepairBlocker(dataRoot);
  };
  const canReturnToApplication = () => knownProcessesRetired && !hasInterruptedRepair(controlRoot);
  const authorizedPlan = () => request && profileIdentity
    ? getAuthorizedRepairPlan(request, app.getVersion(), profileIdentity)
    : undefined;
  const service = new RepairService({
    mode: RepairMode.Maintenance,
    language,
    dataRoot,
    controlRoot,
    runtimeRoot,
    developmentRuntime: !!devServerUrl,
    getWriteBlocker,
    canStartRepair: () => !quitPending,
    canStartApplication: () => !quitPending && canReturnToApplication(),
  });
  await app.whenReady();
  const host = devServerUrl ? undefined : await startApplicationRendererHost(
    path.join(app.getAppPath(), 'dist', 'repair-mode'), { entry: REPAIR_MODE_DOCUMENT },
  );
  const url = devServerUrl ? new URL(REPAIR_MODE_DOCUMENT, devServerUrl).href : host!.url;
  let window: BrowserWindow;
  try {
    window = new BrowserWindow({
      width: 920,
      height: 680,
      minWidth: 680,
      minHeight: 560,
      show: false,
      title: PRODUCT_NAME,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(app.getAppPath(), 'dist-electron', 'repairModePreload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        spellcheck: false,
      },
    });
  } catch (error) {
    await host?.close();
    throw error;
  }
  window.removeMenu();
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, target) => {
    if (target !== url) event.preventDefault();
  });
  contents.on('will-redirect', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  const focus = () => {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  app.on('second-instance', focus);

  let finishing = false;
  let openingFailed = false;
  let rendererGone = false;
  let activeWork = 0;
  let handoffRetired = false;
  let verificationId: string | undefined;
  const busy = () => activeWork > 0;
  const closeAfterWork = () => {
    if (busy() || window.isDestroyed()) return;
    if (rendererGone && !quitPending) {
      const detail = language === 'zh' ? '修复窗口无法显示。' : 'The repair window could not display.';
      dialog.showErrorBox(PRODUCT_NAME, `${detail}\n\n${repairFallbackHint(language)}`);
    }
    if (rendererGone || quitPending) window.close();
  };
  const runWork = async <T>(operation: () => Promise<T>): Promise<T> => {
    activeWork += 1;
    try {
      return await operation();
    } finally {
      activeWork -= 1;
      closeAfterWork();
    }
  };
  const scheduleVerification = (status: RepairStatus): string | undefined => {
    if (status.phase !== RepairPhase.Complete || !dataRoot || !status.repaired?.length) return;
    return prepareStartupVerification(controlRoot, {
      dataRoot,
      appVersion: app.getVersion(),
      verifyGateway: status.repaired.some(code => code === RepairFindingCode.ConfigLegacyBinding ||
        code === RepairFindingCode.ConfigRecoverablePrefix || isGatewayConfigRecoveryCode(code)),
      verifyProductDatabase: status.repaired.includes(RepairFindingCode.ProductIndexes),
    });
  };
  const removeHandoff = () => {
    if (request && !handoffRetired) {
      retireRepairHandoff(controlRoot, request.id);
      handoffRetired = true;
    }
  };
  const requestQuit = () => {
    quitPending = true;
    closeAfterWork();
  };
  const installer = app.isPackaged ? createInstallerShutdownListener(requestQuit) : undefined;
  let unbindDevParent: (() => void) | undefined;
  const unparentedDevSession = devServerUrl && !process.connected ? createDevSessionLifecycle(requestQuit) : undefined;
  void installer?.ready.catch(() => {});
  const unsubscribe = service.subscribe(status => {
    try { verificationId = scheduleVerification(status) ?? verificationId; }
    catch { console.warn('[RepairMode] Startup verification could not be scheduled.'); }
    if (!window.isDestroyed() && !contents.isDestroyed() && contents.getURL() === url) {
      try { contents.send(RepairModeIpc.Changed, status); }
      catch { /* The next current window reads the service status. */ }
    }
  });
  const unregister = registerRepairModeIpc({
    getWindow: () => window,
    getService: () => service,
    isTrustedUrl: candidate => !quitPending && candidate === url,
    prepare: refreshRetirement,
    runWork,
    startApplication: async () => {
      if (finishing || quitPending || busy() || !canReturnToApplication()) return false;
      return runWork(async () => {
        try {
          removeHandoff();
          await relaunchRepairApplication(environment, verificationId ? [REPAIR_VERIFICATION_SWITCH + '=' + verificationId] : []);
          finishing = true;
          window.close();
          return true;
        } catch {
          return false;
        }
      });
    },
  });
  window.on('close', event => {
    if (finishing) return;
    if (busy()) {
      event.preventDefault();
      return;
    }
    try { if (request && canReturnToApplication()) removeHandoff(); }
    catch { /* The next startup will preserve the pending work. */ }
  });
  window.once('closed', () => {
    unregister();
    unsubscribe();
    installer?.stop();
    unbindDevParent?.();
    unparentedDevSession?.stop();
    app.removeListener('second-instance', focus);
    const exit = () => { if (!openingFailed) app.exit(0); };
    if (host) void host.close().finally(exit);
    else exit();
  });
  contents.once('render-process-gone', () => {
    rendererGone = true;
    closeAfterWork();
  });
  if (devServerUrl) {
    unbindDevParent = bindDevelopmentParentShutdown(requestQuit);
    unparentedDevSession?.follow(devServerUrl);
  }
  if (window.isDestroyed()) return;
  try {
    await window.loadURL(url);
    if (window.isDestroyed() || quitPending) return;
    await runWork(async () => {
      const checkBeforeHome = !authorizedPlan() && !hasInterruptedRepair(controlRoot);
      if (checkBeforeHome) await refreshKnownProcesses();
      if (quitPending) return service.getStatus();
      if (validRecord && !authorizedPlan() && canReturnToApplication()) return service.showHome();
      await refreshRetirement(!checkBeforeHome);
      if (quitPending) return service.getStatus();
      const plan = !getWriteBlocker() ? authorizedPlan() : undefined;
      if (plan && request) {
        if (plan.gatewayConfigCode) {
          const status = await service.resume(plan);
          discardStagedGatewayConfig(controlRoot, plan.id);
          consumeRepairHandoffPlan(controlRoot, request.id);
          return status;
        }
        consumeRepairHandoffPlan(controlRoot, request.id);
        return service.resume(plan);
      }
      return service.scan();
    });
  } catch (error) {
    openingFailed = true;
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }
}
