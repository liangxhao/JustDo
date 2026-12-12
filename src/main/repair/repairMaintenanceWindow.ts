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
import {
  REPAIR_MODE_DOCUMENT,
  startApplicationRendererHost,
} from '../core/window/renderer/applicationRendererHost';
import { assertStorageProcessesRetired } from '../storage/relocationProcessRetirement';
import { readStorageDirectoryIdentity } from '../storage/relocationState';
import {
  canRepairProfile,
  consumeRepairHandoffPlan,
  getAuthorizedRepairPlan,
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
  controlRoot: string;
  dataRoot?: string;
  request: RepairHandoff | null;
  readActiveRoot: () => string | undefined;
  validRecord: boolean;
}): Promise<void> {
  const { controlRoot, request, validRecord } = options;
  let dataRoot = options.dataRoot;
  const language = request?.language ?? (app.getSystemLocale().startsWith('zh') ? 'zh' : 'en');
  let profileIdentity: string | undefined;
  try { if (dataRoot) profileIdentity = readStorageDirectoryIdentity(dataRoot); }
  catch { dataRoot = undefined; }
  const ownsApprovedProfile = !request || request.profileIdentity === profileIdentity;
  let knownProcessesRetired = !request;
  let gatewayRetired = request?.cleanShutdown === true;
  let retirementCheck: Promise<void> | undefined;
  let installQuitPending = false;
  const runtimeRoot = path.join(process.resourcesPath, 'cfmind');
  const refreshRetirement = async (): Promise<void> => {
    if (!validRecord || (knownProcessesRetired && gatewayRetired)) return;
    retirementCheck ??= (async () => {
      if (request && !knownProcessesRetired) {
        try {
          await assertStorageProcessesRetired(request.processes);
          knownProcessesRetired = true;
        } catch {
          // The user can recheck after the old process exits.
        }
      }
      if (knownProcessesRetired && !gatewayRetired) {
        gatewayRetired = await probeRepairGatewayRetirement(path.join(runtimeRoot, 'node-runtime', 'node.exe'));
      }
    })().finally(() => { retirementCheck = undefined; });
    await retirementCheck;
  };
  const canWrite = () => {
    if (!validRecord || !knownProcessesRetired || !gatewayRetired || !dataRoot || !ownsApprovedProfile || !profileIdentity)
      return false;
    try {
      return options.readActiveRoot() === dataRoot && canRepairProfile(dataRoot) &&
        readStorageDirectoryIdentity(dataRoot) === profileIdentity;
    } catch {
      return false;
    }
  };
  const service = new RepairService({
    mode: RepairMode.Maintenance,
    language,
    dataRoot,
    controlRoot,
    runtimeRoot,
    canWrite,
    canStartRepair: () => !installQuitPending,
  });
  await app.whenReady();
  const host = await startApplicationRendererHost(path.join(app.getAppPath(), 'dist', 'repair-mode'), {
    entry: REPAIR_MODE_DOCUMENT,
  });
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
    await host.close();
    throw error;
  }
  window.removeMenu();
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    if (url !== host.url) event.preventDefault();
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
  const canReturnToApplication = () => knownProcessesRetired && !hasInterruptedRepair(controlRoot);
  const busy = () => activeWork > 0;
  const closeAfterWork = () => {
    if (busy() || window.isDestroyed()) return;
    if (rendererGone && !installQuitPending) {
      const detail = language === 'zh' ? '修复窗口无法显示。' : 'The repair window could not display.';
      dialog.showErrorBox(PRODUCT_NAME, `${detail}\n\n${repairFallbackHint(language)}`);
    }
    if (rendererGone || installQuitPending) window.close();
  };
  const runWork = async (operation: () => Promise<RepairStatus>): Promise<RepairStatus> => {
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
        code === RepairFindingCode.ConfigRecoverablePrefix),
      verifyProductDatabase: status.repaired.includes(RepairFindingCode.ProductIndexes),
    });
  };
  const removeHandoff = () => {
    if (request && !handoffRetired) {
      retireRepairHandoff(controlRoot, request.id);
      handoffRetired = true;
    }
  };
  const installer = createInstallerShutdownListener(() => {
    installQuitPending = true;
    closeAfterWork();
  });
  void installer.ready.catch(() => {});
  const unsubscribe = service.subscribe(status => {
    try { verificationId = scheduleVerification(status) ?? verificationId; }
    catch { console.warn('[RepairMode] Startup verification could not be scheduled.'); }
    if (!window.isDestroyed() && !contents.isDestroyed() && contents.getURL() === host.url) {
      try { contents.send(RepairModeIpc.Changed, status); }
      catch { /* The next current window reads the service status. */ }
    }
  });
  const unregister = registerRepairModeIpc({
    getWindow: () => window,
    getService: () => service,
    isTrustedUrl: url => !installQuitPending && url === host.url,
    prepare: refreshRetirement,
    runWork,
    startApplication: () => {
      if (finishing || installQuitPending || busy() || !canReturnToApplication()) return false;
      try {
        removeHandoff();
        app.relaunch({
          execPath: app.getPath('exe'),
          args: verificationId ? [`${REPAIR_VERIFICATION_SWITCH}=${verificationId}`] : [],
        });
        finishing = true;
        window.close();
        return true;
      } catch {
        return false;
      }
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
    installer.stop();
    app.removeListener('second-instance', focus);
    void host.close().finally(() => { if (!openingFailed) app.exit(0); });
  });
  contents.once('render-process-gone', () => {
    rendererGone = true;
    closeAfterWork();
  });
  try {
    await window.loadURL(host.url);
    if (window.isDestroyed() || installQuitPending) return;
    await runWork(async () => {
      await refreshRetirement();
      if (installQuitPending) return service.getStatus();
      const plan = request && profileIdentity && canWrite()
        ? getAuthorizedRepairPlan(request, app.getVersion(), profileIdentity)
        : undefined;
      if (plan && request) {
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
