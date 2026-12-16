import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  outputPageChars, outputPageRanges, patchToolView, readableToolArguments, readableToolResult, terminalDisplay, toolArguments,
  writePreviewLanguage,
} from '../../src/renderer/features/cowork/components/chat/tool-reader-data.ts';

test('Write uses an editor preview for code and configuration while prose uses the text preview', () => {
  assert.equal(writePreviewLanguage('project\\build.bash'), 'bash');
  assert.equal(writePreviewLanguage('project/server.conf'), 'plaintext');
  assert.equal(writePreviewLanguage('project/index.htm'), 'xml');
  assert.equal(writePreviewLanguage('project/Dockerfile'), 'dockerfile');
  for (const path of ['notes.txt', 'README.md', 'unknown.dat']) assert.equal(writePreviewLanguage(path), undefined);
});

test('a successful read uses the file path to style the original result', () => {
  const text = 'export const answer = 42;\n';
  const fields = toolArguments('{"file_path":"src/file.ts","offset":1}');
  assert.deepEqual(readableToolResult(text, 'read', fields, true), { text, language: 'typescript' });
  assert.deepEqual(readableToolResult(text, 'read', fields, false), { text, language: undefined });
  assert.deepEqual(readableToolResult(text, 'read', undefined, true), { text, language: undefined });
  assert.deepEqual(readableToolResult(text, 'pwsh', undefined, true), { text, terminal: true });
});

test('tool pages reconstruct the full source without splitting surrogate pairs or CRLF', () => {
  const firstPage = 'x'.repeat(outputPageChars - 1);
  for (const suffix of ['🚲end', '\r\nend']) {
    const text = firstPage + suffix;
    const ranges = outputPageRanges(text);
    assert.deepEqual(ranges, [[0, firstPage.length], [firstPage.length, text.length]]);
    assert.equal(ranges.map(([start, end]) => text.slice(start, end)).join(''), text);
  }
  const firstLine = firstPage.slice(0, -4) + '\n';
  const text = firstLine + 'y'.repeat(outputPageChars);
  assert.deepEqual(outputPageRanges(text), [[0, firstLine.length], [firstLine.length, text.length]]);
});

test('patch preview uses submitted hunks and does not invent deleted file contents', () => {
  const input = [
    '*** Begin Patch',
    '*** Update File: src/old.ts',
    '*** Move to: src/new.ts',
    '@@ function example()',
    '   exact indented context',
    '-  previous();',
    '+  next();',
    '@@',
    '+  tail();',
    '*** End of File',
    '*** Add File: new.txt',
    '+First',
    '+',
    '*** Delete File: obsolete.txt',
    '*** End Patch',
    '',
  ].join('\r\n');
  const { files } = patchToolView(input);
  assert.deepEqual(files.map(file => [file.kind, file.path, file.moveTo]), [
    ['update', 'src/old.ts', 'src/new.ts'], ['add', 'new.txt', undefined], ['delete', 'obsolete.txt', undefined],
  ]);
  assert.deepEqual(files[0].anchors, ['function example()', undefined]);
  assert.deepEqual(files[0].hunks.map(hunk => hunk.lines), [
    ['   exact indented context', '-  previous();', '+  next();'], ['+  tail();'],
  ]);
  assert.deepEqual(files[1].hunks[0].lines, ['+First', '+']);
  assert.deepEqual(files[2].hunks, []);
  assert.equal(JSON.parse(readableToolArguments(undefined, undefined, { kind: 'patch', content: input })).input, input);
});

test('long patch hunks preserve their ends and exact counts within the line budget', () => {
  const input = '*** Begin Patch\n*** Add File: code.ts\n' +
    Array.from({ length: 601 }, (_, index) => '+line ' + index + '\n').join('') + '*** End Patch';
  const { files: [file] } = patchToolView(input);
  const [hunk] = file.hunks;
  assert.equal(file.added, 601);
  assert.equal(file.removed, 0);
  assert.equal(hunk.omittedAt, 300);
  assert.equal(hunk.lines.length, 599);
  assert.equal(hunk.lines[0], '+line 0');
  assert.equal(hunk.lines.at(-1), '+line 600');
  assert.equal(JSON.parse(readableToolArguments(undefined, undefined, { kind: 'patch', content: input })).input, input);
  assert.equal(patchToolView('*** Begin Patch\n*** Update File: file.txt\n*** End Patch'), undefined);
});

test('patches with many hunks share the head and tail rendering budget across files', () => {
  const sections = ['first', 'second'].map(name => '*** Update File: ' + name + '.txt\n' +
    Array.from({ length: 21 }, (_, index) => '@@ ' + name + index + '\n-old\n+new\n').join(''));
  const { files } = patchToolView('*** Begin Patch\n' + sections.join('') + '*** End Patch');
  assert.deepEqual(files.map(file => [file.hunks.length, file.omittedHunks, file.added, file.removed]),
    [[21, 0, 21, 21], [19, 2, 21, 21]]);
  assert.deepEqual(files[1].anchors.slice(8, 11), ['second8', 'second11', 'second12']);
});

test('terminal styling strips control payloads, keeps display text and bounds style spans', () => {
  const read = terminalDisplay('\x1b[1;31mred\x1b[0m \x1b]8;;https://example.invalid\x07Label\x1b]8;;\x07\x1b[2J!\r\n');
  assert.equal(read.text, 'red Label!\r\n');
  assert.deepEqual(read.spans, [{ start: 0, end: 3, color: '#f92672', bold: true }]);
  assert.equal(terminalDisplay('public\x1b]8;;unterminated').text, 'public');
  const long = terminalDisplay('\x1b[32ma'.repeat(5_000));
  assert.equal(long.text, 'a'.repeat(5_000));
  assert.equal(long.spans.length, 4_096);
});
