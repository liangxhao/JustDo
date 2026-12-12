import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import JSON5 from 'json5';

import { assertPluginDataId, parsePluginDataOwner, PLUGIN_DATA_OWNER_FILE, resolvePluginDataDirectory } from '../../../../plugins/sdk/app-plugin-sdk/data';
import { preparePluginDataDirectory } from './pluginDataService';

export interface NativeMcpDataBinding {
  pluginId: string;
  servers: Record<string, Record<string, unknown>>;
}
export type NativeMcpDataDeclaration = { pluginId: string; names: readonly string[] };
export type PackageStdioMcpServer = { name: string; owner: string };
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const declaration = { directory: 'managed-v1' } as const;
const preparations = new Map<string, Promise<string>>();
type Entry = { owner: string; name: string; hash: string } &
  ({ kind: 'server' | 'config' | 'disabled'; dataId: string } | { kind: 'suspension' });
type Receipt = { version: 1; stateDirectory: string; configPath: string; entries: Entry[] };
const receiptPath = (configPath: string) => `${configPath}.plugin-data.json`;
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : record(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value)) ?? 'undefined').digest('hex');
function matchesServerReceipt(entry: Entry, server: unknown, hash = digest(server)): boolean {
  if (entry.hash === hash) return true;
  if (entry.kind !== 'server' || !record(server) || typeof server.command !== 'string') return false;
  const { enabled, ...definition } = server;
  if (enabled !== undefined && typeof enabled !== 'boolean') return false;
  // The independent native MCP switch owns only enabled. All launch fields
  // and temporary suspension markers retain their exact receipt identity.
  if (enabled === undefined) {
    return digest({ ...definition, enabled: true }) === entry.hash ||
      digest({ ...definition, enabled: false }) === entry.hash;
  }
  return digest(definition) === entry.hash || digest({ ...definition, enabled: !enabled }) === entry.hash;
}
const suspendedServer = { enabled: false } as const;
const ownedServerKey = (owner: string, dataId: string, name: string): string =>
  JSON.stringify([owner, dataId, name]);
type SuspensionMarker = { enabled: false; suspensionId?: string };
function isSuspensionMarker(value: unknown): value is SuspensionMarker {
  return record(value) && value.enabled === false && (Object.keys(value).length === 1 ||
    (Object.keys(value).length === 2 && typeof value.suspensionId === 'string'));
}

export function nativeMcpDataDirectory(stateDirectory: string, pluginId: string): string {
  return resolvePluginDataDirectory(stateDirectory, pluginId);
}

function dataIdentity(stateDirectory: string, pluginId: string, directory = nativeMcpDataDirectory(stateDirectory, pluginId)): string {
  const file = path.join(directory, PLUGIN_DATA_OWNER_FILE);
  const before = fs.readFileSync(file, 'utf8'), owner = parsePluginDataOwner(JSON.parse(before));
  nativeMcpDataDirectory(stateDirectory, pluginId);
  if (fs.readFileSync(file, 'utf8') !== before) throw new Error('Plugin data owner changed');
  return owner.dataId;
}

/** New owned directories can be prepared live; same-owner calls share one publication. No migration or fallback. */
export async function prepareNativeMcpData(stateDirectory: string, pluginIds: readonly string[]): Promise<void> {
  if (!path.isAbsolute(stateDirectory) || stateDirectory.includes('\0')) throw new Error('Invalid plugin data state root');
  const state = fs.realpathSync.native(path.resolve(stateDirectory));
  for (const id of new Set(pluginIds)) {
    assertPluginDataId(id);
    const key = JSON.stringify([state, id]);
    let pending = preparations.get(key);
    if (!pending) {
      const owned = preparePluginDataDirectory(state, id, declaration).finally(() => {
        if (preparations.get(key) === owned) preparations.delete(key);
      });
      preparations.set(key, owned);
      pending = owned;
    }
    await pending;
  }
}

function readReceipt(configPath: string, stateDirectory: string): Receipt | undefined {
  let raw: unknown;
  try {
    const file = receiptPath(configPath), info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 1024 * 1024)
      throw new Error('Managed MCP data receipt is unavailable');
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  if (!record(raw) || Object.keys(raw).some(key => !['version', 'stateDirectory', 'configPath', 'entries'].includes(key)) ||
      raw.version !== 1 || !Array.isArray(raw.entries) || raw.entries.length > 4096 ||
      typeof raw.stateDirectory !== 'string' || typeof raw.configPath !== 'string' || raw.entries.some(entry =>
        !record(entry) ||
        !['server', 'config', 'suspension', 'disabled'].includes(String(entry.kind)) || typeof entry.owner !== 'string' ||
        typeof entry.name !== 'string' ||
        (entry.kind === 'suspension' ? entry.dataId !== undefined : typeof entry.dataId !== 'string') ||
        typeof entry.hash !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.hash)))
    throw new Error('Managed MCP data receipt is invalid');
  if (raw.stateDirectory !== path.resolve(stateDirectory) || raw.configPath !== path.resolve(configPath)) {
    const relative = path.relative(raw.stateDirectory, raw.configPath);
    if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep) ||
        relative !== path.relative(path.resolve(stateDirectory), path.resolve(configPath)) ||
        raw.entries.some(entry => entry.kind !== 'suspension' &&
          dataIdentity(stateDirectory, entry.owner) !== entry.dataId))
      throw new Error('Managed MCP data relocation could not be confirmed');
  }
  const receipt = raw as Receipt;
  return { ...receipt, entries: receipt.entries.map(entry => {
    const { kind, owner, name, hash } = entry;
    return kind === 'suspension' ? { kind, owner, name, hash } :
      { kind, owner, name, hash, dataId: entry.dataId };
  }) };
}

/** A disabled provider can still own a projected setting or a suspended server. */
export function hasNativeMcpDataProjection(configPath: string, stateDirectory: string, pluginId: string): boolean {
  return readReceipt(configPath, stateDirectory)?.entries.some(entry => entry.owner === pluginId) ?? false;
}

function readActivePackageMcpSuspensions(configPath: string, stateDirectory: string, owner?: string) {
  const entries = readReceipt(configPath, stateDirectory)?.entries.filter(entry =>
    entry.kind === 'suspension' && (owner === undefined || entry.owner === owner));
  if (!entries?.length) return;
  const original = fs.readFileSync(configPath, 'utf8');
  const config: unknown = JSON5.parse(original);
  if (!record(config)) return;
  const mcp = record(config.mcp) ? config.mcp : undefined;
  const servers = record(mcp?.servers) ? mcp.servers : undefined;
  if (!servers) return;
  const names = entries.filter(entry => Object.hasOwn(servers, entry.name) &&
    isSuspensionMarker(servers[entry.name]) && digest(servers[entry.name]) === entry.hash).map(entry => entry.name);
  return names.length ? { original, config, servers, names } : undefined;
}

export function hasPackageMcpSuspension(configPath: string, stateDirectory: string, owner: string): boolean {
  return readActivePackageMcpSuspensions(configPath, stateDirectory, owner) !== undefined;
}

/** A cold launch can withdraw matching markers left by the previous process. */
export function planPackageMcpSuspensionWithdrawal(configPath: string, stateDirectory: string) {
  const active = readActivePackageMcpSuspensions(configPath, stateDirectory);
  if (!active) return;
  for (const name of active.names) delete active.servers[name];
  return { original: active.original, config: active.config };
}

/** Generated defaults must never be rediscovered as operator-owned MCP definitions after uninstall. */
export function ownedNativeMcpDataServerNames(configPath: string, stateDirectory: string): ReadonlySet<string> {
  const receipt = readReceipt(configPath, stateDirectory);
  if (!receipt) return new Set();
  const config: unknown = JSON5.parse(fs.readFileSync(configPath, 'utf8'));
  const servers = record(config) && record(config.mcp) && record(config.mcp.servers) ? config.mcp.servers : {};
  return new Set(receipt.entries.filter(entry => entry.kind !== 'config' &&
    Object.hasOwn(servers, entry.name) && matchesServerReceipt(entry, servers[entry.name])).map(entry => entry.name));
}

/** Resolve only the active managed configuration projected for this server. */
export function resolveActiveNativeMcpData(configPath: string, stateDirectory: string, serverName: string) {
  const receipt = readReceipt(configPath, stateDirectory);
  const config: unknown = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const plugins = record(config) && record(config.plugins) ? config.plugins : undefined;
  const mcp = record(config) && record(config.mcp) ? config.mcp : undefined;
  const servers = record(mcp?.servers) ? mcp.servers : undefined;
  const server = servers && Object.hasOwn(servers, serverName) ? servers[serverName] : undefined;
  if (!receipt || !plugins || plugins.enabled === false || !record(server) ||
      server.enabled === false || typeof server.command !== 'string' || !record(server.env))
    throw new Error('Managed App data is unavailable');
  const serverHash = digest(server);
  const entries = receipt.entries.filter(entry =>
    entry.kind === 'server' && entry.name === serverName && matchesServerReceipt(entry, server, serverHash));
  const [entry] = entries;
  if (entry?.kind !== 'server' || !entries.every(candidate => candidate.kind === 'server' &&
    candidate.owner === entry.owner && candidate.dataId === entry.dataId))
    throw new Error('Managed App data is unavailable');
  const plugin = record(plugins.entries) && Object.hasOwn(plugins.entries, entry.owner)
    ? plugins.entries[entry.owner] : undefined;
  const directory = nativeMcpDataDirectory(stateDirectory, entry.owner);
  if (!record(plugin) || plugin.enabled === false || !record(plugin.config) ||
      plugin.config.dataDirectory !== directory || server.env.PLUGIN_DATA !== directory ||
      (Array.isArray(plugins.allow) && plugins.allow.length > 0 && !plugins.allow.includes(entry.owner)) ||
      (Array.isArray(plugins.deny) && plugins.deny.includes(entry.owner)) ||
      dataIdentity(stateDirectory, entry.owner, directory) !== entry.dataId)
    throw new Error('Managed App data is unavailable');
  return { directory, identity: JSON.stringify([entry.owner, entry.dataId, serverHash]) };
}

/** Replace only this package's matching launch definitions, including content from earlier installations. */
export function suspendNativeMcpDataServers(
  config: Record<string, unknown>, pluginIds: ReadonlySet<string>, stateDirectory: string,
  configPath: string, userServerNames: ReadonlySet<string>, packageServers: readonly PackageStdioMcpServer[] = [],
  options: { packageSuspensionId?: string; packageOnly?: boolean } = {},
): { receipt: string; names: string[] } | undefined {
  const previous = readReceipt(configPath, stateDirectory);
  const mcp = record(config.mcp) ? config.mcp : {};
  const servers: Record<string, unknown> = Object.assign(Object.create(null), record(mcp.servers) ? mcp.servers : {});
  const owned = new Map<string, Entry>();
  for (const entry of previous?.entries ?? []) {
    if (entry.kind === 'config' || entry.kind === 'disabled' || (options.packageOnly && entry.kind === 'server') ||
        !pluginIds.has(entry.owner) || userServerNames.has(entry.name) ||
        !Object.hasOwn(servers, entry.name) || !matchesServerReceipt(entry, servers[entry.name])) continue;
    if (!owned.has(entry.name)) owned.set(entry.name, entry);
  }
  const entries = (previous?.entries ?? []).filter(entry => entry.kind !== 'server' || !owned.has(entry.name));
  for (const entry of owned.values()) {
    if (entry.kind !== 'server') continue;
    entries.push(entry);
    const server = servers[entry.name];
    if (record(server) && server.enabled === false) continue;
    const marker = options.packageSuspensionId === undefined ? suspendedServer :
      { ...suspendedServer, suspensionId: options.packageSuspensionId };
    servers[entry.name] = marker;
    entries.push({ ...entry, hash: digest(marker) });
  }
  for (const { name, owner } of packageServers) {
    if (!pluginIds.has(owner) || userServerNames.has(name) || Object.hasOwn(servers, name)) continue;
    const marker = { enabled: false, suspensionId: options.packageSuspensionId ?? randomUUID() };
    const entry = { kind: 'suspension', owner, name, hash: digest(marker) } as const;
    servers[name] = marker;
    owned.set(name, entry);
    entries.push(entry);
  }
  if (!owned.size) return;
  if (entries.length > 4096) throw new Error('Managed MCP data receipt exceeds its limit');
  config.mcp = { ...mcp, servers };
  const receipt: Receipt = { version: 1, stateDirectory: path.resolve(stateDirectory), configPath: path.resolve(configPath), entries };
  return { receipt: JSON.stringify(receipt) + '\n', names: [...owned.keys()] };
}

/** Only a matching content digest withdraws our previous defaults; it grants no plugin authority. */
export function projectNativeMcpData(
  config: Record<string, unknown>, bindings: readonly NativeMcpDataBinding[], stateDirectory: string,
  configPath: string, userServerNames: ReadonlySet<string> = new Set(),
  options: {
    restoreOwners?: ReadonlySet<string>;
    packageSuspensionId?: string;
    retirePackageSuspensions?: boolean;
    declarations?: readonly NativeMcpDataDeclaration[];
  } = {},
): string | undefined {
  const previous = readReceipt(configPath, stateDirectory);
  if (!bindings.length && !previous) return;
  const plugins = record(config.plugins) ? config.plugins : {};
  const entries = record(plugins.entries) ? plugins.entries : {};
  const mcp = record(config.mcp) ? config.mcp : {};
  const servers: Record<string, unknown> = Object.assign(Object.create(null), record(mcp.servers) ? mcp.servers : {});
  const retained: Entry[] = [];
  const disabledServers = new Map<string, Extract<Entry, { dataId: string }>>();
  const suspended = new Map<string, { entry: Extract<Entry, { dataId: string }>; marker: SuspensionMarker }>();
  const packageSuspensions: Entry[] = [];
  for (const entry of previous?.entries ?? []) {
    if (entry.kind === 'suspension') {
      const marker = servers[entry.name];
      if (!userServerNames.has(entry.name) && record(marker) && digest(marker) === entry.hash) {
        retained.push(entry);
        if (options.retirePackageSuspensions || (options.restoreOwners?.has(entry.owner) &&
            (options.packageSuspensionId === undefined || marker.suspensionId === options.packageSuspensionId))) {
          delete servers[entry.name];
        } else {
          packageSuspensions.push(entry);
        }
      }
    } else if (entry.kind === 'disabled') {
      if (!userServerNames.has(entry.name) && Object.hasOwn(servers, entry.name) &&
          digest(servers[entry.name]) === entry.hash) {
        retained.push(entry);
        disabledServers.set(ownedServerKey(entry.owner, entry.dataId, entry.name), entry);
        delete servers[entry.name];
      }
    } else if (entry.kind === 'server') {
      if (!userServerNames.has(entry.name) && Object.hasOwn(servers, entry.name) && matchesServerReceipt(entry, servers[entry.name])) {
        retained.push(entry);
        const marker = servers[entry.name];
        if (isSuspensionMarker(marker)) {
          // A failed retry may only restore the suspension it published.
          if (options.restoreOwners?.has(entry.owner) && options.packageSuspensionId !== undefined &&
              marker.suspensionId !== options.packageSuspensionId) continue;
          if (!options.retirePackageSuspensions || marker.suspensionId === undefined)
            suspended.set(entry.name, { entry, marker });
        } else if (record(marker) && marker.enabled === false) {
          disabledServers.set(ownedServerKey(entry.owner, entry.dataId, entry.name), entry);
        }
        delete servers[entry.name];
      }
    } else {
      const plugin = entries[entry.owner], settings = record(plugin) && record(plugin.config) ? plugin.config : undefined;
      if (settings && Object.hasOwn(settings, 'dataDirectory') && digest(settings.dataDirectory) === entry.hash) {
        retained.push(entry);
        delete settings.dataDirectory;
      }
    }
  }
  const next: Receipt = { version: 1, stateDirectory: path.resolve(stateDirectory), configPath: path.resolve(configPath), entries: packageSuspensions };
  for (const binding of bindings) {
    assertPluginDataId(binding.pluginId);
    const directory = nativeMcpDataDirectory(stateDirectory, binding.pluginId);
    const dataId = dataIdentity(stateDirectory, binding.pluginId);
    const value = entries[binding.pluginId];
    const plugin = record(value) ? value : {};
    const settings = record(plugin.config) ? plugin.config : {};
    if (Object.hasOwn(settings, 'dataDirectory') && settings.dataDirectory !== directory) continue;
    if (!Object.hasOwn(settings, 'dataDirectory')) {
      settings.dataDirectory = directory;
      next.entries.push({ kind: 'config', owner: binding.pluginId, name: 'dataDirectory', dataId, hash: digest(directory) });
    }
    entries[binding.pluginId] = { ...plugin, config: settings };
    for (const [name, definition] of Object.entries(binding.servers)) {
      if (userServerNames.has(name) || Object.hasOwn(servers, name)) continue;
      const suspension = suspended.get(name);
      if (suspension?.entry.owner === binding.pluginId && suspension.entry.dataId === dataId &&
          !options.restoreOwners?.has(binding.pluginId)) {
        servers[name] = suspension.marker;
        next.entries.push(suspension.entry);
        continue;
      }
      const server = {
        ...definition,
        ...(disabledServers.has(ownedServerKey(binding.pluginId, dataId, name)) ? { enabled: false } : {}),
        env: { ...(record(definition.env) ? definition.env : {}), PLUGIN_DATA: directory },
      };
      servers[name] = server;
      next.entries.push({ kind: 'server', owner: binding.pluginId, name, dataId, hash: digest(server) });
    }
  }
  // An inactive provider may still be installed. Preserve its user's switch as
  // a native disable-only override until its matching launch definition returns.
  for (const entry of disabledServers.values()) {
    if (Object.hasOwn(servers, entry.name) || !options.declarations?.some(declaration =>
      declaration.pluginId === entry.owner && declaration.names.includes(entry.name))) continue;
    servers[entry.name] = suspendedServer;
    next.entries.push({ ...entry, kind: 'disabled', hash: digest(suspendedServer) });
  }
  config.plugins = { ...plugins, entries };
  config.mcp = { ...mcp, servers };
  // The receipt leads config publication: retain only old values actually observed
  // before this write, so a crash at that boundary can still withdraw either result.
  for (const entry of retained) if (!next.entries.some(item => item.kind === entry.kind && item.owner === entry.owner &&
      item.name === entry.name && item.hash === entry.hash)) next.entries.push(entry);
  if (next.entries.length > 4096) throw new Error('Managed MCP data receipt exceeds its limit');
  return JSON.stringify(next) + '\n';
}

/** Publish the small hash-only receipt before config; rollback it if the config publication fails. */
export function publishNativeMcpDataReceipt(configPath: string, content: string | undefined, publish: () => void): void {
  if (content === undefined) return publish();
  const file = receiptPath(configPath);
  let before: string | undefined;
  try { before = fs.readFileSync(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const write = (value: string) => {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try { fs.writeFileSync(temporary, value, { mode: 0o600, flag: 'wx' }); fs.renameSync(temporary, file); }
    finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  };
  if (before === content) return publish();
  write(content);
  try { publish(); }
  catch (error) {
    try { if (before === undefined) fs.unlinkSync(file); else write(before); }
    catch { throw new Error('Configuration publication failed and its managed MCP data receipt could not be restored', { cause: error }); }
    throw error;
  }
}
