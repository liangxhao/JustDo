import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { dialog } from 'electron';
import { fileAppHtml, mcpHtml, verifyMcpFile, verifyMcpMessage, verifyMcpUi } from './mcp-ui.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  restart(): Promise<void>;
  capture(name: string): Promise<void>;
  directory: string;
}

export async function verifyManagement({ run, click, check, send, reply, restart, capture, directory }: Harness) {
  const state = () => run<Snapshot>('window.harness.state()');
  const original = (await state()).sessionId;
  await click('#new-session');
  await check('blank for management', "q('#prompt:enabled') && !root");
  const selected = (await state()).sessionId;
  await send('会话管理测试');
  await reply(1);
  const output = resolve(directory, 'conversation.md');
  const priorExport = 'Previous Markdown export';
  writeFileSync(output, priorExport);
  const originalPicker = dialog.showSaveDialog;
  // The export must not replace a file if its target changed while the picker was open.
  let picked = false;
  dialog.showSaveDialog = async () => {
    await run("window.harness.manage('" + selected + "', '" + selected + "', {type:'rename', title:'临时标题'})");
    picked = true;
    return { canceled: false, filePath: output };
  };
  try {
    assert.equal(await run("window.harness.exportSession('" + selected + "', '" + selected + "').then(() => true, () => false)"), false);
    assert.ok(picked);
    assert.equal(readFileSync(output, 'utf8'), priorExport);
  } finally {
    dialog.showSaveDialog = originalPicker;
  }
  const manage = '.session-item:has([aria-current=page]) .manage-chat';
  await click(manage);
  await check('rename dialog', "q('#chat-title')");
  await run("input('#chat-title', '管理验收')");
  await click('.chat-actions .primary-action');
  await check('rename saved', "q('.room header strong')?.textContent === '管理验收' && q('#new-session:enabled')");
  await click(manage);
  await check('pin button', "q('#pin-chat:enabled')");
  await click('#pin-chat');
  await check('pinned', "q('.sessions button b')");
  await check('group store ready', "q('#new-group:enabled')");
  await click('#new-group');
  await check('create group', "q('#group-name')");
  await run("input('#group-name', '项目分组')");
  await click('.group-editor .primary-action');
  await check('group created', "q('.group-line span')?.textContent === '项目分组'");
  await click(manage);
  await check('move to group', "q('#move-group option:nth-child(2)')");
  await run("(() => {const el=q('#move-group');el.selectedIndex=1;el.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await check('group contains chat', "q('.chat-section:first-of-type .session-item b')");
  await restart();
  assert.equal((await state()).sessions?.[0].id, selected);
  assert.equal((await state()).sessions?.[0].pinned, true);
  await check('resume pinned', "q('.sessions button b') && q('#new-session:enabled')");
  await check('restore custom group', "q('.group-line span')?.textContent === '项目分组' && q('.chat-section:first-of-type .session-item b')");
  await click('.group-line button');
  await check('fold group', "!q('.sessions button b')");
  await click('.group-line button');
  await check('expand group', "q('.sessions button b')");
  await click('#open-search');
  await run("input('#session-search', '断开工作目录后继续')");
  await check('history text search', "q('.search-hit small')?.textContent.includes('断开工作目录后继续')");
  await click('.find-chats form button');
  await check('search closed and cleared', "!q('.find-chats[open]') && !q('#session-search').value && !q('.search-hit')");
  await click(manage);
  await check('delete button', "q('.chat-actions[open] .chat-delete')");
  await click('.chat-delete');
  await check('confirm delete', "!q('#pin-chat')");
  await click('.chat-delete');
  await check('soft delete', "q('.chat-trash button:enabled') && q('#prompt:enabled')");
  assert.equal((await state()).sessionId, original);
  await click('.chat-trash summary');
  await click('.chat-trash button');
  await check('restore chat', "q('.sessions button b') && !q('.chat-trash')");
  await click('[data-session-id="' + selected + '"]');
  await check('restored pinned', "q('#prompt:enabled') && root?.textContent.includes('会话管理测试')");
  assert.equal((await state()).sessionId, selected);

  let calls = 0;
  const token = process.platform === 'win32' ? randomUUID() : '';
  const assets: string[] = [];
  const icon = 'data:image/svg+xml;base64,' + Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="7" fill="#258970"/></svg>'
  ).toString('base64');
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url !== '/mcp' && req.url !== '/updated') {
      assets.push(req.headers.cookie || req.headers.authorization || req.headers.referer ? 'credential' : req.url ?? '');
      if (req.url === '/demo.css') {
        res.writeHead(200, { 'content-type': 'text/css', 'set-cookie': 'test=1' }).end('body{--theme-check:loaded}');
      } else if (req.url === '/demo.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' }).end('window.scriptCheck = true;');
      } else if (req.url === '/redirect.js') {
        res.writeHead(302, { location: '/unexpected.js' }).end();
      } else res.writeHead(404).end();
      return;
    }
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    if (req.url === '/updated' && token && req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body.id == null) { res.writeHead(202).end(); return; }
    const result = body.method === 'initialize' ? {
      protocolVersion: body.params.protocolVersion, capabilities: { tools: {}, resources: {} },
      serverInfo: { name: 'local', version: '1', icons: [{ src: icon }] },
    } : body.method === 'tools/list' ? {
      tools: [{ name: 'echo', inputSchema: { type: 'object', properties: { word: { type: 'string' } } },
        _meta: { ui: { resourceUri: 'ui://local/form.html' } } },
        { name: 'form', inputSchema: { type: 'object' }, _meta: {
          ui: { resourceUri: 'ui://local/form.html' },
          'openai/ui': { entrypoints: [{ type: 'file', extensions: ['.csv'] }] },
        } },
        { name: 'spreadsheet_file', title: '文件查看器', inputSchema: { type: 'object' }, _meta: {
          ui: { resourceUri: 'ui://local/file.html', visibility: ['app'] },
          'openai/ui': { entrypoints: [{ type: 'file', extensions: ['.xlsx', '.csv'] }] },
        } }],
    } : body.method === 'resources/read' && body.params?.uri === 'ui://local/file.html' ? {
      contents: [{ uri: 'ui://local/file.html', mimeType: 'text/html;profile=mcp-app', text: fileAppHtml }],
    } : body.method === 'resources/read' ? {
      contents: [{ uri: 'ui://local/form.html', mimeType: 'text/html;profile=mcp-app', text: mcpHtml,
        _meta: { ui: { csp: { resourceDomains: assets.length ? [] : ['http://' + req.headers.host, 'http://127.0.0.1:1'] } } } }],
    } : { content: [{ type: 'text', text: 'echo-' + body.params?.arguments?.word }] };
    if (body.method === 'tools/call') calls++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
  });
  // The OS may assign a port that Fetch reserves for a different protocol.
  let address;
  for (;;) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    address = server.address();
    assert.ok(address && typeof address !== 'string');
    try {
      const response = await fetch('http://127.0.0.1:' + address.port + '/mcp');
      await response.body?.cancel();
      break;
    } catch (error) {
      await new Promise<void>(done => server.close(() => done()));
      if (!(error instanceof Error && error.cause instanceof Error && error.cause.message === 'bad port')) throw error;
    }
  }
  try {
    const plugin = (version: number) => writeFileSync(resolve(directory, 'sample.mjs'), [
      "import { defineTool } from '@deepseek-ai/dsh-tools';",
      "export const name = 'sample'; export const inject = ['tools'];",
      "export function apply(ctx) {ctx.tools.register(defineTool({ name: 'local_sample', description: 'Echo version',",
      "parameters: {}, output: {schema: {type: 'string'}, render: (_, text) => [{type:'text', text}]},",
      "async execute(){ return 'version-" + version + "'; } }));}",
    ].join('\n'));
    plugin(1);
    writeFileSync(resolve(directory, 'SKILL.md'), '---\nname: invoice\ndescription: Test skill\n---\nUse reference ABC963.');
    const registered = async (name: string, expected = true) =>
      check('tool ' + name, "q('#plugin-hub-search') && (await window.harness.state()).registeredTools?.includes('" + name + "') === " + expected, 25000);
    await click('#nav-plugins');
    await check('imports', "q('#import-plugin:enabled')");
    await click('#import-plugin');
    await registered('local_sample');
    await click('#plugin-tab-skill');
    await check('skill import on skill tab', "q('#import-skill:enabled') && !q('#import-plugin')");
    await click('#import-skill');
    await registered('load_skill');
    await click('#nav-home');
    await send('验证已装插件');
    await reply(2);
    assert.equal((await state()).messages.at(-2)?.text, 'version-1');
    await send('验证技能');
    await reply(3);
    assert.ok((await state()).messages.at(-2)?.text.includes('ABC963'));
    await click('#nav-plugins');
    await check('installed', "q('[data-extension=plugin] .plugin-hub-card-opener')");
    await click('[data-extension=plugin] .plugin-hub-card-opener');
    await check('installed plugin details without update',
      "q('.plugin-hub-detail[open] .remove-extension:enabled') && !q('.plugin-hub-detail[open] .update-extension')");
    plugin(2);
    await click('.plugin-hub-detail[open] header .plugin-hub-icon-button');
    await check('plugin switch available', "q('[data-extension=plugin] [role=switch]:enabled')");
    await click('[data-extension=plugin] [role=switch]');
    await registered('local_sample', false);
    await click('[data-extension=plugin] [role=switch]');
    await registered('local_sample');
    await click('#plugin-tab-mcp');
    await check('MCP controls on MCP tab', "q('#add-mcp:enabled') && q('#transfer-mcp:enabled') && !q('#import-plugin')");
    await click('#transfer-mcp');
    const mcpURL = 'http://127.0.0.1:' + address.port + '/mcp';
    const imports = JSON.stringify({ mcpServers: {
      local: { type: 'http', url: mcpURL }, invalid: { url: 'https://user:password@model.example/mcp' },
      localProgram: { command: 'node', args: ['fixture.mjs'] },
    } });
    await run(`input('#mcp-import-input', ${JSON.stringify(imports)})`);
    await click('#preview-mcp-import');
    await check('validated MCP import preview', "document.querySelectorAll('.extension-transfer-entries li').length === 1");
    const beforeImport = await run<import('../src/protocol.js').ExtensionInfo[]>('window.harness.extensions()');
    assert.ok(!beforeImport.some(item => item.kind === 'mcp'));
    await click('.extension-transfer-entries button');
    await check('MCP import opens editable draft', "q('#mcp-name')?.value === 'local' && q('#mcp-url')?.value === " + JSON.stringify(mcpURL));
    await click('#connect-mcp');
    await registered('mcp_local_echo');
    const originalService = (await run<import('../src/protocol.js').ExtensionInfo[]>('window.harness.extensions()')).find(e => e.kind === 'mcp')!;
    await run("input('#plugin-hub-search','LOCAL')");
    await check('filtered MCP', "q('.edit-mcp')");
    await run("input('#plugin-hub-search','unmatched-mcp')");
    await check('no irrelevant servers in search', "!q('.edit-mcp') && q('#add-mcp:enabled')");
    await run("input('#plugin-hub-search','')");
    await check('MCP probe is available', "q('.probe-mcp:enabled')");
    const beforeProbe = await state();
    await click('.probe-mcp');
    await check('MCP tool list connection test', "q('.probe-mcp[data-probe=ok]')");
    const afterProbe = await state();
    assert.equal(calls, 0);
    assert.equal(afterProbe.sessionId, beforeProbe.sessionId);
    await click('[data-extension=mcp] [role=switch]');
    await registered('mcp_local_echo', false);
    await click('.edit-mcp');
    await check('MCP editor', "q('#mcp-name')?.value === 'local' && q('#mcp-url').value.endsWith('/mcp')");
    await check('disabled MCP has no active connection to probe', "q('#test-mcp:disabled')");
    await run("input('#mcp-url', 'http://127.0.0.1:" + address.port + "/updated')");
    if (token) {
      await run("(() => {const el=q('#mcp-auth');el.value='Bearer';el.dispatchEvent(new Event('change',{bubbles:true}));})()");
      await check('MCP credential entry', "q('#mcp-secret')");
      await run("input('#mcp-secret', '" + token + "')");
    }
    await click('#connect-mcp');
    await check('edited MCP stays disabled', "!q('#mcp-url') && q('[data-extension=mcp] [role=switch][aria-checked=false]:enabled')");
    const updated = (await run<import('../src/protocol.js').ExtensionInfo[]>('window.harness.extensions()')).filter(e => e.kind === 'mcp');
    assert.equal(updated.length, 1);
    assert.equal(updated[0].id, originalService.id);
    assert.ok(updated[0].description.endsWith('/updated'));
    if (token) {
      assert.ok(!JSON.stringify(updated).includes(token));
      assert.ok(!readFileSync(resolve(directory, 'extensions.json'), 'utf8').includes(token));
    }
    await click('[data-extension=mcp] [role=switch]');
    await registered('mcp_local_echo');
    await capture('desktop-extensions.png');
    await click('#nav-home');
    await send('验证已装插件');
    await reply(4);
    assert.equal((await state()).messages.at(-2)?.text, 'version-1');
    const verifyAppIcon = (parent: string) => check('MCP icon in ' + parent, `
      [...document.querySelectorAll('${parent} [data-app-icon="${originalService.id}"] img')].some(image =>
        image.checkVisibility() && image.naturalWidth === 16 && image.getAttribute('src') === '${icon}')
    `);
    await verifyAppIcon('[data-panel-app=local]');
    await click('[data-panel-app=local]');
    await verifyAppIcon('[data-panel-tab=app][aria-selected=true]');
    await check('MCP action', "q('[data-app-tool=mcp_local_echo]:enabled')");
    await verifyMcpUi({ run, click, check, capture, assets });
    assert.equal(calls, 1);
    calls = 0;
    await check('MCP tools restored', "q('[data-app-tool=mcp_local_echo]:enabled')");
    await click('[data-app-tool=mcp_local_echo]');
    await check('MCP draft only', "q('#prompt').value.includes('mcp_local_echo')");
    assert.equal(calls, 0);
    await click('#panel-close');
    await send('调用外部服务');
    await check('remote approval', "q('#allow-once:enabled') && q('#approval-content').textContent.includes('sample')");
    assert.equal(calls, 0);
    await click('#allow-once');
    await reply(5);
    assert.equal(calls, 1);
    assert.ok((await state()).messages.at(-2)?.text.includes('echo-sample'));
    await verifyMcpMessage({ click, check });
    assert.ok(!(await state()).registeredTools?.includes('mcp_local_spreadsheet_file'));
    writeFileSync(resolve(directory, 'workspace', '文件应用.xlsx'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));
    writeFileSync(resolve(directory, 'workspace', '多个处理器.csv'), 'a,b\n1,2');
    await verifyMcpFile({ run, click, check }, verifyAppIcon);
    assert.equal(calls, 1);
    await click('#nav-plugins');
    const folder = resolve(directory, 'plugin-package');
    mkdirSync(folder, { recursive: true });
    writeFileSync(resolve(folder, 'package.json'), '{"name":"local-directory","main":"index.mjs"}');
    writeFileSync(resolve(folder, 'index.mjs'), "export { apply, inject } from './tool.mjs';");
    writeFileSync(resolve(folder, 'tool.mjs'), readFileSync(resolve(directory, 'sample.mjs'), 'utf8')
      .replace('local_sample', 'local_bundle'));
    await check('plugin directory import ready after switching workspaces', "q('#import-plugin-dir:enabled')");
    await click('#import-plugin-dir');
    await registered('local_bundle');
    const skill = resolve(directory, 'skill-package');
    mkdirSync(skill, { recursive: true });
    writeFileSync(resolve(skill, 'SKILL.md'), '---\nname: with-files\n---\nRead example.txt');
    writeFileSync(resolve(skill, 'example.txt'), 'Bundled example');
    await click('#plugin-tab-skill');
    await check('skill package controls', "q('#import-skill-dir:enabled')");
    await click('#import-skill-dir');
    await check('skill directory installed', "q('#import-skill-dir:enabled') && Array.from(document.querySelectorAll('[data-extension=skill] strong')).some(el=>el.textContent === 'with-files')");
    await click('#plugin-tab-mcp');
    await check('remove MCP', "q('.edit-mcp')");
    await click('.edit-mcp');
    await run("(() => {const confirm=window.confirm;window.confirm=()=>true;try{q('.remove-extension').click();}finally{window.confirm=confirm;}})()");
    await check('remove MCP disconnects tools', "!q('[data-extension=mcp]') && (await window.harness.state()).status === 'ready'");
    for (const item of await run<Array<{id:string}>>('window.harness.extensions()')) {
      await run("window.harness.install({type:'remove',id:'" + item.id + "'})");
      await check('reconnect after removal', "q('#prompt:enabled') && (await window.harness.state()).status === 'ready'");
    }
    assert.deepEqual((await state()).registeredTools?.toSorted(), ['create_diagram', 'read_diagram', 'update_diagram']);
    await click('#nav-home');
    await check('chat menu available', "q('.session-item [aria-current=page]')");
    await click(manage);
    await check('export action', "q('#export-chat')");
    await click('#export-chat');
    const exported = resolve(directory, 'conversation.md');
    for (let i = 0; i < 100; i++) {
      if (existsSync(exported) && readFileSync(exported, 'utf8').includes('调用外部服务')) break;
      await delay(100);
    }
    assert.match(readFileSync(exported, 'utf8'), /调用外部服务/);
    assert.doesNotMatch(readFileSync(exported, 'utf8'), /询问报告类型/);
    await click(manage);
    await click('#duplicate-chat');
    await check('duplicate opens', "q('#prompt:enabled') && (await window.harness.state()).sessionId !== " + JSON.stringify(selected));
    const copy = await state();
    assert.equal(copy.messages.filter(m => m.role === 'user').length, 5);
    const profiles = resolve(directory, 'profiles');
    const cursor = readdirSync(profiles).map(name => resolve(profiles, name, 'active.json'))
      .find(file => existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).sessionId === copy.sessionId);
    assert.ok(cursor);
    mkdirSync(cursor + '.tmp');
    try {
      const id = JSON.stringify(copy.sessionId);
      assert.equal(await run(`window.harness.manage(${id}, ${id}, {type:'delete'}).then(() => false, () => true)`), true);
      const retained = await state();
      assert.equal(retained.sessionId, copy.sessionId);
      assert.equal(retained.status, 'ready');
      assert.deepEqual(retained.deletedSessions, copy.deletedSessions);
    } finally {
      rmdirSync(cursor + '.tmp');
    }
    await click(manage);
    await check('batch action', "q('#batch-select')");
    await click('#batch-select');
    await check('batch controls', "q('.batch-tools button:enabled')");
    await run("(() => {const old=window.confirm;try{window.confirm=()=>true;q('.batch-tools button').click()}finally{window.confirm=old}})()");
    await check('batch moved to trash', "q('#prompt:enabled') && q('.chat-trash button')");
    assert.ok((await state()).deletedSessions?.some(row => row.id === copy.sessionId));
    assert.equal(calls, 1);
    console.info('[DesktopVerify] Passed chat management, skill import, plugin toggling and MCP approval');
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
