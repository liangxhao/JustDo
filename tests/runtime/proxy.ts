import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { json } from 'node:stream/consumers';
import { app } from 'electron';
import { dataPaths } from '../../src/main/storage/data-paths.js';
import { readExtensionProfile } from '../../src/node/plugins/extension-profile.js';
import type { OutboundHeaderSettings } from '../../src/shared/network/outbound-headers.js';
import type { ProxySettings } from '../../src/shared/network/proxy.js';
import type { SpeechCatalog, SpeechCatalogAction } from '../../src/shared/speech/speech.js';
import { sessionTitleRequestContent } from '../renderer/session-titles.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  capture(name: string): Promise<void>;
}

export async function verifyProxy({ run, click, check, send, reply, capture }: Harness) {
  const layout = dataPaths(resolve(app.getPath('userData'), '..'));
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
  const titles: Array<{ target: string; authorized: boolean; outbound: string | string[] | undefined }> = [];
  const policyOrigin = 'http://header-policy.example.invalid';
  const policyTarget = policyOrigin + '/v1';
  const policyRequests: Array<Array<string | string[] | undefined>> = [];
  const userInfo = resolve(layout.root, 'user_info.json');
  const accountValue = randomUUID();
  const mappedValue = randomUUID();
  let speechAuthorization: string | undefined;
  const outboundValue = randomUUID();
  const proxy = createServer(async (req, res) => {
    // No forwarding or other network destinations. Absolute URLs prove proxy use.
    const target = req.url ?? '';
    const body = req.method === 'POST' && target.endsWith('/chat/completions')
      ? await json(req) as { messages: Array<{ role: string; content: unknown }> } : undefined;
    if (!body) req.resume();
    const titleRequest = body && sessionTitleRequestContent(body.messages) !== undefined;
    const authorized = req.headers['proxy-authorization'] === 'Basic ' + token;
    const fromPolicyTest = target.startsWith(policyOrigin + '/');
    if (fromPolicyTest) {
      policyRequests.push(['x-policy-client', 'x-policy-account', 'x-policy-mapped', 'x-policy-missing']
        .map(name => req.headers[name]));
    } else if (titleRequest) {
      titles.push({ target, authorized, outbound: req.headers['x-test-outbound'] });
    } else {
      paths.push(target);
      outboundValues.push(req.headers['x-test-outbound']);
      authenticated.push(authorized);
    }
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
      choices: [{ index: 0, delta: { role: 'assistant', content: titleRequest ? '代理连接验证' : '代理转发成功' }, finish_reason: 'stop' }] };
    res.end('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n');
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const url = 'http://127.0.0.1:' + (proxy.address() as AddressInfo).port;
  const probe = (path = '/v1') => run("window.harness.modelProbe({ action:'list', baseURL:" + JSON.stringify(url + path) + ' })');
  const readRules = () => run<OutboundHeaderSettings>('window.harness.outboundHeaders()');
  const openGeneral = async () => {
    await click('#nav-settings');
    await check('general settings', "q('#model-settings[open] #reveal-developer-settings')?.checkVisibility()");
  };
  async function openDeveloper(search?: string) {
    await openGeneral();
    if (search) {
      await run("input('#settings-search', " + JSON.stringify(search) + ')');
    } else {
      for (let i = 0; i < 10; i++) await click('#reveal-developer-settings');
    }
    await check('developer options visible', "q('#view-outbound-header-policy:enabled')?.checkVisibility()");
  }
  async function openRules(reveal = false) {
    await openGeneral();
    if (reveal) {
      assert.equal(await run("!!q('#open-outbound-header-rules')?.checkVisibility()"), false);
      assert.equal(await run("!!q('#app-proxy-mode-direct')?.checkVisibility()"), false);
      for (let i = 0; i < 10; i++) await click('#reveal-developer-settings');
    } else {
      await run("input('#settings-search', '出站请求头')");
    }
    await check('developer rules entry', "q('#open-outbound-header-rules:enabled')");
    if (reveal) {
      await check('proxy and read-only policy shown together', "q('#app-proxy-mode-direct:checked')?.checkVisibility() && " +
        "q('#view-outbound-header-policy:enabled')?.checkVisibility()");
      const [view, manage] = await run<DOMRect[]>(
        "[q('#view-outbound-header-policy'), q('#open-outbound-header-rules')].map(button => button.getBoundingClientRect().toJSON())");
      assert.equal(view.top, manage.top, 'Policy and rule buttons share a row');
      assert.ok(manage.left >= view.right && manage.left - view.right <= 12, 'Rule button is next to the policy button');
      await capture('desktop-developer-network.png');
    }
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
    await openDeveloper(mode === 'direct' ? '代理' : undefined);
    await check('application proxy choices in developer mode', "q('#app-proxy-mode-direct:enabled')?.checkVisibility() && " +
      "q('#app-proxy-mode-system:enabled')?.checkVisibility() && q('#app-proxy-mode-manual:enabled')?.checkVisibility()");
    await click('#app-proxy-mode-' + mode);
    if (mode === 'manual') {
      await check('manual proxy fields', "q('#app-proxy-url:enabled')");
      await run("input('#app-proxy-url','" + url + "')");
      await run("input('#app-proxy-username','" + username + "')");
      await check('proxy password field', "q('#app-proxy-password:enabled')");
      await run("input('#app-proxy-password','" + password + "')");
    }
    await check('apply proxy enabled', "q('#app-proxy-save:enabled')");
    await click('#app-proxy-save');
    const savedToast = "q('#model-settings .app-toast:popover-open [role=status]')?.textContent === '代理设置已保存。'";
    await check('proxy saved', savedToast);
    if (mode === 'manual') {
      await check('password never echoed', "q('#app-proxy-password:enabled')?.value === '' && q('#app-proxy-bypass:enabled') && (await window.harness.state()).status === 'ready'", 60_000);
      await run("q('#model-settings .app-toast-close')?.click()");
      await run("input('#app-proxy-bypass','*.internal.invalid, localhost')");
      await check('retain stored password', "q('#app-proxy-save:enabled') && q('#app-proxy .proxy-manual-fields')?.textContent.includes('留空保留已保存的密码')");
      await click('#app-proxy-save');
      await check('proxy edit saved', savedToast);
      await check('proxy password retained after reconnection', "q('#app-proxy-password:enabled')?.value === ''", 60_000);
      await run("q('#app-proxy-save').scrollIntoView({block:'end'})");
      await capture('desktop-application-proxy.png');
    }
    await check('proxy settings can close', "q('#close-settings:enabled')");
    await click('#close-settings');
    await check('host after proxy update', "!q('#model-settings') && q('#prompt:enabled') && (await window.harness.state()).status === 'ready'", 60_000);
  }
  async function openPolicy() {
    await openDeveloper('出站请求头');
    await click('#view-outbound-header-policy');
    await check('read-only policy dialog ready', "q('#outbound-header-policy[open] #close-outbound-header-policy:enabled')");
  }
  async function closePolicy() {
    await click('#close-outbound-header-policy');
    await check('returned from policy view', "!q('#outbound-header-policy[open]') && q('#close-settings:enabled')");
    await click('#close-settings');
    await check('closed developer settings', "!q('#model-settings[open]')");
  }
  async function verifyExtensionPolicy(baseURL: string) {
    const folder = resolve(layout.plugins, 'plugin-package');
    const packageName = 'outbound-policy-fixture';
    mkdirSync(folder, { recursive: true });
    writeFileSync(resolve(folder, 'package.json'), JSON.stringify({ name: packageName, main: 'index.mjs' }));
    writeFileSync(resolve(folder, 'index.mjs'), 'export function apply() {}\n');
    writeFileSync(resolve(folder, 'outbound-header-policy.json'), JSON.stringify({
      schemaVersion: 1,
      groups: [{
        baseUrlWhitelist: [policyTarget + '/'],
        headerNames: [
          { name: 'X-Policy-Client', value: 'desktop-fixture' },
          'X-Policy-Account',
          { name: 'X-Policy-Mapped', from: 'mappedAccount' },
          { name: 'X-Policy-Missing', from: 'missingAccount' },
        ],
      }, {
        baseUrlWhitelist: [policyTarget + '/team'],
        headerNames: [{ name: 'X-Policy-Scope', value: 'team' }],
      }],
    }));
    writeFileSync(userInfo, JSON.stringify({ 'X-Policy-Account': accountValue, mappedAccount: mappedValue }));
    const install = (change: object) => run<{ id: string; name: string; enabled: boolean }[]>(
      'window.harness.install(' + JSON.stringify(change) + ')');
    await click('#nav-plugins');
    await check('open extension import picker', "q('#import-plugin:enabled')?.checkVisibility()");
    await click('#import-plugin');
    await check('extension folder installation available', "q('#import-plugin-dir:enabled')?.checkVisibility()");
    await click('#import-plugin-dir');
    await check('policy extension installed', "(await window.harness.state()).status === 'ready' && " +
      "Array.from(document.querySelectorAll('[data-extension=plugin]')).some(card => card.textContent.includes('" +
      packageName + "') && card.querySelector('[role=switch][aria-checked=true]:enabled'))");
    const entry = (await run<Array<{ id: string; name: string }>>('window.harness.extensions()')).find(
      item => item.name === packageName);
    assert.ok(entry);
    const catalog = resolve(layout.harness, 'extension-profile', 'cordis.patch.yml');
    const entries = () => readExtensionProfile(catalog);
    const bundle = entries().find(item => item.id === entry.id)?.bundle;
    assert.ok(bundle);
    const manifest = resolve(layout.plugins, bundle, 'outbound-header-policy.json');
    const pluginSwitch = '[data-extension-id="' + entry.id + '"] [role=switch]';
    const switchState = (enabled: boolean) => 'q(' + JSON.stringify(pluginSwitch + '[aria-checked=' + JSON.stringify(String(enabled)) + ']:enabled') + ')';
    const hostReady = "(await window.harness.state()).status === 'ready'";
    await click('#nav-home');
    await openPolicy();
    const head = (target: string, name: string, state: string) => 'q(' + JSON.stringify(
      `tbody[data-policy-target="${target}"] tr[data-policy-header="${name}"][data-policy-state="${state}"]`) + ')';
    await check('policy shows manual and extension sources with their effective state', [
      head(baseURL, 'x-test-outbound', 'active'),
      head(policyTarget, 'x-policy-client', 'active'),
      head(policyTarget, 'x-policy-account', 'active'),
      head(policyTarget, 'x-policy-mapped', 'active') + "?.textContent.includes('mappedAccount')",
      head(policyTarget, 'x-policy-missing', 'unresolved'),
      head(policyTarget + '/team', 'x-policy-account', 'active'),
      head(policyTarget + '/team', 'x-policy-scope', 'active'),
    ].join(' && '));
    const view = await run<string>("q('#outbound-header-policy').textContent");
    assert.ok(view.includes(packageName) &&
      !['desktop-fixture', outboundValue, accountValue, mappedValue].some(value => view.includes(value)));
    await capture('desktop-outbound-header-policy.png');
    await closePolicy();
    const extensionProbe = (path: string) => run('window.harness.modelProbe(' + JSON.stringify({
      action: 'list', baseURL: policyOrigin + path, apiKey: 'probe-fixture',
    }) + ')');
    assert.deepEqual(await extensionProbe('/v1'), { models: ['through-proxy'] });
    assert.deepEqual(await extensionProbe('/v10'), { models: ['through-proxy'] });
    assert.deepEqual(policyRequests, [
      ['desktop-fixture', accountValue, mappedValue, undefined],
      [undefined, undefined, undefined, undefined],
    ]);
    const refreshedTarget = policyOrigin + '/v2';
    const refreshedPolicy = JSON.stringify({ schemaVersion: 1, groups: [{
      baseUrlWhitelist: [refreshedTarget], headerNames: [{ name: 'X-Policy-Client', value: 'desktop-refreshed' }],
    }] });
    writeFileSync(manifest, refreshedPolicy);
    assert.deepEqual(await extensionProbe('/v1'), { models: ['through-proxy'] });
    assert.deepEqual(policyRequests.at(-1), ['desktop-fixture', accountValue, mappedValue, undefined]);

    await click('#nav-plugins');
    await check('policy extension switch available', switchState(true));
    await click(pluginSwitch);
    await check('host after extension policy is disabled', switchState(false) + ' && ' + hostReady);
    assert.deepEqual(await extensionProbe('/v1'), { models: ['through-proxy'] });
    assert.deepEqual(policyRequests.at(-1), [undefined, undefined, undefined, undefined]);

    const disabledCatalog = readFileSync(catalog, 'utf8');
    writeFileSync(manifest, '{}');
    await click(pluginSwitch);
    await check('invalid policy leaves extension disabled', switchState(false) + " && q('.extension-manager p[role=alert]')");
    assert.equal(readFileSync(catalog, 'utf8'), disabledCatalog);
    writeFileSync(manifest, refreshedPolicy);
    await click(pluginSwitch);
    await check('host after extension policy is re-enabled', switchState(true) + ' && ' + hostReady);
    assert.deepEqual(await extensionProbe('/v1'), { models: ['through-proxy'] });
    assert.deepEqual(policyRequests.at(-1), [undefined, undefined, undefined, undefined]);
    assert.deepEqual(await extensionProbe('/v2'), { models: ['through-proxy'] });
    assert.deepEqual(policyRequests.at(-1), ['desktop-refreshed', undefined, undefined, undefined]);

    await click('#nav-home');
    await openPolicy();
    await check('policy view reflects re-enabled extension',
      head(refreshedTarget, 'x-policy-client', 'active') + ' && !' + head(policyTarget, 'x-policy-client', 'active'));
    assert.ok(!(await run<string>("q('#outbound-header-policy').textContent")).includes('desktop-refreshed'));
    await closePolicy();

    await click('#nav-plugins');
    await check('re-enabled policy switch available', switchState(true));
    await click(pluginSwitch);
    await check('host after refreshed policy is disabled', switchState(false) + ' && ' + hostReady);
    rmSync(manifest);
    await click(pluginSwitch);
    await check('host after enabling extension without policy', switchState(true) + ' && ' + hostReady);
    assert.equal(entries().find(item => item.id === entry.id)?.outboundHeaderPolicyHash, undefined);
    assert.deepEqual(await extensionProbe('/v2'), { models: ['through-proxy'] });
    assert.deepEqual(policyRequests.at(-1), [undefined, undefined, undefined, undefined]);
    await install({ type: 'remove', id: entry.id });
    await check('host after policy extension is removed', "(await window.harness.state()).status === 'ready'");
    await click('#nav-home');
  }
  try {
    assert.deepEqual(await readRules(), { enabled: true, rules: [] });
    const baseURL = await run<string>('(await window.harness.modelInfo()).baseURL');
    await openRules(true);
    await check('global header policy enabled by default', "q('#enable-outbound-header-rules:checked')");
    await addRule('模型服务', baseURL, 0);
    await addRule('服务探测', url + '/v1', 1);
    await saveRules();
    const rules = await readRules();
    assert.equal(rules.enabled, true);
    assert.deepEqual(rules.rules.map(rule => [rule.target, rule.headerNames]), [
      [baseURL, ['x-test-outbound']], [url + '/v1', ['x-test-outbound']],
    ]);
    const storedRules = readFileSync(resolve(layout.settings, 'outbound-headers.json'), 'utf8');
    assert.ok(!storedRules.includes(outboundValue) && !JSON.stringify(rules).includes(outboundValue));
    assert.ok(JSON.parse(storedRules).rules.every((rule: { headers: Array<{ encrypted?: string }> }) => rule.headers[0].encrypted));
    await apply('manual');
    const config = { mode: 'manual', url, bypass: '*.internal.invalid,localhost', username, hasPassword: true };
    assert.deepEqual(await settings(), { ...initial, application: config });
    const saved = readFileSync(resolve(layout.settings, 'proxy.json'), 'utf8');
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
    await verifyExtensionPolicy(baseURL);
    await apply('direct');
    assert.deepEqual(await settings(), initial);
    assert.deepEqual(await probe(), { models: ['direct'] });
    assert.equal(paths.at(-1), '/v1/models');
    assert.deepEqual(await probe('/v10'), { models: ['direct'] });
    assert.equal(paths.at(-1), '/v10/models');
    assert.deepEqual(authenticated, [true, true, true, false, false]);
    assert.deepEqual(outboundValues, [outboundValue, outboundValue, outboundValue, outboundValue, undefined]);
    assert.deepEqual(titles, [{ target: paths[1], authorized: true, outbound: outboundValue }]);
    const speechCatalog = (action?: SpeechCatalogAction) =>
      run<SpeechCatalog>('window.harness.speech.catalog(' + (action ? JSON.stringify(action) : '') + ')');
    const { routing } = await speechCatalog();
    const providerId = randomUUID();
    const modelId = randomUUID();
    const speechKey = randomUUID();
    await speechCatalog({ type: 'save-provider', kind: 'output', provider: {
      id: providerId, baseURL: url + '/v1', name: 'Proxy test', apiKey: speechKey,
      models: [{ id: modelId, name: 'local', model: 'local', voices: [{ id: 'local', name: 'local' }] }],
    } });
    await speechCatalog({ type: 'route', routing: { ...routing, output: { enabled: true, providerId, modelId, voice: 'local' } } });
    const output = await run("Array.from(await window.harness.speech.synthesize('测试语音'))");
    assert.deepEqual(output, [1, 2, 3, 4]);
    assert.equal(speechAuthorization, 'Bearer ' + speechKey);
    assert.equal(outboundValues.at(-1), outboundValue);
    await speechCatalog({ type: 'route', routing });
    await speechCatalog({ type: 'remove-provider', kind: 'output', id: providerId });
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
    rmSync(userInfo, { force: true });
  }
}
