import { expect, test, vi } from 'vitest';

import {
  readSessionExportHistory,
  type SessionExportHistoryPageProjection,
  type SessionExportHistoryRequest,
} from '../history';
import { enrichSessionExportFailures, readSessionExportFailure } from './historyFailures';

const sessionKey = 'agent:main:worktree:source';
const sessionId = 'physical-source';
const sessionInfo = { key: sessionKey, sessionId };

const failed = (id: string, content: unknown) => ({
  role: 'assistant', stopReason: 'error', content, __openclaw: { id, runId: `run-${id}` },
});

async function readPage(
  messages: unknown[],
  request: SessionExportHistoryRequest,
  projectPage?: SessionExportHistoryPageProjection,
) {
  const output: unknown[] = [];
  const rpc = vi.fn<SessionExportHistoryRequest>((method, params) => {
    if (method !== 'chat.history') return request(method, params);
    return Promise.resolve(params.cursor
      ? { kind: 'delta', deltaCursor: 'checked', sessionInfo, messages: [] }
      : { sessionKey, sessionId, sessionInfo, messages, totalMessages: messages.length,
        hasMore: false, deltaCursor: 'snapshot' });
  });
  await readSessionExportHistory({
    sessionKey, request: rpc, projectPage,
    onPage: async (rows) => { output.push(...rows); },
  });
  return output;
}

test('requests failure details only for admitted physical history in the HTML projection', async () => {
  const empty = { ...failed('first', 'Public Gateway summary.'), error: 'raw diagnostics' };
  const hidden = failed('hidden', 'Plugin-hidden failure');
  const unrelated = { role: 'user', content: 'user content', sessionExportFailure: {
    emptyContent: true, detail: 'untrusted metadata',
  } };
  const request = vi.fn<SessionExportHistoryRequest>().mockResolvedValue({
    sessionId,
    truncated: true,
    failureDetails: { first: { errorMessage: 'HTTP 401', emptyContent: true } },
  });

  const messages = [empty, hidden, unrelated];
  expect(await readPage(messages, request)).toEqual(messages);
  expect(request).not.toHaveBeenCalled();

  const output = await readPage(messages, request, (rows, scope) =>
    enrichSessionExportFailures(rows.filter(row => row !== hidden), scope));

  expect(request).toHaveBeenCalledExactlyOnceWith('runtimeServices.historyDetails', {
    sessionKey, sessionId, failureMessageIds: ['first'], includeFailurePartialContent: true,
  });
  expect(output.map(readSessionExportFailure)).toEqual([
    { detail: 'HTTP 401', emptyContent: true, summary: 'Public Gateway summary.' }, undefined,
  ]);
  expect(output[1]).toEqual({ role: 'user', content: 'user content' });
});

test('restores a matching text-only partial and keeps visible carriers and split source rows', async () => {
  const text = failed('text', 'Generic text');
  const wrongRun = failed('wrong-run', 'Keep existing reason-independent text');
  const media = { ...failed('media', 'MEDIA: /work/chart.png'), attachments: [{ url: '/work/output.pdf' }] };
  const before = { ...failed('split', 'Existing commentary'), stopReason: 'toolUse' };
  const after = { ...failed('split', [{ type: 'toolResult', content: 'Tool output' }]), activity: [{}] };
  const partial = (runId: string) => ({ runId, truncated: false, content: [
    { type: 'thinking', thinking: 'Recovered thought' }, { type: 'text', text: 'Recovered text' },
  ] });
  const request = vi.fn<SessionExportHistoryRequest>().mockResolvedValue({ sessionId, failureDetails: {
    text: { errorMessage: 'Text error', emptyContent: false, partialContent: partial('run-text') },
    'wrong-run': { errorMessage: 'Wrong-run error', emptyContent: false, partialContent: partial('other') },
    media: { errorMessage: 'Media error', emptyContent: true },
    split: { errorMessage: 'Split error', emptyContent: false, partialContent: partial('run-split') },
  } });

  const output = await readPage([text, wrongRun, media, before, after], request, enrichSessionExportFailures);

  expect(output[0]).toMatchObject({ content: partial('run-text').content });
  expect(output.slice(1)).toMatchObject([wrongRun, media, before, after]);
  expect(output.map(readSessionExportFailure)).toEqual([
    { emptyContent: false, detail: 'Text error', restoredPartial: true },
    { emptyContent: false, detail: 'Wrong-run error' },
    { emptyContent: false, detail: 'Media error' },
    undefined,
    { emptyContent: false, detail: 'Split error' },
  ]);
});

test('keeps public fallback on an optional lookup failure but rejects a changed physical incarnation', async () => {
  const rows = [failed('source', 'Public history fallback')];
  const request = vi.fn<SessionExportHistoryRequest>()
    .mockRejectedValueOnce(new Error('Optional RPC unavailable'))
    .mockResolvedValueOnce({ sessionId: 'other-physical-session', failureDetails: {
      source: { errorMessage: 'Other conversation', emptyContent: true },
    } });

  expect(await readPage(rows, request, enrichSessionExportFailures)).toEqual(rows);
  await expect(readPage(rows, request, enrichSessionExportFailures)).rejects.toMatchObject({ reason: 'history_changed' });
});
