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
  reportActivity: () => Promise<ServiceDiagnosticResult>;
};

export function registerServiceDiagnosticsHandlers(options: ServiceDiagnosticsOptions): void {
  const probes = {
    [ServiceDiagnosticAction.Jwt]: options.testJwt,
    [ServiceDiagnosticAction.LiteLlm]: options.testLiteLlm,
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
    let result: ServiceDiagnosticResult;
    try {
      if (action === ServiceDiagnosticAction.Activity) {
        result = await options.reportActivity();
      } else {
        const controller = new AbortController();
        const onDestroyed = () => controller.abort();
        event.sender.once('destroyed', onDestroyed);
        try {
          result = await probes[action](controller.signal);
        } finally {
          if (!event.sender.isDestroyed()) event.sender.removeListener('destroyed', onDestroyed);
        }
      }
    } catch {
      // A thrown error cannot tell the caller whether an activity POST was accepted.
      const status = action === ServiceDiagnosticAction.Activity
        ? ServiceDiagnosticStatus.Unconfirmed : ServiceDiagnosticStatus.Failed;
      result = { status, reason: 'unavailable' };
    }
    return { ...result, elapsedMs: Math.round(performance.now() - began) };
  });
}
