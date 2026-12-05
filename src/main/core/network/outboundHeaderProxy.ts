import crypto from 'crypto';
import { app } from 'electron';
import fs from 'fs';
import http from 'http';
import { Proxy } from 'http-mitm-proxy';
import https from 'https';
import { HttpsProxyAgent } from 'https-proxy-agent';
import net from 'net';
import path from 'path';
import { type Duplex, PassThrough } from 'stream';
import type { ConnectionOptions } from 'tls';
import type WebSocket from 'ws';

import { OutboundCookieRefreshStatus, type OutboundHeaderPolicyView } from '../../../shared/network/network';
import {
  getOutboundHeaderName,
  HTTP_HEADER_NAME_PATTERN,
  HTTP_HEADER_VALUE_PATTERN,
  mergeOutboundHeaderEntries,
  type OutboundHeaderEntry,
  parseOutboundHeaderObject,
} from '../../../shared/plugins/outboundHeaderPolicy';
import { buildGatewayNetworkEnvironment } from './gatewayNetworkEnvironment';
import { prepareOutboundHeaderCertificateStore } from './outboundHeaderCertificateStore';
import {
  collectOutboundHeaderSourceKeys,
  freezeOutboundHeaderPolicyGroup,
  getCachedOutboundHeaderUserInfo,
  getOutboundCookieRefreshStatus,
  getOutboundHeaderPolicyConfig,
  getOutboundHeaderUserInfo,
  getOutboundHeaderValuesRevision,
  type OutboundHeaderPolicyGroup,
  resolveOutboundHeaderUserInfoPath,
} from './outboundHeaderPolicyConfig';
import {
  excludeLoopbackOnlyNoProxyEntries,
  getFixedProxyUrl,
  getNoProxyConflictingEntries,
  getNoProxyEntries,
  isLoopbackProxyHostname,
  isSystemProxyEnabled,
  resolveSystemProxyUrl,
  shouldBypassProxyForUrl,
} from './systemProxy';
import { buildOutboundHeaderTrustedCaBundle, getProxiedTlsIdentityOptions } from './trustedCertificates';

const LOOPBACK_HOST = '127.0.0.1';
const CA_DIRECTORY_NAME = 'outbound-header-proxy';
const CA_CERTIFICATE_PATH = path.join('certs', 'ca.pem');
const LOCAL_PROXY_USERNAME = 'openclaw';

export type OutboundHeaderProxyConfig = {
  enabled: boolean;
  groups: readonly OutboundHeaderProxyGroup[];
  baseUrlWhitelist: readonly string[];
  headerNames: readonly string[];
};

export type OutboundHeaderProxyGroup = OutboundHeaderPolicyGroup;

export type OutboundHeaderProxyInfo = {
  proxyUrl: string;
  caCertificatePath: string;
  caBundlePath: string;
};

const normalizeBaseUrl = (value: string): string | null => {
  try {
    const url = new URL(value.trim());
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      isLoopbackProxyHostname(url.hostname)
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
};

const normalizeHeaderEntry = (entry: OutboundHeaderEntry): OutboundHeaderEntry | null => {
  if (typeof entry !== 'string') return parseOutboundHeaderObject(entry);
  const name = entry.trim();
  return HTTP_HEADER_NAME_PATTERN.test(name) ? name : null;
};

export const resolveOutboundHeaderProxyConfig = (
  policy: Pick<OutboundHeaderProxyConfig, 'enabled' | 'groups'> = getOutboundHeaderPolicyConfig(),
): OutboundHeaderProxyConfig => {
  const groups = policy.groups.map(group => ({
    headerNames: mergeOutboundHeaderEntries(group.headerNames.map(normalizeHeaderEntry).filter(entry => entry !== null)),
    baseUrlWhitelist: group.baseUrlWhitelist
      .map(normalizeBaseUrl)
      .filter((value): value is string => value !== null),
  }));
  return {
    enabled: policy.enabled,
    groups,
    headerNames: mergeOutboundHeaderEntries(groups.flatMap(group => group.headerNames)).map(getOutboundHeaderName),
    baseUrlWhitelist: Array.from(new Set(groups.flatMap(group => group.baseUrlWhitelist))),
  };
};

export const shouldInjectOutboundHeaders = (
  requestUrl: string,
  baseUrlWhitelist: readonly string[],
): boolean => {
  if (baseUrlWhitelist.length === 0) {
    return false;
  }

  try {
    const request = new URL(requestUrl);
    if (isLoopbackProxyHostname(request.hostname)) {
      return false;
    }
    return baseUrlWhitelist.some(baseUrl => {
      const base = new URL(baseUrl);
      const basePath = base.pathname.endsWith('/') ? base.pathname.slice(0, -1) : base.pathname;
      const pathMatches =
        basePath === '' ||
        request.pathname === basePath ||
        request.pathname.startsWith(`${basePath}/`);
      return (
        request.protocol === base.protocol &&
        request.hostname === base.hostname &&
        request.port === base.port &&
        pathMatches
      );
    });
  } catch {
    return false;
  }
};

export const resolveOutboundHeaderEntriesForRequest = (
  config: OutboundHeaderProxyConfig,
  requestUrl: string,
): readonly OutboundHeaderEntry[] | null => {
  if (!config.enabled) return null;
  const matchingGroups = config.groups.filter(group =>
    shouldInjectOutboundHeaders(requestUrl, group.baseUrlWhitelist),
  );
  return matchingGroups.length > 0
    ? mergeOutboundHeaderEntries(matchingGroups.flatMap(group => group.headerNames))
    : null;
};

const getOutboundHeaderSourceField = (entry: OutboundHeaderEntry): string | null => {
  if (typeof entry === 'string') return entry;
  return 'from' in entry ? entry.from : null;
};

function getRenewalValueStatus(
  entries: readonly OutboundHeaderEntry[],
  userInfo: Readonly<Record<string, string>>,
): 'not-configured' | 'missing' | 'empty' | 'unsafe' | 'injected' {
  if (!entries.some(entry => getOutboundHeaderSourceField(entry) === 'X-Cookie')) return 'not-configured';
  if (!Object.hasOwn(userInfo, 'X-Cookie')) return 'missing';
  const value = userInfo['X-Cookie'];
  if (value === '') return 'empty';
  return HTTP_HEADER_VALUE_PATTERN.test(value) ? 'injected' : 'unsafe';
}

export const resolveOutboundHeaderEntryValues = (
  entries: readonly OutboundHeaderEntry[],
  userInfo: Readonly<Record<string, string>>,
): Record<string, string> => {
  const values: [name: string, value: string][] = [];
  for (const entry of entries) {
    if (typeof entry !== 'string' && 'value' in entry) {
      values.push([entry.name, entry.value]);
      continue;
    }
    const sourceKey = getOutboundHeaderSourceField(entry);
    if (sourceKey !== null && Object.hasOwn(userInfo, sourceKey)) {
      values.push([getOutboundHeaderName(entry), userInfo[sourceKey]]);
    }
  }
  return Object.fromEntries(values);
};

export const isOutboundHeaderProxyActive = (config: OutboundHeaderProxyConfig): boolean =>
  config.enabled && config.baseUrlWhitelist.length > 0;

export const applyOutboundHeaders = (
  headers: Record<string, string | string[] | undefined>,
  headerValues: Readonly<Record<string, string>>,
  warnUnsafeValue: (headerName: string) => void = headerName =>
    console.warn(`[OutboundHeaderProxy] Skipped unsafe outbound header value: ${headerName}`),
): number => {
  let injectedHeaderCount = 0;
  for (const [headerName, value] of Object.entries(headerValues)) {
    if (!HTTP_HEADER_VALUE_PATTERN.test(value)) {
      warnUnsafeValue(headerName);
      continue;
    }
    const existingKey =
      Object.keys(headers).find(key => key.toLowerCase() === headerName.toLowerCase()) ||
      headerName;
    Object.defineProperty(headers, existingKey, { value, enumerable: true, configurable: true, writable: true });
    injectedHeaderCount += 1;
  }
  return injectedHeaderCount;
};

export const getOutboundHeaderPolicyView = (): OutboundHeaderPolicyView => {
  const policy = resolveOutboundHeaderProxyConfig();
  if (!policy.enabled) return { enabled: false, targets: [] };

  const userInfo = getCachedOutboundHeaderUserInfo() ?? {};
  const cookieRefreshStatus = getOutboundCookieRefreshStatus();
  const targets = new Set(policy.groups.filter(group => group.headerNames.length > 0)
    .flatMap(group => group.baseUrlWhitelist)
    .map(target => {
      const url = new URL(target);
      return `${url.origin}${url.pathname}`;
    }));

  return {
    enabled: true,
    targets: Array.from(targets, url => {
      const entries = resolveOutboundHeaderEntriesForRequest(policy, url) ?? [];
      const headers: Record<string, string> = {};
      applyOutboundHeaders(headers, resolveOutboundHeaderEntryValues(entries, userInfo), () => {});
      return {
        url,
        headers: entries.map(entry => {
          const name = getOutboundHeaderName(entry);
          const sourceField = getOutboundHeaderSourceField(entry);
          const value = Object.hasOwn(headers, name) ? headers[name] : null;
          return {
            name,
            sourceField,
            value,
            ...(sourceField === 'X-Cookie' && {
              cookieRefreshStatus: cookieRefreshStatus === OutboundCookieRefreshStatus.Confirmed && !value
                ? OutboundCookieRefreshStatus.Unconfirmed
                : cookieRefreshStatus,
            }),
          };
        }),
      };
    }),
  };
};

export const isIgnorableProxyClientError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const code = 'code' in error ? String(error.code).toUpperCase() : '';
  if (['ECONNRESET', 'ECONNABORTED', 'EPIPE'].includes(code)) {
    return true;
  }

  const message = error instanceof Error ? error.message : String(error);
  return /\b(?:socket hang up|connection reset|connection aborted|broken pipe)\b/i.test(message);
};

const MITM_DISCONNECT_ERROR_KINDS = new Set([
  'SERVER_TO_PROXY_RESPONSE_ERROR',
  'PROXY_TO_SERVER_REQUEST_ERROR',
  'CLIENT_TO_PROXY_REQUEST_ERROR',
  'CLIENT_TO_PROXY_SOCKET',
  'HTTPS_CLIENT_ERROR',
  'PROXY_TO_CLIENT_RESPONSE_ERROR',
]);

type MitmErrorHandler = (context: unknown, error: Error, kind: string) => void;
type MitmProxyWithInternalErrorHook = Proxy & {
  _onError?: (kind: string, context: unknown, error: Error) => void;
  _onSocketError?: (socketDescription: string, error: NodeJS.ErrnoException) => void;
  onErrorHandlers?: MitmErrorHandler[];
};

type MitmContextWithErrorHandlers = {
  onErrorHandlers?: MitmErrorHandler[];
};

type ProxyRequestContext = {
  isSSL?: boolean;
  connectRequest?: http.IncomingMessage;
  clientToProxyRequest: {
    headers: Record<string, string | string[] | undefined>;
  };
  proxyToServerRequestOptions?: {
    host?: string;
    port?: string | number;
    path?: string;
    headers?: Record<string, string | string[] | undefined>;
    agent?: unknown;
    checkServerIdentity?: ConnectionOptions['checkServerIdentity'];
  };
};

const DEFAULT_HTTP_PORT = 80;
const DEFAULT_HTTPS_PORT = 443;
const UPSTREAM_CONNECT_TIMEOUT_MS = 30_000;

export const shouldSuppressMitmProxyErrorLog = (
  errorKind: string | undefined,
  error: unknown,
): boolean =>
  typeof errorKind === 'string' &&
  MITM_DISCONNECT_ERROR_KINDS.has(errorKind) &&
  isIgnorableProxyClientError(error);

export const suppressNoisyMitmDisconnectLogs = (proxy: Proxy): void => {
  const mitmProxy = proxy as MitmProxyWithInternalErrorHook;
  const originalOnError = mitmProxy._onError?.bind(proxy);
  const originalOnSocketError = mitmProxy._onSocketError?.bind(proxy);

  if (originalOnSocketError) {
    mitmProxy._onSocketError = (socketDescription, error) => {
      if (isIgnorableProxyClientError(error)) {
        return;
      }
      originalOnSocketError(socketDescription, error);
    };
  }

  if (!originalOnError) {
    return;
  }

  mitmProxy._onError = (kind, context, error) => {
    if (!shouldSuppressMitmProxyErrorLog(kind, error)) {
      originalOnError(kind, context, error);
      return;
    }

    for (const handler of mitmProxy.onErrorHandlers || []) {
      handler(context, error, kind);
    }
    for (const handler of (context as MitmContextWithErrorHandlers | null)?.onErrorHandlers || []) {
      handler(context, error, kind);
    }
  };
};

const isMitmSocketResetDebugMessage = (args: readonly unknown[]): boolean =>
  typeof args[0] === 'string' && /^Got ECONNRESET on [A-Z_]+, ignoring\.$/.test(args[0]);

const isMitmSocketErrorHeader = (args: readonly unknown[]): boolean =>
  args.length === 1 && args[0] === 'Socket error:';

let mitmConsoleFilterRefCount = 0;
let originalConsoleDebug: typeof console.debug | null = null;
let originalConsoleError: typeof console.error | null = null;
let pendingMitmSocketErrorHeader: Parameters<typeof console.error> | null = null;

const flushPendingMitmSocketErrorHeader = (): void => {
  if (!pendingMitmSocketErrorHeader || !originalConsoleError) {
    return;
  }
  originalConsoleError(...pendingMitmSocketErrorHeader);
  pendingMitmSocketErrorHeader = null;
};

export const installNoisyMitmConsoleFilter = (): void => {
  mitmConsoleFilterRefCount += 1;
  if (mitmConsoleFilterRefCount > 1) {
    return;
  }

  originalConsoleDebug = console.debug.bind(console);
  originalConsoleError = console.error.bind(console);

  console.debug = (...args: Parameters<typeof console.debug>) => {
    if (isMitmSocketResetDebugMessage(args)) {
      return;
    }
    originalConsoleDebug?.(...args);
  };

  console.error = (...args: Parameters<typeof console.error>) => {
    if (pendingMitmSocketErrorHeader) {
      if (args.length === 1 && isIgnorableProxyClientError(args[0])) {
        pendingMitmSocketErrorHeader = null;
        return;
      }
      flushPendingMitmSocketErrorHeader();
    }

    if (isMitmSocketErrorHeader(args)) {
      pendingMitmSocketErrorHeader = args;
      return;
    }

    originalConsoleError?.(...args);
  };
};

export const uninstallNoisyMitmConsoleFilter = (): void => {
  if (mitmConsoleFilterRefCount === 0) {
    return;
  }

  mitmConsoleFilterRefCount -= 1;
  if (mitmConsoleFilterRefCount > 0) {
    return;
  }

  flushPendingMitmSocketErrorHeader();
  if (originalConsoleDebug) {
    console.debug = originalConsoleDebug;
  }
  if (originalConsoleError) {
    console.error = originalConsoleError;
  }
  originalConsoleDebug = null;
  originalConsoleError = null;
};

const getDefaultPort = (protocol: string): number =>
  protocol === 'https:' ? DEFAULT_HTTPS_PORT : DEFAULT_HTTP_PORT;

const toOriginFormPath = (requestUrl: string): string => {
  try {
    const url = new URL(requestUrl);
    return `${url.pathname}${url.search}`;
  } catch {
    return requestUrl;
  }
};

const resolveConfiguredUpstreamProxy = async (requestUrl: string): Promise<string | null> => {
  const fixedProxyUrl = getFixedProxyUrl();
  if (fixedProxyUrl) {
    return fixedProxyUrl;
  }

  if (!isSystemProxyEnabled()) {
    return null;
  }

  return resolveSystemProxyUrl(requestUrl);
};

const setProxyAuthorizationHeader = (
  proxyUrl: URL,
  headers: Record<string, string | string[] | undefined>,
): void => {
  if (!proxyUrl.username && !proxyUrl.password) {
    return;
  }

  const auth = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
  headers['Proxy-Authorization'] = `Basic ${Buffer.from(auth).toString('base64')}`;
};

const applyUpstreamProxyForRequest = async (
  context: ProxyRequestContext,
  requestUrl: string,
  resolveUpstreamProxy: (targetUrl: string) => Promise<string | null>,
): Promise<void> => {
  const upstreamProxyUrl = await resolveUpstreamProxy(requestUrl);
  if (!upstreamProxyUrl || !context.proxyToServerRequestOptions) {
    return;
  }

  const proxyUrl = new URL(upstreamProxyUrl);
  const proxyProtocol = proxyUrl.protocol;

  if (context.isSSL) {
    if (proxyProtocol !== 'http:' && proxyProtocol !== 'https:') {
      throw new Error(`Unsupported upstream proxy for HTTPS: ${proxyProtocol}`);
    }
    Object.assign(context.proxyToServerRequestOptions, getProxiedTlsIdentityOptions(new URL(requestUrl)));
    context.proxyToServerRequestOptions.agent = new HttpsProxyAgent(upstreamProxyUrl);
    return;
  }

  if (proxyProtocol === 'https:') {
    context.proxyToServerRequestOptions.agent = new HttpsProxyAgent(upstreamProxyUrl);
    context.proxyToServerRequestOptions.path = toOriginFormPath(requestUrl);
    return;
  }

  if (proxyProtocol !== 'http:') {
    throw new Error(`Unsupported upstream proxy for HTTP: ${proxyProtocol}`);
  }

  const headers = context.proxyToServerRequestOptions.headers ?? {};
  context.proxyToServerRequestOptions.headers = headers;
  context.proxyToServerRequestOptions.host = proxyUrl.hostname;
  context.proxyToServerRequestOptions.port = proxyUrl.port || getDefaultPort(proxyProtocol);
  context.proxyToServerRequestOptions.path = requestUrl;
  setProxyAuthorizationHeader(proxyUrl, headers);
  headers['Proxy-Connection'] = 'close';
};

type ConnectAuthority = { hostname: string; port: number };

const parseConnectAuthority = (authority: string | undefined): ConnectAuthority | null => {
  if (!authority) return null;
  try {
    const parsed = new URL(`https://${authority}`);
    const port = parsed.port ? Number(parsed.port) : DEFAULT_HTTPS_PORT;
    if (!parsed.hostname || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { hostname: parsed.hostname, port };
  } catch {
    return null;
  }
};

const isConnectInterceptionCandidate = (
  authority: ConnectAuthority,
  protocol: 'http:' | 'https:',
  config: OutboundHeaderProxyConfig,
): boolean =>
  config.baseUrlWhitelist.some(value => {
    const url = new URL(value);
    return (
      url.protocol === protocol &&
      url.hostname.toLowerCase() === authority.hostname.toLowerCase() &&
      Number(url.port || getDefaultPort(url.protocol)) === authority.port
    );
  });

const detectConnectProtocol = (data: Buffer): 'http:' | 'https:' =>
  data[0] === 0x16 || data[0] === 0x80 || data[0] === 0x00 ? 'https:' : 'http:';

const writeConnectionEstablished = (socket: Duplex): void => {
  socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
};

const doesConnectAuthorityMatchRequest = (
  context: ProxyRequestContext,
  requestUrl: string,
): boolean => {
  if (!context.connectRequest) return !context.isSSL;
  const authority = parseConnectAuthority(context.connectRequest?.url);
  if (!authority) return false;
  try {
    const request = new URL(requestUrl);
    return (
      request.hostname.toLowerCase() === authority.hostname.toLowerCase() &&
      Number(request.port || getDefaultPort(request.protocol)) === authority.port
    );
  } catch {
    return false;
  }
};

const doesForwardTargetMatchRequest = (
  context: ProxyRequestContext,
  requestUrl: string,
): boolean => {
  const options = context.proxyToServerRequestOptions;
  if (!options?.host) return false;
  try {
    const request = new URL(requestUrl);
    const targetHost = String(options.host)
      .replace(/^\[|\]$/g, '')
      .toLowerCase();
    const targetPort = Number(options.port || getDefaultPort(request.protocol));
    return (
      request.hostname.replace(/^\[|\]$/g, '').toLowerCase() === targetHost &&
      Number(request.port || getDefaultPort(request.protocol)) === targetPort
    );
  } catch {
    return false;
  }
};

const safeEqual = (actual: string, expected: string): boolean => {
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return (
    actualBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(actualBuffer, expectedBuffer)
  );
};

const consumeLocalProxyAuthorization = (
  headers: http.IncomingHttpHeaders,
  capability: string,
): boolean => {
  const raw = headers['proxy-authorization'];
  delete headers['proxy-authorization'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value?.startsWith('Basic ')) return false;
  try {
    const decoded = Buffer.from(value.slice(6), 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    return (
      separator >= 0 &&
      safeEqual(decoded.slice(0, separator), LOCAL_PROXY_USERNAME) &&
      safeEqual(decoded.slice(separator + 1), capability)
    );
  } catch {
    return false;
  }
};

const writeProxyAuthenticationRequired = (socket: Duplex): void => {
  socket.end(
    'HTTP/1.1 407 Proxy Authentication Required\r\n' +
      'Proxy-Authenticate: Basic realm="OpenClaw Gateway"\r\n' +
      'Connection: close\r\n\r\n',
  );
};

const connectRawTunnel = async (
  clientSocket: Duplex,
  head: Buffer,
  authority: ConnectAuthority,
  upstreamProxyUrl: string | null,
  connectionEstablished = false,
): Promise<void> => {
  if (clientSocket.destroyed) return;
  // Read while dialing so a cancelled client can close the pending handshake.
  // The stream applies backpressure until those bytes can be forwarded.
  const pendingInput = new PassThrough();
  clientSocket.pipe(pendingInput);
  const clearPendingInput = (): void => {
    clientSocket.unpipe(pendingInput);
    pendingInput.destroy();
  };
  const watchClientDisconnect = (cancel: () => void): (() => void) => {
    const disconnect = () => {
      unwatch();
      clearPendingInput();
      cancel();
      clientSocket.destroy();
    };
    const unwatch = () => {
      clientSocket.off('close', disconnect);
    };
    // A write half-close can precede a valid response through the tunnel.
    clientSocket.once('close', disconnect);
    return unwatch;
  };
  const attach = (upstreamSocket: Duplex): void => {
    if (clientSocket.destroyed) {
      clearPendingInput();
      upstreamSocket.destroy();
      return;
    }
    if (!connectionEstablished) writeConnectionEstablished(clientSocket);
    if (head.length > 0) upstreamSocket.write(head);
    pendingInput.pipe(upstreamSocket);
    upstreamSocket.pipe(clientSocket);
    clientSocket.once('error', () => upstreamSocket.destroy());
    upstreamSocket.once('error', () => clientSocket.destroy());
    clientSocket.once('close', () => {
      clearPendingInput();
      upstreamSocket.destroy();
    });
    upstreamSocket.once('close', () => clientSocket.destroy());
  };

  if (!upstreamProxyUrl) {
    await new Promise<void>((resolve, reject) => {
      const socket = net.connect(authority.port, authority.hostname.replace(/^\[|\]$/g, ''));
      const unwatch = watchClientDisconnect(() => { socket.destroy(); resolve(); });
      socket.setTimeout(UPSTREAM_CONNECT_TIMEOUT_MS, () =>
        socket.destroy(new Error('Direct CONNECT target timed out.')),
      );
      socket.once('connect', () => {
        unwatch();
        socket.setTimeout(0);
        attach(socket);
        resolve();
      });
      socket.once('error', reject);
    });
    return;
  }

  const proxyUrl = new URL(upstreamProxyUrl);
  if (proxyUrl.protocol !== 'http:' && proxyUrl.protocol !== 'https:') {
    throw new Error(`Unsupported upstream CONNECT proxy protocol: ${proxyUrl.protocol}`);
  }
  await new Promise<void>((resolve, reject) => {
    const headers: Record<string, string> = {
      Host: `${authority.hostname}:${authority.port}`,
    };
    setProxyAuthorizationHeader(proxyUrl, headers);
    const request = (proxyUrl.protocol === 'https:' ? https : http).request({
      protocol: proxyUrl.protocol,
      hostname: proxyUrl.hostname,
      port: proxyUrl.port || getDefaultPort(proxyUrl.protocol),
      agent: false,
      method: 'CONNECT',
      path: `${authority.hostname}:${authority.port}`,
      headers,
    });
    const unwatch = watchClientDisconnect(() => { request.destroy(); resolve(); });
    request.once('connect', (response, socket, responseHead) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Upstream proxy CONNECT returned ${response.statusCode || 0}`));
        return;
      }
      unwatch();
      attach(socket);
      if (responseHead.length > 0) clientSocket.write(responseHead);
      resolve();
    });
    request.once('error', reject);
    request.setTimeout(UPSTREAM_CONNECT_TIMEOUT_MS, () =>
      request.destroy(new Error('Upstream proxy CONNECT timed out.')),
    );
    request.end();
  });
};

export class OutboundHeaderProxy {
  private proxy: Proxy | null = null;
  private info: OutboundHeaderProxyInfo | null = null;
  private bypassEntries: readonly string[] = [];
  private capability: string | null = null;
  private activePolicy: OutboundHeaderProxyConfig | null = null;
  private activeHeaderValues: Readonly<Record<string, string>> = Object.freeze({});
  private upstreamProxyBypassEnv: NodeJS.ProcessEnv = {};
  private readonly authenticatedConnectCapabilities = new WeakMap<http.IncomingMessage, string>();
  private readonly authenticatedConnectSockets = new Set<Duplex>();
  private readonly rawConnectTargets = new Map<
    Duplex,
    { authority: ConnectAuthority; protocol: 'http:' | 'https:' }
  >();
  private readonly configuredPolicy: OutboundHeaderProxyConfig | null;
  private readonly resolveUpstreamProxy: (targetUrl: string) => Promise<string | null>;
  private readonly userInfoPath: string;
  private readonly caDirectory: string | null;

  constructor(
    config?: Pick<OutboundHeaderProxyConfig, 'enabled' | 'groups'>,
    resolveUpstreamProxy: (
      targetUrl: string,
    ) => Promise<string | null> = resolveConfiguredUpstreamProxy,
    userInfoPath = resolveOutboundHeaderUserInfoPath(),
    caDirectory: string | null = null,
    private readonly getLoopbackLanguageModelBaseUrls?: () => readonly string[],
  ) {
    this.configuredPolicy = config ? resolveOutboundHeaderProxyConfig(config) : null;
    this.resolveUpstreamProxy = resolveUpstreamProxy;
    this.userInfoPath = userInfoPath;
    this.caDirectory = caDirectory;
  }

  private getActiveRequestPolicy(): OutboundHeaderProxyConfig | null {
    if (!this.activePolicy) {
      return null;
    }
    return this.configuredPolicy
      ? this.activePolicy
      : resolveOutboundHeaderProxyConfig();
  }

  private isOwnListener(hostname: string, port: number): boolean {
    if (port !== this.proxy?.httpPort) return false;
    const host = hostname.toLowerCase().replace(/\.$/, '');
    return host === LOOPBACK_HOST || host === '0.0.0.0' || host === '[::ffff:7f00:1]' ||
      host === 'localhost' || host.endsWith('.localhost');
  }

  private async resolveGatewayUpstreamProxy(targetUrl: string): Promise<string | null> {
    const target = new URL(targetUrl);
    if (this.isOwnListener(target.hostname, Number(target.port || getDefaultPort(target.protocol)))) {
      throw new Error('Outbound proxy cannot forward to its own listener.');
    }
    const fixedProxyUrl = getFixedProxyUrl();
    const bypassEntries = this.getUpstreamProxyBypassEntries(this.getActiveRequestPolicy());
    let upstreamProxyUrl: string | null = null;
    if (fixedProxyUrl && this.getLoopbackLanguageModelBaseUrls && isLoopbackProxyHostname(target.hostname)) {
      if (!shouldBypassProxyForUrl(this.bypassEntries, targetUrl) &&
        !shouldBypassProxyForUrl(excludeLoopbackOnlyNoProxyEntries(bypassEntries), targetUrl) &&
        this.getLoopbackLanguageModelBaseUrls().some(baseUrl => URL.parse(baseUrl)?.origin === target.origin)) {
        upstreamProxyUrl = fixedProxyUrl;
      }
    } else if (!shouldBypassProxyForUrl(bypassEntries, targetUrl)) {
      // A request needing Header injection can reach the first hop despite NO_PROXY.
      upstreamProxyUrl = await this.resolveUpstreamProxy(targetUrl);
    }
    if (upstreamProxyUrl) {
      const upstream = new URL(upstreamProxyUrl);
      if (this.isOwnListener(upstream.hostname, Number(upstream.port || getDefaultPort(upstream.protocol)))) {
        throw new Error('Outbound proxy cannot use its own listener as upstream.');
      }
    }
    return upstreamProxyUrl;
  }

  setProxyBypassEntries(entries: readonly string[]): void {
    this.bypassEntries = Object.freeze([...entries]);
  }

  async start({ headerPolicyOnly = false } = {}): Promise<OutboundHeaderProxyInfo | null> {
    const config = this.configuredPolicy ?? resolveOutboundHeaderProxyConfig();
    if (!isOutboundHeaderProxyActive(config) && (headerPolicyOnly || !this.isLoopbackModelRoutingEnabled())) {
      this.stop();
      return null;
    }
    if (this.info) {
      return this.info;
    }

    const userDataDirectory = this.caDirectory
      ? path.dirname(this.caDirectory)
      : app.getPath('userData');
    const caDirectory = this.caDirectory ?? path.join(userDataDirectory, CA_DIRECTORY_NAME);
    const certificateResetReason = prepareOutboundHeaderCertificateStore(caDirectory);
    if (certificateResetReason) {
      console.warn(
        `[OutboundHeaderProxy] Reset generated certificate store: reason=${certificateResetReason}`,
      );
    }
    fs.mkdirSync(caDirectory, { recursive: true });

    this.activePolicy = Object.freeze({
      ...config,
      groups: Object.freeze(config.groups.map(freezeOutboundHeaderPolicyGroup)),
      baseUrlWhitelist: Object.freeze([...config.baseUrlWhitelist]),
      headerNames: Object.freeze([...config.headerNames]),
    });
    if (this.configuredPolicy) {
      this.activeHeaderValues = getOutboundHeaderUserInfo(
        this.userInfoPath,
        collectOutboundHeaderSourceKeys(config.groups),
      );
    }
    this.capability = crypto.randomBytes(32).toString('base64url');

    const proxy = new Proxy();
    const proxyInternals = proxy as Proxy & {
      connectRequests: Record<string, http.IncomingMessage>;
      _onHttpServerConnect: (request: http.IncomingMessage, socket: Duplex, head: Buffer) => void;
      _onHttpServerConnectData: (
        request: http.IncomingMessage,
        socket: Duplex,
        head: Buffer,
      ) => void;
      _onHttpServerRequest: (
        isSSL: boolean,
        request: http.IncomingMessage,
        response: http.ServerResponse,
      ) => void;
      _onWebSocketServerConnect: (isSSL: boolean, socket: WebSocket, request: http.IncomingMessage) => void;
    };
    const originalRequest = proxyInternals._onHttpServerRequest.bind(proxy);
    const originalWebSocketConnect = proxyInternals._onWebSocketServerConnect.bind(proxy);
    proxyInternals._onWebSocketServerConnect = (isSSL, socket, request) => {
      const { remotePort, localPort } = request.socket;
      const connectRequest = proxyInternals.connectRequests[`${remotePort}:${localPort}`];
      if (!this.capability || !connectRequest ||
        this.authenticatedConnectCapabilities.get(connectRequest) !== this.capability) {
        socket.terminate();
        return;
      }
      delete request.headers['proxy-authorization'];
      originalWebSocketConnect(isSSL, socket, request);
    };
    proxyInternals._onHttpServerConnect = (request, socket, head) => {
      socket.once('error', () => socket.destroy());
      const capability = this.capability;
      if (!capability || !consumeLocalProxyAuthorization(request.headers, capability)) {
        writeProxyAuthenticationRequired(socket);
        return;
      }
      const authority = parseConnectAuthority(request.url);
      if (!authority) {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        return;
      }
      if (this.isOwnListener(authority.hostname, authority.port)) {
        socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
        return;
      }
      this.authenticatedConnectCapabilities.set(request, capability);
      this.authenticatedConnectSockets.add(socket);
      socket.once('close', () => {
        this.authenticatedConnectSockets.delete(socket);
        this.rawConnectTargets.delete(socket);
      });
      const handleTunnelData = (data: Buffer): void => {
        socket.pause();
        const protocol = detectConnectProtocol(data);
        const activePolicy = this.getActiveRequestPolicy();
        if (activePolicy && isConnectInterceptionCandidate(authority, protocol, activePolicy)) {
          proxyInternals._onHttpServerConnectData(request, socket, data);
          return;
        }
        // A raw keep-alive tunnel cannot adopt later interception rules. Retain
        // its actual routing decision until the connection closes naturally.
        this.rawConnectTargets.set(socket, { authority, protocol });
        void this.resolveGatewayUpstreamProxy(
          `${protocol}//${authority.hostname}:${authority.port}/`,
        )
          .then(upstreamProxyUrl =>
            connectRawTunnel(socket, data, authority, upstreamProxyUrl, true),
          )
          .catch(error => {
            console.warn('[OutboundHeaderProxy] Raw CONNECT tunnel failed:', error);
            socket.destroy();
          });
      };
      writeConnectionEstablished(socket);
      if (head.length > 0) {
        handleTunnelData(head);
      } else {
        socket.once('data', handleTunnelData);
      }
    };
    proxyInternals._onHttpServerRequest = (isSSL, request, response) => {
      if (!isSSL) {
        const capability = this.capability;
        const connectRequest =
          proxyInternals.connectRequests[
            `${request.socket.remotePort}:${request.socket.localPort}`
          ];
        const hasAuthenticatedConnect =
          !!capability &&
          !!connectRequest &&
          this.authenticatedConnectCapabilities.get(connectRequest) === capability;
        if (
          !hasAuthenticatedConnect &&
          (!capability || !consumeLocalProxyAuthorization(request.headers, capability))
        ) {
          response.writeHead(407, {
            'Proxy-Authenticate': 'Basic realm="OpenClaw Gateway"',
            Connection: 'close',
          });
          response.end();
          return;
        }
      }
      originalRequest(isSSL, request, response);
    };
    proxy.onRequest((context, callback) => {
      void (async () => {
        const requestContext = context as ProxyRequestContext;
        const requestPath = context.clientToProxyRequest.url || '/';
        const requestUrl = /^https?:\/\//i.test(requestPath)
          ? requestPath
          : `${context.isSSL ? 'https' : 'http'}://${context.clientToProxyRequest.headers.host || ''}${requestPath}`;
        if (!doesConnectAuthorityMatchRequest(requestContext, requestUrl)) {
          callback(new Error('CONNECT authority does not match the decrypted request authority.'));
          return;
        }
        if (
          (requestContext.isSSL && !requestContext.connectRequest) ||
          (requestContext.connectRequest &&
            this.authenticatedConnectCapabilities.get(requestContext.connectRequest) !==
              this.capability)
        ) {
          callback(new Error('CONNECT proxy capability is no longer valid.'));
          return;
        }
        if (!doesForwardTargetMatchRequest(requestContext, requestUrl)) {
          callback(new Error('Request authority does not match the forwarding target.'));
          return;
        }
        const upstreamHeaders = context.proxyToServerRequestOptions?.headers;
        if (upstreamHeaders && !Array.isArray(upstreamHeaders)) {
          delete upstreamHeaders['proxy-authorization'];
          delete upstreamHeaders['Proxy-Authorization'];
        }
        await applyUpstreamProxyForRequest(requestContext, requestUrl, targetUrl =>
          this.resolveGatewayUpstreamProxy(targetUrl),
        );
        const activePolicy = this.getActiveRequestPolicy();
        const entries = activePolicy && resolveOutboundHeaderEntriesForRequest(activePolicy, requestUrl);
        if (!entries) {
          callback();
          return;
        }

        if (!upstreamHeaders || Array.isArray(upstreamHeaders)) {
          callback(new Error('Upstream request headers are unavailable.'));
          return;
        }
        const values = this.configuredPolicy
          ? this.activeHeaderValues
          : getOutboundHeaderUserInfo(this.userInfoPath);
        const revision = this.configuredPolicy ? null : getOutboundHeaderValuesRevision();
        const injectedHeaderCount = applyOutboundHeaders(
          upstreamHeaders,
          resolveOutboundHeaderEntryValues(entries, values),
        );
        const renewalValueStatus = getRenewalValueStatus(entries, values);
        const requestId = crypto.randomUUID();
        console.log(
          `[OutboundHeaderProxy] outbound header policy matched requestId=${requestId} origin=${new URL(requestUrl).origin} matched=true injectedHeaderCount=${injectedHeaderCount} method=${context.clientToProxyRequest.method ?? 'unknown'} valuesRevision=${revision} renewalValueStatus=${renewalValueStatus}`,
        );
        context.onResponse((responseContext, next) => {
          const status = responseContext.serverToProxyResponse?.statusCode;
          if (status !== undefined && status >= 300) {
            console.info(`[OutboundHeaderProxy] Upstream response requestId=${requestId} status=${status}`);
          }
          next();
        });
        callback();
      })().catch(error => callback(error instanceof Error ? error : new Error(String(error))));
    });
    proxy.onError((_context, error, errorKind) => {
      if (isIgnorableProxyClientError(error)) {
        return;
      }
      console.warn(`[OutboundHeaderProxy] ${errorKind || 'proxy error'}:`, error);
    });

    try {
      await new Promise<void>((resolve, reject) => {
        proxy.listen(
          {
            host: LOOPBACK_HOST,
            port: 0,
            sslCaDir: caDirectory,
          },
          error => (error ? reject(error) : resolve()),
        );
      });
    } catch (error) {
      if (proxy.httpServer) proxy.close();
      this.capability = null;
      this.activePolicy = null;
      this.activeHeaderValues = Object.freeze({});
      throw error;
    }

    const caCertificatePath = path.join(caDirectory, CA_CERTIFICATE_PATH);
    if (!fs.existsSync(caCertificatePath)) {
      proxy.close();
      this.capability = null;
      this.activePolicy = null;
      this.activeHeaderValues = Object.freeze({});
      throw new Error(`Proxy CA certificate was not created: ${caCertificatePath}`);
    }

    this.proxy = proxy;
    this.info = {
      proxyUrl: `http://${LOOPBACK_HOST}:${proxy.httpPort}`,
      caCertificatePath,
      caBundlePath:
        buildOutboundHeaderTrustedCaBundle(userDataDirectory, caCertificatePath) ??
        caCertificatePath,
    };
    console.log(`[OutboundHeaderProxy] listening on ${this.info.proxyUrl}`);
    return this.info;
  }

  stop(): void {
    this.destroyAuthenticatedConnectSockets();
    this.proxy?.close();
    this.proxy = null;
    this.info = null;
    this.capability = null;
    this.activePolicy = null;
    this.activeHeaderValues = Object.freeze({});
    this.upstreamProxyBypassEnv = {};
  }

  rotateGatewayCapability(): void {
    if (this.info && this.activePolicy) {
      this.destroyAuthenticatedConnectSockets();
      this.capability = crypto.randomBytes(32).toString('base64url');
    }
  }

  private destroyAuthenticatedConnectSockets(): void {
    for (const socket of this.authenticatedConnectSockets) socket.destroy();
    this.authenticatedConnectSockets.clear();
    this.rawConnectTargets.clear();
  }

  private isLoopbackModelRoutingEnabled(): boolean {
    // Keep the first hop stable while the catalog changes. Requests resolve current origins separately.
    return Boolean(getFixedProxyUrl() && this.getLoopbackLanguageModelBaseUrls);
  }

  private getUpstreamProxyBypassEntries(policy: OutboundHeaderProxyConfig | null): readonly string[] {
    const env = this.upstreamProxyBypassEnv;
    if (policy && !isOutboundHeaderProxyActive(policy)) {
      // Match native NO_PROXY when the transport is used without Header injection.
      const nativeNoProxy = env.no_proxy ?? env.NO_PROXY ?? '';
      return getNoProxyEntries({ NO_PROXY: nativeNoProxy })
        .filter(entry => entry !== '*' || nativeNoProxy === '*');
    }
    return getNoProxyEntries(env);
  }

  private getGatewayBypassEntries(policy: OutboundHeaderProxyConfig): readonly string[] {
    if (!this.isLoopbackModelRoutingEnabled() || isOutboundHeaderProxyActive(policy)) return this.bypassEntries;
    // Preserve native direct routing and DNS pinning for unrelated parent bypasses.
    return [...excludeLoopbackOnlyNoProxyEntries(this.getUpstreamProxyBypassEntries(policy)), ...this.bypassEntries];
  }

  /** The local first hop is stable; upstream preferences are resolved per request. */
  isGatewayEnvironmentReusable(env: Readonly<NodeJS.ProcessEnv>): boolean {
    const policy = this.getActiveRequestPolicy();
    if (!this.info || !this.capability || !policy) return false;
    if ([...this.rawConnectTargets].some(([socket, target]) =>
      !socket.destroyed && isConnectInterceptionCandidate(target.authority, target.protocol, policy)))
      return false;
    const proxyUrl = new URL(this.info.proxyUrl);
    proxyUrl.username = LOCAL_PROXY_USERNAME;
    proxyUrl.password = this.capability;
    const expected = buildGatewayNetworkEnvironment({}, {
      proxyUrl: proxyUrl.toString(), caBundlePath: this.info.caBundlePath,
    }, this.getGatewayBypassEntries(policy), !this.isLoopbackModelRoutingEnabled());
    return Object.entries(expected).every(([key, value]) => key === 'NODE_OPTIONS'
      ? env.NODE_OPTIONS?.split(/\s+/).includes('--use-system-ca')
      : env[key] === value);
  }

  buildGatewayEnvironment(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const activePolicy = this.getActiveRequestPolicy();
    if (!this.info || !this.capability || !activePolicy) {
      return { ...baseEnv };
    }
    // Preserve the original bypass policy for local-proxy -> upstream routing,
    // then keep remote bypasses out of Gateway -> local routing when headers
    // require it so whitelist refreshes cannot make the first hop stale.
    this.upstreamProxyBypassEnv = { NO_PROXY: baseEnv.NO_PROXY, no_proxy: baseEnv.no_proxy };
    const conflictingEntries = getNoProxyConflictingEntries(
      this.getUpstreamProxyBypassEntries(activePolicy),
      activePolicy.baseUrlWhitelist,
    );
    if (conflictingEntries.length > 0) {
      console.warn(
        `[OutboundHeaderProxy] Reconciled Gateway NO_PROXY overlap: conflictingEntries=${JSON.stringify(conflictingEntries)} affectedHeaderNames=${JSON.stringify(activePolicy.headerNames)} disabledHeaderNames=[] action="route remote bypasses through local proxy, then preserve direct upstream bypass"; clients that set a conflicting NO_PROXY after startup may bypass local header injection.`,
      );
    }
    const gatewayBaseEnv = { ...baseEnv };
    delete gatewayBaseEnv.NO_PROXY;
    delete gatewayBaseEnv.no_proxy;
    const proxyUrl = new URL(this.info.proxyUrl);
    proxyUrl.username = LOCAL_PROXY_USERNAME;
    proxyUrl.password = this.capability;
    return buildGatewayNetworkEnvironment(
      gatewayBaseEnv,
      { proxyUrl: proxyUrl.toString(), caBundlePath: this.info.caBundlePath },
      this.getGatewayBypassEntries(activePolicy),
      !this.isLoopbackModelRoutingEnabled(),
    );
  }
}
