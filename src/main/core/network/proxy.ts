import type { ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { safeStorage, session } from 'electron';

import { ProxyChannel, type ProxyConfig, type ProxyScope, type ProxySettings, normalizeProxy } from '../../../shared/network/proxy.js';
import { type ProxyLookup, type ProxyRoute, applyApplicationProxy, proxyTarget } from '../../../node/network/proxy.js';
import { applyBrowserProxy } from '../../browser/browser.js';
import { applyPreviewImageProxy } from '../../ipc/app/file-preview-images.js';
import { withJsonFile } from '../../storage/replace-file.js';

export class ProxyLoadError extends Error {}

async function updateBrowserSessions(config: ProxyConfig, browserDirectory: string) {
  await applyBrowserProxy(config, browserDirectory);
  await applyPreviewImageProxy(config);
}

type Stored = Omit<ProxyConfig, 'password' | 'hasPassword'> & { encrypted?: string };

function describe({ mode, url, bypass, username }: Stored): ProxyConfig {
  return { mode, url, bypass, ...(username && { username, hasPassword: true }) };
}

function prefix(scope: ProxyScope, config: Stored) {
  return JSON.stringify([scope, config.url, config.username]);
}

function storedConfig(scope: ProxyScope, raw: unknown, previous?: Stored): Stored {
  const { mode, url, bypass, username, password } = normalizeProxy(scope, raw);
  const next: Stored = { mode, url, bypass };
  if (!username) return next;
  next.username = username;
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
    throw new Error('Secure storage unavailable');
  if (!previous) {
    // Only an on-disk record may supply ciphertext. Renderer-provided flags
    // and ciphertext never authorize reusing a password at a different origin.
    const { encrypted } = raw as Stored;
    if (password || typeof encrypted !== 'string' || !encrypted) throw new Error('Invalid stored proxy credentials');
    next.encrypted = encrypted;
  } else if (password) {
    next.encrypted = safeStorage.encryptString(prefix(scope, next) + password).toString('base64');
  } else if (previous.url === url && previous.username === username && previous.encrypted) {
    next.encrypted = previous.encrypted;
  } else throw new Error('A new proxy password is required');
  return next;
}

function unlock(scope: ProxyScope, config: Stored): ProxyConfig {
  const visible = describe(config);
  if (!config.encrypted) return visible;
  const expected = prefix(scope, config);
  const value = safeStorage.decryptString(Buffer.from(config.encrypted, 'base64'));
  if (!value.startsWith(expected) || value.length <= expected.length) throw new Error('Invalid proxy credential');
  return { ...visible, password: value.slice(expected.length) };
}

function authorization(config: Stored) {
  const { username, password } = unlock('application', config);
  return username ? 'Basic ' + Buffer.from(username + ':' + password).toString('base64') : undefined;
}

async function systemRoute(target: string): Promise<string> {
  const url = typeof target === 'string' && URL.parse(target);
  if (!url || proxyTarget(url) !== target)
    throw new Error('Invalid proxy lookup');
  // Separate from the embedded browser's user-selected proxy and cookies.
  const isolated = session.fromPartition('application-proxy');
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      isolated.resolveProxy(target),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('System proxy lookup timed out')), 10000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function loadProxySettings(workspace: string, browserDirectory: string) {
  const file = resolve(workspace, 'proxy.json');
  let settings: Record<ProxyScope, Stored>;
  try {
    const stored = JSON.parse(await readFile(file, 'utf8'));
    settings = {
      application: storedConfig('application', stored.application),
      browser: storedConfig('browser', stored.browser),
    };
  } catch (error) {
    // A damaged explicit proxy must not silently turn into a direct connection.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new ProxyLoadError(file, { cause: error });
    settings = {
      application: { mode: 'direct', url: '', bypass: '' },
      browser: { mode: 'system', url: '', bypass: '' },
    };
  }
  const visible = (): ProxySettings => ({
    application: describe(settings.application), browser: describe(settings.browser),
  });
  let token: string | undefined;
  try {
    token = authorization(settings.application);
    applyApplicationProxy(describe(settings.application), systemRoute, token);
    await updateBrowserSessions(unlock('browser', settings.browser), browserDirectory);
  } catch (error) {
    throw new ProxyLoadError(file, { cause: error });
  }

  return {
    application: () => JSON.stringify(describe(settings.application)),
    connectHost(child: ChildProcess) {
      const system = settings.application.mode === 'system';
      const credential = token;
      if (!system && !credential) return;
      function lookup(message: ProxyLookup) {
        if (!('proxyLookup' in message) || !Number.isSafeInteger(message.proxyLookup)) return;
        const respond = (route?: string) => {
          if (child.connected) child.send({ proxyRoute: message.proxyLookup, route } satisfies ProxyRoute, () => {});
        };
        if (system && message.target !== null) void systemRoute(message.target).then(respond, () => respond());
        else if (credential && message.target === null) {
          child.off('message', lookup);
          respond(credential);
        } else respond();
      }
      child.on('message', lookup);
    },
    connect(
      listen: (channel: string, handler: (scope: unknown, value: unknown) => unknown) => void,
      reconfigure: (change: () => Promise<boolean>) => Promise<unknown>,
    ) {
      listen(ProxyChannel, async (scope, value) => {
        if (scope === undefined && value === undefined) return visible();
        if (scope !== 'browser' && scope !== 'application') throw new Error('Invalid proxy scope');
        const update = () => withJsonFile(file, async save => {
          const before = settings[scope];
          const next = storedConfig(scope, value, before);
          if (JSON.stringify(next) === JSON.stringify(before)) return false;
          const committed = { ...settings, [scope]: next };
          const nextToken = scope === 'application' ? authorization(next) : undefined;
          try {
            if (scope === 'browser') await updateBrowserSessions(unlock(scope, next), browserDirectory);
            await save(committed);
          } catch (error) {
            if (scope === 'browser') await updateBrowserSessions(unlock(scope, before), browserDirectory);
            throw error;
          }
          settings = committed;
          if (scope === 'application') {
            token = nextToken;
            applyApplicationProxy(describe(next), systemRoute, token);
          }
          return true;
        });
        if (scope === 'application') await reconfigure(update);
        else await update();
        return visible();
      });
    },
  };
}
