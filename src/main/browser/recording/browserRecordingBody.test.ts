import { describe, expect, it } from 'vitest';

import {
  RECORDING_BODY_MAX_BYTES,
  recordingRequestBody,
  recordingResponseBody,
  sanitizeRecordingBody,
} from './browserRecordingBody';

describe('recording body projection', () => {
  const url = 'https://orders.example.test/api/orders';

  it('preserves business values and numeric precision while masking recognized credentials', () => {
    const result = sanitizeRecordingBody(
      '{"orderId":90071992547409931,"amount":0.123456789123456789,"customer":"青松","credentials":{"accessToken":"fixture-token","password":"fixture-password"}}',
      'json',
      url,
    );
    expect(result).toEqual({ state: 'saved', format: 'json', text: expect.any(String) });
    if (result.state !== 'saved') throw new Error('expected saved body');
    expect(result.text).toContain('90071992547409931');
    expect(result.text).toContain('0.123456789123456789');
    expect(result.text).toContain('青松');
    expect(result.text).not.toContain('fixture-');
    expect(JSON.parse(result.text).credentials).toEqual({
      accessToken: '[redacted]', password: '[redacted]',
    });
  });

  it('reads bounded request bytes and keeps repeated form fields in their original order', () => {
    const form = 'id=001&item=A%2FB&item=C+D&access_token=fixture-token';
    expect(recordingRequestBody({
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      postDataEntries: [{ bytes: Buffer.from(form).toString('base64') }],
    }, url)).toEqual({
      state: 'saved', format: 'form', text: 'id=001&item=A%2FB&item=C+D&access_token=%5Bredacted%5D',
    });
  });

  it('distinguishes a missing body, malformed JSON, and an oversized response', () => {
    expect(recordingRequestBody({ method: 'GET' }, url)).toEqual({ state: 'empty' });
    expect(recordingRequestBody({
      hasPostData: true, headers: { 'Content-Type': 'multipart/form-data; boundary=sample' },
    }, url)).toEqual({ state: 'unsupported' });
    expect(recordingResponseBody({ body: '{bad}' }, 'json', url)).toEqual({ state: 'unavailable' });
    const large = Buffer.alloc(RECORDING_BODY_MAX_BYTES + 1, 'x').toString('base64');
    expect(recordingResponseBody({ body: large, base64Encoded: true }, 'json', url))
      .toEqual({ state: 'too-large' });
  });
});
