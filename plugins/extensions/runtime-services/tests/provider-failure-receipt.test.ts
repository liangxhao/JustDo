import { expect, test } from 'vitest';

import { collectProviderFailureReceiptDetails } from '../provider-failure-receipt';

const receipt = {
  type: 'custom_message', customType: 'run-failed-before-reply', display: true,
  id: 'receipt', parentId: 'final-attempt',
  details: { runId: 'run', cause: { provider: 'fixture', failoverReason: 'server_error' } },
};
const source = {
  role: 'assistant', stopReason: 'error', provider: 'fixture', __openclaw: { runId: 'run' },
  errorMessage: '500 Parsed provider message',
  errorBody: JSON.stringify({ message: 'Model failed to load.\nAuthorization:\u200b secret-value', extra: 'private' }),
};
const requested = new Set(['receipt']);
const redact = (text: string) => text.replace(/(Authorization:\s+)secret-value/u, '$1***');

test('projects only the sanitized reason of the receipt’s exact parent attempt', () => {
  const details = collectProviderFailureReceiptDetails([receipt], [
    { entryId: 'final-attempt', message: source },
    { entryId: 'other-attempt', message: { ...source, errorBody: '{"message":"Different attempt"}' } },
  ], requested, redact);

  expect(details).toEqual({
    receipt: { runId: 'run', httpStatus: 500, providerMessage: 'Model failed to load. Authorization: ***' },
  });
});

test('keeps the generic notice when the provider failure is missing or belongs elsewhere', () => {
  for (const [entryId, message] of [
    ['other-attempt', source],
    ['final-attempt', { ...source, __openclaw: { runId: 'other-run' } }],
    ['final-attempt', { ...source, provider: 'other-provider' }],
    ['final-attempt', { ...source, errorBody: '{"message":"incomplete', errorMessage: '500 {"message":"incomplete' }],
  ] as const) {
    expect(collectProviderFailureReceiptDetails([receipt], [{ entryId, message }], requested, redact))
      .toEqual({});
  }
});

test('recovers the sanitized first line when native redaction has replaced the structured body', () => {
  const message = {
    ...source,
    errorBody: '[Malformed diagnostic JSON redacted]',
    errorMessage: '500 Model paused. Authorization:\u200b secret-value.\u2028Private diagnostic metadata',
  };
  const details = collectProviderFailureReceiptDetails([receipt], [{ entryId: 'final-attempt', message }], requested, redact);

  expect(details.receipt).toEqual({ runId: 'run', httpStatus: 500, providerMessage: 'Model paused. Authorization: ***.' });
});
