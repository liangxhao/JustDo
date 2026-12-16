import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { build } from 'esbuild';

const repo = join(import.meta.dirname, '../../..');
const output = await build({
  stdin: {
    contents: "export * from './src/main/plugins/mcp/mcp-tokens.ts';export * from './src/node/plugins/mcp.ts';" +
      "export * from './src/host/plugins/mcp-access.ts';",
    resolveDir: repo,
  },
  write: false, bundle: true, platform: 'node', format: 'esm', packages: 'external',
});
const url = new URL('?oauth', import.meta.url).href;
const hook = registerHooks({
  load(id, context, next) {
    return id === url ? { source: output.outputFiles[0].text, shortCircuit: true, format: 'module' } : next(id, context);
  },
});
const { McpTokens, connection, oauthFetch } = await import(url);
hook.deregister();

async function fixture(t) {
  const root = join(repo, 'build', 'tests');
  mkdirSync(root, { recursive: true });
  const scratch = mkdtempDisposableSync(join(root, 'oauth-'));
  const keys = new Map();
  const storage = {
    encrypt(value) { const key = randomUUID(); keys.set(key, value); return key; },
    decrypt(key) { return keys.get(key); },
  };
  const state = {
    issued: 0, opened: 0, calls: 0, revoked: [], expiry: 600,
    mode: '', current: '', rotated: '', challenge: '', callback: '', wrongState: 0,
  };
  const server = createServer(async (req, res) => {
    const send = (value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (req.url === '/.well-known/oauth-protected-resource/report' || req.url === '/from-challenge') {
      if (state.mode.startsWith('challenge') && req.url !== '/from-challenge') return send({}, 404);
      return send({
        resource: state.mode === 'resource' ? base + '/other' : resource,
        authorization_servers: [state.mode === 'issuer' ? base + '/other' : issuer],
      });
    }
    if (req.url === '/report' && req.method === 'GET') {
      const target = state.mode === 'challenge-foreign' ? 'http://127.0.0.1:1' : base;
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer resource_metadata="' + target + '/from-challenge"' }).end();
      return;
    }
    if (req.url === '/.well-known/oauth-authorization-server/tenant') return send({
      issuer: state.mode === 'mismatch' ? base + '/other' : issuer,
      authorization_endpoint: issuer + '/login', response_types_supported: ['code'],
      token_endpoint: state.mode === 'foreign' ? 'http://127.0.0.1:1/token' : issuer + '/token',
      revocation_endpoint: issuer + '/revoke', token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: [state.mode === 'weak' ? 'plain' : 'S256'],
      authorization_response_iss_parameter_supported: true,
    });
    if (req.url === '/tenant/token' || req.url === '/tenant/revoke') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = new globalThis.URLSearchParams(Buffer.concat(chunks).toString());
      if (body.get('client_id') !== 'desktop' || body.has('client_secret')) return send({ error: 'invalid_client' }, 400);
      if (req.url === '/tenant/revoke') {
        state.revoked.push([body.get('token_type_hint'), body.get('token')]);
        return send({});
      }
      if (body.get('resource') !== resource) return send({ error: 'invalid_target' }, 400);
      if (body.get('grant_type') === 'authorization_code') {
        const proof = createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url');
        if (!state.challenge || proof !== state.challenge || body.get('redirect_uri') !== state.callback ||
            body.get('code') !== 'test-code') return send({ error: 'invalid_grant' }, 400);
      } else {
        if (body.get('grant_type') !== 'refresh_token' || body.get('refresh_token') !== state.rotated)
          return send({ error: 'invalid_grant' }, 400);
        await delay(20);
      }
      state.current = randomUUID();
      state.issued++;
      const refresh = state.issued === 3 ? undefined : (state.rotated = randomUUID());
      return send({ access_token: state.current, token_type: 'Bearer', expires_in: state.expiry, refresh_token: refresh });
    }
    if (req.url === '/report') {
      state.calls++;
      return send({}, req.headers.authorization === 'Bearer ' + state.current ? 200 : 401);
    }
    return send({}, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const issuer = base + '/tenant';
  const resource = base + '/report';
  const entry = { id: randomUUID(), kind: 'mcp', enabled: true,
    ...connection({ name: 'demo', url: resource, auth: 'OAuth',
      oauth: { issuer, clientId: 'desktop', scopes: 'read offline_access' } }) };
  async function browser(link) {
    state.opened++;
    const login = new URL(link);
    const params = login.searchParams;
    assert.equal(login.origin + login.pathname, issuer + '/login');
    assert.equal(params.get('code_challenge_method'), 'S256');
    assert.equal(params.get('response_type'), 'code');
    assert.equal(params.get('client_id'), 'desktop');
    assert.equal(params.get('resource'), resource);
    assert.equal(params.get('prompt'), 'consent');
    state.challenge = params.get('code_challenge');
    state.callback = params.get('redirect_uri');
    const callback = new URL(state.callback);
    assert.equal(callback.hostname, '127.0.0.1');
    assert.equal(callback.pathname, '/oauth/callback');
    if (state.mode === 'cancel') return;
    callback.searchParams.set('code', 'test-code');
    callback.searchParams.set('state', randomUUID());
    state.wrongState = (await fetch(callback)).status;
    callback.searchParams.set('state', params.get('state'));
    callback.searchParams.set('iss', base + '/other');
    state.wrongIssuer = (await fetch(callback)).status;
    callback.searchParams.set('iss', issuer);
    if (state.mode === 'denied') callback.searchParams.set('error', 'access_denied');
    await fetch(callback);
  }
  const manager = () => new McpTokens(scratch.path, storage, browser);
  t.after(() => {
    server.close();
    server.closeAllConnections();
    scratch.remove();
  });
  return { manager, entry, state, path: scratch.path };
}

test('OAuth code, state and S256 grant, encrypted restore, concurrent rotation, RFC 7009 and removal', async t => {
  const { manager, entry, state, path } = await fixture(t);
  const installed = await manager().authorize(entry);
  assert.equal(state.wrongState, 400);
  assert.equal(state.wrongIssuer, 400);
  assert.equal(state.issued, 1);
  assert.equal(state.opened, 1);
  assert.ok(installed.revocable);
  const raw = readFileSync(join(path, readdirSync(path)[0]), 'utf8') + JSON.stringify(installed);
  assert.ok(!raw.includes(state.current) && !raw.includes(state.rotated));
  const resumed = manager();
  const before = await resumed.access(installed);
  assert.equal(before.token, state.current);
  const tokens = await Promise.all(Array.from({ length: 10 }, () => resumed.access(installed, before.version)));
  assert.equal(state.issued, 2);
  assert.ok(tokens.every(value => value.token === state.current));
  const kept = state.rotated;
  const third = await resumed.access(installed, tokens[0].version);
  assert.equal(state.rotated, kept);
  const fourth = await manager().access(installed, third.version);
  assert.equal(state.issued, 4);
  assert.equal(fourth.token, state.current);
  assert.equal(state.opened, 1);
  await assert.rejects(resumed.access({ ...installed, source: entry.source + '-other' }));
  await assert.rejects(resumed.access({ ...installed, enabled: false }));
  await resumed.revoke(installed);
  assert.deepEqual(state.revoked, [['refresh_token', state.rotated], ['access_token', state.current]]);
  await resumed.erase(installed);
  assert.deepEqual(readdirSync(path), []);
  await assert.rejects(resumed.access(installed));
});

test('MCP challenge discovery, no action replay on 401, renewal on the next call and expiry', async t => {
  const { manager, entry, state } = await fixture(t);
  state.mode = 'challenge';
  state.expiry = 1;
  const vault = manager();
  const installed = await vault.authorize(entry);
  const send = oauthFetch(installed, (item, _signal, rejected) => vault.access(item, rejected));
  const invoke = method => send({ method: 'POST', body: JSON.stringify({ method }) }, globalThis.AbortSignal.timeout(2000));
  state.current = 'outdated';
  assert.equal((await invoke('tools/call')).status, 401);
  assert.equal(state.calls, 1);
  assert.equal((await invoke('tools/call')).status, 200);
  assert.equal(state.issued, 2);
  for (const method of ['tools/list', 'prompts/list', 'resources/list']) {
    state.current = 'outdated';
    const { issued, calls } = state;
    assert.equal((await invoke(method)).status, 200);
    assert.equal(state.issued, issued + 1);
    assert.equal(state.calls, calls + 2);
  }
  await delay(1000);
  assert.equal((await invoke('tools/call')).status, 200);
  assert.equal(state.issued, 6);
});

test('OAuth rejects resource, issuer, cross-origin metadata and weak PKCE before opening a browser', async t => {
  const { manager, entry, state } = await fixture(t);
  for (const mode of ['issuer', 'resource', 'mismatch', 'weak', 'foreign', 'challenge-foreign']) {
    state.mode = mode;
    await assert.rejects(manager().authorize(entry));
  }
  assert.equal(state.opened, 0);
  assert.equal(state.issued, 0);
  assert.throws(() => connection({ name: 'local', auth: 'OAuth', oauth: entry.oauth, url: 'http://not-local.invalid/mcp' }));
});

test('declined and cancelled authorizations release the callback and retain no tokens', async t => {
  const { manager, entry, state, path } = await fixture(t);
  const vault = manager();
  state.mode = 'denied';
  await assert.rejects(vault.authorize(entry));
  state.mode = 'cancel';
  const pending = assert.rejects(vault.authorize(entry));
  try {
    for (let i = 0; i < 400 && state.opened < 2; i++) await delay(5);
    assert.equal(state.opened, 2);
  } finally {
    vault.cancel();
    await pending;
  }
  await assert.rejects(fetch(state.callback));
  assert.deepEqual(readdirSync(path), []);
});
