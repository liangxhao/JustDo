import crypto from 'crypto';
import http from 'http';
import https from 'https';
import type { LookupFunction } from 'net';
import { ProxyAgent } from 'proxy-agent';
import { Duplex, pipeline, Readable } from 'stream';
import { createBrotliDecompress, createGunzip, createInflate, createInflateRaw, createZstdDecompress } from 'zlib';

import {
  getOutboundHeaderPolicyConfig,
  getOutboundHeaderUserInfo,
} from './outboundHeaderPolicyConfig';
import {
  applyOutboundHeaders,
  resolveOutboundHeaderEntriesForRequest,
  resolveOutboundHeaderEntryValues,
  resolveOutboundHeaderProxyConfig,
} from './outboundHeaderProxy';
import { ResponseLimitError } from './responseLimitError';
import { getFixedProxyUrl, isSystemProxyEnabled, resolveSystemProxyUrl } from './systemProxy';
import { getProxiedTlsIdentityOptions } from './trustedCertificates';

const resolveConfiguredProxy = async (requestUrl: string): Promise<string | null> => {
  const fixedProxyUrl = getFixedProxyUrl();
  if (fixedProxyUrl) return fixedProxyUrl;
  if (!isSystemProxyEnabled()) return null;
  return resolveSystemProxyUrl(requestUrl);
};

const prepareProxy = (requestUrl: string, signal?: AbortSignal | null): Promise<string | null> => {
  if (!signal) return resolveConfiguredProxy(requestUrl);
  return new Promise((resolve, reject) => {
    const aborted = () => reject(new DOMException('Request was cancelled.', 'AbortError'));
    if (signal.aborted) { aborted(); return; }
    signal.addEventListener('abort', aborted, { once: true });
    void resolveConfiguredProxy(requestUrl).then(
      value => { signal.removeEventListener('abort', aborted); resolve(value); },
      error => { signal.removeEventListener('abort', aborted); reject(error); },
    );
  });
};

export const MainProcessOutboundHeaderSource = {
  ModelProbe: 'model-probe',
  SessionTitle: 'session-title',
  McpProbe: 'mcp-probe',
  WebFetch: 'web-fetch',
} as const;

export type MainProcessOutboundHeaderSource =
  (typeof MainProcessOutboundHeaderSource)[keyof typeof MainProcessOutboundHeaderSource];

/** Main-process fetch transport. It deliberately has no outbound-header policy. */
export const mainProcessFetch = async (
  requestUrl: string,
  init?: RequestInit,
  options?: { maxResponseBytes?: number; beforeDispatch?: () => void },
): Promise<Response> => {
  const proxyUrl = await prepareProxy(requestUrl, init?.signal);
  options?.beforeDispatch?.();
  if (!proxyUrl) return globalThis.fetch(requestUrl, init);

  const url = new URL(requestUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported proxy fetch protocol: ${url.protocol}`);
  }
  const body = init?.body;
  if (
    body !== undefined &&
    body !== null &&
    typeof body !== 'string' &&
    !ArrayBuffer.isView(body)
  ) {
    throw new Error('Proxy fetch only supports string and typed-array request bodies.');
  }

  const agent = new ProxyAgent({ getProxyForUrl: () => proxyUrl });
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise<Response>((resolve, reject) => {
    const request = transport.request(
      url,
      {
        method: init?.method || 'GET',
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        agent,
        signal: init?.signal ?? undefined,
      },
      response => {
        const chunks: Buffer[] = [];
        let responseBytes = 0;
        let settled = false;
        response.on('data', chunk => {
          if (settled) return;
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          responseBytes += buffer.length;
          if (options?.maxResponseBytes !== undefined && responseBytes > options.maxResponseBytes) {
            settled = true;
            response.destroy();
            reject(new ResponseLimitError(response.statusCode));
            return;
          }
          chunks.push(buffer);
        });
        response.once('error', error => {
          if (!settled) reject(error);
        });
        response.once('end', () => {
          if (settled) return;
          settled = true;
          const headers = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (Array.isArray(value)) value.forEach(item => headers.append(name, item));
            else if (value !== undefined) headers.set(name, value);
          }
          const status = response.statusCode || 500;
          resolve(
            new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), {
              status,
              statusText: response.statusMessage,
              headers,
            }),
          );
        });
      },
    );
    request.once('error', reject);
    request.once('close', () => agent.destroy());
    if (body !== undefined && body !== null) request.write(body);
    request.end();
  });
};

async function* decodeDeflate(source: AsyncIterable<Buffer>) {
  const iterator = source[Symbol.asyncIterator]();
  const first = await iterator.next();
  if (first.done) return;
  let initial = first.value;
  if (initial.length === 1) {
    const next = await iterator.next();
    if (!next.done) initial = Buffer.concat([initial, next.value]);
  }

  // Accept both zlib-wrapped and raw deflate, as browser fetch does.
  const [method, flags] = initial;
  const hasZlibHeader = initial.length >= 2 && (method & 0x0f) === 8 &&
    (method >> 4) <= 7 && ((method << 8) | flags) % 31 === 0;
  const decoder = hasZlibHeader ? createInflate() : createInflateRaw();
  const input = Readable.from((async function* () {
    yield initial;
    yield* { [Symbol.asyncIterator]: () => iterator };
  })());
  yield* input.compose(decoder);
}

const contentDecoders: ReadonlyMap<string, () => Duplex> = new Map<string, () => Duplex>([
  ['gzip', createGunzip],
  ['x-gzip', createGunzip],
  ['deflate', () => Duplex.from(decodeDeflate)],
  ['br', createBrotliDecompress],
  ['zstd', createZstdDecompress],
]);
const MAX_CONTENT_ENCODINGS = 5;

const decodeProxyResponse = (response: http.IncomingMessage, headers: Headers): Readable => {
  const encodings = (headers.get('content-encoding') ?? '').toLowerCase().split(',')
    .map(encoding => encoding.trim()).filter(encoding => encoding && encoding !== 'identity');
  if (encodings.length > MAX_CONTENT_ENCODINGS) {
    throw new Error('Proxy response has too many content encodings.');
  }
  const decoders = encodings.reverse().map(encoding => contentDecoders.get(encoding));
  if (!decoders.length || !decoders.every(factory => factory !== undefined)) return response;
  const streams = decoders.map(factory => factory());
  pipeline([response, ...streams], () => {});
  return streams[streams.length - 1];
};

export const mainProcessStreamingFetch = async (
  requestUrl: string,
  init?: RequestInit,
  route?: string | { lookup: LookupFunction },
): Promise<Response> => {
  const destination = route ?? await resolveConfiguredProxy(requestUrl);
  if (!destination) return globalThis.fetch(requestUrl, init);

  const url = new URL(requestUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported proxy fetch protocol: ${url.protocol}`);
  }
  const body = init?.body;
  const bodyLength = typeof body === 'string' ? Buffer.byteLength(body)
    : ArrayBuffer.isView(body) ? body.byteLength : undefined;
  if (body !== undefined && body !== null && bodyLength === undefined) {
    throw new Error('Proxy fetch only supports string and typed-array request bodies.');
  }

  const requestHeaders = new Headers(init?.headers);
  if (bodyLength !== undefined && !requestHeaders.has('content-length') &&
    !requestHeaders.has('transfer-encoding')) {
    requestHeaders.set('content-length', String(bodyLength));
  }
  const signal = init?.signal ?? undefined;
  const transport = url.protocol === 'https:' ? https : http;
  const agent = typeof destination === 'string'
    ? new ProxyAgent({ getProxyForUrl: () => destination, signal })
    : new transport.Agent({ lookup: destination.lookup });
  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const destroyAgent = (): void => agent.destroy();
    const request = transport.request(
      url,
      {
        method: init?.method || 'GET',
        headers: Object.fromEntries(requestHeaders.entries()),
        agent,
        signal,
        ...getProxiedTlsIdentityOptions(url),
      },
      response => {
        response.once('close', destroyAgent);
        const status = response.statusCode || 500;
        if (status < 200 || status > 599) {
          settled = true;
          response.destroy();
          reject(new Error('Invalid proxy response status.'));
          return;
        }
        if (init?.redirect === 'error' && response.headers.location !== undefined &&
          [301, 302, 303, 307, 308].includes(status)) {
          response.destroy();
          settled = true;
          reject(new Error('Redirect response is not allowed for this request.'));
          return;
        }

        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (Array.isArray(value)) value.forEach(item => headers.append(name, item));
          else if (value !== undefined) headers.set(name, value);
        }
        let responseBody: ReadableStream<Uint8Array> | null = null;
        if (init?.method?.toUpperCase() === 'HEAD' || [204, 205, 304].includes(status)) {
          response.destroy();
        } else {
          try {
            responseBody = Readable.toWeb(decodeProxyResponse(response, headers)) as ReadableStream<Uint8Array>;
          } catch (error) {
            settled = true;
            response.destroy();
            reject(error);
            return;
          }
        }
        settled = true;
        resolve(
          new Response(responseBody, {
            status,
            statusText: response.statusMessage,
            headers,
          }),
        );
      },
    );
    request.once('upgrade', (_response, socket) => {
      socket.destroy();
      destroyAgent();
      reject(new Error('Unexpected protocol upgrade in proxy response.'));
    });
    request.once('error', error => {
      destroyAgent();
      if (!settled) reject(error);
    });
    if (body !== undefined && body !== null) request.write(body);
    request.end();
  });
};

export const applyMainProcessOutboundHeaderPolicy = (
  requestUrl: string,
  requestHeaders: HeadersInit | undefined,
  source: MainProcessOutboundHeaderSource,
): Record<string, string> => {
  const headers = Object.fromEntries(new Headers(requestHeaders).entries());
  const policy = resolveOutboundHeaderProxyConfig(getOutboundHeaderPolicyConfig());
  const entries = resolveOutboundHeaderEntriesForRequest(policy, requestUrl);
  if (!entries) {
    return headers;
  }

  const values = resolveOutboundHeaderEntryValues(entries, getOutboundHeaderUserInfo());
  const injectedHeaderCount = applyOutboundHeaders(headers, values, headerName =>
    console.warn(
      `[MainProcessOutboundHeaderPolicy] source=${source} skipped unsafe outbound header value: ${headerName}`,
    ),
  );
  console.log(
    `[MainProcessOutboundHeaderPolicy] source=${source} outbound header policy matched requestId=${crypto.randomUUID()} origin=${new URL(requestUrl).origin} matched=true injectedHeaderCount=${injectedHeaderCount}`,
  );
  return headers;
};

/** Title-generation fetch with outbound-header policy support. */
export const mainProcessTitleFetch = async (
  requestUrl: string,
  init?: RequestInit,
): Promise<Response> => {
  const headers = applyMainProcessOutboundHeaderPolicy(
    requestUrl,
    init?.headers,
    MainProcessOutboundHeaderSource.SessionTitle,
  );
  return mainProcessFetch(requestUrl, { ...init, headers, redirect: 'error' });
};

/** MCP probe fetch with outbound-header policy support and streaming responses. */
export const mainProcessMcpProbeFetch = async (
  requestUrl: string | URL,
  init?: RequestInit,
): Promise<Response> => {
  const normalizedUrl = requestUrl.toString();
  const headers = applyMainProcessOutboundHeaderPolicy(
    normalizedUrl,
    init?.headers,
    MainProcessOutboundHeaderSource.McpProbe,
  );
  return mainProcessStreamingFetch(normalizedUrl, { ...init, headers, redirect: 'error' });
};
