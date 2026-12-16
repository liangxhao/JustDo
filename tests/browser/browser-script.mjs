import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '../..');
const entry = join(root, 'src/main/browser/agent');
let scratch;
let evaluate;

before(async () => {
  const directory = join(root, 'build');
  mkdirSync(directory, { recursive: true });
  scratch = mkdtempDisposableSync(join(directory, 'browser-script-'));
  await Promise.all([
    build({ entryPoints: [join(entry, 'browser-script.ts')], platform: 'node', bundle: true,
      format: 'cjs', outfile: join(scratch.path, 'browser.cjs') }),
    build({ entryPoints: [join(entry, 'browser-script-worker.ts')], platform: 'node', bundle: true,
      packages: 'external', format: 'esm', outfile: join(scratch.path, 'browser-script-worker.mjs') }),
  ]);
  evaluate = (await import(pathToFileURL(join(scratch.path, 'browser.cjs')))).default.evaluateBrowserScript;
});
after(() => scratch?.remove());

test('browser scripts compute on detached snapshot data with ECMAScript built-ins alone', async () => {
  const page = JSON.parse('{"rows":[["東京",24],["杭州",12],["成都",6]],"__proto__":{"kind":"report"}}');
  const result = await evaluate(`({ rows, __proto__ }) => ({
    retained: rows.filter(([, value]) => value > 10).map(([city, value]) => city + ' ' + value),
    marker: __proto__.kind,
    capabilities: [typeof window, typeof document, typeof fetch, typeof require, typeof process, typeof os, typeof std]
  })`, page);
  assert.deepEqual(result, {
    retained: ['東京 24', '杭州 12'],
    marker: 'report',
    capabilities: Array(7).fill('undefined'),
  });
});

test('browser scripts return bounded synchronous JSON results', async () => {
  await assert.rejects(evaluate('async () => 42', {}), { code: 'BROWSER_SCRIPT_INVALID' });
  await assert.rejects(evaluate('() => import("node:fs")', {}), { code: 'BROWSER_SCRIPT_INVALID' });
  await assert.rejects(evaluate('() => { const value = {}; value.self = value; return value; }', {}),
    { code: 'BROWSER_SCRIPT_INVALID' });
  await assert.rejects(evaluate('() => new ArrayBuffer(12 * 1024 * 1024).byteLength', {}),
    { code: 'BROWSER_SCRIPT_INVALID' });
  await assert.rejects(evaluate('() => "文".repeat(12000)', {}), { code: 'BROWSER_SCRIPT_LIMIT' });
  await assert.rejects(evaluate('input => input', 'x'.repeat(256 * 1024)), { code: 'BROWSER_SCRIPT_LIMIT' });
});

test('browser scripts interrupt runaway work during result serialization and honor cancellation', async () => {
  await assert.rejects(evaluate('() => ({ get value() { while (true) {} } })', {}),
    { code: 'BROWSER_SCRIPT_TIMEOUT' });
  const controller = new globalThis.AbortController();
  const result = evaluate('() => { while (true) {} }', {}, controller.signal);
  controller.abort();
  await assert.rejects(result, { code: 'BROWSER_SCRIPT_CANCELLED' });
  assert.equal(await evaluate('({ value }) => value * 2', { value: 21 }), 42);
});
