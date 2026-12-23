import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  findWindowsLockingProcesses,
  terminateWindowsBlockingProcesses,
  terminateWindowsLockingProcess,
} from '../../core/filesystem/windowsFileLockDiagnostics';
import { captureExtensionFileLockTarget, createExtensionFileLockRecovery } from './extensionFileLocks';

vi.mock('../../core/filesystem/windowsFileLockDiagnostics', () => ({
  findWindowsLockingProcesses: vi.fn(),
  terminateWindowsBlockingProcesses: vi.fn(),
  terminateWindowsLockingProcess: vi.fn(),
}));

describe.skipIf(process.platform !== 'win32')('extension file lock actions', () => {
  let root: string;
  let directory: string;
  const verified = { name: 'python', pid: 1234, creationTime: '134385000000000001' };

  const setup = () => {
    const frame = { url: 'http://127.0.0.1:41831/', detached: false };
    const event = { sender: { mainFrame: frame }, senderFrame: frame } as unknown as IpcMainInvokeEvent;
    const recovery = createExtensionFileLockRecovery({
      isApplicationFrame: candidate => candidate.sender === event.sender &&
        candidate.senderFrame === event.sender.mainFrame,
      isProtectedProcess: pid => pid === 4321,
    });
    return { recovery, event };
  };

  beforeEach(() => {
    vi.resetAllMocks();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-lock-action-'));
    directory = path.join(root, 'extension');
    fs.mkdirSync(directory);
  });

  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('requires the original frame and consumes the selected process action only once', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const { recovery, event } = setup();
    const owner = { ...verified, path: path.join(directory, 'skill.py') };
    const target = {
      ...captureExtensionFileLockTarget(directory)!,
      processes: [
        owner,
        { ...owner, pid: 4321, name: 'gateway' },
        { name: 'explorer', pid: 2345 },
      ],
    };
    vi.mocked(terminateWindowsLockingProcess).mockResolvedValue(true);
    const offer = await recovery.offer(event, target);

    expect(offer?.processes.slice(1)).toEqual([
      { pid: 4321, name: 'gateway', path: owner.path },
      { pid: 2345, name: 'explorer', path: directory },
    ]);
    const token = offer?.processes[0]?.token;
    expect(token).toBeTypeOf('string');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await recovery.terminate({ ...event, senderFrame: null }, token)).toMatchObject({ success: false });
    expect(await recovery.terminate(event, owner.pid)).toMatchObject({ success: false });
    expect(terminateWindowsLockingProcess).not.toHaveBeenCalled();
    expect(await recovery.terminate(event, token)).toEqual({ success: true });
    expect(await recovery.terminate(event, token)).toMatchObject({ success: false });
    expect(terminateWindowsLockingProcess).toHaveBeenCalledExactlyOnceWith(directory, owner, target);
    expect(findWindowsLockingProcesses).not.toHaveBeenCalled();
  });

  it('rejects an action if a different directory now occupies the install path', async () => {
    const { recovery, event } = setup();
    const owner = { ...verified, path: path.join(directory, 'skill.py') };
    vi.mocked(findWindowsLockingProcesses).mockResolvedValue({ available: true, processes: [owner] });
    const offer = await recovery.offer(event, captureExtensionFileLockTarget(directory));
    const token = offer?.processes[0]?.token;
    expect(token).toBeTypeOf('string');
    expect(findWindowsLockingProcesses).toHaveBeenCalledExactlyOnceWith(directory, { includeProcessIdentity: true });

    fs.renameSync(directory, path.join(root, 'previous'));
    fs.mkdirSync(directory);

    expect(await recovery.terminate(event, token)).toMatchObject({ success: false });
    expect(terminateWindowsLockingProcess).not.toHaveBeenCalled();
  });

  it('keeps a failed action retryable for the same process without ending it concurrently', async () => {
    const { recovery, event } = setup();
    const owner = { ...verified, path: path.join(directory, 'skill.py') };
    const target = { ...captureExtensionFileLockTarget(directory)!, processes: [owner] };
    const token = (await recovery.offer(event, target, false))?.processes[0]?.token;
    const first = Promise.withResolvers<boolean>();
    vi.mocked(terminateWindowsLockingProcess).mockReturnValueOnce(first.promise).mockResolvedValueOnce(true);

    const ending = recovery.terminate(event, token);
    expect(await recovery.terminate(event, token)).toMatchObject({ success: false, retryable: true });
    expect(terminateWindowsLockingProcess).toHaveBeenCalledTimes(1);
    first.resolve(false);
    expect(await ending).toMatchObject({ success: false, retryable: true });

    expect(await recovery.terminate(event, token)).toEqual({ success: true });
    expect(await recovery.terminate(event, token)).not.toHaveProperty('retryable');
    expect(terminateWindowsLockingProcess).toHaveBeenCalledTimes(2);
    expect(terminateWindowsLockingProcess).toHaveBeenLastCalledWith(directory, owner, target);
    expect(findWindowsLockingProcesses).not.toHaveBeenCalled();
  });

  it('expires a failed action if the install directory changed while ending the process', async () => {
    const { recovery, event } = setup();
    const owner = { ...verified, path: path.join(directory, 'skill.py') };
    const target = { ...captureExtensionFileLockTarget(directory)!, processes: [owner] };
    const token = (await recovery.offer(event, target, false))?.processes[0]?.token;
    const first = Promise.withResolvers<boolean>();
    vi.mocked(terminateWindowsLockingProcess).mockReturnValueOnce(first.promise);
    const ending = recovery.terminate(event, token);

    fs.renameSync(directory, path.join(root, 'previous'));
    fs.mkdirSync(directory);
    first.resolve(false);

    expect(await ending).not.toHaveProperty('retryable');
    expect(await recovery.terminate(event, token)).toMatchObject({ success: false });
    expect(terminateWindowsLockingProcess).toHaveBeenCalledTimes(1);
  });

  it('runs automatic cleanup for eligible holders and only shows unresolved processes', async () => {
    const { recovery, event } = setup();
    const python = { ...verified, path: path.join(directory, 'skill.py') };
    const node = { ...python, pid: 2345, name: 'node' };
    const gateway = { ...node, pid: 4321 };
    const shell = { ...python, pid: 3456, name: 'powershell' };
    const target = { ...captureExtensionFileLockTarget(directory)!, processes: [python, node, gateway, shell] };
    vi.mocked(terminateWindowsBlockingProcesses).mockResolvedValue(new Set([python.pid, shell.pid]));

    const result = await recovery.recover(event, target);

    expect(terminateWindowsBlockingProcesses).toHaveBeenCalledExactlyOnceWith(directory, [python, node, shell], target);
    expect(result).toEqual({
      released: true,
      offer: { processes: [
        { name: node.name, pid: node.pid, path: node.path, token: expect.any(String) },
        { name: gateway.name, pid: gateway.pid, path: gateway.path },
      ] },
    });
    expect(terminateWindowsLockingProcess).not.toHaveBeenCalled();
  });

  it('omits the process offer when all observed blockers were terminated', async () => {
    const { recovery, event } = setup();
    const owner = { ...verified, path: path.join(directory, 'skill.py') };
    const target = { ...captureExtensionFileLockTarget(directory)!, processes: [owner] };
    vi.mocked(terminateWindowsBlockingProcesses).mockResolvedValue(new Set([owner.pid]));

    expect(await recovery.recover(event, target)).toEqual({ released: true });
  });

  it('offers manual termination without another automatic attempt after update recovery', async () => {
    const { recovery, event } = setup();
    const owner = { ...verified, path: path.join(directory, 'skills') };
    const target = { ...captureExtensionFileLockTarget(directory)!, processes: [owner], autoReleaseAttempted: true } as const;

    expect((await recovery.offer(event, target))?.processes).toEqual([
      { name: owner.name, pid: owner.pid, path: owner.path, token: expect.any(String) },
    ]);
    expect(terminateWindowsBlockingProcesses).not.toHaveBeenCalled();
  });

  it('keeps the manual action available if automatic recovery cannot be confirmed', async () => {
    const { recovery, event } = setup();
    const owner = { ...verified, path: path.join(directory, 'skill.py') };
    const target = { ...captureExtensionFileLockTarget(directory)!, processes: [owner] };
    vi.mocked(terminateWindowsBlockingProcesses).mockRejectedValue(new Error('Could not verify the blocker'));

    const offer = await recovery.offer(event, target);

    expect(offer?.processes).toEqual([
      { name: owner.name, pid: owner.pid, path: owner.path, token: expect.any(String) },
    ]);
  });
});
