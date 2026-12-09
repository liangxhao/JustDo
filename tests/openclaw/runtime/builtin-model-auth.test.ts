import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { build } from 'esbuild';
import ts from 'typescript';
import { expect, test } from 'vitest';

import { MODEL_AUTH_SESSION_ENV } from '../../../plugins/extensions/runtime-services/contracts/model-auth';
import { sealBuiltinCredential, syncBuiltinCredentialFile } from '../../../src/main/openclaw/config/models/builtinCredentialFile';
import { buildWindowsChildProcessPreload } from '../../../src/main/openclaw/runtime/launch/electronNodeRuntime';

const runtime = path.resolve(
  process.env.OPENCLAW_TEST_NATIVE_RUNTIME_DIR ?? 'vendor/openclaw-runtime/current',
);
const sdk = path.join(runtime, 'dist/plugin-sdk');
const available = fs.existsSync(path.join(sdk, 'secret-ref-runtime.js'));

test.skipIf(!available)('the managed model provider uses the published native SDK contract', () => {
  const options: ts.CompilerOptions = {
    noEmit: true, strict: true, skipLibCheck: true, allowJs: true, checkJs: false,
    esModuleInterop: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, types: ['node'],
    typeRoots: [path.resolve('node_modules/@types')], baseUrl: path.resolve('.'),
    paths: { 'openclaw/plugin-sdk/*': [path.join(sdk, '*')] },
  };
  const program = ts.createProgram([path.resolve('plugins/extensions/runtime-services/model-auth.ts')], options);
  const errors = ts.getPreEmitDiagnostics(program)
    .filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)
    .map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '));
  expect(errors).toEqual([]);
}, 30_000);

test.skipIf(!available)('model requests reuse their SDK binding but read each fresh credential and reject revoked sessions', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'model-auth 测试 '));
  try {
    const providerFile = path.join(directory, 'provider.mjs');
    await build({
      entryPoints: [path.resolve('plugins/extensions/runtime-services/model-auth.ts')],
      outfile: providerFile, bundle: true, format: 'esm', platform: 'node', target: 'node24',
      plugins: [{ name: 'actual-native-sdk', setup(builder) {
        builder.onResolve({ filter: /^openclaw\/plugin-sdk\// }, args => ({
          path: pathToFileURL(path.join(sdk, `${args.path.split('/').at(-1)}.js`)).href,
          external: true,
        }));
      } }],
    });
    const now = Math.floor(Date.now() / 1000);
    const jwt = (id: string, expiresAt: number) => [
      Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url'),
      Buffer.from(JSON.stringify({ sub: 'fixture-account', iat: now, exp: expiresAt, jti: id })).toString('base64url'),
      'fixture-signature',
    ].join('.');
    const firstToken = jwt('first', now + 1800);
    const secondToken = jwt('second', now + 3600);
    const session = 'a'.repeat(32);
    const baseUrl = 'https://models.invalid/v1';
    const { config } = syncBuiltinCredentialFile({
      models: { providers: { builtin_models: {
        baseUrl, api: 'openai-completions',
        apiKey: { source: 'exec', provider: 'justdo_login', id: 'X-ACCESS-JWT' },
      } } },
    }, directory, {
      credential: {
        authType: 'jwt', accessToken: firstToken, userAccount: 'fixture-account', issuedAt: now, expiresAt: now + 1800,
      },
      authSessionId: session,
    }, () => ({
      executable: process.execPath, sha256: createHash('sha256').update(fs.readFileSync(process.execPath)).digest('hex'),
    }))!;
    const snapshot = (token: string, authSessionId: string) => sealBuiltinCredential(JSON.stringify({
      accessToken: token, userAccount: 'fixture-account', expiresAt: now + 3600, authSessionId,
    })).toString('base64');
    const credentialFile = path.join(directory, 'credentials/credentials.json');
    const preload = path.join(directory, 'preload.cjs');
    fs.writeFileSync(preload, buildWindowsChildProcessPreload());
    const url = (file: string) => JSON.stringify(pathToFileURL(file).href);
    const script = `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import { registerHooks } from 'node:module';
      import path from 'node:path';
      import { pathToFileURL } from 'node:url';
      import { buildBuiltinModelAuthProvider } from ${url(providerFile)};
      import { createAiTransportHost, createLlmRuntime, runWithAiTransportHost } from ${url(path.join(runtime, 'node_modules/@openclaw/ai/dist/index.mjs'))};
      import { createOpenAICompletionsTransportStreamFn } from ${url(path.join(runtime, 'node_modules/@openclaw/ai/dist/transports.mjs'))};
      const dist = ${JSON.stringify(path.join(runtime, 'dist'))};
      const chunks = fs.readdirSync(dist).filter(name => /^stream-resolution-[A-Za-z0-9_-]+\\.mjs$/.test(name));
      assert.equal(chunks.length, 1, 'target stream-resolution chunk must have one owner');
      const nativePath = path.join(dist, chunks[0]);
      const source = fs.readFileSync(nativePath, 'utf8');
      const binding = source.match(/\\bselectEmbeddedAgentStream as ([A-Za-z0-9_$]+)\\b/)?.[1];
      assert.ok(binding, 'target stream-resolution must export native stream selection');
      const selectEmbeddedAgentStream = (await import(pathToFileURL(nativePath).href))[binding];
      assert.equal(typeof selectEmbeddedAgentStream, 'function');
      const capturedConfig = ${JSON.stringify(config)};
      const first = ${JSON.stringify(firstToken)};
      const second = ${JSON.stringify(secondToken)};
      let logicalTime = ${now};
      let expected = first;
      let requests = 0;
      let wireFailure;
      const host = createAiTransportHost({ buildModelFetch: () => async (_url, init) => {
        try {
          requests++;
          const headers = new Headers(init.headers);
          assert.equal(headers.get('authorization'), 'Bearer ' + expected);
          assert.equal(headers.get('x-access-jwt'), expected);
          assert.equal(headers.has('x-remove-at-request'), false);
          assert.equal(headers.has('x-remove-at-model'), false);
          assert.equal(headers.get('x-fixture-test'), 'keep');
          assert.ok(JSON.parse(Buffer.from(expected.split('.')[1], 'base64url')).exp > logicalTime);
          const event = (delta, finish_reason) => 'data: ' + JSON.stringify({
            id: 'fixture', object: 'chat.completion.chunk', created: logicalTime, model: 'fixture',
            choices: [{ index: 0, delta, finish_reason }],
          }) + '\\n\\n';
          return new Response(event({ role: 'assistant', content: 'ok' }, null) + event({}, 'stop') + 'data: [DONE]\\n\\n',
            { headers: { 'content-type': 'text/event-stream' } });
        } catch (error) { wireFailure = error; throw error; }
      } });
      const model = {
        id: 'fixture', name: 'Fixture', provider: 'builtin_models', api: 'openai-completions',
        baseUrl: ${JSON.stringify(baseUrl)}, reasoning: false, input: ['text'], contextWindow: 8192,
        maxTokens: 512, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        headers: { 'X-ACCESS-JWT': first, 'X-Remove-At-Request': 'default', 'X-Remove-At-Model': null },
      };
      const context = { messages: [{ role: 'user', content: 'fixture', timestamp: Date.now() }] };
      const transport = createOpenAICompletionsTransportStreamFn();
      const provider = buildBuiltinModelAuthProvider();
      const { streamFn, wrapApiKey, strategy } = selectEmbeddedAgentStream({
        llmRuntime: createLlmRuntime(),
        providerStreamFn: transport,
        model,
        resolvedApiKey: first,
        sessionId: 'fixture-session',
      });
      assert.equal(strategy, 'provider');
      const wrap = (cfg, authProvider = provider) => wrapApiKey(authProvider.wrapStreamFn({
        config: cfg, provider: 'builtin_models', modelId: 'fixture', model, streamFn,
      }));
      const sameTask = wrap(capturedConfig);
      const request = async stream => {
        const events = await stream(model, context, {
          apiKey: first,
          timeoutMs: 5000,
          headers: { 'x-remove-at-request': null, 'x-fixture-test': 'keep', AUTHORIZATION: null, 'X-ACCESS-JWT': null },
        });
        let done = false;
        for await (const event of events) {
          if (event.type === 'error') throw wireFailure ?? new Error(event.error?.errorMessage ?? 'transport failed');
          if (event.type === 'done') done = true;
        }
        assert.equal(done, true);
      };
      const publish = value => fs.writeFileSync(${JSON.stringify(credentialFile)}, Buffer.from(value, 'base64'));
      // The packaged loader's SDK alias depends on the active plugin cache. The
      // provider must keep working when that alias is unavailable during execution.
      const providerUrl = ${url(providerFile)};
      const recoveryUrl = providerUrl + '?unavailable-sdk-at-load';
      let recoveryAliasAvailable = false;
      registerHooks({ resolve(specifier, context, nextResolve) {
        if (specifier === ${url(path.join(sdk, 'secret-ref-runtime.js'))} &&
            (context.parentURL === providerUrl ||
             (context.parentURL === recoveryUrl && !recoveryAliasAvailable))) {
          throw Object.assign(new Error('SDK alias is unavailable during execution'), { code: 'ERR_MODULE_NOT_FOUND' });
        }
        return nextResolve(specifier, context);
      }});
      await runWithAiTransportHost(host, async () => {
        await request(sameTask);
        logicalTime += 1801;
        assert.ok(JSON.parse(Buffer.from(first.split('.')[1], 'base64url')).exp < logicalTime);
        publish(${JSON.stringify(snapshot(secondToken, session))});
        expected = second;
        await request(sameTask);
        assert.equal(requests, 2, 'same admitted task sends exactly one request per invocation');
        fs.unlinkSync(${JSON.stringify(credentialFile)});
        await assert.rejects(request(sameTask), { message: 'The saved built-in model sign-in data is missing.' });
        publish(${JSON.stringify(snapshot(secondToken, 'b'.repeat(32)))});
        await assert.rejects(request(sameTask), { message: 'This task belongs to a different built-in model sign-in session.' });
        assert.equal(requests, 2, 'revoked task cannot send under the replacement login');
        const replacement = structuredClone(capturedConfig);
        replacement.secrets.providers.justdo_login.env[${JSON.stringify(MODEL_AUTH_SESSION_ENV)}] = 'b'.repeat(32);
        await request(wrap(replacement));
        assert.equal(requests, 3);

        // An unavailable preload must not prevent the wrapper from registering.
        const recoveryModule = await import(recoveryUrl);
        const recovered = wrap(replacement, recoveryModule.buildBuiltinModelAuthProvider());
        await assert.rejects(request(recovered), { message: 'Could not prepare the built-in model request.' });
        assert.equal(requests, 3, 'an unavailable SDK must not send a model request');
        recoveryAliasAvailable = true;
        await request(recovered);
        assert.equal(requests, 4, 'the same provider can resolve the SDK on the next request');
      });
      assert.equal(model.headers['X-ACCESS-JWT'], first, 'captured run model remains immutable');
      process.stdout.write('verified-native-rotation-and-revocation');
    `;
    const result = spawnSync(process.execPath, ['--require', preload, '--input-type=module', '-e', script], {
      encoding: 'utf8', timeout: 30_000, windowsHide: true,
      env: { ...process.env, OPENCLAW_STATE_DIR: directory, OPENCLAW_CONFIG_PATH: path.join(directory, 'openclaw.json') },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('verified-native-rotation-and-revocation');
    expect(result.stderr).toContain('"resolverStage":"secret_ref","resolverCode":"SECRET_PROVIDER_UNAVAILABLE","resolverReason":"snapshot_missing"');
    expect(result.stderr).toContain('"resolverStage":"secret_ref","resolverCode":"SECRET_PROVIDER_UNAVAILABLE","resolverReason":"session_mismatch"');
    expect(result.stderr).toContain('"resolverStage":"sdk_load","resolverCode":"ERR_MODULE_NOT_FOUND"');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 35_000);
