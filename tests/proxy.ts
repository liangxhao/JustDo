import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { app } from 'electron';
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
  const proxy = createServer((req, res) => {
    // No forwarding or other network destinations. Absolute URLs prove proxy use.
    const target = req.url ?? '';
    req.resume();
    paths.push(target);
    const authorized = req.headers['proxy-authorization'] === 'Basic ' + token;
    authenticated.push(authorized);
    if (target.startsWith('http:') && !authorized) {
      res.writeHead(407, { 'proxy-authenticate': 'Basic realm="local"' });
      res.end();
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
  const probe = () => run("window.harness.modelProbe({ action:'list', baseURL:'" + url + "/v1' })");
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
    await apply('direct');
    assert.deepEqual(await settings(), initial);
    assert.deepEqual(await probe(), { models: ['direct'] });
    assert.equal(paths.at(-1), '/v1/models');
    assert.deepEqual(authenticated, [true, true, false]);
    await check('messages retained after proxy update', "(await window.harness.state()).messages.at(-1)?.text === '代理转发成功'");
    await click('#new-session');
    await check('blank after proxy', "q('#prompt:enabled') && !root");
  } finally {
    proxy.close();
    proxy.closeAllConnections();
  }
}
