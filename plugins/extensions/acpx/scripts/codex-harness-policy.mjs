// CODEX_PATH for the prepared-MCP-only harness. Never use for ordinary ACP.
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptRoot = path.dirname(fileURLToPath(import.meta.url));
const policyUrl = new URL('../src/harness/codex-policy.js', import.meta.url);
try {
  await fs.access(policyUrl);
} catch {
  policyUrl.pathname = policyUrl.pathname.replace(/\.js$/u, '.ts');
}
const policy = await import(policyUrl.href);
const fail = () => {
  throw new Error('Codex harness policy rejected the native operation or local configuration.');
};
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const samePath = (a, b) => path.resolve(a) === path.resolve(b);
const MAX_LINE = 4 * 1024 * 1024;
const write = value => process.stdout.write(`${JSON.stringify(value)}\n`);

/** Startup arguments contain policy values only; no credentials or task text. */
export function codexHarnessStartupArgs(cwd, routing) {
  const overrides = {
    features: policy.CODEX_HARNESS_FEATURES,
    agents: { enabled: false },
    tools: { experimental_request_user_input: { enabled: false }, update_plan: { enabled: false } },
    analytics: { enabled: false },
    feedback: { enabled: false },
    skills: { bundled: { enabled: false }, include_instructions: false },
    cloud: { skills: { enabled: false } },
  };
  const args = ['--strict-config'];
  const add = (key, value) => args.push('-c', `${key}=${JSON.stringify(value)}`);
  for (const [section, fields] of Object.entries(overrides)) {
    const visit = (prefix, value) => {
      if (isObject(value))
        for (const [key, item] of Object.entries(value)) visit(`${prefix}.${key}`, item);
      else add(prefix, value);
    };
    visit(section, fields);
  }
  // Set the whole table: quoted dotted CLI path segments are literal in the
  // locked CLI. A TOML inline table preserves spaces and Windows backslashes.
  args.push('-c', `projects={${JSON.stringify(cwd)}={trust_level="untrusted"}}`);
  if (routing) {
    const id = routing.model_provider;
    const provider = routing.model_providers?.[id];
    if (typeof id !== 'string' || !id || id === 'openai' || !provider?.base_url) fail();
    if (provider.wire_api !== undefined && provider.wire_api !== 'responses') fail();
    const endpoint = new URL(provider.base_url);
    if (
      !['http:', 'https:'].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password ||
      /(?:^|\.)(?:openai\.com|chatgpt\.com)$/iu.test(endpoint.hostname)
    )
      fail();
    // Bootstrap account/read against the explicitly selected internal provider.
    // Only its origin and non-secret protocol settings enter argv. Thread
    // creation later supplies the full private routing in its JSON-RPC config.
    const bootstrap = {
      name: 'Prepared runtime provider',
      base_url: endpoint.origin,
      wire_api: provider.wire_api ?? 'responses',
      requires_openai_auth: provider.requires_openai_auth ?? false,
      ...(provider.env_key ? { env_key: provider.env_key } : {}),
    };
    const fields = Object.entries(bootstrap)
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join(',');
    args.push('-c', `model_providers={${JSON.stringify(id)}={${fields}}}`);
    add('model_provider', id);
    add('model', routing.model);
  }
  for (const [key, value] of Object.entries({
    sandbox_mode: 'read-only',
    approval_policy: 'never',
    web_search: 'disabled',
    allow_login_shell: false,
    project_doc_max_bytes: 0,
    check_for_update_on_startup: false,
  }))
    add(key, value);
  return [...args, 'app-server', '--listen', 'stdio://'];
}

/** Non-session layers must be empty; the controlled adapter supplies routing. */
export function assertCodexHarnessConfigLayers(result) {
  if (!isObject(result) || !Array.isArray(result.layers)) fail();
  for (const layer of result.layers) {
    if (!isObject(layer) || !isObject(layer.name) || !isObject(layer.config)) fail();
    if (layer.name.type !== 'sessionFlags' && Object.keys(layer.config).length !== 0) fail();
  }
}

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== 'app-server') fail();
  const executable = process.env.AGENT_RUNTIME_CODEX_EXECUTABLE;
  const adapterEntry = process.env.AGENT_RUNTIME_CODEX_ADAPTER_ENTRY;
  const homeValue = process.env.CODEX_HOME;
  if (
    !executable ||
    !path.isAbsolute(executable) ||
    !adapterEntry ||
    !path.isAbsolute(adapterEntry) ||
    !homeValue ||
    !path.isAbsolute(homeValue)
  )
    fail();
  const cwd = await fs.realpath(process.cwd());
  const home = await fs.realpath(homeValue);
  // The home is privately prepared. No ambient user/project config may be used.
  if (samePath(home, cwd)) fail();
  const entries = await fs.readdir(home);
  if (entries.includes('config.toml')) fail();
  const server = JSON.parse(process.env.AGENT_RUNTIME_MCP_SERVER ?? 'null');
  policy.codexHarnessMcpConfig(server);
  if (
    !samePath(server.command, process.execPath) ||
    server.args.length !== 1 ||
    !samePath(server.args[0], path.join(scriptRoot, 'stdio-run-tools.mjs'))
  )
    fail();
  const manifest = JSON.parse(
    await fs.readFile(path.resolve(adapterEntry, '../../package.json'), 'utf8'),
  );
  const platformEnv = Object.fromEntries(
    ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP']
      .filter(key => process.env[key] !== undefined)
      .map(key => [key, process.env[key]]),
  );
  const nativeEnv = {
    ...platformEnv,
    CODEX_HOME: home,
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    CODEX_NON_INTERACTIVE: '1',
  };
  // Provider credentials stay in the privately prepared auth.json or explicitly
  // named environment slots; they are never read or written by this policy.
  const routing = JSON.parse(process.env.CODEX_CONFIG ?? '{}');
  policy.codexHarnessConfig(
    { ...routing, mcp_servers: { 'runtime-tools': policy.codexHarnessMcpConfig(server) } },
    server,
    cwd,
  );
  const protectedEnv = new Set(
    [...Object.keys(nativeEnv), 'NODE_OPTIONS', 'NODE_PATH'].map(key => key.toUpperCase()),
  );
  for (const key of [
    ...Object.values(routing.model_providers ?? {}).flatMap(provider => [
      provider.env_key,
      ...Object.values(provider.env_http_headers ?? {}),
    ]),
  ]) {
    if (key !== undefined) policy.assertCodexHarnessCredentialEnvKey(key);
    if (typeof key === 'string' && protectedEnv.has(key.toUpperCase())) fail();
    if (typeof key === 'string' && process.env[key] !== undefined)
      nativeEnv[key] = process.env[key];
  }
  const { stdout: version } = await promisify(execFile)(executable, ['--version'], {
    env: nativeEnv,
    cwd: home,
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 4096,
  });
  policy.assertCodexHarnessVersions(manifest, version);
  if (process.env.AGENT_RUNTIME_CODEX_REQUIRED_CLI_VERSION !== undefined &&
      version.trim() !== process.env.AGENT_RUNTIME_CODEX_REQUIRED_CLI_VERSION) fail();
  const markerPath = path.join(home, 'harness-policy.json');
  const identity = {
    policyVersion: policy.CODEX_HARNESS_POLICY_VERSION,
    adapterVersion: policy.CODEX_HARNESS_ADAPTER_VERSION,
    cliVersion: version.trim(),
    cwd,
  };
  let marker;
  try {
    marker = JSON.parse(await fs.readFile(markerPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' || entries.some(name => name !== 'auth.json')) fail();
    marker = { ...identity, threadIds: [] };
    await fs.writeFile(markerPath, `${JSON.stringify(marker)}\n`, { flag: 'wx', mode: 0o600 });
  }
  if (
    !isObject(marker) ||
    Object.keys(identity).some(key => marker[key] !== identity[key]) ||
    Object.keys(marker).some(key => ![...Object.keys(identity), 'threadIds'].includes(key)) ||
    !Array.isArray(marker.threadIds) ||
    marker.threadIds.some(id => typeof id !== 'string')
  )
    fail();

  const child = spawn(executable, codexHarnessStartupArgs(cwd, routing), {
    cwd,
    env: nativeEnv,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // Native diagnostics may include task content or credentials. The native
  // owner retains them; this proxy emits only fixed boundary errors.
  child.stderr.resume();
  child.stdin.on('error', () => abort(true));
  const pending = new Map();
  let sequence = 0;
  let boundThread;
  let restoredMetadata = false;
  let initialized = false;
  let stopping = false;
  let failed = false;
  let checkpoint = 'request';
  const abort = (failure = false) => {
    failed ||= Boolean(failure);
    if (stopping) return;
    stopping = true;
    for (const entry of pending.values())
      entry.reject(new Error('Codex harness native connection closed.'));
    pending.clear();
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 1000);
    timer.unref();
    child.once('close', () => clearTimeout(timer));
  };
  const native = (method, params) =>
    new Promise((resolve, reject) => {
      if (stopping) {
        reject(new Error('Codex harness is closed.'));
        return;
      }
      const id = `policy-${++sequence}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Codex harness native operation timed out.'));
        abort(true);
      }, 20000);
      timer.unref();
      pending.set(id, {
        resolve: value => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: error => {
          clearTimeout(timer);
          reject(error);
        },
      });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  const output = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  output.on('line', line => {
    try {
      if (Buffer.byteLength(line) > MAX_LINE) fail();
      const message = JSON.parse(line);
      if (!isObject(message)) fail();
      if (Object.hasOwn(message, 'id')) {
        // Never relay approvals, native tool calls, elicitation, or an unknown
        // native callback to an adapter that could grant it by another path.
        const entry = pending.get(message.id);
        if (!entry || message.method !== undefined) fail();
        pending.delete(message.id);
        if (message.error) entry.reject(new Error('Codex harness native request failed.'));
        else entry.resolve(message.result);
      } else if (typeof message.method === 'string') write(message);
      else fail();
    } catch {
      abort(true);
    }
  });
  child.on('error', abort);
  child.once('close', code => {
    abort();
    process.exitCode = code === 0 && !failed ? 0 : 1;
    process.stdin.destroy();
    output.close();
  });
  const attest = async (thread, requireEmptyEnvironment = true, checkMcp = true) => {
    checkpoint = 'thread-environments';
    if (
      !isObject(thread) ||
      typeof thread.id !== 'string' ||
      (requireEmptyEnvironment &&
        (!Array.isArray(thread.environments) || thread.environments.length !== 0)) ||
      (boundThread && thread.id !== boundThread)
    )
      fail();
    if (checkMcp) {
      checkpoint = 'mcp-inventory';
      policy.assertCodexHarnessMcpStatus(
        await native('mcpServerStatus/list', { threadId: thread.id }),
      );
    }
  };
  const processRequest = async message => {
    checkpoint = 'request-envelope';
    if (
      !isObject(message) ||
      typeof message.method !== 'string' ||
      Object.keys(message).some(key => !['id', 'method', 'params', 'jsonrpc'].includes(key)) ||
      (message.id !== undefined && !['string', 'number'].includes(typeof message.id))
    )
      fail();
    const method = message.method;
    // The locked adapter tries an optional fire-and-forget title model after
    // its first turn. Deny that exact auxiliary create without terminating the
    // admitted main connection; no extra native thread or model run is made.
    if (
      boundThread &&
      policy.isCodexHarnessAuxiliaryTitleRequest(method, message.params, cwd) &&
      message.id !== undefined
    ) {
      write({
        id: message.id,
        error: { code: -32601, message: 'Auxiliary Codex title execution is disabled.' },
      });
      return;
    }
    checkpoint = 'request-policy';
    const params = policy.enforceCodexHarnessRequest(method, message.params, server, cwd);
    checkpoint = 'thread-binding';
    if (method === 'mcpServerStatus/list' && boundThread && params.threadId === undefined)
      params.threadId = boundThread;
    if (method === 'initialized') {
      if (!initialized || message.id !== undefined) fail();
      child.stdin.write(`${JSON.stringify({ method, params })}\n`);
      return;
    }
    if (message.id === undefined) fail();
    if (method !== 'initialize' && !initialized) fail();
    if (method === 'initialize' && initialized) fail();
    if (
      params.threadId !== undefined &&
      params.threadId !== boundThread &&
      !(method === 'thread/resume' && !boundThread && marker.threadIds.includes(params.threadId))
    )
      fail();
    let result;
    if (method === 'skills/list') result = { data: [] };
    else if (method === 'skills/extraRoots/set') {
      if (!Array.isArray(params.extraRoots) || params.extraRoots.length !== 0) fail();
      result = {};
    } else if (method === 'account/rateLimits/read')
      result = { rateLimits: null, rateLimitsByLimitId: null };
    else if (method === 'thread/backgroundTerminals/list') result = { data: [], nextCursor: null };
    else if (method === 'thread/goal/get') result = { goal: null };
    else {
      checkpoint = `native-${method.replaceAll('/', '-')}`;
      if (method === 'thread/start' || method === 'thread/resume') {
        if (boundThread) fail();
        assertCodexHarnessConfigLayers(await native('config/read', { cwd, includeLayers: true }));
      }
      if (method === 'turn/start') {
        if (!boundThread) fail();
        checkpoint = 'thread-read-before-turn';
        await attest(
          (await native('thread/read', { threadId: boundThread, includeTurns: false })).thread,
          !restoredMetadata,
        );
      }
      result = await native(method, params);
      if (method === 'initialize') initialized = true;
      if (method === 'thread/start' || method === 'thread/resume') {
        // The locked resume protocol has no environments field. It restores
        // metadata with a local environment; it starts no model turn. The only
        // admitted execution RPC below atomically supplies environments: [].
        await attest(
          method === 'thread/resume'
            ? (await native('thread/read', { threadId: result.thread.id, includeTurns: false }))
                .thread
            : result.thread,
          method !== 'thread/resume',
        );
        boundThread = result.thread.id;
        restoredMetadata = method === 'thread/resume';
        if (!marker.threadIds.includes(boundThread)) {
          marker = { ...marker, threadIds: [...marker.threadIds, boundThread] };
          await fs.writeFile(markerPath, `${JSON.stringify(marker)}\n`, { mode: 0o600 });
        }
      }
      if (method === 'turn/start') {
        await attest(
          (await native('thread/read', { threadId: boundThread, includeTurns: false })).thread,
          true,
          false,
        );
        restoredMetadata = false;
      }
      if (method === 'config/read') assertCodexHarnessConfigLayers(result);
      if (method === 'mcpServerStatus/list' && boundThread)
        policy.assertCodexHarnessMcpStatus(result);
    }
    write({ id: message.id, result });
  };
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  // Serialize admission/start/turn operations; cancellation remains independent
  // because turn/start returns before the native turn completes.
  let queue = Promise.resolve();
  input.on('line', line => {
    queue = queue.then(async () => {
      let message;
      try {
        if (Buffer.byteLength(line) > MAX_LINE) fail();
        message = JSON.parse(line);
        await processRequest(message);
      } catch {
        if (isObject(message) && message.id !== undefined)
          write({
            id: message.id,
            error: {
              code: -32600,
              message: `Codex harness policy rejected the operation or native state (${checkpoint}).`,
            },
          });
        abort(true);
      }
    });
  });
  input.once('close', () => abort());
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => abort());
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(() => {
    process.stderr.write('Codex harness policy could not establish its locked native boundary.\n');
    process.exitCode = 1;
  });
}
