/**
 * Resolves ACPX plugin config from raw user configuration. It locates the
 * plugin root, injects optional MCP bridge servers, and applies runtime defaults.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { formatPluginConfigIssue } from 'openclaw/plugin-sdk/extension-shared';
import { resolveStateDir } from 'openclaw/plugin-sdk/state-paths';
import {
  isRecord,
  normalizeLowercaseStringOrEmpty,
} from 'openclaw/plugin-sdk/string-coerce-runtime';

import { expandBundledAgentCommandValue } from './command-tokens.js';
import type {
  AcpxMcpServer,
  AcpxNonInteractivePermissionPolicy,
  AcpxPermissionMode,
  AcpxPluginConfig,
  McpServerConfig,
  ResolvedAcpxPluginConfig,
} from './config-schema.js';
import { AcpxPluginConfigSchema, DEFAULT_ACPX_TIMEOUT_SECONDS } from './config-schema.js';
import { resolveAcpxPluginRoot } from './plugin-root.mjs';
export { type ResolvedAcpxPluginConfig } from './config-schema.js';
export { resolveAcpxPluginRoot } from './plugin-root.mjs';

const ACPX_PLUGIN_TOOLS_MCP_SERVER_NAME = 'openclaw-plugin-tools';
const ACPX_OPENCLAW_TOOLS_MCP_SERVER_NAME = 'openclaw-tools';
const requireFromHere = createRequire(import.meta.url);

const DEFAULT_PERMISSION_MODE: AcpxPermissionMode = 'approve-reads';
const DEFAULT_NON_INTERACTIVE_POLICY: AcpxNonInteractivePermissionPolicy = 'fail';

type ParseResult =
  { ok: true; value: AcpxPluginConfig | undefined } | { ok: false; message: string };

function parseAcpxPluginConfig(value: unknown): ParseResult {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  const parsed = AcpxPluginConfigSchema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, message: formatPluginConfigIssue(parsed.error.issues[0]) };
  }
  return {
    ok: true,
    value: parsed.data as AcpxPluginConfig,
  };
}

export function resolveOpenClawRoot(currentRoot: string): string {
  if (
    path.basename(currentRoot) === 'acpx' &&
    path.basename(path.dirname(currentRoot)) === 'extensions'
  ) {
    const parent = path.dirname(path.dirname(currentRoot));
    if (path.basename(parent) === 'dist') {
      return path.dirname(parent);
    }
    return parent;
  }
  // An externally installed acpx package sits outside the host tree, so locate the host from its launcher.
  return resolveHostPackageRoot(process.argv[1]) ?? path.resolve(currentRoot, '..');
}

function resolveHostPackageRoot(argv1: string | undefined): string | null {
  if (!argv1) {
    return null;
  }
  let cursor: string;
  try {
    cursor = path.dirname(fs.realpathSync(argv1));
  } catch {
    return null;
  }
  for (;;) {
    try {
      const manifest: unknown = JSON.parse(
        fs.readFileSync(path.join(cursor, 'package.json'), 'utf8'),
      );
      if (isRecord(manifest) && manifest.name === 'openclaw') {
        return cursor;
      }
    } catch {
      // Directories without a readable package.json are not the host root.
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return null;
    }
    cursor = parent;
  }
}

function resolveTsxImportSpecifier(): string {
  try {
    return requireFromHere.resolve('tsx');
  } catch {
    return 'tsx';
  }
}

function resolvePluginToolsMcpServerConfig(moduleUrl: string = import.meta.url): McpServerConfig {
  const pluginRoot = resolveAcpxPluginRoot(moduleUrl);
  const openClawRoot = resolveOpenClawRoot(pluginRoot);
  const distEntry = path.join(openClawRoot, 'dist', 'mcp', 'plugin-tools-serve.js');
  if (fs.existsSync(distEntry)) {
    return {
      command: process.execPath,
      args: [distEntry],
    };
  }
  const sourceEntry = path.join(openClawRoot, 'src', 'mcp', 'plugin-tools-serve.ts');
  return {
    command: process.execPath,
    args: ['--import', resolveTsxImportSpecifier(), sourceEntry],
  };
}

function resolveOpenClawToolsMcpServerConfig(moduleUrl: string = import.meta.url): McpServerConfig {
  const pluginRoot = resolveAcpxPluginRoot(moduleUrl);
  const openClawRoot = resolveOpenClawRoot(pluginRoot);
  const distEntry = path.join(openClawRoot, 'dist', 'mcp', 'openclaw-tools-serve.js');
  if (fs.existsSync(distEntry)) {
    return {
      command: process.execPath,
      args: [distEntry],
    };
  }
  const sourceEntry = path.join(openClawRoot, 'src', 'mcp', 'openclaw-tools-serve.ts');
  return {
    command: process.execPath,
    args: ['--import', resolveTsxImportSpecifier(), sourceEntry],
  };
}

function resolveConfiguredMcpServers(params: {
  mcpServers?: Record<string, McpServerConfig>;
  pluginToolsMcpBridge: boolean;
  openClawToolsMcpBridge: boolean;
  moduleUrl?: string;
}): Record<string, McpServerConfig> {
  const resolved = { ...params.mcpServers };
  if (params.pluginToolsMcpBridge && resolved[ACPX_PLUGIN_TOOLS_MCP_SERVER_NAME]) {
    throw new Error(
      `mcpServers.${ACPX_PLUGIN_TOOLS_MCP_SERVER_NAME} is reserved when pluginToolsMcpBridge=true`,
    );
  }
  if (params.openClawToolsMcpBridge && resolved[ACPX_OPENCLAW_TOOLS_MCP_SERVER_NAME]) {
    throw new Error(
      `mcpServers.${ACPX_OPENCLAW_TOOLS_MCP_SERVER_NAME} is reserved when openClawToolsMcpBridge=true`,
    );
  }
  if (params.pluginToolsMcpBridge) {
    resolved[ACPX_PLUGIN_TOOLS_MCP_SERVER_NAME] = resolvePluginToolsMcpServerConfig(
      params.moduleUrl,
    );
  }
  if (params.openClawToolsMcpBridge) {
    resolved[ACPX_OPENCLAW_TOOLS_MCP_SERVER_NAME] = resolveOpenClawToolsMcpServerConfig(
      params.moduleUrl,
    );
  }
  return resolved;
}

/** Convert OpenClaw MCP server config into ACPX runtime MCP server entries. */
export function toAcpMcpServers(mcpServers: Record<string, McpServerConfig>): AcpxMcpServer[] {
  return Object.entries(mcpServers).map(([name, server]) => ({
    name,
    command: server.command,
    args: [...(server.args ?? [])],
    env: Object.entries(server.env ?? {}).map(([envName, value]) => ({
      name: envName,
      value,
    })),
  }));
}

/** Validate and normalize raw ACPX plugin config for runtime startup. */
export function resolveAcpxPluginConfig(params: {
  rawConfig: unknown;
  workspaceDir?: string;
  stateDir?: string;
  moduleUrl?: string;
}): ResolvedAcpxPluginConfig {
  const parsed = parseAcpxPluginConfig(params.rawConfig);
  if (!parsed.ok) {
    throw new Error(parsed.message);
  }
  const normalized = parsed.value ?? {};
  const workspaceDir = params.workspaceDir?.trim() || process.cwd();
  const fallbackCwd = workspaceDir;
  const cwd = path.resolve(normalized.cwd?.trim() || fallbackCwd);
  const stateDir = path.resolve(
    normalized.stateDir?.trim() || path.join(params.stateDir ?? resolveStateDir(), 'acpx'),
  );
  const pluginToolsMcpBridge = normalized.pluginToolsMcpBridge === true;
  const openClawToolsMcpBridge = normalized.openClawToolsMcpBridge === true;
  const mcpServers = resolveConfiguredMcpServers({
    mcpServers: normalized.mcpServers,
    pluginToolsMcpBridge,
    openClawToolsMcpBridge,
    moduleUrl: params.moduleUrl,
  });
  const pluginRoot = resolveAcpxPluginRoot(params.moduleUrl);
  const agentCommandPaths = {
    nodeExecutable: process.execPath,
    pluginRoot,
    openClawRoot: resolveOpenClawRoot(pluginRoot),
  };
  const agents = Object.fromEntries(
    Object.entries(normalized.agents ?? {}).flatMap(([name, entry]) => {
      const normalizedName = normalizeLowercaseStringOrEmpty(name);
      return normalizedName
        ? [
            [
              normalizedName,
              [entry.command, ...(entry.args ?? [])].map(value =>
                expandBundledAgentCommandValue(value, agentCommandPaths),
              ),
            ],
          ]
        : [];
    }),
  );

  return {
    cwd,
    stateDir,
    probeAgent: normalized.probeAgent,
    startupProbe: normalized.startupProbe ?? false,
    diagnosticAgents: normalized.diagnosticAgents ?? [],
    claudeExecutable: normalized.claudeExecutable,
    permissionMode: normalized.permissionMode ?? DEFAULT_PERMISSION_MODE,
    nonInteractivePermissions:
      normalized.nonInteractivePermissions ?? DEFAULT_NON_INTERACTIVE_POLICY,
    pluginToolsMcpBridge,
    openClawToolsMcpBridge,
    timeoutSeconds: normalized.timeoutSeconds ?? DEFAULT_ACPX_TIMEOUT_SECONDS,
    mcpServers,
    agents,
  };
}
