import { expect, test, vi } from 'vitest';

import {
  readSessionExportHistory,
  type SessionExportHistoryPageProjection,
  type SessionExportHistoryRequest,
} from '../history';
import { enrichSessionExportCompactions } from './historyCompactions';

const sessionKey = 'agent:main:compaction-source';
const sessionId = 'compacted-physical-source';
const sessionInfo = { key: sessionKey, sessionId };

const marker = (id: string, fields: Record<string, unknown> = {}) => ({
  role: 'system', content: [], __openclaw: { kind: 'compaction', id, ...fields },
});

async function readProjectedPage(
  messages: unknown[],
  request: SessionExportHistoryRequest,
  projectPage?: SessionExportHistoryPageProjection,
) {
  const output: unknown[] = [];
  await readSessionExportHistory({
    sessionKey,
    projectPage,
    request: (method, params) => method !== 'chat.history' ? request(method, params) : Promise.resolve(params.cursor
      ? { kind: 'delta', deltaCursor: 'verified', sessionInfo, messages: [] }
      : { sessionKey, sessionId, sessionInfo, messages, totalMessages: messages.length,
        hasMore: false, deltaCursor: 'snapshot' }),
    onPage: async messages => { output.push(...messages); },
  });
  return output;
}

test('enriches only visible original compaction markers requested in the exact physical session', async () => {
  const first = marker('first', { tokensBefore: 500 });
  const omitted = marker('omitted', { tokensBefore: 700 });
  const complete = marker('complete', { summary: 'Existing public summary', tokensAfter: 0 });
  const status = marker('status', { kind: 'compaction-status', phase: 'failed', reason: 'Public failure' });
  const hidden = { ...marker('hidden'), display: false };
  const authored = { ...marker('authored'), role: 'user' };
  const request = vi.fn<SessionExportHistoryRequest>().mockResolvedValue({
    sessionId, toolInputs: {}, truncated: true, compactionDetails: {
      first: {
        summary: 'Compare the next report.\n\napiKey: synthetic-private-token',
        tokensBefore: 600, tokensAfter: 170, debug: 'Private debug field',
      },
      status: { summary: 'Do not attach details to a status marker' },
      hidden: { summary: 'Do not query a hidden source' },
    },
  });
  const messages = [first, omitted, complete, status, hidden, authored];

  expect(await readProjectedPage(messages, request)).toEqual([first, omitted, complete, status, authored]);
  expect(request).not.toHaveBeenCalled();

  const output = await readProjectedPage(messages, request, enrichSessionExportCompactions);

  expect(request).toHaveBeenCalledExactlyOnceWith('runtimeServices.historyDetails', {
    sessionKey, sessionId, compactionEntryIds: ['first', 'omitted'],
  });
  expect(output).toEqual([
    marker('first', {
      summary: 'Compare the next report.\n\napiKey: synthetic-private-token', tokensBefore: 500, tokensAfter: 170,
    }),
    omitted, complete, status, authored,
  ]);
});

test('preserves the admitted compaction on missing or malformed details and fences native replacement', async () => {
  const rows = [marker('source', { tokensBefore: 1200 })];
  const request = vi.fn<SessionExportHistoryRequest>()
    .mockRejectedValueOnce(new Error('Optional detail not available'))
    .mockResolvedValueOnce({ sessionId, toolInputs: {}, compactionDetails: { source: { tokensAfter: '12' } } })
    .mockResolvedValueOnce({ toolInputs: {}, compactionDetails: { source: { summary: 'No scoped identity' } } })
    .mockResolvedValueOnce({ sessionId: 'other-source', toolInputs: {}, compactionDetails: {} })
    .mockResolvedValueOnce({ status: 'changed' });

  for (let index = 0; index < 3; index++) {
    expect(await readProjectedPage(rows, request, enrichSessionExportCompactions)).toEqual(rows);
  }
  for (let index = 0; index < 2; index++) {
    await expect(readProjectedPage(rows, request, enrichSessionExportCompactions))
      .rejects.toMatchObject({ reason: 'history_changed' });
  }
});
