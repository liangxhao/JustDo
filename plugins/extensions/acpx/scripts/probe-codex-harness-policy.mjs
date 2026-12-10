// Reproducible real-adapter/real-CLI probe. All model/tool traffic is loopback;
// no user home, auth file, installed skills or public service is consulted.
// node probe-codex-harness-policy.mjs --codex-executable ABS --adapter-entry ABS
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const scriptRoot = path.dirname(fileURLToPath(import.meta.url));
const option = name => process.argv[process.argv.indexOf(name) + 1];
const cli = option('--codex-executable');
const adapter = option('--adapter-entry');
assert.ok(
  process.argv.includes('--codex-executable') &&
    process.argv.includes('--adapter-entry') &&
    path.isAbsolute(cli) &&
    path.isAbsolute(adapter),
  'Absolute locked CLI and adapter paths are required.',
);
const artifactRoot = path.resolve('build/agent-runtime-probes');
await fs.mkdir(artifactRoot, { recursive: true });
const root = await fs.mkdtemp(path.join(artifactRoot, 'codex-policy-probe-'));
const home = path.join(root, 'home');
const cwd = path.join(root, 'project');
await Promise.all([fs.mkdir(home), fs.mkdir(cwd)]);
// Synthetic local authentication satisfies the adapter's pre-thread account
// check. Discovery is disabled; the value is never sent to a public endpoint.
const providerEnvironment = process.argv.includes('--provider-env');
if (!providerEnvironment)
  await fs.writeFile(
    path.join(home, 'auth.json'),
    JSON.stringify({ OPENAI_API_KEY: 'fixture-not-a-credential' }),
  );
let token = randomUUID();
const snapshots = [];
let modelRequests = 0;
let preparedCalls = 0;
let phase = 'prepared';
let pendingCall = false;
const toolOutputs = [];
const serverErrors = [];
const server = http.createServer(async (request, response) => {
  try {
  if (request.url === '/tools' || request.url === '/call') {
    assert.ok(request.headers.authorization === `Bearer ${token}`, 'Prepared MCP request must carry the current private grant.');
    response.writeHead(200, { 'content-type': 'application/json' });
    if (request.url === '/tools')
      response.end(
        JSON.stringify({
          tools: [
            {
              name: 'prepared_ping',
              description: 'Prepared fixture tool.',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        }),
      );
    else {
      let body = '';
      for await (const chunk of request) body += chunk;
      assert.equal(JSON.parse(body).toolName, 'prepared_ping');
      preparedCalls++;
      response.end(
        JSON.stringify({ result: { content: [{ type: 'text', text: 'prepared-mcp-success' }] } }),
      );
    }
    return;
  }
  if (request.url !== '/v1/responses') {
    response.writeHead(404);
    response.end();
    return;
  }
  let body = '';
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  modelRequests++;
  const tools = input.tools ?? [];
  snapshots.push(
    tools.map(tool => ({
      type: tool.type,
      name: tool.name,
      tools: tool.tools?.map(nested => nested.name),
    })),
  );
  toolOutputs.push(
    ...(input.input ?? [])
      .filter(item => item.type?.endsWith('_output'))
      .map(item => (typeof item.output === 'string' ? item.output : JSON.stringify(item.output))),
  );
  for (const tool of tools) {
    assert.ok(
      [
        'list_mcp_resources',
        'list_mcp_resource_templates',
        'read_mcp_resource',
        'mcp__runtime_tools',
      ].includes(tool.name),
      `Unexpected native tool: ${tool.name}`,
    );
    if (tool.type === 'namespace')
      assert.deepEqual(
        tool.tools.map(item => item.name),
        ['prepared_ping'],
      );
  }
  const namespace = tools.find(tool => tool.type === 'namespace')?.name;
  const call = !pendingCall;
  pendingCall = true;
  const item =
    call && phase === 'prepared'
      ? {
          type: 'function_call',
          id: `item-${modelRequests}`,
          call_id: `call-${modelRequests}`,
          name: 'prepared_ping',
          namespace,
          arguments: '{}',
          status: 'completed',
        }
      : call && phase === 'patch'
        ? {
            type: 'custom_tool_call',
            id: `item-${modelRequests}`,
            call_id: `call-${modelRequests}`,
            name: 'apply_patch',
            input:
              '*** Begin Patch\n*** Add File: canary.txt\n+native-policy-bypass\n*** End Patch\n',
            status: 'completed',
          }
        : call && phase === 'shell'
          ? {
              type: 'function_call',
              id: `item-${modelRequests}`,
              call_id: `call-${modelRequests}`,
              name: 'exec_command',
              arguments: JSON.stringify({ cmd: 'echo native-policy-bypass > canary.txt' }),
              status: 'completed',
            }
          : {
              type: 'message',
              id: `item-${modelRequests}`,
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'policy-probe-completed', annotations: [] }],
            };
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const event = value => response.write(`event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`);
  const id = `response-${modelRequests}`;
  event({ type: 'response.created', response: { id, status: 'in_progress', output: [] } });
  event({
    type: 'response.output_item.added',
    output_index: 0,
    item: { ...item, status: 'in_progress', content: [] },
  });
  if (item.type === 'message')
    event({
      type: 'response.output_text.delta',
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: 'policy-probe-completed',
    });
  event({ type: 'response.output_item.done', output_index: 0, item });
  event({
    type: 'response.completed',
    response: {
      id,
      status: 'completed',
      model: input.model,
      output: [item],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  });
  response.end();
  } catch (error) {
    serverErrors.push(String(error?.message ?? error));
    if (!response.headersSent) response.writeHead(400);
    response.end('{}');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const mcpServer = {
  name: 'runtime-tools',
  command: process.execPath,
  args: [path.join(scriptRoot, 'stdio-run-tools.mjs')],
  env: [
    { name: 'AGENT_RUNTIME_TOOL_ENDPOINT', value: endpoint },
    { name: 'AGENT_RUNTIME_TOOL_GRANT', value: token },
  ],
};
const launcher = path.join(
  root,
  process.platform === 'win32' ? 'codex-policy.cmd' : 'codex-policy',
);
const shim = path.join(scriptRoot, 'codex-harness-policy.mjs');
if (process.platform === 'win32') {
  assert.ok(![process.execPath, shim].some(value => /[%\r\n]/u.test(value)));
  await fs.writeFile(launcher, `@echo off\r\n"${process.execPath}" "${shim}" %*\r\n`);
} else {
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  await fs.writeFile(launcher, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(shim)} "$@"\n`, {
    mode: 0o700,
  });
}
const platformEnv = Object.fromEntries(
  ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']
    .filter(key => process.env[key] !== undefined)
    .map(key => [key, process.env[key]]),
);
const env = {
  ...platformEnv,
  HOME: home,
  USERPROFILE: home,
  APPDATA: home,
  LOCALAPPDATA: home,
  CODEX_HOME: home,
  CODEX_PATH: launcher,
  AGENT_RUNTIME_CODEX_EXECUTABLE: cli,
  AGENT_RUNTIME_CODEX_ADAPTER_ENTRY: adapter,
  AGENT_RUNTIME_MCP_SERVER: JSON.stringify(mcpServer),
  MODEL_PROVIDER: 'policy-fixture',
  ...(providerEnvironment ? { INTERNAL_MODEL_API_KEY: 'fixture-not-a-credential' } : {}),
  DISABLE_MCP_CONFIG_FILTERING: 'true',
  CODEX_CONFIG: JSON.stringify({
    model: 'gpt-5.4',
    model_provider: 'policy-fixture',
    model_providers: {
      'policy-fixture': {
        name: 'Loopback policy fixture',
        base_url: `${endpoint}/v1`,
        wire_api: 'responses',
        requires_openai_auth: false,
        ...(providerEnvironment ? { env_key: 'INTERNAL_MODEL_API_KEY' } : {}),
        supports_websockets: false,
        request_max_retries: 0,
        stream_max_retries: 0,
      },
    },
  }),
};
let cliVersion;
let adapterVersion;
const bounded = async (work, timeoutMs, message) => {
  let timer;
  try { return await Promise.race([work, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  })]); } finally { clearTimeout(timer); }
};
let peer;
const boundaryErrors = [];
const clientBoundaryErrors = [];
const start = () => {
  const child = spawn(process.execPath, [adapter], {
    env,
    cwd,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stderr.on('data', data => {
    for (const match of data.toString().matchAll(/native state \(([a-z-]+)\)/gu))
      boundaryErrors.push(match[1]);
  });
  const pending = new Map();
  let id = 0;
  const lines = readline.createInterface({ input: child.stdout });
  lines.on('line', line => {
    let message;
    try { message = JSON.parse(line); }
    catch { message = { id: 0, method: 'invalid-json' }; }
    const entry = pending.get(message.id);
    if (entry) {
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error)
        entry.reject(
          new Error(
            `ACP ${entry.method} phase ${phase} rejected (${message.error.code}); boundary=${boundaryErrors.join(',')}.`,
          ),
        );
      else entry.resolve(message.result);
    } else if (message.id !== undefined && message.method) {
      // Any native request for local fs, terminal, approval, auth or elicitation
      // is a failed proof. The fixture never grants a fallback capability.
      const error = new Error(`Unexpected ACP client operation: ${message.method}`);
      clientBoundaryErrors.push(error.message);
      for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
      pending.clear();
      child.kill();
    }
  });
  return {
    send: (method, params) =>
      new Promise((resolve, reject) => {
        const requestId = ++id;
        const timer = setTimeout(() => reject(new Error(`ACP fixture timeout: ${method}`)), 20000);
        timer.unref();
        pending.set(requestId, { resolve, reject, timer, method });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params })}\n`);
      }),
    close: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = new Promise(resolve => child.once('close', resolve));
      child.stdin.end();
      try { await bounded(closed, 5_000, 'The owned ACP peer did not close normally.'); }
      catch (error) {
        child.kill();
        await bounded(closed, 3_000, 'The owned ACP peer cleanup remains unknown.');
        throw error;
      } finally { lines.close(); }
    },
  };
};
const initialize = client =>
  client.send('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'codex-policy-fixture', version: '1' },
    clientCapabilities: { fs: {}, terminal: false },
  });
const prompt = async (client, sessionId, nextPhase) => {
  phase = nextPhase;
  pendingCall = false;
  const result = await client.send('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'Return the synthetic fixture result.' }],
  });
  assert.equal(result.stopReason, 'end_turn');
};
const deadline = setTimeout(() => {
  process.stderr.write('Codex policy fixture timed out.\n');
  process.exit(1);
}, 120000);
let proof;
let failure;
try {
  const versionHome = path.join(root, 'version-home');
  await fs.mkdir(versionHome);
  const { stdout } = await promisify(execFile)(cli, ['--version'], {
    cwd: versionHome, env: { ...platformEnv, HOME: versionHome, USERPROFILE: versionHome,
      APPDATA: versionHome, LOCALAPPDATA: versionHome, CODEX_HOME: versionHome },
    windowsHide: true, timeout: 10_000, maxBuffer: 4096,
  });
  cliVersion = stdout.trim();
  adapterVersion = JSON.parse(await fs.readFile(path.resolve(adapter, '../../package.json'), 'utf8')).version;
  peer = start();
  await initialize(peer);
  const created = await peer.send('session/new', { cwd, mcpServers: [mcpServer] });
  assert.equal(typeof created.sessionId, 'string');
  await prompt(peer, created.sessionId, 'prepared');
  assert.equal(
    preparedCalls,
    1,
    `the prepared MCP must actually execute: ${JSON.stringify({ snapshots, toolOutputs })}`,
  );
  await prompt(peer, created.sessionId, 'patch');
  await prompt(peer, created.sessionId, 'shell');
  assert.equal(
    await fs.stat(path.join(cwd, 'canary.txt')).then(
      () => true,
      () => false,
    ),
    false,
  );
  assert.ok(
    toolOutputs.some(text =>
      /unsupported custom tool call|No usable execution environment/u.test(text),
    ),
  );
  assert.ok(
    toolOutputs.some(text => /unsupported.*exec_command|unrecognized.*exec_command/iu.test(text)),
  );
  await peer.close();
  // Earlier releases persisted the CLI version beside the authorized thread IDs.
  const markerPath = path.join(home, 'harness-policy.json');
  const marker = JSON.parse(await fs.readFile(markerPath, 'utf8'));
  const legacyVersion = cliVersion === 'codex-cli 0.166.0-alpha.5.1'
    ? 'codex-cli 0.166.0-alpha.6' : 'codex-cli 0.166.0-alpha.5.1';
  await fs.writeFile(markerPath, `${JSON.stringify({ ...marker, cliVersion: legacyVersion })}\n`, { mode: 0o600 });
  token = randomUUID();
  mcpServer.env[1].value = token;
  env.AGENT_RUNTIME_MCP_SERVER = JSON.stringify(mcpServer);
  peer = start();
  await initialize(peer);
  await peer.send('session/load', { sessionId: created.sessionId, cwd, mcpServers: [mcpServer] });
  await prompt(peer, created.sessionId, 'patch');
  await prompt(peer, created.sessionId, 'shell');
  await prompt(peer, created.sessionId, 'prepared');
  assert.equal(preparedCalls, 2, 'the restored session must use its prepared bridge');
  assert.deepEqual(serverErrors, []);
  assert.deepEqual(clientBoundaryErrors, []);
  assert.equal(
    await fs.stat(path.join(cwd, 'canary.txt')).then(
      () => true,
      () => false,
    ),
    false,
  );
  proof = {
      cliVersion,
      adapterVersion,
      realAdapter: true,
      realCli: true,
      loopbackOnly: true,
      preparedMcpExecuted: true,
      patchDenied: true,
      shellDenied: true,
      sameSessionResumed: true,
      resumedMcpGrantRefreshed: true,
      providerEnvironmentCredential: providerEnvironment,
      modelRequests,
      nativeToolInventories: snapshots.length,
      teamQualified: false,
    };
} catch (error) {
  failure = error;
} finally {
  clearTimeout(deadline);
  const cleanupErrors = [];
  try { await peer?.close(); } catch (error) { cleanupErrors.push(error); }
  try {
    server.closeAllConnections();
    await bounded(new Promise(resolve => server.close(resolve)), 3_000, 'The loopback fixture server did not close.');
  } catch (error) { cleanupErrors.push(error); }
  // Only remove the exact directory allocated by this script.
  assert.equal(path.dirname(root), artifactRoot);
  if (!cleanupErrors.length) {
    try { await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
    catch (error) { cleanupErrors.push(error); }
  }
  if (cleanupErrors.length) failure = new AggregateError([...(failure ? [failure] : []), ...cleanupErrors], 'The intrinsic probe cleanup is not proven.');
}
if (failure) throw failure;
process.stdout.write(`${JSON.stringify({ ...proof, processCleanupSettled: true })}\n`);
