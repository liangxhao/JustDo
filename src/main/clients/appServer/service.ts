import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { ExternalAccessStatus } from '../../../shared/app/external-access.js';
import { createAppServerBinding, type AppServerBackend, type AppServerBindingOptions } from './binding.js';
import { AppServerConnection } from './protocol/appServerConnection.js';
import { AppServerWebSocketServer } from './protocol/appServerWebSocketServer.js';
import { writeDocument } from '../../storage/replace-file.js';
import { openAppServerPipe } from '../local-app-server-pipe.js';

type Config = { port: number; token: string };

function validPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 0 && port <= 65535;
}

function sameSecret(expected: string, offered: string | null | undefined) {
  return typeof offered === 'string' && offered.length === expected.length && /^[0-9a-f]{64}$/.test(offered)
    && timingSafeEqual(Buffer.from(expected), Buffer.from(offered));
}

export function externalAccess(options: {
  backend: AppServerBackend;
  home: string;
  settings: string;
  launcher?: string;
  chromeOrigin: string;
  chromeBinding: Pick<AppServerBindingOptions,
    'chrome' | 'prepareChromeSend' | 'prepareChromeCreate' | 'extractChromeDocuments' | 'recentChromeWorkspaces'>;
  clientsChanged(count: number): void;
  warning(message: string): void;
}) {
  const file = resolve(options.settings, 'app-server.json');
  const chromeToken = randomBytes(32).toString('hex');
  let configured: Config | undefined;
  let general: AppServerWebSocketServer | undefined;
  let effectiveConfig: Config | undefined;
  let chrome: AppServerWebSocketServer | undefined;
  let pipe: Awaited<ReturnType<typeof openAppServerPipe>> | undefined;
  let stdioClients = 0;
  let webSocketClients = 0;
  let listenerClients = 0;
  let webSocketError: ExternalAccessStatus['webSocketError'];
  let changes = Promise.resolve();
  let closing = false;

  function reportClients() {
    options.clientsChanged(stdioClients + webSocketClients);
    if (!closing && !configured && effectiveConfig && !listenerClients && !webSocketClients) {
      const closingListener = changes.then(async () => {
        if (!configured && !listenerClients && !webSocketClients) await bindGeneral();
      });
      changes = closingListener.catch(() => {});
    }
  }
  const connection = (source: 'external' | 'chrome', send: (message: unknown) => void) =>
    new AppServerConnection(context => createAppServerBinding(options.backend, context, {
      source, home: options.home, ...(source === 'chrome' && options.chromeBinding),
    }), send);

  function discoverChrome() {
    if (!chrome?.running) return;
    return chrome.getUrl() + '?token=' + chromeToken;
  }

  function status(): ExternalAccessStatus {
    return {
      launcher: options.launcher && existsSync(options.launcher) ? options.launcher : undefined,
      bridgeReady: !!pipe, configuredPort: configured?.port, webSocketUrl: general?.running ? general.getUrl() : undefined,
      webSocketError,
      restartRequired: !!effectiveConfig && (configured?.port !== effectiveConfig.port || configured?.token !== effectiveConfig.token),
    };
  }

  async function start() {
    if (closing) return;
    try {
      const stored: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (!stored || typeof stored !== 'object' || !('port' in stored) || !validPort(stored.port) ||
          !('token' in stored) || typeof stored.token !== 'string' || !/^[0-9a-f]{64}$/.test(stored.token))
        throw new Error('Invalid app-server settings');
      await bindGeneral({ port: stored.port, token: stored.token });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        webSocketError = 'unavailable';
        options.warning('Could not load app-server settings');
      }
    }
    if (!closing) {
      pipe = await openAppServerPipe(options.settings, send => connection('external', send), (count, leases) => {
        stdioClients = count;
        listenerClients = leases;
        reportClients();
      }, openStandaloneWebSocket).catch(() => { options.warning('Could not start the app-server stdio bridge'); return undefined; });
    }
  }

  async function startChrome() {
    if (closing || chrome) return;
    chrome = new AppServerWebSocketServer({
      pathname: '/app-server',
      authorize: (request, url) => request.headers.origin === options.chromeOrigin &&
        [...url.searchParams].length === 1 && sameSecret(chromeToken, url.searchParams.get('token')),
      createConnection: send => connection('chrome', send),
      maxOutputFrameBytes: 32 * 1024 * 1024, maxPendingOutputBytes: 64 * 1024 * 1024,
    });
    try { await chrome.start(); }
    catch { chrome = undefined; options.warning('Could not start Chrome chat discovery'); }
  }

  async function bindGeneral(config?: Config, save = true) {
    await general?.stop();
    general = undefined;
    effectiveConfig = undefined;
    if (save) configured = config;
    webSocketError = undefined;
    if (closing || !config) return;
    const header = 'Bearer ' + config.token;
    general = new AppServerWebSocketServer({
      port: config.port,
      authorize: (request, url) => !request.headers.origin && !url.search &&
        request.headers.authorization?.length === header.length && request.headers.authorization.startsWith('Bearer ') &&
        sameSecret(config.token, request.headers.authorization.slice(7)),
      createConnection(send) {
        const rpc = connection('external', send);
        webSocketClients++;
        reportClients();
        let counted = true;
        return { receiveRaw: raw => rpc.receiveRaw(raw), close: async reason => {
          if (!counted) return;
          counted = false;
          try { await rpc.close(reason); }
          finally {
            webSocketClients--;
            reportClients();
          }
        } };
      },
    });
    try { await general.start(); effectiveConfig = config; }
    catch (error) {
      webSocketError = (error as NodeJS.ErrnoException)?.code === 'EADDRINUSE' ? 'port-in-use' : 'unavailable';
    }
  }

  function openStandaloneWebSocket(port: number) {
    const opening = changes.then(async () => {
      if (closing || !validPort(port)) throw new Error('Invalid local app-server port');
      if (!general?.running) await bindGeneral({ port, token: randomBytes(32).toString('hex') }, false);
      const view = currentWebSocket();
      if (!view || port !== 0 && Number(new URL(view.url).port) !== port)
        throw new Error('The local app-server listener is unavailable on that port');
      return view;
    });
    changes = opening.then(() => {}, () => {});
    return opening;
  }

  function configure(port: unknown) {
    if (port !== undefined && !validPort(port)) throw new Error('Invalid app-server port');
    const request = changes.then(async () => {
      if (closing) throw new Error('App-server is closing');
      const config = port === undefined ? undefined : { port, token: configured?.token ?? randomBytes(32).toString('hex') };
      if (config) await writeDocument(file, JSON.stringify(config));
      else {
        const { rm } = await import('node:fs/promises');
        await rm(file, { force: true });
      }
      if (config && general?.running) configured = config;
      else if (config?.port !== configured?.port || webSocketError || !config && general) await bindGeneral(config);
      return status();
    });
    changes = request.then(() => {}, () => {});
    return request;
  }

  function rotate() {
    const request = changes.then(async () => {
      if (closing || !configured) throw new Error('No saved app-server listener');
      const config = { ...configured, token: randomBytes(32).toString('hex') };
      await writeDocument(file, JSON.stringify(config));
      if (general?.running) configured = config;
      else await bindGeneral(config);
      return status();
    });
    changes = request.then(() => {}, () => {});
    return request;
  }

  function currentWebSocket() {
    if (!general?.running || !effectiveConfig) return;
    return { url: general.getUrl(), headers: { Authorization: 'Bearer ' + effectiveConfig.token } };
  }

  async function close() {
    closing = true;
    await changes;
    await Promise.allSettled([pipe?.close(), chrome?.stop(), general?.stop()]);
  }

  return { start, startChrome, discoverChrome, status, configure, rotate, currentWebSocket, close,
    hasClients: () => stdioClients > 0 || webSocketClients > 0 };
}
