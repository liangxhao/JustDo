// @vitest-environment jsdom

import {
  DEFAULT_GLOBAL_SHORTCUTS,
  DEFAULT_SHORTCUTS,
  type ShortcutSaveResult,
  type ShortcutSettingsDraft,
  type ShortcutSettingsSnapshot,
} from '@shared/app/shortcuts';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SettingsLeaveGuard } from '@/features/settings/Settings';
import { configService } from '@/services/config';
import { i18nService } from '@/services/i18n';

import ShortcutsSettings from './ShortcutsSettings';

let settings: ShortcutSettingsSnapshot;
const getSettings = vi.fn(async () => settings);
const beginCapture = vi.fn(async () => true);
const endCapture = vi.fn(async () => {});
const saveSettings = vi.fn(async (draft: ShortcutSettingsDraft): Promise<ShortcutSaveResult> => {
  settings = {
    ...draft,
    globalStatus: {
      showApp: draft.global.showApp ? 'registered' : 'unset',
      newChat: draft.global.newChat ? 'registered' : 'unset',
      search: draft.global.search ? 'registered' : 'unset',
    },
  };
  return { success: true, settings };
});

beforeEach(() => {
  settings = {
    local: { ...DEFAULT_SHORTCUTS },
    global: { ...DEFAULT_GLOBAL_SHORTCUTS },
    globalStatus: { showApp: 'unset', newChat: 'unset', search: 'unset' },
  };
  i18nService.setLanguage('en', { persist: false });
  vi.stubGlobal('electron', {
    platform: 'win32',
    shortcuts: { getSettings, beginCapture, endCapture, saveSettings },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function record(name: string, key: string, modifiers: KeyboardEventInit) {
  const button = await screen.findByRole('button', { name });
  await act(async () => fireEvent.click(button));
  fireEvent.keyDown(button, { key, ...modifiers });
  fireEvent.keyUp(button, { key, ...modifiers });
  await waitFor(() => expect(endCapture).toHaveBeenCalled());
}

describe('ShortcutsSettings', () => {
  it('stages a recorded application binding and a composer choice until the page is saved', async () => {
    render(<ShortcutsSettings />);
    expect(await screen.findByRole('region', { name: 'In app' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'System-wide' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Message composer' })).toBeTruthy();

    const changeReview = 'Change In app Review shortcut';
    await record(changeReview, 'R', { ctrlKey: true, shiftKey: true });
    fireEvent.change(screen.getByRole('combobox', { name: 'Send Message' }), {
      target: { value: 'Ctrl+Enter' },
    });

    expect(
      screen.getByRole('button', { name: changeReview }).hasAttribute('data-shortcut-input'),
    ).toBe(false);
    expect(screen.getByText('You have unsaved shortcut changes')).toBeTruthy();
    expect(saveSettings).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(settings.local).toMatchObject({
        review: 'Ctrl+Shift+R',
        sendMessage: 'Ctrl+Enter',
      }),
    );
    expect(configService.getConfig().shortcuts).toMatchObject(settings.local);
  });

  it('shows an equivalent application binding conflict and the system registration error inline', async () => {
    const previous = configService.getConfig().shortcuts;
    render(<ShortcutsSettings />);
    await record('Change System-wide Show app shortcut', 'N', { ctrlKey: true });

    expect(screen.getByText('These keys are already assigned to New Chat (In app).')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);

    await record('Change System-wide Show app shortcut', 'K', { ctrlKey: true, shiftKey: true });
    saveSettings.mockResolvedValueOnce({
      success: false,
      code: 'unavailable',
      scope: 'global',
      action: 'showApp',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText('The system could not register these keys. They may be in use.'),
    ).toBeTruthy();
    expect(settings.global.showApp).toBeNull();
    expect(configService.getConfig().shortcuts).toBe(previous);
  });

  it('keeps a global recorder open when a numeric keypad chord cannot be registered as pressed', async () => {
    render(<ShortcutsSettings />);
    const button = await screen.findByRole('button', {
      name: 'Change System-wide Show app shortcut',
    });
    await act(async () => fireEvent.click(button));

    fireEvent.keyDown(button, { code: 'Numpad1', key: '1', ctrlKey: true, location: 3 });
    expect(
      screen.getByText(
        'System-wide shortcuts use the main keyboard. Try a key outside the number pad.',
      ),
    ).toBeTruthy();
    expect(button.getAttribute('aria-pressed')).toBe('true');

    fireEvent.keyDown(button, { key: 'Escape' });
    expect(screen.queryByText('You have unsaved shortcut changes')).toBeNull();
  });

  it('explains why a system-wide text chord would interfere with AltGr', async () => {
    render(<ShortcutsSettings />);
    const button = await screen.findByRole('button', {
      name: 'Change System-wide Show app shortcut',
    });
    await act(async () => fireEvent.click(button));

    fireEvent.keyDown(button, { key: 'Q', ctrlKey: true, altKey: true });

    expect(
      screen.getByText(
        'Ctrl+Alt with a text key can interfere with AltGr typing. Try another combination.',
      ),
    ).toBeTruthy();
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('allows a navigation to be canceled or continued after discarding a shortcut draft', async () => {
    const leaveGuardRef = { current: null as SettingsLeaveGuard | null };
    const proceed = vi.fn();
    const cancel = vi.fn();
    render(<ShortcutsSettings leaveGuardRef={leaveGuardRef} />);
    await record('Change System-wide Show app shortcut', 'K', { ctrlKey: true, shiftKey: true });

    act(() => leaveGuardRef.current?.(proceed, cancel));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cancel).toHaveBeenCalledOnce();
    expect(proceed).not.toHaveBeenCalled();

    act(() => leaveGuardRef.current?.(proceed, cancel));
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(proceed).toHaveBeenCalledOnce();
    expect(screen.queryByText('You have unsaved shortcut changes')).toBeNull();
    expect(saveSettings).not.toHaveBeenCalled();
  });
});
