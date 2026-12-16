import { type BrowserWindow, clipboard, ipcMain, type IpcMainInvokeEvent } from 'electron';

import {
  type ApplicationRepairModeApi,
  RepairModeIpc,
  type RepairStartupVerificationOutcome,
  type RepairStatus,
} from '../../shared/app/repairMode';
import { isRepairRequestId } from './repairHandoff';
import type { RepairService } from './repairService';

type GatewayConfigRecoveryApi = Pick<ApplicationRepairModeApi,
  'inspectGatewayConfig' | 'selectGatewayConfig' | 'applyGatewayConfig' | 'openGatewayConfig'>;

const gatewayConfigReadChannels = [
  [RepairModeIpc.InspectGatewayConfig, 'inspectGatewayConfig'],
  [RepairModeIpc.SelectGatewayConfig, 'selectGatewayConfig'],
  [RepairModeIpc.OpenGatewayConfig, 'openGatewayConfig'],
] as const;

export function registerRepairModeIpc(deps: {
  getWindow: () => BrowserWindow | null;
  getService: () => RepairService;
  isTrustedUrl: (url: string) => boolean;
  prepare?: () => Promise<void>;
  runWork?: (operation: () => Promise<RepairStatus>) => Promise<RepairStatus>;
  startApplication?: () => boolean | Promise<boolean>;
  takeStartupVerification?: () => RepairStartupVerificationOutcome | null;
  gatewayConfigRecovery?: GatewayConfigRecoveryApi;
}): () => void {
  function assertCaller(event: IpcMainInvokeEvent): void {
    const window = deps.getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents ||
        !event.senderFrame || event.senderFrame !== window.webContents.mainFrame ||
        !deps.isTrustedUrl(event.senderFrame.url))
      throw new Error('Repair mode is unavailable.');
  }
  function serviceFor(event: IpcMainInvokeEvent): RepairService {
    assertCaller(event);
    return deps.getService();
  }
  const runWork = deps.runWork ?? ((operation: () => Promise<RepairStatus>) => operation());
  const prepare = deps.prepare;
  function runService(event: IpcMainInvokeEvent, operation: (service: RepairService) => Promise<RepairStatus>) {
    const service = serviceFor(event);
    if (!prepare) return runWork(() => operation(service));
    return runWork(async () => {
      await prepare();
      assertCaller(event);
      return operation(service);
    });
  }

  ipcMain.handle(RepairModeIpc.Scan, async (event, ...args: unknown[]) => {
    if (args.length) throw new Error('Invalid repair request.');
    return runService(event, service => service.scan());
  });
  ipcMain.handle(RepairModeIpc.Apply, async (event, ...args: unknown[]) => {
    const [planId] = args;
    if (args.length !== 1 || !isRepairRequestId(planId)) throw new Error('Invalid repair plan.');
    return runService(event, service => service.apply(planId));
  });
  ipcMain.handle(RepairModeIpc.CopyReport, (event, ...args: unknown[]) => {
    if (args.length) throw new Error('Invalid repair request.');
    const service = serviceFor(event);
    try {
      clipboard.writeText(service.getReport());
      return true;
    } catch {
      return false;
    }
  });
  if (deps.startApplication) {
    const startApplication = deps.startApplication;
    ipcMain.handle(RepairModeIpc.Status, (event, ...args: unknown[]) => {
      if (args.length) throw new Error('Invalid repair request.');
      return serviceFor(event).getStatus();
    });
    ipcMain.handle(RepairModeIpc.StartApplication, (event, ...args: unknown[]) => {
      if (args.length) throw new Error('Invalid repair request.');
      assertCaller(event);
      return startApplication();
    });
  }
  if (deps.takeStartupVerification) {
    const takeStartupVerification = deps.takeStartupVerification;
    ipcMain.handle(RepairModeIpc.ReadStartupVerification, (event, ...args: unknown[]) => {
      if (args.length) throw new Error('Invalid repair request.');
      assertCaller(event);
      return takeStartupVerification();
    });
  }
  const recovery = deps.gatewayConfigRecovery;
  if (recovery) {
    for (const [channel, method] of gatewayConfigReadChannels) {
      ipcMain.handle(channel, (event, ...args: unknown[]) => {
        if (args.length) throw new Error('Invalid configuration recovery request.');
        assertCaller(event);
        return recovery[method]();
      });
    }
    ipcMain.handle(RepairModeIpc.ApplyGatewayConfig, (event, ...args: unknown[]) => {
      const [planId] = args;
      if (args.length !== 1 || !isRepairRequestId(planId)) throw new Error('Invalid configuration recovery plan.');
      assertCaller(event);
      return recovery.applyGatewayConfig(planId);
    });
  }
  return () => {
    ipcMain.removeHandler(RepairModeIpc.Scan);
    ipcMain.removeHandler(RepairModeIpc.Apply);
    ipcMain.removeHandler(RepairModeIpc.CopyReport);
    if (deps.startApplication) {
      ipcMain.removeHandler(RepairModeIpc.Status);
      ipcMain.removeHandler(RepairModeIpc.StartApplication);
    }
    if (deps.takeStartupVerification) ipcMain.removeHandler(RepairModeIpc.ReadStartupVerification);
    if (recovery) {
      for (const [channel] of gatewayConfigReadChannels) ipcMain.removeHandler(channel);
      ipcMain.removeHandler(RepairModeIpc.ApplyGatewayConfig);
    }
  };
}
