export const CLAUDE_HARNESS_POLICY_VERSION = 1;
export const CLAUDE_HARNESS_ADAPTER_VERSION = '0.85.1';
export const CLAUDE_HARNESS_SESSION_TITLE = 'Managed conversation';

export interface HarnessMcpServer {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}

const optionsKeys = new Set([
  'model',
  'maxTurns',
  'title',
  'allowedTools',
  'settingSources',
  'systemPrompt',
  'tools',
  'plugins',
  'skills',
  'strictMcpConfig',
  'mcpServers',
  'settings',
]);

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid Claude harness policy input.');
  return value as Record<string, unknown>;
}

function onlyKeys(value: Record<string, unknown>, keys: ReadonlySet<string>): void {
  if (Object.keys(value).some(key => !keys.has(key)))
    throw new Error('Unsupported Claude harness metadata.');
}

function emptyList(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}

export function assertClaudeHarnessAdapter(manifest: unknown): void {
  const value = record(manifest);
  if (
    value.name !== '@agentclientprotocol/claude-agent-acp' ||
    value.version !== CLAUDE_HARNESS_ADAPTER_VERSION
  ) {
    throw new Error(
      `Claude harness requires the locked ACP adapter ${CLAUDE_HARNESS_ADAPTER_VERSION}.`,
    );
  }
}

/** Restricts only new-harness session creation/load; ordinary ACP is unchanged. */
export function enforceClaudeHarnessSessionPolicy(
  method: string,
  params: unknown,
  server: HarnessMcpServer,
  nativeModelConfig?: unknown,
) {
  if (!['session/new', 'session/load', 'session/resume'].includes(method))
    throw new Error('Unsupported Claude harness session operation.');
  const input = record(params);
  onlyKeys(
    input,
    new Set(['cwd', 'mcpServers', '_meta', ...(method !== 'session/new' ? ['sessionId'] : [])]),
  );
  if (typeof input.cwd !== 'string' || !input.cwd.trim())
    throw new Error('Claude harness requires a working directory.');
  if (method !== 'session/new' && (typeof input.sessionId !== 'string' || !input.sessionId))
    throw new Error('Claude harness requires its existing native session.');
  if (
    server.name !== 'runtime-tools' ||
    !server.command ||
    !Array.isArray(server.args) ||
    !Array.isArray(server.env)
  )
    throw new Error('Invalid Claude harness tool bridge.');
  if (JSON.stringify(input.mcpServers) !== JSON.stringify([server]))
    throw new Error('Claude harness MCP configuration does not match its admitted run.');
  const meta = input._meta === undefined ? {} : record(input._meta);
  onlyKeys(meta, new Set(['systemPrompt', 'claudeCode', 'disableBuiltInTools']));
  if (meta.disableBuiltInTools !== undefined && meta.disableBuiltInTools !== true)
    throw new Error('Claude native tools cannot be enabled.');
  const claude = meta.claudeCode === undefined ? {} : record(meta.claudeCode);
  onlyKeys(claude, new Set(['options']));
  const options = claude.options === undefined ? {} : record(claude.options);
  onlyKeys(options, optionsKeys);
  if (options.title !== undefined && options.title !== CLAUDE_HARNESS_SESSION_TITLE)
    throw new Error('Claude harness session metadata cannot start an auxiliary title request.');
  const nativeModels = nativeModelConfig === undefined ? {} : record(nativeModelConfig);
  const settings = {
    ...(nativeModels.modelOverrides !== undefined
      ? { modelOverrides: nativeModels.modelOverrides }
      : {}),
    ...(nativeModels.availableModels !== undefined
      ? { availableModels: nativeModels.availableModels }
      : {}),
    disableAllHooks: true,
    disableClaudeAiConnectors: true,
    disableCommandPluginSources: true,
  };
  if (
    options.settings !== undefined &&
    JSON.stringify(options.settings) !== JSON.stringify(settings)
  )
    throw new Error('Claude harness settings cannot enable native hooks or connectors.');
  for (const key of ['tools', 'plugins', 'skills']) {
    if (options[key] !== undefined && !emptyList(options[key]))
      throw new Error('Claude native tools, plugins and skills must be disabled.');
  }
  if (options.strictMcpConfig !== undefined && options.strictMcpConfig !== true)
    throw new Error('Claude harness requires strict MCP configuration.');
  if (options.mcpServers !== undefined && Object.keys(record(options.mcpServers)).length !== 0)
    throw new Error('Claude harness cannot inherit additional MCP servers.');
  // ACPX 0.19.5 emits project/local as its known default. Restrict that exact
  // shape to no settings; do not accept arbitrary user-provided setting sources.
  if (
    options.settingSources !== undefined &&
    !emptyList(options.settingSources) &&
    JSON.stringify(options.settingSources) !== '["project","local"]'
  ) {
    throw new Error('Unsupported Claude setting sources.');
  }
  if (
    options.allowedTools !== undefined &&
    !emptyList(options.allowedTools) &&
    JSON.stringify(options.allowedTools) !== '["mcp__runtime-tools__*"]'
  ) {
    throw new Error('Claude harness cannot approve native tools.');
  }
  if (
    options.model !== undefined &&
    (typeof options.model !== 'string' || !options.model.trim() || options.model.length > 512)
  )
    throw new Error('Invalid native Claude model.');
  if (
    options.maxTurns !== undefined &&
    (!Number.isSafeInteger(options.maxTurns) || Number(options.maxTurns) < 1)
  )
    throw new Error('Invalid Claude turn budget.');
  return {
    ...input,
    mcpServers: structuredClone([server]),
    _meta: {
      ...meta,
      disableBuiltInTools: true,
      claudeCode: {
        options: {
          ...options,
          // A persisted custom title suppresses the locked adapter's idle
          // title helper. This is session metadata, not an RPC admission fence.
          title: CLAUDE_HARNESS_SESSION_TITLE,
          tools: [],
          plugins: [],
          skills: [],
          settingSources: [],
          strictMcpConfig: true,
          mcpServers: {},
          allowedTools: ['mcp__runtime-tools__*'],
          settings,
        },
      },
    },
  };
}
