// @vitest-environment jsdom
import { fireEvent, screen, within } from '@testing-library/dom';
import { afterEach, expect, test, vi } from 'vitest';

import { StorageMaintenancePhase, type StorageMaintenanceStatus } from '../shared/storage/storageRelocation';
import template from './storage-maintenance.html?raw';

const waiting: StorageMaintenanceStatus = {
  language: 'zh', canRetry: false, canCancel: false,
};

async function openMaintenance(status: Promise<StorageMaintenanceStatus>) {
  mountMaintenancePage();
  let render!: (progress: StorageMaintenanceStatus) => void;
  const cancel = vi.fn(async () => {});
  const retry = vi.fn(async () => {});
  Object.defineProperty(window, 'storageMaintenance', {
    configurable: true,
    value: {
      status: () => status,
      onChanged: (listener: typeof render) => { render = listener; },
      retry,
      cancel,
    },
  });
  await import('./storageMaintenance');
  return { render, retry, cancel };
}

function mountMaintenancePage() {
  document.body.innerHTML = template.match(/<body>([\s\S]*)<\/body>/u)![1];
}

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(window, 'storageMaintenance');
  vi.resetModules();
});

test('renders the current migration stage when the window opens during copying and advances on updates', async () => {
  const { render } = await openMaintenance(Promise.resolve({
    ...waiting,
    phase: StorageMaintenancePhase.CopyingData,
    copyProgress: { copiedFiles: 1, totalFiles: 3, copiedBytes: 1024, totalBytes: 4096 },
  }));
  const progress = within(await screen.findByRole('list', { name: '迁移进度' }));
  expect(progress.getByText('复制数据').closest('li')?.getAttribute('aria-current')).toBe('step');
  const bytes = screen.getByRole<HTMLProgressElement>('progressbar', { name: '文件复制进度' });
  expect(bytes.value).toBe(1024);
  expect(bytes.max).toBe(4096);
  expect(screen.getByText('已复制 1 / 3 个文件 · 1 KiB / 4 KiB')).toBeTruthy();

  render({ ...waiting, phase: StorageMaintenancePhase.CleaningSource, destinationActive: true });
  expect(progress.getByText('清理旧副本').closest('li')?.getAttribute('aria-current')).toBe('step');
  expect(progress.getByText('复制数据').closest('li')?.hasAttribute('aria-current')).toBe(false);
  expect(screen.getByRole('status').textContent).toContain('完成后会自动重启');
  expect(screen.queryByRole('progressbar')).toBeNull();
});

test('shows identified file owners by name and PID and offers to return to the original location', async () => {
  let resolveStatus!: (progress: StorageMaintenanceStatus) => void;
  const status = new Promise<StorageMaintenanceStatus>(resolve => { resolveStatus = resolve; });
  const { render, cancel } = await openMaintenance(status);
  const failure = { ...waiting, error: 'failed' as const, errorPath: 'D:\\data\\profile.db', canCancel: true };
  render({ ...failure, blocking: { kind: 'file', checking: true, processes: [] } });
  expect(screen.getByText('正在查找相关进程…')).toBeTruthy();

  const name = '<img src=x onerror=alert(1)>.exe';
  render({ ...failure, blocking: { kind: 'file', processes: [
    { pid: 81, name, appOwned: false },
    { pid: 82, name: 'node.exe', appOwned: true },
  ] } });
  resolveStatus(waiting);
  await status;

  const processes = within(screen.getByRole('list', { name: '占用该位置的进程' }));
  expect(processes.getByText(name)).toBeTruthy();
  expect(processes.queryByRole('img')).toBeNull();
  expect(processes.getByText('PID 81 · 其他程序')).toBeTruthy();
  expect(processes.getByText('node.exe')).toBeTruthy();
  expect(processes.getByText('PID 82 · 应用相关进程')).toBeTruthy();
  expect(screen.getByText('D:\\data\\profile.db')).toBeTruthy();
  expect(screen.getByText(/保留迁移窗口及其进程/)).toBeTruthy();
  expect(screen.getByText(/可在设置中选择空文件夹重新迁移/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '返回原位置' }));
  expect(cancel).toHaveBeenCalledOnce();
  render(waiting);
  expect(screen.queryByRole('list')).toBeNull();
});

test('gives wait guidance for an application process and reports an unidentified result', async () => {
  const { render } = await openMaintenance(Promise.resolve(waiting));
  const failure = { ...waiting, language: 'en' as const, error: 'failed' as const };
  render({ ...failure, blocking: { kind: 'retirement', processes: [{ pid: 93, name: 'node.exe', appOwned: true }] } });
  expect(screen.getByRole('list', { name: 'Processes still running' })).toBeTruthy();
  expect(screen.getByText('PID 93 · Application-related process')).toBeTruthy();
  expect(screen.getByText('Once those processes exit, close the migration window and reopen the app.')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();

  render({ ...failure, blocking: { kind: 'retirement', processes: [] } });
  expect(screen.getByText(/Could not identify the related processes/)).toBeTruthy();
  expect(screen.queryByRole('list')).toBeNull();
});

test('explains how to recover when the previous shutdown did not leave a handoff record', async () => {
  const { render, retry } = await openMaintenance(Promise.resolve(waiting));
  const interrupted = { ...waiting, error: 'shutdown-incomplete' as const };
  render({ ...interrupted, canRetry: true });

  expect(screen.getByText(/上次退出时未写完迁移交接记录/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '检查退出状态' }));
  expect(retry).toHaveBeenCalledOnce();

  render({ ...interrupted, canCancel: true });

  expect(screen.getByText(/已确认旧进程退出/)).toBeTruthy();
  expect(screen.getByRole('button', { name: '返回原位置' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '检查退出状态' })).toBeNull();
});

test('keeps the failed step visible and offers completion after the destination activates', async () => {
  await openMaintenance(Promise.resolve({
    ...waiting,
    phase: StorageMaintenancePhase.CleaningSource,
    error: 'failed',
    errorDetail: '无法写入迁移完成记录。',
    destinationActive: true,
    canRetry: true,
  }));

  const progress = within(await screen.findByRole('list', { name: '迁移进度' }));
  expect(progress.getByText('清理旧副本').closest('li')?.dataset.state).toBe('failed');
  expect(screen.getByRole('alert').textContent).toContain('新位置已经启用');
  expect(screen.getByRole('button', { name: '完成迁移' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '返回原位置' })).toBeNull();
});

test('shows recovery guidance instead of a blank window when status is unavailable', async () => {
  const status = Promise.withResolvers<StorageMaintenanceStatus>();
  await openMaintenance(status.promise);

  status.reject(new Error('IPC is unavailable.'));

  expect((await screen.findByRole('alert')).textContent).toMatch(/查看已保存的状态|check the saved status/);
  expect(screen.queryByRole('button')).toBeNull();
});

test('shows connection guidance when the packaged preload is unavailable', async () => {
  mountMaintenancePage();

  await import('./storageMaintenance');

  expect(screen.getByRole('alert').textContent).toMatch(/无法读取迁移状态|Could not read the migration status/);
});

test('reports an uncertain recovery action and accepts authoritative status updates afterward', async () => {
  const failure = { ...waiting, error: 'failed' as const, canRetry: true, errorDetail: '旧副本正被占用。' };
  const { retry, render } = await openMaintenance(Promise.resolve(failure));
  retry.mockRejectedValueOnce(new Error('IPC response lost.'));

  fireEvent.click(await screen.findByRole('button', { name: '重试' }));
  expect(await screen.findByText(/无法确认操作结果/)).toBeTruthy();

  render({ ...waiting, phase: StorageMaintenancePhase.CleaningSource });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('正在清理旧副本');
});
