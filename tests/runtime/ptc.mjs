import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';

import { Context } from '@deepseek-ai/cordis';
import AgentRegistry from '@deepseek-ai/dsh-agent';
import AgentLoop from '@deepseek-ai/dsh-agent-loop';
import LlmRuntime, { HarnessError } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import SessionData from '@deepseek-ai/dsh-session-data-persisted';
import Projections from '@deepseek-ai/dsh-session-projection';
import SessionStore from '@deepseek-ai/dsh-session-store';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import * as NativeTools from '@deepseek-ai/dsh-tool-registry-native';
import Tools, { defineTool } from '@deepseek-ai/dsh-tools';
import { build } from 'esbuild';

const bundle = await build({
  stdin: {
    contents: "export * from './src/host/presets/ptc.ts';export * from './src/host/presets/index.ts';",
    resolveDir: resolve(import.meta.dirname, '../..'),
  },
  bundle: true, packages: 'external', write: false, format: 'esm', platform: 'node',
});
const url = new URL('?ptc', import.meta.url).href;
const hook = registerHooks({
  load(id, context, next) {
    return id === url ? { source: bundle.outputFiles[0].text, shortCircuit: true, format: 'module' } : next(id, context);
  },
});
const { mountPresetFeatures, mountPtcRuntime, ptcRegistryPlugin } = await import(url);
hook.deregister();

async function fixture(t, withPreset = false) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(LlmRuntime);
  await ctx.plugin(SessionData);
  await ctx.plugin(SessionStore);
  await ctx.plugin(Projections);
  await ctx.plugin(SystemPrompt, { personaPrefix: '' });
  await ctx.plugin(Tools);
  await ctx.plugin(AgentRegistry);
  await ctx.plugin(AgentLoop);
  let presets;
  if (withPreset) {
    await ctx.plugin(NativeTools);
    presets = await mountPresetFeatures(ctx, { developerTools: true });
  } else {
    await mountPtcRuntime(ctx);
    await ctx.plugin(ptcRegistryPlugin);
  }
  let writes = 0;
  const output = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] };
  for (const name of ['lookup', 'read']) {
    ctx.tools.register(defineTool({ name, description: 'Read the fixture', parameters: {}, output, execute: () => 'read successfully' }));
  }
  ctx.tools.register(defineTool({
    name: 'create_record', description: 'Write the fixture', parameters: {}, output, execute: () => { writes++; return 'written'; },
  }));
  const visited = [];
  ctx.on('tools/execute', (exec, next) => {
    visited.push(exec.name);
    if (exec.name === 'create_record') throw new HarnessError('Write declined by host policy.', 'WORKSPACE_APPROVAL_DECLINED');
    return next();
  }, { global: true });
  const { agent } = await ctx.agents.create({
    sessionId: SessionId(randomUUID()), agentOptions: { provider: 'test', model: 'test', maxTokens: 64 },
    ...(presets && { setup: presets.setup, meta: { agentPreset: 'standard' } }),
  });
  if (presets) await assert.doesNotReject(() => presets.select(agent, 'ptc'), 'mounting PTC');
  const execute = async (code, timeoutMs) => {
    const { results } = await ctx.tools.execute({
      agent, signal: globalThis.AbortSignal.timeout(5000),
      calls: [{ type: 'tool-call', id: randomUUID(), name: 'run_code',
        arguments: JSON.stringify({ code, description: 'Apply program fixture', timeoutMs }) }],
    });
    return results[0].result;
  };
  return { ctx, agent, execute, presets, visited, writes: () => writes };
}

test('official PTC registry runs typed programs and dispatches through the existing host policy', async t => {
  const { ctx, agent, execute, visited, writes } = await fixture(t);
  assert.deepEqual(ctx.tools.getAll(agent).map(tool => tool.name), ['run_code']);
  const result = await execute(`
    const count: number = 2;
    const records = await Promise.all(Array.from({ length: count }, () => tools.lookup({})));
    console.log(typeof process, typeof require, typeof fetch);
    console.log(records.join(', '));
    try { await tools.create_record({}); } catch (error) {
      console.log(error instanceof ToolCallError, error.toolName, error.message);
    }
  `);
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.match(result.value.logs.join(''), /undefined undefined undefined/);
  assert.match(result.value.logs.join(''), /read successfully, read successfully/);
  assert.match(result.value.logs.join(''), /true create_record Write declined by host policy/);
  assert.equal(writes(), 0);
  assert.deepEqual(visited, ['run_code', 'lookup', 'lookup', 'create_record']);
});

test('PTC observes scoped restrictions before exposing a binding', async t => {
  const { agent, execute, visited } = await fixture(t);
  agent.ctx.tools.restrict({ deny: ['create_record'] });
  const result = await execute('console.log(typeof tools.create_record, typeof tools.lookup);');
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.match(result.value.logs.join(''), /undefined function/);
  assert.deepEqual(visited, ['run_code']);
});

test('PTC cannot import Node and interrupts a non-yielding program at its deadline', async t => {
  const { execute } = await fixture(t);
  const denied = await execute("await import('node:fs');");
  assert.equal(denied.isError, true);
  const timed = await execute('while (true) {}', 80);
  assert.equal(timed.isError, true);
  assert.match(timed.error.message, /timeout/i);
});

test('the PTC preset allows real program reads during planning and still denies nested writes', async t => {
  const { agent, execute, presets, visited, writes } = await fixture(t, true);
  await assert.doesNotReject(() => presets.runCommand(agent, '/plan', globalThis.AbortSignal.timeout(5000)), 'enabling planning');
  const result = await execute(`
    console.log(await tools.read({}));
    try { await tools.create_record({}); } catch (error) { console.log(error.message); }
  `);
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.match(result.value.logs.join(''), /read successfully/);
  assert.match(result.value.logs.join(''), /Await plan approval/);
  assert.equal(writes(), 0);
  assert.ok(!visited.includes('create_record'));
});
