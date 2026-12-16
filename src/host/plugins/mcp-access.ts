import { randomUUID } from 'node:crypto';
import type { OAuthAccess, OAuthReply, OAuthRequest } from '../../shared/plugins/oauth.js';
import type { Installed } from '../../node/plugins/store.js';
import { scope } from '../../node/plugins/mcp.js';

const requests = new Map<string, (access?: OAuthAccess) => void>();

export function answerOAuth(reply: OAuthReply) {
  requests.get(reply.mcpTokenReply)?.(reply.access);
}

function request(entry: Installed, signal: AbortSignal, rejected?: string): Promise<OAuthAccess> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const abort = () => finish();
    const timer = setTimeout(abort, 7500);
    function finish(access?: OAuthAccess) {
      clearTimeout(timer);
      requests.delete(id);
      signal.removeEventListener('abort', abort);
      if (access?.token) resolve(access);
      else reject(new Error('MCP authorization unavailable'));
    }
    if (!process.connected) return finish();
    requests.set(id, finish);
    signal.addEventListener('abort', abort, { once: true });
    process.send?.({ mcpTokenRequest: id, id: entry.id, binding: scope(entry), rejected } satisfies OAuthRequest,
      error => { if (error) finish(); });
  });
}

export function oauthFetch(entry: Installed, obtain = request) {
  let rejected: string | undefined;
  return async (options: RequestInit, signal: AbortSignal) => {
    const send = async (access: OAuthAccess) => {
      signal.throwIfAborted();
      const headers = new Headers(options.headers);
      headers.set('Authorization', 'Bearer ' + access.token);
      const response = await fetch(entry.source, { ...options, signal, headers, redirect: 'error' });
      if (response.status === 401) rejected = access.version;
      return response;
    };
    const previous = rejected;
    const access = await obtain(entry, signal, previous);
    if (rejected === previous) rejected = undefined;
    const response = await send(access);
    if (response.status !== 401) return response;
    // Never replay an approved action. Only the initial handshake and read-only
    // catalog requests may be retried once after an explicit 401.
    let method: string | undefined;
    if (typeof options.body === 'string') {
      try { method = JSON.parse(options.body).method; } catch { /* No replay. */ }
    }
    if (!method || !['initialize', 'tools/list', 'prompts/list', 'resources/list', 'resources/read'].includes(method)) return response;
    await response.body?.cancel();
    const renewed = await obtain(entry, signal, access.version);
    if (rejected === access.version) rejected = undefined;
    return send(renewed);
  };
}
