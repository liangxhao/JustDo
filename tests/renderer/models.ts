import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';

import { ModelProfile } from '../../src/main/providers/profile.js';
import { dataPaths } from '../../src/main/storage/data-paths.js';
import { loadRuntimeSettings } from '../../src/main/ipc/cowork/runtime-settings.js';
import type { ModelInfo } from '../../src/shared/protocol.js';
import { runtimeSettingsDefaults, type RuntimeSettings } from '../../src/shared/agents/runtime-settings.js';
import { sessionTitleRequestContent } from './session-titles.js';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
  restart(): Promise<void>;
  directory: string;
}

export async function verifyModels({ run, click, check, capture, restart, directory }: Controls) {
  const { settings } = dataPaths(directory);
  const countModels = (info: ModelInfo) => info.providers.reduce((count, provider) => count + provider.models.length, 0);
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
  let outputLimit: number | undefined;
  let outputLimitAfterReset: number | null | undefined;
  let stalled = false;
  let probes = 0;
  let requests = 0;
  const titleRoutes: { model: string; authorized: boolean }[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      if (req.headers.authorization !== 'Bearer ' + key || req.headers['x-test-model-account'] !== header) return res.writeHead(401).end();
      return res.end(JSON.stringify({ data: [{ id: 'local-vision' }, { id: 'local-vision' }] }));
    }
    if (req.url === '/changed/models') return res.writeHead(req.headers.authorization || req.headers['x-test-model-account'] ? 500 : 401).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (sessionTitleRequestContent(body.messages) !== undefined) {
      titleRoutes.push({ model: body.model, authorized: req.headers.authorization === 'Bearer ' + key &&
        req.headers['x-test-model-account'] === header });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: ' + JSON.stringify({
        id: 'title', object: 'chat.completion.chunk', model: body.model,
        choices: [{ index: 0, delta: { role: 'assistant', content: '附件会话' }, finish_reason: 'stop' }],
      }) + '\n\ndata: [DONE]\n\n');
      return;
    }
    requests++;
    const parts = body.messages.at(-1)?.content;
    if (parts === 'Reply OK.' && body.messages.length === 1 && req.headers.authorization === 'Bearer ' + key) probes++;
    if (body.messages.at(-1)?.role === 'user' && JSON.stringify(parts)?.includes('stall-runtime-test')) {
      stalled = true;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      return;
    }
    if (body.messages.at(-1)?.role === 'user' && JSON.stringify(parts)?.includes('reset-output-test'))
      outputLimitAfterReset = body.max_completion_tokens ?? body.max_tokens ?? null;
    sent = body.model === 'local-vision' && req.headers.authorization === 'Bearer ' + key &&
      req.headers['x-test-model-account'] === header &&
      Array.isArray(parts) && parts.some(part => part.text?.includes(text)) &&
      parts.some(part => part.text?.includes('拖放的文本附件')) &&
      parts.filter(part => part.image_url?.url?.startsWith('data:image/')).length === 2 &&
      !JSON.stringify(parts).includes('discarded-content') && !JSON.stringify(parts).includes(directory);
    if (sent) outputLimit = body.max_completion_tokens ?? body.max_tokens;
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
    await check('runtime loads independently of the model draft', "q('#stream-idle-timeout:enabled') && !q('#save-model')");
    const modelFile = resolve(settings, 'model.json');
    const savedCatalog = readFileSync(modelFile, 'utf8');
    const getRuntime = () => run<RuntimeSettings>('window.harness.runtimeSettings()');
    const defaults = await getRuntime();
    const runtime = { ...defaults, streamIdleSeconds: 120, maxOutputTokens: 768, maxParallelToolCalls: 2, workspaceCommandTimeoutSeconds: 15 };
    await run("input('#max-parallel-tools', '0')");
    await click('#save-runtime-settings');
    await check('invalid runtime input stays in the form', "q('#max-parallel-tools:invalid')?.checkVisibility()");
    assert.deepEqual(await getRuntime(), defaults);
    await assert.rejects(run(`window.harness.runtimeSettings(${JSON.stringify({ ...runtime, maxOutputTokens: 0 })})`));
    await click('#cancel-runtime-settings');
    await check('cancel restores the saved runtime values', "q('#max-parallel-tools:valid')?.value === '10'");
    await run("input('#stream-idle-timeout', '120')");
    await run("input('#max-output-tokens', '768')");
    await run("input('#max-parallel-tools', '2')");
    await run("input('#workspace-command-timeout', '15')");
    await click('#save-runtime-settings');
    await check('runtime settings saved independently', `q('#runtime-settings [role=status]')?.textContent.includes('已保存') &&
      (await window.harness.state()).status === 'ready' && (await window.harness.state()).sessionId === ${JSON.stringify(previous.sessionId)}`);
    assert.deepEqual(await getRuntime(), runtime);
    assert.deepEqual((await loadRuntimeSettings(settings)).current(), runtime);
    assert.equal(readFileSync(modelFile, 'utf8'), savedCatalog);
    await click('#settings-model');
    await check('model draft preserved', "q('#model-key').value.length > 0 && q('#save-model:enabled')");
    await click('#save-model');
    await check('connect second model', "!q('#model-settings') && q('#composer-add:enabled') && !root");
    const active = await run<ModelInfo>('window.harness.modelInfo()');
    assert.ok(active.activeId && active.hasKey && countModels(active) === countModels(initial) + 1);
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
    await check('new model context has no previous-model usage',
      "q('#composer-context-usage:not([data-context-used])[data-context-estimated]')?.dataset.contextLimit");
    assert.deepEqual(await getRuntime(), runtime);
    const probe = await run<{error: string}>(`window.harness.modelProbe({ action: 'list', id: ${JSON.stringify(active.activeId)},
      baseURL: 'http://127.0.0.1:${address.port}/changed', model: 'local-vision' })`);
    assert.equal(probe.error, 'auth');
    assert.ok(active.providers.some(item => item.headerNames.includes('x-test-model-account')));
    for (const secret of [key, header]) {
      assert.ok(!JSON.stringify(active).includes(secret) && !readFileSync(resolve(settings, 'model.json'), 'utf8').includes(secret));
    }
    const restarted = new ModelProfile(settings, {}, active.defaultWorkspace);
    assert.equal(restarted.info().workspace, initial.defaultWorkspace, 'A new application starts in its default workspace');
    restarted.selectFolder(undefined);
    const { recentWorkspaces, ...activeProfile } = active;
    assert.deepEqual(recentWorkspaces, initial.recentWorkspaces);
    assert.deepEqual(JSON.parse(JSON.stringify(restarted.info())), JSON.parse(JSON.stringify(activeProfile)));
    const isolated = resolve(directory, 'unavailable-credential');
    mkdirSync(isolated);
    const broken = JSON.parse(readFileSync(resolve(settings, 'model.json'), 'utf8'));
    broken.providers.find((item: { models: Array<{ id: string }> }) => item.models.some(row => row.id === active.activeId)).encryptedKey = Buffer.from('invalid').toString('base64');
    writeFileSync(resolve(isolated, 'model.json'), JSON.stringify(broken));
    const repair = new ModelProfile(isolated, {});
    assert.equal(repair.info().model, '');
    assert.equal(countModels(repair.info()), countModels(active));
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
      "!q('[data-attachments=draft]') && (await window.harness.state()).outcome === 'completed'", 30000);
    assert.ok(sent);
    assert.equal(outputLimit, runtime.maxOutputTokens);
    const fastTimeout = { ...runtime, streamIdleSeconds: 1 };
    await run(`window.harness.runtimeSettings(${JSON.stringify(fastTimeout)})`);
    await check('session available with new stream idle timeout', "q('#prompt:enabled') && chat('[data-attachments=history]')");
    await run("input('#prompt', 'stall-runtime-test')");
    await click('#send button');
    await check('stream idle timeout settles the run as a connection failure', `q('#prompt:enabled') &&
      (await window.harness.state()).outcome === 'error' && (await window.harness.state()).failure === 'connection'`, 7000);
    assert.ok(stalled);
    await restart();
    assert.deepEqual(await getRuntime(), fastTimeout);
    await check('restored attachments', "(await window.harness.state()).status === 'ready' && chat('[data-preview=\"1\"]')");
    await click('[data-attachments=history] [data-preview="1"]');
    await check('restored image preview', "q('.attachment-preview img')?.naturalWidth");
    await click('.attachment-preview button');
    await click('#nav-settings');
    await click('#settings-runtime');
    await check('saved runtime settings after restart and model switch',
      "q('#max-output-tokens:enabled')?.value === '768' && q('#workspace-command-timeout:enabled')?.value === '15'");
    await click('.runtime-settings-footer .runtime-defaults');
    await click('#save-runtime-settings');
    await check('restored runtime defaults', `q('#max-output-tokens:enabled')?.value === '' &&
      (await window.harness.runtimeSettings()).streamIdleSeconds === ${runtimeSettingsDefaults.streamIdleSeconds} &&
      (await window.harness.state()).status === 'ready'`);
    assert.deepEqual(await getRuntime(), defaults);
    await click('#close-settings');
    await run("input('#prompt', 'reset-output-test')");
    await click('#send button');
    await check('existing conversation can send after restoring defaults', `q('#prompt:enabled') &&
      (await window.harness.state()).messages.at(-2)?.text === 'reset-output-test' &&
      (await window.harness.state()).outcome === 'completed'`);
    assert.ok(outputLimitAfterReset === null || (typeof outputLimitAfterReset === 'number' && outputLimitAfterReset > runtime.maxOutputTokens));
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
    assert.equal(requests, 4);
    assert.deepEqual(titleRoutes, [{ model: 'local-vision', authorized: true }]);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
