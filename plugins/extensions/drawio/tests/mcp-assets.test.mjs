import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { build } from 'esbuild';

const result = await build({
  entryPoints: [resolve(import.meta.dirname, '../editor-files.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { openEditorAssets, readDrawioApp, validateDrawioExport } = await import(
  'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64')
);

test('the hashed Draw.io App wrapper is readable by the Host and private to its MCP resource', async () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'drawio-app-'));
  const app = Buffer.from('<!doctype html><title>Draw.io App</title>');
  const editor = Buffer.from('<!doctype html><title>Offline editor</title>');
  const header = Buffer.from('DRAWIO1\n');
  const record = (offset, data) => ({ offset, size: data.length, sha256: createHash('sha256').update(data).digest('hex') });
  const pack = join(directory.path, 'public.pack');
  writeFileSync(pack, Buffer.concat([header, app, editor]));
  writeFileSync(join(directory.path, 'integrity.json'), JSON.stringify({
    'app.html': record(header.length, app),
    'editor/index.html': record(header.length + app.length, editor),
  }));

  assert.equal(await readDrawioApp(directory.path), app.toString());
  const assets = await openEditorAssets(directory.path);
  try {
    const served = await fetch(new URL('editor/index.html', assets.base));
    assert.equal(await served.text(), editor.toString());
    const privateWrapper = await fetch(new URL('app.html', assets.base));
    assert.equal(privateWrapper.status, 404);
  } finally {
    assets.http.close();
    assets.http.closeAllConnections();
  }

  const tampered = Buffer.concat([header, Buffer.alloc(app.length, 0x20), editor]);
  writeFileSync(pack, tampered);
  await assert.rejects(() => readDrawioApp(directory.path), /resource unavailable/);
});

test('Draw.io native export accepts large local XML and rejects unsafe SVG or mismatched bytes', () => {
  const diagram = Buffer.from('<mxfile><diagram>' + 'a'.repeat(2 * 1024 * 1024) + '</diagram></mxfile>');
  assert.doesNotThrow(() => validateDrawioExport('drawio', diagram));
  assert.throws(() => validateDrawioExport('drawio', Buffer.from('<!DOCTYPE mxfile><mxfile/>')));
  assert.throws(() => validateDrawioExport('svg', Buffer.from('<svg><script>alert(1)</script></svg>')));
  assert.throws(() => validateDrawioExport('png', diagram));
});
