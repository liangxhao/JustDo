import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

import { parseJsonSource, tableToTsv } from '../../src/renderer/features/cowork/components/chat/markdown-reader-data.ts';
import { markdownDiagramWithinLimits } from '../../src/shared/markdown/mermaid.ts';

const { outputFiles } = await build({
  entryPoints: ['src/shared/markdown/codeHighlighting.ts'],
  bundle: true, write: false, format: 'esm', platform: 'node', target: 'node24',
});
const { highlightCode } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

test('the JSON reader preserves duplicate keys and exact primitive spelling', () => {
  const source = String.raw`{"value":9007199254740993123,"value":"\u0061","range":[1.200e-7]}`;
  const tree = parseJsonSource(source);
  assert.deepEqual(tree.children.map(node => [node.label, source.slice(node.start, node.end)]), [
    ['"value"', '9007199254740993123'],
    ['"value"', String.raw`"\u0061"`],
    ['"range"', '[1.200e-7]'],
  ]);
  assert.equal(parseJsonSource('{"value":1,}'), null);
  assert.equal(parseJsonSource('['.repeat(42) + '0' + ']'.repeat(42)), null);
});

test('TSV output escapes embedded quotes, tabs and line breaks', () => {
  const table = { rows: [
    { cells: [{ textContent: 'Name' }, { textContent: 'Value' }] },
    { cells: [{ textContent: 'A\tB' }, { textContent: 'line\n"quoted"' }] },
  ] };
  assert.equal(tableToTsv(table), 'Name\tValue\n"A\tB"\t"line\n""quoted"""');
});

test('code highlighting recognizes Windows shell and Docker aliases and escapes unknown languages', () => {
  assert.match(highlightCode('Get-ChildItem | Where-Object { $_.Length -gt 0 }', 'pwsh'), /hljs-built_in/);
  assert.match(highlightCode('FROM example.local/base\nRUN echo hello', 'docker'), /hljs-keyword/);
  assert.equal(highlightCode('<b>example</b>', 'constructor'), '&lt;b&gt;example&lt;/b&gt;');
});

test('diagram source checks keep normal definitions and reject oversized or external content', () => {
  assert.equal(markdownDiagramWithinLimits('flowchart TD\nA --> B'), true);
  assert.equal(markdownDiagramWithinLimits('flowchart TD\n' + 'A --> B\n'.repeat(400)), false);
  assert.equal(markdownDiagramWithinLimits('A'.repeat(20_001)), false);
  assert.equal(markdownDiagramWithinLimits('flowchart TD\nA[https://example.invalid/image.png]'), false);
});
