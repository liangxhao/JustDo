import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { BUILTIN_MODEL_AUTH_CONFIG } from '../../config/builtinModelAuth';
import { ResponseLimitError } from '../core/network/responseLimitError';
import { BuiltinModelAuthDiagnosticReason } from './builtinModelAuthDiagnostics';
import { clearActiveBuiltinModelCredential, getActiveBuiltinModelCredential } from './builtinModelCredential';
import { resolveBuiltinModelCredentialExpiryDelayMs } from './builtinModelCredentialMonitor';
import { BuiltinModelTokenExchange } from './builtinModelTokenExchange';

const NOW = 2_000_000_000;
const errorLog = vi.fn();
const failureReasons: Record<string, string> = {
  'Invalid token exchange URL': 'url-invalid',
  'Unable to obtain a valid MAC address': 'device-unavailable',
  'Token exchange network request failed': 'network-failure',
  'Token exchange timed out': 'request-timeout',
  'Empty token exchange response': 'response-empty',
  'Token exchange response exceeds size limit': 'response-too-large',
  'Invalid token exchange response JSON': 'response-invalid-json',
  'Invalid token exchange response shape': 'response-invalid-shape',
  'Invalid or expired access token': 'credential-invalid',
};
const expectExchangeFailure = (fields: Record<string, unknown>) => {
  const records = errorLog.mock.calls.map(([line]) => {
    expect(typeof line).toBe('string');
    expect(line).not.toMatch(/[\r\n]/);
    return JSON.parse(line.slice('[BuiltinModelAuth] '.length));
  });
  const reason = String(fields.reason);
  expect(records).toContainEqual(expect.objectContaining({
    event: 'exchange.failed', ...fields,
    reason: reason.startsWith('Token exchange HTTP ') ? 'http-rejected' : failureReasons[reason],
  }));
  expect(errorLog.mock.calls.every(args => args.length === 1)).toBe(true);
};
let directory: string;
let config = {
  tokenExchangeUrl: 'https://issuer.test/api/litellm/mtoken2jwt',
  maxJwtLifetimeSeconds: 300,
  developmentAuthMode: 'jwt' as const,
  developmentApiKey: '',
};
const jwt = (account = 'user-1', seconds = 300, clockSkewSeconds = 0) => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000) + clockSkewSeconds;
  return [encode({ alg: 'RS256', typ: 'JWT' }), encode({
    iss: 'https://issuer.test', aud: 'justdo-litellm', sub: account, iat: now, exp: now + seconds, jti: `fixture-${now}`,
  }), 'signature'].join('.');
};
const login = (account = 'user-1', mtoken = 'mtoken-fixture', mtokenExpiresAt?: number) => {
  fs.writeFileSync(path.join(directory, 'user_info.json'), JSON.stringify({
    mtoken, 'X-User-Account': account, 'X-Cookie': 'cookie-fixture', mtokenExpiresAt,
  }));
};
const success = (overrides: Record<string, unknown> = {}) => new Response(JSON.stringify({
  access_token: jwt(), token_type: 'Bearer', expires_in: 300, uid: 'user-1', ...overrides,
}));
const setup = (fetch = vi.fn(async () => success())) => ({
  fetch,
  service: new BuiltinModelTokenExchange({
    userInfoPath: path.join(directory, 'user_info.json'),
    getConfig: () => ({ ...config }),
    fetch,
  }),
});

beforeEach(() => {
  errorLog.mockClear();
  vi.spyOn(console, 'error').mockImplementation(errorLog);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(os, 'networkInterfaces').mockReturnValue({
    Ethernet: [{
      address: '192.0.2.1', netmask: '255.255.255.0', family: 'IPv4',
      mac: '02:ab:cd:ef:12:34', internal: false, cidr: '192.0.2.1/24',
    }],
  });
  vi.useFakeTimers();
  vi.setSystemTime(NOW * 1000);
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-exchange-'));
  clearActiveBuiltinModelCredential();
  config = {
    tokenExchangeUrl: 'https://issuer.test/api/litellm/mtoken2jwt',
    maxJwtLifetimeSeconds: 300,
    developmentAuthMode: 'jwt',
    developmentApiKey: '',
  };
});

test('uses a development API key without login or token exchange', async () => {
  const developmentConfig = { ...config, developmentAuthMode: 'api-key' as const, developmentApiKey: 'sk-development' };
  const fetch = vi.fn(async () => success());
  const service = new BuiltinModelTokenExchange({
    userInfoPath: path.join(directory, 'missing-user_info.json'),
    getConfig: () => developmentConfig,
    getDevelopmentApiKey: currentConfig => currentConfig.developmentApiKey,
    fetch,
  });
  const credential = await service.refresh();
  const diagnostic = await service.testExchange(new AbortController().signal);
  expect(credential).toMatchObject({
    accessToken: 'sk-development',
    userAccount: '',
    authType: 'api-key',
  });
  expect(diagnostic).toEqual({ status: 'skipped', reason: 'api-key-mode' });
  expect(getActiveBuiltinModelCredential()).toBe(credential);
  expect(fetch).not.toHaveBeenCalled();
});

test('does not exchange a known-expired mtoken that remains in the login file', async () => {
  login('user-1', 'mtoken-fixture', Date.now());
  const { fetch, service } = setup();

  await expect(service.refresh()).resolves.toBeNull();
  await expect(service.testExchange(new AbortController().signal)).resolves.toEqual({
    status: 'skipped', reason: BuiltinModelAuthDiagnosticReason.LoginExpired,
  });
  expect(fetch).not.toHaveBeenCalled();
});

test('revokes the published snapshot synchronously before a replacement login exchange or logout', async () => {
  login();
  const onInvalidated = vi.fn();
  const fetch = vi.fn(async () => {
    expect(onInvalidated).toHaveBeenCalled();
    return success();
  });
  const service = new BuiltinModelTokenExchange({
    userInfoPath: path.join(directory, 'user_info.json'), getConfig: () => config, fetch, onInvalidated,
  });
  await service.refresh();
  onInvalidated.mockClear();
  login('user-1', 'replacement-login');
  await service.refresh();
  expect(onInvalidated).toHaveBeenCalledOnce();
  onInvalidated.mockClear();
  service.suspend();
  expect(onInvalidated).toHaveBeenCalledOnce();
  expect(getActiveBuiltinModelCredential()).toBeNull();
});

test.each([false, true])('attempts immediate snapshot revocation and preserves HTTP rejection (locked=%s)', async locked => {
  login();
  const onInvalidated = vi.fn();
  const fetch = vi.fn(async () => success());
  const service = new BuiltinModelTokenExchange({
    userInfoPath: path.join(directory, 'user_info.json'), getConfig: () => config, fetch, onInvalidated,
  });
  await service.refresh();
  onInvalidated.mockClear();
  if (locked) onInvalidated.mockImplementationOnce(() => { throw new Error('fixture snapshot locked'); });
  vi.setSystemTime((NOW + 240) * 1000);
  fetch.mockResolvedValueOnce(new Response('', { status: 401 }));
  await expect(service.refresh()).rejects.toMatchObject({ reason: BuiltinModelAuthDiagnosticReason.HttpRejected, httpStatus: 401 });
  expect(onInvalidated).toHaveBeenCalledOnce();
  expect(getActiveBuiltinModelCredential()).toBeNull();
});
afterEach(() => {
  clearActiveBuiltinModelCredential();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('exchanges only mtoken and a normalized MAC without changing the login file', async () => {
  login();
  const original = fs.readFileSync(path.join(directory, 'user_info.json'), 'utf8');
  const { service, fetch } = setup();
  expect((await service.refresh())?.userAccount).toBe('user-1');
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('https://issuer.test/api/litellm/mtoken2jwt');
  expect(init.redirect).toBe('error');
  expect(JSON.parse(String(init.body))).toEqual({
    mtoken: 'mtoken-fixture', deviceId: '02ABCDEF1234',
  });
  expect(fs.existsSync(path.join(directory, 'model-device.json'))).toBe(false);
  expect(JSON.stringify(init)).not.toContain('cookie-fixture');
  expect(fs.readFileSync(path.join(directory, 'user_info.json'), 'utf8')).toBe(original);
  await service.refresh();
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('records one successful exchange with safe lifetime metadata while cached reads stay quiet', async () => {
  login();
  const { service } = setup();

  await service.refresh();
  await service.refresh();

  const calls = vi.mocked(console.info).mock.calls;
  expect(calls).toHaveLength(1);
  const records = calls.map(args => {
    expect(args).toHaveLength(1);
    expect(args[0]).not.toMatch(/[\r\n]|user-1|mtoken-fixture|cookie-fixture|issuer\.test|signature/);
    return JSON.parse(String(args[0]).slice('[BuiltinModelAuth] '.length));
  });
  expect(records).toEqual([
    { event: 'exchange.succeeded', generation: expect.any(Number), elapsedMs: 0,
      expiresInSeconds: 300, refreshInMs: 240_000 },
  ]);
});

test('records a missing or malformed login only when its failure class changes', async () => {
  const { service } = setup();
  await service.refresh();
  await service.refresh();
  fs.writeFileSync(path.join(directory, 'user_info.json'), 'invalid private-login-fixture');
  await service.refresh();

  const lines = vi.mocked(console.warn).mock.calls.map(args => String(args[0]));
  expect(lines).toHaveLength(2);
  expect(lines.join('')).not.toMatch(/private-login-fixture|user_info|mtoken/);
  expect(lines.map(line => JSON.parse(line.slice('[BuiltinModelAuth] '.length)).reason))
    .toEqual(['login-missing', 'login-invalid-json']);
});

test('uses the shared MAC lookup when renewing credentials after a network change', async () => {
  login();
  const { service, fetch } = setup();
  await service.refresh();
  vi.mocked(os.networkInterfaces).mockReturnValue({
    WiFi: [{
      address: '192.0.2.2', netmask: '255.255.255.0', family: 'IPv4',
      mac: '02:33:44:55:66:77', internal: false, cidr: '192.0.2.2/24',
    }],
  });
  vi.setSystemTime((NOW + 241) * 1000);

  await service.refresh();

  expect(fetch).toHaveBeenCalledTimes(2);
  const deviceIds = (fetch.mock.calls as unknown as [string, RequestInit][])
    .map(([, init]) => JSON.parse(String(init.body)).deviceId);
  expect(deviceIds).toEqual(['02ABCDEF1234', '023344556677']);
});

test('does not send an exchange request when no valid MAC is available', async () => {
  login();
  vi.mocked(os.networkInterfaces).mockReturnValue({});
  const { service, fetch } = setup();

  await expect(service.refresh()).rejects.toMatchObject({
    message: 'Model authentication token exchange failed.',
    reason: BuiltinModelAuthDiagnosticReason.DeviceUnavailable,
  });

  expect(fetch).not.toHaveBeenCalled();
  expect(getActiveBuiltinModelCredential()).toBeNull();
  expectExchangeFailure({
    stage: 'device', reason: 'Unable to obtain a valid MAC address',
  });
});

test('accepts a three-hour JWT without kid with an explicit exchange endpoint', async () => {
  login();
  const fetch = vi.fn(async () => success({ access_token: jwt('user-1', 10_800), expires_in: 10_800 }));
  const service = new BuiltinModelTokenExchange({
    userInfoPath: path.join(directory, 'user_info.json'),
    getConfig: () => ({ ...BUILTIN_MODEL_AUTH_CONFIG, tokenExchangeUrl: config.tokenExchangeUrl }),
    fetch,
  });

  expect((await service.refresh())?.expiresAt).toBe(NOW + 10_800);
  expect(fetch).toHaveBeenCalledWith(config.tokenExchangeUrl, expect.any(Object));
});

test('accepts the first exchange response at the clock-skew boundary despite request latency', async () => {
  login();
  config.maxJwtLifetimeSeconds = 10_800;
  const fetch = vi.fn(async () => {
    vi.setSystemTime((NOW + 5) * 1000);
    return success({ access_token: jwt('user-1', 10_800, 30), expires_in: 10_800 });
  });
  const { service } = setup(fetch);

  const credential = await service.refresh();

  expect(credential).toMatchObject({ userAccount: 'user-1', expiresAt: NOW + 5 + 30 + 10_800 });
  expect(getActiveBuiltinModelCredential()).toEqual(credential);
  expect(fetch).toHaveBeenCalledOnce();
  expect(errorLog).not.toHaveBeenCalled();
});

test('rejects an inconsistent response lifetime even when the issuer clock is within tolerance', async () => {
  login();
  const { service } = setup(vi.fn(async () => success({ access_token: jwt('user-1', 300, 30), expires_in: 299 })));

  await expect(service.refresh()).rejects.toThrow('Model authentication token exchange failed.');

  expect(getActiveBuiltinModelCredential()).toBeNull();
  expectExchangeFailure({
    stage: 'credential', reason: 'Invalid or expired access token', credentialCode: 'expires-in-mismatch',
  });
});

test('diagnoses an invalid exchange URL without exposing URL credentials', async () => {
  login();
  config.tokenExchangeUrl = 'https://mtoken-fixture:cookie-fixture@issuer.test';
  const { service, fetch } = setup();
  await expect(service.refresh()).rejects.toThrow('Model authentication token exchange failed.');
  expect(fetch).not.toHaveBeenCalled();
  expectExchangeFailure({
    stage: 'url', reason: 'Invalid token exchange URL',
  });
  expect(JSON.stringify(errorLog.mock.calls)).not.toMatch(/mtoken-fixture|cookie-fixture/);
});

test.each([
  { response: () => new Response(null), reason: 'Empty token exchange response' },
  { response: () => new Response('mtoken-fixture cookie-fixture'), reason: 'Invalid token exchange response JSON' },
  { response: () => new Response('x'.repeat(32_769)), reason: 'Token exchange response exceeds size limit' },
  { response: () => success({ uid: 'other-user' }), reason: 'Invalid token exchange response shape' },
  { response: () => success({ access_token: 'mtoken-fixture' }), reason: 'Invalid or expired access token', credentialCode: 'invalid-token-format' },
])('diagnoses response failures without logging response contents: $reason', async ({ response, reason, credentialCode }) => {
  login();
  const { service } = setup(vi.fn(async () => response()));
  await expect(service.refresh()).rejects.toThrow('Model authentication token exchange failed.');
  expectExchangeFailure({
    stage: reason === 'Invalid or expired access token' ? 'credential' : 'response', reason,
    ...(credentialCode ? { credentialCode } : {}),
  });
  expect(JSON.stringify(errorLog.mock.calls)).not.toMatch(/mtoken-fixture|cookie-fixture|signature|other-user/);
});

test.each([
  { response: () => success({ access_token: jwt('other-user') }), credentialCode: 'account-mismatch' },
  { response: () => success({ access_token: jwt('user-1', 301) }), credentialCode: 'lifetime-exceeded' },
  { response: () => success({ expires_in: 30 }), credentialCode: 'expires-in-mismatch' },
])('logs only a closed credential failure code: $credentialCode', async ({ response, credentialCode }) => {
  login();
  const { service } = setup(vi.fn(async () => response()));

  await expect(service.refresh()).rejects.toThrow('Model authentication token exchange failed.');

  expectExchangeFailure({
    stage: 'credential', reason: 'Invalid or expired access token', credentialCode,
  });
  expect(getActiveBuiltinModelCredential()).toBeNull();
  expect(JSON.stringify(errorLog.mock.calls)).not.toMatch(/mtoken-fixture|cookie-fixture|other-user|signature|access_token/);
});

test('diagnoses network failures without logging their raw message or cause', async () => {
  login();
  const { service } = setup(vi.fn(async () => {
    throw new Error('mtoken-fixture', { cause: new Error('cookie-fixture') });
  }));
  await expect(service.refresh()).rejects.toThrow('Model authentication token exchange failed.');
  expectExchangeFailure({
    stage: 'request', reason: 'Token exchange network request failed',
  });
  expect(JSON.stringify(errorLog.mock.calls)).not.toMatch(/mtoken-fixture|cookie-fixture/);
});

test.each(['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'CERT_HAS_EXPIRED'])(
  'reports the allowlisted %s transport code without exposing private error fields', async code => {
    login();
    const cause = Object.assign(new Error('cookie-fixture private-host.test'), {
      code, address: '192.0.2.123', hostname: 'private-host.test',
    });
    const { service } = setup(vi.fn(async () => {
      throw new TypeError('mtoken-fixture', { cause });
    }));

    await expect(service.refresh()).rejects.toThrow('Model authentication token exchange failed.');

    expectExchangeFailure({
      stage: 'request', reason: 'Token exchange network request failed', networkCode: code,
    });
    expect(JSON.stringify(errorLog.mock.calls)).not.toMatch(/mtoken-fixture|cookie-fixture|private-host|192\.0\.2\.123/);
  },
);

test('finds a transport code inside aggregated connection failures', async () => {
  login();
  const cause = new AggregateError([
    new Error('mtoken-fixture'),
    Object.assign(new Error('cookie-fixture'), { code: 'ECONNREFUSED' }),
  ]);
  const { service } = setup(vi.fn(async () => { throw new TypeError('fetch failed', { cause }); }));

  await expect(service.refresh()).rejects.toThrow('Model authentication token exchange failed.');

  expectExchangeFailure({
    stage: 'request', reason: 'Token exchange network request failed', networkCode: 'ECONNREFUSED',
  });
  expect(JSON.stringify(errorLog.mock.calls)).not.toMatch(/mtoken-fixture|cookie-fixture|fetch failed/);
});

test('ignores unrecognized codes and cyclic transport causes', async () => {
  login();
  const error = Object.assign(new Error('mtoken-fixture'), { code: 'cookie-fixture', cause: {} });
  error.cause = error;
  const { service } = setup(vi.fn(async () => { throw error; }));

  await expect(service.refresh()).rejects.toThrow('Model authentication token exchange failed.');

  expectExchangeFailure({
    stage: 'request', reason: 'Token exchange network request failed',
  });
  expect(JSON.stringify(errorLog.mock.calls)).not.toMatch(/mtoken-fixture|cookie-fixture/);
});

test('reports a timeout separately from a network failure', async () => {
  login();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
  const { service } = setup(vi.fn(async () => {
    throw Object.assign(new Error('private transport error'), { code: 'ECONNRESET' });
  }));
  await expect(service.refresh()).rejects.toMatchObject({
    message: 'Model authentication token exchange failed.',
    reason: BuiltinModelAuthDiagnosticReason.RequestTimeout,
  });
  expectExchangeFailure({
    stage: 'request', reason: 'Token exchange timed out',
  });
});

test('discards a rejected exchange after logout without recording a failure', async () => {
  login();
  let reject!: (error: Error) => void;
  const { service } = setup(vi.fn(() => new Promise<Response>((_resolve, next) => { reject = next; })));
  const pending = service.refresh();
  service.suspend();
  reject(new Error('mtoken-fixture'));
  expect(await pending).toBeNull();
  expect(errorLog).not.toHaveBeenCalled();
});

test('coalesces concurrent exchanges and renews before expiration', async () => {
  login();
  const { service, fetch } = setup();
  await Promise.all([service.refresh(), service.refresh(), service.refresh()]);
  expect(fetch).toHaveBeenCalledTimes(1);
  vi.setSystemTime((NOW + 241) * 1000);
  expect((await service.refresh())?.expiresAt).toBe(NOW + 541);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test.each([[30, 10], [60, 30], [90, 45], [300, 240], [900, 840], [10_800, 10_740]])(
  'starts renewal for a %i-second JWT after %i seconds',
  async (seconds, refreshAfterSeconds) => {
    login();
    config.maxJwtLifetimeSeconds = seconds;
    const { service, fetch } = setup(vi.fn(async () => success({
      access_token: jwt('user-1', seconds), expires_in: seconds,
    })));
    const active = await service.refresh();
    expect(active).not.toBeNull();
    const delay = refreshAfterSeconds * 1_000;
    expect(resolveBuiltinModelCredentialExpiryDelayMs(active!)).toBe(delay);
    vi.setSystemTime(NOW * 1000 + delay - 1000);
    await service.refresh();
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW * 1000 + delay);
    await service.refresh();
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

test.each([
  { uid: 'other-user' }, { access_token: 'pqAk' }, { token_type: 'Basic' },
  { expires_in: 0 }, { expires_in: 30 }, { access_token: jwt('other-user') },
])('rejects an inconsistent or invalid token response', async overrides => {
  login();
  const { service } = setup(vi.fn(async () => success(overrides)));
  await expect(service.refresh()).rejects.toThrow('Model authentication token exchange failed.');
  expect(getActiveBuiltinModelCredential()).toBeNull();
});

test.each([
  ['successful', () => success()],
  ['rejected', () => new Response(null, { status: 401 })],
] as const)('discards a late %s exchange after the login file switches accounts', async (_outcome, response) => {
  login();
  const fetch = vi.fn(async () => success());
  const onInvalidated = vi.fn();
  const service = new BuiltinModelTokenExchange({
    userInfoPath: path.join(directory, 'user_info.json'),
    getConfig: () => config,
    fetch,
    onInvalidated,
  });
  const initial = await service.refresh();
  onInvalidated.mockClear();
  vi.setSystemTime((NOW + 241) * 1000);
  const delayed = Promise.withResolvers<Response>();
  fetch.mockReturnValueOnce(delayed.promise);
  const renewal = service.refresh();
  expect(getActiveBuiltinModelCredential()).toBe(initial);

  login('user-2', 'other-mtoken');
  delayed.resolve(response());
  await expect(renewal).resolves.toBeNull();
  expect(getActiveBuiltinModelCredential()).toBeNull();
  expect(onInvalidated).toHaveBeenCalledOnce();
  expect(console.info).toHaveBeenCalledOnce();
  expect(errorLog).not.toHaveBeenCalled();
});

test('keeps a still-valid JWT during a temporary outage but clears it before expiration', async () => {
  login();
  const { service, fetch } = setup();
  await service.refresh();
  fetch.mockRejectedValue(new Error('mtoken-fixture must not leak'));
  vi.setSystemTime((NOW + 241) * 1000);
  await expect(service.refresh()).rejects.toThrow('Model authentication token exchange failed.');
  expect(getActiveBuiltinModelCredential()).not.toBeNull();
  vi.setSystemTime((NOW + 286) * 1000);
  await expect(service.refresh()).rejects.toThrow('Model authentication token exchange failed.');
  expect(getActiveBuiltinModelCredential()).toBeNull();
});

test('revokes on rejected mtoken and does not leak the server response', async () => {
  login();
  const { service, fetch } = setup();
  await service.refresh();
  vi.setSystemTime((NOW + 241) * 1000);
  fetch.mockResolvedValue(new Response('mtoken-fixture cookie-fixture', { status: 401 }));
  await expect(service.refresh()).rejects.toMatchObject({
    message: 'Model authentication token exchange failed.',
    reason: BuiltinModelAuthDiagnosticReason.HttpRejected,
    httpStatus: 401,
  });
  expect(getActiveBuiltinModelCredential()).toBeNull();
  expectExchangeFailure({
    stage: 'request', reason: 'Token exchange HTTP 401', httpStatus: 401,
  });
  expect(JSON.stringify(errorLog.mock.calls)).not.toMatch(/mtoken-fixture|cookie-fixture/);
});

test('explicit logout prevents retry from reauthorizing the unchanged login file', async () => {
  login();
  const { service, fetch } = setup();
  await service.refresh();
  service.suspend();
  expect(await service.refresh()).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  service.resume();
  expect(await service.refresh()).not.toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('does not exchange an unrelated cookie when mtoken is missing', async () => {
  login('user-1', '');
  const { service, fetch } = setup();
  expect(await service.refresh()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test.each([900, 10_800])('accepts the documented %i-second response only with a matching explicit lifetime policy', async seconds => {
  login();
  const { service } = setup(vi.fn(async () => success({ access_token: jwt('user-1', seconds), expires_in: seconds })));
  await expect(service.refresh()).rejects.toThrow('Model authentication token exchange failed.');
  config.maxJwtLifetimeSeconds = seconds;
  expect((await service.refresh())?.expiresAt).toBe(NOW + seconds);
});

test('changing the endpoint invalidates a cached credential immediately on refresh', async () => {
  login();
  const { service, fetch } = setup();
  await service.refresh();
  config.tokenExchangeUrl = 'https://new-issuer.test/api/litellm/mtoken2jwt';
  await service.refresh();
  expect(fetch).toHaveBeenCalledTimes(2);
  config.tokenExchangeUrl = '';
  expect(await service.refresh()).toBeNull();
  expect(getActiveBuiltinModelCredential()).toBeNull();
});

test('discards an in-flight response after configuration changes', async () => {
  login();
  let resolve!: (response: Response) => void;
  const { service } = setup(vi.fn(() => new Promise<Response>(next => { resolve = next; })));
  const pending = service.refresh();
  config.maxJwtLifetimeSeconds = 900;
  resolve(success());
  expect(await pending).toBeNull();
  expect(getActiveBuiltinModelCredential()).toBeNull();
});

test('tests the issuer with a fresh cached token and keeps the live token on HTTP rejection', async () => {
  login();
  const fetch = vi.fn(async () => success());
  const onInvalidated = vi.fn();
  const service = new BuiltinModelTokenExchange({
    userInfoPath: path.join(directory, 'user_info.json'), getConfig: () => config, fetch, onInvalidated,
  });
  const active = await service.refresh();
  onInvalidated.mockClear();
  fetch.mockResolvedValueOnce(new Response('private-response-fixture', { status: 401 }));

  const result = await service.testExchange(new AbortController().signal);

  expect(result).toMatchObject({ status: 'failed', phase: 'request', reason: 'http-rejected', httpStatus: 401 });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(getActiveBuiltinModelCredential()).toBe(active);
  expect(onInvalidated).not.toHaveBeenCalled();
  expect(JSON.stringify(result)).not.toMatch(/private-response-fixture|mtoken-fixture|issuer\.test|user-1/);
});

test('reports the signing-time difference from receipt without installing the tested token', async () => {
  login();
  const { service, fetch } = setup(vi.fn(async () => {
    vi.setSystemTime((NOW + 5) * 1000);
    return success({ access_token: jwt('user-1', 300, 47) });
  }));
  const signal = new AbortController().signal;

  const invalid = await service.testExchange(signal);
  fetch.mockResolvedValueOnce(success());
  const valid = await service.testExchange(signal);

  expect(invalid).toMatchObject({ status: 'failed', phase: 'credential', reason: 'credential-invalid',
    credentialCode: 'issued-in-future', httpStatus: 200, issuedAheadSeconds: 47, clockSkewLimitSeconds: 30 });
  expect(valid).toEqual({ status: 'success', httpStatus: 200 });
  expect(getActiveBuiltinModelCredential()).toBeNull();
  expect(console.info).not.toHaveBeenCalled();
});

test('reports a proxied response limit with the received HTTP status', async () => {
  login();
  const { service, fetch } = setup();
  fetch.mockRejectedValueOnce(new ResponseLimitError(200));

  const result = await service.testExchange(new AbortController().signal);

  expect(result).toMatchObject({
    status: 'failed', phase: 'response', reason: 'response-too-large', httpStatus: 200,
  });
});

test('discards a diagnostic result after the login changes and honours logout suspension', async () => {
  login();
  const { service, fetch } = setup();
  const response = Promise.withResolvers<Response>();
  fetch.mockReturnValueOnce(response.promise);
  const signal = new AbortController().signal;
  const probe = service.testExchange(signal);

  login('user-2', 'other-mtoken');
  response.resolve(success());
  await expect(probe).resolves.toEqual({ status: 'skipped', reason: 'identity-unavailable' });
  service.suspend();

  await expect(service.testExchange(signal)).resolves.toEqual({ status: 'skipped', reason: 'login-suspended' });
  expect(fetch).toHaveBeenCalledOnce();
  expect(getActiveBuiltinModelCredential()).toBeNull();
});

test('does not dispatch a diagnostic exchange after the login changes during proxy preparation', async () => {
  login();
  const send = vi.fn();
  const service = new BuiltinModelTokenExchange({
    userInfoPath: path.join(directory, 'user_info.json'),
    getConfig: () => config,
    fetch: async (_url, _init, beforeDispatch) => {
      await Promise.resolve();
      beforeDispatch?.();
      send();
      return success();
    },
  });

  const probe = service.testExchange(new AbortController().signal);
  login('user-2', 'other-mtoken');

  await expect(probe).resolves.toEqual({ status: 'skipped', reason: 'identity-unavailable' });
  expect(send).not.toHaveBeenCalled();
});

test('keeps scheduled renewal independent of an in-flight diagnostic', async () => {
  login();
  const { service, fetch } = setup();
  await service.refresh();
  const response = Promise.withResolvers<Response>();
  fetch.mockReturnValueOnce(response.promise);
  const signal = new AbortController().signal;
  const probe = service.testExchange(signal);
  const [, request] = fetch.mock.calls[1] as unknown as [string, RequestInit];
  await expect(service.testExchange(signal)).resolves.toEqual({ status: 'skipped', reason: 'busy' });

  vi.setSystemTime((NOW + 241) * 1000);
  const renewal = await service.refresh();
  response.resolve(success());

  await expect(probe).resolves.toEqual({ status: 'skipped', reason: 'cancelled' });
  expect(request.signal?.aborted).toBe(true);
  expect(renewal?.expiresAt).toBe(NOW + 541);
  expect(getActiveBuiltinModelCredential()).toBe(renewal);
  expect(fetch).toHaveBeenCalledTimes(3);
});
