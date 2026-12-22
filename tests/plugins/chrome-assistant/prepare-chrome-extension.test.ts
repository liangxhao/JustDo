import { createHash, webcrypto } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { describe, expect, test, vi } from 'vitest';

import {
  GLOBAL_SIDE_PANEL_PATH,
  PANEL_SCOPE_PREFERENCE,
  PanelScopeError,
  SidePanelMessage,
  initializeTabSidePanel,
  openTabSidePanel,
  tabIdFromSidePanelUrl,
} from '../../../plugins/chrome-extensions/chrome-assistant/conversation-overlay/modules/tab-side-panel.js';

const { prepareChromeExtension, verifyChromeExtension } =
  require('../../../plugins/chrome-extensions/chrome-assistant/scripts/prepare.cjs') as {
    prepareChromeExtension: (options: {
      outputDir?: string;
      productName?: string;
      repoRoot: string;
    }) => {
      overlayDir: string;
      outputDir: string;
      productName: string;
      sourceDir: string;
    };
    verifyChromeExtension: (
      extensionDir: string,
      options?: { productName?: string; repoRoot?: string },
    ) => unknown;
  };

const projectRoot = path.resolve(__dirname, '../../..');
const { productName: projectProductName } = JSON.parse(
  fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'),
) as { productName: string };

const createFixture = () => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-extension-'));
  fs.cpSync(
    path.join(projectRoot, 'plugins', 'chrome-extensions', 'chrome-assistant'),
    path.join(repoRoot, 'plugins', 'chrome-extensions', 'chrome-assistant'),
    { recursive: true },
  );
  fs.copyFileSync(path.join(projectRoot, 'package.json'), path.join(repoRoot, 'package.json'));
  fs.cpSync(
    path.join(projectRoot, 'resources/icons/png'),
    path.join(repoRoot, 'resources/icons/png'),
    {
      recursive: true,
    },
  );
  return repoRoot;
};

describe('Chrome extension preparation', () => {
  test('reads bootstrap status without starting another pairing request', async () => {
    const repoRoot = createFixture();
    try {
      const prepared = prepareChromeExtension({ repoRoot });
      const background = fs.readFileSync(path.join(prepared.outputDir, 'background.js'), 'utf8');
      const getter = background.match(
        /getNativeBootstrapStatus: (async \(\) => \{[\s\S]*?\n {2}\}),/,
      );
      expect(getter).not.toBeNull();
      const attempt = vi.fn();
      const status = vi.fn(async () => ({ disabled: false, state: 'waiting' }));
      const readStatus = vm.runInNewContext(`(${getter![1]})`, {
        tabAccessReady: Promise.resolve(),
        retiredCopilotCustodyBlocked: false,
        nativeBootstrap: { attempt, status },
      });

      await readStatus();
      await readStatus();

      expect(status).toHaveBeenCalledTimes(2);
      expect(attempt).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });
  test.each(['apply', 'disconnect', 'manual'])(
    'preserves native controller custody with the product transport: %s',
    async outcome => {
      const repoRoot = createFixture();
      try {
        const prepared = prepareChromeExtension({ repoRoot });
        const source = fs.readFileSync(
          path.join(prepared.outputDir, 'modules/native-bootstrap.js'),
          'utf8',
        );
        const background = fs.readFileSync(path.join(prepared.outputDir, 'background.js'), 'utf8');
        const strictJson = fs.readFileSync(
          path.join(prepared.outputDir, 'modules/strict-json.js'),
          'utf8',
        );
        const { hasExactKeys } = vm.runInNewContext(
          strictJson.replace(/\bexport /g, '') + ';({ hasExactKeys })',
        );
        expect(background).toContain('requestBootstrap: requestLocalBootstrap');
        const stored: Record<string, unknown> = {};
        const chrome = {
          storage: {
            local: {
              get: async () => ({ ...stored }),
              set: async (values: Record<string, unknown>) => Object.assign(stored, values),
              remove: async (keys: string[]) =>
                keys.forEach(key => {
                  delete stored[key];
                }),
            },
          },
        };
        const createController = vm.runInNewContext(
          source.replace(/^import .*;$/gm, '').replace(/\bexport /g, '') +
            ';createNativeBootstrapController',
          {
            randomRelayBase64Url: () => 'nonce',
            parsePairingString: () => ({ relayUrl: 'fixture' }),
            ACCESS_MODE_SELECTED: 'selected',
            crypto: {},
            hasExactKeys,
            chrome,
          },
        );
        let resolveBootstrap!: (value: unknown) => void;
        let requests = 0;
        let applied = 0;
        let pairing: { relayUrl: string } | undefined;
        const controller = createController({
          getPairing: async () => pairing,
          applyPairing: async () => {
            applied += 1;
            return { ok: true };
          },
          requestBootstrap: () => {
            requests += 1;
            return new Promise(resolve => {
              resolveBootstrap = resolve;
            });
          },
        });
        const first = controller.attempt();
        const second = controller.attempt();
        while (!resolveBootstrap) await Promise.resolve();
        if (outcome === 'disconnect') await controller.disableSynchronously();
        if (outcome === 'manual') pairing = { relayUrl: 'manual' };
        resolveBootstrap({ v: 1, ok: true, nonce: 'nonce', pairingString: 'private' });
        await Promise.all([first, second]);
        expect(requests).toBe(1);
        expect(applied).toBe(outcome === 'apply' ? 1 : 0);
        if (outcome === 'disconnect') expect(stored.nativeBootstrapDisabled).toBe(true);
      } finally {
        fs.rmSync(repoRoot, { recursive: true, force: true });
      }
    },
  );
  test('keeps the native strict authentication JSON parser and exact-key helper in the shipped baseline', () => {
    const source = fs.readFileSync(
      path.join(
        projectRoot,
        'plugins/chrome-extensions/chrome-assistant/openclaw/modules/strict-json.js',
      ),
      'utf8',
    );
    const parse = vm.runInNewContext(source.replace(/\bexport /g, '') + ';parseStrictJsonObject');
    expect(parse('{"type":"challenge","nonce":"test"}')).toEqual({
      type: 'challenge',
      nonce: 'test',
    });
    expect(parse('{"nonce":"first","nonce":"second"}')).toBeNull();
    expect(parse('{"nested":{"key":1,"key":2}}')).toBeNull();
    expect(parse('[]')).toBeNull();
    expect(parse('not-json')).toBeNull();
  });
  test('packages the generated extension as an unpacked application resource', () => {
    const builderConfig = JSON.parse(
      fs.readFileSync(path.join(projectRoot, 'electron-builder.json'), 'utf8'),
    ) as { extraResources?: Array<{ from?: string; to?: string }> };

    expect(builderConfig.extraResources).toContainEqual(
      expect.objectContaining({
        from: 'build/chrome-extension/chrome-extension',
        to: 'chrome-extension/chrome-extension',
      }),
    );
  });

  test('packages the product-branded extension with relay authentication v2 intact', () => {
    const repoRoot = createFixture();

    try {
      const first = prepareChromeExtension({ repoRoot });
      const second = prepareChromeExtension({ repoRoot });
      const appearanceSettings = fs.readFileSync(
        path.join(second.outputDir, 'options.html'),
        'utf8',
      );
      expect(appearanceSettings).toContain('modules/appearance-settings.js');
      expect(appearanceSettings).toContain('appearance.css');
      expect(fs.existsSync(path.join(second.outputDir, 'modules/appearance.js'))).toBe(true);

      const manifest = JSON.parse(
        fs.readFileSync(path.join(second.outputDir, 'manifest.json'), 'utf8'),
      ) as {
        action: { default_title: string };
        description: string;
        name: string;
        host_permissions: string[];
        optional_host_permissions: string[];
        externally_connectable: { matches: string[]; ids?: string[] };
        permissions: string[];
        version: string;
      };
      const popup = fs.readFileSync(path.join(second.outputDir, 'popup.js'), 'utf8');
      const relayCore = fs.readFileSync(
        path.join(second.outputDir, 'modules', 'relay-core.js'),
        'utf8',
      );
      const openClawManifest = JSON.parse(
        fs.readFileSync(path.join(second.sourceDir, 'manifest.json'), 'utf8'),
      ) as { action: { default_popup?: string }; side_panel?: unknown };
      const openClawOptionsHtml = fs.readFileSync(
        path.join(second.sourceDir, 'options.html'),
        'utf8',
      );
      const optionsHtml = fs.readFileSync(path.join(second.outputDir, 'options.html'), 'utf8');
      const optionsJs = fs.readFileSync(path.join(second.outputDir, 'options.js'), 'utf8');

      expect(first.sourceDir).toBe(second.sourceDir);
      expect(path.basename(second.sourceDir)).toBe('openclaw');
      expect(path.basename(second.overlayDir)).toBe('conversation-overlay');
      expect(openClawManifest.action.default_popup).toBe('popup.html');
      expect(openClawManifest.side_panel).toBeUndefined();
      expect(openClawOptionsHtml).toContain('<h2>Diagnostics</h2>');
      expect(fs.existsSync(path.join(second.sourceDir, 'sidepanel.html'))).toBe(false);
      expect(fs.existsSync(path.join(second.overlayDir, 'sidepanel.html'))).toBe(true);
      expect(second.productName).toBe(projectProductName);
      expect(manifest).toMatchObject({
        name: projectProductName,
        version: '2.5.10',
        action: { default_title: projectProductName },
      });
      expect(manifest.description).toContain(projectProductName);
      expect(manifest.permissions).toEqual(
        expect.arrayContaining(['activeTab', 'nativeMessaging', 'scripting', 'sidePanel']),
      );
      expect(manifest.action).not.toHaveProperty('default_popup');
      expect(manifest).not.toHaveProperty('side_panel');
      expect(manifest.host_permissions).toEqual(['http://127.0.0.1/*']);
      expect(manifest.optional_host_permissions).toEqual(['http://*/*', 'https://*/*']);
      expect(manifest.externally_connectable).toEqual({
        matches: ['http://*/*', 'https://*/*'],
      });
      expect(manifest).not.toHaveProperty('content_scripts');
      expect(fs.readFileSync(path.join(second.outputDir, 'background.js'), 'utf8')).toContain(
        'webLaunchBackground.handleExternalMessage(msg, sender, reply)',
      );
      expect(fs.readFileSync(path.join(second.outputDir, 'background.js'), 'utf8')).toContain(
        'initializeTabSidePanel(chrome, webLaunchBackground)',
      );
      expect(fs.existsSync(path.join(second.outputDir, 'modules/tab-side-panel.js'))).toBe(true);
      expect(fs.readFileSync(path.join(second.outputDir, 'sidepanel.js'), 'utf8')).toContain(
        'chrome.runtime.openOptionsPage()',
      );
      expect(popup).toContain('chrome.runtime.openOptionsPage()');
      const relayAuth = fs.readFileSync(
        path.join(second.outputDir, 'modules/relay-auth-v2.js'),
        'utf8',
      );
      expect(relayAuth).toContain('openclaw-extension-relay.v2');
      expect(relayAuth).toContain('from "./strict-json.js"');
      expect(
        fs.readFileSync(path.join(second.outputDir, 'modules/strict-json.js'), 'utf8'),
      ).toContain('parseStrictJsonObject');
      expect(relayCore).toContain('authVersion');
      expect(fs.existsSync(path.join(second.outputDir, 'modules', 'relay-auth-v2.js'))).toBe(true);
      expect(fs.existsSync(path.join(second.outputDir, 'options.html'))).toBe(true);
      expect(optionsHtml).toContain('id="automaticConnection"');
      expect(optionsHtml).toContain('id="manualConnection"');
      expect(optionsHtml).toContain('id="tabAccess"');
      expect(optionsHtml).toContain('id="appearance"');
      expect(optionsHtml).toContain('id="webLaunchSites"');
      expect(optionsHtml).toContain('lang="zh-CN"');
      expect(optionsHtml).toContain('id="settingsLanguage"');
      expect(optionsHtml).toContain('aria-controls="connectionSettings"');
      expect(optionsHtml).toContain('aria-controls="webLaunchSites"');
      expect(optionsHtml).toContain('aria-controls="appearance"');
      expect(optionsHtml).not.toMatch(/openclaw|Diagnostics/i);
      expect(optionsHtml).toContain('icons/icon128.png');
      for (const size of [16, 32, 48, 128]) {
        expect(fs.readFileSync(path.join(second.outputDir, `icons/icon${size}.png`))).toEqual(
          fs.readFileSync(path.join(repoRoot, `resources/icons/png/${size}x${size}.png`)),
        );
      }
      expect(optionsHtml).toContain('id="useLocal"');
      expect(optionsJs).toContain('setNativeBootstrapEnabled');
      expect(optionsJs).toContain("status.state === 'connecting'");
      expect(optionsJs).toContain("pairingString.value = ''");
      expect(optionsJs).toContain("'paired'");
      expect(optionsJs).toContain('setInterval(() =>');
      expect(fs.existsSync(path.join(second.outputDir, 'sidepanel.html'))).toBe(true);
      expect(
        fs.existsSync(path.join(second.outputDir, 'modules', 'app-server-background.js')),
      ).toBe(true);
      expect(fs.existsSync(path.join(second.outputDir, 'manifest.template.json'))).toBe(false);
      expect(() => verifyChromeExtension(second.outputDir, { repoRoot })).not.toThrow();
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  test('provisions contextual side panels and opens an unconfigured toolbar tab within its click', async () => {
    const onInstalled = vi.fn();
    const onStartup = vi.fn();
    const onCreated = vi.fn();
    const onReplaced = vi.fn();
    const onClicked = vi.fn();
    const setOptions = vi.fn(
      async (_options: { tabId: number; path: string; enabled: boolean }) => {},
    );
    const open = vi.fn(async (_options: { tabId: number }) => {});
    const setPanelBehavior = vi.fn(async () => {});
    const chromeApi = {
      runtime: {
        onInstalled: { addListener: onInstalled },
        onStartup: { addListener: onStartup },
      },
      tabs: {
        query: async () => [{ id: 4 }],
        onCreated: { addListener: onCreated },
        onReplaced: { addListener: onReplaced },
      },
      action: { onClicked: { addListener: onClicked } },
      sidePanel: { setOptions, open, setPanelBehavior },
    };

    initializeTabSidePanel(chromeApi);
    expect(setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: false });
    onStartup.mock.calls[0][0]();
    onCreated.mock.calls[0][0]({ id: 5 });
    onReplaced.mock.calls[0][0](6, 4);
    await vi.waitFor(() => expect(setOptions).toHaveBeenCalledTimes(3));
    expect(setOptions.mock.calls.map(([options]) => options)).toEqual(expect.arrayContaining([
      { tabId: 5, path: 'sidepanel.html?tabId=5', enabled: true },
      { tabId: 6, path: 'sidepanel.html?tabId=6', enabled: true },
      { tabId: 4, path: 'sidepanel.html?tabId=4', enabled: true },
    ]));
    expect(open).not.toHaveBeenCalled();

    let finishSettingOptions!: () => void;
    setOptions.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishSettingOptions = resolve;
        }),
    );
    onClicked.mock.calls[0][0]({ id: 7 });
    expect(setOptions).toHaveBeenLastCalledWith({
      tabId: 7,
      path: 'sidepanel.html?tabId=7',
      enabled: true,
    });
    expect(open).toHaveBeenCalledExactlyOnceWith({ tabId: 7 });
    expect(setOptions.mock.invocationCallOrder.at(-1)).toBeLessThan(
      open.mock.invocationCallOrder[0],
    );
    finishSettingOptions();
  });

  test('hands off each scope to its exact destination before releasing the global panel', async () => {
    const event = () => ({ addListener: vi.fn() });
    const getURL = (file: string) => `chrome-extension://installed/${file}`;
    const contextual = { id: 'installed', url: getURL('sidepanel.html?tabId=4') };
    const otherContextual = { id: 'installed', url: getURL('sidepanel.html?tabId=6') };
    const global = { id: 'installed', url: getURL(GLOBAL_SIDE_PANEL_PATH), documentId: 'global' };
    let liveContexts = [
      { documentUrl: contextual.url, documentId: 'contextual' },
      { documentUrl: getURL('sidepanel.html?tabId=5'), documentId: 'other-contextual' },
    ];
    const runtime = {
      id: 'installed',
      getURL,
      sendMessage: vi.fn(async (_message: unknown) => ({ canRelease: true })),
      getContexts: async ({ documentUrls }: { documentUrls?: string[] }) =>
        liveContexts.filter(context => !documentUrls || documentUrls.includes(context.documentUrl)),
      onInstalled: event(),
      onStartup: event(),
    };
    const setOptions = vi.fn(async (_options: unknown) => {});
    const open = vi.fn(async (_options: unknown) => {});
    const close = vi.fn(async (_options: unknown) => {});
    const onOpened = event();
    const storageSet = vi.fn(async (_changes: Record<string, unknown>) => {});
    let openingWebsitePanel = false;
    const chromeApi = {
      runtime,
      storage: { session: { get: vi.fn(async () => ({})), set: storageSet } },
      tabs: {
        query: vi.fn(async () => [{ id: 4 }, { id: 5 }, { id: 6 }, { id: 7 }]),
        get: async (id: number) => ({ active: id === 4 || id === 6, windowId: id === 6 ? 3 : 2 }),
        onCreated: event(),
        onReplaced: event(),
      },
      windows: { onRemoved: event() },
      action: { onClicked: event() },
      sidePanel: {
        open, close, setOptions, onOpened, onClosed: event(), setPanelBehavior: vi.fn(async () => {}),
        getOptions: vi.fn(async ({ tabId }: { tabId: number }) => {
          if (tabId === 6) openingWebsitePanel = true;
          return { enabled: true, path: `sidepanel.html?tabId=${tabId}` };
        }),
      },
    };
    const handle = initializeTabSidePanel(chromeApi, {
      readContextualPanelProtection: async () => tabId => tabId === 6 && openingWebsitePanel,
    });
    const send = (sender: typeof contextual, preference: boolean, tabId = 4, windowId = 2) => new Promise(resolve =>
      handle({ type: SidePanelMessage.SwitchScope, windowId, tabId, global: preference,
        selection: windowId === 2 ? 'existing-thread' : 'other-thread', includePage: windowId === 2 }, sender, resolve));
    const take = (sender: typeof contextual, windowId: number, tabId?: number) => new Promise(resolve =>
      handle({ type: SidePanelMessage.TakeContinuation, windowId, tabId }, sender, resolve));
    const panelOpened = (windowId: number, tabId: number) =>
      onOpened.addListener.mock.calls[0][0]({ windowId, tabId });

    storageSet.mockRejectedValueOnce(new Error('Storage temporarily unavailable'));
    await expect(send(contextual, true)).resolves.toEqual({ ok: false });
    expect(setOptions.mock.calls).toEqual([
      [{ path: GLOBAL_SIDE_PANEL_PATH, enabled: true }], [{ enabled: false }],
    ]);
    setOptions.mockClear();

    await expect(send(contextual, true)).resolves.toEqual({ ok: true });
    expect(storageSet).toHaveBeenCalledWith({
      [PANEL_SCOPE_PREFERENCE]: {
        global: true, continuations: [{ windowId: 2, selection: 'existing-thread', includePage: true }],
      },
      sidePanelGlobalMode: true,
    });
    expect(setOptions.mock.calls).toEqual([
      [{ path: GLOBAL_SIDE_PANEL_PATH, enabled: true }],
      [{ tabId: 7, enabled: false }],
    ]);
    chromeApi.tabs.onCreated.addListener.mock.calls[0][0]({ id: 8, windowId: 2 });
    await expect(send(otherContextual, true, 6, 3)).resolves.toEqual({ ok: true });
    await expect(take(contextual, 2)).resolves.toEqual({ ok: false });
    await expect(take(global, 9)).resolves.toEqual({ ok: true, continuation: undefined });
    await expect(take(global, 2)).resolves.toEqual({
      ok: true, continuation: { selection: 'existing-thread', includePage: true },
    });
    await expect(take(global, 2)).resolves.toEqual({ ok: true, continuation: undefined });
    await expect(take(global, 3)).resolves.toEqual({
      ok: true, continuation: { selection: 'other-thread', includePage: false },
    });
    expect(setOptions).toHaveBeenCalledTimes(2);

    liveContexts = [
      { documentUrl: global.url, documentId: global.documentId },
      { documentUrl: global.url, documentId: 'other-global' },
    ];
    await expect(send(global, false, 5)).resolves.toEqual({ ok: false });
    await expect(send(global, false)).resolves.toEqual({ ok: false, code: PanelScopeError.OtherWindow });
    expect(setOptions).toHaveBeenCalledTimes(2);

    liveContexts = [{ documentUrl: global.url, documentId: global.documentId }];
    await expect(send(global, false)).resolves.toEqual({ ok: true, followSwitchId: expect.any(String) });
    const continuation = take(contextual, 2, 4);
    panelOpened(3, 4);
    panelOpened(2, 5);
    await expect(take(global, 2)).resolves.toEqual({ ok: true, continuation: undefined });
    expect(setOptions).toHaveBeenCalledTimes(2);

    liveContexts.push({ documentUrl: contextual.url, documentId: 'new-contextual' });
    panelOpened(2, 4);
    await expect(continuation).resolves.toEqual({
      ok: true, continuation: { selection: 'existing-thread', includePage: true },
    });
    await expect(take(contextual, 2, 4)).resolves.toEqual({ ok: true, continuation: undefined });
    expect(setOptions.mock.calls[2]).toEqual([{ enabled: false }]);
    expect(setOptions).toHaveBeenCalledWith({ tabId: 4, path: 'sidepanel.html?tabId=4', enabled: true });

    liveContexts = [{ documentUrl: contextual.url, documentId: 'new-contextual' }];
    await expect(send(contextual, true)).resolves.toEqual({ ok: true });
    liveContexts.push({ documentUrl: global.url, documentId: 'cached-global' });
    runtime.sendMessage.mockResolvedValueOnce({ canRelease: false });
    setOptions.mockClear();
    await expect(send(contextual, false)).resolves.toEqual({ ok: false, code: PanelScopeError.CachedGlobalBusy });
    expect(setOptions).not.toHaveBeenCalled();
    await expect(send(contextual, false)).resolves.toEqual({ ok: true });
    expect(runtime.sendMessage).toHaveBeenCalledWith({
      type: SidePanelMessage.ReserveCachedGlobal, windowId: 2,
      releaseId: expect.any(String), expiresAt: expect.any(Number),
    });
    const reservation = runtime.sendMessage.mock.calls[1][0] as { releaseId: string };
    expect(runtime.sendMessage).toHaveBeenCalledWith({
      type: SidePanelMessage.ReleaseCachedGlobal, windowId: 2, releaseId: reservation.releaseId,
    });
    expect(setOptions.mock.calls[0]).toEqual([{ enabled: false }]);
    expect(open).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  test('rejects malformed panel identities and invalid tab targets', async () => {
    const base = 'chrome-extension://installed';
    const chromeApi = { runtime: { getURL: (file: string) => `${base}/${file}` } };
    expect(tabIdFromSidePanelUrl(`${base}/sidepanel.html?tabId=7`, chromeApi)).toBe(7);
    for (const invalidUrl of [
      `${base}/sidepanel.html`,
      `${base}/sidepanel.html?tabId=07`,
      `${base}/sidepanel.html?tabId=7&tabId=8`,
      `${base}/sidepanel.html?tabId=7#fragment`,
      `${base}/options.html?tabId=7`,
      'chrome-extension://other/sidepanel.html?tabId=7',
    ])
      expect(tabIdFromSidePanelUrl(invalidUrl, chromeApi)).toBeNull();
    const sidePanel = { setOptions: vi.fn(), open: vi.fn() };
    await expect(openTabSidePanel({ sidePanel }, -1)).rejects.toThrow('Invalid side panel tab ID');
    expect(sidePanel.setOptions).not.toHaveBeenCalled();
    expect(sidePanel.open).not.toHaveBeenCalled();
  });

  test('loads the standalone website bundle on an HTTP site without secure-context crypto APIs', async () => {
    const repoRoot = createFixture();
    try {
      const { outputDir } = prepareChromeExtension({ repoRoot });
      const document = {};
      let receive: (event: unknown) => void = () => {};
      const view: Record<string, any> = {
        location: { origin: 'http://business.internal' },
        addEventListener: (kind: string, listener: typeof receive) => { if (kind === 'message') receive = listener; },
        setTimeout, clearTimeout,
        postMessage: (message: Record<string, unknown>, target: string) => {
          expect(target).toBe('http://business.internal');
          receive({ source: view, origin: target, data: { ...message, direction: 'extension', kind: 'reply', ok: true } });
        },
      };
      view.top = view;
      vm.runInNewContext(fs.readFileSync(path.join(outputDir, 'chrome-assistant.js'), 'utf8'), {
        window: view, document, TextEncoder,
        crypto: { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
      });
      const attributes = new Map();
      const button = {
        ownerDocument: document, tagName: 'BUTTON', type: 'button', isConnected: true,
        getRootNode: () => document,
        setAttribute: (key: string, value: string) => attributes.set(key, value),
        getAttribute: (key: string) => attributes.get(key),
        removeAttribute: (key: string) => attributes.delete(key),
      };
      const binding = await view.chromeAssistant.bind(button, { prompt: 'Summarize' });
      expect(typeof binding.update).toBe('function');
      await binding.unbind();
      const content = fs.readFileSync(path.join(outputDir, 'web-launch-content.js'), 'utf8');
      expect(content).not.toMatch(/^\s*(?:import|export)\s/m);
      expect(() => verifyChromeExtension(outputDir, { repoRoot })).not.toThrow();
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  test('routes an unconnected website through the bundled fixed extension identity without a content script', async () => {
    const repoRoot = createFixture();
    try {
      const { outputDir } = prepareChromeExtension({ repoRoot });
      let click: (event: unknown) => void = () => {};
      const document = { addEventListener: (kind: string, listener: typeof click) => { if (kind === 'click') click = listener; } };
      const sendMessage = vi.fn(async (_id: string, message: Record<string, unknown>) => ({
        ok: true,
        ...(message.op === 'probe' ? { connected: false } : {
          connectionPending: { pendingId: 'pending-1', status: 'awaiting-consent' },
        }),
      }));
      const view = {
        top: undefined as unknown,
        chromeAssistant: undefined as { bind(...args: unknown[]): Promise<{ unbind(): Promise<void> }> } | undefined,
        location: { origin: 'http://business.internal:8443' },
        navigator: { userActivation: { isActive: true } },
        chrome: { runtime: { sendMessage } },
        addEventListener() {}, setTimeout, clearTimeout,
        postMessage: vi.fn(),
      };
      view.top = view;
      vm.runInNewContext(fs.readFileSync(path.join(outputDir, 'chrome-assistant.js'), 'utf8'), {
        window: view, document, TextEncoder,
        crypto: { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
      });
      const attributes = new Map();
      const button = {
        ownerDocument: document, tagName: 'BUTTON', type: 'button', isConnected: true,
        getRootNode: () => document,
        setAttribute: (key: string, value: string) => attributes.set(key, value),
        getAttribute: (key: string) => attributes.get(key),
        removeAttribute: (key: string) => attributes.delete(key),
      };
      const onConnection = vi.fn();
      const onRequest = vi.fn();
      const binding = await view.chromeAssistant!.bind(button, { prompt: 'Summarize' }, { onConnection, onRequest });
      expect(view.postMessage).not.toHaveBeenCalled();
      click({ isTrusted: false, composedPath: () => [button] });
      expect(sendMessage).toHaveBeenCalledTimes(1);
      click({ isTrusted: true, composedPath: () => [button] });
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
      const expectedInput = { prompt: 'Summarize', mode: 'draft', result: 'final' };
      const expectedDigest = createHash('sha256').update(JSON.stringify(expectedInput)).digest('hex');
      expect(sendMessage.mock.calls[1]).toEqual([
        'jboajogplelmaahjbomgflnfngpolgcb',
        expect.objectContaining({ op: 'request', input: expectedInput, payloadDigest: expectedDigest }),
      ]);
      expect(onRequest).not.toHaveBeenCalled();
      expect(onConnection).toHaveBeenCalledWith({
        status: 'pending', origin: view.location.origin, message: expect.stringMatching(/\S/u),
      });
      await binding.unbind();
      expect(sendMessage.mock.calls.at(-1)?.[1]).toMatchObject({ op: 'cancel' });
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  test('injects package.json productName into every customer-facing extension surface', () => {
    const repoRoot = createFixture();
    const packagePath = path.join(repoRoot, 'package.json');
    const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8')) as {
      productName: string;
    };
    packageJson.productName = 'Acme';
    fs.writeFileSync(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8');

    try {
      const { outputDir } = prepareChromeExtension({ repoRoot });
      const manifest = JSON.parse(
        fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'),
      ) as { action: { default_title: string }; description: string; name: string };
      const optionsHtml = fs.readFileSync(path.join(outputDir, 'options.html'), 'utf8');
      const popupHtml = fs.readFileSync(path.join(outputDir, 'popup.html'), 'utf8');
      const popupJs = fs.readFileSync(path.join(outputDir, 'popup.js'), 'utf8');

      expect(manifest).toMatchObject({
        name: 'Acme',
        action: { default_title: 'Acme' },
      });
      expect(manifest.description).toContain('Acme');
      const optionsI18n = fs.readFileSync(path.join(outputDir, 'modules/options-i18n.js'), 'utf8');
      expect(optionsI18n).toContain('In Acme, open Settings');
      expect(optionsHtml).toContain('Acme 扩展设置');
      expect(optionsI18n).toContain('Acme Extension Settings');
      expect(optionsHtml).toContain('automaticConnection');
      expect(optionsHtml + optionsI18n).not.toMatch(/openclaw/i);
      expect(popupHtml).toContain('Acme Browser');
      expect(popupJs).toContain('Waiting for local Acme');
      expect(() => verifyChromeExtension(outputDir, { repoRoot })).not.toThrow();
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  test('keeps the extension version independent of the application release version', () => {
    const repoRoot = createFixture();
    try {
      const prepared = prepareChromeExtension({ repoRoot });
      const packagePath = path.join(repoRoot, 'package.json');
      const metadata = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
      const manifestPath = path.join(prepared.outputDir, 'manifest.json');
      const initialManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const versionsPath = path.join(prepared.outputDir, 'modules/connection-versions.js');
      expect(fs.readFileSync(versionsPath, 'utf8')).toContain(JSON.stringify(metadata.version));

      const nextVersion = `${metadata.version}.1`;
      fs.writeFileSync(packagePath, JSON.stringify({ ...metadata, version: nextVersion }));

      expect(() => verifyChromeExtension(prepared.outputDir, { repoRoot })).toThrow('modules/connection-versions.js');
      prepareChromeExtension({ repoRoot });
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      expect(manifest).toEqual(initialManifest);
      expect(manifest).toMatchObject({ version: '2.5.10' });
      expect(manifest).not.toHaveProperty('version_name');
      const versions = fs.readFileSync(versionsPath, 'utf8');
      expect(versions).toContain(JSON.stringify(nextVersion));
      expect(versions).not.toContain('__BUNDLED_DESKTOP_VERSION__');
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  test('rejects an output directory outside the managed build root', () => {
    const repoRoot = createFixture();

    try {
      expect(() =>
        prepareChromeExtension({
          repoRoot,
          outputDir: path.join(repoRoot, 'outside-chrome-extension'),
        }),
      ).toThrow('Chrome extension output must be inside');
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  test('rejects an extension with an incorrectly sized icon', () => {
    const repoRoot = createFixture();

    try {
      const { outputDir } = prepareChromeExtension({ repoRoot });
      fs.copyFileSync(
        path.join(outputDir, 'icons', 'icon16.png'),
        path.join(outputDir, 'icons', 'icon128.png'),
      );

      expect(() => verifyChromeExtension(outputDir, { repoRoot })).toThrow(
        'icon must be a 128x128 PNG',
      );
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  test.each([
    'THIRD_PARTY_NOTICES.txt',
    'modules/relay-auth-v2-crypto.js',
    'modules/tab-access-command-scope.js',
  ])('rejects a locked snapshot missing %s', relativePath => {
    const repoRoot = createFixture();

    try {
      const { outputDir } = prepareChromeExtension({ repoRoot });
      fs.rmSync(path.join(outputDir, relativePath));

      expect(() => verifyChromeExtension(outputDir, { repoRoot })).toThrow(
        'files do not match the composed locked snapshots',
      );
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  test('rejects a modified locked extension file', () => {
    const repoRoot = createFixture();

    try {
      const { outputDir } = prepareChromeExtension({ repoRoot });
      fs.appendFileSync(path.join(outputDir, 'options.js'), '\n// unexpected mutation\n', 'utf8');

      expect(() => verifyChromeExtension(outputDir, { repoRoot })).toThrow(
        'Chrome extension file checksum mismatch: options.js',
      );
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  test('rejects a modified OpenClaw baseline source file', () => {
    const repoRoot = createFixture();

    try {
      fs.appendFileSync(
        path.join(
          repoRoot,
          'plugins',
          'chrome-extensions',
          'chrome-assistant',
          'openclaw',
          'options.js',
        ),
        '\n// unexpected mutation\n',
        'utf8',
      );

      expect(() => prepareChromeExtension({ repoRoot })).toThrow(
        'Chrome extension OpenClaw baseline checksum mismatch: options.js',
      );
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  test('accepts product-owned conversation overlay changes without a duplicate checksum edit', () => {
    const repoRoot = createFixture();
    const marker = '// product overlay change';

    try {
      fs.appendFileSync(
        path.join(
          repoRoot,
          'plugins',
          'chrome-extensions',
          'chrome-assistant',
          'conversation-overlay',
          'sidepanel.js',
        ),
        `\n${marker}\n`,
        'utf8',
      );

      const { outputDir } = prepareChromeExtension({ repoRoot });
      expect(fs.readFileSync(path.join(outputDir, 'sidepanel.js'), 'utf8')).toContain(marker);
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});
