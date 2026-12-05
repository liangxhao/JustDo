import vm from 'node:vm';

import { build, transformSync } from 'esbuild';
import { expect, test, vi } from 'vitest';

const {
  patchAgentStream,
} = require('../../../../scripts/patches/v2026.10.7/003-agent-request-metadata.cjs');
const { readModelMetadataSession } = require('../../../../src/main/openclaw/runtime/native-support/model-transport-bridge.mjs');

const transport = `async function prepareEmbeddedAttemptTransport(input) {
  const attempt = input.attempt;
  const session = input.session;
  const serverToolClearingEnabled = false;
  const assertRunCurrent = resolveAdmittedRunActiveAssertion(attempt.admittedRunContext, input.abortSignal);
  session.agent.streamFn = wrapApiKey(session.agent.streamFn);
  return { serverToolClearingEnabled, compactionReplayEnabled: false };
}`;

test('verifies current metadata after esbuild renames shared native authority imports', async () => {
  const patched = patchAgentStream(transport, 'unused-runtime', 'gateway-bundle.mjs');
  const sources: Record<string, string> = {
    entry: `import 'fixture:other'; export { prepareEmbeddedAttemptTransport } from 'fixture:transport';`,
    other: `import { h as resolveAdmittedRunActiveAssertion } from 'authority';
      globalThis.otherResolver = resolveAdmittedRunActiveAssertion;`,
    transport: `import { h as resolveAdmittedRunActiveAssertion } from 'authority';
      ${patched}
      export { prepareEmbeddedAttemptTransport };`,
  };
  const bundle = (
    await build({
      entryPoints: ['fixture:entry'],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'node',
      external: ['authority'],
      plugins: [
        {
          name: 'native-transport-fixture',
          setup(build) {
            build.onResolve({ filter: /^fixture:/ }, args => ({
              path: args.path.slice('fixture:'.length),
              namespace: 'fixture',
            }));
            build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({
              contents: sources[args.path],
              loader: 'js',
            }));
          },
        },
      ],
    })
  ).outputFiles[0].text;
  expect(bundle).toMatch(/= resolveAdmittedRunActiveAssertion\d+\(/);
  expect(patchAgentStream(bundle, 'unused-runtime', 'gateway-bundle.mjs')).toBe(bundle);
  for (const invalid of [
    bundle.replace('purpose: "agent"', 'purpose: "context_compaction"'),
    bundle.replace('}, getModelMetadataRegistry);', '}, otherRegistry);'),
    bundle.replace('await readModelMetadataSession(', 'readModelMetadataSession('),
    bundle.replace(/(await readModelMetadataSession\(params, )\w+/u, '$1wrongReader'),
    bundle.replace(/(readModelMetadataSession\(params, \w+), params\.assertCurrent\)/u, '$1)'),
  ]) {
    expect(invalid).not.toBe(bundle);
    expect(() => patchAgentStream(invalid, 'unused-runtime', 'gateway-bundle.mjs')).toThrow(/partial model metadata delegate/);
  }
  for (const invalid of [
    bundle.replace('assertCurrent: assertRunCurrent', 'assertCurrent: () => {}'),
    bundle.replace('sessionId: attempt.sessionId', 'sessionId: "stale-session"'),
  ]) {
    expect(invalid).not.toBe(bundle);
    expect(() => patchAgentStream(invalid, 'unused-runtime', 'gateway-bundle.mjs')).toThrow(
      'installed model metadata lacks the admitted attempt bindings',
    );
  }
  const wrongSignal = bundle.replace('input.abortSignal', 'input.signal');
  expect(wrongSignal).not.toBe(bundle);
  expect(() => patchAgentStream(wrongSignal, 'unused-runtime', 'gateway-bundle.mjs')).toThrow(
    'transport authority is not bound to the admitted attempt and signal',
  );

  let revoked = false;
  const assertCurrent = () => {
    if (revoked) throw new Error('revoked');
  };
  const read = async (
    _scope: unknown,
    authority: () => void,
    consume: (value: unknown) => unknown,
  ) => {
    authority();
    return consume({ ok: true, value: { sessionId: 'child', parentSessionId: 'parent' } });
  };
  const readRegistry = () => ({ native: true });
  const wrapMetadata = vi.fn((stream: unknown, _facts: unknown, registry: typeof readRegistry) => {
    expect(registry).toBe(readRegistry);
    return stream;
  });
  const context = vm.createContext({
    module: { exports: {} },
    require: () => ({ h: () => assertCurrent }),
    withSessionEntryReadOnlyInWorker: read,
    wrapApiKey: (stream: unknown) => stream,
    getPluginRegistryForContext: readRegistry,
    readModelMetadataSession,
    wrapModelRequestMetadataStream: wrapMetadata,
  });
  vm.runInContext(transformSync(bundle, { format: 'cjs', target: 'node24' }).code, context);
  const input = {
    session: {
      agent: { streamFn: (_model: unknown, _context: unknown, options: unknown) => options },
    },
    attempt: {
      sessionId: 'child',
      sessionKey: 'agent:main:justdo:source',
      runId: 'run',
      model: { provider: 'builtin_models', api: 'openai-completions' },
    },
    sessionAgentId: 'main',
  };
  await context.module.exports.prepareEmbeddedAttemptTransport(input);
  const options = { onPayload: vi.fn() };
  expect(input.session.agent.streamFn({}, {}, options)).toBe(options);
  expect(wrapMetadata).toHaveBeenCalledWith(expect.any(Function), {
    sessionId: 'child', parentSessionId: 'parent', purpose: 'agent',
    modelProvider: 'builtin_models', modelApi: 'openai-completions',
    assertCurrent, takeUserInitiation: expect.any(Function),
  }, readRegistry);
  expect(wrapMetadata).toHaveBeenCalledTimes(1);
  revoked = true;
  await expect(context.module.exports.prepareEmbeddedAttemptTransport(input)).rejects.toThrow(
    'revoked',
  );
});

test.each(['', '2', '14'])(
  'retains the authority check when installing metadata around a compiled resolver suffix %s',
  suffix => {
    const compiled = transport.replaceAll(
      'resolveAdmittedRunActiveAssertion',
      `resolveAdmittedRunActiveAssertion${suffix}`,
    );
    const patched = patchAgentStream(compiled, 'unused-runtime', 'gateway-bundle.mjs');
    expect(patched).toContain('assertCurrent: assertRunCurrent');
    expect(patchAgentStream(patched, 'unused-runtime', 'gateway-bundle.mjs')).toBe(patched);
  },
);

test.each([
  transport.replace('resolveAdmittedRunActiveAssertion', 'unrelatedResolver'),
  transport.replace('resolveAdmittedRunActiveAssertion', 'resolveAdmittedRunActiveAssertionUnsafe'),
  transport.replace(
    'const assertRunCurrent',
    'const extra = resolveAdmittedRunActiveAssertion2(); const assertRunCurrent',
  ),
])('rejects missing or ambiguous native authority in a fresh bundle', source => {
  expect(() => patchAgentStream(source, 'unused-runtime', 'gateway-bundle.mjs')).toThrow(
    /authority assertion is (missing|ambiguous)/,
  );
});

test('does not admit compiled authority aliases in pinned native source', () => {
  const source = transport.replaceAll(
    'resolveAdmittedRunActiveAssertion',
    'resolveAdmittedRunActiveAssertion14',
  );
  expect(() => patchAgentStream(source, 'unused-runtime', 'worker.mjs')).toThrow(
    /authority assertion is missing/,
  );
});
