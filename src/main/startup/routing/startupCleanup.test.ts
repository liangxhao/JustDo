import fs from 'node:fs';

import ts from 'typescript';
import { afterEach, expect, test, vi } from 'vitest';

import { runApplicationCleanup, settleCleanupTasks } from '../../core/app/cleanupPhases';

// Execute the actual composition-root cleanup, without booting Electron or any service.
const source = ts.createSourceFile('main.ts', fs.readFileSync(new URL('../../application.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true);
const matches: ts.VariableDeclaration[] = [];
const visit = (node: ts.Node) => {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'runAppCleanup')
    matches.push(node);
  ts.forEachChild(node, visit);
};
visit(source);
if (matches.length !== 1) throw new Error('The Main cleanup owner must remain unique.');
const javascript = ts.transpileModule('const ' + matches[0].getText(source) + ';', {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
afterEach(() => vi.restoreAllMocks());

test.each([false, true, 'admission', 'integrations', 'plugins', 'development-assets', 'backup-cleanup', 'gateway'] as const)('Main attempts every retirement when shutdown failure is %s', async rejects => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const calls: string[] = [];
  const retired = new Error('Native child retirement remains unconfirmed');
  const closeStore = vi.fn(() => { calls.push('product-db'); });
  const context = {
    isStorageExecutionFrozen: () => false,
    startupHistoryAdmissionReady: true,
    storageDirectoryController: { stop: async () => { calls.push('backup-cleanup'); if (rejects === 'backup-cleanup') throw retired; } },
    startupEnginePreparationController: undefined,
    startupIntegrationPreparation: rejects === 'integrations' ? Promise.reject(retired) : undefined,
    runApplicationCleanup, settleCleanupTasks,
    startupCoordinator: { stop: () => { calls.push('startup-confirmation'); },
      settleProfileIsolation: async () => { calls.push('profile-isolation'); } },
    appServerIntegrationService: { stop: async () => { calls.push('app-server'); } },
    startupHistoryRuntime: { stop: async () => { calls.push('history'); } },
    startupDatabaseRuntime: { stop: async () => { calls.push('native'); if (rejects === true) throw retired; } },
    disposeComputerOverlay: undefined,
    openClawEngineManager: {
      beginApplicationShutdown: () => { calls.push('block-gateway'); if (rejects === 'admission') throw retired; },
      stopForApplicationShutdown: async () => { calls.push('stop-gateway'); if (rejects === 'gateway') throw retired; },
    },
    devSessionLifecycle: undefined, detachDevelopmentParent: undefined,
    store: { close: closeStore },
    appPlugins: {
      dispose: () => { calls.push('plugins'); if (rejects === 'plugins') throw retired; },
      settleShutdown: async () => { calls.push('plugin-writes'); },
    },
    stopAppDevelopmentAssets: async () => { calls.push('development-assets'); if (rejects === 'development-assets') throw retired; },
    builtinModelAuth: undefined, loginService: undefined,
    userActivityService: undefined,
    clearActiveBuiltinModelCredential: () => { calls.push('credentials'); },
    clearChromeExtensionAppServer: async () => {}, app: { getPath: () => '/unused-fixture' },
    chromeExtensionChatServer: undefined, waitForAppServerShutdown: async () => true,
    destroyTray: () => { calls.push('tray'); }, agentBridgeServer: undefined,
    getCronJobService: () => ({ stopPolling: () => { calls.push('scheduler'); } }),
    coworkEngineService: undefined,
    disposeMcpAppResourcePreviews: () => {},
    stopBrowserAuthenticationTransport: async () => {},
    browserAgentBridge: { stop: async () => { calls.push('browser-bridge'); } },
    browserControlGatewayBridge: { revoke: () => { calls.push('browser-routing'); } },
    dailyChromeBrowser: { dispose: async () => { calls.push('daily-chrome'); } },
    chromeExtensionRelay: { dispose: async () => { calls.push('chrome-relay'); } },
    outboundHeaderProxy: undefined,
    getStore: () => { throw new Error('Cleanup must never initialize a Store'); },
  };
  const owner = new Function(...Object.keys(context), javascript +
    '\nreturn { cleanup: runAppCleanup, admitted: () => startupHistoryAdmissionReady };')(...Object.values(context));
  if (rejects) await expect(owner.cleanup()).rejects.toThrow('did not confirm');
  else await expect(owner.cleanup()).resolves.toBeUndefined();
  expect(owner.admitted()).toBe(false);
  expect(calls[0]).toBe('block-gateway');
  expect(calls).toEqual(['block-gateway', 'startup-confirmation', 'app-server', 'history', 'native', 'profile-isolation', 'backup-cleanup', 'plugins', 'development-assets',
    'credentials', 'tray', 'scheduler', 'stop-gateway', ...(rejects === 'gateway' ? [] : ['plugin-writes']),
    'browser-routing', 'daily-chrome', 'chrome-relay', 'browser-bridge', ...(rejects ? [] : ['product-db'])]);
  expect(closeStore).toHaveBeenCalledTimes(rejects ? 0 : 1);
  if (rejects) expect(console.error).toHaveBeenCalledWith(
    expect.stringContaining('retirement remains unconfirmed'),
    rejects === 'gateway' ? 'Gateway' :
      rejects === 'plugins' || rejects === 'development-assets' || rejects === 'backup-cleanup' ? 'services' : 'startup',
    rejects === 'gateway' ? retired : expect.any(AggregateError),
  );
});
