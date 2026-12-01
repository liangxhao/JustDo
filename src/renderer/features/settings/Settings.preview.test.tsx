// @vitest-environment jsdom

import { configureStore } from '@reduxjs/toolkit';
import { createDefaultAgentRuntimeSettings } from '@shared/agents/agentRuntimeSettings';
import { createDefaultExternalAgentSettings } from '@shared/integrations/externalAgents';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, expect, test, vi } from 'vitest';

import { defaultAppearanceConfig } from '@/app/appearance';
import { i18nService } from '@/services/i18n';
import { themeService } from '@/theme/themeService';

import Settings from './Settings';

vi.mock('@/app/shell/window/WindowHeader', () => ({ default: () => null }));
vi.mock('@/services/config', async () => {
  const { defaultConfig } = await import('@/app/config');
  return { configService: { getConfig: () => defaultConfig } };
});
vi.mock('@/theme/themeService', () => ({
  themeService: {
    getTheme: () => 'light',
    getThemeId: () => 'classic-light',
    restoreTheme: vi.fn(),
  },
}));
vi.mock('./preferences/AppearancePreferences', () => ({
  AppearancePreferences: ({
    setTheme,
    setThemeId,
    setAppearance,
  }: {
    setTheme: (theme: 'dark') => void;
    setThemeId: (id: string) => void;
    setAppearance: (appearance: typeof defaultAppearanceConfig) => void;
  }) => (
    <button
      type="button"
      onClick={() => {
        setTheme('dark');
        setThemeId('midnight');
        setAppearance({ ...defaultAppearanceConfig, fontSize: 20 });
      }}
    >
      Preview options
    </button>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('suspends unsaved visual settings when hidden and reapplies their draft on return', async () => {
  vi.stubGlobal('electron', {
    cowork: {
      getAgentRuntimeSettings: vi.fn().mockResolvedValue({
        success: true,
        settings: createDefaultAgentRuntimeSettings(),
      }),
      getConfig: vi.fn().mockResolvedValue({ success: true, config: {} }),
    },
    openclaw: {
      externalAgents: {
        getSettings: vi.fn().mockResolvedValue({
          success: true,
          settings: createDefaultExternalAgentSettings(),
        }),
      },
      engine: { getPort: vi.fn().mockResolvedValue({ success: true, port: 18789 }) },
    },
    autoLaunch: { get: vi.fn().mockResolvedValue({ enabled: false }) },
    preventSleep: { get: vi.fn().mockResolvedValue({ enabled: false }) },
  });
  const store = configureStore({ reducer: () => ({}) });
  const onClose = vi.fn();
  const view = (visible: boolean) => (
    <Provider store={store}>
      <Settings initialTab="appearance" onClose={onClose} visible={visible} />
    </Provider>
  );
  const chatFontSize = () =>
    document.documentElement.style.getPropertyValue('--justdo-chat-font-size');
  i18nService.setLanguage('zh', { persist: false });
  const { rerender } = render(view(true));
  fireEvent.click(screen.getByRole('button', { name: 'Preview options' }));
  await act(async () => i18nService.setLanguage('en', { persist: false }));
  expect(chatFontSize()).toBe('18px');

  rerender(view(false));
  expect(themeService.restoreTheme).toHaveBeenLastCalledWith('classic-light', 'light');
  expect(chatFontSize()).toBe(`${defaultAppearanceConfig.fontSize - 2}px`);
  expect(i18nService.getLanguage()).toBe('zh');

  rerender(view(true));
  expect(themeService.restoreTheme).toHaveBeenLastCalledWith('midnight', 'dark');
  expect(chatFontSize()).toBe('18px');
  expect(i18nService.getLanguage()).toBe('en');
});
