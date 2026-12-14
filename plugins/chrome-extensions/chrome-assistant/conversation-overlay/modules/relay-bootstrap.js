import { APP_NOT_RUNNING_CODE, ensureAppServer } from './app-server-background.js';

const unavailablePairing = { v: 1, ok: false, code: 'pairing_unavailable' };
const retryableDiscoveryErrors = new Set([
  APP_NOT_RUNNING_CODE,
  'NATIVE_HOST_UNAVAILABLE',
  'NATIVE_HOST_TIMEOUT',
]);

function isLocalRelay(value, pathname) {
  try {
    const url = new URL(value);
    return url.protocol === 'ws:' && url.hostname === '127.0.0.1' &&
      url.pathname === pathname && !url.search;
  } catch {
    return false;
  }
}

export function isLocalGatewayRelay(value) {
  return isLocalRelay(value, '/browser/extension');
}

/** Match the existing host credential locally before adopting a replacement endpoint. */
export async function findLocalProductRelay(chromeApi, current, parsePairing, request = requestLocalBootstrap) {
  const nonce = crypto.randomUUID();
  const response = await request(chromeApi, { nonce });
  if (response?.ok !== true || response.nonce !== nonce) return undefined;
  const next = parsePairing(response.pairingString);
  if (!next || next.token !== current.token) return undefined;
  return isLocalRelay(next.relayUrl, '/extension') ? next : undefined;
}

// Transport only. The upstream controller owns coalescing, opt-out, custody
// checks and applying the validated native pairing result.
export async function requestLocalBootstrap(_chromeApi, request) {
  let localAppServerUrl;
  try {
    ({ localAppServerUrl } = await ensureAppServer('browser-bootstrap'));
  } catch (error) {
    return retryableDiscoveryErrors.has(error?.code)
      ? unavailablePairing
      : { v: 1, ok: false, code: 'manual_required' };
  }
  return new Promise(resolve => {
    const socket = new WebSocket(localAppServerUrl);
    const initId = `relay:init:${request.nonce}`;
    const pairId = `relay:pair:${request.nonce}`;
    let settled = false;
    const finish = response => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      resolve(response);
    };
    const unavailable = () => finish(unavailablePairing);
    const timer = setTimeout(unavailable, 30_000);
    socket.addEventListener('error', unavailable);
    socket.addEventListener('close', unavailable);
    socket.addEventListener('open', () => {
      if (settled) return;
      try {
        socket.send(
          JSON.stringify({
            id: initId,
            method: 'initialize',
            params: {
              clientInfo: {
                name: 'justdo-browser-bootstrap',
                version: chrome.runtime.getManifest().version,
              },
            },
          }),
        );
      } catch {
        unavailable();
      }
    });
    socket.addEventListener('message', event => {
      if (settled) return;
      let response;
      try {
        response = JSON.parse(String(event.data));
      } catch {
        unavailable();
        return;
      }
      if (!response || typeof response !== 'object' || Array.isArray(response)) {
        unavailable();
        return;
      }
      if (response.id !== initId && response.id !== pairId) return;
      if (response.error) {
        unavailable();
      } else if (response.id === initId) {
        try {
          socket.send(JSON.stringify({ method: 'initialized' }));
          socket.send(JSON.stringify({ id: pairId, method: 'chrome/extension/pair', params: {} }));
        } catch {
          unavailable();
        }
      } else if (typeof response.result?.pairingString === 'string') {
        finish({
          v: 1,
          ok: true,
          nonce: request.nonce,
          pairingString: response.result.pairingString,
        });
      } else {
        unavailable();
      }
    });
  });
}
