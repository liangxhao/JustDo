import { expect, test } from 'vitest';

import type { ToolItem } from '../chat-transcript-state';
import { fileToolCode, fileToolPatch } from './file-tool-presentation';
const tool = (name: string, input: unknown, output = ''): ToolItem => ({
  name,
  input,
  output,
  type: 'tool',
  status: 'completed',
  id: 't',
  toolCallId: 't',
  runId: 'r',
  firstSeq: 1,
  lastSeq: 2,
  startedAt: 1,
  updatedAt: 2,
});
test('renders only returned read content and leaves missing files as raw results', () => {
  const json = '{"kind":"text","content":"const x = 1;"}';
  expect(fileToolCode(tool('read', { path: 'a.json' }, json), true)?.text).toBe(json);
  expect(
    fileToolCode(
      { ...tool('read', { path: 'a.ts' }), presentation: { fileRead: { kind: 'not_found' } } },
      true,
    ),
  ).toBeNull();
  expect(
    fileToolCode({ ...tool('read', { path: 'a.ts' }, 'error'), status: 'failed' }, true),
  ).toBeNull();
});
test.each(['dispatch_action', 'tool_call'])('recognizes a core file tool through %s', dispatcher => {
  expect(
    fileToolCode(
      tool(dispatcher, { id: 'openclaw:core:write', args: { path: 'a.ts', content: '' } }),
      false,
    )?.text,
  ).toBe('');
  expect(
    fileToolCode(
      tool(dispatcher, { id: 'third:write', args: { path: 'a.ts', content: 'x' } }),
      false,
    ),
  ).toBeNull();
});
test('groups patch operations without inventing deleted file contents', () => {
  const patch = [
    '*** Begin Patch',
    '*** Add File: a.ts', '+hello', '+',
    '  *** Update File: b.ts  ', '  *** Move to: c.ts  ', ' \t',
    '@@ location', '-old', '+new',
    '@@', '-same', '+same', '*** End of File',
    '*** Delete File: d.ts', '*** End Patch', '',
  ].join('\n');
  expect(fileToolPatch(tool('apply_patch', { input: patch }))).toMatchObject([
    { path: 'a.ts', operation: 'Add', diff: { addedCount: 2, hunks: [{
      lines: [{ kind: 'added', text: 'hello' }, { kind: 'added', text: '' }],
    }] } },
    { path: 'b.ts', operation: 'Update', moveTo: 'c.ts', diff: { addedCount: 2, removedCount: 2, hunks: [
      { label: '@@ location', lines: [{ kind: 'removed', text: 'old' }, { kind: 'added', text: 'new' }] },
      { label: '@@', endOfFile: true, lines: [{ kind: 'removed', text: 'same' }, { kind: 'added', text: 'same' }] },
    ] } },
    { path: 'd.ts', operation: 'Delete', diff: { hunks: [] } },
  ]);
  expect(
    fileToolPatch(tool('apply_patch', { input: patch.replace('*** Begin Patch', 'bad') })),
  ).toBeNull();
  expect(fileToolPatch(tool('apply_patch', { input: patch.replace('*** End Patch', '') }))).toBeNull();
});

test.each([
  ['an unmarked line in a new file', ['*** Add File: a.ts', '+first', '', '+second']],
  ['a move after the first line of an update', ['*** Update File: a.ts', '', '*** Move to: b.ts', '-old', '+new']],
] as const)('keeps %s in the raw input', (_description, body) => {
  const input = ['*** Begin Patch', ...body, '*** End Patch'].join('\n');
  expect(fileToolPatch(tool('apply_patch', { input }))).toBeNull();
});

test('replaces a partial patch projection when the same live tool receives complete input', () => {
  const pending = tool('apply_patch', { input: '*** Begin Patch\n*** Update File: a.ts\n*** End Patch' });
  expect(fileToolPatch(pending)).toBeNull();

  pending.input = { input: '*** Begin Patch\n*** Update File: a.ts\n-old\n+new\n*** End Patch' };
  expect(fileToolPatch(pending)?.[0].diff).toMatchObject({
    addedCount: 1,
    removedCount: 1,
  });
});

test('shares the patch preview budget across all files in a native wrapped call', () => {
  const input = ['<<\'EOF\'', '*** Begin Patch', ...Array.from({ length: 45 }, (_, index) => [
    '*** Add File: file-' + index,
    ...Array.from({ length: 20 }, (_, line) => '+line ' + line),
  ]).flat(), '*** End Patch', 'EOF'].join('\r\n');
  const files = fileToolPatch(tool('tool_call', { id: 'openclaw:core:apply_patch', args: { input } }))!;
  const views = files.map(file => file.diff);
  const hunks = views.flatMap(view => view.hunks);

  expect(files).toHaveLength(45);
  expect(views.every(view => view.addedCount === 20)).toBe(true);
  expect(hunks).toHaveLength(40);
  expect(hunks.flatMap(hunk => hunk.lines)).toHaveLength(600);
  expect(views.at(-1)?.hunks[0].lines.at(-1)?.text).toBe('line 19');
});

test('highlights the exact read output even when native details contain another projection', () => {
  const output = 'line one\r\nline two\n[truncated]';
  const read = { ...tool('read', { path: 'a.ts' }, output), presentation: { fileRead: { kind: 'truncated' as const, content: 'line one' } } };
  expect(fileToolCode(read, true)?.text).toBe(output);
});
