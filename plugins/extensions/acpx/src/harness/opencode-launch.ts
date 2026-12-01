import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { parse,type ParseError } from 'jsonc-parser';

import { OPENCODE_ACP_WRAPPER_NAME } from '../command-line.js';
import { findOpenCodeExecutable } from '../opencode-readiness.js';
import type { ManagedAcpLaunch, ManagedAcpLaunchInput } from './managed-targets.js';
import {
  type NativeAcpPolicyInput,
  type NativeAcpPolicyLaunch,
  prepareNativeAcpHarnessLaunch,
} from './native-acp-launch.js';

export const OPENCODE_HARNESS_CLI_VERSION = '2.2.7';
const OPENAI_COMPATIBLE = '@opencode/ai/providers/openai-compatible';
const MAX_CONFIG_BYTES = 1024 * 1024;
const CONFIG_SUBSTITUTION = /\{(?:env|file):/u;
const LEGACY_PROVIDER_IDS = new Map([
  ['azure-cognitive-services', 'azure'],
  ['google-vertex-anthropic', 'google-vertex'],
]);
const execFileAsync = promisify(execFile);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

function requireConfiguredValue(
  value: unknown,
  env: NodeJS.ProcessEnv,
  providerId: string,
  field: 'API_KEY' | 'BASE_URL',
): string {
  const configured = typeof value === 'string' ? value : '';
  const reference = /^\{env:([A-Za-z_]\w*)\}$/u.exec(configured);
  let resolved: string | undefined = configured;
  if (reference) {
    const name = reference[1];
    const provider = providerId.toUpperCase().replace(/[.-]/gu, '_');
    const reserved = /^(?:OPENCLAW|JUSTDO|GATEWAY|AGENT_RUNTIME|ACP_MANAGED|RUNTIME_SERVICES|ELECTRON)(?:_|$)/u;
    if (name !== `OPENAI_${field}` && name !== `OPENCODE_${field}` &&
        (reserved.test(provider) || name !== `${provider}_${field}`))
      throw new Error('OpenCode requires a provider-owned environment variable.');
    resolved = env[name];
  } else if (CONFIG_SUBSTITUTION.test(configured)) {
    throw new Error('OpenCode requires a literal route or a provider-owned environment variable.');
  }
  if (!resolved?.trim() || /[\0\r\n]/u.test(resolved))
    throw new Error('OpenCode requires an explicit provider endpoint and credential.');
  return resolved;
}

function configuredEndpoint(value: unknown, env: NodeJS.ProcessEnv, providerId: string): URL {
  const endpoint = URL.parse(requireConfiguredValue(value, env, providerId, 'BASE_URL'));
  if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.hash)
    throw new Error('OpenCode requires an explicit HTTP(S) provider endpoint.');
  return endpoint;
}

async function readConfigFile(filename: string, optional: boolean): Promise<string | undefined> {
  try {
    const handle = await fs.open(filename, constants.O_RDONLY);
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile() || metadata.size > MAX_CONFIG_BYTES) throw new Error();
      const buffer = Buffer.alloc(MAX_CONFIG_BYTES + 1);
      const { bytesRead } = await handle.read({ buffer });
      if (bytesRead !== metadata.size) throw new Error();
      return buffer.toString('utf8', 0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
    throw new Error('OpenCode provider configuration is unavailable.');
  }
}

async function readUserConfigs(env: NodeJS.ProcessEnv): Promise<Record<string, unknown>[]> {
  const userHome = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir();
  const directory = env.OPENCODE_CONFIG_DIR || path.join(
    env.XDG_CONFIG_HOME || path.join(userHome, '.config'), 'opencode',
  );
  const explicit = env.OPENCODE_CONFIG;
  if (!path.isAbsolute(directory) || (explicit && !path.isAbsolute(explicit)))
    throw new Error('OpenCode requires an absolute configuration path.');
  // The native CLI layers both global files before the explicit and inline sources.
  const contents = await Promise.all([
    readConfigFile(path.join(directory, 'opencode.json'), true),
    readConfigFile(path.join(directory, 'opencode.jsonc'), true),
    explicit ? readConfigFile(explicit, false) : undefined,
    env.OPENCODE_CONFIG_CONTENT || undefined,
  ]);
  return contents.filter(content => content !== undefined).map(content => {
    try {
      if (Buffer.byteLength(content) <= MAX_CONFIG_BYTES) {
        const errors: ParseError[] = [];
        const value: unknown = parse(content.replace(/^\uFEFF/u, ''), errors, { allowTrailingComma: true });
        if (!errors.length && isRecord(value)) return value;
      }
    } catch {
      // Parser diagnostics may contain credentials or config contents.
    }
    throw new Error('OpenCode requires a valid JSON or JSONC provider configuration.');
  });
}

async function assertNoManagedConfig(env: NodeJS.ProcessEnv): Promise<void> {
  // The locked CLI gives machine/MDM config higher priority than inline policy.
  // Do not suppress the configured machine path to obtain a different policy.
  const programData = Object.entries(env).findLast(([key]) => key.toUpperCase() === 'PROGRAMDATA')?.[1];
  const machine = process.platform === 'win32' ? path.join(programData || 'C:\\ProgramData', 'opencode')
    : process.platform === 'darwin' ? '/Library/Application Support/opencode' : '/etc/opencode';
  const entries = await fs.readdir(machine).catch(error => {
    if (error?.code === 'ENOENT') return [];
    throw new Error('OpenCode machine configuration could not be verified.');
  });
  if (entries.length) throw new Error('The managed OpenCode runtime cannot isolate this machine configuration.');
  if (process.platform !== 'darwin') return;
  const preferences = '/Library/Managed Preferences';
  for (const directory of [preferences, path.join(preferences, os.userInfo().username)]) {
    const present = await fs.lstat(path.join(directory, 'ai.opencode.managed.plist')).then(() => true, error => {
      if (error?.code === 'ENOENT') return false;
      throw new Error('OpenCode managed preferences could not be verified.');
    });
    if (present) throw new Error('The managed OpenCode runtime cannot isolate this machine configuration.');
  }
}

function assertProviderAllowed(sources: readonly Record<string, unknown>[], providerId: string): void {
  const matches = (resource: unknown) => {
    if (typeof resource !== 'string') return false;
    if (resource === '*') return true;
    if (/[*?]/u.test(resource) || CONFIG_SUBSTITUTION.test(resource))
      throw new Error('The selected OpenCode provider uses an unsupported policy pattern.');
    return process.platform === 'win32' ? resource.toLowerCase() === providerId.toLowerCase()
      : resource === providerId;
  };
  const matchesLegacy = (resource: unknown) => matches(
    typeof resource === 'string' ? LEGACY_PROVIDER_IDS.get(resource) ?? resource : resource,
  );
  const rows = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
  let providerAllowed = true;
  let integrationAllowed = true;
  // Native policy precedence is reversed across documents and last-match within each document.
  for (const source of sources.toReversed()) {
    if (source.enabled_providers !== undefined) providerAllowed = rows(source.enabled_providers).some(matchesLegacy);
    if (rows(source.disabled_providers).some(matchesLegacy)) providerAllowed = false;
    const experimental = isRecord(source.experimental) ? source.experimental.policies : undefined;
    for (const statement of [...rows(experimental), ...rows(source.policies)]) {
      if (!isRecord(statement) || (statement.effect !== 'allow' && statement.effect !== 'deny')) continue;
      if (statement.action === 'provider.use' && matches(statement.resource))
        providerAllowed = statement.effect === 'allow';
      // Legacy integration-prefixed MCP/skill/plugin selectors never match a provider ID.
      if (statement.action === 'integration.use' && typeof statement.resource === 'string' &&
          !/^(?:mcp|skill|plugin):/u.test(statement.resource) && matches(statement.resource))
        integrationAllowed = statement.effect === 'allow';
    }
  }
  if (!providerAllowed || !integrationAllowed) throw new Error('The selected OpenCode provider is disabled.');
}

function configEntry(table: unknown, key: string): unknown {
  return isRecord(table) && Object.hasOwn(table, key) ? table[key] : undefined;
}

function selectedRoute(sources: readonly Record<string, unknown>[], providerId: string, selectedId: string) {
  let packageName: unknown;
  let settings: Record<string, unknown> = {};
  let credentialEndpoint: unknown;
  let selected: Record<string, unknown> | undefined;
  let limit: Record<string, unknown> = {};
  let tools: unknown;
  const legacyAlias = [...LEGACY_PROVIDER_IDS].find(([, current]) => current === providerId)?.[0];
  for (const source of sources) {
    const native = configEntry(source.providers, providerId);
    const provider = native === undefined ? configEntry(source.provider, providerId) : native;
    if (provider === undefined) {
      if (legacyAlias && configEntry(source.provider, legacyAlias) !== undefined)
        throw new Error('OpenCode requires an explicit route under the current provider ID.');
      continue;
    }
    if (!isRecord(provider)) throw new Error('The selected OpenCode provider is unavailable.');
    const layerPackage = native === undefined ? provider.npm : provider.package;
    const layerSettings = native === undefined ? provider.options : provider.settings;
    const layerModel = configEntry(provider.models, selectedId);
    if ((layerSettings !== undefined && !isRecord(layerSettings)) ||
        (layerModel !== undefined && !isRecord(layerModel)))
      throw new Error('The selected OpenCode route has an invalid configuration.');
    // A route mutation needs its own contract. Check every contributing definition.
    if (['canonical', 'request', 'body', 'headers'].some(key => Object.hasOwn(provider, key)) ||
        (layerSettings && Object.hasOwn(layerSettings, 'headers')) ||
        (layerModel && ((layerModel.id !== undefined && layerModel.id !== selectedId) ||
          (layerModel.modelID !== undefined && layerModel.modelID !== selectedId) ||
          ['provider', 'package', 'settings', 'options', 'body', 'headers'].some(key => Object.hasOwn(layerModel, key)))))
      throw new Error('The selected OpenCode model uses an unsupported route override.');
    if (layerPackage !== undefined) packageName = layerPackage;
    if (layerSettings) {
      settings = { ...settings, ...layerSettings };
      if (Object.hasOwn(layerSettings, 'apiKey')) credentialEndpoint = settings.baseURL;
    }
    if (layerModel) {
      selected = { ...selected, ...layerModel };
      if (isRecord(layerModel.limit)) limit = { ...limit, ...layerModel.limit };
      if (layerModel.tool_call !== undefined) tools = layerModel.tool_call;
      if (isRecord(layerModel.capabilities) && layerModel.capabilities.tools !== undefined)
        tools = layerModel.tool_call === false ? false : layerModel.capabilities.tools;
    }
  }
  if (packageName !== OPENAI_COMPATIBLE && packageName !== '@ai-sdk/openai-compatible')
    throw new Error('OpenCode requires its built-in OpenAI-compatible provider.');
  if (!selected || selected.disabled === true || tools === false)
    throw new Error('The selected OpenCode model must be configured for tool calls.');
  return { settings, credentialEndpoint, selected, limit };
}

function prepareConfig(sources: readonly Record<string, unknown>[], input: NativeAcpPolicyInput) {
  const configuredModel = sources.findLast(source => Object.hasOwn(source, 'model'))?.model;
  const modelId = isRecord(configuredModel) && typeof configuredModel.providerID === 'string' &&
    !configuredModel.providerID.includes('/') && typeof configuredModel.model === 'string' &&
    configuredModel.variant === undefined
    ? `${configuredModel.providerID}/${configuredModel.model}` : configuredModel;
  const selection = typeof modelId === 'string' &&
    /^([a-zA-Z0-9][\w.-]{0,127})\/([^\s\0#{}]{1,383})$/u.exec(modelId);
  if (!selection || typeof modelId !== 'string' || selection[1] === 'opencode')
    throw new Error('OpenCode requires an explicitly configured provider/model.');
  if (LEGACY_PROVIDER_IDS.has(selection[1]))
    throw new Error('OpenCode requires an explicit route under the current provider ID.');
  if (input.modelId !== undefined && modelId !== input.modelId)
    throw new Error('The OpenCode model must match its configured Team default.');
  const [, providerId, selectedId] = selection;
  assertProviderAllowed(sources, providerId);
  const { settings, credentialEndpoint, selected, limit } = selectedRoute(sources, providerId, selectedId);
  const endpoint = configuredEndpoint(settings.baseURL, input.env, providerId);
  const apiKey = requireConfiguredValue(settings.apiKey, input.env, providerId, 'API_KEY');
  if (typeof credentialEndpoint !== 'string' || configuredEndpoint(credentialEndpoint, input.env, providerId).href !== endpoint.href)
    throw new Error('The selected OpenCode provider requires a credential for its configured endpoint.');
  const name = typeof selected.name === 'string' && selected.name.trim() ? selected.name : selectedId;
  const config = {
    model: modelId,
    small_model: modelId,
    default_agent: 'managed',
    agents: {
      managed: { mode: 'primary' },
      title: { disabled: true },
      build: { disabled: true },
      plan: { disabled: true },
      general: { disabled: true },
      explore: { disabled: true },
      compaction: { disabled: true },
      summary: { disabled: true },
    },
    // OpenCode's separately installed native skills and title generation can
    // otherwise produce tools or model requests outside the Gateway grant.
    plugins: [
      '-opencode.skill', '-opencode.tool.skill', '-opencode.command', '-opencode.goal',
      '-opencode.warming', '-opencode.config.instruction', '-opencode.config.compatibility',
      '-opencode.wellknown',
    ],
    permissions: [
      { action: '*', resource: '*', effect: 'deny' },
      { action: 'runtime-tools_*', resource: '*', effect: 'allow' },
    ],
    policies: [
      { action: 'provider.use', resource: '*', effect: 'deny' },
      { action: 'provider.use', resource: providerId, effect: 'allow' },
      { action: 'mcp.use', resource: '*', effect: 'deny' },
      { action: 'mcp.use', resource: 'runtime-tools', effect: 'allow' },
      { action: 'skill.use', resource: '*', effect: 'deny' },
      { action: 'plugin.use', resource: '*', effect: 'deny' },
    ],
    providers: {
      [providerId]: {
        package: OPENAI_COMPATIBLE,
        settings: {
          baseURL: endpoint.href,
          apiKey,
          ...(typeof settings.setCacheKey === 'boolean' ? { setCacheKey: settings.setCacheKey } : {}),
        },
        models: { [selectedId]: {
          name,
          limit: Object.fromEntries(Object.entries(limit).filter(([key, value]) =>
            ['context', 'input', 'output'].includes(key) && Number.isSafeInteger(value) && Number(value) > 0)),
          capabilities: { tools: true },
        } },
      },
    },
    compaction: { auto: false },
  };
  // The CLI performs expression substitution before JSON parsing. Preserve
  // literal provider settings without allowing them to read env vars or files.
  const content = JSON.stringify(config).replace(/\{(?=(?:env|file):)/gu, '\\u007b');
  return { modelId, content };
}

export async function prepareOpenCodeHarnessLaunch(input: NativeAcpPolicyInput): Promise<NativeAcpPolicyLaunch> {
  const [command, subcommand] = input.command;
  if (input.command.length !== 2 || subcommand !== 'acp' ||
      (command !== 'opencode' && (!path.isAbsolute(command) || !/^opencode(?:\.exe)?$/iu.test(path.basename(command)))))
    throw new Error('The managed OpenCode runtime requires the native OpenCode executable.');
  const executable = command === 'opencode'
    ? await findOpenCodeExecutable(input.env.PATH ?? input.env.Path ?? '') : await fs.realpath(command);
  if (!executable) throw new Error('The OpenCode executable is unavailable.');
  await assertNoManagedConfig(input.env);
  const { modelId, content } = prepareConfig(await readUserConfigs(input.env), input);
  const env = {
    HOME: input.home,
    USERPROFILE: input.home,
    XDG_CONFIG_HOME: path.join(input.home, 'config'),
    XDG_DATA_HOME: path.join(input.home, 'data'),
    XDG_CACHE_HOME: path.join(input.home, 'cache'),
    XDG_STATE_HOME: path.join(input.home, 'state'),
    OPENCODE_CONFIG_DIR: path.join(input.home, 'config', 'opencode'),
    OPENCODE_CONFIG_CONTENT: content,
    OPENCODE_CONFIG_PROJECT_DISABLE: '1',
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_FREE_MODELS: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_FILEWATCHER_DISABLE: '1',
  };
  // Attest the exact executable without giving the version subprocess route credentials.
  const versionEnv = Object.fromEntries(Object.entries(input.env).filter(([key]) =>
    ['path', 'systemroot', 'windir', 'temp', 'tmp', 'programdata'].includes(key.toLowerCase())));
  const version = await execFileAsync(executable, ['--version'], {
    cwd: input.cwd, env: { ...versionEnv, ...env, OPENCODE_CONFIG_CONTENT: '' },
    timeout: 10_000, maxBuffer: 8192, windowsHide: true,
  }).catch(() => { throw new Error('The native OpenCode executable could not be verified.'); });
  if (version.stdout.trim() !== `opencode v${OPENCODE_HARNESS_CLI_VERSION}`)
    throw new Error(`The managed OpenCode runtime requires OpenCode ${OPENCODE_HARNESS_CLI_VERSION}.`);
  return { command: [executable, 'acp'], env, cliVersion: OPENCODE_HARNESS_CLI_VERSION, modelId };
}

export function prepareManagedOpenCodeLaunch(input: ManagedAcpLaunchInput): Promise<ManagedAcpLaunch> {
  // Legacy ACP readiness may already have resolved the installed executable.
  const [node, wrapper, executable] = input.command;
  const command = input.command.length === 3 && node === process.execPath &&
    wrapper === path.join(input.wrapperRoot, OPENCODE_ACP_WRAPPER_NAME)
    ? [executable, 'acp']
    : input.command;
  return prepareNativeAcpHarnessLaunch({ ...input, command }, prepareOpenCodeHarnessLaunch);
}
