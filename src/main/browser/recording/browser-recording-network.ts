import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents } from 'electron';

import {
  type RecordingBody, type RecordingExchangeBodies, recordingNetworkBodyLimit as bodyLimit,
} from '../../../shared/browser/recording-network.js';
import { acquireBrowserDebugger } from '../agent/browser-debugger.js';
import {
  recordingBodyFormat, recordingBodyHeader, type RecordingBodyFormat, recordingNetworkBuffers,
  recordingRequestBody, recordingResponseBody,
} from './browser-recording-body.js';
import {
  type exchanges, networkAddress, networkFailure, protectedRecordingBodyRoute, recordingNetworkMethods,
} from './browser-evidence.js';

type JsonObject = Record<string, unknown>;
type Request = {
  started: number;
  method: string;
  address: string;
  url: string;
  step?: number;
  protected?: true;
  body: RecordingBody;
  responseFormat?: RecordingBodyFormat;
  responseProtected?: true;
  expectsExtraHeaders?: true;
  sawExtraHeaders?: true;
  decodedBytes: number;
  status: number;
};
type DebuggerLease = ReturnType<typeof acquireBrowserDebugger>;
type Observation = {
  web: WebContents;
  frame: Electron.WebFrameMain;
  page: URL;
  debugger: DebuggerLease;
  listener: Parameters<Electron.Debugger['on']>[1];
  frameId?: string;
  loaderId?: string;
  observingBodies?: true;
  requests: Map<string, Request>;
  reads: Set<Promise<void>>;
};

const maxPending = 64;
const maxBodyReads = 4;
const bodyDrainMs = 300;

/** An optional, passive CDP lane. It never derives body ownership from URL similarity or sends page requests. */
export function recordingNetwork(options: {
  current(): WebContents | undefined;
  accepting(): boolean;
  blocked(url: string): boolean;
  currentStep(): number | undefined;
  evidence: ReturnType<typeof exchanges>;
}) {
  let observation: Observation | undefined;
  const evidence = options.evidence;

  function current(owner: Observation) {
    return observation === owner && owner.debugger.active() && options.current() === owner.web &&
      owner.web.mainFrame === owner.frame && owner.web.getURL() === owner.page.href && !owner.web.isLoadingMainFrame();
  }

  function ownsBodyRoute(owner: Observation, url: URL) {
    if (url.origin !== owner.page.origin || url.username || url.password ||
        protectedRecordingBodyRoute(url) || options.blocked(url.href)) return false;
    if (!owner.observingBodies && !evidence.hasPendingApi()) owner.observingBodies = true;
    return owner.observingBodies === true;
  }

  function release() {
    const owner = observation;
    observation = undefined;
    if (!owner) return;
    owner.requests.clear();
    owner.debugger.session.removeListener('message', owner.listener);
    owner.debugger.release();
  }

  function readResponse(owner: Observation, id: number, requestId: string, format: RecordingBodyFormat) {
    if (owner.reads.size >= maxBodyReads || !current(owner)) return;
    const read = owner.debugger.session.sendCommand('Network.getResponseBody', { requestId }).then(result => {
      if (current(owner)) evidence.updateResponse(id, recordingResponseBody(result, format));
    }).catch(() => {}).finally(() => { owner.reads.delete(read); });
    owner.reads.add(read);
  }

  function finish(owner: Observation, requestId: string, request: Request, outcome: 'complete' | 'failed' | 'cancelled' | 'redirected',
    error?: string) {
    owner.requests.delete(requestId);
    const bodies: RecordingExchangeBodies = { request: request.body };
    if (request.protected || request.responseProtected) bodies.response = { state: 'protected' };
    else if (request.decodedBytes > bodyLimit) bodies.response = { state: 'too-large' };
    else if (outcome !== 'complete') bodies.response = { state: 'unavailable' };
    else if (request.status === 204 || request.method === 'HEAD') bodies.response = { state: 'empty' };
    else bodies.response = { state: request.responseFormat ? 'unavailable' : 'unsupported' };
    const id = evidence.append({
      method: request.method, status: request.status, step: request.step, address: request.address, resource: 'api',
      milliseconds: Math.max(0, Math.round(performance.now() - request.started)), outcome,
      ...(outcome === 'failed' && error && { failure: networkFailure(error) }),
    }, bodies);
    if (id !== undefined && request.responseFormat && bodies.response?.state === 'unavailable' && outcome === 'complete' &&
        (!request.expectsExtraHeaders || request.sawExtraHeaders))
      readResponse(owner, id, requestId, request.responseFormat);
  }

  function capture(owner: Observation, method: string, params: JsonObject) {
    const requestId = params.requestId;
    if (typeof requestId !== 'string' || !requestId || requestId.length > 100 || !owner.frameId || !current(owner)) return;
    const prior = owner.requests.get(requestId);
    if (method === 'Network.requestWillBeSent') {
      const redirect = params.redirectResponse as { status?: unknown } | undefined;
      // Chromium may reuse a request ID on redirects. Only metadata survives that boundary.
      if (prior) {
        prior.body = { state: 'unavailable' };
        if (redirect) {
          if (typeof redirect.status === 'number' && redirect.status >= 300 && redirect.status < 400) prior.status = redirect.status;
          finish(owner, requestId, prior, 'redirected');
        } else owner.requests.delete(requestId);
      }
      if (redirect || !options.accepting() || !evidence.available() || owner.requests.size >= maxPending ||
          (params.type !== 'XHR' && params.type !== 'Fetch') || params.frameId !== owner.frameId || params.loaderId !== owner.loaderId) return;
      const raw = params.request as JsonObject | undefined;
      const url = typeof raw?.url === 'string' && raw.url.length <= 8192 && URL.parse(raw.url);
      if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') ||
          typeof raw?.method !== 'string' || !recordingNetworkMethods.has(raw.method) || raw.method === 'OPTIONS' ||
          !ownsBodyRoute(owner, url)) return;
      owner.requests.set(requestId, {
        started: performance.now(), method: raw.method, address: networkAddress(url), url: url.href,
        step: options.currentStep(), body: recordingRequestBody(raw), decodedBytes: 0, status: 0,
      });
      return;
    }
    if (!prior) return;
    if (method === 'Network.responseReceivedExtraInfo') {
      // Chromium can expose the presence of cookie headers only on this event.
      // Observe names in this exact request, without retaining any header value.
      prior.sawExtraHeaders = true;
      if (recordingBodyHeader(params.headers, 'set-cookie') !== undefined ||
          recordingBodyHeader(params.headers, 'www-authenticate') !== undefined) prior.responseProtected = true;
    } else if (method === 'Network.responseReceived') {
      const response = params.response as JsonObject | undefined;
      if (params.loaderId !== owner.loaderId || typeof response?.url !== 'string' || URL.parse(response.url)?.href !== prior.url) {
        owner.requests.delete(requestId);
        return;
      }
      if (typeof response.status === 'number' && response.status >= 100 && response.status < 600)
        prior.status = response.status;
      if (prior.status === 401 || prior.status === 407) {
        prior.protected = true;
        prior.body = { state: 'protected' };
      }
      if (recordingBodyHeader(response.headers, 'set-cookie') !== undefined ||
          recordingBodyHeader(response.headers, 'www-authenticate') !== undefined) prior.responseProtected = true;
      if (params.hasExtraInfo === true) prior.expectsExtraHeaders = true;
      if (!prior.protected && !prior.responseProtected) {
        prior.responseFormat = recordingBodyFormat(recordingBodyHeader(response.headers, 'content-type') ?? response.mimeType);
        const size = Number(recordingBodyHeader(response.headers, 'content-length'));
        if (size > bodyLimit) prior.decodedBytes = size;
      }
    } else if (method === 'Network.dataReceived' && typeof params.dataLength === 'number' && params.dataLength >= 0) {
      prior.decodedBytes += params.dataLength;
    } else if (method === 'Network.loadingFinished') {
      if (typeof params.encodedDataLength === 'number' && params.encodedDataLength > bodyLimit + 16 * 1024)
        prior.decodedBytes = Math.max(prior.decodedBytes, bodyLimit + 1);
      finish(owner, requestId, prior, 'complete');
    } else if (method === 'Network.loadingFailed') {
      finish(owner, requestId, prior, params.canceled === true ? 'cancelled' : 'failed',
        typeof params.errorText === 'string' ? params.errorText : undefined);
    }
  }

  function observe(web: WebContents) {
    if (observation?.web === web && current(observation)) return;
    release();
    const page = URL.parse(web.getURL());
    if (!page || !['http:', 'https:'].includes(page.protocol) || options.blocked(page.href) || protectedRecordingBodyRoute(page)) return;
    let debuggerLease: DebuggerLease;
    try { debuggerLease = acquireBrowserDebugger(web); } catch { return; }
    const owner: Observation = {
      web, page, frame: web.mainFrame, debugger: debuggerLease, requests: new Map(), reads: new Set(),
      listener(_event, method, params, sessionId) {
        if (!sessionId && params && typeof params === 'object') {
          try { capture(owner, method, params); } catch { /* Malformed or retired observations do not produce evidence. */ }
        }
      },
    };
    observation = owner;
    return (async () => {
      const session = debuggerLease.session;
      await session.sendCommand('Network.enable', recordingNetworkBuffers);
      if (!current(owner)) return;
      const result = await session.sendCommand('Page.getFrameTree') as {
        frameTree?: { frame?: { id?: string; loaderId?: string } };
      };
      if (!current(owner)) return;
      const root = result.frameTree?.frame;
      if (!root?.id || !root.loaderId) throw new Error('Recording document unavailable');
      owner.frameId = root.id;
      owner.loaderId = root.loaderId;
      session.on('message', owner.listener);
      return true;
    })().catch(() => { if (observation === owner) release(); });
  }

  return {
    observe, release,
    handles(details: Electron.OnBeforeRequestListenerDetails) {
      const owner = observation;
      if (!owner?.frameId || details.resourceType !== 'xhr' || details.webContentsId !== owner.web.id ||
          details.frame !== owner.frame || !current(owner)) return false;
      const url = URL.parse(details.url);
      return !!url && ownsBodyRoute(owner, url);
    },
    async drain() {
      const owner = observation;
      if (owner?.reads.size)
        await Promise.race([Promise.allSettled([...owner.reads]), delay(bodyDrainMs, undefined, { ref: false })]);
    },
  };
}
