import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';

import { ModelProfile } from '../src/main/profile.js';
import type { ModelInfo } from '../src/protocol.js';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
  restart(): Promise<void>;
  directory: string;
}

export async function verifyModels({ run, click, check, capture, restart, directory }: Controls) {
  const initial = await run<ModelInfo>('window.harness.modelInfo()');
  const previous = await run<Snapshot>('window.harness.state()');
  assert.ok(initial.activeId && !initial.workspace);
  const key = randomUUID();
  const header = randomUUID();
  const text = '<b>订单文本 7381</b>';
  const files = resolve(directory, 'attachments');
  mkdirSync(files);
  writeFileSync(resolve(files, '1-清单.md'), text);
  copyFileSync(resolve(__dirname, '../resources/icons/logo.png'), resolve(files, '2-image.png'));
  writeFileSync(resolve(files, '3-remove.txt'), 'discarded-content');

  let sent = false;
  let probes = 0;
  let requests = 0;
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      if (req.headers.authorization !== 'Bearer ' + key || req.headers['x-test-model-account'] !== header) return res.writeHead(401).end();
      return res.end(JSON.stringify({ data: [{ id: 'local-vision' }, { id: 'local-vision' }] }));
    }
    if (req.url === '/changed/models') return res.writeHead(req.headers.authorization || req.headers['x-test-model-account'] ? 500 : 401).end();
    requests++;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const parts = body.messages.at(-1)?.content;
    if (parts === 'Reply OK.' && body.messages.length === 1 && req.headers.authorization === 'Bearer ' + key) probes++;
    sent = body.model === 'local-vision' && req.headers.authorization === 'Bearer ' + key &&
      req.headers['x-test-model-account'] === header &&
      JSON.stringify(body.messages[0]).includes('settings-verification') &&
      Array.isArray(parts) && parts.some(part => part.text?.includes(text)) &&
      parts.some(part => part.text?.includes('拖放的文本附件')) &&
      parts.filter(part => part.image_url?.url?.startsWith('data:image/')).length === 2 &&
      !JSON.stringify(parts).includes('discarded-content') && !JSON.stringify(parts).includes(directory);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({
      id: 'receipt', object: 'chat.completion.chunk', model: body.model, created: Math.floor(Date.now() / 1000),
      choices: [{ index: 0, delta: { role: 'assistant', content: '附件已收到' }, finish_reason: 'stop' }],
    }) + '\n\ndata: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const picker = async () => {
    await check('composer model picker ready', "q('#composer-model-picker:enabled')");
    await click('#composer-model-picker');
    await check('composer model picker opens above the trigger', `
      q('#composer-model-picker[aria-expanded=true]') && q('.composer-model-menu')?.checkVisibility() &&
      q('.composer-model-menu').getBoundingClientRect().bottom <= q('#composer-model-picker').getBoundingClientRect().top
    `);
  };
  const open = async () => {
    await click('#nav-settings');
    await check('language model settings available', "q('#settings-model')?.checkVisibility()");
    await click('#settings-model');
    await check('model provider list', "q('[data-provider-id]:enabled') && q('#model-url')?.checkVisibility()");
  };
  const selectProvider = async (id: string) => {
    const info = await run<ModelInfo>('window.harness.modelInfo()');
    const provider = info.providers.find(item => item.models.some(row => row.id === id));
    assert.ok(provider);
    await click(`[data-provider-id="${provider.id}"]`);
    await check('provider selection', `q('#model-url').value === ${JSON.stringify(provider.baseURL)}`);
  };
  const selectModel = async (id: string) => {
    await click(`[data-model-id="${id}"]`);
    await check('next model selection', `q('[data-model-id="${id}"][aria-pressed=true]')`);
  };
  try {
    await open();
    await click('#new-model');
    await check('blank model form', "!q('#model-url').value && !q('#model-key').value");
    await run("input('#model-url', 'https://model.example/v1')");
    await check('remote provider needs credentials before detection', "q('#fetch-models:disabled')");
    await run(`input('#model-url', 'http://127.0.0.1:${address.port}/v1')`);
    await run(`input('#model-key', ${JSON.stringify(key)})`);
    await click('.language-headers-button');
    await check('custom header dialog', "q('.language-model-header-add:enabled')");
    await click('.language-model-header-add');
    await run("input('.language-model-header-row input:first-child', 'X-Test-Model-Account')");
    await run(`input('.language-model-header-row input:nth-child(2)', ${JSON.stringify(header)})`);
    await click('.language-model-headers-modal .language-model-modal-primary');
    await check('custom headers drafted', "!q('.language-model-headers-modal') && q('#fetch-models:enabled')");
    await click('#fetch-models');
    await check('discover model', "q('[data-model-id]')?.textContent.includes('local-vision') && q('#test-model:enabled')");
    await click('#test-model');
    await check('probe completed', "Array.from(document.querySelectorAll('dialog[open]')).at(-1)?.querySelector('li.language-model-test-success')");
    await run("Array.from(document.querySelectorAll('dialog[open]')).at(-1).dispatchEvent(new Event('cancel', {cancelable: true}))");
    const visionId = await run<string>("q('[data-model-id]').dataset.modelId");
    await selectModel(visionId);
    await capture('desktop-settings-model.png');
    assert.equal(probes, 1);
    await click('#settings-runtime');
    await run("input('#request-timeout', '1')");
    await click('#settings-model');
    await click('#save-model');
    await check('invalid field visible', "q('#request-timeout:invalid')?.checkVisibility()");
    await run("input('#context-window', '65536')");
    await run("input('#request-timeout', '120')");
    await run("input('#instructions', 'settings-verification')");
    await check('workspace access is available in runtime settings', "q('#workspace-access:enabled')?.checkVisibility()");
    await run("(q('#workspace-access').value = 'read', q('#workspace-access').dispatchEvent(new Event('change', { bubbles: true })))");
    await click('#settings-model');
    await check('model draft preserved', "q('#model-key').value.length > 0 && q('#save-model:enabled')");
    await click('#save-model');
    await check('connect second model', "!q('#model-settings') && q('#composer-add:enabled') && !root");
    const active = await run<ModelInfo>('window.harness.modelInfo()');
    assert.ok(active.activeId && active.hasKey && active.profiles.length === initial.profiles.length + 1);
    assert.equal(active.workspace, undefined, 'A model switch must respect an explicit workspace disconnect');
    const modelOption = (id: string) => '[data-composer-model="' + id + '"]';
    const option = (id: string) => 'q(' + JSON.stringify(modelOption(id)) + ')';
    await picker();
    await check('only model choices appear in provider groups with the active row checked', `
      q('.composer-model-menu [role=group]') &&
      document.querySelectorAll('.composer-model-menu [role=group]').length === 2 &&
      !q('.composer-model-menu button:not([role=menuitemradio])') &&
      ${option(active.activeId)}?.getAttribute('aria-checked') === 'true' &&
      ${option(initial.activeId)}?.getAttribute('aria-checked') === 'false'
    `);
    await capture('desktop-composer-model-menu.png');
    await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    await check('Escape closes the model menu and restores focus', "!q('.composer-model-menu') && document.activeElement === q('#composer-model-picker')");
    await picker();
    await click(modelOption(initial.activeId));
    await check('switch to original model and conversation', `
      !q('.composer-model-menu') && q('#prompt:enabled') &&
      (await window.harness.modelInfo()).activeId === ${JSON.stringify(initial.activeId)} &&
      (await window.harness.state()).sessionId === ${JSON.stringify(previous.sessionId)}
    `);
    await picker();
    await click(modelOption(active.activeId));
    await check('activate the second model from the composer', `
      !q('.composer-model-menu') && q('#composer-add:enabled') &&
      (await window.harness.modelInfo()).activeId === ${JSON.stringify(active.activeId)} &&
      q('#composer-model-picker').textContent.includes('local-vision')
    `);
    assert.equal(active.execution?.contextWindow, 65536);
    await check('new model context uses its configured capacity without previous-model usage',
      "q('#composer-context-usage:not([data-context-used]):not([data-context-estimated])')?.dataset.contextLimit === '65536'");
    assert.equal(active.execution?.timeoutSeconds, 120);
    assert.equal(active.execution?.workspaceAccess, 'read');
    const probe = await run<{error: string}>(`window.harness.modelProbe({ action: 'list', id: ${JSON.stringify(active.activeId)},
      baseURL: 'http://127.0.0.1:${address.port}/changed', model: 'local-vision' })`);
    assert.equal(probe.error, 'auth');
    assert.ok(active.providers.some(item => item.headerNames.includes('x-test-model-account')));
    for (const secret of [key, header]) {
      assert.ok(!JSON.stringify(active).includes(secret) && !readFileSync(resolve(directory, 'model.json'), 'utf8').includes(secret));
    }
    const restarted = new ModelProfile(directory, {}, active.defaultWorkspace);
    assert.equal(restarted.info().workspace, initial.defaultWorkspace, 'A new application starts in its default workspace');
    restarted.selectFolder(undefined);
    const { recentWorkspaces, ...activeProfile } = active;
    assert.deepEqual(recentWorkspaces, initial.recentWorkspaces);
    assert.deepEqual(JSON.parse(JSON.stringify(restarted.info())), JSON.parse(JSON.stringify(activeProfile)));
    const isolated = resolve(directory, 'unavailable-credential');
    mkdirSync(isolated);
    const broken = JSON.parse(readFileSync(resolve(directory, 'model.json'), 'utf8'));
    broken.providers.find((item: { models: Array<{ id: string }> }) => item.models.some(row => row.id === active.activeId)).encryptedKey = Buffer.from('invalid').toString('base64');
    writeFileSync(resolve(isolated, 'model.json'), JSON.stringify(broken));
    const repair = new ModelProfile(isolated, {});
    assert.equal(repair.info().model, '');
    assert.equal(repair.info().profiles.length, active.profiles.length);
    await repair.save({ type: 'activate', id: initial.activeId });
    assert.equal(new ModelProfile(isolated, {}).info().activeId, initial.activeId);
    assert.ok(await run<boolean>("window.harness.send('', (await window.harness.state()).sessionId, ['unissued-token']).then(() => false, () => true)"));
    await click('#composer-add');
    await check('plus menu exposes the attachment picker', "q('.composer-add-menu #attach-files:enabled')");
    await click('#attach-files');
    await check('selected image and files', "q('[data-attachments=draft] img')?.naturalWidth && q('[data-remove=\"2\"]:enabled')");
    await click('[data-preview="0"]');
    await check('plain text attachment', `q('.attachment-preview pre')?.textContent === ${JSON.stringify(text)} && !q('.attachment-preview b')`);
    await click('.attachment-preview button');
    await click('[data-remove="2"]');
    await check('remove file', "!q('[data-remove=\"2\"]') && q('#send button:enabled')");
    await assert.rejects(run("window.harness.importAttachments((await window.harness.state()).sessionId, [{name:'../fake.png',bytes:new ArrayBuffer(16)}])"));
    await run(`(() => {
      const files = new DataTransfer();
      files.items.add(new File(['拖放的文本附件'], 'drop.txt', {type:'text/plain'}));
      q('#prompt').dispatchEvent(new DragEvent('drop', { bubbles:true, cancelable:true, dataTransfer:files }));
    })()`);
    await check('dropped attachment', "q('[data-attachments=draft]')?.textContent.includes('drop.txt')");
    const clipboardImage = readFileSync(resolve(files, '2-image.png')).toString('base64');
    await run(`(() => {
      const data = Uint8Array.from(atob(${JSON.stringify(clipboardImage)}), char => char.charCodeAt(0));
      const files = new DataTransfer();
      files.items.add(new File([data], 'clipboard.png', {type:'image/png'}));
      q('#prompt').dispatchEvent(new ClipboardEvent('paste', { bubbles:true, cancelable:true, clipboardData:files }));
    })()`);
    await check('clipboard image attached', "q('[data-attachments=draft]')?.textContent.includes('clipboard.png') && q('#send button:enabled')");
    await click('#send button');
    await check('attachment completion', "q('#prompt:enabled') && chat('[data-attachments=history]') && " +
      "!q('[data-attachments=draft]') && (await window.harness.state()).outcome === 'completed'");
    assert.ok(sent);
    await restart();
    await check('restored attachments', "(await window.harness.state()).status === 'ready' && chat('[data-preview=\"1\"]')");
    await click('[data-attachments=history] [data-preview="1"]');
    await check('restored image preview', "q('.attachment-preview img')?.naturalWidth");
    await click('.attachment-preview button');
    await open();
    await selectProvider(initial.activeId);
    await selectModel(initial.activeId);
    await click('#save-model');
    await check('return to first model', `!q('#model-settings') && q('#prompt:enabled') &&
      (await window.harness.state()).sessionId === ${JSON.stringify(previous.sessionId)}`);
    await open();
    await selectProvider(active.activeId);
    await click('#remove-model');
    await check('delete confirmation', "q('#confirm-remove-model:enabled')");
    await click('#confirm-remove-model');
    await click('#save-model');
    await check('configuration removed', "!q('#model-settings') && q('#prompt:enabled')");
    const retained = await run<ModelInfo>('window.harness.modelInfo()');
    assert.deepEqual(retained, initial);
    assert.equal(requests, 2);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
