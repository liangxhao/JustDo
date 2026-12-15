import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { safeStorage, shell } from 'electron';

import { dataPaths } from '../../../src/main/storage/data-paths.js';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  restart(): Promise<void>;
  capture(name: string): Promise<void>;
  directory: string;
}

export async function verifyMcpOAuth({ run, click, check, send, reply, restart, capture, directory }: Controls) {
  if (!safeStorage.isEncryptionAvailable()) return;
  const { plugins } = dataPaths(directory);
  const first = randomUUID();
  const refresh = randomUUID();
  const next = randomUUID();
  const revoked: string[] = [];
  let issuer = '';
  let authorization = '';
  let redirects = 0;
  let refreshed = 0;
  let calls = 0;
  let errors = 0;
  const server = createServer(async (request, response) => {
    const sendJson = (data: unknown) => {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    };
    const url = new URL(request.url ?? '', issuer);
    try {
      switch (url.pathname) {
        case '/.well-known/oauth-protected-resource/mcp':
          return sendJson({ resource: issuer + 'mcp', authorization_servers: [issuer] });
        case '/.well-known/oauth-authorization-server':
          return sendJson({
            issuer, authorization_endpoint: issuer + 'authorize', token_endpoint: issuer + 'token', revocation_endpoint: issuer + 'revoke',
            response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
          });
        case '/authorize': {
          assert.equal(url.searchParams.get('resource'), issuer + 'mcp');
          assert.equal(url.searchParams.get('client_id'), 'desktop-public-client');
          assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
          const target = URL.parse(url.searchParams.get('redirect_uri') ?? '');
          assert.ok(target?.hostname === '127.0.0.1' && target.pathname === '/oauth/callback');
          authorization = url.searchParams.get('code_challenge') ?? '';
          ++redirects;
          target.searchParams.set('state', url.searchParams.get('state') ?? '');
          target.searchParams.set('code', 'fixture-code');
          target.searchParams.set('iss', issuer);
          response.writeHead(302, { Location: target.href }).end();
          return;
        }
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      const form = new URLSearchParams(body);
      if (url.pathname === '/token') {
        assert.equal(form.get('client_id'), 'desktop-public-client');
        assert.equal(form.get('resource'), issuer + 'mcp');
        if (form.get('grant_type') === 'authorization_code') {
          assert.equal(form.get('code'), 'fixture-code');
          assert.equal(createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url'), authorization);
          return sendJson({ token_type: 'Bearer', access_token: first, refresh_token: refresh, expires_in: 1 });
        }
        assert.equal(form.get('grant_type'), 'refresh_token');
        assert.equal(form.get('refresh_token'), refresh);
        ++refreshed;
        return sendJson({ token_type: 'Bearer', access_token: next, expires_in: 3600 });
      }
      if (url.pathname === '/revoke') {
        assert.equal(form.get('client_id'), 'desktop-public-client');
        revoked.push(form.get('token') ?? '');
        return response.writeHead(200).end();
      }
      if (url.pathname !== '/mcp') return response.writeHead(404).end();
      if (request.method !== 'POST') return response.writeHead(405).end();
      assert.equal(request.headers.authorization, 'Bearer ' + (refreshed ? next : first));
      const message = JSON.parse(body);
      if (message.id === undefined) return response.writeHead(202).end();
      let result;
      if (message.method === 'initialize') {
        result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0' } };
      } else if (message.method === 'tools/list') {
        result = { tools: [{ name: 'echo', inputSchema: { type: 'object', properties: { word: { type: 'string' } } } }] };
      } else {
        assert.equal(message.method, 'tools/call');
        assert.equal(message.params.name, 'echo');
        assert.equal(message.params.arguments.word, 'sample');
        assert.equal(request.headers.authorization, 'Bearer ' + next);
        ++calls;
        result = { content: [{ type: 'text', text: 'OAuth 已授权执行' }] };
      }
      return sendJson({ jsonrpc: '2.0', id: message.id, result });
    } catch {
      ++errors;
      response.writeHead(400).end();
    }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  issuer = 'http://127.0.0.1:' + address.port + '/';
  const openExternal = shell.openExternal;
  shell.openExternal = async value => {
    assert.ok(value.startsWith(issuer + 'authorize?'));
    const result = await fetch(value);
    assert.ok(result.ok && new URL(result.url).pathname === '/oauth/callback');
    await result.text();
  };
  try {
    await click('#nav-plugins');
    await click('#plugin-tab-mcp');
    await check('OAuth MCP setup', "q('#add-mcp:enabled')");
    await click('#add-mcp');
    await run("input('#mcp-name','local')");
    await run(`input('#mcp-url', ${JSON.stringify(issuer + 'mcp')})`);
    await run("(() => {const auth=q('#mcp-auth');auth.value='OAuth';auth.dispatchEvent(new Event('change',{bubbles:true}));})()");
    await check('OAuth details enabled', "q('#mcp-issuer:enabled') && q('#mcp-client:enabled')");
    await run(`input('#mcp-issuer', ${JSON.stringify(issuer)})`);
    await run("input('#mcp-client','desktop-public-client')");
    await click('#connect-mcp');
    await check('authorized MCP tools', "q('.edit-mcp:enabled') && (await window.harness.state()).registeredTools?.includes('mcp_local_echo')", 25000);
    await capture('desktop-oauth.png');
    assert.equal(redirects, 1);
    const files = readdirSync(plugins).filter(name => name === 'extensions.json' || name.startsWith('mcp-auth-'));
    assert.equal(files.length, 2);
    const grants = files.map(name => readFileSync(resolve(plugins, name), 'utf8')).join('');
    for (const token of [first, refresh, next]) assert.ok(!grants.includes(token));
    await delay(1250);
    await click('#nav-home');
    await send('调用外部服务');
    await check('authorized MCP still asks for tool approval', "q('#approval-path')?.textContent.includes('echo') && q('#allow-once:enabled')");
    await click('#allow-once');
    await reply(1);
    assert.equal(calls, 1);
    assert.ok(refreshed >= 1);
    await restart();
    await check('OAuth survives host restart', "(await window.harness.state()).registeredTools?.includes('mcp_local_echo')");
    assert.equal(redirects, 1);
    await click('#nav-plugins');
    await click('#plugin-tab-mcp');
    await check('authorized connection listed', "q('.edit-mcp:enabled')");
    await click('.edit-mcp');
    await check('revoke available', "q('.revoke-mcp:enabled')");
    await run("(() => {const confirm=window.confirm;window.confirm=()=>true;try{q('.revoke-mcp').click();}finally{window.confirm=confirm;}})()");
    await check('OAuth revoked', "!q('.revoke-mcp') && (await window.harness.state()).status === 'ready' && !(await window.harness.state()).registeredTools?.includes('mcp_local_echo')");
    assert.deepEqual(revoked, [refresh, next]);
    assert.equal(errors, 0);
    assert.equal(calls, 1);
    const result = await run<import('../../../src/shared/protocol.js').ExtensionInfo[]>('window.harness.extensions()');
    const item = result.find(row => row.name === 'local');
    assert.ok(item && !item.enabled && !item.authorized);
    await run(`window.harness.install({type:'remove',id:${JSON.stringify(item.id)}})`);
    await click('#nav-home');
    await check('post OAuth conversation ready', "q('#new-session:enabled')");
    await click('#new-session');
    await check('blank after OAuth', "q('#prompt:enabled') && !root");
  } finally {
    shell.openExternal = openExternal;
    server.close();
    server.closeAllConnections();
  }
}
