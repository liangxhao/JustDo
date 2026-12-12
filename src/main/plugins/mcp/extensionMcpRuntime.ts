import { execFile } from 'child_process';
import { promisify } from 'util';

import { buildTrustedCertificatePreload } from '../../core/network/trustedCertificates';
import { requireOpenClawCliExecutable } from '../../openclaw/runtime/launch/cliNodeRuntime';
import type { OpenClawEngineManager } from '../../openclaw/runtime/openclawEngineManager';

const OUTPUT_PREFIX = 'JUSTDO_EXTENSION_MCP=';
const PROBE_PROXY_ENV = 'MCP_PROBE_PROXY_ENV';
const PROBE_PROXY_KEYS = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS'] as const;

// Use native metadata, ownership and transports without loading plugin entry modules.
export const EXTENSION_MCP_SCRIPT = String.raw`
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const proxyEnvironment = process.env.${PROBE_PROXY_ENV};
delete process.env.${PROBE_PROXY_ENV};
const dist = path.join(process.cwd(), 'dist');
const files = fs.readdirSync(dist);
const load = async (prefix, name) => {
  for (const file of files.filter(file => file.startsWith(prefix) && /\.m?js$/.test(file))) {
    const module = await import(pathToFileURL(path.join(dist, file)).href);
    const fn = Object.values(module).find(value => typeof value === 'function' && value.name === name);
    if (fn) return fn;
  }
  throw new Error('Native MCP export unavailable: ' + name);
};
const mode = process.env.JUSTDO_EXTENSION_MCP_MODE;
const configReadOptions = { pluginValidation: 'core-only', observe: false };
let coldStorageDefaultSource;
const isUpgradeProjectionIssue = ({ pathSegments, message }) => {
  if (!Array.isArray(pathSegments)) return false;
  const location = pathSegments.join('.');
  // Native core diagnostics group unknown keys on one object. Admit only the
  // individual retired keys owned by the subsequent application projection.
  return (message === 'Unrecognized key: "heartbeat"' &&
      (location === 'agents.defaults' || location === 'agents.entries.main')) ||
    (message === 'Unrecognized key: "workshop"' && location === 'skills') ||
    (message === 'Unrecognized key: "allowPromptInjection"' && pathSegments.length === 4 &&
      pathSegments[0] === 'plugins' && pathSegments[1] === 'entries' && pathSegments[3] === 'hooks');
};
const readAuthoredConfig = async () => {
  if (mode === 'config-sync-data') {
    try {
      // The bundled config IO entry exposes the same reader without the mutation SDK.
      const { readConfigFileSnapshotForWrite } = await import(pathToFileURL(path.join(dist, 'io.runtime.js')).href);
      return await readConfigFileSnapshotForWrite(configReadOptions);
    } catch {
      // Config metadata can still be read when native write ownership is unavailable.
    }
  }
  const readSnapshot = await load('io.runtime-', 'readConfigFileSnapshot');
  return { snapshot: await readSnapshot(configReadOptions) };
};
const readConfig = async () => {
  if (mode === 'config-sync-data' || mode === 'config-sync-list') {
    // Managed plugin settings are projected after this metadata read.
    const { snapshot, writeOptions } = await readAuthoredConfig();
    // Upgrade projection owns schema changes. The native reader only publishes
    // these source views after successfully resolving the authored configuration.
    const authored = snapshot.authoredConfig;
    if (!snapshot.valid && (!authored || !snapshot.sourceConfigBeforeMigrations ||
        !snapshot.issues.length || !snapshot.issues.every(isUpgradeProjectionIssue))) {
      throw new Error('Could not resolve native config for MCP metadata');
    }
    const coldStorage = authored?.session?.maintenance?.coldStorage;
    const includes = Object.entries(writeOptions?.includeFileHashesForWrite ?? {}).map(([file, sha256]) =>
      ({ file, target: writeOptions.includeFileTargetsForWrite?.[file], sha256 }));
    if (authored && typeof snapshot.raw === 'string' && includes.length && includes.every(include => include.target) &&
        (coldStorage === undefined || (coldStorage && !Object.hasOwn(coldStorage, 'enabled')))) {
      try {
        coldStorageDefaultSource = {
          rootPath: snapshot.path, rootTarget: fs.realpathSync.native(snapshot.path),
          rootSha256: createHash('sha256').update(snapshot.raw).digest('hex'), includes,
        };
      } catch {
        // The optional projection requires a current resolved source.
      }
    }
    return snapshot.valid ? snapshot.config : snapshot.resolved;
  }
  const { captureRuntimeConfigAsyncReader } = await import(
    pathToFileURL(path.join(dist, 'plugin-sdk/runtime-config-snapshot.js')).href
  );
  return await captureRuntimeConfigAsyncReader()();
};
const cfg = await readConfig();
const resolveWorkspace = await load('control-plane-workspace-', 'resolvePluginControlPlaneWorkspace');
const loadRegistry = await load('manifest-registry-', 'loadPluginManifestRegistryCore');
const { workspaceDir } = resolveWorkspace({ config: cfg });
const manifestRegistry = loadRegistry({ config: cfg, workspaceDir });

if (mode === 'package-stdio') {
  const { pluginIds, installPath, workspaceDirs } = JSON.parse(process.env.JUSTDO_EXTENSION_MCP_ID);
  const canonical = value => {
    if (typeof value !== 'string' || !path.isAbsolute(value)) return;
    try { return fs.realpathSync.native(value); } catch {}
  };
  const root = canonical(installPath);
  const targets = new Set(pluginIds);
  const selected = new Map();
  const otherNames = new Set();
  if (root) {
    const loadMcp = await load('bundle-mcp-', 'loadEnabledBundleMcpConfig');
    const resolveTransport = await load('mcp-transport-config-', 'resolveMcpTransportConfig');
    for (const directory of new Set([workspaceDir, undefined, ...workspaceDirs])) {
      if (directory && directory !== workspaceDir && !fs.existsSync(path.join(directory, '.openclaw', 'extensions'))) continue;
      const registry = directory === workspaceDir ? manifestRegistry
        : loadRegistry({ config: cfg, workspaceDir: directory });
      const bundle = loadMcp({ cfg, manifestRegistry: registry, workspaceDir: directory });
      for (const [name, owner] of Object.entries(bundle.pluginIdsByServer)) {
        if (Object.hasOwn(cfg.mcp?.servers ?? {}, name)) continue;
        if (!targets.has(owner)) {
          otherNames.add(name);
          continue;
        }
        const plugin = registry.plugins.find(entry => entry.id === owner);
        const pluginRoot = canonical(plugin?.rootDir);
        if (!pluginRoot || path.relative(root, pluginRoot) !== '') {
          otherNames.add(name);
          continue;
        }
        const server = resolveTransport(name, bundle.config.mcpServers[name], { logWarnings: false });
        const cwd = server?.kind === 'stdio' ? canonical(server.cwd) : undefined;
        const relative = cwd === undefined ? undefined : path.relative(root, cwd);
        if (relative !== undefined && relative !== '..' && !relative.startsWith('..' + path.sep)
            && !path.isAbsolute(relative)) selected.set(name, owner);
      }
    }
  }
  process.stdout.write('${OUTPUT_PREFIX}' + JSON.stringify(
    Array.from(selected, ([name, owner]) => ({ name, owner })).filter(({ name }) => !otherNames.has(name)),
  ));
} else if (mode === 'data' || mode === 'config-sync-data') {
  const candidates = manifestRegistry.plugins.flatMap(plugin => {
    if (plugin.format === 'bundle' || !plugin.mcpServers) return [];
    const names = Object.entries(plugin.mcpServers).filter(([, server]) =>
      server && typeof server.command === 'string' &&
      server.env?.PLUGIN_DATA === '\${PLUGIN_DATA}').map(([name]) => name);
    return names.length ? [{ pluginId: plugin.id, names }] : [];
  });
  const bundle = candidates.length
    ? (await load('bundle-mcp-', 'loadEnabledBundleMcpConfig'))({ cfg, manifestRegistry, workspaceDir })
    : null;
  const bindings = candidates.flatMap(({ pluginId, names }) => {
    const owned = names.filter(name => bundle.pluginIdsByServer[name] === pluginId);
    return owned.length ? [{ pluginId,
      servers: Object.fromEntries(owned.map(name => [name, bundle.config.mcpServers[name]])) }] : [];
  });
  const declarations = candidates.flatMap(({ pluginId, names }) => {
    const retained = names.filter(name => !bundle.pluginIdsByServer[name] || bundle.pluginIdsByServer[name] === pluginId);
    return retained.length ? [{ pluginId, names: retained }] : [];
  });
  process.stdout.write('${OUTPUT_PREFIX}' + JSON.stringify(mode === 'config-sync-data'
    ? { bindings, declarations, coldStorageDefaultSource }
    : { bindings, declarations }));
} else {
  await runServerOperation();
}

async function runServerOperation() {
  const loadMcp = await load('bundle-mcp-', 'loadEnabledBundleMcpConfig');
  const mergeMcp = await load('bundle-mcp-config-', 'loadMergedBundleMcpConfig');
  const resolveTransport = await load('mcp-transport-config-', 'resolveMcpTransportConfig');
  const redactError = await load('mcp-error-', 'redactMcpDiagnosticError');
  const bundle = loadMcp({ cfg, manifestRegistry, workspaceDir });
  const loaded = mergeMcp({ cfg, manifestRegistry, workspaceDir });
  const inspectBundle = await load('bundle-mcp-', 'inspectBundleMcpRuntimeSupport');
  const inspectNative = await load('bundle-mcp-', 'inspectNativePluginMcpRuntimeSupport');
  const inspected = manifestRegistry.plugins.flatMap(plugin => {
      const support = plugin.format === 'bundle' && plugin.bundleFormat
        ? inspectBundle({ pluginId: plugin.id, rootDir: plugin.rootDir, bundleFormat: plugin.bundleFormat })
        : plugin.mcpServers ? inspectNative({ rootDir: plugin.rootDir, mcpServers: plugin.mcpServers }) : null;
      return support ? [{ plugin, support }] : [];
  });
  const declaredOwners = new Map();
  for (const { plugin, support } of inspected) {
    for (const name of [...support.supportedServerNames, ...support.unsupportedServerNames]) {
      const owners = declaredOwners.get(name) ?? new Set();
      owners.add(plugin.id); declaredOwners.set(name, owners);
    }
  }
  const ownsServer = (plugin, name) => {
    const owner = bundle.pluginIdsByServer[name];
    if (owner === plugin.id) return true;
    const override = cfg.mcp?.servers?.[name];
    // An explicit native connection override is independent of plugin enablement.
    // Attribute it only when the manifest declaration is unique and no other active owner wins.
    return !!(!owner && declaredOwners.get(name)?.size === 1 && override &&
      (typeof override.command === 'string' || typeof override.url === 'string'));
  };
  const resolveDefinition = (name) => {
    if (Object.hasOwn(loaded.config.mcpServers, name)) return loaded.config.mcpServers[name];
    const override = cfg.mcp?.servers?.[name];
    const disableOnly = override && typeof override === 'object' && !Array.isArray(override) &&
      override.enabled === false && Object.keys(override).length === 1;
    return !disableOnly && override ? override : bundle.config.mcpServers[name];
  };
  if (mode === 'list' || mode === 'config-sync-list') {
    const inventory = inspected.flatMap(({ plugin, support }) => {
      const stdio = new Set(support.stdioServerNames);
      return [{ plugin: { id: plugin.id, name: plugin.name, description: plugin.description,
        format: plugin.format, origin: plugin.origin },
        mcpServers: [...support.supportedServerNames, ...support.unsupportedServerNames].map(name => {
          const owned = ownsServer(plugin, name);
          const effective = owned && Object.hasOwn(loaded.config.mcpServers, name);
          const definition = owned ? resolveDefinition(name) : null;
          const transport = definition ? resolveTransport(name, definition, { logWarnings: false }) : null;
          return { name, hasStdioTransport: stdio.has(name), unsupported: effective ? !transport : support.unsupportedServerNames.includes(name),
            enabled: effective && loaded.config.mcpServers[name]?.enabled !== false,
            toggleable: owned && !!transport,
            configurable: !!owned || (!bundle.pluginIdsByServer[name] && declaredOwners.get(name)?.size === 1),
            transportType: transport?.transportType === 'streamable-http' ? 'http' : transport?.transportType,
            connectionSummary: transport?.description,
            connectionTimeoutMs: transport?.connectionTimeoutMs,
            requestTimeoutMs: transport?.requestTimeoutMs,
          };
        }) }];
    });
    process.stdout.write('${OUTPUT_PREFIX}' + JSON.stringify(inventory));
  } else {
    const id = process.env.JUSTDO_EXTENSION_MCP_ID;
    const match = inspected.flatMap(({ plugin, support }) =>
      [...support.supportedServerNames, ...support.unsupportedServerNames]
        .filter(name => (ownsServer(plugin, name) ||
          (mode === 'settings' && !bundle.pluginIdsByServer[name] && declaredOwners.get(name)?.size === 1)) &&
          'extension:' + plugin.id + ':' + name === id)
        .map(name => ({ name, plugin })))[0];
    if (!match) throw new Error('Extension MCP server is unavailable');
    const { name } = match;
    const definition = resolveDefinition(name);
    if (mode === 'settings') {
      const buildSchema = await load('schema-', 'buildConfigSchemaCore');
      const hints = buildSchema().uiHints;
      const wrap = server => ({ mcp: { servers: { [name]: server } } });
      const redact = await load('redact-snapshot-', 'redactConfigObject');
      const redacted = definition ? redact(wrap(definition), hints).mcp.servers[name] : null;
      process.stdout.write('${OUTPUT_PREFIX}' + JSON.stringify(redacted));
    } else {
      const transport = definition && resolveTransport(name, definition, { logWarnings: false });
      if (!transport) throw new Error('Extension MCP transport is unsupported');
      const preparation = loaded.prepareDataDirsByServer?.[name] ??
        (definition === bundle.config.mcpServers[name] ? bundle.prepareDataDirsByServer?.[name] : undefined);
      const { createSessionMcpRuntime } = await import(pathToFileURL(path.join(dist, 'agents/agent-bundle-mcp-runtime.js')).href);
      // Native config is resolved above using inherited env. Only this HTTP test gets the proxy capability.
      if (mode === 'probe' && transport.kind === 'http' && proxyEnvironment) {
        Object.assign(process.env, JSON.parse(proxyEnvironment));
        const require = createRequire(pathToFileURL(path.join(process.cwd(), 'package.json')));
        ${buildTrustedCertificatePreload()}
      }
      // Explicit diagnostics use an isolated native connection, without changing saved enablement.
      const runtime = createSessionMcpRuntime({ sessionId: 'justdo-extension-mcp-probe', workspaceDir, cfg,
        loaded: { mcpServers: { [name]: { ...definition, connectionTimeoutMs: 8000, requestTimeoutMs: 3000 } },
          diagnostics: [], prepareDataDirsByServer: preparation ? { [name]: preparation } : {} },
      });
      const startedAt = Date.now();
      // Retire the native runtime before the outer process timeout can interrupt cleanup.
      const deadline = setTimeout(() => { void runtime.dispose().catch(() => undefined); }, 15000);
      let result;
      try {
        const catalog = await runtime.getCatalog();
        const server = catalog.servers[name];
        if (!server) throw new Error(catalog.diagnostics?.[0]?.message || 'MCP connection failed');
        if (mode === 'read') result = await runtime.readResource(name, process.env.JUSTDO_EXTENSION_MCP_URI);
        else {
          const resources = server.resources ? await runtime.listResources(name) : [];
          const prompts = server.prompts ? await runtime.listPrompts(name) : [];
          result = { available: true, latencyMs: Date.now() - startedAt,
            tools: catalog.tools.filter(tool => tool.serverName === name).map(tool => ({
              name: tool.toolName, title: tool.title, description: tool.description,
              inputSchema: tool.inputSchema, outputSchema: tool.outputSchema,
              uiResourceUri: tool.uiResourceUri,
            })), resources, prompts,
            capabilities: { tools: Boolean(server.tools), resources: Boolean(server.resources), prompts: Boolean(server.prompts) },
          };
        }
      } catch (error) {
        if (mode === 'read') throw error;
        result = { available: false, tools: [], resources: [], prompts: [], latencyMs: Date.now() - startedAt, error: redactError(error) };
      } finally {
        clearTimeout(deadline);
        await runtime.dispose();
        await runtime.joinCleanup?.();
      }
      process.stdout.write('${OUTPUT_PREFIX}' + JSON.stringify(result));
    }
  }
}
`;

export type ExtensionMcpCommandRunner = (
  executable: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => Promise<{ stdout: string }>;

const execFileAsync = promisify(execFile);
const runCommand: ExtensionMcpCommandRunner = async (executable, args, options) => {
  const mode = options.env.JUSTDO_EXTENSION_MCP_MODE;
  try {
    const result = await execFileAsync(executable, args, {
      ...options,
      encoding: 'utf8',
      maxBuffer: 4_000_000,
      // Startup data projection can load a cold native manifest inventory.
      timeout: mode === 'data' || mode === 'config-sync-data' ? 120_000 : 30_000,
      windowsHide: true,
    });
    return { stdout: result.stdout };
  } catch {
    // Child process errors include its environment and stderr; never expose credentials.
    throw new Error('Native extension MCP operation failed');
  }
};

export const runExtensionMcpOperation = async <T>(
  manager: OpenClawEngineManager,
  mode: 'list' | 'probe' | 'read' | 'settings' | 'data' | 'package-stdio' | 'config-sync-data' | 'config-sync-list',
  id = '',
  uri = '',
  runner: ExtensionMcpCommandRunner = runCommand,
): Promise<T> => {
  const cli = await manager.buildCliEnvironment();
  const env = Object.fromEntries(Object.entries(cli.env).filter(([key]) => key.toUpperCase() !== PROBE_PROXY_ENV));
  if (mode === 'probe') {
    const network = manager.buildOutboundProxyEnvironment(cli.env);
    if (network.HTTP_PROXY !== cli.env.HTTP_PROXY) {
      env[PROBE_PROXY_ENV] = JSON.stringify(Object.fromEntries(PROBE_PROXY_KEYS.map(key => [key, network[key]])));
    }
  }
  const result = await runner(
    requireOpenClawCliExecutable(cli.env),
    ['--input-type=module', '-e', EXTENSION_MCP_SCRIPT],
    {
      cwd: cli.runtimeRoot,
      env: {
        ...env,
        ELECTRON_RUN_AS_NODE: '1',
        JUSTDO_EXTENSION_MCP_MODE: mode,
        JUSTDO_EXTENSION_MCP_ID: id,
        JUSTDO_EXTENSION_MCP_URI: uri,
      },
    },
  );
  const offset = result.stdout.lastIndexOf(OUTPUT_PREFIX);
  if (offset < 0) throw new Error('Native extension MCP returned no result');
  return JSON.parse(result.stdout.slice(offset + OUTPUT_PREFIX.length)) as T;
};
