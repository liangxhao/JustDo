import { type BrowserWindow, ipcMain } from 'electron';

import {
  ServiceDiagnosticAction,
  type ServiceDiagnosticResult,
  ServiceDiagnosticsIpc,
  ServiceDiagnosticStatus,
} from '../../../shared/app/serviceDiagnostics';

type ServiceDiagnosticsOptions = {
  getMainWindow: () => BrowserWindow | null;
  isQuitting: () => boolean;
  testJwt: (signal: AbortSignal) => Promise<ServiceDiagnosticResult>;
  testLiteLlm: (signal: AbortSignal) => Promise<ServiceDiagnosticResult>;
  reportActivity: (signal: AbortSignal) => Promise<ServiceDiagnosticResult>;
};

export function registerServiceDiagnosticsHandlers(options: ServiceDiagnosticsOptions): void {
  const actions = {
    [ServiceDiagnosticAction.Jwt]: options.testJwt,
    [ServiceDiagnosticAction.LiteLlm]: options.testLiteLlm,
    [ServiceDiagnosticAction.Activity]: options.reportActivity,
  };

  ipcMain.handle(ServiceDiagnosticsIpc.Run, async (event, request: unknown): Promise<ServiceDiagnosticResult> => {
    const window = options.getMainWindow();
    if (
      !window || window.isDestroyed() || event.sender.isDestroyed() ||
      event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
    ) {
      throw new Error('Service diagnostics require the main application frame.');
    }
    const action = Object.values(ServiceDiagnosticAction).find(candidate => candidate === request);
    if (!action) throw new Error('Invalid service diagnostic action.');
    if (options.isQuitting()) return { status: ServiceDiagnosticStatus.Skipped, reason: 'interrupted' };

    const began = performance.now();
    const controller = new AbortController();
    const onDestroyed = () => controller.abort();
    event.sender.once('destroyed', onDestroyed);
    let result: ServiceDiagnosticResult;
    try {
      result = await actions[action](controller.signal);
    } catch {
      const status = action === ServiceDiagnosticAction.Activity
        ? ServiceDiagnosticStatus.Unconfirmed : ServiceDiagnosticStatus.Failed;
      result = { status, reason: 'unavailable' };
    } finally {
      if (!event.sender.isDestroyed()) event.sender.removeListener('destroyed', onDestroyed);
    }
    return { ...result, elapsedMs: Math.round(performance.now() - began) };
  });
}
