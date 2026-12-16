import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempDisposableSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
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
import { browserAutomationSkill } from '../../../plugins/extensions/browser-control/skills/browser-automation.ts';

const repo = join(import.meta.dirname, '../../..');
const output = await build({
  stdin: {
    contents: "export * from './src/host/plugins/extensions.ts';export * from './src/node/plugins/bundle.ts';" +
      "export * from './src/node/plugins/mcp.ts';export * from './src/host/plugins/mcp-history.ts';" +
      "export * from './src/host/plugins/local-skills.ts';export * from './src/host/presets/creator.ts';" +
      "export { installBrowser } from './plugins/extensions/browser-control/index.ts';",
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
const { registerExtensions, readBundle, installBundle, connection, credential, scope, readView,
  installBrowser, installLocalSkills, mountCreatorInspection } = await import(url);
hook.deregister();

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

test('official local skills refresh on selection and preserve imported skill ownership', async t => {
  const { ctx, path } = await fixture(t);
  const userSkills = join(path, 'local skills');
  const workspace = join(path, 'checkout');
  const projectSkills = join(workspace, '.agents', 'skills');
  const provider = await installLocalSkills(ctx, userSkills, workspace, join(path, 'dsh', 'skills'));
  const imported = {
    id: 'imported-skill', name: 'shared', description: 'Imported description', kind: 'skill',
    source: 'Approved snapshot', enabled: true, materials: { 'sample.txt': 'Approved reference' },
  };
  const { listDiscoveredSkills } = await registerExtensions(ctx, [imported], () => true, {}, [], undefined, provider);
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
  create(userSkills, 'shared', 'Local shadow', 'Outside the approved snapshot');
  create(userSkills, 'report', 'Shared report', 'Shared instructions');
  create(userSkills, 'hidden', 'Hidden skill', 'Hidden instructions', 'disable-model-invocation: true');
  create(projectSkills, 'oversized', 'Oversized skill', 'x'.repeat(129 * 1024));
  const project = create(projectSkills, 'report', 'Project report', 'Project instructions');
  writeFileSync(join(project, 'outline.txt'), 'Project reference');
  const outside = create(path, 'other', 'Outside skill', 'Outside instructions');
  symlinkSync(outside, join(projectSkills, 'other'), 'junction');

  assert.deepEqual(await listDiscoveredSkills(), [{ name: 'report', description: 'Project report' }]);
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
  assert.deepEqual(await listDiscoveredSkills(), [{ name: 'report', description: 'Shared report' }]);
  assert.equal((await load('report')).content, 'Shared instructions');
});

test('the bundled browser skill loads through the native skill tool', async t => {
  const { ctx } = await fixture(t);
  const { name, description, content } = browserAutomationSkill;
  const shadow = {
    id: 'browser-skill-shadow', name, kind: 'skill', enabled: true,
    description: 'Duplicate import', source: 'Imported instructions',
  };
  const { listDiscoveredSkills } = await registerExtensions(ctx, [shadow], () => true, {}, [], undefined,
    undefined, [browserAutomationSkill]);

  assert.deepEqual(await listDiscoveredSkills(), [{ name, description, bundled: true }]);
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
  const reply = { type: 'tool/result', seq: 12, sourceEventSeqs: [10], data: {
    ...owner, message: { toolCallId: 'one' }, meta: { mcpView: key, result: { content: [] } },
  } };
  const events = [call, reply];
  assert.deepEqual(readView(events, 12, request.name, key), { input: { value: 1 }, result: { content: [] } });
  assert.throws(() => readView(events, 12, request.name, '1'.repeat(64)));
  assert.throws(() => readView(events, 12, 'mcp_local_other', key));
  assert.throws(() => readView([{ ...call, seq: 11 }, reply], 12, request.name, key));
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
  writeFileSync(join(skill, 'SKILL.md'), 'Read the sample');
  writeFileSync(join(skill, 'examples', 'sample.txt'), 'example data');
  writeFileSync(join(skill, '.env'), 'sensitive');
  const prior = process.env.HARNESS_EXTENSIONS;
  process.env.HARNESS_EXTENSIONS = join(path, 'extensions.json');
  t.after(() => {
    if (prior === undefined) delete process.env.HARNESS_EXTENSIONS;
    else process.env.HARNESS_EXTENSIONS = prior;
  });
  const result = await registerExtensions(ctx, [
    { kind: 'plugin', id: 'one', bundle, source: pack.source },
    { ...readBundle(skill, true), name: 'demo', description: 'A test skill', id: 'two' },
  ], () => false);
  assert.deepEqual(result.extensionErrors, []);
  assert.equal(await ctx.tools.get('local_bundle').execute({}, { signal }), 'approved contents');
  const readMaterial = file => ctx.tools.get('read_skill_file').execute({ name: 'demo', file }, { signal });
  assert.match((await ctx.tools.get('skill').execute({ name: 'demo' }, { signal })).content, /examples\/sample.txt/);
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
  const previous = process.env.HARNESS_EXTENSIONS;
  process.env.HARNESS_EXTENSIONS = join(path, 'extensions.json');
  t.after(() => {
    if (previous === undefined) delete process.env.HARNESS_EXTENSIONS;
    else process.env.HARNESS_EXTENSIONS = previous;
  });
  const { extensionErrors } = await registerExtensions(ctx, [{ kind: 'plugin', id: 'bundle', bundle, source: pack.source }], () => false);
  assert.deepEqual(extensionErrors, []);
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
  const failure = await registerExtensions(ctx, [{ kind: 'plugin', id: 'invalid-bundle', bundle: second, source: failing.source }], () => false);
  assert.deepEqual(failure.extensionErrors, ['invalid-bundle']);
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
    const authorized = process.env.SAMPLE_TOKEN === 'fixture' && !process.env.HARNESS_EXTENSIONS;
    if (request.id != null) console.log(JSON.stringify(respond(request, authorized)));
    if (request.params?.arguments?.stop === true) {
      setImmediate(() => process.exit(0));
      break;
    }
  }
`;

test('stdio enforces call approval and removes its tools when the server exits', { timeout: 6000 }, async t => {
  const { ctx, path } = await fixture(t);
  const file = join(path, '离线 server.mjs');
  writeFileSync(file, stdio);
  const options = { name: 'offline', stdio: { command: 'node', args: [file] }, auth: 'env' };
  const entry = { ...connection(options), kind: 'mcp', id: 'one' };
  let allow = false;
  const result = await registerExtensions(ctx, [entry], () => allow,
    { one: { scope: scope(entry), value: JSON.stringify({ SAMPLE_TOKEN: 'fixture' }) } });
  assert.deepEqual(result.extensionErrors, []);
  const disconnected = new Promise(resolve => t.after(result.onMcpDisconnect(resolve)));
  const call = (args = {}) => ctx.tools.get('mcp_offline_status').execute({ arguments: args }, { signal });
  await assert.rejects(call(), /declined/);
  allow = true;
  assert.match(await call(), /authenticated/);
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
  assert.deepEqual((await registerExtensions(ctx, [entry], () => true)).extensionErrors, ['python']);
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
  const result = await registerExtensions(ctx, [entry], () => true);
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
    if (body.id == null) return res.writeHead(202).end();
    const reply = respond(body, observed.auth);
    if (req.url === '/good') {
      if (body.method === 'initialize') reply.result.capabilities.resources = {};
      if (body.method === 'tools/list') reply.result.tools[0]._meta = { ui: { resourceUri: ui } };
      if (body.method === 'resources/read') reply.result = { contents: [{ uri: ui, mimeType: 'text/html', text: html }] };
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const entry = (id, path = '/' + id, auth = 'Bearer') => ({ ...connection({ name: id, url: base + path, auth }), kind: 'mcp', id });
  const good = entry('good', '/good', 'X-MCP-Key'), bad = entry('redirect'), adjacent = entry('adjacent', '/good/adjacent');
  const saved = credential({ secret: token }, good, undefined, text => JSON.parse(text));
  assert.throws(() => credential({}, { ...good, source: bad.source }, { ...good, encrypted: 'existing' }, () => ''));
  const { extensionErrors, appServices } = await registerExtensions(ctx, [good, bad, adjacent, entry('changed')], () => true, {
    good: saved, redirect: { scope: scope(bad), value: token }, adjacent: { scope: scope(adjacent), value: token }, changed: saved,
  }, [
    { target: good.source, headers: [{ name: 'x-route', value: 'managed' }, { name: 'x-mcp-key', value: 'fallback' }] },
    { target: bad.source, headers: [{ name: 'x-route', value: 'managed' }] },
  ]);
  assert.deepEqual(extensionErrors.sort(), ['changed', 'redirect']);
  const app = appServices.get('good');
  assert.equal((await app.load('mcp_good_status')).html, html);
  assert.deepEqual((await app.call('mcp_good_status', 'status', {})).content, [{ type: 'text', text: 'authenticated' }]);

  const matched = seen.filter(req => req.path === '/good');
  for (const method of ['initialize', 'tools/list', 'resources/read', 'tools/call']) {
    assert.ok(matched.some(req => req.method === method));
  }
  assert.ok(matched.every(req => req.routing === 'managed'));
  assert.ok(seen.some(req => req.path === '/redirect' && req.routing === 'managed'));
  assert.ok(seen.some(req => req.path === '/good/adjacent' && req.method === 'tools/list'));
  assert.ok(seen.filter(req => req.path === '/good/adjacent').every(req => req.routing === undefined));
  assert.ok(seen.every(req => req.auth && ['/good', '/redirect', '/good/adjacent'].includes(req.path)));
});
