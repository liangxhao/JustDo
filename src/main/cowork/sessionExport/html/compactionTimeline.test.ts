import { expect, test } from 'vitest';

import { createSessionExportCompactionIndex, hasSessionExportCompaction } from './compactionTimeline';

const native = { role: 'system', __openclaw: { kind: 'compaction' } };
const status = (phase: string) => ({ role: 'system', __openclaw: { kind: 'compaction-status', phase } });
const answer = { role: 'assistant', content: 'The report is ready.' };

test('folds only settled compaction before a readable reply in the same display segment', () => {
  const rows = [native, status('in-progress'), status('unconfirmed'), status('completed'), status('failed'),
    status('aborted'), status('skipped'), { role: 'system', __openclaw: { kind: 'compaction-skipped' } }, answer, native];
  const index = createSessionExportCompactionIndex();
  rows.forEach(index.add);

  expect(rows.flatMap((_, position) => index.folds(position) ? [position] : [])).toEqual([0, 3, 4, 5, 6, 7]);
  expect(hasSessionExportCompaction(rows[1])).toBe(true);
  expect(hasSessionExportCompaction(answer)).toBe(false);
});

test('leaves compaction visible while the only following assistant rows are silent, media, commentary or hidden', () => {
  const filters = [
    'NO_REPLY', 'HEARTBEAT_OK', '<think>Working privately</think>',
    '[[audio_as_voice]]\nMEDIA:voice.wav', '1. MEDIA:report.pdf\nNO_REPLY',
    '[embed ref="report" /]', '[embed url="https://example.test/report"]Fallback inside card[/embed]\nNO_REPLY',
  ].map(content => ({ role: 'assistant', content }));
  const rows = [native, ...filters, { ...answer, phase: 'commentary' },
    { ...answer, openclawStreamFallback: { source: 'segment' } }, { ...answer, stopReason: 'toolUse' },
    { ...answer, display: false },
    { ...answer, provenance: { kind: 'inter_session', sourceTool: 'sessions_send' } },
    { role: 'assistant', content: [
      { type: 'text', text: 'NO_REPLY' }, { type: 'thinking', thinking: 'Working privately' },
      { type: 'output_text', text: 'NO_REPLY' }, { type: 'attachment', url: './report.pdf' },
      { type: 'text', text: 'HEARTBEAT_OK' },
    ] }];
  const index = createSessionExportCompactionIndex();
  rows.forEach(index.add);
  expect(index.folds(0)).toBe(false);

  index.add({ role: 'assistant', content: [{ type: 'output_text', text: 'Delivered [embed ref="report" /]' }] }, rows.length);
  expect(index.folds(0)).toBe(true);
});

test('does not fold across ordinary visible user, system, failure or phase boundaries', () => {
  const boundaries = [
    { role: 'user', content: 'Another request' },
    { role: 'system', content: 'System note' },
    { role: 'custom', customType: 'run-failed-before-reply', content: 'Failed' },
    { role: 'system', __openclaw: { kind: 'reset', planImplementation: true } },
  ];
  for (const boundary of boundaries) {
    const index = createSessionExportCompactionIndex();
    [native, boundary, answer].forEach(index.add);
    expect(index.folds(0)).toBe(false);
  }

  const index = createSessionExportCompactionIndex();
  [native, { role: 'system', display: false }, answer].forEach(index.add);
  expect(index.folds(0)).toBe(true);
  index.clear();
  expect(index.folds(0)).toBe(false);
});

test('retained interrupted replies can anchor compaction, while added failure fallback text cannot', () => {
  for (const stopReason of ['error', 'aborted']) {
    const index = createSessionExportCompactionIndex();
    const partial = {
      ...answer, stopReason,
      ...(stopReason === 'error' ? {
        sessionExportFailure: { detail: 'Provider interrupted generation', emptyContent: false, restoredPartial: true },
      } : {}),
    };
    [native, partial].forEach(index.add);
    expect(index.folds(0)).toBe(true);
  }

  const index = createSessionExportCompactionIndex();
  const fallback = {
    role: 'assistant', stopReason: 'error', content: 'Generated error summary',
    sessionExportFailure: { detail: 'Provider did not reply', emptyContent: true },
  };
  [native, fallback, answer].forEach(index.add);
  expect(index.folds(0)).toBe(false);
});
