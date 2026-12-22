// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const optionsHtml = fs.readFileSync(
  path.resolve(__dirname, '../conversation-overlay/options.html'),
  'utf8',
);
type Status = {
  paired: boolean;
  state: string;
  accessMode: string;
  nativeBootstrap: { disabled: boolean; state: string };
  retiredCopilotCustodyBlocked?: boolean;
};
let status: Status;
let sendMessage: ReturnType<typeof vi.fn>;
let getPreference: ReturnType<typeof vi.fn>;
let setPreference: ReturnType<typeof vi.fn>;
const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
const textarea = () => document.getElementById('pairingString') as HTMLTextAreaElement;
const accessMode = () => document.getElementById('accessMode') as HTMLSelectElement;
const language = () => document.getElementById('settingsLanguage') as HTMLSelectElement;

async function load() {
  await import('../conversation-overlay/options.js');
  await vi.waitFor(() => expect(button('useLocal').disabled).toBe(false));
}

describe('product browser settings', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    document.body.innerHTML = optionsHtml;
    status = {
      paired: true,
      state: 'on',
      accessMode: 'selected',
      nativeBootstrap: { disabled: false, state: 'ready' },
    };
    sendMessage = vi.fn(async (request: { type: string }) => {
      if (request.type === 'getStatus') return { ...status };
      if (request.type === 'unpair') {
        status = {
          ...status,
          paired: false,
          state: 'off',
          nativeBootstrap: { disabled: true, state: 'disabled' },
        };
      }
      return { ok: true };
    });
    getPreference = vi.fn(async () => ({}));
    setPreference = vi.fn(async () => {});
    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
      storage: { local: { get: getPreference, set: setPreference } },
    });
  });
  afterEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('defaults to Chinese even when Chrome is set to English', async () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-US');

    await load();

    expect(document.documentElement.lang).toBe('zh-CN');
    expect(language().value).toBe('zh');
    expect(document.getElementById('connectionTitle')?.textContent).toBe('浏览器自动化');
    expect(document.getElementById('connectionStatus')?.textContent).toBe('已连接');
    expect(document.getElementById('manualTitle')?.textContent).toBe('手动配对');
    expect((document.getElementById('manualConnection') as HTMLDetailsElement).open).toBe(false);
    expect(textarea().placeholder).toBe('粘贴配对信息');
  });

  it('switches every category in place and saves the selected language', async () => {
    await load();
    await import('../conversation-overlay/modules/appearance-settings.js');
    (document.getElementById('manualConnection') as HTMLDetailsElement).open = true;
    textarea().value = 'unsubmitted-pairing';
    const requestCount = sendMessage.mock.calls.length;
    language().value = 'en';
    language().dispatchEvent(new Event('change'));

    expect(document.documentElement.lang).toBe('en');
    expect(document.getElementById('connectionStatus')?.textContent).toBe('Connected');
    expect(textarea().value).toBe('unsubmitted-pairing');
    expect(textarea().placeholder).toBe('Paste the pairing string');
    expect((document.getElementById('manualConnection') as HTMLDetailsElement).open).toBe(true);
    expect(sendMessage.mock.calls).toHaveLength(requestCount);
    await vi.waitFor(() => expect(setPreference).toHaveBeenCalledWith({ optionsLanguage: 'en' }));

    const website = document.querySelector<HTMLButtonElement>('button[aria-controls="webLaunchSites"]')!;
    website.click();
    expect(website.getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('connectionSettings')?.hidden).toBe(true);
    expect(document.getElementById('webLaunchSites')?.hidden).toBe(false);
    expect(document.getElementById('webLaunchSites')?.textContent).toContain('Website message sending mode');
    expect(document.getElementById('webLaunchSites')?.textContent).toContain('No connected websites.');

    document.querySelector<HTMLButtonElement>('button[aria-controls="appearance"]')!.click();
    expect(document.getElementById('webLaunchSites')?.hidden).toBe(true);
    expect(document.getElementById('appearance')?.hidden).toBe(false);
    expect(document.querySelector('#chatTheme option')?.textContent).toBe('Dark');
    language().value = 'zh';
    language().dispatchEvent(new Event('change'));
    expect(document.querySelector('#chatTheme option')?.textContent).toBe('深色');
    await vi.waitFor(() => expect(setPreference).toHaveBeenLastCalledWith({ optionsLanguage: 'zh' }));
  });

  it('restores the saved English preference when the settings page opens', async () => {
    getPreference.mockResolvedValue({ optionsLanguage: 'en' });
    await load();
    expect(document.documentElement.lang).toBe('en');
    expect(language().value).toBe('en');
    expect(document.getElementById('manualTitle')?.textContent).toBe('Manual pairing');
    expect(setPreference).not.toHaveBeenCalled();
  });

  it('keeps a language change made while the saved preference is still loading', async () => {
    let finish!: (value: Record<string, string>) => void;
    getPreference.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await load();
    language().value = 'en';
    language().dispatchEvent(new Event('change'));
    finish({ optionsLanguage: 'zh' });
    await vi.waitFor(() => expect(setPreference).toHaveBeenCalledWith({ optionsLanguage: 'en' }));
    expect(language().value).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('shows the extension and bundled desktop versions even when status cannot be read', async () => {
    vi.stubGlobal('chrome', { runtime: { sendMessage, getManifest: () => ({ version: '2.4.1' }) } });
    vi.stubGlobal('__BUNDLED_DESKTOP_VERSION__', 'v2026.11.23');
    sendMessage.mockImplementation(async ({ type }) => {
      if (type === 'getStatus') throw new Error('Unreachable');
      return { ok: true };
    });

    await import('../conversation-overlay/options.js');

    await vi.waitFor(() => expect(document.getElementById('connectionStatus')?.textContent).toContain('无法读取连接状态'));
    expect(document.getElementById('connectionVersions')?.textContent).toBe(
      '扩展 2.4.1 · 配套桌面端 v2026.11.23',
    );
  });

  it('enables native automatic setup and refreshes the connection state', async () => {
    status.paired = false;
    status.nativeBootstrap = { disabled: true, state: 'disabled' };
    await load();

    button('useLocal').click();

    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: 'setNativeBootstrapEnabled',
        enabled: true,
      }),
    );
    expect(document.body.textContent).not.toMatch(/openclaw/i);
  });

  it.each([
    ['paired', '配对信息已保存。'],
    ['manual_required', '自动连接暂不可用，请使用手动配对。'],
    ['retrying', '无法连接本机应用。请确认桌面应用正在运行，然后重试。'],
  ])('reports the actual automatic bootstrap result: %s', async (state, expected) => {
    await load();
    sendMessage.mockImplementation(async (request: { type: string }) =>
      request.type === 'getStatus' ? status : { ok: true, result: { status: state } },
    );
    button('useLocal').click();
    await vi.waitFor(() => expect(button('useLocal').disabled).toBe(false));
    expect(document.getElementById('message')?.textContent).toBe(expected);
  });

  it('shows progress immediately while waiting for the desktop app', async () => {
    status.paired = false;
    status.nativeBootstrap.state = 'waiting';
    await load();
    expect(document.getElementById('bootstrapStatus')?.textContent).toBe(
      '正在等待本机应用',
    );
    let resolvePairing!: (value: unknown) => void;
    sendMessage.mockImplementation((request: { type: string }) =>
      request.type === 'getStatus'
        ? Promise.resolve(status)
        : new Promise(resolve => {
            resolvePairing = resolve;
          }),
    );

    button('useLocal').click();

    expect(document.getElementById('message')?.textContent).toBe(
      '正在连接本机 __PRODUCT_NAME__…',
    );
    expect(button('useLocal').disabled).toBe(true);
    resolvePairing({ ok: true, result: { status: 'retrying' } });
    await vi.waitFor(() => expect(button('useLocal').disabled).toBe(false));
    expect(document.getElementById('message')?.textContent).toBe(
      '无法连接本机应用。请确认桌面应用正在运行，然后重试。',
    );
  });

  it('disconnects and stops automatic reconnection', async () => {
    await load();

    button('disconnect').click();

    await vi.waitFor(() => expect(button('useLocal').disabled).toBe(false));
    expect(sendMessage).toHaveBeenCalledWith({ type: 'unpair' });
    expect(button('disconnect').disabled).toBe(true);
    expect(accessMode().disabled).toBe(true);
  });

  it('allows cancelling automatic discovery before pairing exists', async () => {
    status.paired = false;
    status.nativeBootstrap.state = 'retrying';
    await load();

    expect(button('disconnect').disabled).toBe(false);
    button('disconnect').click();

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: 'unpair' }));
  });

  it('clears pairing information only after successful native pairing', async () => {
    await load();
    textarea().value = 'private-pairing-fixture';
    textarea().dispatchEvent(new Event('input'));

    button('pair').click();

    await vi.waitFor(() => expect(textarea().value).toBe(''));
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'pair',
      pairingString: 'private-pairing-fixture',
      accessMode: 'selected',
    });
    expect(document.getElementById('message')?.textContent).not.toContain(
      'private-pairing-fixture',
    );
  });

  it('retains pairing information on failure and shows a localized error without raw credentials', async () => {
    await load();
    sendMessage.mockImplementation(async (request: { type: string }) =>
      request.type === 'getStatus'
        ? status
        : { ok: false, error: 'OpenClaw error with private-pairing-fixture' },
    );
    textarea().value = 'private-pairing-fixture';
    textarea().dispatchEvent(new Event('input'));

    button('pair').click();

    await vi.waitFor(() => expect(button('pair').disabled).toBe(false));
    expect(textarea().value).toBe('private-pairing-fixture');
    expect(document.getElementById('message')?.dataset.error).toBe('true');
    expect(document.getElementById('message')?.textContent).not.toMatch(
      /openclaw|private-pairing-fixture/i,
    );
  });

  it('keeps native custody protection and allows an explicit disconnect', async () => {
    status.retiredCopilotCustodyBlocked = true;
    await import('../conversation-overlay/options.js');
    await vi.waitFor(() =>
      expect(document.getElementById('retiredCustody')?.hidden).toBe(false),
    );

    expect(button('useLocal').disabled).toBe(true);
    expect(button('pair').disabled).toBe(true);
    expect(textarea().disabled).toBe(true);
    expect(accessMode().disabled).toBe(true);
    expect(button('disconnect').disabled).toBe(false);
  });

  it('uses native tab access mutation and restores the authoritative choice on failure', async () => {
    await load();
    sendMessage.mockImplementation(async (request: { type: string }) =>
      request.type === 'getStatus' ? status : { ok: false },
    );
    accessMode().value = 'all';

    accessMode().dispatchEvent(new Event('change'));

    await vi.waitFor(() => expect(accessMode().value).toBe('selected'));
    expect(sendMessage).toHaveBeenCalledWith({ type: 'setAccessMode', accessMode: 'all' });
  });

  it('rejects late status responses from before a disconnect', async () => {
    await load();
    let resolveStatus!: (value: Status) => void;
    sendMessage.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveStatus = resolve;
        }),
    );
    document.dispatchEvent(new Event('visibilitychange'));
    button('disconnect').click();
    await vi.waitFor(() => expect(button('useLocal').disabled).toBe(false));

    resolveStatus({ ...status, paired: true });
    await Promise.resolve();

    expect(button('disconnect').disabled).toBe(true);
  });
});
