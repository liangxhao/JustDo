// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { sessionStorageTranslations } from '@/services/i18n/sessionStorageTranslations';

import DataDirectoryCard from './DataDirectoryCard';

vi.mock('@/services/i18n', () => ({
  i18nService: {
    t: (key: string) => (sessionStorageTranslations.zh as Record<string, string>)[key] ?? key,
  },
}));
const api = { info: vi.fn(), open: vi.fn(), openConfig: vi.fn(), scan: vi.fn(), scanStatus: vi.fn() };
const writeText = vi.fn();
const usage = {
  complete: true,
  scannedAt: 1,
  totalBytes: 1024,
  categories: [{ id: 'backups', bytes: 1024 }],
  skippedEntries: 0,
  fileCount: 1,
};
beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: { storageDirectory: api },
  });
  api.info.mockResolvedValue({
    success: true,
    value: { path: 'D:\\data', bootstrapPath: 'C:\\Users\\user\\AppData\\Roaming\\Profile' },
  });
  api.open.mockResolvedValue({ success: true, value: null });
  api.openConfig.mockResolvedValue({ success: true, value: null });
  api.scan.mockResolvedValue({ success: true, value: usage });
  api.scanStatus.mockResolvedValue({ success: true, value: null });
});
afterEach(cleanup);

it('loads both locations without scanning and opens them while a scan is pending', async () => {
  api.scan.mockReturnValueOnce(new Promise(() => {}));
  render(<DataDirectoryCard />);
  await screen.findByText('D:\\data');
  expect(screen.getByText('C:\\Users\\user\\AppData\\Roaming\\Profile').title).toBe(
    'C:\\Users\\user\\AppData\\Roaming\\Profile',
  );
  expect(screen.getByText('配置路径')).toBeTruthy();
  expect(screen.getByText('数据路径')).toBeTruthy();
  expect(screen.queryByText('数据目录占用')).toBeNull();
  expect(screen.queryByText('媒体文件')).toBeNull();
  expect(api.scan).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '统计空间占用' }));
  expect((screen.getByRole('button', { name: '正在统计…' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '打开配置目录' }));
  await waitFor(() => expect(api.openConfig).toHaveBeenCalledExactlyOnceWith());
  expect(api.open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '打开数据目录' }));
  await waitFor(() => expect(api.open).toHaveBeenCalledOnce());
});

it('counts on demand and preserves stale values if a later scan fails', async () => {
  render(<DataDirectoryCard />);
  fireEvent.click(screen.getByRole('button', { name: '统计空间占用' }));
  await screen.findByRole('button', { name: '重新统计' });
  expect(screen.getByText('升级备份').hasAttribute('title')).toBe(false);
  api.scan.mockRejectedValueOnce(new Error('unavailable'));
  fireEvent.click(screen.getByRole('button', { name: '重新统计' }));
  expect((await screen.findByRole('alert')).textContent).toContain('上次成功');
  expect(screen.getAllByText('1.0 KiB')).toHaveLength(2);
});

it('shows live progress and restores the running scan when the page reopens', async () => {
  let finish!: (result: unknown) => void;
  api.scan.mockImplementationOnce(() => {
    api.scanStatus.mockResolvedValue({ success: true, value: {
      progress: { fileCount: 12, totalBytes: 512 },
    } });
    return new Promise(resolve => { finish = resolve; });
  });
  const { unmount } = render(<DataDirectoryCard />);
  fireEvent.click(screen.getByRole('button', { name: '统计空间占用' }));
  await screen.findByText('已统计 12 个文件 · 512 B');
  unmount();

  render(<DataDirectoryCard />);
  await screen.findByText('已统计 12 个文件 · 512 B');
  expect((screen.getByRole('button', { name: '正在统计…' }) as HTMLButtonElement).disabled).toBe(true);

  const result = { success: true, value: usage };
  api.scanStatus.mockResolvedValue({ success: true, value: { result } });
  await act(async () => { finish(result); });

  await screen.findByRole('button', { name: '重新统计' });
  expect(screen.queryByText('已统计 12 个文件 · 512 B')).toBeNull();
  expect(api.scan).toHaveBeenCalledOnce();
});

it('follows the existing scan when a click races with the initial progress read', async () => {
  api.scanStatus.mockReturnValueOnce(new Promise(() => {}));
  api.scanStatus.mockResolvedValue({ success: true, value: {
    progress: { fileCount: 8, totalBytes: 256 },
  } });
  api.scan.mockResolvedValue({ success: false, code: 'busy' });
  render(<DataDirectoryCard />);

  fireEvent.click(screen.getByRole('button', { name: '统计空间占用' }));

  await screen.findByText('已统计 8 个文件 · 256 B');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(api.scan).toHaveBeenCalledOnce();
});

it.each([
  { id: 'speech-models', label: '本地语音模型', directory: 'local-speech-models/', detail: '下载、解压暂存' },
  { id: 'media', label: '媒体文件', directory: 'openclaw/state/media/', detail: '聊天附件' },
])('shows $label in the chart and rows when the scan finds files', async ({ id, label, directory, detail }) => {
  api.scan.mockResolvedValueOnce({
    success: true,
    value: { ...usage, totalBytes: 4096, categories: [
      { id: 'backups', bytes: 1024 },
      { id, bytes: 2048 },
      { id: 'other', bytes: 1024 },
    ] },
  });
  render(<DataDirectoryCard />);
  fireEvent.click(screen.getByRole('button', { name: '统计空间占用' }));

  const term = await screen.findByText(label);
  expect(term.title).toContain(directory);
  expect(term.title).toContain(detail);
  const row = term.closest('div')!;
  expect(await within(row).findByText('2.0 KiB')).toBeTruthy();
  expect(within(row).queryByRole('button')).toBeNull();
  const chart = screen.getByRole('img');
  expect(chart.getAttribute('aria-label')).toContain(`${label}: 2.0 KiB`);
  expect(chart.children).toHaveLength(3);
  expect((chart.children[1] as HTMLElement).style.width).toBe('50%');

  api.scan.mockResolvedValueOnce({
    success: true,
    value: { ...usage, categories: [
      { id, bytes: 0 }, { id: 'other', bytes: 1024 }, { id: 'cache', bytes: 0 },
    ] },
  });
  await waitFor(() => expect((screen.getByRole('button', { name: '重新统计' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: '重新统计' }));

  expect(await within(row).findByText('0 B')).toBeTruthy();
  expect(screen.getByText('配置与其他数据')).toBeTruthy();
  expect(screen.getByText('浏览器缓存')).toBeTruthy();
  expect(screen.getByRole('img').getAttribute('aria-label')).toBe('配置与其他数据: 1.0 KiB');
  expect(screen.getByRole('img').children).toHaveLength(1);
});

it.each([true, false])('shows a zero-byte backup row only when the directory exists (%s)', async exists => {
  const upgradeBackupStatus = vi.fn().mockResolvedValue({ success: true, value: { exists, canDelete: false } });
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: { storageDirectory: { ...api, upgradeBackupStatus } },
  });
  api.scan.mockResolvedValueOnce({ success: true, value: { ...usage,
    categories: [{ id: 'backups', bytes: 0 }, { id: 'other', bytes: 1024 }],
  } });
  render(<DataDirectoryCard />);
  fireEvent.click(screen.getByRole('button', { name: '统计空间占用' }));

  const chart = await screen.findByRole('img');
  if (exists) {
    const row = (await screen.findByText('升级备份')).closest('div')!;
    expect(within(row).getByText('0 B')).toBeTruthy();
  } else {
    expect(screen.queryByText('升级备份')).toBeNull();
  }
  expect(chart.getAttribute('aria-label')).toBe('配置与其他数据: 1.0 KiB');
  expect(chart.children).toHaveLength(1);
});

it('shows measured bytes and flags unconfirmed categories in an incomplete scan', async () => {
  api.scan.mockResolvedValue({
    success: true,
    value: {
      ...usage,
      complete: false,
      totalBytes: 1024,
      categories: [
        { id: 'native', bytes: 1024 },
        { id: 'cache', bytes: 0 },
        { id: 'media', bytes: 0 },
      ],
      skippedEntries: 1,
    },
  });
  render(<DataDirectoryCard />);
  fireEvent.click(screen.getByRole('button', { name: '统计空间占用' }));
  await screen.findByText('已统计占用（非完整结果）');
  const cacheRow = screen.getByText('浏览器缓存').closest('div')!;
  expect(within(cacheRow).getByText('未确认')).toBeTruthy();
  const mediaRow = screen.getByText('媒体文件').closest('div')!;
  expect(within(mediaRow).getByText('未确认')).toBeTruthy();
  expect(screen.getByRole('img').getAttribute('aria-label')).toBe('会话与运行数据: 1.0 KiB');
});

it('keeps a cached failure and its values collapsed until an explicit scan', async () => {
  const result = {
    success: false,
    code: 'unavailable',
    previousUsage: { ...usage, categories: [{ id: 'media', bytes: 1024 }] },
  };
  api.scanStatus.mockResolvedValue({ success: true, value: {
    result,
  } });
  api.scan.mockResolvedValueOnce(result);

  render(<DataDirectoryCard />);
  await screen.findByText('D:\\data');
  expect(screen.queryByText('媒体文件')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(api.scan).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '统计空间占用' }));

  expect((await screen.findByRole('alert')).textContent).toContain('上次成功');
  const mediaRow = screen.getByText('媒体文件').closest('div')!;
  expect(within(mediaRow).getByText('1.0 KiB')).toBeTruthy();
  expect(api.scan).toHaveBeenCalledOnce();
});

it('copies each full path from its own copy button and handles clipboard failures', async () => {
  render(<DataDirectoryCard />);
  await screen.findByText('D:\\data');

  fireEvent.click(screen.getByRole('button', { name: '复制配置路径' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('C:\\Users\\user\\AppData\\Roaming\\Profile'));
  expect((screen.getByRole('button', { name: '复制配置路径' }) as HTMLButtonElement).title).toBe('路径已复制');
  expect((screen.getByRole('button', { name: '复制数据路径' }) as HTMLButtonElement).title).toBe('复制数据路径');

  writeText.mockRejectedValueOnce(new Error('clipboard denied'));
  fireEvent.click(screen.getByRole('button', { name: '复制数据路径' }));
  expect((await screen.findByRole('alert')).textContent).toBe('复制失败，请重试。');
  expect(writeText).toHaveBeenLastCalledWith('D:\\data');
});
