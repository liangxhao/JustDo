// @vitest-environment jsdom
import { configureStore } from '@reduxjs/toolkit';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, expect, test, vi } from 'vitest';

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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderHelp(hasRepairMode: boolean) {
  vi.stubGlobal('electron', {
    appInfo: { getVersion: async () => '1.2.3' },
    appUpdate: {
      getState: async () => ({ currentVersion: '1.2.3', phase: 'idle', revision: 1 }),
      onStateChanged: () => () => {},
    },
    cowork: {
      getAgentRuntimeSettings: async () => ({ success: false }),
      getConfig: async () => ({ success: true, config: {} }),
    },
    openclaw: {
      engine: { getPort: async () => ({ success: true, port: 18789 }) },
      externalAgents: { getSettings: async () => ({ success: false }) },
    },
    autoLaunch: { get: async () => ({ enabled: false }) },
    preventSleep: { get: async () => ({ enabled: false }) },
    repairMode: hasRepairMode ? {} : undefined,
  });
  const store = configureStore({ reducer: () => ({}) });
  render(
    <Provider store={store}>
      <Settings initialTab="help" onClose={vi.fn()} />
    </Provider>,
  );
}

test('finds About & help by the diagnostics label and shows the action after software update', async () => {
  renderHelp(true);

  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '运行诊断' } });
  expect(screen.getByRole('button', { name: /^关于与帮助/ })).toBeTruthy();

  await screen.findByText('当前版本: 1.2.3');
  const update = screen.getByRole('button', { name: '检查更新' });
  const diagnostics = screen.getByRole('button', { name: '运行诊断' });
  expect(update.compareDocumentPosition(diagnostics) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole('heading', { name: '故障排查' })).toBeNull();
});

test('shows software update without the diagnostic action when the repair bridge is unavailable', async () => {
  renderHelp(false);

  await screen.findByText('当前版本: 1.2.3');
  expect(screen.getByRole('button', { name: '检查更新' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '运行诊断' })).toBeNull();
});
