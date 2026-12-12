import { randomUUID } from 'node:crypto';

import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { afterEach, expect, test, vi } from 'vitest';

import { RepairModeIpc } from '../../shared/app/repairMode';
import { registerRepairModeIpc } from './repairIpc';
import type { RepairService } from './repairService';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>(),
  clipboard: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
    removeHandler: (channel: string) => mocks.handlers.delete(channel),
  },
  clipboard: { writeText: mocks.clipboard },
}));
afterEach(() => {
  mocks.handlers.clear();
  vi.clearAllMocks();
});

test('uses the current repair window and its exact main frame for write requests', async () => {
  const url = 'http://127.0.0.1:54001/repair-mode.html';
  const frame = { url };
  const contents = { mainFrame: frame };
  const window = { webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow;
  const apply = vi.fn();
  const service = { apply } as unknown as RepairService;
  const unregister = registerRepairModeIpc({
    getWindow: () => window,
    getService: () => service,
    isTrustedUrl: candidate => candidate === url,
  });
  const handle = mocks.handlers.get(RepairModeIpc.Apply)!;
  const invoke = (senderFrame: object, ...args: unknown[]) =>
    handle({ sender: contents, senderFrame } as unknown as IpcMainInvokeEvent, ...args);
  const id = randomUUID();

  await expect(invoke({ url }, id)).rejects.toThrow('unavailable');
  await expect(invoke(frame, 'legacy.sql')).rejects.toThrow('Invalid repair plan');
  frame.url = 'http://127.0.0.1:54002/repair-mode.html';
  await expect(invoke(frame, id)).rejects.toThrow('unavailable');
  expect(apply).not.toHaveBeenCalled();
  frame.url = url;
  await invoke(frame, id);
  expect(apply).toHaveBeenCalledExactlyOnceWith(id);
  unregister();
  expect(mocks.handlers.size).toBe(0);
});

test('does not apply a plan if the caller navigates while repair preparation is pending', async () => {
  const url = 'http://127.0.0.1:54001/repair-mode.html';
  const frame = { url };
  const contents = { mainFrame: frame };
  const window = { webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow;
  const apply = vi.fn();
  const unregister = registerRepairModeIpc({
    getWindow: () => window,
    getService: () => ({ apply }) as unknown as RepairService,
    isTrustedUrl: candidate => candidate === url,
    prepare: async () => { frame.url = 'about:blank'; },
  });
  const invoke = mocks.handlers.get(RepairModeIpc.Apply)!;

  await expect(invoke({ sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent, randomUUID()))
    .rejects.toThrow('unavailable');
  expect(apply).not.toHaveBeenCalled();
  unregister();
});
