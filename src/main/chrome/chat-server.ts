import { randomBytes } from 'node:crypto';

import { sameSecret } from '../clients/appServer/access-token.js';
import type { AppServerBackend, ChromeAppServerOptions } from '../clients/appServer/binding.js';
import { AppServerConnection } from '../clients/appServer/protocol/appServerConnection.js';
import { AppServerWebSocketServer } from '../clients/appServer/protocol/appServerWebSocketServer.js';
import { mainLog } from '../core/logging/logger.js';
import { createChromeAppServerBinding } from './chat-binding.js';

export function chromeChatServer({ origin, backend, binding }: {
  origin: string;
  backend: AppServerBackend;
  binding: ChromeAppServerOptions;
}) {
  const token = randomBytes(32).toString('hex');
  const transport = new AppServerWebSocketServer({
    pathname: '/app-server',
    authorize: (request, url) => request.headers.origin === origin &&
      [...url.searchParams].length === 1 && sameSecret(token, url.searchParams.get('token')),
    createConnection: send => new AppServerConnection(context =>
      createChromeAppServerBinding(backend, context, binding), send),
    maxOutputFrameBytes: 32 * 1024 * 1024, maxPendingOutputBytes: 64 * 1024 * 1024,
  });
  let closed = false;

  return {
    async start() {
      if (closed) return;
      try { await transport.start(); }
      catch { if (!closed) mainLog.warn('ChromeChat', 'Could not start Chrome chat discovery'); }
    },
    discover() {
      if (transport.running) return transport.getUrl() + '?token=' + token;
    },
    close() {
      closed = true;
      return transport.stop();
    },
  };
}
