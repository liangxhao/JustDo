import { isAbsolute } from 'node:path';
import type { ExtensionChange, ExtensionInfo, McpOAuthConfig } from '../../shared/protocol.js';
import type { Installed } from './store.js';

type Connection = Extract<ExtensionChange, { type: 'connect' }>;
const invalid = () => new Error('Invalid MCP settings');
const validString = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 4096 && !/[\p{Cc}\p{Cs}]/u.test(value);

// Windows treats "\server.exe" as absolute on whichever drive is active.
// A saved credential must always be associated with a fully qualified path.
function qualified(path: string) {
  return isAbsolute(path) && (process.platform !== 'win32' ||
    /^(?:[a-z]:[\\/]|[\\/]{2}(?![?.][\\/])[^\\/]+[\\/][^\\/]+(?:[\\/]|$))/i.test(path));
}

function stdioConfig({ command, args, cwd }: NonNullable<ExtensionInfo['stdio']>) {
  const scriptExtension = command === 'node' ? /\.[cm]?js$/i : command === 'python' ? /\.py$/i : undefined;
  if (!validString(command) || (!scriptExtension &&
      (!qualified(command) || (process.platform === 'win32' && !/\.exe$/i.test(command)))) ||
      !Array.isArray(args) || args.length > 64 || !args.every(validString) || JSON.stringify(args).length > 8192 ||
      (scriptExtension && (!args[0] || !qualified(args[0]) || !scriptExtension.test(args[0]))) ||
      (cwd !== undefined && (!validString(cwd) || !qualified(cwd)))) throw invalid();
  return { command, args, cwd };
}

export function oauthURL(value: string) {
  if (!validString(value)) throw invalid();
  const url = new URL(value);
  if (url.username || url.password || url.hash || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))) throw invalid();
  return url;
}

function oauthConfig(source: string, input?: McpOAuthConfig): McpOAuthConfig {
  oauthURL(source);
  if (!input || !validString(input.clientId) || !input.clientId.trim() || input.clientId.length > 256 ||
      (input.scopes !== undefined && (!validString(input.scopes) || !/^[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*$/.test(input.scopes))) ||
      (input.port !== undefined && (!Number.isInteger(input.port) || input.port < 1024 || input.port > 65535))) throw invalid();
  const issuer = oauthURL(input.issuer);
  if (issuer.search) throw invalid();
  return { issuer: issuer.href, clientId: input.clientId, scopes: input.scopes, port: input.port };
}

export function connection(input: Connection) {
  if (typeof input.name !== 'string' || !/^[a-zA-Z][\w-]{0,23}$/.test(input.name)) throw invalid();
  const stdio = input.stdio === undefined ? undefined : stdioConfig(input.stdio);
  const auth = input.auth || undefined;
  let source: string;
  if (stdio) {
    if (auth && auth !== 'env') throw invalid();
    source = 'stdio · ' + stdio.command + ' ' + JSON.stringify(stdio.args) + (stdio.cwd ? '\n' + stdio.cwd : '');
  } else {
    if (!validString(input.url)) throw invalid();
    const url = new URL(input.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
        (auth && !(auth === 'OAuth' || auth === 'Bearer' || auth === 'Authorization' ||
          (typeof auth === 'string' && /^X-[A-Za-z0-9-]{1,60}$/i.test(auth))))) throw invalid();
    source = url.href;
  }
  return { name: input.name, stdio, auth, source, description: source,
    oauth: auth === 'OAuth' ? oauthConfig(source, input.oauth) : undefined };
}

export function environment(secret: string): Record<string, string> {
  const entries = JSON.parse(secret);
  if (!entries || typeof entries !== 'object' || Array.isArray(entries) || !Object.keys(entries).length ||
      Object.entries(entries).some(([key, value]) => !/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(key) ||
        /^(?:PATH|PATHEXT|SystemRoot|COMSPEC|NODE_OPTIONS|NODE_PATH|__proto__|LD_PRELOAD)$/i.test(key) || !validString(value)))
    throw invalid();
  return entries;
}

export function scope(entry: Pick<Installed, 'source' | 'auth' | 'id' | 'grant' | 'oauth'>) {
  if (entry.auth === 'OAuth') return JSON.stringify([entry.id, entry.source, entry.auth, entry.oauth, entry.grant]);
  return JSON.stringify([entry.id, entry.source, entry.auth]);
}

export function credential(input: Connection, entry: Installed, previous: Installed | undefined,
  encrypt: (text: string) => string) {
  if (!entry.auth) return;
  if (!input.secret && previous?.encrypted && scope(previous) === scope(entry)) return previous.encrypted;
  if (typeof input.secret !== 'string' || !input.secret.trim() || input.secret.length > 16384)
    throw new Error('Missing credential');
  if (entry.stdio) environment(input.secret);
  else if (!/^[\x20-\x7e]+$/.test(input.secret)) throw invalid();
  return encrypt(JSON.stringify({ scope: scope(entry), value: input.secret }));
}
