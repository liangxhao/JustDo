import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, linkSync, mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Context } from '@deepseek-ai/cordis';
import Loader from '@deepseek-ai/cordis-plugin-loader';
import Tools from '@deepseek-ai/dsh-tools';
import { AgentRegistry } from '@deepseek-ai/dsh-agent';
import AgentLoop from '@deepseek-ai/dsh-agent-loop';
import LlmRuntime from '@deepseek-ai/dsh-llm';
import * as CordisTool from '@deepseek-ai/dsh-tool-cordis';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import SessionData from '@deepseek-ai/dsh-session-data-persisted';
import SessionStore from '@deepseek-ai/dsh-session-store';
import Projections from '@deepseek-ai/dsh-session-projection';
import * as NativeTools from '@deepseek-ai/dsh-tool-registry-native';
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope';
import { browserAutomationSkill } from '../../../plugins/extensions/browser-control/skills/browser-automation.ts';

const repo = join(import.meta.dirname, '../../..');
const output = await build({
  stdin: {
    contents: "export * from './src/host/plugins/extensions.ts';export * from './src/host/plugins/mcp-probe.ts';" +
      "export * from './src/node/plugins/bundle.ts';" +
      "export * from './src/node/plugins/skill-files.ts';" +
      "export * from './src/node/plugins/mcp-profile.ts';" +
      "export * from './src/node/plugins/mcp.ts';export * from './src/host/plugins/mcp-history.ts';" +
      "export * from './src/host/plugins/local-skills.ts';export * from './src/host/presets/creator.ts';" +
      "export { MessageProjection, project } from './src/host/session/projection.ts';" +
      "export { installBrowser } from './plugins/extensions/browser-control/index.ts';" +
      "export * from './plugins/extensions/drawio/contracts.ts';export * from './plugins/extensions/drawio/server.ts';" +
      "export * from './plugins/extensions/drawio/history.ts';" +
      "export * from './src/main/plugins/app/app-permission.ts';" +
      "export { Channel, AppPermissionDecision } from './src/shared/protocol.ts';" +
      "export { apply as drawioCanvas, drawioUpdateViewKey } from './plugins/extensions/drawio/index.ts';",
    resolveDir: repo,
  },
  write: false, bundle: true, platform: 'node', format: 'esm', packages: 'external',
});
const url = new URL('?bundle', import.meta.url).href;
const hook = registerHooks({
  load(id, context, next) {
    return id === url ? { source: output.outputFiles[0].text, shortCircuit: true, format: 'module' } : next(id, context);
  },
});
const { registerExtensions, installImportedExtension, readBundle, installBundle, connection, credential, scope, readView, appResultIdentity,
  installBrowser, importSkill, listInstalledSkills, removeSkill, installLocalSkills, mountCreatorInspection,
  connectDrawioServer, drawioCreateParameters, drawioAppId, drawioAppServer, drawioAppResource,
  drawioCreateTool, drawioManualTool, drawioFileTool, drawioUpdateTool, drawioUpdateViewKey, drawioCanvas,
  latestDrawioView, readMcpEntries, readRuntimeMcpEntries, MessageProjection, project,
  appPermission, appToolGrant, Channel, AppPermissionDecision } = await import(url);
hook.deregister();

test('tool cards project recorded inputs without a registry and keep private details out of summaries', () => {
  const calls = [
    { name: 'browser', args: { action: 'start' } },
    { name: 'browser', args: { action: 'open', targetUrl: 'about:blank' }, failed: true },
    { name: 'browser', args: { action: 'open', targetUrl: 'https://user:private@example.test/report?page=1&token=private#token' },
      expected: { action: 'open', targetUrl: 'https://example.test/report?page=1' } },
    { name: 'browser', args: { action: 'open', targetUrl: 'https://example.test/redirect?next=https%3A%2F%2Fu%3Aprivate%40target.test%2Fpath' },
      expected: { action: 'open', targetUrl: 'https://example.test/redirect?next=https%3A%2F%2Ftarget.test%2Fpath' } },
    { name: 'browser', args: { action: 'snapshot', targetId: 'tab-1', interactive: false } },
    { name: 'browser', args: { action: 'act', request: { kind: 'type', targetId: 'tab-1', ref: 'e3', text: 'private' } },
      expected: { action: 'act', request: { kind: 'type', targetId: 'tab-1', ref: 'e3', text: '[redacted]' } } },
    { name: 'cua', args: { method: 'typeText', params: { text: 'private', app: 'editor' } },
      expected: { method: 'typeText', params: { text: '[redacted]', app: 'editor' } } },
    { name: 'mcp_unregistered_table', args: { arguments: { filter: 'recent\nopen', limit: 0, apiKey: 'private', privateKey: 'private',
      payload: '{"password":"private"}', links: { 'https://user:private@example.test/settings': true } } },
      expected: { arguments: { filter: 'recent\nopen', limit: 0, apiKey: '[redacted]', privateKey: '[redacted]',
        payload: '{"password":"[redacted]"}', links: { 'https://example.test/settings': true } } } },
    { name: 'run_code', args: { code: 'private', description: 'Example' },
      expected: { code: '[redacted]', description: 'Example' } },
    { name: 'arbitrary_extension_info', args: {} },
  ];
  const events = [];
  const projection = new MessageProjection('session', '', []);
  for (const [index, { name, args, expected = args, failed = false }] of calls.entries()) {
    const callId = 'call-' + index;
    const step = { turn: 1, step: index };
    const seq = events.length + 1;
    const call = { type: 'tool/call', seq, data: { ...step, name, callId, arguments: JSON.stringify(args) } };
    const result = { type: 'tool/result', seq: seq + 1, sourceEventSeqs: [seq], data: {
      ...step, message: { toolCallId: callId, content: [{ type: 'text', text: 'Tool result' }], isError: failed },
      ...(failed && { error: { code: 'INVALID_INPUT' } }),
    } };
    events.push(call, result);
    projection.append(call);
    projection.waiting(callId, true);
    assert.deepEqual(JSON.parse(projection.snapshot().at(-1).argumentDetails), expected);
    projection.append(result);
  }
  const restored = project('session', events);
  assert.deepEqual(restored, projection.snapshot());
  assert.deepEqual(restored.map(row => JSON.parse(row.argumentDetails)), calls.map(({ args, expected = args }) => expected));
  assert.equal(restored[1].text, 'INVALID_INPUT');
  const summaries = project('session', events, [], { includeArgumentDetails: false });
  assert.ok([...restored, ...summaries].every(row => row.args === undefined));
  assert.ok(summaries.every(row => row.argumentDetails === undefined));
});

test('large generic tool inputs keep valid bounded JSON after escaping and a useful prefix', () => {
  const records = Array.from({ length: 120 }, () => ({ done: false, description: '\\'.repeat(500) + '\0'.repeat(500) }));
  const [row] = project('session', [{ type: 'tool/call', seq: 1, data: {
    turn: 1, step: 0, name: 'unregistered_list', callId: 'call', arguments: JSON.stringify({ mode: 'list', records }),
  } }]);
  const details = JSON.parse(row.argumentDetails);
  assert.equal(details.mode, 'list');
  assert.equal(details.records[0].done, false);
  assert.equal(details.records.at(-1), '…');
  assert.ok(row.argumentDetails.length <= 8192);
});

async function fixture(t) {
  const root = join(repo, 'build', 'tests');
  mkdirSync(root, { recursive: true });
  const scratch = mkdtempDisposableSync(join(root, 'extensions-'));
  const ctx = new Context();
  await ctx.plugin(Jsonl, { root: join(scratch.path, 'sessions'), compression: 'none' });
  await ctx.plugin(SessionData);
  await ctx.plugin(SessionStore);
  await ctx.plugin(Projections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  await ctx.plugin(NativeTools);
  await ctx.plugin(AgentRegistry);
  t.after(async () => { await ctx.fiber.dispose(); scratch.remove(); });
  return { ctx, path: scratch.path };
}
const signal = new globalThis.AbortController().signal;
const probeSessionId = 'test-session';

test('the official filesystem registry discovers imported skills and refreshes after their files change', async t => {
  const { ctx, path } = await fixture(t);
  const userSkills = join(path, 'local skills');
  const workspace = join(path, 'checkout');
  const projectSkills = join(workspace, '.agents', 'skills');
  const managedSkills = join(path, 'managed', 'skills');
  const provider = await installLocalSkills(ctx, userSkills, workspace, join(path, 'dsh', 'skills'), managedSkills);
  const { listDiscoveredSkills } = await registerExtensions(ctx, [], {}, [], undefined, provider);
  const load = name => ctx.tools.get('skill').execute({ name }, { signal });
  const material = (name, file) => ctx.tools.get('read_skill_file').execute({ name, file }, { signal });
  const create = (root, name, description, text, extra = '') => {
    const folder = join(root, name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'SKILL.md'),
      ['---', 'name: ' + name, 'description: ' + description, extra, '---', text].filter(Boolean).join('\n'));
    return folder;
  };

  assert.deepEqual(await listDiscoveredSkills(), []);
  const imported = create(path, 'shared', 'Imported description', 'Approved snapshot');
  writeFileSync(join(imported, 'sample.txt'), 'Approved reference');
  importSkill(managedSkills, imported, true);
  create(userSkills, 'shared', 'Local shadow', 'Outside the approved snapshot');
  create(userSkills, 'report', 'Shared report', 'Shared instructions');
  create(userSkills, 'hidden', 'Hidden skill', 'Hidden instructions', 'disable-model-invocation: true');
  create(projectSkills, 'oversized', 'Oversized skill', 'x'.repeat(129 * 1024));
  const project = create(projectSkills, 'report', 'Project report', 'Project instructions');
  writeFileSync(join(project, 'outline.txt'), 'Project reference');
  const outside = create(path, 'other', 'Outside skill', 'Outside instructions');
  symlinkSync(outside, join(projectSkills, 'other'), 'junction');

  const managed = { name: 'shared', description: 'Imported description', managedId: 'imported-skill-shared' };
  assert.deepEqual(await listDiscoveredSkills(), [{ name: 'report', description: 'Project report' }, managed]);
  assert.deepEqual((await ctx.skills.list()).find(entry => entry.name === 'shared')?.description, 'Imported description');
  assert.match((await load('shared')).content, /Approved snapshot/);
  assert.equal(await material('shared', 'sample.txt'), 'Approved reference');
  assert.equal((await load('report')).content, 'Project instructions');
  assert.equal(await material('report', 'outline.txt'), 'Project reference');
  await assert.rejects(material('report', '../other/SKILL.md'), /Unknown skill file/);
  await assert.rejects(load('hidden'), /not available for model invocation/);
  await assert.rejects(load('oversized'), /unknown or no longer available/);
  await assert.rejects(load('other'), /unknown or no longer available/);

  unlinkSync(join(project, 'SKILL.md'));
  assert.deepEqual(await listDiscoveredSkills(), [{ name: 'report', description: 'Shared report' }, managed]);
  assert.equal((await load('report')).content, 'Shared instructions');
  writeFileSync(join(imported, 'SKILL.md'), '---\nname: shared\ndescription: Updated description\ndisable-model-invocation: true\n---\nUpdated instructions');
  importSkill(managedSkills, imported, true, managed.managedId);
  assert.deepEqual((await listDiscoveredSkills()).find(skill => skill.name === 'shared'),
    { ...managed, description: 'Updated description', modelInvocable: false });
  await assert.rejects(load('shared'), /not available for model invocation/);
  removeSkill(managedSkills, managed.managedId);
  assert.deepEqual((await listDiscoveredSkills()).find(skill => skill.name === 'shared'),
    { name: 'shared', description: 'Local shadow' });
  assert.equal((await load('shared')).content, 'Outside the approved snapshot');
  symlinkSync(imported, join(managedSkills, 'shared'), 'junction');
  assert.throws(() => removeSkill(managedSkills, managed.managedId), /Invalid installed skill/);
  assert.match(readFileSync(join(imported, 'SKILL.md'), 'utf8'), /Updated instructions/);
});

test('the bundled browser skill loads through the native skill tool', async t => {
  const { ctx, path } = await fixture(t);
  const { name, description, content } = browserAutomationSkill;
  const managedSkills = join(path, 'managed', 'skills');
  const source = join(path, 'shadow.md');
  writeFileSync(source, `---\nname: ${name}\ndescription: Duplicate import\n---\nImported instructions`);
  importSkill(managedSkills, source, false);
  const provider = await installLocalSkills(ctx, join(path, 'user-skills'), undefined, undefined, managedSkills);
  const { listDiscoveredSkills } = await registerExtensions(ctx, [], {}, [], undefined,
    provider, [browserAutomationSkill]);

  assert.deepEqual(await listDiscoveredSkills(), [{ name, description, bundled: true }]);
  assert.equal((await ctx.tools.get('skill').execute({ name }, { signal })).content, content);
  const [shadowed] = listInstalledSkills(managedSkills);
  assert.deepEqual(shadowed, {
    id: 'imported-skill-' + name, kind: 'skill', name, description: 'Duplicate import', enabled: true, canOpenFolder: true,
  });

  const preset = createScope(ctx, { preset: 'skill-override' });
  const override = { name, description: 'Skill supplied by the current preset', content: 'Preset instructions', source: 'preset' };
  preset.ctx.get('skills').register(override);
  const scope = scopeOf(preset.ctx);
  assert.deepEqual(await listDiscoveredSkills(scope), [{ name, description: override.description }]);
  assert.equal((await ctx.skills.get(name, { scope })).content, override.content);
  await preset.dispose();
  assert.deepEqual(await listDiscoveredSkills(), [{ name, description, bundled: true }]);
  removeSkill(managedSkills, shadowed.id);
  assert.deepEqual(listInstalledSkills(managedSkills), []);
  assert.equal((await ctx.tools.get('skill').execute({ name }, { signal })).content, content);
});

test('Browser Control exposes typed table and current-control reads to the native tool', async t => {
  const { ctx } = await fixture(t);
  const dispatched = [];
  installBrowser(ctx, async command => { dispatched.push(JSON.parse(JSON.stringify(command))); return '{}'; });
  const browser = ctx.tools.get('browser');
  const call = args => browser.execute(args, { signal, arguments: args, callId: randomUUID() });
  const readTable = { action: 'table', selector: '#report', frame: '#frame', limit: 3, maxChars: 120 };
  const readReference = { action: 'text', ref: '00000000-0000-0000-0000-000000000000.2' };
  await call(readTable);
  await call(readReference);
  assert.deepEqual(dispatched, [readTable, readReference]);
  await assert.rejects(call({ ...readTable, browser: 'chrome' }), /built-in browser/);
  await assert.rejects(call({ ...readReference, frame: '#other' }), /without a selector or frame/);
  await assert.rejects(call({ ...readTable, fn: '() => document.body' }));
  assert.equal(dispatched.length, 2);
});

test('Browser Control sends only a single JavaScript evaluation over the requested visible scope', async t => {
  const { ctx } = await fixture(t);
  const dispatched = [];
  installBrowser(ctx, async command => { dispatched.push(JSON.parse(JSON.stringify(command))); return '{}'; });
  const browser = ctx.tools.get('browser');
  const call = args => browser.execute(args, { signal, arguments: args, callId: randomUUID() });
  const request = { kind: 'evaluate', fn: 'data => data.tables.length', data: 'table', selector: '#report' };
  await call({ action: 'act', request, targetId: 'table-tab' });
  assert.deepEqual(dispatched, [{ action: 'evaluate', fn: request.fn, data: 'table', selector: '#report', targetId: 'table-tab' }]);
  await assert.rejects(call({ action: 'act', browser: 'chrome', request }), /built-in browser/);
  await assert.rejects(call({ action: 'act', request: { kind: 'batch', actions: [request] } }));
  await assert.rejects(call({ action: 'act', request: { ...request, data: 'accessibility', frame: '#other', frameOrigin: 'https://example.test' } }));
  await assert.rejects(call({ action: 'act', request: { ...request, fn: ' '.repeat(4001) + request.fn } }), /source limit/);
  assert.equal(dispatched.length, 1);
});

test('Browser Control forwards explicit Enter with the approved type action', async t => {
  const { ctx } = await fixture(t);
  let dispatched;
  installBrowser(ctx, async command => { dispatched = JSON.parse(JSON.stringify(command)); return '{}'; });
  const ref = '00000000-0000-0000-0000-000000000000.2';
  const args = { action: 'act', request: { kind: 'type', ref, text: 'new search', submit: true } };
  await ctx.tools.get('browser').execute(args, { signal, arguments: args, callId: randomUUID() });
  assert.deepEqual(dispatched, { action: 'type', ref, text: 'new search', submit: true });
});

test('Creator loads the official dsh-doc skill and exposes scoped read-only runtime inventory', async t => {
  const { ctx } = await fixture(t);
  await ctx.plugin(Loader);
  await ctx.plugin(LlmRuntime);
  await ctx.plugin(AgentLoop);
  await mountCreatorInspection(ctx);
  const agentOptions = { provider: 'test', model: 'test', maxTokens: 64 };
  const ordinary = await ctx.agents.create({ sessionId: randomUUID(), agentOptions });
  const creator = await ctx.agents.create({ sessionId: randomUUID(), agentOptions, async setup(scope) {
    await scope.plugin(ctx.loader.builtins['desktop-creator-support']).await();
    await scope.plugin(CordisTool).await();
  } });
  try {
    const creatorPrompt = await ctx.systemPrompt.assemble({ scope: creator.agent });
    const ordinaryPrompt = await ctx.systemPrompt.assemble({ scope: ordinary.agent });
    assert.match(creatorPrompt.sections.find(section => section.name === 'desktop:creator').text, /dsh-doc/);
    assert.ok(!ordinaryPrompt.sections.some(section => section.name === 'desktop:creator'));
    const call = (tool, args) => ctx.tools.get(tool, creator.agent).execute(args, { agent: creator.agent, signal });
    const discovered = await call('cordis_inspect', {});
    assert.deepEqual(discovered.providers.map(({ platform, id }) => [platform, id]), [['host', 'Runtime'], ['host', 'Tool']]);
    const runtime = await call('cordis_inspect', { query: { platform: 'host', provider: 'Runtime', method: 'getVersion' } });
    assert.equal(runtime.data.version, '0.3.0-rc.1');
    const tools = await call('cordis_inspect', { query: { platform: 'host', provider: 'Tool', method: 'listTools' } });
    assert.deepEqual(tools.data.tools.map(tool => tool.name).sort(), ['cordis_inspect', 'read_dsh_doc_file', 'skill']);
    const official = await call('skill', { name: 'dsh-doc' });
    assert.match(official.content, /DeepSeek Harness documentation/);
    assert.match(official.content, /read_dsh_doc_file/);
    assert.match(await call('read_dsh_doc_file', { name: 'dsh-doc', file: 'references/compositions.md' }), /Editing Cordis compositions/);
    await assert.rejects(call('read_dsh_doc_file', { name: 'dsh-doc', file: '../../package.json' }), /Unknown skill file/);
    assert.equal(ctx.tools.get('cordis_inspect', ordinary.agent), undefined);
    assert.equal(ctx.tools.get('read_dsh_doc_file', ordinary.agent), undefined);
    assert.equal(ctx.tools.get('skill', ordinary.agent), undefined);
    assert.equal(ctx.get('dynamicCordisRunner'), undefined);
  } finally {
    await creator.dispose();
    await ordinary.dispose();
  }
});

test('message applications require the matching service and exact originating call', () => {
  const key = '0'.repeat(64);
  const owner = { turn: 1, step: 2 };
  const request = { ...owner, name: 'mcp_local_show', callId: 'one', arguments: '{"arguments":{"value":1}}' };
  const call = { type: 'tool/call', seq: 10, data: request };
  const reply = { type: 'tool/result', seq: 12, time: 1001, sourceEventSeqs: [10], data: {
    ...owner, message: { toolCallId: 'one' }, meta: { mcpView: key, result: { content: [] } },
  } };
  const events = [call, reply];
  const resultId = appResultIdentity(reply);
  assert.deepEqual(readView(events, 12, request.name, key, false, resultId), { input: { value: 1 }, result: { content: [] } });
  assert.throws(() => readView([call, { ...reply, time: 2002 }], 12, request.name, key, false, resultId), /Tool result changed/);
  assert.throws(() => readView(events, 12, request.name, '1'.repeat(64)));
  assert.throws(() => readView(events, 12, 'mcp_local_other', key));
  assert.throws(() => readView([{ ...call, seq: 11 }, reply], 12, request.name, key));
});

test('built-in Draw.io publishes exact native results and reopens them on a new MCP connection', async t => {
  const first = await fixture(t);
  const restarted = await fixture(t);
  const html = '<article>Editor resource</article>';
  let reads = 0;
  const receipt = { diagramId: 'diagram-existing', title: 'Example', revision: 3 };
  const builtin = {
    entry: { id: drawioAppId, name: 'Draw.io', kind: 'mcp', source: drawioAppServer, enabled: true, description: 'Draw.io' },
    connect: () => connectDrawioServer(async () => { reads++; return html; }),
    nativeParameters: new Map([[drawioCreateTool, drawioCreateParameters]]),
    nativeViews: [{ name: drawioUpdateTool, uri: drawioAppResource, viewKey: drawioUpdateViewKey, description: 'Open result' }],
    presentationBytes: 5 * 1024 * 1024,
    restoreView: latestDrawioView,
  };
  const start = ctx => registerExtensions(ctx, [], undefined, undefined, undefined, undefined, [], true, builtin);
  await first.ctx.plugin({ inject: ['tools'], apply: drawioCanvas }, {
    invoke: async action => ({ text: action.action === 'replace' ? 'Canvas updated' : 'Current canvas', diagram: receipt }),
  });
  const { apps, appServices, extensionErrors, probeMcp, readMcpProbeResource } = await start(first.ctx);
  assert.deepEqual(extensionErrors, []);
  const result = await probeMcp(drawioAppId, probeSessionId, signal);
  assert.equal(result.status, 'ok');
  assert.equal(result.serverVersion, '1.0.0');
  assert.ok(Number.isFinite(result.latencyMs) && result.latencyMs >= 0);
  assert.deepEqual(result.tools.map(tool => tool.name).sort(), ['open_editor', 'open_file', drawioCreateTool].sort());
  const create = result.tools.find(tool => tool.name === drawioCreateTool);
  assert.deepEqual(create.inputSchema.required, ['xml']);
  assert.equal(create.inputSchema.properties.xml.type, 'string');
  assert.deepEqual(result.resources.map(resource => resource.uri), [drawioAppResource]);
  assert.deepEqual(result.prompts, []);
  assert.equal(result.listFailures, undefined);
  assert.equal(reads, 0);
  assert.deepEqual(await readMcpProbeResource(drawioAppId, probeSessionId, drawioAppResource, result.resources[0].readGrant, signal),
    { status: 'ok', contents: [{ uri: drawioAppResource, mimeType: 'text/html;profile=mcp-app', text: html }] });
  assert.equal(reads, 1);
  const [app] = apps;
  assert.equal(app.id, drawioAppId);
  assert.deepEqual(app.tools.map(tool => tool.name), [drawioCreateTool, drawioUpdateTool]);
  assert.deepEqual(app.manualTools.map(tool => tool.name), [drawioManualTool]);
  assert.deepEqual(app.fileTools.map(tool => [tool.name, tool.extensions]), [[drawioFileTool, ['.drawio']]]);
  assert.equal(first.ctx.tools.get(drawioManualTool), undefined);
  assert.equal(first.ctx.tools.get(drawioFileTool), undefined);
  const xml = readFileSync(join(repo, 'plugins', 'extensions', 'drawio', 'tests', 'fixture.xml'), 'utf8');
  const inputs = [{ xml, title: 'Draw.io result' }, { xml, version: 'accepted-version', summary: 'Use the selected canvas' }];
  const names = [drawioCreateTool, drawioUpdateTool];
  const events = [];
  for (const [index, name] of names.entries()) {
    const tool = first.ctx.tools.get(name);
    const input = inputs[index];
    const value = await tool.execute(input, { signal });
    const meta = tool.output.presentationMeta(input, value);
    assert.equal(meta.mcpView, app.tools[index].viewKey);
    const sequence = 2 * index + 1;
    events.push(
      { type: 'tool/call', seq: sequence, data: { turn: 1, step: index, name, callId: name, arguments: JSON.stringify(input) } },
      { type: 'tool/result', seq: sequence + 1, sourceEventSeqs: [sequence], data: { turn: 1, step: index, message: { toolCallId: name }, meta } },
    );
  }
  assert.notEqual(events[1].data.meta.result.structuredContent.diagramId, receipt.diagramId);
  assert.equal(events[3].data.meta.result.structuredContent.diagramId, receipt.diagramId);
  const source = appServices.get(drawioAppId);
  const launch = { owner: 'current', tool: drawioManualTool };
  const blank = await source.load(launch);
  assert.equal(blank.result.structuredContent.emptyEditor, true);
  assert.equal(blank.resourceUri, drawioAppResource);
  assert.deepEqual(blank.whileOpenTools, [drawioCreateTool]);
  await assert.rejects(source.load({ owner: 'current', tool: drawioUpdateTool }), /Unknown app/);
  await assert.rejects(source.load({ owner: 'current', tool: drawioFileTool, fileExtension: '.xml' }), /Unknown app/);
  assert.equal((await source.load({ owner: 'current', tool: drawioFileTool, fileExtension: '.drawio' })).result, undefined);

  const resumed = (await start(restarted.ctx)).appServices.get(drawioAppId);
  const approvedView = new Set();
  const window = new EventEmitter();
  const prompts = [];
  window.isDestroyed = () => false;
  window.webContents = { isDestroyed: () => false, send(channel, prompt) {
    assert.equal(channel, Channel.AppPermission);
    if (prompt) prompts.push(prompt);
  } };
  let decide;
  const authorize = appPermission(window, (channel, callback) => {
    assert.equal(channel, Channel.AppDecision);
    decide = decision => callback(prompts.at(-1).id, decision);
  });
  const execute = (view, doc = blank, tool = drawioCreateTool, service = source, authorizationSignal = signal) =>
    authorize(doc.server, tool, { xml }, authorizationSignal, () => service.call(launch, doc.lease, tool, { xml }),
      appToolGrant(doc, drawioAppId, tool, view));
  const firstCall = execute(approvedView);
  assert.equal(prompts.at(-1).allowWhileOpen, true);
  decide(AppPermissionDecision.WhileOpen);
  assert.equal((await firstCall).isError, undefined);
  assert.equal((await execute(approvedView)).isError, undefined);
  assert.equal(prompts.length, 1);

  const noLongerOpen = execute(new Set());
  assert.equal(prompts.length, 2);
  decide(AppPermissionDecision.Deny);
  await assert.rejects(noLongerOpen, /declined/u);

  const newConnection = await resumed.load(launch);
  const changedConnection = execute(approvedView, newConnection, drawioCreateTool, resumed);
  assert.equal(prompts.length, 3);
  decide(AppPermissionDecision.Once);
  assert.equal((await changedConnection).isError, undefined);

  const otherTool = execute(approvedView, blank, 'open_editor');
  assert.equal(prompts.at(-1).allowWhileOpen, undefined);
  assert.equal(prompts.length, 4);
  decide(AppPermissionDecision.WhileOpen);
  await assert.rejects(otherTool, /declined/u);

  const expired = new globalThis.AbortController();
  const closedWhileAwaiting = execute(new Set(), blank, drawioCreateTool, source, expired.signal);
  assert.equal(prompts.length, 5);
  expired.abort();
  decide(AppPermissionDecision.WhileOpen);
  await assert.rejects(closedWhileAwaiting, /declined/u);

  for (const [index, tool] of names.entries()) {
    const seq = 2 * index + 2;
    const view = await resumed.load({ owner: 'restored-session', tool, seq }, Promise.resolve(events));
    assert.equal(view.html, html);
    assert.equal(view.server, drawioAppServer);
    assert.deepEqual(view.input, inputs[index]);
    assert.deepEqual(view.result, events[seq - 1].data.meta.result);
  }
  await assert.rejects(resumed.load({ owner: 'restored-session', tool: drawioCreateTool, seq: 4 }, Promise.resolve(events)), /Application changed/);
  const origin = events[1].data.meta.result.structuredContent;
  const updated = { ...origin, xml: xml.replace('</root>', '<mxCell id="revision" parent="1"/></root>'), revision: 4 };
  const related = [
    ...events,
    { type: 'tool/call', seq: 5, data: { turn: 2, step: 1, name: drawioUpdateTool, callId: 'same-diagram',
      arguments: JSON.stringify({ ...inputs[1], xml: updated.xml }) } },
    { type: 'tool/result', seq: 6, sourceEventSeqs: [5], data: { turn: 2, step: 1,
      message: { toolCallId: 'same-diagram' }, meta: { mcpView: drawioUpdateViewKey, result: { structuredContent: updated } } } },
  ];
  related.push({ ...related.at(-1), seq: 7, sourceEventSeqs: [], data: {
    ...related.at(-1).data, meta: { mcpView: drawioUpdateViewKey, result: { structuredContent: { ...updated, xml } } },
  } });
  const reopened = await resumed.load({ owner: 'restored-session', tool: drawioCreateTool, seq: 2 }, Promise.resolve(related));
  assert.deepEqual(reopened.result.structuredContent, updated);
});

test('installed directory uses its own files and Harness packages, skill indexes only imported text', async t => {
  const { ctx, path } = await fixture(t);
  const origin = join(path, '离线 plugin');
  mkdirSync(join(origin, 'lib'), { recursive: true });
  writeFileSync(join(origin, 'package.json'), JSON.stringify({ name: 'example', main: './lib/index.mjs' }));
  writeFileSync(join(origin, 'lib', 'index.mjs'), `
    import { defineTool } from '@deepseek-ai/dsh-tools';
    import { readFileSync } from 'node:fs';
    import { name } from './name.mjs';
    export const inject = ['tools'];
    export function apply(ctx) {
      ctx.tools.register(defineTool({
        name, description: 'Directory fixture', parameters: {},
        output: { schema:{ type:'string' }, render: (_, text) => [{ type:'text', text }] },
        execute: async () => readFileSync(new URL('../label.txt',import.meta.url),'utf8'),
      }));
    }
  `);
  writeFileSync(join(origin, 'lib', 'name.mjs'), "export const name='local_bundle'");
  writeFileSync(join(origin, 'label.txt'), 'approved contents');
  const pack = readBundle(origin, false);
  writeFileSync(join(origin, 'label.txt'), 'edited after approval');
  const bundle = 'plugin-' + randomUUID();
  installBundle(path, bundle, pack.files);
  const skill = join(path, 'skill');
  mkdirSync(join(skill, 'examples'), { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: demo\ndescription: A test skill\n---\nRead the sample');
  writeFileSync(join(skill, 'examples', 'sample.txt'), 'example data');
  writeFileSync(join(skill, '.env'), 'sensitive');
  const managedSkills = join(path, 'managed', 'skills');
  importSkill(managedSkills, skill, true);
  const provider = await installLocalSkills(ctx, join(path, 'user-skills'), undefined, undefined, managedSkills);
  await installImportedExtension(ctx, { kind: 'plugin', id: 'one', bundle, source: pack.source }, path);
  const result = await registerExtensions(ctx, [], {}, [], undefined, provider);
  await result.listDiscoveredSkills();
  assert.deepEqual(result.extensionErrors, []);
  assert.equal(await ctx.tools.get('local_bundle').execute({}, { signal }), 'approved contents');
  const readMaterial = file => ctx.tools.get('read_skill_file').execute({ name: 'demo', file }, { signal });
  assert.equal((await ctx.tools.get('skill').execute({ name: 'demo' }, { signal })).content, 'Read the sample');
  assert.equal(await readMaterial('examples/sample.txt'), 'example data');
  await assert.rejects(readMaterial('../label.txt'));
  await assert.rejects(readMaterial('.env'));
  linkSync(join(origin, 'label.txt'), join(skill, 'other.txt'));
  assert.throws(() => readBundle(skill, true));
  writeFileSync(join(origin, 'package.json'), JSON.stringify({ name: 'bad', main: '../outside.mjs' }));
  assert.throws(() => readBundle(origin, false));
});

test('offline bundle snapshots activate only enabled components with their configuration', async t => {
  const { ctx, path } = await fixture(t);
  const folder = join(path, 'source');
  mkdirSync(folder);
  const manifest = { name: 'fixture-bundle', version: '1.2.3', engines: { dsh: '0.3.0-rc.1' },
    dsh: { bundle: { patch: ['./cordis.patch.yml'] } } };
  const packageFile = join(folder, 'package.json');
  writeFileSync(packageFile, JSON.stringify(manifest));
  writeFileSync(join(folder, 'cordis.patch.yml'),
    '- insert:\n    - id: configured\n      name: ./provider.mjs\n      config: { result: selected }\n' +
    '    - id: disabled\n      name: ./unused.mjs\n      disabled: true\n');
  writeFileSync(join(folder, 'provider.mjs'), [
    "import { defineTool } from '@deepseek-ai/dsh-tools';",
    "export const inject = ['tools'];",
    "export function apply(ctx, config) {ctx.tools.register(defineTool({ name: 'configured_provider', description: 'Fixture',",
    "parameters: {}, output: { schema: {type: 'string'}, render: (_, text) => [{type:'text', text}] },",
    "async execute() { return config.result; } }));}",
  ].join('\n'));
  writeFileSync(join(folder, 'unused.mjs'), "throw new Error('Disabled modules must not be imported');");
  const pack = readBundle(folder, false);
  assert.equal(pack.version, '1.2.3');
  assert.deepEqual(pack.rows.map(({ id, enabled }) => [id, enabled]), [['configured', true], ['disabled', false]]);
  const bundle = 'plugin-' + randomUUID();
  installBundle(path, bundle, pack.files);
  await installImportedExtension(ctx, { kind: 'plugin', id: 'bundle', bundle, source: pack.source }, path);
  assert.equal(await ctx.tools.get('configured_provider').execute({}, { signal }), 'selected');
  writeFileSync(packageFile, JSON.stringify({ ...manifest, engines: { dsh: '4.0.0' } }));
  assert.throws(() => readBundle(folder, false), /requires a different Harness version/);
  writeFileSync(packageFile, JSON.stringify({ ...manifest, engines: undefined, peerDependencies: { '@deepseek-ai/dsh-skill': '4.0.0' } }));
  assert.throws(() => readBundle(folder, false), /requires a different Harness version/);

  writeFileSync(packageFile, JSON.stringify(manifest));
  const patch = join(folder, 'cordis.patch.yml');
  const primary = join(folder, 'provider.mjs');
  const files = pack.files;
  writeFileSync(primary, files.get('provider.mjs').toString('utf8').replace('configured_provider', 'partial_provider'));
  writeFileSync(patch, files.get('cordis.patch.yml').toString('utf8').replace('disabled: true', 'disabled: false'));
  const failing = readBundle(folder, false);
  const second = 'plugin-' + randomUUID();
  installBundle(path, second, failing.files);
  await assert.rejects(installImportedExtension(ctx, { kind: 'plugin', id: 'invalid-bundle', bundle: second, source: failing.source }, path));
  assert.equal(ctx.tools.get('partial_provider'), undefined);
  assert.ok(ctx.tools.get('configured_provider'));
});

function respond(body, auth) {
  const result = body.method === 'initialize' ? {
    protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' }
  } : body.method === 'tools/list' ? { tools: [{ name: 'status', inputSchema: { type: 'object' } }] }
    : { content: [{ type: 'text', text: auth ? 'authenticated' : 'no credentials' }] };
  return { jsonrpc: '2.0', id: body.id, result };
}
const stdio = respond.toString() + `
  import { createInterface } from 'node:readline';
  for await (const line of createInterface({input: process.stdin})) {
    const request = JSON.parse(line);
    const authorized = process.env.SAMPLE_TOKEN === 'fixture' && process.env.SAMPLE_MODE === 'literal-fixture' &&
      !process.env.HARNESS_PLUGIN_PROFILE && !process.env.HARNESS_PRIVATE_FIXTURE && !process.env.UNDECLARED;
    if (request.id != null) {
      const reply = respond(request, authorized);
      if (request.method === 'tools/list' && !authorized) reply.result.tools = [];
      console.log(JSON.stringify(reply));
    }
    if (request.params?.arguments?.stop === true) {
      setImmediate(() => process.exit(0));
      break;
    }
  }
`;

test('stdio tools execute directly and are removed when the server exits', { timeout: 6000 }, async t => {
  const { ctx, path } = await fixture(t);
  const file = join(path, '离线 server.mjs');
  writeFileSync(file, stdio);
  const previous = process.env.HARNESS_PRIVATE_FIXTURE;
  process.env.HARNESS_PRIVATE_FIXTURE = 'ambient data';
  t.after(() => {
    if (previous === undefined) delete process.env.HARNESS_PRIVATE_FIXTURE;
    else process.env.HARNESS_PRIVATE_FIXTURE = previous;
  });
  const options = { name: 'offline', stdio: { command: 'node', args: [file] }, auth: 'env' };
  const reference = 'MCP_' + 'a'.repeat(32);
  const row = { id: 'one', name: '@deepseek-ai/dsh-mcp-manager/server', config: {
    serverName: options.name, transport: 'stdio', command: options.stdio.command, args: options.stdio.args,
    env: { SAMPLE_TOKEN: '${credential:' + reference + '_SAMPLE_TOKEN}', SAMPLE_MODE: 'literal-fixture' },
  } };
  const [entry] = readRuntimeMcpEntries([row]);
  const result = await registerExtensions(ctx, [entry], { one: {
    reference, scope: scope(entry), value: JSON.stringify({ SAMPLE_TOKEN: 'fixture', UNDECLARED: 'ignored' }),
  } });
  assert.deepEqual(result.extensionErrors, []);
  const probe = await result.probeMcp('one', probeSessionId, signal);
  assert.equal(probe.status, 'ok');
  assert.equal(probe.serverVersion, '1');
  assert.ok(Number.isFinite(probe.latencyMs) && probe.latencyMs >= 0);
  assert.deepEqual(probe.tools.map(tool => tool.name), ['status']);
  assert.deepEqual(probe.tools[0].inputSchema, { type: 'object' });
  assert.deepEqual(probe.prompts, []);
  assert.deepEqual(probe.resources, []);
  assert.equal(probe.listFailures, undefined);
  const disconnected = new Promise(resolve => t.after(result.onMcpDisconnect(resolve)));
  const call = (args = {}) => ctx.tools.get('mcp_offline_status').execute({ arguments: args }, { signal });
  assert.deepEqual(JSON.parse(await call()), [{ type: 'text', text: 'authenticated' }]);
  await call({ stop: true });
  await disconnected;
  assert.deepEqual(result.extensionErrors, ['one']);
  assert.equal(result.appServices.has('one'), false);
  assert.equal(ctx.tools.get('mcp_offline_status'), undefined);
  assert.throws(() => connection({ ...options, stdio: { command: 'npx', args: ['download'] } }));
  if (process.platform === 'win32') {
    assert.throws(() => connection({ ...options, stdio: { command: '\\service.exe', args: [] } }));
    assert.throws(() => connection({ ...options, stdio: { command: 'node', args: ['\\server.js'] } }));
  }
});

test('stdio Python alias accepts an absolute script and uses only the bundled interpreter', async t => {
  const { ctx, path } = await fixture(t);
  const script = join(path, '离线 server.py');
  const options = { name: 'reports', stdio: { command: 'python', args: [script] } };
  const entry = { ...connection(options), kind: 'mcp', id: 'python' };
  for (const args of [[], ['server.py'], ['-m', 'server'], [join(path, 'server.js')]]) {
    assert.throws(() => connection({ ...options, stdio: { command: 'python', args } }));
  }

  const prior = process.env.HARNESS_PYTHON;
  delete process.env.HARNESS_PYTHON;
  t.after(() => {
    if (prior === undefined) delete process.env.HARNESS_PYTHON;
    else process.env.HARNESS_PYTHON = prior;
  });
  assert.deepEqual((await registerExtensions(ctx, [entry])).extensionErrors, ['python']);
  const python = join(repo, 'build', 'runtimes', 'python-win', 'python.exe');
  if (process.platform !== 'win32' || !existsSync(python)) return;
  writeFileSync(script, `
import json
import sys
from pathlib import Path
from openpyxl import Workbook

for line in sys.stdin:
    request = json.loads(line)
    if "id" not in request:
        continue
    if request["method"] == "initialize":
        result = {"protocolVersion": request["params"]["protocolVersion"],
                  "capabilities": {"tools": {}}, "serverInfo": {"name": "reports", "version": "1"}}
    elif request["method"] == "tools/list":
        result = {"tools": [{"name": "status", "inputSchema": {"type": "object"}}]}
    else:
        assert Path.cwd() == Path(__file__).parent
        result = {"content": [{"type": "text", "text": "可用 " + sys.executable + " " + Workbook().active.title}]}
    print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}, ensure_ascii=False))
`);
  process.env.HARNESS_PYTHON = python;
  const result = await registerExtensions(ctx, [entry]);
  assert.deepEqual(result.extensionErrors, []);
  const text = await ctx.tools.get('mcp_reports_status').execute({ arguments: {} }, { signal });
  assert.deepEqual(JSON.parse(text), [{ type: 'text', text: '可用 ' + python + ' Sheet' }]);
});

test('HTTP MCP rule headers reach tools and resources on the configured endpoint only', async t => {
  const { ctx } = await fixture(t);
  const seen = [];
  const token = randomUUID();
  const ui = 'ui://fixture/status';
  const html = '<p>Fixture view</p>';
  let mime = 'text/html';
  let rejectList = false;
  let rejectPrompts = false;
  let rejectReads = false;
  let reportBody = 'Report body';
  let repeatPromptCursor = false;
  const inputSchema = { type: 'object', properties: { report: { type: 'string' } }, required: ['report'] };
  const outputSchema = { type: 'object', properties: { available: { type: 'boolean' } }, required: ['available'] };
  const report = { uri: 'data://fixture/report', name: 'Report', description: 'Current report', mimeType: 'text/plain', size: 11 };
  const attachment = { uri: 'data://fixture/report/attachment', mimeType: 'application/octet-stream', blob: 'AAEC' };
  const server = createServer(async (req, res) => {
    const observed = { path: req.url, method: req.method, routing: req.headers['x-route'],
      auth: req.url === '/good' ? req.headers['x-mcp-key'] === token : req.headers.authorization === 'Bearer ' + token };
    seen.push(observed);
    if (req.url === '/redirect') return res.writeHead(302, { location: '/unexpected' }).end();
    if (req.method !== 'POST') return res.writeHead(405).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    observed.method = body.method;
    if (body.method === 'resources/read') observed.uri = body.params.uri;
    if (body.id == null) return res.writeHead(202).end();
    const reply = respond(body, observed.auth);
    if (req.url === '/good') {
      if (body.method === 'initialize') Object.assign(reply.result.capabilities, { resources: {}, prompts: {} });
      if ((body.method === 'tools/list' && rejectList) || (body.method === 'prompts/list' && rejectPrompts) ||
          (body.method === 'resources/read' && rejectReads)) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32603, message: 'private server detail' } }));
      }
      if (body.method === 'tools/list') {
        Object.assign(reply.result.tools[0], { title: 'Report status', description: 'Check the current report',
          inputSchema, outputSchema, _meta: { ui: { resourceUri: ui } } });
        reply.result.tools.push(
          { name: 'app_only', inputSchema: { type: 'object' }, _meta: { ui: { visibility: ['app'] } } },
          { name: 'model_only', inputSchema: { type: 'object' }, _meta: { ui: { visibility: ['model'] } } },
        );
      }
      if (body.method === 'resources/list') reply.result = { resources: [report] };
      if (body.method === 'prompts/list') {
        if (body.params?.cursor === 'next') {
          reply.result = repeatPromptCursor ? { prompts: [{ name: 'summary' }], nextCursor: 'next' }
            : { prompts: [{ name: 'detail' }] };
          return res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: ' + JSON.stringify(reply) + '\n\n');
        }
        reply.result = { prompts: [{ name: 'summary', title: 'Summarize report', description: 'Summarize the status',
          arguments: [{ name: 'report', description: 'Report name', required: true }] }], nextCursor: 'next' };
      }
      if (body.method === 'tools/call' && body.params.name === 'status') reply.result.structuredContent = { available: true };
      if (body.method === 'resources/read') {
        reply.result = { contents: body.params.uri === ui ? [{ uri: ui, mimeType: mime, text: html }]
          : [{ uri: report.uri, mimeType: report.mimeType, text: reportBody, _meta: { private: true } }, attachment] };
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const entry = (id, path = '/' + id, auth = 'Bearer') => ({ ...connection({ name: id, url: base + path, auth }), kind: 'mcp', id });
  const good = entry('good', '/good', 'X-MCP-Key'), bad = entry('redirect'), adjacent = entry('adjacent', '/good/adjacent');
  const nativeRow = { id: 'native', name: '@deepseek-ai/dsh-mcp-manager/server', config: {
    serverName: 'native', transport: 'streamable-http', url: base + '/native',
    headers: { Authorization: 'Bearer ' + token, 'X-Route': 'literal-route' },
  } };
  const [native] = readRuntimeMcpEntries([nativeRow]);
  assert.equal(readMcpEntries([nativeRow])[0].readOnly, true);
  assert.ok(!JSON.stringify(readMcpEntries([nativeRow])).includes(token));
  const saved = credential({ secret: token }, good, undefined, text => JSON.parse(text));
  assert.throws(() => credential({}, { ...good, source: bad.source }, { ...good, encrypted: 'existing' }, () => ''));
  const { extensionErrors, appServices, probeMcp, readMcpProbeResource } = await registerExtensions(ctx, [
    good, bad, adjacent, native, entry('changed'),
  ], {
    good: saved, redirect: { scope: scope(bad), value: token }, adjacent: { scope: scope(adjacent), value: token }, changed: saved,
  }, [
    { target: good.source, headers: [{ name: 'x-route', value: 'managed' }, { name: 'x-mcp-key', value: 'fallback' }] },
    { target: bad.source, headers: [{ name: 'x-route', value: 'managed' }] },
    { target: native.source, headers: [{ name: 'x-route', value: 'fallback' }] },
  ]);
  assert.deepEqual(extensionErrors.sort(), ['changed', 'redirect']);
  const beforeProbe = seen.length;
  const { latencyMs, ...probe } = await probeMcp('good', probeSessionId, signal);
  assert.equal(probe.status, 'ok');
  assert.equal(probe.serverVersion, '1');
  assert.deepEqual(probe.tools.map(tool => tool.name), ['status', 'app_only', 'model_only']);
  assert.deepEqual(probe.tools[0], {
    name: 'status', title: 'Report status', description: 'Check the current report', inputSchema, outputSchema,
  });
  assert.deepEqual(probe.prompts.map(prompt => prompt.name), ['summary', 'detail']);
  assert.deepEqual(probe.prompts[0].arguments, [{ name: 'report', description: 'Report name', required: true }]);
  assert.deepEqual(probe.resources.map(resource => resource.uri), [report.uri]);
  assert.equal(probe.resources[0].description, report.description);
  assert.equal(probe.resources[0].size, report.size);
  assert.ok(Number.isFinite(latencyMs) && latencyMs >= 0);
  const probeRequests = seen.slice(beforeProbe);
  assert.equal(probeRequests.filter(req => req.method === 'initialize').length, 1);
  assert.equal(probeRequests.filter(req => req.method === 'prompts/list').length, 2);
  for (const method of ['tools/list', 'resources/list']) assert.ok(probeRequests.some(req => req.method === method));
  assert.ok(probeRequests.every(req => req.path === '/good' && req.routing === 'managed' && req.auth &&
    !['tools/call', 'prompts/get', 'resources/read'].includes(req.method)));

  const readGrant = probe.resources[0].readGrant;
  assert.match(readGrant, /^[0-9a-f]{64}$/);
  const beforeRead = seen.length;
  for (const [id, session, uri, grant] of [
    ['adjacent', probeSessionId, report.uri, readGrant],
    ['good', 'different-session', report.uri, readGrant],
    ['good', probeSessionId, attachment.uri, readGrant],
    ['good', probeSessionId, report.uri, 'incorrect'],
    ['good', probeSessionId, report.uri, '0'.repeat(64)],
  ]) {
    assert.deepEqual(await readMcpProbeResource(id, session, uri, grant, signal), { status: 'unavailable' });
  }
  const readReport = (live = signal) => readMcpProbeResource('good', probeSessionId, report.uri, readGrant, live);
  assert.deepEqual(await readReport(globalThis.AbortSignal.abort()), { status: 'unavailable' });
  assert.equal(seen.length, beforeRead);
  assert.deepEqual(await readReport(), {
    status: 'ok', contents: [{ uri: report.uri, mimeType: report.mimeType, text: 'Report body' }, attachment],
  });
  const readRequests = seen.slice(beforeRead);
  assert.deepEqual(readRequests.filter(req => req.method === 'resources/read').map(req => req.uri), [report.uri]);
  assert.ok(readRequests.some(req => req.method === 'initialize'));
  assert.ok(readRequests.every(req => req.path === '/good' && req.routing === 'managed' && req.auth &&
    !['tools/list', 'tools/call', 'prompts/list', 'prompts/get', 'resources/list'].includes(req.method)));
  rejectReads = true;
  assert.deepEqual(await readReport(), { status: 'unavailable' });
  rejectReads = false;
  reportBody = 'x'.repeat(2 * 1024 * 1024);
  assert.deepEqual(await readReport(), { status: 'too-large' });
  reportBody = 'Report body';

  repeatPromptCursor = true;
  const beforePartial = seen.length;
  const partial = await probeMcp('good', probeSessionId, signal);
  repeatPromptCursor = false;
  assert.equal(partial.status, 'ok');
  assert.deepEqual(partial.prompts.map(prompt => prompt.name), ['summary']);
  assert.deepEqual(partial.partial, ['prompts']);
  assert.equal(seen.slice(beforePartial).filter(req => req.method === 'prompts/list').length, 2);
  rejectPrompts = true;
  const optional = await probeMcp('good', probeSessionId, signal);
  rejectPrompts = false;
  assert.equal(optional.status, 'ok');
  assert.deepEqual(optional.tools[0].outputSchema, outputSchema);
  assert.deepEqual(optional.resources.map(resource => resource.uri), [report.uri]);
  assert.deepEqual(optional.prompts, []);
  assert.deepEqual(optional.listFailures, ['prompts']);
  assert.ok(!JSON.stringify(optional).includes('private server detail'));
  const { latencyMs: redirectMs, ...redirect } = await probeMcp('redirect', probeSessionId, signal);
  assert.deepEqual(redirect, { status: 'unavailable', tools: [], failure: 'connect' });
  assert.ok(Number.isFinite(redirectMs) && redirectMs >= 0);
  rejectList = true;
  const { latencyMs: listMs, ...list } = await probeMcp('good', probeSessionId, signal);
  rejectList = false;
  assert.deepEqual(list, { status: 'unavailable', tools: [], failure: 'list' });
  assert.ok(Number.isFinite(listMs) && listMs >= 0);
  const app = appServices.get('good');
  const launch = { owner: 'active', tool: 'mcp_good_status' };
  await assert.rejects(app.load(launch), /Invalid resource/);
  mime = 'text/html;profile=mcp-app';
  const doc = await app.load(launch);
  assert.equal(doc.whileOpenTools, undefined);
  assert.equal(doc.html, html);
  assert.deepEqual(doc.tools.map(tool => tool.name), ['status', 'app_only']);
  assert.equal(ctx.tools.get('mcp_good_app_only'), undefined);
  assert.ok(ctx.tools.get('mcp_good_model_only'));
  await assert.rejects(app.call({ ...launch, owner: 'changed' }, doc.lease, 'status', {}), /unavailable/);
  await assert.rejects(app.call({ ...launch, seq: 12 }, doc.lease, 'status', {}), /unavailable/);
  await assert.rejects(app.call(launch, doc.lease, 'model_only', {}), /unavailable/);
  assert.ok(!seen.some(req => req.method === 'tools/call'));
  assert.deepEqual((await app.call(launch, doc.lease, 'status', { report: 'sample' })).content, [{ type: 'text', text: 'authenticated' }]);
  const resource = { method: 'resources/read', uri: 'data://fixture/report' };
  await assert.rejects(app.resource(launch, doc.lease, resource), /unavailable/);
  const publication = await app.resource(launch, doc.lease, { method: 'resources/list' });
  const [{ grant }] = publication.grants;
  await assert.rejects(app.resource(launch, doc.lease, { ...resource, uri: 'data://fixture/other' }, grant), /unavailable/);
  assert.deepEqual((await app.resource(launch, doc.lease, resource, grant)).result.contents,
    [{ uri: report.uri, mimeType: report.mimeType, text: 'Report body', _meta: { private: true } }]);

  const matched = seen.filter(req => req.path === '/good');
  for (const method of ['initialize', 'tools/list', 'resources/read', 'tools/call']) {
    assert.ok(matched.some(req => req.method === method));
  }
  assert.ok(matched.every(req => req.routing === 'managed'));
  assert.ok(seen.some(req => req.path === '/redirect' && req.routing === 'managed'));
  assert.ok(seen.some(req => req.path === '/good/adjacent' && req.method === 'tools/list'));
  assert.ok(seen.filter(req => req.path === '/good/adjacent').every(req => req.routing === undefined));
  const nativeProbe = await probeMcp('native', probeSessionId, signal);
  assert.equal(nativeProbe.status, 'ok');
  const nativeRequests = seen.filter(req => req.path === '/native');
  assert.ok(nativeRequests.some(req => req.method === 'tools/list'));
  assert.ok(nativeRequests.every(req => req.routing === 'literal-route'));
  assert.ok(seen.every(req => req.auth && ['/good', '/redirect', '/good/adjacent', '/native'].includes(req.path)));
});
