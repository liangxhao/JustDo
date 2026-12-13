import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { app } from 'electron';
import type { OutboundHeaderSettings } from '../src/outbound-headers.js';
import type { ProxySettings } from '../src/proxy.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  capture(name: string): Promise<void>;
}

export async function verifyProxy({ run, click, check, send, reply, capture }: Harness) {
  const settings = () => run<ProxySettings>('window.harness.proxy()');
  const initial = await settings();
  assert.equal(initial.application.mode, 'direct');
  await assert.rejects(run("window.harness.proxy('application', {mode:'manual',url:'http://user@localhost:8800',bypass:''})"));
  assert.deepEqual(await settings(), initial);
  const paths: string[] = [];
  const username = 'proxy-client';
  const password = randomUUID();
  const token = Buffer.from(username + ':' + password).toString('base64');
  const authenticated: boolean[] = [];
  const outboundValues: Array<string | string[] | undefined> = [];
  let speechAuthorization: string | undefined;
  const outboundValue = randomUUID();
  const proxy = createServer((req, res) => {
    // No forwarding or other network destinations. Absolute URLs prove proxy use.
    const target = req.url ?? '';
    req.resume();
    paths.push(target);
    outboundValues.push(req.headers['x-test-outbound']);
    const authorized = req.headers['proxy-authorization'] === 'Basic ' + token;
    authenticated.push(authorized);
    if (target.startsWith('http:') && !authorized) {
      res.writeHead(407, { 'proxy-authenticate': 'Basic realm="local"' });
      res.end();
      return;
    }
    if (target === '/v1/audio/speech') {
      speechAuthorization = req.headers.authorization;
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      res.end(Buffer.from([1, 2, 3, 4]));
      return;
    }
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: target.startsWith('http:') ? 'through-proxy' : 'direct' }] }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = { id: 'local', object: 'chat.completion.chunk', model: 'local', created: 1,
      choices: [{ index: 0, delta: { role: 'assistant', content: '代理转发成功' }, finish_reason: 'stop' }] };
    res.end('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n');
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const url = 'http://127.0.0.1:' + (proxy.address() as AddressInfo).port;
  const probe = (path = '/v1') => run("window.harness.modelProbe({ action:'list', baseURL:" + JSON.stringify(url + path) + ' })');
  const readRules = () => run<OutboundHeaderSettings>('window.harness.outboundHeaders()');
  async function openRules(reveal = false) {
    await click('#nav-settings');
    await check('general settings', "q('#reveal-developer-settings')");
    if (reveal) {
      assert.equal(await run("!!q('#open-outbound-header-rules')"), false);
      for (let i = 0; i < 10; i++) await click('#reveal-developer-settings');
    } else {
      await run("input('#settings-search', '出站请求头')");
    }
    await check('developer rules entry', "q('#open-outbound-header-rules:enabled')");
    await click('#open-outbound-header-rules');
    await check('developer rules editor', "q('#outbound-header-rules[open] #add-outbound-header-rule:enabled')");
  }
  async function saveRules() {
    await check('outbound rule save enabled', "q('#save-outbound-header-rules:enabled')");
    await click('#save-outbound-header-rules');
    await check('outbound rules saved', "!q('#outbound-header-rules[open]')");
    await click('#close-settings');
    await check('host after outbound rule update', "q('#prompt:enabled') && (await window.harness.state()).status === 'ready'");
  }
  async function addRule(name: string, target: string, row: number) {
    await click('#add-outbound-header-rule');
    for (const [field, value] of Object.entries({
      'rule-name': name, 'rule-target': target, 'header-name': 'X-Test-Outbound', 'header-value': outboundValue,
    })) {
      const selector = `.outbound-rule-card:nth-of-type(${row + 1}) [data-field="${field}"]`;
      await run('input(' + JSON.stringify(selector) + ', ' + JSON.stringify(value) + ')');
    }
  }
  async function apply(mode: 'manual' | 'direct') {
    await click('#nav-settings');
    await check('application proxy', "q('#app-proxy-mode:enabled')");
    await run("(input('#app-proxy-mode','" + mode + "'),q('#app-proxy-mode').dispatchEvent(new Event('change',{bubbles:true})))");
    if (mode === 'manual') {
      await check('manual proxy fields', "q('#app-proxy-url:enabled')");
      await run("input('#app-proxy-url','" + url + "')");
      await run("input('#app-proxy-username','" + username + "')");
      await check('proxy password field', "q('#app-proxy-password:enabled')");
      await run("input('#app-proxy-password','" + password + "')");
    }
    await check('apply proxy enabled', "q('#app-proxy-save:enabled')");
    await click('#app-proxy-save');
    await check('proxy saved', "q('#app-proxy-saved') && q('#close-settings:enabled')");
    if (mode === 'manual') {
      await check('password never echoed', "q('#app-proxy-password:enabled')?.value === '' && q('#app-proxy-bypass:enabled') && (await window.harness.state()).status === 'ready'");
      await run("input('#app-proxy-bypass','*.internal.invalid, localhost')");
      await check('retain stored password', "q('#app-proxy-save:enabled') && !q('#app-proxy-saved')");
      await click('#app-proxy-save');
      await check('proxy password retained', "q('#app-proxy-saved') && q('#close-settings:enabled')");
      await run("q('#app-proxy-save').scrollIntoView({block:'end'})");
      await capture('desktop-application-proxy.png');
    }
    await click('#close-settings');
    await check('host after proxy update', "!q('#model-settings') && q('#prompt:enabled') && (await window.harness.state()).status === 'ready'");
  }
  try {
    assert.deepEqual(await readRules(), { enabled: false, rules: [] });
    const baseURL = await run<string>('(await window.harness.modelInfo()).baseURL');
    await openRules(true);
    await click('#enable-outbound-header-rules');
    await addRule('模型服务', baseURL, 0);
    await addRule('服务探测', url + '/v1', 1);
    await saveRules();
    const rules = await readRules();
    assert.equal(rules.enabled, true);
    assert.deepEqual(rules.rules.map(rule => [rule.target, rule.headerNames]), [
      [baseURL, ['x-test-outbound']], [url + '/v1', ['x-test-outbound']],
    ]);
    const storedRules = readFileSync(resolve(app.getPath('userData'), '../outbound-headers.json'), 'utf8');
    assert.ok(!storedRules.includes(outboundValue) && !JSON.stringify(rules).includes(outboundValue));
    assert.ok(JSON.parse(storedRules).rules.every((rule: { headers: Array<{ encrypted?: string }> }) => rule.headers[0].encrypted));
    await apply('manual');
    const config = { mode: 'manual', url, bypass: '*.internal.invalid,localhost', username, hasPassword: true };
    assert.deepEqual(await settings(), { ...initial, application: config });
    const saved = readFileSync(resolve(app.getPath('userData'), '../proxy.json'), 'utf8');
    assert.ok(!saved.includes(password) && !saved.includes(token) && !!JSON.parse(saved).application.encrypted);
    for (const change of [{ username: 'different' }, { url: 'http://localhost:8080' }])
      await assert.rejects(run("window.harness.proxy('application', " + JSON.stringify({ ...config, ...change }) + ")"));
    assert.deepEqual(await probe(), { models: ['through-proxy'] });
    await send('验证应用代理');
    assert.equal(await reply(1), '代理转发成功');
    assert.equal(paths[0], url + '/v1/models');
    assert.match(paths[1], /^http:\/\/127\.0\.0\.1:\d+\/.*chat\/completions$/);
    await check('side chat launcher with outbound rules', "q('#tool-chat:enabled')");
    await click('#tool-chat');
    await check('side chat ready with outbound rules', "q('#side-prompt:enabled')");
    await run("input('#side-prompt', '验证侧边聊天的请求头')");
    await check('side chat can send with outbound rules', "q('#side-send:enabled')");
    await click('#side-send');
    await check('side chat reply with outbound rules', "q('.side-chat .chat-group--assistant')?.textContent.includes('代理转发成功')");
    assert.equal(paths[2], paths[1]);
    await click('#panel-close');
    await apply('direct');
    assert.deepEqual(await settings(), initial);
    assert.deepEqual(await probe(), { models: ['direct'] });
    assert.equal(paths.at(-1), '/v1/models');
    assert.deepEqual(await probe('/v10'), { models: ['direct'] });
    assert.equal(paths.at(-1), '/v10/models');
    assert.deepEqual(authenticated, [true, true, true, false, false]);
    assert.deepEqual(outboundValues, [outboundValue, outboundValue, outboundValue, outboundValue, undefined]);
    const speech = { baseURL: url + '/v1', model: 'local', voice: 'local', apiKey: randomUUID() };
    await run('window.harness.speech.settings(' + JSON.stringify({ output: speech }) + ')');
    const output = await run("Array.from(await window.harness.speech.synthesize('测试语音'))");
    assert.deepEqual(output, [1, 2, 3, 4]);
    assert.equal(speechAuthorization, 'Bearer ' + speech.apiKey);
    assert.equal(outboundValues.at(-1), outboundValue);
    await run('window.harness.speech.settings({ output: null })');
    await openRules();
    await check('stored header values stay masked', "q('[data-field=header-value]')?.value === ''");
    await capture('desktop-outbound-headers.png');
    await click('#enable-outbound-header-rules');
    await click('[data-action=delete-rule]');
    await click('[data-action=delete-rule]');
    await saveRules();
    assert.deepEqual(await readRules(), { enabled: false, rules: [] });
    assert.deepEqual(await probe(), { models: ['direct'] });
    assert.equal(outboundValues.at(-1), undefined);
    await check('messages retained after proxy update', "(await window.harness.state()).messages.at(-1)?.text === '代理转发成功'");
    await click('#new-session');
    await check('blank after proxy', "q('#prompt:enabled') && !root");
  } finally {
    proxy.close();
    proxy.closeAllConnections();
  }
}
