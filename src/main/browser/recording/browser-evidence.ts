import type { WebContents } from 'electron';
import { demoLimit, type BrowserExchange } from '../../../shared/browser/browser.js';
import { type RecordingBody, type RecordingExchangeBodies,
  recordingNetworkTotalBodyLimit } from '../../../shared/browser/recording-network.js';
import { isSensitiveRecordingField } from '../../../shared/browser/recording-privacy.js';

// This fixed function returns a boolean from an isolated world. Field data stays there.
function safeViewport() {
  let budget = 15000;
  function safe(root: Document | ShadowRoot): boolean {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let element = walk.nextNode() as Element | null; element; element = walk.nextNode() as Element | null) {
      if (--budget < 0) return false;
      if (element.shadowRoot && !safe(element.shadowRoot)) return false;
      if (!element.matches('iframe, frame, embed, object, input, textarea, select, [contenteditable], [role="textbox"]')) continue;
      if (element instanceof HTMLInputElement && ['button', 'checkbox', 'radio', 'reset', 'submit'].includes(element.type)) continue;
      if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
          element.type !== 'password' && !element.matches(':autofill') && !element.value.length) continue;
      for (const rect of element.getClientRects()) {
        if (rect.width && rect.height && rect.left < innerWidth && rect.top < innerHeight && rect.right > 0 && rect.bottom > 0)
          return false;
      }
    }
    return true;
  }
  return safe(document);
}

export async function screenshot(web: WebContents, current: () => boolean,
  check = () => web.executeJavaScriptInIsolatedWorld(1003, [{ code: '(' + safeViewport.toString() + ')()' }], false)) {
  if (!await check() || !current()) return;
  let image = await web.capturePage();
  if (!current() || image.isEmpty() || !await check() || !current()) return;
  const { width, height } = image.getSize();
  const scale = Math.min(1, 1280 / Math.max(width, height));
  if (scale < 1) image = image.resize({ width: Math.round(width * scale), height: Math.round(height * scale) });
  const jpeg = image.toJPEG(82);
  if (jpeg.length && jpeg.length <= 1024 * 1024) return jpeg;
}

type NetworkTerminal = Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails |
  Electron.OnBeforeRedirectListenerDetails;

type Failure = 'dns' | 'tls' | 'timeout' | 'blocked' | 'connection' | 'other';
type Outcome = 'complete' | 'failed' | 'cancelled' | 'redirected';
type Resource = 'api' | 'document';

export const recordingNetworkMethods = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);
const pathCredentials = /(?:^|[-_.])(?:auth|authorization|login|log-in|sign-in|oauth2?|sso|token|secret|credentials?|password|passwd|sessions?|verification|otp|reset|payments?|cards?|invite|recovery|callback|pin)(?:$|[-_.])/i;
const individualResource = /^(?:account|customer|user|member|profile|email)s?$/i;
const routeSegment = /^[a-z][a-z._-]{0,31}$|^v\d{1,2}$/i;

export function networkAddress(url: URL) {
  const path = [];
  let redactNext = false;
  for (const part of url.pathname.split('/').filter(Boolean).slice(0, 12)) {
    try {
      const value = decodeURIComponent(part);
      if (pathCredentials.test(value)) { path.push('…'); break; }
      path.push(!redactNext && routeSegment.test(value) ? value : '…');
      redactNext = individualResource.test(value);
    } catch { path.push('…'); break; }
  }
  return url.origin + '/' + path.join('/');
}

export function networkFailure(error: string): Failure {
  if (/^net::ERR_(?:NAME_NOT_RESOLVED|DNS_[A-Z_]+)$/.test(error)) return 'dns';
  if (/^net::ERR_(?:SSL|CERT)_[A-Z_]+$/.test(error)) return 'tls';
  if (/^net::ERR_(?:CONNECTION_)?TIMED_OUT$/.test(error)) return 'timeout';
  if (/^net::ERR_BLOCKED_BY_[A-Z_]+$/.test(error)) return 'blocked';
  if (/^net::ERR_(?:CONNECTION_[A-Z_]+|INTERNET_DISCONNECTED)$/.test(error)) return 'connection';
  return 'other';
}

export function protectedRecordingBodyRoute(url: URL) {
  try {
    return url.pathname.split('/').some(part => {
      const decoded = decodeURIComponent(part);
      const separated = decoded.replace(/([a-z])([A-Z])/g, '$1-$2');
      return pathCredentials.test(separated) || individualResource.test(separated) || isSensitiveRecordingField(decoded);
    }) || [...url.searchParams.keys()].some(key => isSensitiveRecordingField(key) || /^(?:code|state|signature|key)$/i.test(key));
  } catch { return true; }
}

// Electron metadata remains available for document requests and while the
// optional body observer is unavailable. Both sources retain one row budget.
export function exchanges(current: () => WebContents | undefined, publish: () => void, next: () => number) {
  const pending = new Map<number, {
    start: number;
    web: WebContents;
    frame?: Electron.WebFrameMain;
    resource: Resource;
    method: string;
    address: string;
    crossOrigin: boolean;
    crossedNavigation?: true;
    step?: number;
  }>();
  const rows: BrowserExchange[] = [];
  const bodies = new Map<number, RecordingExchangeBodies>();
  let bodyBytes = 0;
  let site = 1;

  function retain(body: RecordingBody): RecordingBody {
    const size = body.state === 'saved' ? Buffer.byteLength(body.text) : 0;
    if (bodyBytes + size > recordingNetworkTotalBodyLimit) return { state: 'too-large' };
    bodyBytes += size;
    return body;
  }

  function append(row: Omit<BrowserExchange, 'id' | 'site' | 'bodies'>, evidence?: RecordingExchangeBodies) {
    if (rows.length >= demoLimit.requests) return;
    const id = next();
    const detail: RecordingExchangeBodies = {};
    for (const direction of ['request', 'response'] as const) {
      const body = evidence?.[direction];
      if (!body) continue;
      detail[direction] = retain(body);
    }
    if (evidence) bodies.set(id, detail);
    rows.push({
      ...row, id, site,
      ...(evidence && { bodies: { request: detail.request?.state, response: detail.response?.state } }),
    });
    publish();
    return id;
  }

  return {
    rows, append,
    available: () => rows.length < demoLimit.requests,
    body(id: unknown, direction: unknown): RecordingBody | undefined {
      if (typeof id === 'number' && (direction === 'request' || direction === 'response')) return bodies.get(id)?.[direction];
    },
    updateResponse(id: number, body: RecordingBody) {
      const evidence = bodies.get(id);
      if (!evidence || evidence.response?.state !== 'unavailable') return;
      const row = rows.find(row => row.id === id);
      if (!row?.bodies) return;
      evidence.response = retain(body);
      row.bodies.response = evidence.response.state;
      publish();
    },
    removeBody(id: number) {
      const evidence = bodies.get(id);
      if (!evidence) return;
      for (const body of Object.values(evidence)) if (body.state === 'saved') bodyBytes -= Buffer.byteLength(body.text);
      bodies.delete(id);
    },
    begin(details: Electron.OnBeforeRequestListenerDetails, step?: number) {
      pending.delete(details.id);
      if (rows.length + pending.size >= demoLimit.requests || !recordingNetworkMethods.has(details.method)) return;
      const web = current();
      if (!web || details.webContentsId !== web.id) return;
      const document = details.resourceType === 'mainFrame';
      if (document ? details.frame && details.frame !== web.mainFrame :
        details.resourceType !== 'xhr' || details.frame !== web.mainFrame || details.method === 'OPTIONS') return;
      const url = URL.parse(details.url);
      const source = URL.parse(web.getURL());
      if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password ||
          (!document && source?.protocol !== 'http:' && source?.protocol !== 'https:')) return;
      pending.set(details.id, {
        web, frame: document ? undefined : web.mainFrame, resource: document ? 'document' : 'api',
        start: performance.now(), method: details.method, address: networkAddress(url),
        crossOrigin: !!source && source.origin !== 'null' && url.origin !== source.origin, step,
      });
    },
    finish(details: NetworkTerminal) {
      const item = pending.get(details.id);
      pending.delete(details.id);
      const web = current();
      if (!item || !web || item.web !== web || web.id !== details.webContentsId ||
          (item.resource === 'api' ? details.resourceType !== 'xhr' || details.frame !== item.frame || web.mainFrame !== item.frame :
            details.resourceType !== 'mainFrame' || !!details.frame && details.frame !== web.mainFrame)) return;
      const status = 'statusCode' in details && details.statusCode >= 100 && details.statusCode < 600 ? details.statusCode : 0;
      const error = 'error' in details && typeof details.error === 'string' && details.error !== 'net::OK' ? details.error : '';
      const outcome: Outcome = 'redirectURL' in details ? 'redirected' : error === 'net::ERR_ABORTED' ? 'cancelled' :
        error ? 'failed' : 'complete';
      if (item.resource === 'document' && (item.method === 'GET' || item.method === 'HEAD') &&
          status < 400 && outcome !== 'failed') return;
      append({ method: item.method, status, step: item.step,
        milliseconds: Math.round(performance.now() - item.start), resource: item.resource,
        address: item.address, outcome, ...(item.crossOrigin && { crossOrigin: true as const }),
        ...(outcome === 'failed' && { failure: networkFailure(error) }) });
    },
    navigate(web: WebContents) {
      site++;
      for (const [id, item] of pending) {
        if (item.web !== web || item.resource !== 'document' || item.crossedNavigation) pending.delete(id);
        else item.crossedNavigation = true;
      }
    },
    hasPendingApi() {
      for (const item of pending.values()) if (item.resource === 'api') return true;
      return false;
    },
    reset() { pending.clear(); site++; },
    clear() { pending.clear(); rows.length = 0; bodies.clear(); bodyBytes = 0; site = 1; },
  };
}
