import { expect, test } from 'vitest';

import { pairSessionExportProcessParts, type SessionExportToolPart } from './processItems';

test('pairs interleaved tool results by ID and preserves invocation order and process parts', () => {
  const callA: SessionExportToolPart = {
    kind: 'tool', phase: 'call', id: 'tool-a', runId: 'run', title: 'Read', body: 'first input',
  };
  const callB: SessionExportToolPart = {
    kind: 'tool', phase: 'call', id: 'tool-b', runId: 'run', title: 'Write', body: 'second input',
  };
  const resultB: SessionExportToolPart = {
    kind: 'tool', phase: 'result', id: 'tool-b', title: 'Write', body: 'second output', status: 'cancelled',
  };
  const resultA: SessionExportToolPart = {
    kind: 'tool', phase: 'result', id: 'tool-a', runId: 'run', title: 'Read', body: 'first output', status: 'failed',
  };
  const commentary = { kind: 'process', html: 'thinking' } as const;

  expect(pairSessionExportProcessParts([callA, commentary, callB, resultB, resultA])).toEqual([
    { kind: 'tool', title: callA.title, call: callA, result: resultA },
    commentary,
    { kind: 'tool', title: callB.title, call: callB, result: resultB },
  ]);
});

test('leaves ambiguous, conflicting, ID-less and result-before-call rows separate', () => {
  const before: SessionExportToolPart = {
    kind: 'tool', phase: 'result', id: 'shared', title: 'Read', body: 'earlier result',
  };
  const first: SessionExportToolPart = {
    kind: 'tool', phase: 'call', id: 'shared', runId: 'first-run', title: 'Read', body: 'first input',
  };
  const second: SessionExportToolPart = {
    kind: 'tool', phase: 'call', id: 'shared', runId: 'second-run', title: 'Read', body: 'second input',
  };
  const ambiguous: SessionExportToolPart = { ...before, body: 'ambiguous result' };
  const conflicting: SessionExportToolPart = { ...before, body: 'unrelated result', runId: 'other-run' };
  const idless: SessionExportToolPart = { kind: 'tool', phase: 'result', title: 'Read', body: 'result without ID' };
  const exact: SessionExportToolPart = { ...before, body: 'second result', runId: 'second-run' };

  expect(pairSessionExportProcessParts([before, first, second, ambiguous, conflicting, idless, exact])).toEqual([
    { kind: 'tool', title: before.title, result: before },
    { kind: 'tool', title: first.title, call: first },
    { kind: 'tool', title: second.title, call: second, result: exact },
    { kind: 'tool', title: ambiguous.title, result: ambiguous },
    { kind: 'tool', title: conflicting.title, result: conflicting },
    { kind: 'tool', title: idless.title, result: idless },
  ]);
});
