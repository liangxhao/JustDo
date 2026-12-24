'use strict';

// Exercises the packaged providers in the isolated Gateway created by gateway-smoke.cjs.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const tar = require('tar');

const chunkBytes = 3 * 1024 * 1024;
const providers = [
  { name: 'univer', tool: 'create_spreadsheet', nested: false },
  { name: 'perspective', tool: 'analyze_data', nested: true },
];

function readHistoryDocumentArchives(args) {
  const index = args.indexOf('--history-documents');
  if (index === -1) return undefined;
  const archives = args.slice(index + 1, index + 3);
  assert.ok(
    archives.length === 2 && archives.every(archive => archive.endsWith('.tgz')),
    'Pass the Univer and Perspective .tgz archives after --history-documents.',
  );
  return archives.map(archive => path.resolve(archive));
}

async function prepareHistoryDocumentPlugins(config, state, archives) {
  const configured = [];
  config.plugins.entries ??= {};
  for (const [index, provider] of providers.entries()) {
    const id = provider.name;
    const directory = path.join(state, 'extensions', id);
    const dataDirectory = path.join(state, 'plugin-data', id);
    await fs.mkdir(directory, { recursive: true });
    await fs.mkdir(dataDirectory, { recursive: true });
    await tar.x({ file: archives[index], cwd: directory, strip: 1, strict: true });
    const manifest = JSON.parse(await fs.readFile(path.join(directory, 'openclaw.plugin.json'), 'utf8'));
    assert.equal(manifest.id, id, `The archive must contain ${id}`);
    const server = manifest.mcpServers[provider.name];
    assert.deepEqual(server.args, ['./dist/server.cjs']);
    const serverFile = path.join(directory, ...server.args[0].split('/'));

    config.plugins.allow.push(id);
    config.plugins.load.paths.push(directory);
    config.plugins.entries[id] = { enabled: true, config: { dataDirectory } };
    config.mcp.servers[provider.name] = {
      ...server,
      args: [serverFile],
      env: { ...server.env, PLUGIN_DATA: dataDirectory },
      codex: { defaultToolsApprovalMode: 'auto' },
    };
    configured.push({ ...provider, serverFile, dataDirectory });
  }
  return configured;
}

async function withPackagedService(provider, invoke) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [provider.serverFile],
    env: { PLUGIN_DATA: provider.dataDirectory },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'history-document-probe', version: '1' });
  try {
    await client.connect(transport);
    return await invoke(async (name, args) => {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 60000 });
      assert.ok(!result.isError, `${name} returned an error for ${provider.name}`);
      return result;
    });
  } finally {
    await client.close();
  }
}

function creationInput(name) {
  const title = `${name} history probe`;
  const text = '数据恢复😀'.repeat(1150);
  const values = Array.from({ length: 184 }, (_, index) => `${index}: ${text}`);
  return name === 'univer'
    ? { title, columns: ['Value'], rows: values.map(value => [value]) }
    : { title, rows: values.map(value => ({ value })) };
}

async function readDocumentBytes(document, readChunk) {
  const bytes = [];
  for (let offset = 0; offset < document.dataBytes; offset += chunkBytes) {
    const result = await readChunk(offset);
    assert.equal(result.offset, offset);
    assert.equal(typeof result.blob, 'string');
    const chunk = Buffer.from(result.blob, 'base64');
    assert.equal(chunk.length, Math.min(chunkBytes, document.dataBytes - offset));
    bytes.push(chunk);
  }
  return Buffer.concat(bytes, document.dataBytes);
}

async function seedNativeHistory(client, scope, provider, args, result) {
  const viewId = `mcp-app-history-${provider.name}`;
  const toolCallId = `history-${provider.name}`;
  const toolName = `${provider.name}__${provider.tool}`;
  const timestamp = Date.now();
  const details = {
    mcpServer: provider.name,
    mcpTool: provider.tool,
    structuredContent: result.structuredContent,
    mcpAppPreview: {
      kind: 'canvas',
      view: { id: viewId, title: result.structuredContent.title },
      presentation: { target: 'assistant_message', sandbox: 'scripts' },
      mcpApp: {
        viewId,
        serverName: provider.name,
        toolName: provider.tool,
        uiResourceUri: `ui://${provider.name}/app.html`,
        toolCallId,
        originSessionKey: scope.sessionKey,
      },
    },
  };
  const seed = async message => {
    const result = await client.request('historyProbe.seed', { sessionKey: scope.sessionKey, message });
    assert.equal(result.appended, true);
  };
  if (provider.nested) {
    assert.ok(Buffer.byteLength(JSON.stringify(args)) > 8_192,
      'The nested fixture must cross the native display input limit');
    await seed({
      role: 'custom',
      customType: 'openclaw.nested-tool.v1',
      display: true,
      excludeFromContext: true,
      content: '',
      timestamp,
      details: {
        runId: 'document-probe-run',
        scopeId: 'document-probe',
        afterEntryId: null,
        startOrder: 0,
        parentToolCallId: 'document-probe-parent',
        toolCallId,
        toolName,
        input: '[Nested tool input omitted: exceeds display limit]',
        isError: false,
        startedAt: timestamp,
        timestamp,
        result: { content: result.content, details },
      },
    });
  } else {
    await seed({
      role: 'assistant',
      content: [{ type: 'toolCall', id: toolCallId, name: toolName, arguments: args }],
      timestamp,
    });
    await seed({ role: 'toolResult', toolCallId, toolName, isError: false, content: result.content, details, timestamp });
  }
  return viewId;
}

function revisedData(name, data) {
  if (name === 'perspective') return { ...data, rows: [{ value: '修改后的分析' }] };
  const id = data.workbook.sheetOrder[0];
  data.workbook.sheets[id].cellData = { 0: { 0: { v: '修改后的表格', t: 1 } } };
  return data;
}

async function verifyHistoryDocuments({ client, hello, scope, configured, catalog }) {
  const { session } = await client.request('sessions.describe', { key: scope.sessionKey });
  const identity = { ...scope, sessionId: session.sessionId };
  const sources = [];
  for (const provider of configured) {
    const method = `mcp-app-history.read.${provider.name}`;
    assert.ok(catalog.servers.some(server => server.serverName === provider.name));
    await withPackagedService(provider, async call => {
      const args = creationInput(provider.name);
      const created = await call(provider.tool, args);
      const reference = created.structuredContent;
      assert.equal(reference.revision, 1);
      assert.equal(reference.data, undefined, 'The large Agent result must omit the inline snapshot');
      const { structuredContent: saved } = await call('read_document', { id: reference.id });
      assert.ok(saved.dataBytes > chunkBytes, 'The document must cross the wire chunk boundary');
      const expected = await readDocumentBytes(saved, async offset =>
        (await call('read_document_chunk', { id: saved.id, revision: saved.revision, offset })).structuredContent);

      const viewId = await seedNativeHistory(client, scope, provider, args, created);
      const target = { ...identity, viewId };
      let view;
      if (provider.nested) {
        await assert.rejects(client.request('mcp.app.view', target), /expired/);
        ({ payload: view } = await client.request('runtimeServices.mcpAppHistoryView', target));
      } else {
        view = await client.request('mcp.app.view', target);
      }
      assert.equal(view.messageSupported, false);
      if (provider.nested) assert.deepEqual(view.toolInput, {});
      assert.equal(view.toolResult.structuredContent.id, saved.id);
      assert.equal(view.toolResult.structuredContent.data, undefined);
      assert.ok(hello.features.methods.includes(method), `Missing packaged history endpoint for ${provider.name}`);

      const read = (mode, chunk) => client.request(method, { ...target, mode, ...chunk });
      const metadata = await read('latest');
      assert.deepEqual(metadata, { status: 'available', document: saved });
      assert.deepEqual(await read('original'), metadata);
      const restored = await readDocumentBytes(metadata.document, offset =>
        read('latest', { offset, revision: saved.revision }));
      assert.ok(restored.equals(expected), 'Recovery must retain exact UTF-8 document bytes');
      const beyondEnd = Math.ceil(saved.dataBytes / chunkBytes) * chunkBytes;
      await assert.rejects(read('latest', { offset: beyondEnd, revision: saved.revision }));
      await assert.rejects(read('latest', { offset: 0, revision: saved.revision + 1 }));
      await assert.rejects(client.request(method, { ...target, sessionId: 'stale', mode: 'latest' }));
      await assert.rejects(client.request(method, { ...target, viewId: 'mcp-app-unrecorded', mode: 'latest' }));

      const data = revisedData(provider.name, JSON.parse(expected.toString('utf8')));
      const { structuredContent: revised } = await call('save_document', {
        id: saved.id, expectedRevision: saved.revision, title: `${saved.title} (updated)`, data,
      });
      assert.equal(revised.revision, saved.revision + 1);
      const latest = await read('latest');
      assert.equal(latest.status, 'available');
      assert.equal(latest.document.id, saved.id);
      assert.equal(latest.document.revision, revised.revision);
      assert.equal(latest.document.title, revised.title);
      const bytes = await readDocumentBytes(latest.document, offset =>
        read('latest', { offset, revision: revised.revision }));
      assert.deepEqual(JSON.parse(bytes.toString('utf8')), revised.data);
      assert.deepEqual(await read('original'), { status: 'changed' });
      await assert.rejects(read('latest', { offset: 0, revision: saved.revision }));
      const { structuredContent: list } = await call('list_documents', {});
      assert.equal(list.documents.length, 1, 'Restoring a history card must not create another document');
      sources.push({ method, target, provider, document: latest.document });
    });
    console.log(`${provider.name}: history result restored, chunk and revision checks passed`);
  }

  const [first, second] = sources;
  await assert.rejects(client.request(second.method, { ...first.target, mode: 'latest' }));
  const database = new DatabaseSync(path.join(first.provider.dataDirectory, 'documents.sqlite'));
  try {
    const removed = database.prepare('DELETE FROM documents WHERE id = ? AND kind = ?')
      .run(first.document.id, first.provider.name);
    assert.equal(removed.changes, 1);
  } finally {
    database.close();
  }
  assert.deepEqual(await client.request(first.method, { ...first.target, mode: 'latest' }),
    { status: 'unavailable' });
  await assert.rejects(client.request(first.method, {
    ...first.target, mode: 'latest', offset: 0, revision: first.document.revision,
  }));
  const current = await client.request('sessions.describe', { key: scope.sessionKey });
  await client.request('sessions.patch', {
    key: scope.sessionKey,
    expectedSessionId: session.sessionId,
    expectedLifecycleRevision: current.session.lifecycleRevision,
    toolOverrides: { mcpToolsDeny: { univer: ['read_document'], perspective: ['read_document'] } },
  });
  for (const source of sources)
    await assert.rejects(client.request(source.method, { ...source.target, mode: 'latest' }));
  console.log('Missing document, cross-provider history and current read-policy checks passed');
}

module.exports = { prepareHistoryDocumentPlugins, readHistoryDocumentArchives, verifyHistoryDocuments };
