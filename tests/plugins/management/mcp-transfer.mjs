import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL('../../../src/renderer/features/plugins/mcp/mcp-transfer-format.ts', import.meta.url))],
  write: false, bundle: true, platform: 'node', format: 'esm', packages: 'external',
});
const url = new URL('?mcp-transfer', import.meta.url).href;
const hook = registerHooks({
  load(id, context, next) {
    return id === url ? { source: bundle.text, shortCircuit: true, format: 'module' } : next(id, context);
  },
});
const { collectMcpExports, inspectMcpImport, serializeMcpExport } = await import(url);
hook.deregister();

const http = { name: 'reports', url: 'https://example.com/mcp' };
const local = { name: 'figures', stdio: { command: 'node', args: ['C:/tools/figures.mjs'], cwd: 'C:/tools' } };

test('MCP JSONC transfer accepts both configuration keys and limited connection fields', () => {
  const text = [
    '{',
    '  // VS Code allows comments and a trailing comma.',
    '  "servers": {',
    '    "reports": { "type": "streamableHttp", "url": "https://example.com/mcp", "headers": { "X-Key": "private" } },',
    '    "figures": { "command": "node", "args": ["C:/tools/figures.mjs"], "cwd": "C:/tools", "env": { "API_KEY": "private" } },',
    '    "legacy": { "transport": "sse", "url": "https://example.com/events" },',
    '    "bad": { "url": "https://user:secrets@example.com/mcp" },',
    '    "relative": { "command": "node", "args": ["figures.mjs"] },',
    '  }',
    '}',
  ].join('\n');
  const preview = inspectMcpImport(text, [], 'win32');
  assert.deepEqual(preview, { format: 'servers', omitted: 3, rows: [
    { ...http, needsCredentials: true }, { ...local, needsCredentials: true },
  ] });
  const json = serializeMcpExport(preview.rows);
  assert.deepEqual(JSON.parse(json), { mcpServers: {
    reports: { type: 'http', url: http.url }, figures: { type: 'stdio', ...local.stdio },
  } });
  assert.deepEqual(inspectMcpImport(json, [], 'win32').rows, [http, local]);
  assert.equal(json.includes('private'), false);
});

test('ambiguous JSON, colliding names and potential secrets are refused', () => {
  assert.throws(() => inspectMcpImport('{"servers":{},"mcpServers":{}}', [], 'win32'), /Invalid MCP connections/);
  const duplicate = '{"mcpServers":{"test":{"url":"https://example.com/mcp","url":"https://elsewhere.example/mcp"}}}';
  assert.deepEqual(inspectMcpImport(duplicate, [], 'win32'), { format: 'mcpServers', omitted: 1, rows: [] });
  assert.equal(inspectMcpImport(serializeMcpExport([http]), [{ kind: 'mcp', name: 'REPORTS' }], 'win32').omitted, 1);
  const items = [
    { id: 'a', kind: 'mcp', name: http.name, description: http.url, auth: 'Bearer', secret: 'private' },
    { id: 'b', kind: 'mcp', name: local.name, stdio: local.stdio },
    { id: 'c', kind: 'mcp', name: 'embedded', description: 'https://example.com/mcp?api_key=private' },
    { id: 'd', kind: 'mcp', name: 'flag', stdio: { command: 'C:/tools/example.exe', args: ['--api-key', 'private'] } },
  ];
  const exported = collectMcpExports(items, 'win32');
  assert.deepEqual(exported, { omitted: 2, rows: [
    { ...http, id: 'a', needsCredentials: true }, { ...local, id: 'b' },
  ] });
  assert.equal(serializeMcpExport(exported.rows).includes('private'), false);
});

test('stdio preview accepts commands for the local operating system', () => {
  const config = JSON.stringify({ servers: {
    native: { command: 'C:/tools/server.exe' },
    batch: { command: 'C:/tools/server.cmd' },
    driveRelative: { command: '/tools/server.exe' },
    windowsPython: { command: 'python', args: ['C:/tools/server.py'], cwd: 'C:/tools' },
    posixPython: { command: 'python', args: ['/tools/server.py'], cwd: '/tools' },
  } });
  const windows = inspectMcpImport(config, [], 'win32');
  assert.deepEqual(windows.rows.map(row => row.name), ['native', 'windowsPython']);
  assert.equal(windows.omitted, 3);
  assert.deepEqual(inspectMcpImport(config, [], 'posix').rows.map(row => row.name), ['driveRelative', 'posixPython']);
});
