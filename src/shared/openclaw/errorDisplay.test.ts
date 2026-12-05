import { describe, expect, test } from 'vitest';

import { appendErrorDisplayDetail, readErrorDisplayMessage } from './errorDisplay';

describe('error display details', () => {
  test.each([
    'Provider finish_reason: content_filter',
    'Provider finish_reason: unsupported_terminal',
    'Selected deployment is paused',
  ])('adds a provider-neutral cause to generic copy: %s', detail => {
    expect(
      appendErrorDisplayDetail('⚠️ Agent run failed (model: provider/model).', detail),
    ).toContain(detail);
    expect(appendErrorDisplayDetail('', detail)).toBe(detail);
    expect(
      appendErrorDisplayDetail('The agent run failed before producing a reply.', detail),
    ).toContain(detail);
  });

  test('preserves classified guidance, avoids duplicates and bounds supplemental text', () => {
    expect(
      appendErrorDisplayDetail('Authentication failed. Re-authenticate.', 'private diagnostic'),
    ).toBe('Authentication failed. Re-authenticate.\nprivate diagnostic');
    expect(appendErrorDisplayDetail('Provider request failed.', 'x'.repeat(3000))).toHaveLength(
      'Provider request failed. '.length + 2000,
    );
    expect(
      appendErrorDisplayDetail('Provider request failed. Existing cause', 'Existing cause'),
    ).toBe('Provider request failed. Existing cause');
    expect(appendErrorDisplayDetail('Provider request failed.', {})).toBe(
      'Provider request failed.',
    );
  });

  test('uses structured HTTP status and leaves provider diagnostic strings in their source', () => {
    expect(
      readErrorDisplayMessage(undefined, {
        providerErrorMessagePreview: 'Deployment unavailable',
        providerErrorType: 'deployment_error',
        httpStatus: 503,
        rawErrorPreview: 'PRIVATE',
        errorBody: 'PRIVATE',
        request: 'PRIVATE',
      }),
    ).toBe('HTTP 503');
    expect(
      readErrorDisplayMessage(undefined, {
        providerRuntimeFailureKind: 'unclassified',
        failoverReason: 'unknown',
        httpStatus: 200,
      }),
    ).toBeUndefined();
    for (const httpStatus of [NaN, 403.5, '503', 999])
      expect(readErrorDisplayMessage(undefined, { httpStatus })).toBeUndefined();
    expect(readErrorDisplayMessage(undefined, { httpCode: '400' })).toBe('HTTP 400');
  });

  test.each([
    ['Your request couldn\'t be completed: LLM request rejected: private text', 'Your request couldn\'t be completed: LLM request rejected'],
    ['LLM error invalid_request: private text', 'LLM error'],
    ['HTTP 503 upstream_type: private text', 'HTTP 503'],
    ['400 {"error":{"message":"private text"}}', 'HTTP 400'],
  ])('keeps the native failure label without its provider payload', (raw, visible) => {
    expect(readErrorDisplayMessage(raw)).toBe(visible);
    expect(appendErrorDisplayDetail('Provider request failed.', raw)).toBe(`Provider request failed.\n${visible}`);
  });
});
