import { randomUUID as makeRouteId } from 'node:crypto';

const pendingBrowserFetchRoutes = new Map();
const browserFetchConnectionErrors = new Set([
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function cancelBrowserFetchRoute(id) {
  if (!process.connected || typeof process.send !== 'function') return;
  try {
    process.send({ type: 'web-fetch-route:cancel', id }, () => {});
  } catch {
    // A disconnected parent already owns cleanup of its pending requests.
  }
}

function receiveBrowserFetchRoute(message) {
  if (message?.type !== 'web-fetch-route:result') return;
  pendingBrowserFetchRoutes.get(message.id)?.(null, message);
}

function rejectDisconnectedBrowserFetchRoutes() {
  for (const settle of pendingBrowserFetchRoutes.values()) {
    settle(new Error('Browser proxy connection to the application closed.'));
  }
}

function requestBrowserFetchRoute(message, signal) {
  signal.throwIfAborted();
  if (!process.connected || typeof process.send !== 'function') {
    throw new Error('Browser proxy connection to the application is unavailable.');
  }
  return new Promise((resolve, reject) => {
    const abort = () => settle(signal.reason);
    const settle = (error, result) => {
      if (pendingBrowserFetchRoutes.get(message.id) !== settle) return;
      pendingBrowserFetchRoutes.delete(message.id);
      signal.removeEventListener('abort', abort);
      if (!pendingBrowserFetchRoutes.size) {
        process.off('message', receiveBrowserFetchRoute);
        process.off('disconnect', rejectDisconnectedBrowserFetchRoutes);
      }
      if (error) reject(error);
      else resolve(result);
    };
    if (!pendingBrowserFetchRoutes.size) {
      process.on('message', receiveBrowserFetchRoute);
      process.on('disconnect', rejectDisconnectedBrowserFetchRoutes);
    }
    pendingBrowserFetchRoutes.set(message.id, settle);
    signal.addEventListener('abort', abort, { once: true });
    try {
      process.send(message, error => {
        if (error) settle(new Error('Could not contact the application browser proxy service.'));
      });
    } catch {
      settle(new Error('Could not contact the application browser proxy service.'));
    }
  });
}

function browserFetchHostError(code) {
  const message = {
    'route-changed': 'Browser proxy settings changed during web fetch. Run the request again to use the new settings.',
    'route-unavailable': 'The browser proxy route is unavailable. Check Settings → Browser → Browser Proxy.',
    'unsupported-proxy-route': 'The system selected a proxy protocol that web fetch does not support.',
    'relay-failed': 'Web fetch could not connect using the selected browser proxy route.',
    'invalid-request': 'The application rejected the web fetch proxy request.',
  }[code];
  return new Error(typeof message === 'string' ? message : 'The application could not complete the browser proxy request.');
}

function parseBrowserFetchRoutes(result) {
  if (typeof result.error === 'string') throw browserFetchHostError(result.error);
  if (!Number.isSafeInteger(result.generation) || result.generation < 0 ||
      typeof result.relay !== 'boolean' || !Array.isArray(result.routes) || !result.routes.length) {
    throw new Error('Invalid browser proxy route response.');
  }
  return result;
}

function browserFetchRelayResponse(response, maxBytes) {
  if (!response || !Number.isInteger(response.status) || typeof response.statusText !== 'string' ||
      !Array.isArray(response.headers) || typeof response.body !== 'string' ||
      response.body.length > Math.ceil((maxBytes + 1) / 3) * 4) {
    throw new Error('Invalid browser proxy relay response.');
  }
  const body = Buffer.from(response.body, 'base64');
  if (body.length > maxBytes + 1) {
    throw new Error('Invalid browser proxy relay body.');
  }
  return new Response([204, 205, 304].includes(response.status) ? null : body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function isBrowserFetchConnectionFailure(error) {
  // Refused/failed connection establishment is safe to try on the next PAC route.
  // Ambiguous errors such as ECONNRESET and body failures may follow a sent GET.
  for (let cause = error, depth = 0; cause && depth < 4; cause = cause.cause, depth += 1) {
    if (browserFetchConnectionErrors.has(cause.code)) return true;
    if (cause.code === 'UND_ERR_ABORTED' && /^Proxy response \(50[234]\) !== 200 when HTTP Tunneling$/.test(cause.message)) {
      return true;
    }
  }
  return false;
}

export function createBrowserWebFetchRoute(maxBytes) {
  if (process[Symbol.for('app.web-fetch-browser-proxy')] !== true) return undefined;
  return async (url, init, { initiate, prepareDirect, createProxyDispatcher, fetchPrepared }) => {
    const id = makeRouteId();
    const { signal } = init;
    try {
      const { generation, routes, relay } = parseBrowserFetchRoutes(
        await requestBrowserFetchRoute({ type: 'web-fetch-route:resolve', id, url }, signal),
      );
      for (const [routeIndex, route] of routes.entries()) {
        signal.throwIfAborted();
        if (route?.kind === 'unsupported') throw browserFetchHostError('unsupported-proxy-route');
        if (route?.kind !== 'direct' && (route?.kind !== 'proxy' || typeof route.url !== 'string')) {
          throw new Error('Invalid browser proxy endpoint.');
        }
        const hasNext = routeIndex + 1 < routes.length;
        let direct;
        if (route.kind === 'direct') {
          try {
            direct = await prepareDirect();
          } catch (error) {
            // Only a local DNS failure permits the next candidate. A relay
            // grant advances only after Main's own attempt at its current index.
            if (!relay && hasNext && !signal.aborted &&
                (error?.code === 'ENOTFOUND' || error?.code === 'EAI_AGAIN')) continue;
            throw error;
          }
        }
        if (relay) {
          const reply = await initiate(() => requestBrowserFetchRoute({
            type: 'web-fetch-route:request', id, url, generation, routeIndex,
            headers: Object.fromEntries(new Headers(init.headers)),
            ...(direct ? { addresses: direct.addresses } : {}),
            maxBytes,
          }, signal));
          if (typeof reply.error !== 'string') return browserFetchRelayResponse(reply.response, maxBytes);
          if (reply.retryable === true && hasNext) continue;
          throw browserFetchHostError(reply.error);
        }
        let started = false;
        try {
          return await initiate(() => {
            started = true;
            return fetchPrepared(direct?.createDispatcher ?? (() => createProxyDispatcher(route.url)));
          });
        } catch (error) {
          if (!started || !hasNext || signal.aborted || !isBrowserFetchConnectionFailure(error)) throw error;
        }
      }
    } finally {
      cancelBrowserFetchRoute(id);
    }
  };
}
