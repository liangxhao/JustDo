// Offline native pending-input protocol: loopback SSE, paging, reconnect, Stop and canonical consumption.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { pathToFileURL } = require('node:url');
(async () => {
  const root = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'vendor/openclaw-runtime/current');
  const checkSteerNow = process.argv.includes('--steer-now');
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-pending-input-smoke-'));
  const workspace = path.join(state, 'workspace'); fs.mkdirSync(workspace);
  const command = 'node -e "setTimeout(() => {}, 90000)"';
  const token = randomBytes(24).toString('hex');
  let modelFailure; let modelSawSteer = false; let modelSawBackground = false;
  let releasePoll; let lastToolResults = [];
  const backgroundId = tool => tool?.content.match(/session ([\w:-]+)/)?.[1];
  const events = []; let requests = 0; const held = []; let hold = true;
  const provider = http.createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') { response.writeHead(404); response.end(); return; }
    let body = ''; for await (const chunk of request) body += chunk;
    const { messages } = JSON.parse(body); requests++;
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const send = delta => response.write('data: ' + JSON.stringify({ id: 'fixture-chat', object: 'chat.completion.chunk', created: 1, model: 'review-model', choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n');
    if (checkSteerNow) {
      send({ role: 'assistant' });
      const tools = messages.filter(message => message.role === 'tool');
      lastToolResults = tools.map(message => message.content);
      let tool;
      if (!tools.length) {
        tool = { name: 'exec', arguments: { command, host: 'gateway', background: true } };
      } else if (tools.length === 1) {
        const sessionId = backgroundId(tools[0]);
        if (!sessionId) {
          modelFailure = new Error('Background exec did not return a process session: ' + tools[0].content);
          response.end();
          return;
        }
        await new Promise(resolve => {
          releasePoll = resolve;
          response.on('close', resolve);
        });
        if (response.destroyed) return;
        tool = { name: 'process', arguments: { action: 'poll', sessionId, timeout: 30_000 } };
      } else if (tools.length === 2 && messages.some(message =>
        message.role === 'user' && String(message.content).includes('Accelerate this exact input.'))) {
        modelSawSteer = true;
        tool = { name: 'process', arguments: { action: 'list' } };
      } else if (tools.length === 3) {
        modelSawBackground = tools[2].content.split('\n').some(line => line.includes(backgroundId(tools[0])) && /running/i.test(line));
        const processId = backgroundId(tools[0]);
        tool = { name: 'process', arguments: { action: 'kill', sessionId: processId } };
      }
      if (tool) {
        send({ tool_calls: [{ index: 0, id: 'fixture-' + requests, type: 'function',
          function: { name: tool.name, arguments: JSON.stringify(tool.arguments) } }] });
        response.end('data: ' + JSON.stringify({ id: 'fixture-chat', object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
        return;
      }
    }
    send({ role: 'assistant', content: 'Synthetic local response. ' });
    const finish = () => {
      if (response.destroyed || response.writableEnded) return;
      send({ content: 'Complete.' });
      response.write('data: ' + JSON.stringify({ id: 'fixture-chat', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }) + '\n\n');
      response.end('data: [DONE]\n\n');
    };
    if (hold) held.push(finish); else finish();
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  const modelPort = provider.address().port;
  const reservation = net.createServer(); await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  const config = {
    gateway: { mode: 'local', bind: 'loopback', port, auth: { mode: 'token', token } },
    update: { checkOnStart: false, auto: { enabled: false } },
    models: { catalogRefresh: { enabled: false }, mode: 'replace', providers: { fixture: { baseUrl: `http://127.0.0.1:${modelPort}/v1`, api: 'openai-completions', apiKey: 'isolated-fixture-key', models: [{ id: 'review-model', name: 'Fixture', reasoning: true, input: ['text'], contextWindow: 32768, maxTokens: 1024 }] } } },
    agents: { entries: { main: {} }, defaults: { workspace, model: { primary: 'fixture/review-model' }, thinkingDefault: 'high', verboseDefault: 'full', systemAgent: { agentId: 'main' } } },
    messages: { queue: { mode: 'followup', cap: 40 } },
    tools: { codeMode: { enabled: false }, ...(checkSteerNow && { exec: { host: 'gateway', mode: 'full' }, allow: ['exec', 'process'] }) },
    plugins: { allow: ['memory-core'], entries: { 'memory-core': { enabled: true } } },
  };
  fs.writeFileSync(path.join(state, 'openclaw.json'), JSON.stringify(config));
  const env = { ...process.env, OPENCLAW_HOME: state, OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: path.join(state, 'openclaw.json'), OPENCLAW_NO_RESPAWN: '1' };
  Object.assign(process.env, { OPENCLAW_HOME: state, OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: path.join(state, 'openclaw.json') });
  let output = ''; let client;
  const child = spawn(process.execPath, [path.join(root, 'gateway-launcher.cjs'), 'gateway', 'run', '--allow-unconfigured', '--port', String(port)], { env, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
  child.stdout.on('data', data => output += data); child.stderr.on('data', data => output += data);
  const waitFor = async (predicate, label, timeout = 85000) => { const deadline = Date.now() + timeout; while (!predicate()) { if (modelFailure) throw modelFailure; if (child.exitCode !== null) throw new Error('Gateway exited: '+child.exitCode); if (Date.now() > deadline) throw new Error(label+' timed out'); await new Promise(resolve => setTimeout(resolve, 100)); } };
  const deadline = setTimeout(() => child.kill(), 240000);
  try {
    const file = fs.readdirSync(path.join(root, 'dist')).find(name => /^client-.*\.mjs$/.test(name) && fs.readFileSync(path.join(root, 'dist', name), 'utf8').includes('GatewayClient as t'));
    const { t: GatewayClient } = await import(pathToFileURL(path.join(root, 'dist', file)).href);
    const connect = async () => {
      let hello;
      client = new GatewayClient({
        url: `ws://127.0.0.1:${port}`, token, clientName: 'gateway-client', mode: 'backend',
        caps: ['tool-events'],
        scopes: ['operator.admin'], onHelloOk: value => { hello = value; }, onEvent: event => events.push(event),
      });
      client.start();
      await waitFor(() => hello, 'connect');
      return hello;
    };
    const readHistory = async params => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await client.request('chat.history', params);
        } catch (error) {
          if (!error.retryable || error.code !== 'UNAVAILABLE' || attempt >= 4) throw error;
          await new Promise(resolve => setTimeout(resolve, error.retryAfterMs ?? 250));
        }
      }
    };
    const hello = await connect();
    if (checkSteerNow) {
      assert.ok(hello.features.methods.includes('chat.steerNow'));
      await client.request('sessions.subscribe', {});
      hold = false;
      const createWaitingSteer = async name => {
        const sessionKey = `agent:main:${name}-fixture`;
        const created = await client.request('sessions.create', { key: sessionKey, cwd: workspace, permissionMode: 'full' });
        await client.request('sessions.messages.subscribe', { key: sessionKey });
        const active = name + '-active';
        const input = name + '-input';
        await client.request('chat.send', { sessionKey, message: 'Start the synthetic background command.', idempotencyKey: active });
        await waitFor(() => releasePoll, 'model ready to poll the background process');
        const sessionId = created.sessionId ?? created.session?.sessionId;
        assert.ok(sessionId, 'exact physical session identity');
        const accepted = await client.request('chat.send', {
          sessionKey, sessionId, message: 'Accelerate this exact input.', queueMode: 'steer',
          idempotencyKey: input, suppressCommandInterpretation: true,
        });
        const history = () => readHistory({
          sessionKey, inputRunIds: [input], limit: 20, maxChars: 500_000, maxBytes: 64 * 1024, toolResultMaxChars: 2_000,
        });
        const getPending = async () => (await history()).pendingInputs?.items.find(item => item.runId === input);
        const waitForSteer = async status => {
          let item;
          for (let attempt = 0; attempt < 25; attempt++) {
            if ((item = await getPending())?.steerNow?.status === status) break;
            await new Promise(resolve => setTimeout(resolve, 120));
          }
          return item;
        };
        const blocked = await waitForSteer('blocked');
        assert.deepEqual(blocked?.steerNow, { status: 'blocked', tools: [] },
          'Expected pending steer during a model request: ' + JSON.stringify({ accepted, blocked, lastToolResults }));
        const afterModelWait = events.length;
        releasePoll();
        releasePoll = undefined;
        await waitFor(() => events.slice(afterModelWait).some(event => event.event === 'sessions.changed' &&
          event.payload?.sessionKey === sessionKey && event.payload?.reason === 'agent.input.steering'),
        'steering availability notification');
        const item = await waitForSteer('available');
        assert.deepEqual(item?.steerNow, { status: 'available', tools: ['process'] },
          'Expected waiting steer after: ' + JSON.stringify({ accepted, requests, itemState: item?.state, queued: item?.queued, lastToolResults }));
        assert.equal(item.queued, undefined, 'steer can be pending outside followup membership');
        return { params: { sessionKey, sessionId, runId: input }, active, history, getPending };
      };
      const waiting = await createWaitingSteer('accelerate');
      await client.stopAndWait();
      await connect();
      await client.request('sessions.subscribe', {});
      await client.request('sessions.messages.subscribe', { key: waiting.params.sessionKey });
      assert.equal((await waiting.getPending()).steerNow.status, 'available');
      assert.equal((await client.request('chat.steerNow', { ...waiting.params, runId: waiting.active })).status, 'settled');
      const sendNow = params => client.request('chat.steerNow', params);
      const interrupted = await Promise.all([sendNow(waiting.params), sendNow(waiting.params)]);
      assert.ok(interrupted.some(result => result.status === 'interrupted'));
      assert.ok(interrupted.every(result => ['interrupted', 'settled'].includes(result.status)));
      const settled = active => events.find(event => event.event === 'agent' && event.payload?.runId === active &&
        event.payload.stream === 'lifecycle' && event.payload.data?.executionSettled === true);
      await waitFor(() => settled(waiting.active), 'continued run settled');
      const committed = (await waiting.history()).messages.filter(message =>
        message.role === 'user' && message.__openclaw?.idempotencyKey === waiting.params.runId + ':user');
      assert.equal(committed.length, 1, 'interrupted wait admits the input once');
      assert.equal(committed[0].__openclaw.steerTargetRunId, waiting.active);
      assert.ok(modelSawSteer && modelSawBackground,
        'model receives the steer while background process still runs: ' + JSON.stringify({ modelSawSteer, modelSawBackground, lastToolResults }));
      assert.equal((await sendNow(waiting.params)).status, 'settled');
      const stopping = await createWaitingSteer('stop-waiting');
      await client.request('sessions.abort', { key: stopping.params.sessionKey, clearQueued: true });
      await waitFor(() => settled(stopping.active), 'stopped run settled');
      assert.equal((await sendNow(stopping.params)).status, 'settled');
      const stopped = await stopping.history();
      assert.ok(!stopped.messages.some(message => message.__openclaw?.idempotencyKey === stopping.params.runId + ':user'));
      assert.ok(!(await stopping.getPending())?.steerNow);
      console.log(JSON.stringify({ ok: true, restoredAfterReconnect: true, interrupted: interrupted.map(result => result.status),
        consumedOnceInActiveRun: true, backgroundCommandSurvived: true, stopSettled: true }));
      return;
    }
    const key = 'agent:main:justdo:pending-smoke';
    await client.request('sessions.create', { key, cwd: workspace, permissionMode: 'guarded' });
    await client.request('sessions.messages.subscribe', { key });
    const active = 'active-' + randomBytes(6).toString('hex');
    await client.request('chat.send', { sessionKey: key, message: 'Hold this synthetic response.', idempotencyKey: active });
    await waitFor(() => held.length === 1, 'model held');
    const runIds = [];
    for (let index = 0; index < 21; index++) {
      const runId = 'pending-' + index + '-' + randomBytes(4).toString('hex'); runIds.push(runId);
      await client.request('chat.send', { sessionKey: key, message: 'Queued synthetic input ' + index, queueMode: 'followup', idempotencyKey: runId });
    }
    const page = await readHistory({ sessionKey: key, limit: 20, inputRunIds: runIds });
    assert.equal(page.pendingInputs.total, 21);
    assert.equal(page.pendingInputs.items.length, 20);
    const observedQueuedCount = page.pendingInputs.queuedCount;
    assert.ok(page.pendingInputs.items.every(item => item.state === 'queued'));
    assert.ok(page.pendingInputs.nextBefore);
    assert.equal(page.inputReceipts.length, 21);
    assert.ok(page.inputReceipts.every(item => item.state === 'pending'));
    const older = await readHistory({ sessionKey: key, limit: 20, pendingBefore: page.pendingInputs.nextBefore });
    assert.equal(older.pendingInputs.items.length, 1);
    const ids = [...page.pendingInputs.items, ...older.pendingInputs.items].map(item => item.id);
    assert.equal(new Set(ids).size, 21);
    assert.deepEqual(new Set([...page.pendingInputs.items, ...older.pendingInputs.items].map(item => item.runId)), new Set(runIds));
    // A fresh transport must recover accepted inputs solely from native history.
    await client.stopAndWait();
    await connect();
    const restored = await readHistory({ sessionKey: key, inputRunIds: runIds });
    assert.equal(restored.pendingInputs.total, 21);
    const withdrawn = await client.request('chat.abort', { sessionKey: key, runId: runIds[0], discardPendingInput: true });
    assert.equal(withdrawn.aborted, true);
    assert.deepEqual(withdrawn.runIds, [runIds[0]]);
    const afterWithdraw = await readHistory({ sessionKey: key, inputRunIds: runIds });
    const withdrawnReceipt = afterWithdraw.inputReceipts.find(item => item.runId === runIds[0]);
    assert.ok(!withdrawnReceipt || withdrawnReceipt.cancelled === true);
    assert.equal(afterWithdraw.inFlightRun?.runId, active);
    await client.request('sessions.abort', { key, clearQueued: true });
    const stopped = await readHistory({ sessionKey: key, inputRunIds: runIds });
    assert.equal(stopped.pendingInputs.queuedCount, 0);
    const retainedCount = withdrawnReceipt ? 21 : 20;
    assert.equal(stopped.pendingInputs.total, retainedCount);
    assert.equal(stopped.inputReceipts.length, retainedCount);
    assert.ok(stopped.inputReceipts.every(item => item.state === 'pending' && item.cancelled === true));
    const consumeKey = 'agent:main:justdo:consume-smoke';
    await client.request('sessions.create', { key: consumeKey, cwd: workspace, permissionMode: 'guarded' });
    await client.request('sessions.messages.subscribe', { key: consumeKey });
    await client.request('chat.send', { sessionKey: consumeKey, message: 'Hold another response.', idempotencyKey: 'consume-active' });
    await waitFor(() => held.length >= 2, 'second model held');
    const consumedRun = 'consume-next';
    await client.request('chat.send', { sessionKey: consumeKey, message: 'Consume this exact queued input.', queueMode: 'followup', idempotencyKey: consumedRun });
    const before = await readHistory({ sessionKey: consumeKey, inputRunIds: [consumedRun] });
    assert.equal(before.inputReceipts[0].state, 'pending');
    hold = false; held[held.length - 1]();
    let consumed;
    const canonicalInput = message => message.role === 'user' &&
      (message.idempotencyKey === consumedRun + ':user' || message.__openclaw?.idempotencyKey === consumedRun + ':user');
    const end = Date.now() + 60000;
    while (Date.now() < end) {
      consumed = await readHistory({ sessionKey: consumeKey, inputRunIds: [consumedRun], limit: 50 });
      if (consumed.messages.some(canonicalInput) && !consumed.pendingInputs.items.some(item => item.runId === consumedRun)) break;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const canonical = consumed.messages.filter(canonicalInput);
    assert.equal(canonical.length, 1, 'Consumed input appears exactly once in native history');
    assert.equal(canonical[0].content, 'Consume this exact queued input.');
    assert.ok(canonical[0].__openclaw?.id, 'Native canonical message identity');
    assert.ok(!consumed.pendingInputs.items.some(item => item.runId === consumedRun));
    const receipt = consumed.inputReceipts.find(item => item.runId === consumedRun);
    if (receipt) {
      assert.equal(receipt.state, 'consumed');
      assert.equal(receipt.consumedByEventId, canonical[0].__openclaw.id);
      assert.ok(consumed.inputConsumptions.some(item => item.runId === consumedRun && item.consumedByEventId === receipt.consumedByEventId));
    }
    console.log(JSON.stringify({ ok: true, state, requests, accepted: 21, observedQueuedCount,
      pageSizes: [20, 1], reconnect: true, withdrewExactQueuedInput: true, stopRetainedCancelled: stopped.pendingInputs.total,
      consumedReceiptState: receipt?.state ?? 'absent', inputConsumptions: consumed.inputConsumptions.length,
      canonicalDedup: true, canonicalIdentity: { id: canonical[0].__openclaw.id,
        idempotencyKey: canonical[0].__openclaw.idempotencyKey, rawSeq: canonical[0].__openclaw.transcriptPosition?.rawSeq } }));
  } finally {
    clearTimeout(deadline); if(client) await client.stopAndWait().catch(() => client.stop()); child.kill(); provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve));
    fs.writeFileSync(path.join(state, 'smoke.log'), output.replaceAll(token, '<fixture-token>')); console.log('Smoke log: '+path.join(state, 'smoke.log'));
  }
})().catch(error => { console.error(error); process.exitCode=1; });
