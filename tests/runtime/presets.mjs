import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { Context } from '@deepseek-ai/cordis';
import AgentRegistry from '@deepseek-ai/dsh-agent';
import AgentLoop from '@deepseek-ai/dsh-agent-loop';
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local';
import LlmRuntime, { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import SessionData from '@deepseek-ai/dsh-session-data-persisted';
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import Projections from '@deepseek-ai/dsh-session-projection';
import SessionStore from '@deepseek-ai/dsh-session-store';
import SubagentRuntime from '@deepseek-ai/dsh-subagent';
import * as SpawnSubagent from '@deepseek-ai/dsh-subagent-spawn-in-process';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import * as NativeTools from '@deepseek-ai/dsh-tool-registry-native';
import Tools, { defineTool } from '@deepseek-ai/dsh-tools';
import UserQuestions from '@deepseek-ai/dsh-user-questions';
import { build } from 'esbuild';

const bundle = await build({
  stdin: {
    contents: "export * from './src/host/presets/index.ts';export * from './src/host/execution/workspace.ts';export * from './src/host/execution/workspace-shell.ts';export * from './src/host/execution/subtasks.ts';export * from './src/host/session/subtask-status.ts';export * from './src/host/session/session-files.ts';export * from './src/shared/agents/runtime-settings.ts';" +
      "export * from './src/host/session/attachment-access.ts';export * from './src/host/session/attachments.ts';export * from './src/node/attachments/local-file.ts';",
    resolveDir: resolve(import.meta.dirname, '../..'),
  },
  bundle: true, packages: 'external', write: false, format: 'esm', platform: 'node',
});
const url = new URL('?presets', import.meta.url).href;
const hook = registerHooks({
  load(id, context, next) {
    return id === url ? { source: bundle.outputFiles[0].text, shortCircuit: true, format: 'module' } : next(id, context);
  },
});
const { admit, authorizeMessageAttachments, enableAttachmentReader, HostSubprocess, identifyLocalFile, installSubtaskTool,
  messageWithAttachments, mountPresetFeatures, mountWorkspace, ownedSubtaskIds, readSubtaskStatuses, runtimeSettingsDefaults,
  trackSubtasks, validateRuntimeSettings, workspaceCommandTool } = await import(url);
hook.deregister();

async function fixture(t, { approveCommand, persistentShell = 'local', mountSandbox = false, subtasks = false,
  defaultPreset, subagentOptions, subagentMaxDepth = runtimeSettingsDefaults.subagentMaxDepth,
  maxActiveSubagents = runtimeSettingsDefaults.maxActiveSubagents } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'session-presets-'));
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  await ctx.plugin(LlmRuntime);
  await ctx.plugin(Jsonl, { root: directory, compression: 'none' });
  await ctx.plugin(SessionData);
  await ctx.plugin(SessionStore);
  await ctx.plugin(Projections);
  await ctx.plugin(SystemPrompt, { personaPrefix: '' });
  await ctx.plugin(Tools);
  await ctx.plugin(NativeTools);
  await ctx.plugin(AgentRegistry);
  await ctx.plugin(AgentLoop);
  if (approveCommand) {
    const folder = join(directory, 'project');
    await mkdir(folder);
    await ctx.plugin(HostSubprocess);
    const workspace = await mountWorkspace(ctx, folder, 'command', mountSandbox, approveCommand);
    ctx.on('tools/execute', (exec, next) => workspace.names.has(exec.name) ? workspace.execute(exec, next) : next(), { global: true });
  }
  let writes = 0;
  const result = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] };
  ctx.tools.register(defineTool({
    name: 'write_record', description: 'Write a test record.', parameters: {}, output: result,
    execute: () => { writes++; return 'updated'; },
  }));
  const presets = await mountPresetFeatures(ctx, { defaultPreset, ...(approveCommand && { persistentShell }) });
  if (subtasks) {
    await ctx.plugin(SubagentRuntime, { maxDepth: subagentMaxDepth, maxActiveSubagents });
    await ctx.plugin(SpawnSubagent, { providerName: 'spawn' });
    installSubtaskTool(ctx, subagentOptions);
  }
  const id = SessionId(randomUUID());
  const agentOptions = { provider: 'test', model: 'test', maxTokens: 64 };
  const setup = presets.setup;
  const open = () => ctx.agents.create({ sessionId: id, setup, agentOptions, meta: { agentPreset: 'standard' } });
  const resume = () => ctx.agents.resume({ resumeSessionId: id, setup, agentOptions });
  return { ctx, presets, open, resume, id, agentOptions, directory, writes: () => writes };
}

test('reopens a saved session without a recorded preset using the configured default', async t => {
  const { ctx, presets, resume, id, agentOptions } = await fixture(t, { defaultPreset: 'chat' });
  const original = await ctx.agents.create({ sessionId: id, agentOptions });
  assert.equal(await ctx.sessions.flush(original.agent.session), true);
  await original.dispose();

  const reopened = await resume();
  assert.equal(reopened.agent.session.id, id);
  assert.equal(presets.view(reopened.agent).id, 'chat');
  assert.deepEqual(presets.toolNames(reopened.agent), []);
});

test('official presets restrict Chat tools and retain the selected preset on reopening', async t => {
  const { ctx, presets, open, resume } = await fixture(t);
  const original = await open();
  assert.equal(presets.view(original.agent).id, 'standard');
  assert.ok(ctx.tools.getAll(original.agent).some(tool => tool.name === 'write_record'));
  await presets.select(original.agent, 'chat');
  assert.deepEqual(ctx.tools.getAll(original.agent), []);
  assert.equal(presets.view(original.agent).plan, undefined);
  assert.equal(await ctx.sessions.flush(original.agent.session), true);
  await original.dispose();
  const reopened = await resume();
  assert.equal(presets.view(reopened.agent).id, 'chat');
  assert.deepEqual(ctx.tools.getAll(reopened.agent), []);
});

test('only the conversation with a selected file receives its reader in each preset', async t => {
  const { ctx, presets, open, directory, agentOptions } = await fixture(t);
  await ctx.plugin(LocalAttachmentStore, { dshHome: directory });
  const path = join(directory, 'selected.txt');
  await writeFile(path, 'original contents');
  const file = await identifyLocalFile(path);
  const requests = [];
  ctx.llm.registerAdapter(['test'], new class extends TextModel {
    async* stream(options) {
      requests.push(options);
      yield* super.stream();
    }
  }());
  const unrelated = await open();
  for (const agentPreset of ['standard', 'chat', 'minimal', 'ptc']) {
    const sessionId = SessionId(randomUUID());
    const active = await ctx.agents.create({
      sessionId, setup: presets.setup, agentOptions, meta: { agentPreset },
    });
    const { agent } = active;
    const prepared = await admit(ctx.attachments, 'Read my file.', [file]);
    ctx.on('session/event', (session, event) => {
      if (session === agent.session) authorizeMessageAttachments(agent, event);
    });
    assert.ok(!presets.toolNames(agent).includes('read_attachment'));
    enableAttachmentReader(agent);
    agent.followup(messageWithAttachments(prepared));
    await agent.whenIdle();
    const request = requests.at(-1);
    assert.ok(request);
    const args = { attachment_id: prepared.references[0].id };
    const signal = globalThis.AbortSignal.timeout(10_000);
    const invokeReader = owner => ctx.tools.execute({
      agent: owner, signal, calls: [{ type: 'tool-call', name: 'read_attachment', id: randomUUID(),
        arguments: JSON.stringify(args) }],
    });
    if (agentPreset === 'ptc') {
      assert.ok(request.tools.some(tool => tool.name === 'run_code'));
      const instructions = request.messages.filter(message => message.role === 'system')
        .flatMap(message => message.content.map(block => block.text)).join('\n');
      assert.match(instructions, /read_attachment/);
      const { results } = await ctx.tools.execute({
        agent, signal,
        calls: [{ type: 'tool-call', name: 'run_code', id: randomUUID(), arguments: JSON.stringify({
          code: 'console.log(await tools.read_attachment(' + JSON.stringify(args) + '));',
          description: 'Read the selected file',
        }) }],
      });
      assert.match(JSON.stringify(results[0].result), /original contents/);
    } else {
      assert.ok(request.tools.some(tool => tool.name === 'read_attachment'), agentPreset);
      if (agentPreset === 'standard') {
        await presets.runCommand(agent, '/plan', signal);
        assert.equal(presets.view(agent).plan.active, true);
      }
      const { results } = await invokeReader(agent);
      assert.match(JSON.stringify(results[0].result), /original contents/);
    }
    if (agentPreset === 'chat') {
      assert.equal(await ctx.sessions.flush(agent.session), true);
      await active.dispose();
      const reopened = await ctx.agents.resume({ resumeSessionId: sessionId, setup: presets.setup, agentOptions });
      assert.ok(!presets.toolNames(reopened.agent).includes('read_attachment'));
      for (const event of await reopened.agent.session.readEvents()) authorizeMessageAttachments(reopened.agent, event);
      const { results } = await invokeReader(reopened.agent);
      assert.match(JSON.stringify(results[0].result), /original contents/);
    }
    assert.ok(!presets.toolNames(unrelated.agent).includes('read_attachment'));
  }
});

test('turning off coding tools resets the default without changing the stored preset vocabulary', () => {
  const selected = { ...runtimeSettingsDefaults, developerTools: true, defaultSessionPreset: 'ptc' };
  assert.equal(validateRuntimeSettings(selected).defaultSessionPreset, 'ptc');
  assert.equal(validateRuntimeSettings({ ...selected, developerTools: false }).defaultSessionPreset, 'standard');
  assert.equal(validateRuntimeSettings({ ...selected, defaultSessionPreset: 'cordis', developerTools: false }).defaultSessionPreset, 'cordis');
  assert.throws(() => validateRuntimeSettings({ ...selected, developerTools: 'yes' }));
});

test('legacy runtime settings retain the default child and command output limits', () => {
  const previous = { ...runtimeSettingsDefaults };
  delete previous.maxActiveSubagents;
  delete previous.subagentMaxDepth;
  delete previous.subagentModelId;
  delete previous.workspaceCommandOutputBytes;
  assert.deepEqual(validateRuntimeSettings(previous), runtimeSettingsDefaults);
  assert.throws(() => validateRuntimeSettings({ ...previous, maxActiveSubagents: 0 }), /maxActiveSubagents/u);
  assert.throws(() => validateRuntimeSettings({ ...previous, subagentMaxDepth: 4 }), /subagentMaxDepth/u);
  assert.throws(() => validateRuntimeSettings({ ...previous, workspaceCommandOutputBytes: 1e6 }), /workspaceCommandOutputBytes/u);
});

test('official PTC and Creator registries compose, switch, and restore a saved PTC session', async t => {
  const { ctx, presets, open, resume } = await fixture(t);
  const original = await open();
  await presets.select(original.agent, 'cordis');
  assert.ok(presets.toolNames(original.agent).includes('cordis_inspect'));
  assert.ok(presets.view(original.agent).plan);
  await presets.select(original.agent, 'ptc');
  assert.deepEqual(ctx.tools.getAll(original.agent).map(tool => tool.name), ['run_code']);
  assert.ok(presets.toolNames(original.agent).includes('write_record'));
  const restore = original.agent.ctx.tools.restrict({ deny: ['write_record'] });
  try { assert.ok(!presets.toolNames(original.agent).includes('write_record')); }
  finally { restore(); }
  await presets.select(original.agent, 'standard');
  assert.ok(ctx.tools.getAll(original.agent).some(tool => tool.name === 'write_record'));
  assert.ok(!presets.toolNames(original.agent).includes('cordis_inspect'));
  await presets.select(original.agent, 'ptc');
  assert.ok(await ctx.sessions.flush(original.agent.session));
  await original.dispose();
  const reopened = await resume();
  assert.equal(presets.view(reopened.agent).id, 'ptc');
  assert.equal(presets.view(reopened.agent).developerTools, false);
  assert.deepEqual(ctx.tools.getAll(reopened.agent).map(tool => tool.name), ['run_code']);
  ctx.llm.registerAdapter(['test'], new TextModel());
  reopened.agent.followup(createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue this conversation.' }],
  }));
  await reopened.agent.whenIdle();
  assert.equal(presets.view(reopened.agent).selectable, false);
  assert.ok(await ctx.sessions.flush(reopened.agent.session));
  await reopened.dispose();
  const continued = await resume();
  assert.equal(presets.view(continued.agent).id, 'ptc');
  assert.equal(presets.view(continued.agent).selectable, false);
});

test('official planning blocks a mutation and goal and compaction commands settle natively', async t => {
  const { ctx, presets, open, writes } = await fixture(t);
  const { agent } = await open();
  const signal = globalThis.AbortSignal.timeout(10_000);
  assert.equal((await presets.runCommand(agent, '/plan', signal)).kind, 'success');
  assert.equal(presets.view(agent).plan.active, true);
  const { results } = await ctx.tools.execute({
    agent, signal, calls: [{ type: 'tool-call', name: 'write_record', id: randomUUID(), arguments: '{}' }],
  });
  assert.equal(results[0].result.error?.info.code, 'PLAN_TOOL_DENIED');
  assert.equal(writes(), 0);
  await presets.runCommand(agent, '/plan off', signal);
  assert.equal(presets.view(agent).plan.active, false);
  await presets.runCommand(agent, '/goal Review the draft', signal);
  assert.equal(presets.view(agent).goal.objective, 'Review the draft');
  await presets.runCommand(agent, '/goal pause', signal);
  assert.equal(presets.view(agent).goal.phase, 'paused');
  const compact = await presets.runCommand(agent, '/compact', signal);
  assert.equal(compact.kind, 'success');
  assert.equal(compact.sourceEventSeq, undefined);
  const events = await agent.session.readEvents();
  assert.ok(events.some(event => event.type === 'command/done' && event.data.kind === 'success'));
});

class TextModel extends LlmAdapter {
  async resolveModel(provider, model) {
    return { provider, id: model, name: model, context: { contextWindow: 4096 } };
  }

  async* stream() {
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'The draft has been reviewed.' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

test('a read-only subtask uses the selected model and retains a native outcome when unloaded', async t => {
  const subagentOptions = { provider: 'test', model: 'test-child' };
  const { ctx, open, resume, writes } = await fixture(t, { approveCommand: async () => true, subtasks: true, subagentOptions });
  const routes = [];
  class ChildModel extends TextModel {
    async* stream({ model }) {
      routes.push(model);
      yield* super.stream();
    }
  }
  ctx.llm.registerAdapter(['test'], new ChildModel());
  const handle = await open();
  const { agent } = handle;
  const started = [];
  const ended = [];
  const statuses = [];
  trackSubtasks(ctx, (parentId, id, status) => statuses.push({ parentId, id, status }));
  ctx.on('subagent/start', ({ id, parentSessionId, runId }) => {
    const child = ctx.agents.get(id);
    started.push({ id, parentSessionId, runId, tools: ctx.tools.getAll(child).map(tool => tool.name).sort() });
  }, { global: true });
  ctx.on('subagent/end', ({ id, parentSessionId, runId, stopReason }) => {
    ended.push({ id, parentSessionId, runId, stopReason });
  }, { global: true });

  const { results } = await ctx.tools.execute({
    agent, signal: globalThis.AbortSignal.timeout(10_000),
    calls: [{
      type: 'tool-call', id: randomUUID(), name: 'subagent',
      arguments: JSON.stringify({ description: 'Review draft', prompt: 'Review the draft.' }),
    }],
  });

  const { result } = results[0];
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.equal(result.value, 'The draft has been reviewed.');
  assert.deepEqual(routes, ['test-child']);
  assert.equal(started.length, 1);
  const [{ id, runId, parentSessionId, tools }] = started;
  assert.equal(parentSessionId, agent.id);
  assert.deepEqual(tools, ['glob', 'grep', 'read']);
  assert.deepEqual(ended, [{ id, runId, parentSessionId, stopReason: 'completed' }]);
  assert.equal(ctx.agents.get(id), undefined);
  assert.equal(writes(), 0);
  const { values } = ctx.sessionProjections.getProjections(agent.session, ['subagentCatalog']);
  assert.deepEqual(values.subagentCatalog.map(row => ({ id: row.id, label: row.label })), [{ id, label: 'Review draft' }]);
  assert.deepEqual(statuses, [{ parentId: agent.id, id, status: 'running' }, { parentId: agent.id, id, status: 'completed' }]);
  assert.ok(await ctx.sessions.flush(agent.session));
  await handle.dispose();
  const reopened = await resume();
  const events = await reopened.agent.session.readEvents();
  assert.deepEqual([...readSubtaskStatuses(events)], [[id, 'completed']]);
});

test('read-only children can overlap without exceeding the configured native capacity', async t => {
  const { ctx, open } = await fixture(t, { approveCommand: async () => true, subtasks: true, maxActiveSubagents: 2 });
  const bothStarted = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  let running = 0;
  let peak = 0;
  class ConcurrentChildModel extends TextModel {
    async* stream() {
      running++;
      peak = Math.max(peak, running);
      if (running === 2) bothStarted.resolve();
      await release.promise;
      running--;
      yield* super.stream();
    }
  }
  ctx.llm.registerAdapter(['test'], new ConcurrentChildModel());
  const { agent } = await open();
  const run = descriptions => ctx.tools.execute({
    agent, signal: globalThis.AbortSignal.timeout(10000),
    calls: descriptions.map(description => ({ type: 'tool-call', id: randomUUID(), name: 'subagent',
      arguments: JSON.stringify({ description, prompt: 'Review the draft.' }) })),
  });
  const first = run(['One', 'Two']);
  try {
    const deadline = once(globalThis.AbortSignal.timeout(5000), 'abort').then(() => assert.fail('Both children did not start together'));
    await Promise.race([bothStarted.promise, deadline]);
    const { results } = await run(['Three']);
    assert.equal(results[0].result.isError, true);
  } finally { release.resolve(); }
  const { results } = await first;
  assert.equal(peak, 2);
  assert.ok(results.every(({ result }) => !result.isError));
});

test('nested read-only delegation shares the root capacity and joins every child on cancellation', async t => {
  const { ctx, open } = await fixture(t, { approveCommand: async () => true, subtasks: true, subagentMaxDepth: 3, maxActiveSubagents: 3 });
  const leafStarted = Promise.withResolvers();
  class NestedChildModel extends TextModel {
    async* stream({ messages, signal }) {
      const current = messages.findLast(message => message.source?.kind === 'agent-message' || message.role === 'tool');
      const prompt = JSON.stringify(current?.content);
      if (current?.role !== 'user' || !prompt?.includes('level-')) {
        yield* super.stream();
        return;
      }
      if (prompt.includes('level-three')) {
        leafStarted.resolve();
        if (!signal.aborted) await once(signal, 'abort');
        signal.throwIfAborted();
      }
      const next = prompt.includes('level-one') ? 'level-two' : 'level-three';
      const id = randomUUID();
      const args = JSON.stringify({ description: next, prompt: next });
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id, name: 'subagent', argumentsDelta: args };
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'subagent', arguments: args } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
  }
  ctx.llm.registerAdapter(['test'], new NestedChildModel());
  const { agent } = await open();
  const started = [];
  const ended = [];
  ctx.on('subagent/start', ({ id, runId, parentSessionId }) => {
    const child = ctx.agents.get(id);
    started.push({ id, runId, parentSessionId, header: child.session.header, owner: ctx.subagents.rootOf(child),
      tools: ctx.tools.getAll(child).map(tool => tool.name).sort() });
  }, { global: true });
  ctx.on('subagent/end', ({ id, runId, parentSessionId, stopReason }) => ended.push({ id, runId, parentSessionId, stopReason }), { global: true });
  const cancel = new globalThis.AbortController();
  const work = ctx.tools.execute({ agent, signal: cancel.signal, calls: [{ type: 'tool-call', id: randomUUID(), name: 'subagent',
    arguments: JSON.stringify({ description: 'First review', prompt: 'level-one' }) }] });
  try {
    const deadline = once(globalThis.AbortSignal.timeout(5000), 'abort').then(() => assert.fail('The leaf did not start'));
    await Promise.race([leafStarted.promise, deadline]);
    assert.equal(started.length, 3);
    assert.deepEqual(ctx.subagents.capacityOf(agent), { running: 3, limit: 3 });
    for (const [index, child] of started.entries()) {
      assert.equal(child.owner, agent);
      assert.equal(child.parentSessionId, index === 0 ? agent.id : started[index - 1].id);
      assert.equal(child.header.parentSession, child.parentSessionId);
      assert.equal(child.header.delegationDepth, index + 1);
      assert.deepEqual(child.tools, index === 2 ? ['glob', 'grep', 'read'] : ['glob', 'grep', 'read', 'subagent']);
    }
  } finally {
    cancel.abort();
    await work;
  }
  assert.deepEqual(ctx.subagents.capacityOf(agent), { running: 0, limit: 3 });
  assert.deepEqual(ended, started.toReversed().map(({ id, runId, parentSessionId }) => ({ id, runId, parentSessionId, stopReason: 'aborted' })));
  assert.ok(started.every(({ id }) => !ctx.agents.get(id)));
  assert.deepEqual(await ownedSubtaskIds(ctx, agent.id, new Set()), started.toReversed().map(({ id }) => id));
  assert.deepEqual(await ownedSubtaskIds(ctx, agent.id, new Set([started[0].id])), []);
});

test('the native plan review receives the full plan and exits only after approval', async t => {
  const { ctx, presets, open } = await fixture(t);
  const plan = '# Review the draft\n\n- Inspect the current document.';
  const callId = randomUUID();
  let offered = false;
  class PlanningModel extends TextModel {
    async* stream() {
      if (offered) {
        yield* super.stream();
        return;
      }
      offered = true;
      const args = JSON.stringify({ plan });
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: callId, name: 'exit_plan_mode', argumentsDelta: args };
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name: 'exit_plan_mode', arguments: args } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
  }
  ctx.llm.registerAdapter(['test'], new PlanningModel());
  await ctx.plugin(UserQuestions);
  const { agent } = await open();
  let reviewCount = 0;
  ctx.on('user-questions/request', async request => {
    assert.equal(request.agent, agent);
    const [question] = request.questions;
    assert.equal(question.detail, plan);
    assert.equal(question.intent?.kind, 'plan-review');
    assert.equal(question.intent?.callId, callId);
    assert.equal(presets.view(agent).plan.active, true);
    reviewCount++;
    return { answers: [{ id: question.id, selected: [question.intent.approve] }] };
  }, { global: true });
  await presets.runCommand(agent, '/plan', globalThis.AbortSignal.timeout(10_000));
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Make a plan.' }] }));
  await agent.whenIdle();
  assert.equal(reviewCount, 1);
  assert.equal(presets.view(agent).plan.active, false);
});

test('manual compaction writes an official summary on the configured model', async t => {
  const { ctx, presets, open } = await fixture(t);
  ctx.llm.registerAdapter(['test'], new TextModel());
  const { agent } = await open();
  agent.followup(createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'text', text: 'Review the current version of the draft. '.repeat(100) }],
  }));
  await agent.whenIdle();
  assert.equal(presets.view(agent).selectable, false);
  await assert.rejects(presets.select(agent, 'chat'), /already started/);
  const result = await presets.runCommand(agent, '/compact', globalThis.AbortSignal.timeout(10_000));
  const events = await agent.session.readEvents();
  assert.equal(result.kind, 'success');
  assert.equal(events.find(event => event.seq === result.sourceEventSeq)?.type, 'compaction/summary');
  assert.ok(events.some(event => event.type === 'compaction/summary'));
  assert.ok(events.some(event => event.type === 'user/message'));
});

test('context pressure compacts old history before a later model step', async t => {
  const { ctx, open } = await fixture(t);
  ctx.llm.registerAdapter(['test'], new TextModel());
  const { agent } = await open();
  for (let turn = 0; turn < 8; turn++) {
    agent.followup(createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'Review the current draft and prepare the next revision. '.repeat(60) }],
    }));
    await agent.whenIdle();
  }
  const events = await agent.session.readEvents();
  assert.ok(events.some(event => event.type === 'compaction/summary' && event.data.sourceCommandId === undefined));
  assert.equal(events.filter(event => event.type === 'assistant/message').length, 8);
});

function testNativeTerminal(name, options, exercise) {
  test(name, options, async t => {
    if (process.platform !== 'win32' || process.env.PRESET_TERMINAL_TEST === name) return exercise(t);
    // Windows ConPTY retains native handles after the provider finishes closing the shell.
    // Run only the native PTY case in a child whose test runner exits after reporting its outcome.
    const pattern = '^' + name.replace(/[.*+?^$${}()|[\]\\]/g, '\\$&') + '$';
    try {
      await promisify(execFile)(process.execPath,
        ['--test', '--test-force-exit', '--test-isolation=none', '--test-name-pattern', pattern, import.meta.filename],
        { env: { ...process.env, PRESET_TERMINAL_TEST: name }, timeout: options.timeout, windowsHide: true });
    } catch (error) {
      assert.fail(error.stdout || error.stderr || error.message);
    }
  });
}

testNativeTerminal('Minimal uses the same approved shell process on successive calls', { timeout: 30_000 }, async t => {
  const commands = [];
  const { ctx, presets, open } = await fixture(t, {
    approveCommand: async (_path, command) => {
      commands.push(command);
      return !command.includes('denied-value');
    },
  });
  const { agent } = await open();
  await presets.select(agent, 'minimal');
  const names = ctx.tools.getAll(agent).map(tool => tool.name);
  assert.deepEqual(names, [workspaceCommandTool]);
  async function run(command) {
    const { results } = await ctx.tools.execute({
      agent, signal: globalThis.AbortSignal.timeout(12_000),
      calls: [{ type: 'tool-call', name: workspaceCommandTool, id: randomUUID(), arguments: JSON.stringify({ command }) }],
    });
    return results[0].result;
  }
  const powershell = workspaceCommandTool === 'pwsh';
  const set = powershell ? "$presetValue='persistent-value'" : 'presetValue=persistent-value';
  const change = set.replace('persistent-value', 'denied-value');
  const get = powershell ? 'Write-Output $presetValue' : 'printf "%s" "$presetValue"';
  const created = await run(set);
  assert.equal(created.isError, false, JSON.stringify(created));
  const denied = await run(change);
  assert.equal(denied.error?.info.code, 'WORKSPACE_APPROVAL_DECLINED');
  const observed = await run(get);
  assert.match(observed.value, /persistent-value/, JSON.stringify(observed));
  assert.deepEqual(commands, [set, change, get]);
});

test('Minimal requiring a sandbox refuses to start without the provider', async t => {
  const { ctx, presets, open } = await fixture(t, { approveCommand: async () => true, persistentShell: 'sandbox' });
  const { agent } = await open();
  await presets.select(agent, 'minimal');
  const { results } = await ctx.tools.execute({
    agent, signal: globalThis.AbortSignal.timeout(10_000),
    calls: [{
      type: 'tool-call', name: workspaceCommandTool, id: randomUUID(), arguments: '{"command":"echo ready"}',
    }],
  });
  assert.equal(results[0].result.error?.info.code, 'NO_SANDBOX', JSON.stringify(results[0].result));
});

testNativeTerminal('Minimal PowerShell retains the Windows sandbox on the persistent process', {
  skip: process.env.TEST_PERSISTENT_WINDOWS_SANDBOX !== '1' || process.platform !== 'win32',
  timeout: 45_000,
}, async t => {
  const { ctx, presets, open, directory } = await fixture(t, {
    approveCommand: async () => true, persistentShell: 'sandbox', mountSandbox: true,
  });
  const outside = join(directory, 'outside.txt');
  await writeFile(outside, 'original');
  const { agent } = await open();
  await presets.select(agent, 'minimal');
  const command = [
    "$ErrorActionPreference = 'Stop'",
    "Set-Content -LiteralPath 'inside.txt' -Value 'workspace' -Encoding ASCII",
    "try { Set-Content -LiteralPath '../outside.txt' -Value 'unexpected' -Encoding ASCII } catch {}",
  ].join('; ');
  const { results } = await ctx.tools.execute({
    agent, signal: globalThis.AbortSignal.timeout(40_000),
    calls: [{ type: 'tool-call', name: 'pwsh', id: randomUUID(), arguments: JSON.stringify({ command }) }],
  });
  assert.equal(results[0].result.isError, false, JSON.stringify(results[0].result));
  assert.equal((await readFile(join(directory, 'project', 'inside.txt'), 'utf8')).trim(), 'workspace');
  assert.equal(await readFile(outside, 'utf8'), 'original');
});
