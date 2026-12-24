// @vitest-environment jsdom
import { type MemorySnapshot, WorkingSetCleanupScope } from '@shared/app/memoryManagement';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import {
  closeSidebarTabs,
  SidebarTabCleanupScope,
} from '@/features/cowork/components/display/tabs/sidebarTabCleanup';

import { createMemoryManagementCleanup } from './memoryManagementCleanup';
import MemoryManagementPage from './MemoryManagementPage';

const clearMarkdownRenderCache = vi.hoisted(() => vi.fn(() => 3));
vi.mock('@/libs/openclaw-chat/components/markdown/markdown', () => ({ clearMarkdownRenderCache }));

vi.mock('@/services/i18n', async () => {
  const { memoryManagementTranslations } =
    await import('@/services/i18n/memoryManagementTranslations');
  return {
    i18nService: {
      getLanguage: () => 'en',
      t: (key: keyof typeof memoryManagementTranslations.en) =>
        memoryManagementTranslations.en[key] ?? key,
    },
  };
});

const mib = 1024 ** 2;
const sample: MemorySnapshot = {
  desktop: { count: 4, workingSetBytes: 300 * mib },
  engineProcessPresent: true,
  engine: {
    workingSetBytes: 500 * mib,
    children: {
      node: {
        count: 2,
        workingSetBytes: 100 * mib,
        processes: [
          { pid: 201, name: 'node.exe', workingSetBytes: 72 * mib },
          { pid: 205, name: 'node.exe', workingSetBytes: 28 * mib },
        ],
      },
      bundledPython: {
        count: 2,
        workingSetBytes: 60 * mib,
        processes: [
          { pid: 212, name: 'python.exe', workingSetBytes: 34 * mib },
          { pid: 215, name: 'python.exe', workingSetBytes: 26 * mib },
        ],
      },
      other: {
        count: 2,
        workingSetBytes: 40 * mib,
        processes: [
          { pid: 290, name: 'git.exe', workingSetBytes: 25 * mib },
          { pid: 301, name: 'git.exe', workingSetBytes: 15 * mib },
        ],
      },
    },
  },
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test('shows only app memory and updates readings after clearing both interface caches', async () => {
  const getSnapshot = vi.fn()
    .mockResolvedValueOnce(sample)
    .mockResolvedValue({ ...sample, desktop: { count: 4, workingSetBytes: 180 * mib } });
  const releaseDesktopCache = vi.fn();
  vi.stubGlobal('electron', { platform: 'win32', memoryManagement: { getSnapshot, releaseDesktopCache } });

  render(<MemoryManagementPage />);

  const overview = within(screen.getByRole('region', { name: 'App memory usage' }));
  await overview.findByText('1,000 MiB');
  expect(overview.getAllByRole('list')).toHaveLength(2);
  expect(overview.getByRole('region', { name: 'Processes' })).toBeTruthy();
  expect(overview.getByRole('region', { name: 'Interface' })).toBeTruthy();
  expect(overview.getByRole('button', { name: 'Refresh' }).nextElementSibling)
    .toBe(overview.getByRole('button', { name: 'Clean up all' }));
  expect(overview.getByText('Node children')).toBeTruthy();
  expect(overview.getByText('100 MiB')).toBeTruthy();
  expect(overview.getByText('60 MiB')).toBeTruthy();
  expect(overview.queryByText('Other Python children')).toBeNull();
  expect(screen.queryByRole('region', { name: 'System memory' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open execution settings' })).toBeNull();

  expect(releaseDesktopCache).not.toHaveBeenCalled();
  expect(clearMarkdownRenderCache).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Clean up cache' }));

  await overview.findByText('880 MiB');
  expect(screen.getByText(/cleared 3 cached Markdown renders/)).toBeTruthy();
  expect(releaseDesktopCache).toHaveBeenCalledOnce();
  expect(clearMarkdownRenderCache).toHaveBeenCalledOnce();
  expect(getSnapshot).toHaveBeenCalledTimes(2);
});

test('labels a missing live engine sample as measured memory instead of a whole-app total', async () => {
  vi.stubGlobal('electron', {
    platform: 'win32',
    memoryManagement: { getSnapshot: vi.fn().mockResolvedValue({ ...sample, engine: null }) },
  });
  render(<MemoryManagementPage />);

  const overview = within(await screen.findByRole('region', { name: 'Measured memory usage' }));
  expect(overview.getByText('Reading unavailable')).toBeTruthy();
  expect(overview.queryByText('Bundled Python')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Clean up bundled Python processes' })).toBeNull();
});

test('other child details identify same-name processes by PID and stay expanded on refresh', async () => {
  const engine = sample.engine!;
  const refreshed: MemorySnapshot = {
    ...sample,
    engine: {
      ...engine,
      children: {
        ...engine.children,
        other: {
          count: 1,
          workingSetBytes: 18 * mib,
          processes: [{ pid: 405, name: 'powershell.exe', workingSetBytes: 18 * mib }],
        },
      },
    },
  };
  const getSnapshot = vi.fn()
    .mockResolvedValueOnce(sample)
    .mockResolvedValueOnce(refreshed)
    .mockResolvedValueOnce({ ...refreshed, engine: null })
    .mockResolvedValueOnce(refreshed);
  const trimWorkingSets = vi.fn();
  vi.stubGlobal('electron', { platform: 'win32', memoryManagement: { getSnapshot, trimWorkingSets } });
  render(<MemoryManagementPage />);

  const toggle = await screen.findByRole('button', { name: 'Other children', expanded: false });
  expect(screen.queryByRole('table')).toBeNull();
  fireEvent.click(toggle);

  const details = within(screen.getByRole('table', { name: 'Other children' }));
  expect(details.getByRole('row', { name: 'git.exe 290 25 MiB' })).toBeTruthy();
  expect(details.getByRole('row', { name: 'git.exe 301 15 MiB' })).toBeTruthy();
  expect(trimWorkingSets).not.toHaveBeenCalled();
  expect(getSnapshot).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await details.findByRole('row', { name: 'powershell.exe 405 18 MiB' });
  expect(details.queryByText('git.exe')).toBeNull();
  expect(screen.getByRole('button', { name: 'Other children', expanded: true })).toBe(toggle);

  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('Reading unavailable');
  expect(screen.queryByRole('table')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Other children', expanded: true }));
  expect(screen.queryByRole('table')).toBeNull();
});

test('one click ends all bundled Python processes and refreshes the measured app total', async () => {
  const getSnapshot = vi.fn().mockResolvedValueOnce(sample).mockResolvedValue({
    ...sample,
    engine: {
      ...sample.engine!,
      children: { ...sample.engine!.children, bundledPython: { count: 0, workingSetBytes: 0, processes: [] } },
    },
  });
  const stopBundledPython = vi.fn().mockResolvedValue({ stopped: 2, remaining: 0 });
  const cleanupTabs = vi.fn();
  vi.stubGlobal('electron', { platform: 'win32', memoryManagement: { getSnapshot, stopBundledPython } });
  render(<MemoryManagementPage sidebarTabCleanup={cleanupTabs} />);

  fireEvent.click(await screen.findByRole('button', { name: 'Clean up bundled Python processes' }));

  await screen.findByText('Bundled Python exits confirmed (2).');
  await screen.findByText('940 MiB');
  expect(stopBundledPython).toHaveBeenCalledExactlyOnceWith();
  expect(cleanupTabs).not.toHaveBeenCalled();
  expect(clearMarkdownRenderCache).not.toHaveBeenCalled();
});

test('Node and other process rows request memory cleanup for their respective scopes', async () => {
  const getSnapshot = vi.fn().mockResolvedValue(sample);
  const trimWorkingSets = vi.fn()
    .mockResolvedValueOnce({ accepted: 2, failed: 0 })
    .mockResolvedValueOnce({ accepted: 0, failed: 1 });
  vi.stubGlobal('electron', { platform: 'win32', memoryManagement: { getSnapshot, trimWorkingSets } });
  render(<MemoryManagementPage />);

  const processes = within(screen.getByRole('region', { name: 'Processes' }));
  fireEvent.click(await processes.findByRole('button', { name: 'Clean up Node child process memory' }));
  await processes.findByText('Requested memory cleanup for 2 child processes.');
  const cleanOther = processes.getByRole<HTMLButtonElement>('button', { name: 'Clean up other child process memory' });
  await waitFor(() => expect(cleanOther.disabled).toBe(false));
  fireEvent.click(cleanOther);
  await processes.findByText('Cleanup requests failed (1).');

  expect(trimWorkingSets.mock.calls).toEqual([[WorkingSetCleanupScope.Node], [WorkingSetCleanupScope.Other]]);
});

test('preserves deferred cleanup through hiding and reopening and samples only while visible', async () => {
  const pending = Promise.withResolvers<{ accepted: number; failed: number }>();
  const getSnapshot = vi.fn().mockResolvedValueOnce(sample)
    .mockResolvedValue({ ...sample, desktop: { count: 4, workingSetBytes: 180 * mib } });
  const trimWorkingSets = vi.fn().mockReturnValue(pending.promise);
  const cleanupController = createMemoryManagementCleanup();
  vi.stubGlobal('electron', { platform: 'win32', memoryManagement: { getSnapshot, trimWorkingSets } });

  const { rerender } = render(<MemoryManagementPage cleanupController={cleanupController} visible={false} />);
  expect(getSnapshot).not.toHaveBeenCalled();
  rerender(<MemoryManagementPage cleanupController={cleanupController} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Clean up Node child process memory' }));

  rerender(<MemoryManagementPage cleanupController={cleanupController} visible={false} />);
  expect(screen.queryByRole('button', { name: 'Clean up all' })).toBeNull();
  rerender(<MemoryManagementPage cleanupController={cleanupController} />);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Clean up Node child process memory' }).disabled)
    .toBe(true);

  rerender(null);
  rerender(<MemoryManagementPage cleanupController={cleanupController} />);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Clean up all' }).disabled).toBe(true);
  expect(screen.getByRole('status').textContent).toBe('Cleaning up…');
  rerender(<MemoryManagementPage cleanupController={cleanupController} visible={false} />);
  await act(async () => { pending.resolve({ accepted: 2, failed: 0 }); });
  expect(getSnapshot).toHaveBeenCalledOnce();

  rerender(<MemoryManagementPage cleanupController={cleanupController} />);
  await screen.findByText('Requested memory cleanup for 2 child processes.');
  expect(screen.getByText('880 MiB')).toBeTruthy();
  expect(getSnapshot).toHaveBeenCalledTimes(2);
  expect(trimWorkingSets).toHaveBeenCalledExactlyOnceWith(WorkingSetCleanupScope.Node);
});

test('one-click cleanup continues through an independent failure and refreshes once after cleanup', async () => {
  const initialRead = Promise.withResolvers<MemorySnapshot>();
  const tabs = Promise.withResolvers<{ closed: number; remaining: number }>();
  const getSnapshot = vi.fn().mockReturnValueOnce(initialRead.promise)
    .mockResolvedValue({ ...sample, desktop: { count: 4, workingSetBytes: 180 * mib } });
  const releaseDesktopCache = vi.fn();
  const trimWorkingSets = vi.fn().mockRejectedValue(new Error('trim unavailable'));
  const stopBundledPython = vi.fn();
  const cleanupTabs = vi.fn().mockReturnValue(tabs.promise);
  vi.stubGlobal('electron', {
    platform: 'win32',
    memoryManagement: { getSnapshot, releaseDesktopCache, trimWorkingSets, stopBundledPython },
  });
  render(<MemoryManagementPage sidebarTabCleanup={cleanupTabs} />);

  fireEvent.click(screen.getByRole('button', { name: 'Clean up all' }));
  await screen.findByText(/cleared 3 cached Markdown renders/);
  expect(screen.getByText('Could not reclaim child process memory.')).toBeTruthy();
  expect(releaseDesktopCache).toHaveBeenCalledOnce();
  expect(trimWorkingSets).toHaveBeenCalledExactlyOnceWith(WorkingSetCleanupScope.Children);
  expect(cleanupTabs).toHaveBeenCalledExactlyOnceWith(SidebarTabCleanupScope.All, document);
  expect(stopBundledPython).not.toHaveBeenCalled();
  expect(getSnapshot).toHaveBeenCalledTimes(1);

  tabs.resolve({ closed: 3, remaining: 1 });
  await screen.findByText('Sidebar tabs closed (3). Tabs left open (1).');
  expect(getSnapshot).toHaveBeenCalledTimes(1);
  initialRead.resolve(sample);
  await screen.findByText('880 MiB');
  expect(getSnapshot).toHaveBeenCalledTimes(2);
});

test('one-click cleanup on a non-Windows host clears interface resources without attempting process cleanup', async () => {
  const getSnapshot = vi.fn().mockResolvedValue({ ...sample, engine: null });
  const releaseDesktopCache = vi.fn();
  const trimWorkingSets = vi.fn();
  const stopBundledPython = vi.fn();
  const cleanupTabs = vi.fn().mockResolvedValue({ closed: 2, remaining: 0 });
  vi.stubGlobal('electron', {
    platform: 'darwin',
    memoryManagement: { getSnapshot, releaseDesktopCache, trimWorkingSets, stopBundledPython },
  });

  render(<MemoryManagementPage sidebarTabCleanup={cleanupTabs} />);
  expect(await screen.findByText('Readings on Windows only')).toBeTruthy();
  expect(screen.getByText('AI engine')).toBeTruthy();
  const cleanButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Clean up all' });
  expect(cleanButton.title).toBe('Clear the interface cache and close any eligible sidebar tabs.');
  fireEvent.click(cleanButton);

  await screen.findByText('Sidebar tabs closed (2).');
  expect(screen.getByText(/cleared 3 cached Markdown renders/)).toBeTruthy();
  expect(releaseDesktopCache).toHaveBeenCalledOnce();
  expect(cleanupTabs).toHaveBeenCalledExactlyOnceWith(SidebarTabCleanupScope.All, document);
  expect(trimWorkingSets).not.toHaveBeenCalled();
  expect(stopBundledPython).not.toHaveBeenCalled();
  expect(screen.queryByText('No child process memory to reclaim.')).toBeNull();
});

test('individual sidebar controls only close the selected resources even when sampling fails', async () => {
  const closeBrowser = vi.fn();
  const closeFile = vi.fn().mockResolvedValue(true);
  const closeMcpApp = vi.fn();
  const cleanupTabs = vi.fn((scope: SidebarTabCleanupScope) => closeSidebarTabs(scope, {
    browser: { closeTabs: [closeBrowser] },
    files: { closeTabs: [], closeEditors: [closeFile] },
    mcpApps: { closeTabs: [closeMcpApp] },
    other: { closeTabs: [] },
  }));
  const getSnapshot = vi.fn().mockRejectedValue(new Error('sample unavailable'));
  vi.stubGlobal('electron', { platform: 'win32', memoryManagement: { getSnapshot } });
  render(<MemoryManagementPage sidebarTabCleanup={cleanupTabs} />);
  await screen.findByRole('alert');

  fireEvent.click(screen.getByRole('button', { name: 'Clean up browser tabs' }));
  expect(cleanupTabs).toHaveBeenLastCalledWith(SidebarTabCleanupScope.Browser, document);
  expect(closeBrowser).toHaveBeenCalledOnce();
  expect(closeFile).not.toHaveBeenCalled();
  expect(closeMcpApp).not.toHaveBeenCalled();
  await screen.findByText('Sidebar tabs closed (1).');

  fireEvent.click(screen.getByRole('button', { name: 'Clean up file previews and tree' }));
  expect(cleanupTabs).toHaveBeenLastCalledWith(SidebarTabCleanupScope.Files, document);
  expect(closeBrowser).toHaveBeenCalledOnce();
  expect(closeFile).toHaveBeenCalledOnce();
  expect(closeMcpApp).not.toHaveBeenCalled();
  await screen.findByText('Sidebar tabs closed (1).');

  fireEvent.click(screen.getByRole('button', { name: 'Clean up MCP App interfaces' }));
  expect(cleanupTabs).toHaveBeenLastCalledWith(SidebarTabCleanupScope.McpApps, document);
  expect(closeBrowser).toHaveBeenCalledOnce();
  expect(closeFile).toHaveBeenCalledOnce();
  expect(closeMcpApp).toHaveBeenCalledOnce();
  await screen.findByText('Sidebar tabs closed (1).');
});

test('closing all sidebar tabs starts Browser and MCP cleanup while continuing after a canceled file', async () => {
  const closeBrowser = vi.fn();
  const closeMcpApp = vi.fn().mockResolvedValue(undefined);
  let cancelFileClose!: (closed: boolean) => void;
  const closeEditedFile = vi.fn(() => new Promise<boolean>(resolve => { cancelFileClose = resolve; }));
  const closeOtherFile = vi.fn().mockResolvedValue(true);
  const cleanupTabs = vi.fn((scope: SidebarTabCleanupScope) => closeSidebarTabs(scope, {
    browser: { closeTabs: [closeBrowser] },
    files: { closeTabs: [], closeEditors: [closeEditedFile, closeOtherFile] },
    mcpApps: { closeTabs: [closeMcpApp] },
    other: { closeTabs: [] },
  }));
  const getSnapshot = vi.fn().mockResolvedValue(sample);
  vi.stubGlobal('electron', { platform: 'win32', memoryManagement: { getSnapshot } });
  render(<MemoryManagementPage sidebarTabCleanup={cleanupTabs} />);

  await screen.findByRole('button', { name: 'Clean up bundled Python processes' });
  expect(screen.getAllByText('Clean up', { selector: 'button' })).toHaveLength(8);
  expect(screen.getByText('Sidebar tabs (bulk close)')).toBeTruthy();
  const cleanupButton = screen.getByRole('button', { name: 'Clean up sidebar tabs in bulk' });
  fireEvent.click(cleanupButton);
  expect(cleanupButton.textContent).toBe('Cleaning up…');

  expect(cleanupTabs).toHaveBeenCalledExactlyOnceWith(SidebarTabCleanupScope.All, document);
  expect(closeBrowser).toHaveBeenCalledOnce();
  expect(closeMcpApp).toHaveBeenCalledOnce();
  expect(closeEditedFile).toHaveBeenCalledOnce();
  expect(closeOtherFile).not.toHaveBeenCalled();
  cancelFileClose(false);
  await screen.findByText('Sidebar tabs closed (3). Tabs left open (1).');
  expect(closeOtherFile).toHaveBeenCalledOnce();
  expect(getSnapshot).toHaveBeenCalledTimes(2);
});
