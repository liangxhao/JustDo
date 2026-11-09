// Hermetic protocol probe. The only subprocess is this file in --peer mode.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(import.meta.url);

function servePeer() {
  const send = value => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
  const reply = (id, result) => send({ id, result });
  let sessionId = 'probe-native-session';
  let servers = [];
  let waiting;
  let pendingPermission;
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on('line', line => {
    const request = JSON.parse(line);
    if (request.id === 'probe-permission' && !request.method) {
      const prompt = pendingPermission;
      pendingPermission = undefined;
      if (prompt) {
        output(
          `permission:${request.result?.outcome?.optionId ?? request.result?.outcome?.outcome}`,
        );
        reply(prompt.id, { stopReason: 'end_turn' });
      }
      return;
    }
    switch (request.method) {
      case 'initialize':
        reply(request.id, {
          protocolVersion: request.params.protocolVersion,
          agentCapabilities: { loadSession: true },
          authMethods: [],
          agentInfo: { name: 'harness-boundary-probe', version: '1' },
        });
        break;
      case 'session/new':
      case 'session/load':
        servers = request.params.mcpServers ?? [];
        sessionId = request.params.sessionId ?? sessionId;
        reply(request.id, request.method === 'session/new' ? { sessionId } : {});
        break;
      case 'session/prompt': {
        const text = request.params.prompt.map(item => item.text ?? '').join('');
        if (text === 'wait') {
          waiting = request;
          output('waiting');
        } else if (text === 'request-write') {
          pendingPermission = request;
          send({
            id: 'probe-permission',
            method: 'session/request_permission',
            params: {
              sessionId,
              toolCall: {
                toolCallId: 'probe-write',
                kind: 'edit',
                title: 'Probe write',
                status: 'pending',
              },
              options: [
                { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
              ],
            },
          });
        } else {
          output(JSON.stringify({ sessionId, servers: servers.map(server => server.name) }));
          reply(request.id, { stopReason: 'end_turn' });
        }
        break;
      }
      case 'session/cancel':
        if (waiting) {
          reply(waiting.id, { stopReason: 'cancelled' });
          waiting = undefined;
        }
        break;
      default:
        if (request.id !== undefined) reply(request.id, {});
    }
  });
  function output(text) {
    send({
      method: 'session/update',
      params: {
        sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      },
    });
  }
  input.on('close', () => process.exit(0));
}

async function probe() {
  const require = createRequire(new URL('../package.json', import.meta.url));
  const { createAcpRuntime, createAgentRegistry, createFileSessionStore } = await import(
    pathToFileURL(require.resolve('acpx/runtime')).href
  );
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'acp-harness-probe-'));
  const ownedRuntimes = [];
  let scope = 'run-one';
  let request = 0;
  const makeRuntime = () => {
    const runtime = createAcpRuntime({
      cwd: temporaryRoot,
      sessionStore: createFileSessionStore({ stateDir: temporaryRoot }),
      agentRegistry: createAgentRegistry({
        overrides: { fixture: [process.execPath, script, '--peer'] },
      }),
      permissionMode: 'deny-all',
      nonInteractivePermissions: 'deny',
      timeoutMs: 5_000,
      fs: false,
      terminal: false,
      mcpServers: () => [{ name: scope, command: process.execPath, args: [], env: [] }],
    });
    ownedRuntimes.push(runtime);
    return runtime;
  };
  const input = {
    sessionKey: 'agent:probe:harness:protocol',
    agent: 'fixture',
    mode: 'persistent',
  };
  const start = (runtime, handle, text) =>
    runtime.startTurn({
      handle,
      text,
      mode: 'prompt',
      requestId: `probe-${++request}`,
      timeoutMs: 0,
    });
  const complete = async (runtime, handle, text) => {
    const turn = start(runtime, handle, text);
    let output = '';
    const stream = (async () => {
      for await (const event of turn.events) if (event.type === 'text_delta') output += event.text;
    })();
    const [result] = await Promise.all([turn.result, stream]);
    assert.equal(result.status, 'completed');
    return output;
  };
  let primaryFailure;
  try {
    const first = makeRuntime();
    const handle = await first.ensureSession(input);
    const firstResult = JSON.parse(await complete(first, handle, 'inspect'));
    assert.deepEqual(firstResult.servers, ['run-one']);
    scope = 'run-two';
    const retained = JSON.parse(await complete(first, handle, 'inspect'));
    assert.deepEqual(
      retained.servers,
      ['run-one'],
      'a retained ACP connection keeps its previous MCP configuration',
    );
    assert.equal(await complete(first, handle, 'request-write'), 'permission:reject');

    const waitingTurn = start(first, handle, 'wait');
    let notifyWaiting;
    const waiting = new Promise(resolve => {
      notifyWaiting = resolve;
    });
    const stream = (async () => {
      for await (const event of waitingTurn.events) {
        if (event.type === 'text_delta' && event.text === 'waiting') notifyWaiting();
      }
    })();
    await Promise.race([
      waiting,
      waitingTurn.result.then(() => {
        throw new Error('waiting prompt ended prematurely');
      }),
    ]);
    await waitingTurn.cancel({ reason: 'protocol probe' });
    assert.equal((await waitingTurn.result).status, 'cancelled');
    await stream;
    await first.shutdown();

    const second = makeRuntime();
    const resumed = await second.ensureSession(input);
    assert.equal(
      resumed.backendSessionId,
      handle.backendSessionId,
      'shutdown must retain the original native session',
    );
    assert.equal(
      resumed.acpxRecordId,
      handle.acpxRecordId,
      'reload must reuse the original physical record',
    );
    const next = JSON.parse(await complete(second, resumed, 'inspect'));
    assert.deepEqual(
      next.servers,
      ['run-two'],
      'a fresh client loads the same session with the new MCP configuration',
    );
    assert.equal(next.sessionId, firstResult.sessionId);
    return {
      retainedClientRefreshesMcp: false,
      shutdownReloadPreservesSession: true,
      shutdownReloadRefreshesMcp: true,
      permissionDenial: true,
      canonicalCancellation: true,
      teamQualified: false,
    };
  } catch (error) {
    primaryFailure = error;
    throw error;
  } finally {
    const results = await Promise.allSettled(ownedRuntimes.map(runtime => runtime.shutdown()));
    const failure = results.find(result => result.status === 'rejected');
    // This exact directory was allocated above; never follow an arbitrary cleanup path.
    assert.equal(path.dirname(temporaryRoot), path.resolve(os.tmpdir()));
    await fs.rm(temporaryRoot, { recursive: true, force: true });
    // eslint-disable-next-line no-unsafe-finally -- Uncertain cleanup must reject an otherwise successful probe.
    if (failure && !primaryFailure) throw failure.reason;
  }
}

if (process.argv[2] === '--peer') servePeer();
else {
  const deadline = setTimeout(() => {
    process.stderr.write('ACP harness probe timed out\n');
    process.exit(1);
  }, 45_000);
  try {
    process.stdout.write(`${JSON.stringify(await probe())}\n`);
  } finally {
    clearTimeout(deadline);
  }
}
