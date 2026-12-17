import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { composeEntries, type ProfileContext } from '@deepseek-ai/dsh-app-boot';
import { withFileLock } from '@deepseek-ai/dsh-atomic-write';
import { isMap, isSeq, parseDocument, YAMLMap } from 'yaml';

import type { McpOAuthConfig } from '../../shared/protocol.js';
import { normalizeOutboundHeaderName, normalizeOutboundHeaderValue } from '../../shared/network/outbound-headers.js';
import { parseDesktopProfilePatch } from './dsh-profile.js';
import { connection, environment, scope } from './mcp.js';
import type { Installed } from './store.js';

const serverModule = '@deepseek-ai/dsh-mcp-manager/server';
const credentialTemplate = /^\$\{credential:[A-Za-z_][A-Za-z0-9_]*\}$/;
const credentialExpression = /\$\{credential:/i;
const storedRef = /^(?:Bearer )?\$\{credential:(MCP_[a-f0-9]{32,64})(?:_[A-Za-z0-9_]+)?\}$/i;
const credentialId = (id: string) => createHash('sha256').update(id).digest('hex');
const credentialRef = (id: string) => 'MCP_' + credentialId(id);
const template = (ref: string) => '${credential:' + ref + '}';

export interface McpProfileCredential {
  /** Versioned opaque credential ID. Writing this into Harness allows a prepared secret to be selected atomically. */
  reference?: string;
  encrypted?: string;
  environment?: readonly string[];
  grant?: string;
  revocable?: boolean;
  /** Fixed callback port and issuer are used by the desktop's explicit OAuth bridge. */
  oauth?: Pick<McpOAuthConfig, 'issuer' | 'port'>;
}

export type ReadMcpProfileCredential = (id: string, reference?: string) => McpProfileCredential | undefined;

export interface ProfileMcpServer extends Installed {
  credentialReference?: string;
}

/** Host-only material, excluded from the Main inventory and Renderer contract. */
export interface RuntimeMcpServer extends ProfileMcpServer {
  profileHeaders?: Record<string, string>;
  profileEnvironment?: Record<string, string>;
  credentialEnvironment?: string[];
}

type ServerConfig = {
  serverName: string;
  transport: 'stdio' | 'streamable-http';
  url?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  oauth?: { credentialKey: string; clientId?: string; scope?: string };
};

type WriteProfile = (filename: string, content: string, current: () => boolean) => Promise<void>;

export function mcpProfileFilename(profileDirectory: ProfileContext['dir']) {
  return join(profileDirectory, 'cordis.patch.yml');
}

function readProfileText(filename: string) {
  try { return readFileSync(filename, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return '';
  }
}

function parseProfile(text: string) {
  const document = parseDocument(text || '[]', {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }],
  });
  if (document.errors.length || !isSeq(document.contents)) throw new Error('Invalid DSH profile patch');
  return { document, rows: document.contents };
}

function configuredReference(config?: ServerConfig) {
  if (config?.oauth) {
    const key = config.oauth.credentialKey?.match(/^mcp-client\/connection-([a-f0-9]{32,64})$/);
    return key ? 'MCP_' + key[1] : undefined;
  }
  return Object.values(config?.transport === 'stdio' ? config.env ?? {} : config?.headers ?? {})
    .map(value => typeof value === 'string' ? value.match(storedRef)?.[1] : undefined).find(Boolean);
}

function isCredentialHeader(name: string, value: unknown, reference?: string) {
  if (!reference || typeof value !== 'string') return false;
  const expression = template(reference);
  if (name.toLowerCase() === 'authorization') return value === expression || value === 'Bearer ' + expression;
  return /^x-[a-z0-9-]{1,60}$/i.test(name) && value === expression;
}

function authFor(config: ServerConfig, reference = configuredReference(config)) {
  if (config.oauth) return 'OAuth';
  if (!reference) return;
  if (config.transport === 'stdio') {
    return Object.entries(config.env ?? {}).some(([name, value]) => value === template(reference + '_' + name)) ? 'env' : undefined;
  }
  const header = Object.entries(config.headers ?? {}).find(([name, value]) => isCredentialHeader(name, value, reference));
  if (!header) return;
  const [name, value] = header;
  if (name.toLowerCase() !== 'authorization') return name;
  return value.startsWith('Bearer ') ? 'Bearer' : 'Authorization';
}

function profileData(value?: Record<string, string>) {
  if (value === undefined) return [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Unsupported native MCP configuration');
  return Object.entries(value);
}

function profileReadOnly(config: ServerConfig, reference?: string): true | undefined {
  if ((config.oauth && !reference) || profileData(config.env).some(([name, value]) =>
    !reference || value !== template(reference + '_' + name)) ||
    profileData(config.headers).some(([name, value]) => !isCredentialHeader(name, value, reference))) return true;
}

function runtimeConfig(config: ServerConfig, item: ProfileMcpServer): RuntimeMcpServer {
  const invalid = () => new Error('Unsupported native MCP authentication or transport settings');
  const reference = item.credentialReference;
  if (config.oauth && (!reference || !item.oauth)) throw invalid();
  if (item.stdio) {
    const literals: [string, string][] = [];
    const credentialEnvironment: string[] = [];
    for (const [name, value] of profileData(config.env)) {
      if (reference && value === template(reference + '_' + name)) credentialEnvironment.push(name);
      else if (typeof value === 'string' && !credentialExpression.test(value)) literals.push([name, value]);
      else throw invalid();
    }
    const profileEnvironment = literals.length ? environment(JSON.stringify(Object.fromEntries(literals))) : undefined;
    return { ...item, profileEnvironment, credentialEnvironment: credentialEnvironment.length ? credentialEnvironment : undefined };
  }
  const headers = new Map<string, string>();
  let managed = false;
  for (const [name, value] of profileData(config.headers)) {
    if (isCredentialHeader(name, value, reference)) {
      if (managed || config.oauth) throw invalid();
      managed = true;
      continue;
    }
    const lower = name.toLowerCase();
    const key = lower === 'authorization' && !config.oauth && !item.auth ? lower : normalizeOutboundHeaderName(name);
    const literal = normalizeOutboundHeaderValue(value);
    if (!key || literal === undefined || credentialExpression.test(literal) ||
        headers.has(key) || lower === 'authorization' && !literal) throw invalid();
    headers.set(key, literal);
  }
  return { ...item, profileHeaders: headers.size ? Object.fromEntries(headers) : undefined };
}

function projectServer(row: ReturnType<typeof composeEntries>[number], saved?: McpProfileCredential): ProfileMcpServer {
  const config = row.config as ServerConfig;
  if (config?.transport !== 'stdio' && config?.transport !== 'streamable-http') throw new Error('Invalid DSH MCP transport');
  const reference = configuredReference(config);
  const auth = authFor(config, reference);
  const oauth = config.oauth && saved?.oauth && config.oauth.clientId ? {
    ...saved.oauth, clientId: config.oauth.clientId, scopes: config.oauth.scope,
  } : undefined;
  const stdio = config.transport === 'stdio'
    ? { command: config.command ?? '', args: config.args ?? [], cwd: config.cwd || undefined }
    : undefined;
  // Keep pending OAuth rows visible, but only hand a complete configuration to the transport.
  const input = connection({
    type: 'connect', name: config.serverName, url: config.url ?? '', stdio, auth: oauth || auth !== 'OAuth' ? auth : undefined, oauth,
  });
  return {
    ...input, id: row.id, kind: 'mcp', enabled: row.disabled === undefined || row.disabled === false, auth, oauth,
    encrypted: saved?.encrypted, grant: saved?.grant, revocable: saved?.revocable, credentialReference: reference,
    readOnly: profileReadOnly(config, reference),
  };
}

type ProfileRows = readonly ReturnType<typeof composeEntries>[number][];

function projectEntries(rows: ProfileRows, readCredential?: ReadMcpProfileCredential,
  invalid?: (id: string) => void, runtime = false, inGroup = false, parentEnabled = true): RuntimeMcpServer[] {
  return rows.flatMap(row => {
    if (!row.id) return [];
    const id = row.id;
    if (row.group && Array.isArray(row.config)) {
      const enabled = parentEnabled && (row.disabled === undefined || row.disabled === false);
      return projectEntries(row.config, readCredential, invalid, runtime, true, enabled);
    }
    if (row.name !== serverModule) return [];
    try {
      const config = row.config as ServerConfig;
      const item = projectServer(row, readCredential?.(id, configuredReference(config)));
      if (inGroup) {
        item.readOnly = true;
        item.enabled = parentEnabled && item.enabled;
      }
      return [runtime ? runtimeConfig(config, item) : item];
    } catch {
      invalid?.(id);
      return [];
    }
  });
}

/** Project native DSH server rows for desktop management without their literal authentication data. */
export function readMcpEntries(rows: ProfileRows, readCredential?: ReadMcpProfileCredential,
  invalid?: (id: string) => void): ProfileMcpServer[] {
  return projectEntries(rows, readCredential, invalid);
}

export function readRuntimeMcpEntries(rows: ProfileRows, readCredential?: ReadMcpProfileCredential,
  invalid?: (id: string) => void): RuntimeMcpServer[] {
  return projectEntries(rows, readCredential, invalid, true);
}

export function readMcpProfile(filename: string, readCredential?: ReadMcpProfileCredential): ProfileMcpServer[] {
  return readMcpEntries(composeEntries([parseDesktopProfilePatch(readProfileText(filename) || '[]')]), readCredential);
}

function makeConfig(item: Installed, previous: ServerConfig | undefined, saved: McpProfileCredential | undefined): ServerConfig {
  const ref = saved?.reference ?? credentialRef(item.id);
  if (item.stdio) {
    const { command, args, cwd } = item.stdio;
    const keys = saved?.environment ?? Object.keys(previous?.env ?? {});
    const env = item.auth === 'env' ? Object.fromEntries(keys.map(key => [key, template(ref + '_' + key)])) : undefined;
    return { serverName: item.name, transport: 'stdio', command, args, cwd, env };
  }
  const oauth = item.auth === 'OAuth' && item.oauth ? {
    credentialKey: saved?.reference ? 'mcp-client/connection-' + saved.reference.slice(4) :
      previous?.oauth?.credentialKey ?? 'mcp-client/connection-' + credentialId(item.id),
    clientId: item.oauth.clientId, scope: item.oauth.scopes,
  } : undefined;
  const header = item.auth === 'Bearer' ? { Authorization: 'Bearer ' + template(ref) } :
    item.auth && item.auth !== 'OAuth' ? { [item.auth]: template(ref) } : undefined;
  return { serverName: item.name, transport: 'streamable-http', url: item.source, oauth, headers: header };
}

const editableConfig = ['serverName', 'transport', 'url', 'command', 'args', 'cwd', 'env', 'headers', 'oauth'] as const;

function profileIdentity(item?: Installed) {
  return item && JSON.stringify([item.name, item.source, item.auth, item.enabled, item.oauth?.clientId, item.oauth?.scopes, !!item.readOnly]);
}

/** Update only MCP server rows in the shared DSH profile, preserving other plugins and their comments. */
export async function writeMcpProfile(filename: string, items: readonly Installed[], write: WriteProfile,
  readCredential?: ReadMcpProfileCredential, expected?: readonly ProfileMcpServer[]) {
  return withFileLock(join(dirname(filename), 'package.json'), () => updateProfile(filename, items, write, readCredential, expected));
}

async function updateProfile(filename: string, items: readonly Installed[], write: WriteProfile,
  readCredential?: ReadMcpProfileCredential, expected?: readonly ProfileMcpServer[]) {
  const original = readProfileText(filename);
  const { document, rows } = parseProfile(original);
  const next = new Map(items.filter(item => item.kind === 'mcp').map(item => [item.id, item]));
  const originalEntries = composeEntries([parseDesktopProfilePatch(original || '[]')]);
  const effective = new Map(originalEntries.filter(row => row.name === serverModule).map(row => [row.id, row]));
  const changed = new Set<string>();
  if (expected) {
    const initial = new Map(expected.filter(item => item.kind === 'mcp').map(item => [item.id, item]));
    for (const id of new Set([...initial.keys(), ...next.keys()])) {
      const planned = next.get(id);
      const saved = readCredential?.(id);
      const base = effective.get(id);
      const config = base?.config as ServerConfig | undefined;
      const env = config?.env ?? {};
      const needsEnvironment = planned?.auth === 'env' && saved?.environment !== undefined &&
        JSON.stringify(saved.environment) !== JSON.stringify(Object.keys(env));
      const reference = configuredReference(config);
      const needsCredential = planned?.auth && saved?.reference && saved.reference !== reference;
      const before = profileIdentity(initial.get(id));
      if (before === profileIdentity(planned) && !needsEnvironment && !needsCredential) {
        next.delete(id);
        continue;
      }
      if (initial.get(id)?.credentialReference !== reference ||
          before !== profileIdentity(base && projectServer(base, readCredential?.(id, reference))))
        throw new Error('DSH MCP configuration changed');
      changed.add(id);
    }
  }
  const removed = new Set<string>();
  const updatedConfig = new Set<string>();
  const updatedEnabled = new Set<string>();
  for (const patch of rows.items) {
    if (!isMap(patch)) continue;
    const insert = patch.get('insert', true);
    if (!isSeq(insert)) continue;
    insert.items = insert.items.filter(row => {
      if (!isMap(row) || row.get('name') !== serverModule) return true;
      const id = row.get('id');
      if (typeof id !== 'string' || expected && !changed.has(id)) return true;
      const item = next.get(id);
      const base = effective.get(id);
      if (!base) return true;
      if (!item) { removed.add(id); return false; }
      next.delete(id);
      const saved = readCredential?.(id);
      const reference = configuredReference(base.config as ServerConfig);
      const previous = projectServer(base, readCredential?.(id, reference));
      if (item.enabled !== previous.enabled) {
        if (item.enabled) row.delete('disabled');
        else row.set('disabled', true);
        updatedEnabled.add(id);
      }
      const config = base.config as ServerConfig;
      const environmentChanged = saved?.environment !== undefined && item.auth === 'env' &&
        JSON.stringify(saved.environment) !== JSON.stringify(Object.keys(config?.env ?? {}));
      const credentialChanged = item.auth && saved?.reference && saved.reference !== reference;
      if (!environmentChanged && !credentialChanged && item.name === previous.name && scope(item) === scope(previous)) return true;
      const replacement = makeConfig(item, config, saved);
      if (config?.oauth && !replacement.oauth && item.auth === 'OAuth') replacement.oauth = config.oauth;
      if (!credentialChanged && previous.auth === item.auth && previous.source === item.source) {
        if (!environmentChanged && config.env) replacement.env = config.env;
        if (config.headers) replacement.headers = config.headers;
      } else if (config.headers && previous.source === item.source) {
        // Extra native headers belong to the user's profile. Rewrite only the credential managed by this form.
        const priorAuth = authFor(config);
        const priorHeader = priorAuth === 'Bearer' ? 'authorization' : priorAuth?.toLowerCase();
        const extra = Object.fromEntries(Object.entries(config.headers).filter(([name, value]) =>
          name.toLowerCase() !== priorHeader || !credentialTemplate.test(value.replace(/^Bearer /i, ''))));
        const headers = { ...extra, ...replacement.headers };
        if (Object.keys(headers).length > 0) replacement.headers = headers;
      }
      const configMap = row.get('config', true);
      const map: YAMLMap = isMap(configMap) ? configMap : new YAMLMap();
      for (const [key, value] of Object.entries(config)) {
        if (!editableConfig.some(field => field === key) && !map.has(key)) map.set(key, document.createNode(value));
      }
      for (const key of editableConfig) {
        const value = replacement[key];
        if (value === undefined) map.delete(key);
        else map.set(key, document.createNode(value));
      }
      row.set('config', map);
      updatedConfig.add(id);
      return true;
    });
  }
  // Consolidate overrides for our rows. The effective config was read with Harness' composer above.
  rows.items = rows.items.filter(row => {
    if (!isMap(row)) return true;
    const id = row.get('id');
    if (typeof id !== 'string') return true;
    if (removed.has(id)) return false;
    if (!updatedConfig.has(id) && !updatedEnabled.has(id)) return true;
    if (updatedConfig.has(id)) row.delete('config');
    if (updatedEnabled.has(id)) row.delete('disabled');
    return row.items.some(item => item.key?.toString() !== 'id');
  });
  if (next.size) document.setIn([rows.items.length], { insert: [...next.values()].map(item => ({
    id: item.id, name: serverModule, disabled: item.enabled ? undefined : true,
    config: makeConfig(item, undefined, readCredential?.(item.id)),
  })) });
  if (!next.size && !removed.size && !updatedConfig.size && !updatedEnabled.size) return;
  const serialized = document.toString();
  if (original !== serialized) await write(filename, serialized, () => readProfileText(filename) === original);
}
