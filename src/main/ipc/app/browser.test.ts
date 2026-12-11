import { ipcMain } from 'electron';
import { describe, expect, test, vi } from 'vitest';

import { BrowserIpc } from '../../../shared/browser/browser';
import {
  parseLsofPortOwner,
  parseWindowsNetstatListeningPid,
  parseWindowsTasklistProcessName,
  registerBrowserHandlers,
} from './browser';

vi.mock('electron', () => ({
  app: { getAppPath: vi.fn(), isPackaged: false },
  clipboard: { writeText: vi.fn() },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  shell: { openPath: vi.fn() },
}));

const { loadHistoryFavicon } = vi.hoisted(() => ({ loadHistoryFavicon: vi.fn() }));
vi.mock('../../browser/history/browserHistoryFavicon', () => ({
  loadBrowserHistoryFavicon: loadHistoryFavicon,
}));

test('limits history icon loading to the main application frame and forwards stored-page requests', async () => {
  const handle = vi.mocked(ipcMain.handle);
  handle.mockClear();
  loadHistoryFavicon.mockClear();
  registerBrowserHandlers({
    testDailyChrome: vi.fn(),
  });
  const handler = handle.mock.calls.find(
    ([channel]) => channel === BrowserIpc.LoadHistoryFavicon,
  )?.[1];
  expect(handler).toBeTruthy();
  const mainFrame = {};
  for (const event of [
    { sender: { getType: () => 'webview', mainFrame }, senderFrame: mainFrame },
    { sender: { getType: () => 'window', mainFrame }, senderFrame: {} },
  ]) {
    expect(
      await handler!(event as Electron.IpcMainInvokeEvent, 'https://example.com/', false),
    ).toEqual({ success: false, errorCode: 'invalid_request' });
  }
  expect(loadHistoryFavicon).not.toHaveBeenCalled();
  loadHistoryFavicon.mockResolvedValue({
    success: true,
    dataUrl: 'data:image/png;base64,aWNvbg==',
  });
  const event = { sender: { getType: () => 'window', mainFrame }, senderFrame: mainFrame };
  expect(
    await handler!(event as Electron.IpcMainInvokeEvent, 'https://example.com/', true),
  ).toEqual({ success: true, dataUrl: 'data:image/png;base64,aWNvbg==' });
  expect(loadHistoryFavicon).toHaveBeenCalledWith('https://example.com/', true);
});

describe('browser debugging port ownership', () => {
  test('finds the listening PID for an IPv4 or IPv6 Windows endpoint', () => {
    const output = [
      '  TCP    127.0.0.1:43127      0.0.0.0:0      LISTENING       1000',
      '  TCP    [::1]:9222           [::]:0         LISTENING       25348',
    ].join('\r\n');

    expect(parseWindowsNetstatListeningPid(output, 9222)).toBe(25348);
    expect(parseWindowsNetstatListeningPid(output, 9223)).toBeNull();
  });

  test('reads the executable name from tasklist CSV output', () => {
    expect(parseWindowsTasklistProcessName('"chrome.exe","25348","Console","1","200,000 K"')).toBe(
      'chrome.exe',
    );
    expect(parseWindowsTasklistProcessName('INFO: No tasks are running')).toBeNull();
  });

  test('reads a Chrome owner from lsof field output', () => {
    expect(parseLsofPortOwner('p321\ncGoogle Chrome\n')).toEqual({
      pid: 321,
      processName: 'Google Chrome',
      isChrome: true,
    });
    expect(parseLsofPortOwner('')).toBeNull();
  });
});
