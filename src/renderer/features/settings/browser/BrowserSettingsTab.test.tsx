// @vitest-environment jsdom

import { type BrowserConnectionStatus } from '@shared/browser/browser';
import { BrowserLinkTarget } from '@shared/browser/browserLinkOpening';
import { normalizeProxySettings, ProxyMode } from '@shared/network/proxy';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import BrowserSettingsTabComponent from './BrowserSettingsTab';

const mocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  updateConfig: vi.fn(),
  translate: vi.fn((key: string) => key),
}));

function BrowserSettingsTab() {
  const [browserProxy, setBrowserProxy] = useState(() =>
    normalizeProxySettings(mocks.getConfig().browserProxy, ProxyMode.SYSTEM),
  );
  return (
    <BrowserSettingsTabComponent
      browserProxy={browserProxy}
      onBrowserProxyChange={setBrowserProxy}
      isSaving={false}
    />
  );
}

vi.mock('@/services/config', () => ({
  configService: {
    getConfig: mocks.getConfig,
    updateConfig: mocks.updateConfig,
  },
}));

vi.mock('@/services/i18n', () => ({
  i18nService: { t: mocks.translate },
}));

const disconnectedChromeStatus: BrowserConnectionStatus = {
  supported: true,
  chromeFound: true,
  remoteDebuggingEnabled: false,
  activePort: null,
  activePortFileExists: false,
  activePortOwnerResolved: true,
  activePortOwner: null,
  endpointReachable: false,
  issue: 'remote-debugging-disabled',
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(resolvePromise => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

const installElectronBrowserMock = (overrides: Record<string, unknown> = {}) => {
  const browser = {
    getStatus: vi.fn().mockResolvedValue({ success: true, status: disconnectedChromeStatus }),
    openRemoteDebugging: vi.fn(),
    testConnection: vi.fn(),
    openExtensionManagement: vi.fn(),
    revealExtension: vi.fn(),
    copyExtensionPairing: vi.fn(),
    testExtensionConnection: vi.fn().mockResolvedValue({ success: true }),
    ...overrides,
  };
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      browser: Object.fromEntries(
        Object.entries(browser).filter(
          ([key]) =>
            ![
              'openRemoteDebugging',
              'openExtensionManagement',
              'revealExtension',
              'copyExtensionPairing',
              'testExtensionConnection',
            ].includes(key),
        ),
      ),
      chrome: Object.fromEntries(
        Object.entries(browser).filter(([key]) =>
          [
            'openRemoteDebugging',
            'openExtensionManagement',
            'revealExtension',
            'copyExtensionPairing',
            'testExtensionConnection',
          ].includes(key),
        ),
      ),
      dialog: {
        selectDirectory: vi.fn().mockResolvedValue({ success: true, path: null }),
      },
    },
  });
  return browser;
};

describe('BrowserSettingsTab', () => {
  beforeEach(() => {
    mocks.getConfig.mockReturnValue({ browserDefaultTarget: BrowserLinkTarget.Embedded });
    mocks.updateConfig.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  test('shows the extension version and its lookup hint even when Chrome status is unavailable', async () => {
    mocks.getConfig.mockReturnValue({ browserDefaultTarget: BrowserLinkTarget.Embedded });
    installElectronBrowserMock({
      getStatus: vi.fn().mockResolvedValue({
        success: false,
        bundledExtensionVersion: '2.3.0',
      }),
    });
    render(<BrowserSettingsTab />);

    expect(await screen.findByText('chromeExtensionBundledVersion 2.3.0')).toBeTruthy();
    expect(screen.getByTitle('chromeExtensionVersionHint').textContent).toContain('2.3.0');
    expect(screen.getByText('browserStatusFailed')).toBeTruthy();
    expect(screen.getByText('chromeExtensionUpdateHint').closest('details')).toBeNull();
    expect(
      (screen.getByText('chromeExtensionStepInstallTitle').closest('details') as HTMLDetailsElement)
        .open,
    ).toBe(false);
  });

  test('offers installation for side panel chat without pairing or testing page control', async () => {
    const browser = installElectronBrowserMock({
      openExtensionManagement: vi.fn().mockResolvedValue({ success: true }),
      revealExtension: vi.fn().mockResolvedValue({ success: true }),
    });
    render(<BrowserSettingsTab />);

    const install = within(screen.getByRole('region', { name: 'chromeExtensionInstallTitle' }));
    expect(install.getByText('chromeExtensionChatDescription')).toBeTruthy();
    expect(install.getByText(/chromeExtensionVersionUnavailable/)).toBeTruthy();
    fireEvent.click(install.getByRole('button', { name: 'chromeExtensionOpenPage' }));
    expect(await install.findByText('chrome://extensions')).toBeTruthy();
    await act(async () => {
      fireEvent.click(install.getByRole('button', { name: 'chromeExtensionRevealFolder' }));
    });
    expect(browser.openExtensionManagement).toHaveBeenCalledOnce();
    expect(browser.revealExtension).toHaveBeenCalledOnce();
    expect(browser.copyExtensionPairing).not.toHaveBeenCalled();
    expect(browser.testExtensionConnection).not.toHaveBeenCalled();
    expect(browser.testConnection).not.toHaveBeenCalled();
    expect(mocks.updateConfig).not.toHaveBeenCalled();
  });

  test.each([
    ['35', 35],
    ['200', 50],
    ['0', 1],
    ['12.7', 13],
  ])('saves browser tab limit %s as %s', async (draft, expected) => {
    installElectronBrowserMock();
    render(<BrowserSettingsTab />);
    const input = screen.getByRole('spinbutton', { name: 'browserTabLimitTitle' });
    expect((input as HTMLInputElement).value).toBe('20');

    fireEvent.change(input, { target: { value: draft } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(mocks.updateConfig).toHaveBeenCalledWith({ browserTabLimit: expected }),
    );
    expect((input as HTMLInputElement).value).toBe(String(expected));
  });

  test('keeps the saved limit when the input is cleared or persistence fails', async () => {
    mocks.getConfig.mockReturnValue({ browserDefaultTarget: BrowserLinkTarget.Embedded, browserTabLimit: 40 });
    mocks.updateConfig.mockRejectedValue(new Error('storage unavailable'));
    installElectronBrowserMock();
    render(<BrowserSettingsTab />);
    const input = screen.getByRole('spinbutton', { name: 'browserTabLimitTitle' });

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect((input as HTMLInputElement).value).toBe('40');
    expect(mocks.updateConfig).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '50' } });
    fireEvent.blur(input);
    await waitFor(() => expect(screen.getByText('browserTabLimitSaveFailed')).toBeTruthy());
    expect((input as HTMLInputElement).value).toBe('40');
  });

  test('edits the browser proxy draft without autosaving application proxy settings', async () => {
    mocks.getConfig.mockReturnValue({
      browserDefaultTarget: BrowserLinkTarget.Embedded,
      proxy: { mode: ProxyMode.CUSTOM },
    });
    installElectronBrowserMock();
    render(<BrowserSettingsTab />);
    const section = screen.getByRole('region', { name: 'browserProxySettings' });

    expect(
      (within(section).getByRole('combobox', { name: 'proxyMode' }) as HTMLSelectElement).value,
    ).toBe(ProxyMode.SYSTEM);
    fireEvent.change(within(section).getByRole('combobox', { name: 'proxyMode' }), {
      target: { value: ProxyMode.DIRECT },
    });
    expect(
      (within(section).getByRole('combobox', { name: 'proxyMode' }) as HTMLSelectElement).value,
    ).toBe(ProxyMode.DIRECT);
    fireEvent.change(within(section).getByRole('combobox', { name: 'proxyMode' }), {
      target: { value: ProxyMode.CUSTOM },
    });
    fireEvent.change(within(section).getByLabelText('proxyHost'), {
      target: { value: 'proxy.example' },
    });
    fireEvent.change(within(section).getByLabelText('proxyPort'), { target: { value: '8080' } });
    expect((within(section).getByLabelText('proxyHost') as HTMLInputElement).value).toBe(
      'proxy.example',
    );
    expect((within(section).getByLabelText('proxyPort') as HTMLInputElement).value).toBe('8080');
    expect((within(section).getByRole('button', { name: 'save' }) as HTMLButtonElement).type).toBe(
      'submit',
    );
    expect(mocks.updateConfig).not.toHaveBeenCalled();
  });

  test.each([
    [undefined, 'true'],
    [BrowserLinkTarget.Embedded, 'true'],
    [BrowserLinkTarget.Chrome, 'false'],
  ])('shows the built-in browser switch for the saved preference %s', async (target, checked) => {
    mocks.getConfig.mockReturnValue({ browserDefaultTarget: target });
    const browser = installElectronBrowserMock();
    render(<BrowserSettingsTab />);

    const toggle = screen.getByRole('switch', { name: 'browserEmbeddedControlTitle' });
    expect(toggle.getAttribute('aria-checked')).toBe(checked);
    await waitFor(() => expect(browser.getStatus).toHaveBeenCalledOnce());
  });

  test.each([
    [BrowserLinkTarget.Embedded, BrowserLinkTarget.Chrome, 'false'],
    [BrowserLinkTarget.Chrome, BrowserLinkTarget.Embedded, 'true'],
  ])('toggles built-in browser control from %s without changing connection or link settings', async (previous, next, checked) => {
    mocks.getConfig.mockReturnValue({ browserDefaultTarget: previous });
    const browser = installElectronBrowserMock();
    render(<BrowserSettingsTab />);

    const toggle = screen.getByRole('switch', { name: 'browserEmbeddedControlTitle' });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe(checked));
    expect(mocks.updateConfig).toHaveBeenCalledExactlyOnceWith({ browserDefaultTarget: next });
    expect(browser.getStatus).toHaveBeenCalledOnce();
    expect(browser.testConnection).not.toHaveBeenCalled();
    expect(browser.testExtensionConnection).not.toHaveBeenCalled();
    expect(screen.getByText('browserEmbeddedSettingsTitle')).toBeTruthy();
    expect(screen.getByText('browserLinkTargetsTitle')).toBeTruthy();
  });

  test('retains the prior switch state if persistence fails', async () => {
    mocks.updateConfig.mockRejectedValueOnce(new Error('storage unavailable'));
    installElectronBrowserMock();
    render(<BrowserSettingsTab />);

    const toggle = screen.getByRole('switch', { name: 'browserEmbeddedControlTitle' }) as HTMLButtonElement;
    fireEvent.click(toggle);

    expect(await screen.findByText('browserEmbeddedControlSaveFailed')).toBeTruthy();
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(toggle.disabled).toBe(false);
  });

  test('restores the selected link browser if saving fails', async () => {
    mocks.getConfig.mockReturnValue({});
    installElectronBrowserMock();
    mocks.updateConfig.mockRejectedValueOnce(new Error('Could not save'));
    render(<BrowserSettingsTab />);
    const select = screen.getByRole('combobox', {
      name: 'browserWebLinkTargetTitle',
    }) as HTMLSelectElement;
    for (const name of ['browserWebLinkTargetTitle', 'browserHtmlLinkTargetTitle']) {
      expect((screen.getByRole('combobox', { name }) as HTMLSelectElement).value).toBe(
        BrowserLinkTarget.Embedded,
      );
    }
    fireEvent.change(select, { target: { value: BrowserLinkTarget.Chrome } });
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('browserLinkSettingsSaveFailed'),
    );
    expect(select.value).toBe(BrowserLinkTarget.Embedded);
  });

  test('persists the selected address bar search engine', async () => {
    mocks.getConfig.mockReturnValue({ browserDefaultTarget: BrowserLinkTarget.Chrome });
    installElectronBrowserMock();

    render(<BrowserSettingsTab />);

    fireEvent.change(screen.getByLabelText('browserSearchEngineTitle'), {
      target: { value: 'google' },
    });

    await waitFor(() =>
      expect(mocks.updateConfig).toHaveBeenCalledWith({ browserSearchEngine: 'google' }),
    );
  });

  test.each([
    ['browserWebLinkTargetTitle', 'browserWebLinkTarget', BrowserLinkTarget.Chrome],
    ['browserHtmlLinkTargetTitle', 'browserHtmlLinkTarget', BrowserLinkTarget.Chrome],
  ] as const)('persists %s independently of built-in browser control', async (title, key, target) => {
    installElectronBrowserMock();
    render(<BrowserSettingsTab />);
    fireEvent.change(screen.getByRole('combobox', { name: title }), { target: { value: target } });
    await waitFor(() => expect(mocks.updateConfig).toHaveBeenCalledWith({ [key]: target }));
    const toggle = screen.getByRole('switch', { name: 'browserEmbeddedControlTitle' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  test('persists the download directory and ask-before-saving preference', async () => {
    mocks.getConfig.mockReturnValue({
      browserDefaultTarget: BrowserLinkTarget.Chrome,
      browserDownloadDirectory: '',
      browserAskDownloadLocation: true,
    });
    installElectronBrowserMock();
    const selectDirectory = vi
      .fn()
      .mockResolvedValue({ success: true, path: 'C:\\Users\\fixture\\Downloads' });
    window.electron.dialog.selectDirectory = selectDirectory;

    render(<BrowserSettingsTab />);

    fireEvent.click(screen.getByRole('button', { name: 'browserDownloadChangeLocation' }));
    await waitFor(() =>
      expect(mocks.updateConfig).toHaveBeenCalledWith({
        browserDownloadDirectory: 'C:\\Users\\fixture\\Downloads',
      }),
    );
    expect(screen.getByText('C:\\Users\\fixture\\Downloads')).toBeTruthy();

    const askSwitch = screen.getByRole('switch', {
      name: 'browserAskDownloadLocationTitle',
    });
    expect(askSwitch.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(askSwitch);
    await waitFor(() =>
      expect(mocks.updateConfig).toHaveBeenCalledWith({ browserAskDownloadLocation: false }),
    );
    expect(askSwitch.getAttribute('aria-checked')).toBe('false');
  });

  test.each([BrowserLinkTarget.Embedded, BrowserLinkTarget.Chrome])('tests the extension independently of the saved browser setting %s', async browserDefaultTarget => {
    mocks.getConfig.mockReturnValue({ browserDefaultTarget });
    const status = deferred<{ success: true; status: BrowserConnectionStatus }>();
    const extension = deferred<{ success: true }>();
    const browser = installElectronBrowserMock({
      getStatus: vi.fn(() => status.promise),
      testExtensionConnection: vi.fn(() => extension.promise),
    });

    render(<BrowserSettingsTab />);

    const chrome = screen.getByRole('group', { name: 'chromeExtensionSectionTitle' });
    expect(within(chrome).queryByText('chromeExtensionConnected')).toBeNull();
    expect(browser.testExtensionConnection).not.toHaveBeenCalled();
    const testButton = within(chrome).getByRole('button', { name: 'chromeExtensionTestConnection' }) as HTMLButtonElement;
    fireEvent.click(testButton);
    expect(browser.testExtensionConnection).toHaveBeenCalledOnce();
    expect(testButton.disabled).toBe(true);
    const toggle = screen.getByRole('switch', { name: 'browserEmbeddedControlTitle' }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);

    await act(async () => extension.resolve({ success: true }));
    expect(within(chrome).getByText('chromeExtensionConnected')).toBeTruthy();
    await act(async () => status.resolve({ success: true, status: disconnectedChromeStatus }));
    expect(within(chrome).getByText('chromeExtensionConnected')).toBeTruthy();
    expect(browser.testConnection).not.toHaveBeenCalled();
  });

  test('keeps the pairing string separate from the installation address and connection result', async () => {
    const pairing = deferred<{ success: true }>();
    const browser = installElectronBrowserMock({
      openExtensionManagement: vi.fn().mockResolvedValue({ success: true }),
      copyExtensionPairing: vi.fn(() => pairing.promise),
    });
    render(<BrowserSettingsTab />);

    const management = screen.getByRole('button', { name: 'chromeExtensionOpenPage' }) as HTMLButtonElement;
    fireEvent.click(management);
    expect(await screen.findByText('chrome://extensions')).toBeTruthy();
    fireEvent.click(screen.getByText('chromeExtensionSectionTitle'));
    const manualPairing = screen.getByText('chromeExtensionManualPairTitle');
    expect(manualPairing.closest('details')?.open).toBe(false);
    fireEvent.click(manualPairing);
    fireEvent.click(screen.getByRole('button', { name: 'chromeExtensionCopyPairing' }));
    expect(browser.copyExtensionPairing).toHaveBeenCalledOnce();
    expect(management.disabled).toBe(true);
    expect(screen.queryByText('chrome://extensions')).toBeNull();
    await act(async () => pairing.resolve({ success: true }));
    expect(management.disabled).toBe(false);
    expect(screen.getByText('chromeExtensionPairingCopied')).toBeTruthy();
    expect(screen.queryByText('chromeExtensionConnected')).toBeNull();
  });

  test('shows both Chrome methods collapsed and lets each test run without opening setup', async () => {
    const dailyConnection = deferred<{ success: true }>();
    const browser = installElectronBrowserMock({
      getStatus: vi.fn().mockResolvedValue({
        success: true, status: { ...disconnectedChromeStatus, endpointReachable: true,
          remoteDebuggingEnabled: true, issue: null },
      }),
      testConnection: vi.fn(() => dailyConnection.promise),
    });
    render(<BrowserSettingsTab />);

    const chrome = within(screen.getByRole('region', { name: 'browserChromeConnectionsTitle' }));
    const extension = within(chrome.getByRole('group', { name: 'chromeExtensionSectionTitle' }));
    const cdp = within(chrome.getByRole('group', { name: 'browserCdpTitle' }));
    const setup = cdp.getByRole('button', { name: 'browserCdpTitle' });
    expect(setup.getAttribute('aria-expanded')).toBe('false');
    expect(extension.getByRole('button', { name: /chromeExtensionSectionTitle/ }).getAttribute('aria-expanded')).toBe('false');
    expect(extension.getByText('chromeExtensionRecommended')).toBeTruthy();
    expect(cdp.queryByRole('button', { name: 'browserRefreshStatus' })).toBeNull();
    const authorization = cdp.getByRole('button', { name: 'browserTestCdpConnection' }) as HTMLButtonElement;
    await waitFor(() => expect(authorization.disabled).toBe(false));
    expect(browser.testConnection).not.toHaveBeenCalled();
    expect(cdp.queryByText('browserCdpConnectionVerified')).toBeNull();
    fireEvent.click(authorization);
    expect(browser.testConnection).toHaveBeenCalledOnce();
    expect(browser.testExtensionConnection).not.toHaveBeenCalled();
    expect(authorization.disabled).toBe(true);

    expect(cdp.getByText('browserAuthorizationWaiting')).toBeTruthy();
    const management = screen.getByRole('button', { name: 'chromeExtensionOpenPage' }) as HTMLButtonElement;
    expect(management.disabled).toBe(false);
    fireEvent.click(extension.getByRole('button', { name: 'chromeExtensionTestConnection' }));
    expect(browser.testExtensionConnection).toHaveBeenCalledOnce();
    expect(await extension.findByText('chromeExtensionConnected')).toBeTruthy();
    expect(authorization.disabled).toBe(true);

    await act(async () => dailyConnection.resolve({ success: true }));
    expect(cdp.getByText('browserCdpConnectionVerified')).toBeTruthy();
    expect(setup.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(setup);
    expect(cdp.getByRole('button', { name: 'browserRefreshStatus' })).toBeTruthy();
    expect(mocks.updateConfig).not.toHaveBeenCalled();
  });

  test('checks the extension once per click and lets the user test a later reconnection', async () => {
    vi.useFakeTimers();
    const testExtensionConnection = vi.fn().mockResolvedValueOnce({
      success: false,
      errorCode: 'extension-not-connected',
    }).mockResolvedValue({ success: true });
    installElectronBrowserMock({ testExtensionConnection });

    render(<BrowserSettingsTab />);
    const button = screen.getByRole('button', { name: 'chromeExtensionTestConnection' });
    fireEvent.click(button);
    await act(async () => vi.advanceTimersByTimeAsync(31_500));

    expect(testExtensionConnection).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert').textContent).toBe('chromeExtensionNotConnected');
    expect(screen.queryByText('chromeExtensionConnected')).toBeNull();

    fireEvent.click(button);
    await act(async () => {});
    expect(testExtensionConnection).toHaveBeenCalledTimes(2);
    expect(screen.getByText('chromeExtensionConnected')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

});
