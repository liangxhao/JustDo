/** Versioned app-server policy for a dedicated, prepared-MCP-only Codex home. */
export const CODEX_HARNESS_POLICY_VERSION = 1;
export const CODEX_HARNESS_ADAPTER_VERSION = '2.1.1';
export const CODEX_HARNESS_CLI_VERSION = 'codex-cli 0.166.0-alpha.5.1';
export const CODEX_HARNESS_CLI_VERSIONS: readonly string[] = [
  CODEX_HARNESS_CLI_VERSION,
  'codex-cli 0.166.0-alpha.6',
  'codex-cli 0.167.0-alpha.3.2',
  'codex-cli 0.167.0-alpha.4.1',
];
// Only this direct-tool model has passed the real CLI policy probe. Models
// requiring Code Mode need their own policy and evidence before being added.
export const CODEX_HARNESS_SUPPORTED_MODELS = ['gpt-5.4'] as const;

export interface CodexHarnessMcpServer {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}

export const CODEX_HARNESS_FEATURES = {
  shell_tool: false,
  apps: false,
  plugins: false,
  hooks: false,
  remote_plugin: false,
  multi_agent: false,
  view_image: false,
  code_mode: false,
  goals: false,
  skill_mcp_dependency_install: false,
  skill_env_var_dependency_prompt: false,
  skill_search: false,
  js_repl: false,
  code_mode_only: false,
  code_mode_host: false,
  code_mode_prewarm: false,
  multi_agent_v2: false,
  multi_agent_mode: false,
  enable_fanout: false,
  agent_message_board: false,
  send_async_message: false,
  send_message_to_user_async: false,
  request_permissions_tool: false,
  default_mode_request_user_input: false,
  deferred_executor: false,
  tool_search: false,
  tool_suggest: false,
  deferred_tool_world_state: false,
  browser_use: false,
  computer_use: false,
  in_app_browser: false,
  in_app_chat: false,
  in_app_local_automation: false,
  image_generation: false,
  standalone_web_search: false,
  web_search_request: false,
  search_tool: false,
  sleep_tool: false,
  current_time_reminder: false,
  token_budget: false,
  context_management: false,
  memories: false,
  external_agent_memory_import: false,
  remote_control: false,
  remote_models: false,
  api_key_model_discovery: false,
  executor_capability_discovery: false,
  skip_host_skill_discovery: true,
} as const;

const nativeConfigKeys = new Set([
  'model',
  'model_provider',
  'model_providers',
  'model_reasoning_effort',
  'model_reasoning_summary',
  'model_verbosity',
  'sandbox_mode',
  'approval_policy',
  'features',
  'projects',
  'mcp_servers',
  'agents',
  'tools',
  'analytics',
  'feedback',
  'web_search',
  'allow_login_shell',
  'project_doc_max_bytes',
  'skills',
  'cloud',
]);
const methodKeys: Record<string, readonly string[]> = {
  initialize: ['clientInfo', 'capabilities'],
  initialized: [],
  'account/read': ['refreshToken'],
  'account/rateLimits/read': [],
  'model/list': ['cursor', 'limit', 'includeHidden', 'refresh', 'modelProvider'],
  'config/read': ['includeLayers', 'cwd'],
  'skills/list': ['cwds', 'forceReload', 'additionalRoots'],
  'skills/extraRoots/set': ['extraRoots'],
  'thread/start': [
    'config',
    'modelProvider',
    'cwd',
    'model',
    'approvalPolicy',
    'approvalsReviewer',
    'sandbox',
    'baseInstructions',
    'developerInstructions',
    'ephemeral',
    'serviceTier',
    'serviceName',
    'historyMode',
    'environments',
  ],
  'thread/resume': [
    'threadId',
    'excludeTurns',
    'config',
    'cwd',
    'modelProvider',
    'model',
    'approvalPolicy',
    'approvalsReviewer',
    'sandbox',
    'environments',
  ],
  'thread/read': ['threadId', 'includeTurns'],
  'thread/turns/list': ['threadId', 'cursor', 'limit', 'sortDirection', 'itemsView'],
  'thread/items/list': ['threadId', 'turnId', 'cursor', 'limit', 'sortDirection'],
  'thread/name/set': ['threadId', 'name'],
  'thread/unsubscribe': ['threadId'],
  'thread/archive': ['threadId'],
  'thread/backgroundTerminals/list': ['threadId'],
  'thread/goal/get': ['threadId'],
  'mcpServerStatus/list': ['threadId', 'serverName', 'cursor', 'limit', 'detail'],
  'turn/start': [
    'threadId',
    'input',
    'approvalPolicy',
    'approvalsReviewer',
    'sandboxPolicy',
    'summary',
    'effort',
    'model',
    'serviceTier',
    'environments',
  ],
  'turn/interrupt': ['threadId', 'turnId'],
};

function invalid(): never {
  throw new Error('Codex harness policy rejected an unsupported operation or configuration.');
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return invalid();
  return value as Record<string, unknown>;
}
function onlyKeys(value: Record<string, unknown>, keys: Iterable<string>): void {
  const accepted = new Set(keys);
  if (Object.keys(value).some(key => !accepted.has(key))) invalid();
}
const same = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => same(item, right[index]))
    );
  const a = record(left);
  const b = record(right);
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => Object.hasOwn(b, key) && same(a[key], b[key]))
  );
};
const empty = (value: unknown): boolean => Array.isArray(value) && value.length === 0;

/** Provider credential aliases must never expose run grants or internal controls. */
export function assertCodexHarnessCredentialEnvKey(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(value) ||
    /^(?:AGENT_RUNTIME_|OPENCLAW_|NODE_|JUSTDO_)/iu.test(value) ||
    /^(?:CODEX_CONFIG|CODEX_HOME|MODEL_PROVIDER|DEFAULT_AUTH_REQUEST|APP_SERVER_LOGS)$/iu.test(
      value,
    )
  )
    invalid();
}

/** The locked adapter's optional title generator must never create another run. */
export function isCodexHarnessAuxiliaryTitleRequest(
  method: string,
  value: unknown,
  cwd: string,
): boolean {
  if (method !== 'thread/start' || !value || typeof value !== 'object' || Array.isArray(value))
    return false;
  const input = record(value);
  return input.cwd === cwd && input.ephemeral === true && Object.keys(input).length === 2;
}

export function assertCodexHarnessVersions(manifest: unknown, cliVersion: string): void {
  const adapter = record(manifest);
  if (
    adapter.name !== '@agentclientprotocol/codex-acp' ||
    adapter.version !== CODEX_HARNESS_ADAPTER_VERSION ||
    !CODEX_HARNESS_CLI_VERSIONS.includes(cliVersion.trim())
  ) {
    throw new Error(
      `Codex harness requires adapter ${CODEX_HARNESS_ADAPTER_VERSION} and a verified CLI: ${CODEX_HARNESS_CLI_VERSIONS.join(', ')}.`,
    );
  }
}

export function codexHarnessMcpConfig(server: CodexHarnessMcpServer) {
  onlyKeys(record(server), ['name', 'command', 'args', 'env']);
  if (
    server.name !== 'runtime-tools' ||
    !server.command ||
    !Array.isArray(server.args) ||
    server.args.length !== 1 ||
    typeof server.args[0] !== 'string' ||
    !Array.isArray(server.env) ||
    server.env.length !== 2 ||
    server.env[0]?.name !== 'AGENT_RUNTIME_TOOL_ENDPOINT' ||
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(server.env[0]?.value) ||
    server.env[1]?.name !== 'AGENT_RUNTIME_TOOL_GRANT' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(server.env[1]?.value)
  )
    return invalid();
  if (Number(new URL(server.env[0].value).port) > 65535) invalid();
  for (const entry of server.env) onlyKeys(record(entry), ['name', 'value']);
  return {
    command: server.command,
    args: [...server.args],
    env: Object.fromEntries(server.env.map(entry => [entry.name, entry.value])),
  };
}

export function codexHarnessConfig(
  value: unknown,
  server: CodexHarnessMcpServer,
  cwd: string,
): Record<string, unknown> {
  const input = record(value);
  onlyKeys(input, nativeConfigKeys);
  if (input.model !== CODEX_HARNESS_SUPPORTED_MODELS[0]) invalid();
  if (input.model_providers !== undefined) {
    for (const provider of Object.values(record(input.model_providers))) {
      // In particular do not accept api_key_cmd, executable credential helpers,
      // or unknown future provider execution settings.
      onlyKeys(record(provider), [
        'name',
        'base_url',
        'wire_api',
        'env_key',
        'env_key_instructions',
        'requires_openai_auth',
        'supports_websockets',
        'http_headers',
        'env_http_headers',
        'query_params',
        'request_max_retries',
        'stream_max_retries',
        'stream_idle_timeout_ms',
      ]);
    }
  }
  const features = input.features === undefined ? {} : record(input.features);
  onlyKeys(features, [...Object.keys(CODEX_HARNESS_FEATURES), 'cwd_relative_turn_diffs']);
  for (const key of Object.keys(CODEX_HARNESS_FEATURES)) {
    if (
      features[key] !== undefined &&
      features[key] !== CODEX_HARNESS_FEATURES[key as keyof typeof CODEX_HARNESS_FEATURES]
    )
      invalid();
  }
  const mcp = input.mcp_servers === undefined ? {} : record(input.mcp_servers);
  const expected = codexHarnessMcpConfig(server);
  if (Object.keys(mcp).length !== 1 || !same(mcp['runtime-tools'], expected)) invalid();
  const projects = input.projects === undefined ? {} : record(input.projects);
  if (Object.keys(projects).some(key => key !== cwd)) invalid();
  for (const project of Object.values(projects)) {
    const settings = record(project);
    onlyKeys(settings, ['trust_level']);
    if (!['trusted', 'untrusted'].includes(String(settings.trust_level))) invalid();
  }
  const agents = input.agents === undefined ? {} : record(input.agents);
  onlyKeys(agents, ['enabled']);
  if (agents.enabled !== undefined && agents.enabled !== false) invalid();
  const tools = input.tools === undefined ? {} : record(input.tools);
  onlyKeys(tools, ['experimental_request_user_input', 'update_plan']);
  for (const tool of Object.values(tools)) {
    const settings = record(tool);
    onlyKeys(settings, ['enabled']);
    if (settings.enabled !== false) invalid();
  }
  return {
    ...input,
    features: { ...CODEX_HARNESS_FEATURES, cwd_relative_turn_diffs: false },
    projects: { [cwd]: { trust_level: 'untrusted' } },
    // Only this exact stdio bridge bypasses Codex's second MCP approval UI.
    // Every call still re-enters the captured Gateway run's native authority.
    mcp_servers: {
      'runtime-tools': { ...expected, required: true, default_tools_approval_mode: 'approve' },
    },
    agents: { enabled: false },
    tools: { experimental_request_user_input: { enabled: false }, update_plan: { enabled: false } },
    analytics: { enabled: false },
    feedback: { enabled: false },
    web_search: 'disabled',
    sandbox_mode: 'read-only',
    approval_policy: 'never',
    allow_login_shell: false,
    project_doc_max_bytes: 0,
    skills: { bundled: { enabled: false }, include_instructions: false },
    cloud: { skills: { enabled: false } },
  };
}

/** This transformation must run on the native app-server connection, not ACP metadata. */
export function enforceCodexHarnessRequest(
  method: string,
  value: unknown,
  server: CodexHarnessMcpServer,
  cwd: string,
): Record<string, unknown> {
  const keys = methodKeys[method];
  if (!keys) return invalid();
  const input = value === undefined ? {} : record(value);
  onlyKeys(input, keys);
  if (input.cwd !== undefined && input.cwd !== cwd) invalid();
  if (input.environments !== undefined && !empty(input.environments)) invalid();
  if (input.model !== undefined && input.model !== CODEX_HARNESS_SUPPORTED_MODELS[0]) invalid();
  if (method === 'initialize') {
    const capabilities = input.capabilities === undefined ? {} : record(input.capabilities);
    onlyKeys(capabilities, ['experimentalApi', 'requestAttestation']);
    if (capabilities.requestAttestation !== undefined && capabilities.requestAttestation !== false)
      invalid();
    return { ...input, capabilities: { experimentalApi: true, requestAttestation: false } };
  }
  if (method === 'account/read') return { refreshToken: false };
  if (method === 'config/read') return { ...input, cwd, includeLayers: true };
  if (method === 'thread/start' || method === 'thread/resume') {
    return {
      ...input,
      cwd,
      config: codexHarnessConfig(input.config, server, cwd),
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      sandbox: 'read-only',
      // ThreadResumeParams does not support environments in the locked CLI.
      // Its restored local environment is metadata only; the proxy must deny
      // every execution route except turn/start, which atomically removes it.
      ...(method === 'thread/start' ? { environments: [] } : {}),
    };
  }
  if (method === 'turn/start') {
    if (input.model !== CODEX_HARNESS_SUPPORTED_MODELS[0]) invalid();
    if (
      !Array.isArray(input.input) ||
      input.input.length === 0 ||
      input.input.some(item => {
        const content = record(item);
        onlyKeys(content, ['type', 'text', 'text_elements', 'textElements']);
        return content.type !== 'text' || typeof content.text !== 'string';
      })
    )
      invalid();
    return {
      ...input,
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
      environments: [],
    };
  }
  return { ...input };
}

/** Checks the actual thread-scoped runtime inventory, including restored threads. */
export function assertCodexHarnessMcpStatus(value: unknown): void {
  const result = record(value);
  if (
    !Array.isArray(result.data) ||
    result.data.length !== 1 ||
    (result.nextCursor !== undefined && result.nextCursor !== null)
  )
    invalid();
  const server = record(result.data[0]);
  if (
    server.name !== 'runtime-tools' ||
    server.runtimeStatus !== 'connected' ||
    server.pluginId != null ||
    server.toolsError != null ||
    !Array.isArray(server.resources) ||
    server.resources.length !== 0 ||
    !Array.isArray(server.resourceTemplates) ||
    server.resourceTemplates.length !== 0
  )
    invalid();
}
