// @vitest-environment jsdom

import { DEFAULT_SHORTCUTS, type ShortcutActionEvent } from '@shared/app/shortcuts';
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { forwardSurfaceKeyboard } from '@/shared/dom/surfaceKeyboard';

import { useAppShortcuts } from './useAppShortcuts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it('uses the same command entry for the settings document, an independent surface and Main', () => {
  let sendAction: ((event: ShortcutActionEvent) => void) | undefined;
  const unsubscribe = vi.fn();
  vi.stubGlobal('electron', {
    shortcuts: {
      onAction: (listener: (event: ShortcutActionEvent) => void) => {
        sendAction = listener;
        return unsubscribe;
      },
    },
  });
  const route = vi.fn();
  const { unmount } = renderHook(() => useAppShortcuts(true, () => DEFAULT_SHORTCUTS, route));

  const settingsInput = document.createElement('input');
  document.body.append(settingsInput);
  settingsInput.focus();
  expect(fireEvent.keyDown(settingsInput, { key: 'f', ctrlKey: true })).toBe(false);

  const surface = document.implementation.createHTMLDocument();
  const nativeKey = new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, cancelable: true });
  forwardSurfaceKeyboard(nativeKey, surface, document);
  expect(nativeKey.defaultPrevented).toBe(true);
  act(() => sendAction?.({ action: 'search', source: 'system' }));

  expect(route.mock.calls).toEqual([['search'], ['newChat'], ['search']]);
  unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it('routes IPC against the committed surface without replacing its subscription', () => {
  let sendAction: ((event: ShortcutActionEvent) => void) | undefined;
  const onAction = vi.fn((listener: (event: ShortcutActionEvent) => void) => {
    sendAction = listener;
    return () => {
      sendAction = undefined;
    };
  });
  vi.stubGlobal('electron', { shortcuts: { onAction } });
  const original = vi.fn();
  const current = vi.fn();
  const { rerender } = renderHook(
    ({ enabled, route }) => {
      useAppShortcuts(enabled, () => DEFAULT_SHORTCUTS, route);
      useLayoutEffect(() => {
        sendAction?.({ action: 'newChat', source: 'system' });
      }, [enabled, route]);
    },
    { initialProps: { enabled: true, route: original } },
  );

  rerender({ enabled: false, route: current });
  expect(original).not.toHaveBeenCalled();
  expect(current).not.toHaveBeenCalled();

  rerender({ enabled: true, route: current });
  expect(current).toHaveBeenCalledExactlyOnceWith('newChat');
  expect(onAction).toHaveBeenCalledOnce();
});

it('only suppresses shortcuts during an active recording and ignores IME and repeats', () => {
  vi.stubGlobal('electron', { shortcuts: { onAction: () => vi.fn() } });
  const route = vi.fn();
  renderHook(() => useAppShortcuts(true, () => DEFAULT_SHORTCUTS, route));

  const control = document.createElement('button');
  document.body.append(control);
  control.focus();
  control.dataset.shortcutInput = 'true';
  fireEvent.keyDown(control, { key: 'n', ctrlKey: true });
  delete control.dataset.shortcutInput;
  fireEvent.keyDown(control, { key: 'n', ctrlKey: true, isComposing: true });
  fireEvent.keyDown(control, { key: 'n', ctrlKey: true, repeat: true });
  fireEvent.keyDown(control, { key: 'n', ctrlKey: true });

  expect(route).toHaveBeenCalledExactlyOnceWith('newChat');
});
