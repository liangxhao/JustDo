// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { coworkService } from '@/features/cowork/coworkService';
import { i18nService } from '@/services/i18n';

import SessionWorkspacePicker from './SessionWorkspacePicker';

vi.mock('@/features/cowork/coworkService', () => ({
  coworkService: {
    getRecentCwds: vi.fn().mockResolvedValue(['C:/next']),
    setSessionWorkspace: vi.fn(),
  },
}));

beforeEach(() => {
  i18nService.setLanguage('en', { persist: false });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  Object.defineProperty(window, 'electron', { configurable: true, value: { platform: 'win32' } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test('explains directory semantics and submits a recent folder with the original cwd', async () => {
  vi.mocked(coworkService.setSessionWorkspace).mockResolvedValue({ success: true, cwd: 'C:/next' });
  render(<SessionWorkspacePicker sessionId="session" cwd="C:/old" disabled={false} />);
  await act(async () => fireEvent.click(screen.getByLabelText('Change working directory')));
  expect(screen.getByText(i18nService.t('sessionWorkspaceDescription'))).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByTitle('C:/next')));
  expect(coworkService.setSessionWorkspace).toHaveBeenCalledExactlyOnceWith({
    sessionId: 'session',
    cwd: 'C:/next',
    expectedCwd: 'C:/old',
  });
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('reuses the change-directory button to recover a missing historical workspace', async () => {
  const selection = Promise.withResolvers<{ success: boolean; cwd: string }>();
  const selectHistoryWorkspace = vi.fn(() => selection.promise);
  const onWorkspaceChanged = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: { initialization: { selectHistoryWorkspace } },
  });
  const notice = i18nService.t('startupHistoryWorkspaceUnavailable');
  const { rerender } = render(
    <>
      <span id="workspace-notice">{notice}</span>
      <SessionWorkspacePicker
        key="session"
        sessionId="session"
        cwd="C:/old"
        disabled={false}
        recovery={{ noticeId: 'workspace-notice', notice, onWorkspaceChanged }}
      />
    </>,
  );

  const button = screen.getByRole<HTMLButtonElement>('button', {
    name: i18nService.t('sessionWorkspaceChange'),
    description: notice,
  });
  expect(button.classList.contains('ring-warning')).toBe(true);
  expect(button.title).toContain(notice);
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(selectHistoryWorkspace).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session' });

  await act(async () => selection.resolve({ success: true, cwd: 'C:/next' }));
  expect(onWorkspaceChanged).toHaveBeenCalledTimes(1);
  expect(coworkService.setSessionWorkspace).not.toHaveBeenCalled();
  rerender(
    <>
      <SessionWorkspacePicker key="session" sessionId="session" cwd="C:/next" disabled={false} />
    </>,
  );
  const restoredButton = screen.getByRole('button', { name: i18nService.t('sessionWorkspaceChange') });
  expect(restoredButton.classList.contains('ring-warning')).toBe(false);
  expect(restoredButton.title).toBe(i18nService.t('sessionWorkspaceChange'));
});

test('opens while recent folders are still loading and keeps loaded folders during refresh', async () => {
  const firstLoad = Promise.withResolvers<string[]>();
  const secondLoad = Promise.withResolvers<string[]>();
  const refresh = Promise.withResolvers<string[]>();
  vi.mocked(coworkService.getRecentCwds)
    .mockReturnValueOnce(firstLoad.promise)
    .mockReturnValueOnce(secondLoad.promise)
    .mockReturnValueOnce(refresh.promise);
  render(<SessionWorkspacePicker sessionId="session" cwd="C:/old" disabled={false} />);
  const trigger = screen.getByRole('button', { name: i18nService.t('sessionWorkspaceChange') });
  const browseLabel = i18nService.t('addFolder');

  fireEvent.click(trigger);
  expect(screen.getByRole('button', { name: new RegExp(browseLabel) })).toBeTruthy();
  fireEvent.click(trigger);
  fireEvent.click(trigger);
  expect(screen.getByRole('button', { name: new RegExp(browseLabel) })).toBeTruthy();

  await act(async () => {
    firstLoad.resolve(['C:/stale']);
    secondLoad.resolve(['C:/next']);
  });
  expect(screen.queryByTitle('C:/stale')).toBeNull();
  expect(screen.getByTitle('C:/next')).toBeTruthy();

  fireEvent.click(trigger);
  fireEvent.click(trigger);
  expect(screen.getByTitle('C:/next')).toBeTruthy();
  await act(async () => refresh.resolve(['C:/latest']));
  expect(screen.getByTitle('C:/latest')).toBeTruthy();
  expect(screen.queryByTitle('C:/next')).toBeNull();
});

test('disables directory changes while execution is active', () => {
  render(<SessionWorkspacePicker sessionId="session" cwd="C:/old" disabled />);
  const button = screen.getByLabelText('Change working directory') as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(coworkService.setSessionWorkspace).not.toHaveBeenCalled();
});
