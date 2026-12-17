import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, ftruncateSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';

import { ModelProfile } from '../../src/main/providers/profile.js';
import { dataPaths } from '../../src/main/storage/data-paths.js';
import { loadRuntimeSettings } from '../../src/main/ipc/cowork/runtime-settings.js';
import type { ModelInfo } from '../../src/shared/protocol.js';
import { runtimeSettingsDefaults, type RuntimeSettings } from '../../src/shared/agents/runtime-settings.js';
import { importLanguageModelTransfer, serializeLanguageModelTransfer } from '../../src/shared/providers/language-model-transfer.js';
import { listenOnFetchPort } from '../tooling/loopback.js';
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
  const tailMarker = 'large-file-tail-marker';
  const largeSize = 1024 ** 3;
  const largeName = '4-large.log';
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
  let textOnlyReferences = false;
  let textOnlyReadTail = false;
  let changedDraftReference = false;
  const titleRoutes: { model: string; authorized: boolean }[] = [];
  const textOf = (parts: unknown) => typeof parts === 'string' ? parts :
    Array.isArray(parts) ? parts.map(part => part.text ?? '').join('\n') : '';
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
    const latest = body.messages.findLast((item: { role: string; content: unknown }) => item.role === 'tool' ||
      (item.role === 'user' && !textOf(item.content).startsWith('<system-reminder>')));
    const parts = latest?.content;
    const promptText = textOf(parts);
    if (parts === 'Reply OK.' && body.messages.length === 1 && req.headers.authorization === 'Bearer ' + key) probes++;
    if (latest?.role === 'user' && promptText.includes('stall-runtime-test')) {
      stalled = true;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      return;
    }
    if (latest?.role === 'user' && promptText.includes('reset-output-test'))
      outputLimitAfterReset = body.max_completion_tokens ?? body.max_tokens ?? null;
    if (latest?.role === 'user' && promptText.includes('retained-vision-draft'))
      changedDraftReference = promptText.includes('Attached local file "2-image.png"') &&
        !JSON.stringify(body.messages).includes('data:image/');
    if (latest?.role === 'user' && promptText.includes('inspect-large-original')) {
      const reference = promptText.match(/Attached local file "4-large\.log"[^\r\n]* attachment_id ("[^"]+")/u);
      textOnlyReferences = !!reference && promptText.includes('Attached local file "2-image.png"') &&
        !JSON.stringify(body.messages).includes('data:image/') && !promptText.includes(tailMarker) &&
        req.headers.authorization === 'Bearer ' + key && req.headers['x-test-model-account'] === header;
      if (reference) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({
          id: 'read-large', object: 'chat.completion.chunk', model: body.model,
          choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{
            index: 0, id: 'read_original', type: 'function', function: { name: 'read_attachment',
              arguments: JSON.stringify({ attachment_id: JSON.parse(reference[1]),
                byte_offset: largeSize - Buffer.byteLength(tailMarker), byte_length: Buffer.byteLength(tailMarker) }) },
          }] }, finish_reason: 'tool_calls' }],
        }) + '\n\ndata: [DONE]\n\n');
        return;
      }
    }
    if (latest?.role === 'tool' && latest.tool_call_id === 'read_original')
      textOnlyReadTail = promptText.includes(tailMarker) && !JSON.stringify(body.messages).includes('data:image/');
    sent = body.model === 'local-vision' && req.headers.authorization === 'Bearer ' + key &&
      req.headers['x-test-model-account'] === header &&
      Array.isArray(parts) && promptText.includes('Attached local file "1-清单.md"') && !promptText.includes(text) &&
      parts.some(part => part.text?.includes('拖放的文本附件')) &&
      parts.filter(part => part.image_url?.url?.startsWith('data:image/')).length === 2 &&
      !promptText.includes('discarded-content') && !promptText.includes('3-remove.txt');
    if (sent) outputLimit = body.max_completion_tokens ?? body.max_tokens;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({
      id: 'receipt', object: 'chat.completion.chunk', model: body.model, created: Math.floor(Date.now() / 1000),
      choices: [{ index: 0, delta: { role: 'assistant', content: '附件已收到' }, finish_reason: 'stop' }],
    }) + '\n\ndata: [DONE]\n\n');
  });
  const address = await listenOnFetchPort(server, '/v1/models');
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
    await click('button[aria-label="编辑模型 · local-vision"]');
    await check('detected models default to text input', "q('#model-image-input:not(:checked)')");
    await click('#model-image-input');
    await check('image input can be enabled on the specific model', "q('#model-image-input:checked')");
    await click('#confirm-model-entry');
    await check('image capability is saved to the model draft', "!q('#model-image-input')");
    await selectModel(visionId);
    await capture('desktop-settings-model.png');
    assert.equal(probes, 1);
    await click('#settings-runtime');
    await check('runtime loads independently of the model draft', "q('#stream-idle-timeout:enabled') && !q('#save-model')");
    const modelFile = resolve(settings, 'model.json');
    const savedCatalog = readFileSync(modelFile, 'utf8');
    const getRuntime = () => run<RuntimeSettings>('window.harness.runtimeSettings()');
    const defaults = await getRuntime();
    const runtime = { ...defaults, streamIdleSeconds: 120, maxOutputTokens: 768, maxParallelToolCalls: 2,
      maxActiveSubagents: 3, subagentMaxDepth: 2, workspaceCommandTimeoutSeconds: 15, workspaceCommandOutputBytes: 4096 };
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
    await run("input('#max-active-subagents', '3')");
    await run("input('#subagent-max-depth', '2')");
    await run("input('#workspace-command-timeout', '15')");
    await run("input('#workspace-command-output', '4096')");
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
    assert.equal(active.execution?.imageInput, true);
    assert.equal(active.providers.flatMap(provider => provider.models)
      .find(model => model.id === active.activeId)?.execution?.imageInput, true);
    const transferred = importLanguageModelTransfer(serializeLanguageModelTransfer(active.providers), []);
    assert.equal(transferred.flatMap(provider => provider.models)
      .find(model => model.model === active.model)?.execution?.imageInput, true);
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
    const unconfiguredEnv = new ModelProfile(settings, { HARNESS_IMAGE_INPUT: '1' }, active.defaultWorkspace);
    assert.deepEqual(unconfiguredEnv.info(), restarted.info());
    const configuredEnv = new ModelProfile(settings, {
      HARNESS_BASE_URL: 'http://127.0.0.1:10001/v1', HARNESS_MODEL: 'custom-model', HARNESS_IMAGE_INPUT: '1',
    });
    assert.equal(configuredEnv.info().execution?.imageInput, true);
    assert.equal(restarted.info().workspace, initial.defaultWorkspace, 'A new application starts in its default workspace');
    restarted.selectFolder(undefined);
    const { recentWorkspaces, ...activeProfile } = active;
    assert.deepEqual(recentWorkspaces, initial.recentWorkspaces);
    assert.deepEqual(JSON.parse(JSON.stringify(restarted.info())), JSON.parse(JSON.stringify(activeProfile)));
    const isolated = resolve(directory, 'unavailable-credential');
    mkdirSync(isolated);
    const broken = JSON.parse(readFileSync(resolve(settings, 'model.json'), 'utf8'));
    const provider = broken.providers.find((item: { models: Array<{ id: string }> }) => item.models.some(row => row.id === active.activeId));
    const childId = randomUUID();
    provider.models.push({ id: childId, name: 'Local child model', model: 'local-child', enabled: true,
      execution: { contextWindow: 4096, imageInput: true } });
    writeFileSync(resolve(isolated, 'model.json'), JSON.stringify(broken));
    const routing = new ModelProfile(isolated, {});
    assert.equal(routing.launch(directory, childId)?.env.HARNESS_SUBAGENT_MODEL,
      JSON.stringify({ model: 'local-child', contextWindow: 4096, imageInput: true }));
    assert.equal(routing.launch(directory, initial.activeId)?.env.HARNESS_SUBAGENT_MODEL, undefined);
    provider.models.pop();
    provider.encryptedKey = Buffer.from('invalid').toString('base64');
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
    await assert.rejects(run(`window.harness.importAttachments((await window.harness.state()).sessionId,
      [{path:${JSON.stringify(resolve(files, '3-remove.txt'))}}])`));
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
    const sourceCard = '.chat-message-bubble [data-attachments=history] .chat-file-card[data-preview="0"]';
    await check('submitted original file uses the shared message card', `
      chat('${sourceCard} .chat-file-name')?.textContent === '1-清单.md' &&
      chat('${sourceCard} [data-file-icon-kind=markdown]') &&
      chat('${sourceCard} .chat-file-open')
    `);
    await click(sourceCard);
    await check('submitted file card opens the original text', `q('.attachment-preview[open] pre')?.textContent === ${JSON.stringify(text)}`);
    await click('.attachment-preview[open] button');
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
    const visionSession = await run<string>('(await window.harness.state()).sessionId');
    await click('#composer-add');
    await click('#attach-files');
    await check('vision draft initially has an inline image', "q('[data-attachments=draft] img')?.naturalWidth && q('[data-remove=\"2\"]:enabled')");
    await click('[data-remove="2"]');
    await check('remove third vision draft attachment', "!q('[data-remove=\"2\"]')");
    await click('[data-remove="0"]');
    await check('only the original image remains in the vision draft',
      "q('[data-attachments=draft] img')?.naturalWidth && !q('[data-remove=\"1\"]')");
    const largeFile = openSync(resolve(files, largeName), 'w');
    try {
      ftruncateSync(largeFile, largeSize);
      writeSync(largeFile, tailMarker, largeSize - Buffer.byteLength(tailMarker), 'utf8');
    } finally { closeSync(largeFile); }
    await open();
    await selectProvider(active.activeId);
    await click(`.language-catalog-row:has([data-model-id="${active.activeId}"]) button[title="编辑模型"]`);
    await click('#model-image-input');
    await click('#confirm-model-entry');
    await click('#save-model');
    await check('turning vision off preserves the selected model and the workspace choice', `
      !q('#model-settings') && q('#composer-add:enabled') &&
      (await window.harness.modelInfo()).activeId === ${JSON.stringify(active.activeId)} &&
      !(await window.harness.modelInfo()).execution?.imageInput && !(await window.harness.modelInfo()).workspace &&
      (await window.harness.state()).sessionId === ${JSON.stringify(visionSession)} && q('[data-attachments=draft] img')
    `);
    await run("input('#prompt', 'retained-vision-draft')");
    await click('#send button');
    await check('the previously selected vision image is now an original path reference', `
      q('#prompt:enabled') && !q('[data-attachments=draft]') &&
      (await window.harness.state()).messages.at(-2)?.attachments?.[0]?.path?.endsWith('2-image.png') &&
      (await window.harness.state()).outcome === 'completed'
    `);
    assert.ok(changedDraftReference);
    writeFileSync(resolve(files, '5-README'), 'extensionless contents');
    writeFileSync(resolve(files, '6-empty.unknown'), '');
    writeFileSync(resolve(files, '7-archive.zip'), Buffer.from([80, 75, 3, 4, 0, 255]));
    await click('#new-session');
    await check('new text-model chat is ready', "q('#composer-add:enabled') && !root");
    await click('#composer-add');
    await click('#attach-files');
    await check('native batch includes a 1 GiB file, an extensionless file, an empty file and binary data', `
      document.querySelectorAll('[data-attachments=draft] [data-preview]').length === 7 &&
      q('[data-attachments=draft] button[title$="2-image.png"]') &&
      q('[data-attachments=draft] button[title$="4-large.log"]') && !q('[data-attachments=draft] img')
    `);
    await click('[data-remove="2"]');
    await check('unrelated original removed', "!q('[data-attachments=draft] button[title$=\"3-remove.txt\"]')");
    await click('[data-remove="0"]');
    await check('only the image and large original remain', "!q('[data-attachments=draft] button[title$=\"1-清单.md\"]')");
    await run(`(() => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(clipboardImage)}), char => char.charCodeAt(0));
      const files = new DataTransfer();
      files.items.add(new File([bytes], 'clipboard.png', {type:'image/png'}));
      const binary = new Uint8Array(5 * 1024 * 1024 + 3);
      binary.fill(255);
      binary.set([41, 42, 43], binary.length - 3);
      files.items.add(new File([binary], 'clipboard.data'));
      files.items.add(new File([], 'empty-clipboard'));
      q('#prompt').dispatchEvent(new ClipboardEvent('paste', { bubbles:true, cancelable:true, clipboardData:files }));
    })()`);
    await check('pathless large binary and empty files can be pasted alongside the clipboard image',
      "q('.attachment-note')?.textContent.includes('仅接收文本') && document.querySelectorAll('[data-attachments=draft] [data-preview]').length === 8");
    await run("input('#prompt', 'inspect-large-original')");
    await click('#send button');
    await check('file references and clipboard preview survive the text-only send', `
      q('#prompt:enabled') && chat('[data-attachments=history]')?.textContent.includes('4-large.log') &&
      chat('[data-attachments=history]')?.textContent.includes('clipboard.png') &&
      (await window.harness.state()).outcome === 'completed'
    `);
    assert.ok(textOnlyReferences);
    assert.ok(textOnlyReadTail);
    const input = (await run<Snapshot>('window.harness.state()')).messages.find(message => message.text === 'inspect-large-original');
    assert.deepEqual(input?.attachments?.map(file => file.name), [
      '2-image.png', '4-large.log', '5-README', '6-empty.unknown', '7-archive.zip',
      'clipboard.png', 'clipboard.data', 'empty-clipboard',
    ]);
    const captured = input?.attachments?.find(file => file.name === 'clipboard.data');
    assert.ok(captured && 'path' in captured);
    const data = readFileSync(captured.path);
    assert.equal(data.length, 5 * 1024 * 1024 + 3);
    assert.equal(data[1024 * 1024], 255);
    assert.deepEqual([...data.subarray(-3)], [41, 42, 43]);
    const empty = input?.attachments?.find(file => file.name === 'empty-clipboard');
    assert.ok(empty && 'path' in empty);
    assert.equal(readFileSync(empty.path).length, 0);
    await click('#chat-summary-toggle');
    await check('the sources summary lists original files and the sent clipboard image', `
      [...document.querySelectorAll('#chat-summary [aria-labelledby=chat-summary-sources] .session-summary-file')]
        .map(item => item.textContent.trim()).join('|') === '2-image.png|4-large.log|5-README'
    `);
    await click('#chat-summary button[aria-label=关闭摘要]');
    await click('[data-attachments=history] [data-preview="5"]');
    await check('clipboard image preview still opens', "q('.attachment-preview img')?.naturalWidth");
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
    assert.equal(requests, 7);
    assert.deepEqual(titleRoutes, [{ model: 'local-vision', authorized: true }, { model: 'local-vision', authorized: true }]);
  } finally {
    rmSync(resolve(files, largeName), { force: true });
    server.close();
    server.closeAllConnections();
  }
}
