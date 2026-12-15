import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  discoverAuthorizationServerMetadata, discoverOAuthProtectedResourceMetadata, exchangeAuthorization,
  extractWWWAuthenticateParams, refreshAuthorization, startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type { AuthorizationServerMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';

import { oauthURL } from '../../../node/plugins/mcp.js';
import type { McpOAuthConfig } from '../../../shared/protocol.js';

const invalid = () => new Error('MCP authorization failed');
const callbackPath = '/oauth/callback';
const callbackHost = '127.0.0.1';

function endpoint(issuer: URL, value: string | URL) {
  const url = oauthURL(String(value));
  if (url.origin !== issuer.origin) throw invalid();
  return url;
}

export function revocationEndpoint(metadata: AuthorizationServerMetadata) {
  if (!('revocation_endpoint' in metadata) || typeof metadata.revocation_endpoint !== 'string') return;
  return endpoint(oauthURL(metadata.issuer), metadata.revocation_endpoint).href;
}

// SDK discovery, code exchange and refresh each have a separate, fixed trust
// origin. Redirects and requests carrying credentials to a new origin fail.
function bounded(origin: URL, signal: AbortSignal): FetchLike {
  return async (value, init) => {
    const url = endpoint(origin, value);
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
    const response = await fetch(url, { ...init, signal: timeout, redirect: 'error', credentials: 'omit' });
    if (!response.body) return response;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value: chunk, done } = await reader.read();
      if (done) break;
      if ((size += chunk.length) > 256 * 1024) {
        await reader.cancel();
        throw invalid();
      }
      chunks.push(chunk);
    }
    return new Response(Buffer.concat(chunks), { status: response.status, headers: response.headers });
  };
}

async function discover(resource: URL, issuer: URL, signal: AbortSignal) {
  const request = bounded(resource, signal);
  let info;
  try {
    info = await discoverOAuthProtectedResourceMetadata(resource, {}, request);
  } catch {
    // Some services publish their RFC 9728 document only in the challenge.
    const challenge = await fetch(resource, { method: 'GET', redirect: 'error', credentials: 'omit',
      headers: { Accept: 'text/event-stream' }, signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) });
    const { resourceMetadataUrl } = extractWWWAuthenticateParams(challenge);
    await challenge.body?.cancel();
    if (challenge.status !== 401 || !resourceMetadataUrl) throw invalid();
    info = await discoverOAuthProtectedResourceMetadata(resource, {
      resourceMetadataUrl: endpoint(resource, resourceMetadataUrl),
    }, request);
  }
  if (oauthURL(info.resource).href !== resource.href ||
      !info.authorization_servers?.some(value => URL.parse(value)?.href === issuer.href)) throw invalid();
  const metadata = await discoverAuthorizationServerMetadata(issuer, { fetchFn: bounded(issuer, signal) });
  if (!metadata || oauthURL(metadata.issuer).href !== issuer.href ||
      !metadata.code_challenge_methods_supported?.includes('S256') ||
      (metadata.token_endpoint_auth_methods_supported && !metadata.token_endpoint_auth_methods_supported.includes('none')))
    throw invalid();
  endpoint(issuer, metadata.authorization_endpoint);
  endpoint(issuer, metadata.token_endpoint);
  revocationEndpoint(metadata);
  return metadata;
}

export type SystemBrowser = (url: string) => Promise<void>;

async function authorizationCode(config: McpOAuthConfig, resource: URL, metadata: AuthorizationServerMetadata,
  open: SystemBrowser, signal: AbortSignal) {
  const state = randomBytes(32).toString('base64url');
  const server = createServer({ maxHeaderSize: 16384, requestTimeout: 5000, headersTimeout: 5000 });
  server.maxConnections = 8;
  try {
    server.listen({ host: callbackHost, port: config.port ?? 0, exclusive: true });
    await once(server, 'listening', { signal });
    const address = server.address();
    if (!address || typeof address === 'string') throw invalid();
    const callback = new URL('http://' + callbackHost + ':' + address.port + callbackPath);
    const { authorizationUrl, codeVerifier } = await startAuthorization(config.issuer, {
      clientInformation: { client_id: config.clientId }, metadata, redirectUrl: callback, state,
      resource, scope: config.scopes,
    });
    signal.throwIfAborted();
    const code = await new Promise<string>((resolve, reject) => {
      let done = false;
      function finish(value?: string) {
        if (done) return;
        done = true;
        signal.removeEventListener('abort', cancel);
        if (value) resolve(value);
        else reject(invalid());
      }
      function cancel() { finish(); }
      signal.addEventListener('abort', cancel, { once: true });
      server.on('request', (request, response) => {
        const url = URL.parse(request.url ?? '', callback);
        const params = url?.searchParams;
        const headers = {
          'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close',
          'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'Referrer-Policy': 'no-referrer',
        };
        if (done || request.method !== 'GET' || request.headers.host !== callback.host ||
            url?.origin !== callback.origin || url.pathname !== callbackPath || !params ||
            params.getAll('state').length !== 1 || params.get('state') !== state ||
            ('authorization_response_iss_parameter_supported' in metadata &&
              metadata.authorization_response_iss_parameter_supported === true && !params.has('iss')) ||
            (params.has('iss') && (params.getAll('iss').length !== 1 || URL.parse(params.get('iss')!)?.href !== config.issuer))) {
          response.writeHead(400, headers).end('Invalid callback');
          return;
        }
        const value = params.get('code');
        const ok = !params.has('error') && params.getAll('code').length === 1 && !!value && value.length <= 8192;
        response.writeHead(ok ? 200 : 400, headers).end(ok ?
          '已收到授权响应，请回到应用。 / Return to the desktop app to finish.' :
          '授权未完成。 / Authorization not completed.');
        finish(ok ? value : undefined);
      });
      void open(authorizationUrl.href).catch(cancel);
    });
    return { code, codeVerifier, redirectUri: callback.href };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

export async function authorize(config: McpOAuthConfig, source: string, open: SystemBrowser, signal: AbortSignal) {
  const resource = oauthURL(source);
  const issuer = oauthURL(config.issuer);
  const metadata = await discover(resource, issuer, signal);
  const { code, codeVerifier, redirectUri } = await authorizationCode(config, resource, metadata, open, signal);
  signal.throwIfAborted();
  const tokens = await exchangeAuthorization(issuer, {
    metadata, clientInformation: { client_id: config.clientId }, authorizationCode: code,
    codeVerifier, redirectUri, resource, fetchFn: bounded(issuer, signal),
  });
  return { tokens, metadata };
}

export function renew(config: McpOAuthConfig, source: string, metadata: AuthorizationServerMetadata, refreshToken: string) {
  const issuer = oauthURL(config.issuer);
  if (oauthURL(metadata.issuer).href !== issuer.href) throw invalid();
  return refreshAuthorization(issuer, {
    metadata, clientInformation: { client_id: config.clientId }, refreshToken, resource: oauthURL(source),
    fetchFn: bounded(issuer, AbortSignal.timeout(6000)),
  });
}

export async function revoke(config: McpOAuthConfig, url: string, access: string, refresh?: string) {
  const request = bounded(oauthURL(config.issuer), AbortSignal.timeout(8000));
  for (const [type, token] of [['refresh_token', refresh], ['access_token', access]]) {
    if (!token || !type) continue;
    const response = await request(url, { method: 'POST', body: new URLSearchParams({
      token, token_type_hint: type, client_id: config.clientId,
    }) });
    if (!response.ok) throw invalid();
  }
}
