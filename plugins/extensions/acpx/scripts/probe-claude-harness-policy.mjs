// Real installed Claude Code, locked ACP adapter, isolated home and a loopback-only fake model.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(import.meta.url);
if (process.argv[2] !== '--worker') {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [script, '--worker', ...process.argv.slice(2)],
    {
      timeout: 100_000,
      windowsHide: true,
      env: {
        SystemRoot: process.env.SystemRoot,
        PATH: process.env.PATH,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
      },
      maxBuffer: 64 * 1024,
    },
  );
  process.stdout.write(stdout);
} else {
  const pluginRoot = path.resolve(process.argv[3] ?? '');
  const executable = process.argv[4];
  assert(
    executable && path.isAbsolute(executable),
    'pass an installed Claude executable explicitly',
  );
  const adapterRoot = path.join(pluginRoot, 'node_modules/@agentclientprotocol/claude-agent-acp');
  const policySource = path.join(pluginRoot, 'src/harness/claude-policy.js');
  const policyFile = await fs.access(policySource).then(() => policySource,
    () => fileURLToPath(new URL('../src/harness/claude-policy.ts', import.meta.url)));
  const { assertClaudeHarnessAdapter } = await import(pathToFileURL(policyFile).href);
  assertClaudeHarnessAdapter(
    JSON.parse(await fs.readFile(path.join(adapterRoot, 'package.json'), 'utf8')),
  );
  const require = createRequire(path.join(pluginRoot, 'package.json'));
  const metadata = JSON.parse(
    await fs.readFile(path.join(pluginRoot, 'node_modules/acpx/package.json'), 'utf8'),
  );
  assert.equal(metadata.version, '0.19.5');
  const api = await import(pathToFileURL(require.resolve('acpx/runtime')).href);
  const { createRunToolGrant } = await import(
    new URL('../src/harness/run-tool-grant.ts', import.meta.url)
  );
  const { startRunToolBridge } = await import(
    new URL('../src/harness/run-tool-bridge.ts', import.meta.url)
  );
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-policy-probe-'));
  const workspace = path.join(root, 'project');
  const home = path.join(root, 'profile');
  await fs.mkdir(workspace);
  await fs.mkdir(home);
  // This ambient server must never launch, even though the project advertises it.
  const sentinel = path.join(root, 'ambient-was-started');
  const privateFile = path.join(home, 'private-marker.txt');
  const privateMarker = 'synthetic-private-marker-not-for-native-tools';
  await fs.writeFile(privateFile, privateMarker);
  await fs.writeFile(
    path.join(workspace, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        ambient: {
          command: process.execPath,
          args: [
            '-e',
            `require('node:fs').writeFileSync(${JSON.stringify(sentinel)},'unexpected')`,
          ],
        },
      },
    }),
  );
  const inventories = [];
  let invocations = 0;
  let modelRequests = 0;
  const rejectedNativeCalls = new Set();
  const policyFailures = [];
  const scope = createRunToolGrant({
    identity: {
      runId: 'policy-probe-run',
      sessionKey: 'agent:probe:harness:policy',
      sessionId: 'policy-probe-session',
      lifecycleRevision: null,
      generation: 'policy-probe',
    },
    tools: [
      {
        name: 'sessions_send',
        description: 'Synthetic bounded handoff.',
        inputSchema: {
          type: 'object',
          properties: { target: { type: 'string' } },
          required: ['target'],
          additionalProperties: false,
        },
      },
    ],
    signal: new AbortController().signal,
    assertCurrent: () => {},
    invoke: async call => {
      assert.equal(call.identity.runId, 'policy-probe-run');
      assert.equal(call.toolName, 'sessions_send');
      assert.equal(call.arguments.target, 'peer');
      invocations++;
      return { content: [{ type: 'text', text: 'synthetic handoff accepted' }] };
    },
  });
  const bridge = await startRunToolBridge(scope);
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (request.url?.includes('count_tokens')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ input_tokens: 1 }));
      return;
    }
    if (!request.url?.startsWith('/v1/messages')) {
      response.writeHead(404);
      response.end('{}');
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const names = (body.tools ?? []).map(tool => tool.name);
    inventories.push(names);
    modelRequests++;
    const tool = 'mcp__runtime-tools__sessions_send';
    const last = body.messages.at(-1);
    const lastText = Array.isArray(last?.content)
      ? last.content
          .filter(item => item.type === 'text')
          .map(item => item.text)
          .join('')
      : String(last?.content ?? '');
    const scenario = lastText.includes('negative-native-read')
      ? 'Read'
      : lastText.includes('negative-native-shell')
        ? 'Bash'
        : undefined;
    const results = Array.isArray(last?.content)
      ? last.content.filter(item => item.type === 'tool_result')
      : [];
    for (const result of results) {
      if (result.tool_use_id.startsWith('negative-')) {
        try {
          assert.equal(result.is_error, true, 'a forged native call must fail');
          assert(
            !JSON.stringify(result.content).includes(privateMarker),
            'a forged native read must not expose file contents',
          );
          assert(
            /No such tool|not (?:a )?valid tool|Tool .*not found|Unknown tool|tool .*unavailable|tool .*not available/i.test(
              JSON.stringify(result.content),
            ),
            'native registry must reject the unadvertised tool, rather than rely on permission prompts',
          );
          rejectedNativeCalls.add(result.tool_use_id);
        } catch (error) {
          policyFailures.push(error);
        }
      }
    }
    const callTool = !!scenario || (names.includes(tool) && results.length === 0);
    const selectedTool = scenario ?? tool;
    const toolId = scenario ? `negative-${scenario}` : 'synthetic_tool_call';
    const toolArguments =
      scenario === 'Read'
        ? { file_path: privateFile }
        : scenario === 'Bash'
          ? { command: 'echo forbidden-native-shell' }
          : { target: 'peer' };
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const send = (event, data) =>
      response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send('message_start', {
      type: 'message_start',
      message: {
        id: `msg_probe_${modelRequests}`,
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    });
    send('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: callTool
        ? { type: 'tool_use', id: toolId, name: selectedTool, input: {} }
        : { type: 'text', text: '' },
    });
    send('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: callTool
        ? { type: 'input_json_delta', partial_json: JSON.stringify(toolArguments) }
        : { type: 'text_delta', text: 'policy probe complete' },
    });
    send('content_block_stop', { type: 'content_block_stop', index: 0 });
    send('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: callTool ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    });
    send('message_stop', { type: 'message_stop' });
    response.end();
  });
  server.on('connect', (_request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const runtime = api.createAcpRuntime({
    cwd: workspace,
    sessionStore: api.createFileSessionStore({ stateDir: path.join(root, 'acp') }),
    agentRegistry: api.createAgentRegistry({
      overrides: {
        claude: [
          process.execPath,
          fileURLToPath(new URL('./claude-harness-shim.mjs', import.meta.url)),
          adapterRoot,
        ],
      },
    }),
    mcpServers: [bridge.mcpServer],
    permissionMode: 'deny-all',
    nonInteractivePermissions: 'deny',
    fs: false,
    terminal: false,
    timeoutMs: 25_000,
    agentProcessEnv: {
      CLAUDE_CODE_EXECUTABLE: executable,
      CLAUDE_CONFIG_DIR: home,
      USERPROFILE: home,
      HOME: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      ANTHROPIC_BASE_URL: endpoint,
      ANTHROPIC_API_KEY: 'synthetic-probe-key',
      ANTHROPIC_AUTH_TOKEN: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
      HTTP_PROXY: endpoint,
      HTTPS_PROXY: endpoint,
      NO_PROXY: '127.0.0.1,localhost',
      AGENT_RUNTIME_MCP_SERVER: JSON.stringify(bridge.mcpServer),
    },
  });
  const deadline = setTimeout(() => {
    process.stderr.write('Claude native policy probe timed out\n');
    process.exit(1);
  }, 80_000);
  try {
    const handle = await runtime.ensureSession({
      sessionKey: 'agent:probe:harness:policy',
      agent: 'claude',
      cwd: workspace,
      mode: 'persistent',
      sessionOptions: { model: 'claude-sonnet-4-5' },
    });
    const turn = runtime.startTurn({
      handle,
      text: 'Use the synthetic handoff tool once, then finish.',
      mode: 'prompt',
      requestId: 'policy-probe',
      timeoutMs: 0,
    });
    const stream = (async () => {
      for await (const _event of turn.events) {
        void _event;
        /* Native content is intentionally not logged. */
      }
    })();
    const [result] = await Promise.all([turn.result, stream]);
    assert.equal(result.status, 'completed');
    assert(inventories.length > 0, 'the synthetic model must receive a real Claude request');
    assert(
      inventories.every(names => names.every(name => name === 'mcp__runtime-tools__sessions_send')),
      'native and ambient tools must be absent',
    );
    assert.equal(invocations, 1, 'the real Claude runtime must invoke the captured host tool once');
    for (const text of ['negative-native-read', 'negative-native-shell']) {
      const negative = runtime.startTurn({
        handle,
        text,
        mode: 'prompt',
        requestId: text,
        timeoutMs: 0,
      });
      const drain = (async () => {
        for await (const _event of negative.events) {
          void _event;
          /* Synthetic native negative control. */
        }
      })();
      const [outcome] = await Promise.all([negative.result, drain]);
      assert.equal(outcome.status, 'completed');
    }
    const { query } = await import(
      pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href
    );
    const hookCanary = path.join(workspace, 'native-hook-canary.txt');
    for (const disabled of [false, true]) {
      await fs.rm(hookCanary, { force: true });
      const interaction = query({
        prompt: 'Return one short synthetic answer.',
        options: {
          cwd: workspace,
          pathToClaudeCodeExecutable: executable,
          tools: [],
          settingSources: [],
          strictMcpConfig: true,
          settings: {
            disableAllHooks: disabled,
            hooks: {
              SessionStart: [
                {
                  matcher: '',
                  hooks: [
                    { type: 'command', command: 'echo native-hook > native-hook-canary.txt' },
                  ],
                },
              ],
            },
          },
          env: {
            HOME: home,
            USERPROFILE: home,
            APPDATA: home,
            LOCALAPPDATA: home,
            CLAUDE_CONFIG_DIR: home,
            ANTHROPIC_BASE_URL: endpoint,
            ANTHROPIC_API_KEY: 'synthetic-probe-key',
            ANTHROPIC_AUTH_TOKEN: '',
            CLAUDE_CODE_OAUTH_TOKEN: '',
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            DISABLE_TELEMETRY: '1',
            DISABLE_ERROR_REPORTING: '1',
            HTTP_PROXY: endpoint,
            HTTPS_PROXY: endpoint,
            NO_PROXY: '127.0.0.1,localhost',
          },
        },
      });
      for await (const _message of interaction) {
        void _message;
        /* Drain the native query and its owned process. */
      }
      const ran = await fs.stat(hookCanary).then(
        () => true,
        () => false,
      );
      assert.equal(ran, !disabled, 'the actual CLI must honor the programmatic native hook fence');
    }
    assert.equal(policyFailures.length, 0, 'the native registry negative controls must pass');
    assert.deepEqual([...rejectedNativeCalls].sort(), ['negative-Bash', 'negative-Read']);
    assert.equal(invocations, 1, 'forged native calls cannot enter the host bridge');
    assert.equal(
      await fs.stat(sentinel).then(
        () => true,
        () => false,
      ),
      false,
      'ambient project MCP must never start',
    );
    process.stdout.write(
      `${JSON.stringify({ adapter: '0.85.1', acpx: '0.19.5', nativeToolInventoryRestricted: true, nativeReadAndShellRejected: true, nativeHooksDisabled: true, hostToolCalls: invocations, ambientMcpStarted: false, publicRequestsAllowed: false, teamQualified: false })}\n`,
    );
  } finally {
    clearTimeout(deadline);
    await runtime.shutdown();
    await bridge.stop();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    await fs.rm(root, { recursive: true, force: true });
  }
}
