import { EventEmitter } from 'node:events';

import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { expect, test, vi } from 'vitest';

import {
  ServiceDiagnosticAction,
  type ServiceDiagnosticResult,
  ServiceDiagnosticsIpc,
  ServiceDiagnosticStatus,
} from '../../../shared/app/serviceDiagnostics';
import { registerServiceDiagnosticsHandlers } from './serviceDiagnostics';

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, action: unknown) => Promise<ServiceDiagnosticResult>>(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: handlers.set.bind(handlers) },
}));

function setup() {
  const mainFrame = {};
  const sender = Object.assign(new EventEmitter(), { mainFrame, isDestroyed: () => false });
  const window = { webContents: sender, isDestroyed: () => false };
  const event = { sender, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  const success = async (): Promise<ServiceDiagnosticResult> => ({ status: ServiceDiagnosticStatus.Success });
  const testJwt = vi.fn((_signal: AbortSignal) => success());
  const testLiteLlm = vi.fn((_signal: AbortSignal) => success());
  const reportActivity = vi.fn((_signal: AbortSignal) => success());
  registerServiceDiagnosticsHandlers({
    getMainWindow: () => window as unknown as BrowserWindow,
    isQuitting: () => false,
    testJwt,
    testLiteLlm,
    reportActivity,
  });
  return { event, sender, testJwt, testLiteLlm, reportActivity, run: handlers.get(ServiceDiagnosticsIpc.Run)! };
}

test('accepts fixed actions from the main frame and rejects other sources and payloads', async () => {
  const { event, run, testJwt, testLiteLlm, reportActivity } = setup();

  await expect(run({ ...event, senderFrame: {} } as IpcMainInvokeEvent, ServiceDiagnosticAction.Jwt)).rejects.toThrow();
  await expect(run({ ...event, sender: { isDestroyed: () => false } } as IpcMainInvokeEvent, ServiceDiagnosticAction.Jwt)).rejects.toThrow();
  await expect(run(event, { action: ServiceDiagnosticAction.Jwt, url: 'https://arbitrary.example.test' })).rejects.toThrow();
  expect(testJwt).not.toHaveBeenCalled();

  for (const action of Object.values(ServiceDiagnosticAction)) {
    await expect(run(event, action)).resolves.toMatchObject({ status: ServiceDiagnosticStatus.Success, elapsedMs: expect.any(Number) });
  }
  expect(testJwt).toHaveBeenCalledTimes(1);
  expect(testLiteLlm).toHaveBeenCalledTimes(1);
  expect(reportActivity).toHaveBeenCalledTimes(1);
});

test('an unexpected report error leaves delivery unconfirmed without disclosing the exception', async () => {
  const { event, run, reportActivity } = setup();
  reportActivity.mockRejectedValueOnce(new Error('private-transport-message'));

  const result = await run(event, ServiceDiagnosticAction.Activity);

  expect(result).toEqual({
    status: ServiceDiagnosticStatus.Unconfirmed, reason: 'unavailable', elapsedMs: expect.any(Number),
  });
});

test('aborts the report when the originating window is destroyed', async () => {
  const { event, sender, run, reportActivity } = setup();
  const result = { status: ServiceDiagnosticStatus.Skipped, reason: 'interrupted' } as const;
  const execution = Promise.withResolvers<ServiceDiagnosticResult>();
  reportActivity.mockImplementationOnce(() => execution.promise);

  const pending = run(event, ServiceDiagnosticAction.Activity);
  const [signal] = reportActivity.mock.calls[0];
  signal.addEventListener('abort', () => execution.resolve(result), { once: true });
  sender.emit('destroyed');

  await expect(pending).resolves.toMatchObject(result);
  expect(sender.listenerCount('destroyed')).toBe(0);
});
