import { ipcRenderer } from 'electron';

import {
  type ApplicationRepairModeApi,
  type MaintenanceRepairModeApi,
  type RepairModeApi,
  RepairModeIpc,
  type RepairStartupVerificationOutcome,
  type RepairStatus,
} from '../../shared/app/repairMode';

const sharedRepairMode: RepairModeApi = {
  scan: () => ipcRenderer.invoke(RepairModeIpc.Scan),
  apply: planId => ipcRenderer.invoke(RepairModeIpc.Apply, planId),
  copyReport: () => ipcRenderer.invoke(RepairModeIpc.CopyReport),
  onStatus: callback => {
    const handler = (_event: Electron.IpcRendererEvent, status: RepairStatus) => callback(status);
    ipcRenderer.on(RepairModeIpc.Changed, handler);
    return () => ipcRenderer.removeListener(RepairModeIpc.Changed, handler);
  },
};

export function createApplicationRepairMode(): ApplicationRepairModeApi {
  let pendingOpen = false;
  const callbacks = new Set<() => void>();
  const verificationCallbacks = new Set<(outcome: RepairStartupVerificationOutcome) => void>();
  let pendingVerification: RepairStartupVerificationOutcome | undefined;
  const readVerification = () => {
    if (!verificationCallbacks.size) return;
    void (ipcRenderer.invoke(RepairModeIpc.ReadStartupVerification) as Promise<RepairStartupVerificationOutcome | null>)
      .then(outcome => {
        if (!outcome) return;
        if (!verificationCallbacks.size) pendingVerification = outcome;
        for (const callback of verificationCallbacks) callback(outcome);
      })
      .catch(() => {});
  };
  ipcRenderer.on(RepairModeIpc.StartupVerificationReady, readVerification);
  ipcRenderer.on(RepairModeIpc.OpenDiagnostics, () => {
    if (callbacks.size === 0) pendingOpen = true;
    for (const callback of callbacks) callback();
  });
  return {
    ...sharedRepairMode,
    inspectGatewayConfig: () => ipcRenderer.invoke(RepairModeIpc.InspectGatewayConfig),
    selectGatewayConfig: () => ipcRenderer.invoke(RepairModeIpc.SelectGatewayConfig),
    applyGatewayConfig: planId => ipcRenderer.invoke(RepairModeIpc.ApplyGatewayConfig, planId),
    openGatewayConfig: () => ipcRenderer.invoke(RepairModeIpc.OpenGatewayConfig),
    onOpenDiagnostics: callback => {
      callbacks.add(callback);
      if (pendingOpen) {
        pendingOpen = false;
        callback();
      }
      return () => { callbacks.delete(callback); };
    },
    onStartupVerification: callback => {
      verificationCallbacks.add(callback);
      if (pendingVerification) {
        const outcome = pendingVerification;
        pendingVerification = undefined;
        callback(outcome);
      }
      readVerification();
      return () => { verificationCallbacks.delete(callback); };
    },
  };
}

export const maintenanceRepairMode: MaintenanceRepairModeApi = {
  ...sharedRepairMode,
  getStatus: () => ipcRenderer.invoke(RepairModeIpc.Status),
  startApplication: () => ipcRenderer.invoke(RepairModeIpc.StartApplication),
};
