import fs from 'fs';
import JSON5 from 'json5';
import path from 'path';

import { getExtensionManagement, PluginHubScope } from '../../../shared/plugins/management';
import type { ExtensionProvidedMcpServer } from '../../../shared/plugins/mcp';
import { nativeDisabledMcpServerNames } from '../../openclaw/config/plugins/nativeMcpOverrides';
import type { OpenClawEngineManager } from '../../openclaw/runtime/openclawEngineManager';
import type { NativeMcpDataBinding, NativeMcpDataDeclaration, PackageStdioMcpServer } from '../data/nativeMcpData';
import { type ExtensionMcpCommandRunner, runExtensionMcpOperation } from './extensionMcpRuntime';

type PluginInspectEntry = {
  plugin?: {
    id?: unknown;
    name?: unknown;
    description?: unknown;
    enabled?: unknown;
    status?: unknown;
    format?: unknown;
    origin?: unknown;
  };
  mcpServers?: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const parseExtensionMcpInventory = (value: unknown): ExtensionProvidedMcpServer[] => {
  if (!Array.isArray(value)) return [];

  return value.flatMap(rawEntry => {
    if (!isRecord(rawEntry)) return [];
    const entry = rawEntry as PluginInspectEntry;
    const plugin = entry.plugin;
    if (
      !plugin ||
      (plugin.format !== 'bundle' && plugin.format !== 'openclaw') ||
      typeof plugin.id !== 'string' ||
      !plugin.id.trim() ||
      !Array.isArray(entry.mcpServers)
    ) {
      return [];
    }

    const providerId = plugin.id.trim();
    const providerName =
      typeof plugin.name === 'string' && plugin.name.trim() ? plugin.name.trim() : providerId;
    const providerDescription =
      typeof plugin.description === 'string' ? plugin.description.trim() : '';

    return entry.mcpServers.flatMap(rawServer => {
      if (!isRecord(rawServer) || typeof rawServer.name !== 'string' || !rawServer.name.trim()) {
        return [];
      }
      const name = rawServer.name.trim();
      return [
        {
          id: `extension:${providerId}:${name}`,
          name,
          providerId,
          providerName,
          providerDescription,
          enabled:
            typeof rawServer.enabled === 'boolean'
              ? rawServer.enabled
              : plugin.enabled === true && plugin.status !== 'error',
          // Native inspection supports both stdio and HTTP; only this flag means unsupported.
          supported: rawServer.unsupported !== true,
          ...(typeof rawServer.toggleable === 'boolean'
            ? { toggleable: rawServer.toggleable }
            : {}),
          ...(typeof rawServer.configurable === 'boolean'
            ? { configurable: rawServer.configurable }
            : {}),
          ...(['stdio', 'sse', 'http'].includes(String(rawServer.transportType))
            ? { transportType: rawServer.transportType as 'stdio' | 'sse' | 'http' }
            : {}),
          ...(typeof rawServer.connectionSummary === 'string'
            ? { connectionSummary: rawServer.connectionSummary }
            : {}),
          ...(typeof rawServer.connectionTimeoutMs === 'number' &&
          Number.isFinite(rawServer.connectionTimeoutMs)
            ? { connectionTimeoutMs: rawServer.connectionTimeoutMs }
            : {}),
          ...(typeof rawServer.requestTimeoutMs === 'number' &&
          Number.isFinite(rawServer.requestTimeoutMs)
            ? { requestTimeoutMs: rawServer.requestTimeoutMs }
            : {}),
          scope:
            typeof plugin.origin === 'string'
              ? getExtensionManagement({ origin: plugin.origin }).scope
              : PluginHubScope.EXTENSION,
        },
      ];
    });
  });
};

const readExtensionMcpInventory = async (
  manager: OpenClawEngineManager,
  mode: 'list' | 'config-sync-list',
  commandRunner?: ExtensionMcpCommandRunner,
): Promise<ExtensionProvidedMcpServer[]> => {
  return parseExtensionMcpInventory(
    await runExtensionMcpOperation(manager, mode, '', '', commandRunner),
  );
};

export const discoverExtensionMcpServers = (
  manager: OpenClawEngineManager,
  commandRunner?: ExtensionMcpCommandRunner,
): Promise<ExtensionProvidedMcpServer[]> => readExtensionMcpInventory(manager, 'list', commandRunner);

/** Native metadata supplies selected identities and normalized launch paths, without loading extension code. */
export type NativeConfigSourceRevision = {
  rootPath: string;
  rootTarget: string;
  rootSha256: string;
  includes: readonly { file: string; target: string; sha256: string }[];
};

export type NativeMcpDataDiscovery = {
  bindings: readonly NativeMcpDataBinding[];
  declarations?: readonly NativeMcpDataDeclaration[];
  coldStorageDefaultSource?: NativeConfigSourceRevision;
};

export const discoverNativeMcpDataBindings = (
  manager: OpenClawEngineManager,
  purpose?: 'config-sync',
): Promise<NativeMcpDataDiscovery> =>
  runExtensionMcpOperation(manager, purpose === 'config-sync' ? 'config-sync-data' : 'data');

/** A single explicit native entry is resolved before OpenClaw tries bundle discovery. */
export const isNativePackageWithoutMcp = (
  stateDirectory: string,
  installPath: string,
  pluginIds: readonly string[],
): boolean => {
  if (pluginIds.length !== 1) return false;
  try {
    const root = fs.realpathSync(path.join(stateDirectory, 'extensions'));
    const directory = fs.realpathSync(installPath);
    if (path.relative(root, path.dirname(directory)) !== '' || !fs.lstatSync(installPath).isDirectory())
      return false;
    const packagePath = path.join(directory, 'package.json');
    const manifestPath = path.join(directory, 'openclaw.plugin.json');
    if (!fs.lstatSync(packagePath).isFile() || !fs.lstatSync(manifestPath).isFile()) return false;
    const pkg: unknown = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
    const manifest: unknown = JSON5.parse(fs.readFileSync(manifestPath, 'utf8'));
    const entries = isRecord(pkg) && isRecord(pkg.openclaw) ? pkg.openclaw.extensions : undefined;
    return Array.isArray(entries) && entries.length === 1 &&
      typeof entries[0] === 'string' && Boolean(entries[0].trim()) &&
      isRecord(manifest) && manifest.id === pluginIds[0] && isRecord(manifest.configSchema) &&
      !Object.hasOwn(manifest, 'mcpServers');
  } catch {
    return false;
  }
};

export const discoverPackageStdioMcpServers = (
  manager: OpenClawEngineManager,
  target: { pluginIds: readonly string[]; installPath: string; workspaceDirs: readonly string[] },
): Promise<PackageStdioMcpServer[]> =>
  runExtensionMcpOperation(manager, 'package-stdio', JSON.stringify(target));

const readNativeMcpConfig = (configPath: string, strict: boolean): unknown => {
  let config: unknown;
  try {
    const content = fs.readFileSync(configPath, 'utf8');
    config = JSON5.parse(content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    // Preserve the existing configuration recovery path for syntactically damaged files.
    if (!strict && error instanceof SyntaxError) return undefined;
    throw new Error('Native MCP configuration could not be read for ownership discovery');
  }
  if (strict && (!isRecord(config) ||
    (config.mcp !== undefined && (!isRecord(config.mcp) ||
      (config.mcp.servers !== undefined && !isRecord(config.mcp.servers)))))) {
    throw new Error('Native MCP configuration could not be read for ownership discovery');
  }
  return config;
};

export const readNativeMcpServerNames = (configPath: string, strict = false): ReadonlySet<string> => {
  const config = readNativeMcpConfig(configPath, strict);
  const servers =
    isRecord(config) && isRecord(config.mcp) && isRecord(config.mcp.servers)
      ? config.mcp.servers
      : {};
  return new Set(Object.keys(servers));
};

export const readNativeDisabledMcpServerNames = (configPath: string): ReadonlySet<string> =>
  nativeDisabledMcpServerNames(readNativeMcpConfig(configPath, true));

/** Only resolve extension ownership when native configuration has non-product entries to preserve. */
export const discoverExtensionMcpOverrideNames = async (
  manager: OpenClawEngineManager,
  userNames: ReadonlySet<string>,
  discover: typeof discoverExtensionMcpServers = discoverExtensionMcpServers,
): Promise<ReadonlySet<string>> => {
  const names = readNativeMcpServerNames(manager.getConfigPath());
  if (![...names].some(name => !userNames.has(name))) return new Set();
  return new Set((await discover(manager)).map(server => server.name));
};

export const discoverExtensionMcpOverrideNamesForConfigSync = (
  manager: OpenClawEngineManager,
  userNames: ReadonlySet<string>,
): Promise<ReadonlySet<string>> => discoverExtensionMcpOverrideNames(manager, userNames,
  manager => readExtensionMcpInventory(manager, 'config-sync-list'));
