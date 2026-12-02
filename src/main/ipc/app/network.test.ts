import { EventEmitter } from 'node:events';
import fs from 'node:fs';

import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { beforeEach, expect, test, vi } from 'vitest';

import { startLocalModelServer } from '../../../../tests/fixtures/localModelServer';
import {
  type ApiFetchOptions,
  buildEmbeddingModelConnectionTestRequestBody,
  type BuiltinModelProbeRequest,
  type BuiltinModelProbeResult,
  ModelConnectionTestFormat,
  NetworkFetchPurpose,
  NetworkIpc,
  OutboundCookieRefreshStatus,
} from '../../../shared/network/network';
import type { OutboundHeaderPolicyConfig } from '../../core/network/outboundHeaderPolicyConfig';

const testProviderConfig = vi.hoisted(() => ({ enabled: true, baseUrl: 'http://127.0.0.1:1/v1' }));
vi.mock('../../../config/builtinModels', () => ({ BUILTIN_MODEL_PROVIDER_CONFIG: testProviderConfig }));

const mocks = vi.hoisted(() => ({
  applyMainProcessOutboundHeaderPolicy: vi.fn(),
  fetch: vi.fn(),
  mainProcessStreamingFetch: vi.fn(),
  getOutboundHeaderPolicyConfig: vi.fn<() => OutboundHeaderPolicyConfig>(),
  handle: vi.fn(),
  on: vi.fn(),
  removeAllListeners: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: mocks.handle,
    on: mocks.on,
    removeAllListeners: mocks.removeAllListeners,
  },
  session: {
    defaultSession: {
      fetch: mocks.fetch,
    },
  },
}));

vi.mock('../../core/network/mainProcessFetch', () => ({
  applyMainProcessOutboundHeaderPolicy: mocks.applyMainProcessOutboundHeaderPolicy,
  mainProcessStreamingFetch: mocks.mainProcessStreamingFetch,
  MainProcessOutboundHeaderSource: {
    ModelProbe: 'model-probe',
    SessionTitle: 'session-title',
  },
}));

vi.mock('../../core/network/outboundHeaderPolicyConfig', async importOriginal => ({
  ...await importOriginal<typeof import('../../core/network/outboundHeaderPolicyConfig')>(),
  getOutboundHeaderPolicyConfig: mocks.getOutboundHeaderPolicyConfig,
}));

import { BUILTIN_MODEL_PROVIDER_CONFIG } from '../../../config/builtinModels';
import {
  getOutboundCookieBinding, invalidateOutboundCookieRefresh, publishOutboundHeaderUserInfoCache,
} from '../../core/network/outboundHeaderPolicyConfig';
import { setFixedProxyUrl } from '../../core/network/systemProxy';
import { BuiltinModelAuthDiagnosticReason } from '../../providers/builtinModelAuthDiagnostics';
import {
  clearActiveBuiltinModelCredential,
  getBuiltinModelCredentialSessionOwnerId,
  inspectBuiltinModelCredential,
  setActiveBuiltinModelCredential,
} from '../../providers/builtinModelCredential';
import { BuiltinModelTokenExchangeError } from '../../providers/builtinModelTokenExchange';
import { registerNetworkHandlers as registerHandlers } from './network';

type ApiFetchHandler = (event: unknown, options: ApiFetchOptions) => Promise<unknown>;
const registerNetworkHandlers = (
  getMainWindow = (): BrowserWindow | null => null,
  hasBuiltinModel: Parameters<typeof registerHandlers>[0]['hasBuiltinModel'] = modelId => modelId === 'team-model',
  renewBuiltinModelCredential: Parameters<typeof registerHandlers>[0]['renewBuiltinModelCredential'] = async () => {},
) => registerHandlers({ getMainWindow, hasBuiltinModel, renewBuiltinModelCredential });

beforeEach(() => {
  testProviderConfig.baseUrl = 'http://127.0.0.1:1/v1';
  vi.clearAllMocks();
  clearActiveBuiltinModelCredential();
});

test('shows effective outbound header values from memory for each target to the current main frame', () => {
  const mainFrame = { send: vi.fn(), detached: false };
  const contents = { mainFrame, isDestroyed: () => false };
  const window = { webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow;
  const event = { sender: contents, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  mocks.getOutboundHeaderPolicyConfig.mockReturnValue({
    enabled: true,
    groups: [
      { baseUrlWhitelist: ['http://127.0.0.1/'], headerNames: ['X-Ignored'] },
      {
        baseUrlWhitelist: ['https://test-user:test-password@internal.example/v1/?token=test-query#test-fragment'],
        headerNames: [
          'X-Account',
          { name: 'X-Tenant', from: 'tenant_id' },
          { name: 'X-Token', value: ' fixed fixture ' },
          { name: 'X-Empty', from: 'missing_field' },
          { name: 'X-Invalid', from: 'invalid_field' },
        ],
      },
      {
        baseUrlWhitelist: ['https://internal.example/v1/', 'https://internal.example/v1/private/'],
        headerNames: ['x-token'],
      },
      {
        baseUrlWhitelist: ['https://internal.example/v1/private/'],
        headerNames: [{ name: 'x-token', from: 'private_token' }],
      },
      {
        baseUrlWhitelist: ['https://other.example/', 'https://other.example//'],
        headerNames: [{ name: 'X-Route', value: 'test-route' }],
      },
    ],
  });
  const sourceKeys = ['X-Account', 'tenant_id', 'missing_field', 'invalid_field', 'private_token'];
  const userInfo = {
    'X-Account': ' test-account ',
    tenant_id: 42,
    invalid_field: '测试',
    private_token: 'test-private',
    unrelated: 'test-unrelated',
  };
  registerNetworkHandlers(() => window);
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.GetOutboundHeaderPolicy)![1];

  expect(() => handler({ ...event, senderFrame: {} })).toThrow('main application frame');
  expect(() => handler({ ...event, sender: { ...contents } })).toThrow('main application frame');
  expect(mocks.getOutboundHeaderPolicyConfig).not.toHaveBeenCalled();
  const readFileSync = vi.spyOn(fs, 'readFileSync');
  try {
    expect(handler(event).targets[0].headers).toEqual(expect.arrayContaining([
      { name: 'X-Tenant', sourceField: 'tenant_id', value: null },
      { name: 'X-Token', sourceField: null, value: ' fixed fixture ' },
    ]));
    publishOutboundHeaderUserInfoCache(userInfo, sourceKeys);
    const commonHeaders = [
      { name: 'X-Account', sourceField: 'X-Account', value: 'test-account' },
      { name: 'X-Tenant', sourceField: 'tenant_id', value: '42' },
    ];
    const trailingHeaders = [
      { name: 'X-Empty', sourceField: 'missing_field', value: '' },
      { name: 'X-Invalid', sourceField: 'invalid_field', value: null },
    ];
    expect(handler(event)).toEqual({
      enabled: true,
      targets: [
        {
          url: 'https://internal.example/v1/',
          headers: [...commonHeaders, { name: 'X-Token', sourceField: null, value: ' fixed fixture ' }, ...trailingHeaders],
        },
        {
          url: 'https://internal.example/v1/private/',
          headers: [...commonHeaders, { name: 'x-token', sourceField: 'private_token', value: 'test-private' }, ...trailingHeaders],
        },
        {
          url: 'https://other.example/',
          headers: [{ name: 'X-Route', sourceField: null, value: 'test-route' }],
        },
        {
          url: 'https://other.example//',
          headers: [{ name: 'X-Route', sourceField: null, value: 'test-route' }],
        },
      ],
    });

    publishOutboundHeaderUserInfoCache({ ...userInfo, tenant_id: 43 }, sourceKeys);
    expect(handler(event).targets[0].headers[1].value).toBe('43');
    mocks.getOutboundHeaderPolicyConfig.mockReturnValue({ enabled: false, groups: [] });
    expect(handler(event)).toEqual({ enabled: false, targets: [] });
    expect(readFileSync).not.toHaveBeenCalled();
  } finally {
    readFileSync.mockRestore();
  }
});

test('reports refresh evidence for mapped Cookie values and notifies only the main frame', () => {
  const mainFrame = { send: vi.fn(), detached: false };
  const contents = { mainFrame, isDestroyed: () => false };
  const window = { webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow;
  const event = { sender: contents, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  mocks.getOutboundHeaderPolicyConfig.mockReturnValue({
    enabled: true,
    groups: [{
      baseUrlWhitelist: ['https://internal.example/v1/'],
      headerNames: [{ name: 'Cookie', from: 'X-Cookie' }],
    }],
  });
  registerNetworkHandlers(() => window);
  const read = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.GetOutboundHeaderPolicy)![1];
  const row = () => read(event).targets[0].headers[0];
  const userInfo = { 'X-Cookie': 'session=fixture', 'X-User-Account': 'first-account' };

  publishOutboundHeaderUserInfoCache(userInfo, ['X-Cookie']);
  expect(row()).toEqual({
    name: 'Cookie', sourceField: 'X-Cookie', value: 'session=fixture',
    cookieRefreshStatus: OutboundCookieRefreshStatus.Unconfirmed,
  });

  publishOutboundHeaderUserInfoCache(userInfo, ['X-Cookie'], { cookieRefreshed: true });
  expect(row().cookieRefreshStatus).toBe(OutboundCookieRefreshStatus.Confirmed);
  invalidateOutboundCookieRefresh(OutboundCookieRefreshStatus.Failed);
  publishOutboundHeaderUserInfoCache(userInfo, ['X-Cookie']);
  expect(row()).toMatchObject({
    value: 'session=fixture', cookieRefreshStatus: OutboundCookieRefreshStatus.Failed,
  });
  expect(mainFrame.send.mock.calls).toEqual(Array.from({ length: 4 }, () => [NetworkIpc.OutboundHeaderPolicyChanged]));

  publishOutboundHeaderUserInfoCache(userInfo, ['X-Cookie'], { cookieRefreshed: true });
  publishOutboundHeaderUserInfoCache({ ...userInfo, 'X-User-Account': 'second-account' }, ['X-Cookie']);
  invalidateOutboundCookieRefresh(OutboundCookieRefreshStatus.Failed, getOutboundCookieBinding(userInfo));
  expect(row().cookieRefreshStatus).toBe(OutboundCookieRefreshStatus.Unconfirmed);
});

const probeBody = JSON.stringify({
  model: 'team-model', messages: [{ role: 'user', content: 'Hi' }], max_tokens: 1, stream: false,
});
const streamingProbeBody = JSON.stringify({ ...JSON.parse(probeBody), stream: true });
const installJwt = () => {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = [encode({ alg: 'RS256', kid: 'fixture' }), encode({
    sub: 'test-user', iss: 'https://login.test', aud: 'justdo-litellm', iat: now, exp: now + 300, jti: 'fixture',
  }), 'signature'].join('.');
  setActiveBuiltinModelCredential(inspectBuiltinModelCredential(token, 'test-user').credential!);
  return token;
};

const expireJwt = () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(2_000_000_000_000);
  installJwt();
  clock.mockReturnValue(2_000_000_300_000);
  return clock;
};

const createBuiltinProbe = (
  renew?: Parameters<typeof registerHandlers>[0]['renewBuiltinModelCredential'],
  hasBuiltinModel?: Parameters<typeof registerHandlers>[0]['hasBuiltinModel'],
) => {
  const mainFrame = {};
  const sender = Object.assign(new EventEmitter(), { id: 44, mainFrame, isDestroyed: () => false });
  const window = { webContents: sender, isDestroyed: () => false } as unknown as BrowserWindow;
  const event = { sender, senderFrame: mainFrame };
  const request = { modelId: 'team-model', requestId: 'builtin-probe', stream: false };
  registerNetworkHandlers(() => window, hasBuiltinModel, renew);
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.TestBuiltinModel)![1] as (
    event: unknown, request: BuiltinModelProbeRequest,
  ) => Promise<BuiltinModelProbeResult>;
  return { handler, event, request };
};

test.each([false, true])('sends an authenticated model probe with stream=%s to a loopback model', async stream => {
  const local = await startLocalModelServer();
  try {
    testProviderConfig.baseUrl = local.baseUrl;
    const token = installJwt();
    mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
    mocks.fetch.mockImplementation((url, init) => fetch(url, init));
    const { handler, event, request } = createBuiltinProbe();

    const result = await handler(event, { ...request, stream });

    expect(result).toEqual({
      outcome: 'completed',
      response: {
        ok: true, status: 200, statusText: 'OK', data: true,
        modelConnectionTestFormat: ModelConnectionTestFormat.Json,
      },
    });
    expect(local.requests).toHaveLength(1);
    expect(local.requests[0].headers['x-access-jwt']).toBe(token);
    expect(local.requests[0].headers.authorization).toBe(`Bearer ${token}`);
    expect(local.requests[0].headers.accept).toBe(stream ? 'text/event-stream, application/json' : 'application/json');
    expect(JSON.parse(local.requests[0].body)).toEqual({
      ...JSON.parse(probeBody), max_tokens: 64, stream, metadata: { request_purpose: 'connection_test' },
    });
    expect(JSON.stringify(result)).not.toContain(token);
    expect(JSON.stringify(result)).not.toContain(local.baseUrl);
  } finally {
    await local.close();
  }
});

test('preserves the HTTP status and structured server error for a failed model discovery', async () => {
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
  const data = { error: { message: 'The requested models endpoint does not exist.' } };
  mocks.fetch.mockResolvedValue(new Response(JSON.stringify(data), {
    status: 404,
    statusText: 'Not Found',
    headers: { 'content-type': 'application/problem+json', 'x-request-id': 'discovery-404' },
  }));
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === 'api:fetch')![1] as ApiFetchHandler;

  await expect(handler({}, {
    url: 'https://model.test/v1/models', method: 'GET', headers: {},
    purpose: NetworkFetchPurpose.ModelDiscovery,
  })).resolves.toMatchObject({
    ok: false,
    status: 404,
    statusText: 'Not Found',
    headers: { 'x-request-id': 'discovery-404' },
    data,
  });
});

test.each([
  ['application/json', '{"error": incomplete'],
  ['text/plain', 'The configured service has no models endpoint.'],
])('preserves the HTTP error and raw %s response', async (contentType, body) => {
  mocks.fetch.mockResolvedValue(new Response(body, {
    status: 404,
    statusText: 'Not Found',
    headers: { 'content-type': contentType },
  }));
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === 'api:fetch')![1] as ApiFetchHandler;

  await expect(handler({}, {
    url: 'https://model.test/v1/models', method: 'GET', headers: {},
  })).resolves.toMatchObject({ ok: false, status: 404, statusText: 'Not Found', data: body });
});

test('preserves received HTTP metadata when reading the response body fails', async () => {
  mocks.fetch.mockResolvedValue(new Response(new ReadableStream({
    start(controller) {
      controller.error(new Error('net::ERR_CONNECTION_CLOSED'));
    },
  }), {
    status: 502,
    statusText: 'Bad Gateway',
    headers: { 'x-request-id': 'discovery-502' },
  }));
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === 'api:fetch')![1] as ApiFetchHandler;

  await expect(handler({}, {
    url: 'https://model.test/v1/models', method: 'GET', headers: {},
  })).resolves.toMatchObject({
    ok: false,
    status: 502,
    statusText: 'Bad Gateway',
    headers: { 'x-request-id': 'discovery-502' },
    data: null,
    error: 'net::ERR_CONNECTION_CLOSED',
  });
});

test('retains the transport error when no HTTP response was received', async () => {
  mocks.fetch.mockRejectedValue(new Error('net::ERR_CONNECTION_CLOSED'));
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === 'api:fetch')![1] as ApiFetchHandler;

  await expect(handler({}, {
    url: 'https://model.test/v1/models', method: 'GET', headers: {},
  })).resolves.toMatchObject({
    ok: false,
    status: 0,
    statusText: 'net::ERR_CONNECTION_CLOSED',
    data: null,
    error: 'net::ERR_CONNECTION_CLOSED',
  });
});

test('rejects an unconfigured built-in probe without sending credentials or making a request', async () => {
  testProviderConfig.baseUrl = '';
  installJwt();
  const { handler, event, request } = createBuiltinProbe();
  await expect(handler(event, request)).resolves.toEqual({ outcome: 'interrupted' });
  expect(mocks.fetch).not.toHaveBeenCalled();
});

test.each([
  { contentType: 'application/json', status: 403 },
  { contentType: 'text/event-stream', status: 403 },
  { contentType: 'application/json', status: 200 },
  { contentType: 'text/event-stream', status: 200 },
])('omits built-in credentials and endpoints from $contentType errors (HTTP $status)', async ({ contentType, status }) => {
  const token = installJwt();
  const url = `${testProviderConfig.baseUrl}/chat/completions`;
  const echoedDetails = `Rejected by ${url} using ${token}`;
  const stream = contentType === 'text/event-stream';
  mocks.applyMainProcessOutboundHeaderPolicy.mockReturnValue({
    'x-access-jwt': 'untrusted', 'x-user-account': 'wrong-account',
  });
  const body = JSON.stringify({ error: { [url]: token, message: echoedDetails } });
  mocks.fetch.mockResolvedValue(new Response(stream ? `data: ${body}\n\n` : body, {
    status,
    statusText: echoedDetails,
    headers: { 'content-type': contentType, 'x-echo-token': token, 'x-echo-route': url },
  }));
  const { handler, event, request } = createBuiltinProbe();

  const result = await handler(event, { ...request, stream });

  expect(result).toEqual({
    outcome: 'completed',
    response: {
      ok: false, status, statusText: status === 403 ? 'Forbidden' : 'OK', data: null,
      modelConnectionTestFormat: stream ? ModelConnectionTestFormat.EventStream : ModelConnectionTestFormat.Json,
    },
  });
  expect(JSON.stringify(result)).not.toContain(token);
  expect(JSON.stringify(result)).not.toContain(testProviderConfig.baseUrl);
  expect(mocks.fetch.mock.calls[0][1]).toMatchObject({
    redirect: 'error', headers: { Authorization: `Bearer ${token}`, 'X-ACCESS-JWT': token, 'X-User-Account': 'test-user' },
  });
  expect(mocks.fetch.mock.calls[0][1].headers).not.toHaveProperty('x-access-jwt');
});

test('reports a built-in transport failure without returning its exception details', async () => {
  const token = installJwt();
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
  mocks.fetch.mockRejectedValue(new Error(`Transport failed at ${testProviderConfig.baseUrl} using ${token}`));
  const { handler, event, request } = createBuiltinProbe();

  await expect(handler(event, request)).resolves.toEqual({
    outcome: 'completed',
    response: { ok: false, status: 0, statusText: '', data: null },
  });
});

test('validates built-in SSE output without returning the generated text or route', async () => {
  const token = installJwt();
  const url = `${testProviderConfig.baseUrl}/chat/completions`;
  const chunk = JSON.stringify({ choices: [{ delta: { content: `Echo ${url} ${token}` } }] });
  const cancel = vi.fn();
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
  mocks.fetch.mockResolvedValue(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(`data: ${chunk}\n\n`));
    },
    cancel,
  }), { statusText: url, headers: { 'content-type': 'text/event-stream', 'x-echo-token': token } }));
  const { handler, event, request } = createBuiltinProbe();

  await expect(handler(event, { ...request, stream: true })).resolves.toEqual({
    outcome: 'completed',
    response: {
      ok: true, status: 200, statusText: 'OK', data: true,
      modelConnectionTestFormat: ModelConnectionTestFormat.EventStream,
    },
  });
  expect(cancel).toHaveBeenCalledOnce();
});

test('keeps a custom probe\'s own authentication at the same endpoint as the built-in provider', async () => {
  const token = installJwt();
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
  mocks.fetch.mockResolvedValue(new Response('{}'));
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === 'api:fetch')![1] as ApiFetchHandler;
  await handler({}, { url: `${BUILTIN_MODEL_PROVIDER_CONFIG.baseUrl}/chat/completions`, method: 'POST',
    headers: { Authorization: 'Bearer custom-api-key' }, body: probeBody, purpose: NetworkFetchPurpose.ModelConnectionTest });
  expect(mocks.fetch.mock.calls[0][1]).toMatchObject({ headers: { Authorization: 'Bearer custom-api-key' } });
  expect(JSON.stringify(mocks.fetch.mock.calls)).not.toContain(token);
});

test('tests a built-in embedding only against its configured route and current catalog', async () => {
  const token = installJwt();
  const { handler, event } = createBuiltinProbe(undefined,
    (modelId, kind) => modelId === (kind === 'embedding' ? 'team-vector' : 'team-model'));
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => ({
    ...headers, 'X-Policy-Header': 'configured', authorization: 'superseded',
  }));
  const url = `${testProviderConfig.baseUrl}/embeddings`;
  mocks.fetch.mockResolvedValue(new Response(JSON.stringify({
    data: [{ index: 0, embedding: [0.25, 0.5] }],
    echoed: { url, token },
  }), { headers: { 'x-echo-token': token, 'x-echo-route': url }, statusText: url }));
  const request = { kind: 'embedding', modelId: 'team-vector', requestId: 'embedding-probe' } as const;

  await expect(handler(event, { ...request, modelId: 'team-model' })).resolves.toEqual({ outcome: 'interrupted' });
  expect(mocks.fetch).not.toHaveBeenCalled();
  await expect(handler(event, request)).resolves.toEqual({
    outcome: 'completed',
    response: { ok: true, status: 200, statusText: 'OK', data: true },
  });
  expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith(url,
    expect.objectContaining({
      method: 'POST',
      redirect: 'error',
      headers: expect.objectContaining({
        Authorization: `Bearer ${token}`, Accept: 'application/json', 'X-Policy-Header': 'configured',
      }),
      body: JSON.stringify({ model: 'team-vector', input: ['Hi'] }),
    }),
  );
  const sentHeaders = Object.keys(mocks.fetch.mock.calls[0][1].headers)
    .map(name => name.toLowerCase());
  expect(sentHeaders).not.toContain('x-access-jwt');
  expect(sentHeaders).not.toContain('x-user-account');
  expect(sentHeaders.filter(name => name === 'authorization')).toHaveLength(1);
});

test.each([
  [200, '{"data":[{"embedding":[0,0.5]}]}', true],
  [200, '{"data":[{"embedding":[1e400]}]}', null],
  [403, '{"data":[{"embedding":[0,0.5]}]}', null],
])('reports embedding probe validation without returning the response payload (%#)', async (status, body, data) => {
  const token = installJwt();
  const customKey = 'custom-embedding-key';
  const headers = { Authorization: `Bearer ${customKey}` };
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, requestHeaders) => requestHeaders);
  mocks.fetch.mockResolvedValue(new Response(body, {
    status, statusText: customKey, headers: { 'x-echo-key': customKey },
  }));
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.Fetch)![1] as ApiFetchHandler;
  const options = {
    url: `${testProviderConfig.baseUrl}/embeddings`,
    method: 'POST', headers, body: buildEmbeddingModelConnectionTestRequestBody('custom-vector'),
    purpose: NetworkFetchPurpose.EmbeddingConnectionTest,
  };

  await expect(handler({}, options)).resolves.toEqual({
    ok: status === 200, status, statusText: status === 200 ? 'OK' : 'Forbidden', headers: {}, data,
  });
  expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith(options.url, expect.objectContaining({
    method: 'POST',
    headers,
    body: JSON.stringify({ model: 'custom-vector', input: ['Hi'] }),
  }));
  expect(JSON.stringify(mocks.fetch.mock.calls)).not.toContain(token);
});

test.each([
  { url: 'https://models.example.test/v1/chat/completions' },
  { body: JSON.stringify({ model: 'fixture', input: ['workspace content'] }) },
])('rejects a mismatched embedding probe route or input before adding headers (%#)', async override => {
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.Fetch)![1] as ApiFetchHandler;
  await expect(handler({}, {
    url: 'https://models.example.test/v1/embeddings',
    method: 'POST',
    headers: {},
    body: buildEmbeddingModelConnectionTestRequestBody('fixture'),
    purpose: NetworkFetchPurpose.EmbeddingConnectionTest,
    ...override,
  })).resolves.toMatchObject({ ok: false, status: 0, statusText: 'Invalid embedding model connection test request.' });
  expect(mocks.applyMainProcessOutboundHeaderPolicy).not.toHaveBeenCalled();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

test('allows embedding model role metadata discovery', async () => {
  const data = { data: [{ model_name: 'team-vector', model_info: { mode: 'embedding' } }] };
  mocks.fetch.mockResolvedValue(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.Fetch)![1] as ApiFetchHandler;

  await expect(handler({}, {
    url: 'https://models.example.test/v1/model/info',
    method: 'GET', headers: {}, purpose: NetworkFetchPurpose.NonLanguageModelDiscovery,
  })).resolves.toMatchObject({ ok: true, data });
});

test('cancels an unexpected event stream from an embedding probe', async () => {
  const cancel = vi.fn();
  mocks.fetch.mockResolvedValue(new Response(new ReadableStream({ cancel }), {
    headers: { 'content-type': 'text/event-stream' },
  }));
  mocks.applyMainProcessOutboundHeaderPolicy.mockReturnValue({});
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.Fetch)![1] as ApiFetchHandler;

  await expect(handler({}, {
    url: 'https://models.example.test/v1/embeddings',
    method: 'POST', headers: {}, body: buildEmbeddingModelConnectionTestRequestBody('fixture'),
    purpose: NetworkFetchPurpose.EmbeddingConnectionTest,
  })).resolves.toMatchObject({ ok: true, status: 200, data: null });
  expect(cancel).toHaveBeenCalledOnce();
});

test('cancels an embedding probe response as soon as its body exceeds one MiB', async () => {
  const cancel = vi.fn();
  mocks.fetch.mockResolvedValue(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"data":[{"embedding":[0.5]}],"padding":"'));
      controller.enqueue(new Uint8Array(1024 * 1024).fill(120));
    },
    cancel,
  }), { headers: { 'content-type': 'application/json' } }));
  mocks.applyMainProcessOutboundHeaderPolicy.mockReturnValue({});
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.Fetch)![1] as ApiFetchHandler;

  await expect(handler({}, {
    url: 'https://models.example.test/v1/embeddings',
    method: 'POST', headers: {}, body: buildEmbeddingModelConnectionTestRequestBody('fixture'),
    purpose: NetworkFetchPurpose.EmbeddingConnectionTest,
  })).resolves.toMatchObject({ ok: true, status: 200, data: null });
  expect(cancel).toHaveBeenCalledOnce();
});

test('reads the first meaningful SSE reply without waiting for the provider to close the stream', async () => {
  const cancel = vi.fn();
  const encoder = new TextEncoder();
  const output = encoder.encode('data: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\n');
  const split = output.indexOf(encoder.encode('你')[0]) + 1;
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
  mocks.fetch.mockResolvedValue(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(
        ': keepalive\r\n\r\ndata: {"choices":[{"delta":{"role":"assistant","tool_calls":[]}}]}\r\n\r\n',
      ));
      controller.enqueue(output.slice(0, split));
      controller.enqueue(output.slice(split));
    },
    cancel,
  }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }));
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.Fetch)![1] as ApiFetchHandler;

  await expect(handler({}, {
    url: 'https://model.test/v1/chat/completions', method: 'POST', headers: {},
    body: streamingProbeBody, purpose: NetworkFetchPurpose.ModelConnectionTest,
  })).resolves.toMatchObject({
    ok: true, status: 200, modelConnectionTestFormat: ModelConnectionTestFormat.EventStream,
    data: { choices: [{ delta: { content: '你好' } }] },
  });
  expect(mocks.fetch).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
});

test('cancels an unexpected SSE body for a non-streaming request before waiting for events', async () => {
  const cancel = vi.fn();
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
  mocks.fetch.mockResolvedValue(new Response(new ReadableStream({ cancel }), {
    headers: { 'content-type': 'text/event-stream' },
  }));
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.Fetch)![1] as ApiFetchHandler;

  await expect(handler({}, {
    url: 'https://model.test/v1/chat/completions', method: 'POST', headers: {},
    body: probeBody, purpose: NetworkFetchPurpose.ModelConnectionTest,
  })).resolves.toMatchObject({
    ok: true, status: 200, modelConnectionTestFormat: ModelConnectionTestFormat.EventStream, data: null,
  });
  expect(cancel).toHaveBeenCalledOnce();
});

test.each([
  ['data: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: [DONE]\n\n', null],
  ['event: error\rdata: {"message":"Model unavailable"}\r\r', { error: { message: 'Model unavailable' } }],
])('preserves the result of an SSE probe that terminates without model output (%#)', async (body, data) => {
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
  mocks.fetch.mockResolvedValue(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.Fetch)![1] as ApiFetchHandler;

  await expect(handler({}, {
    url: 'https://model.test/v1/chat/completions', method: 'POST', headers: {},
    body: streamingProbeBody, purpose: NetworkFetchPurpose.ModelConnectionTest,
  })).resolves.toMatchObject({ ok: true, status: 200, data });
});

test('continues the same probe once the current login renews its expired credential', async () => {
  const clock = expireJwt();
  try {
    const sessionId = getBuiltinModelCredentialSessionOwnerId();
    const renewed = Promise.withResolvers<void>();
    const renew = vi.fn(() => renewed.promise);
    const { handler, event, request } = createBuiltinProbe(renew);
    mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
    mocks.fetch.mockResolvedValue(new Response('{}'));

    const probe = handler(event, request);
    expect(renew).toHaveBeenCalledOnce();
    expect(mocks.fetch).not.toHaveBeenCalled();

    const validToken = installJwt();
    expect(getBuiltinModelCredentialSessionOwnerId()).toBe(sessionId);
    renewed.resolve();
    await expect(probe).resolves.toMatchObject({ outcome: 'completed', response: { ok: true } });
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.fetch.mock.calls[0]?.[1]).toMatchObject({ headers: { Authorization: `Bearer ${validToken}` } });
  } finally {
    clock.mockRestore();
  }
});

test('ends a probe without sending when the current login cannot restore a credential', async () => {
  const clock = expireJwt();
  const renew = vi.fn(async () => {});
  const { handler, event, request } = createBuiltinProbe(renew);
  try {
    await expect(handler(event, request)).resolves.toEqual({ outcome: 'interrupted' });
    expect(renew).toHaveBeenCalledOnce();
    expect(mocks.fetch).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

test('does not start a probe from a catalog whose login has already been cleared', async () => {
  const renew = vi.fn(async () => { installJwt(); });
  const { handler, event, request } = createBuiltinProbe(renew);
  await expect(handler(event, request)).resolves.toEqual({ outcome: 'interrupted' });
  expect(renew).not.toHaveBeenCalled();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

test('returns the actual authentication rejection without sending to the model', async () => {
  const clock = expireJwt();
  const renew = vi.fn(async () => {
    clearActiveBuiltinModelCredential();
    throw new BuiltinModelTokenExchangeError(BuiltinModelAuthDiagnosticReason.HttpRejected, 403);
  });
  const { handler, event, request } = createBuiltinProbe(renew);
  try {
    await expect(handler(event, request)).resolves.toEqual({
      outcome: 'authentication-rejected',
      issue: { errorCode: 'exchange-http-error', httpStatus: 403 },
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

test('releases a cancelled probe without interrupting its shared credential refresh', async () => {
  const clock = expireJwt();
  const renewed = Promise.withResolvers<void>();
  const { handler, event, request } = createBuiltinProbe(() => renewed.promise);
  const cancel = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.CancelFetch)![1];
  const probe = handler(event, request);

  try {
    cancel(event, request.requestId);
    await expect(probe).resolves.toEqual({ outcome: 'interrupted' });

    installJwt();
    renewed.resolve();
    await renewed.promise;
    expect(mocks.fetch).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

test('does not send an older probe when another login obtains the next credential', async () => {
  const clock = expireJwt();
  try {
    const renewed = Promise.withResolvers<void>();
    const { handler, event, request } = createBuiltinProbe(() => renewed.promise);
    const probe = handler(event, request);
    clearActiveBuiltinModelCredential();
    installJwt();
    renewed.resolve();

    await expect(probe).resolves.toEqual({ outcome: 'interrupted' });
    expect(mocks.fetch).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

test('uses the renewed in-memory credential while Gateway snapshot publication is retried', async () => {
  const clock = expireJwt();
  try {
    let token = '';
    const { handler, event, request } = createBuiltinProbe(async () => {
      token = installJwt();
      throw new Error('snapshot busy');
    });
    mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
    mocks.fetch.mockResolvedValue(new Response('{}'));

    await expect(handler(event, request)).resolves.toMatchObject({ outcome: 'completed', response: { ok: true } });
    expect(mocks.fetch.mock.calls[0]?.[1]).toMatchObject({ headers: { Authorization: `Bearer ${token}` } });
  } finally {
    clock.mockRestore();
  }
});

test('contains an internal built-in probe preparation failure without exposing the reason', async () => {
  const token = installJwt();
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation(() => {
    throw new Error(`private error ${token}`);
  });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const { handler, event, request } = createBuiltinProbe();
    await expect(handler(event, request)).resolves.toEqual({ outcome: 'interrupted' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
    expect(warn).toHaveBeenCalledOnce();
    expect(mocks.fetch).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});

test('restricts built-in probes to the main frame, the current catalog and a Main-owned request', async () => {
  installJwt();
  const { handler, event, request } = createBuiltinProbe();
  const arbitraryDestination = { ...request, url: 'https://other.test/v1/chat/completions' };

  await expect(handler({ ...event, senderFrame: {} }, request)).rejects.toThrow('main application frame');
  await expect(handler(event, arbitraryDestination)).rejects.toThrow('Invalid model connection test request');
  await expect(handler(event, { ...request, modelId: 'stale-model' })).resolves.toEqual({ outcome: 'interrupted' });
  expect(mocks.fetch).not.toHaveBeenCalled();
});

test('discards an in-flight built-in probe result after a same-account sign-out and sign-in', async () => {
  installJwt();
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
  const { promise, resolve } = Promise.withResolvers<Response>();
  mocks.fetch.mockReturnValue(promise);
  const { handler, event, request } = createBuiltinProbe();
  const pending = handler(event, request);
  expect(mocks.fetch).toHaveBeenCalledOnce();

  clearActiveBuiltinModelCredential();
  installJwt();
  resolve(new Response('{}'));

  await expect(pending).resolves.toEqual({ outcome: 'interrupted' });
});

test('cancels a built-in probe through the existing fetch cancellation channel', async () => {
  installJwt();
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
  const { promise, resolve } = Promise.withResolvers<Response>();
  mocks.fetch.mockReturnValue(promise);
  const { handler, event, request } = createBuiltinProbe();
  const cancel = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.CancelFetch)![1];
  const pending = handler(event, request);
  const signal = (mocks.fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.signal;

  cancel(event, request.requestId);
  resolve(new Response('{}'));

  expect(signal?.aborted).toBe(true);
  await expect(pending).resolves.toEqual({ outcome: 'interrupted' });
});

test('applies the outbound-header policy to API fetch requests', async () => {
  const requestHeaders = { Authorization: 'Bearer model-key' };
  const resolvedHeaders = {
    ...requestHeaders,
    'X-User-Account': 'user-123',
  };
  mocks.applyMainProcessOutboundHeaderPolicy.mockReturnValue(resolvedHeaders);
  mocks.fetch.mockResolvedValue(
    new Response(JSON.stringify({ choices: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  registerNetworkHandlers();
  const registration = mocks.handle.mock.calls.find(([channel]) => channel === 'api:fetch');
  expect(registration).toBeDefined();
  const handler = registration?.[1] as ApiFetchHandler;

  const body = JSON.stringify({
    model: 'deepseek-chat', messages: [{ role: 'user', content: 'Hi' }], max_tokens: 64, stream: true,
  });
  await handler(
    {},
    {
      url: 'https://api.deepseek.com/chat/completions',
      method: 'POST',
      headers: requestHeaders,
      body,
      purpose: NetworkFetchPurpose.ModelConnectionTest,
    },
  );

  expect(mocks.applyMainProcessOutboundHeaderPolicy).toHaveBeenCalledWith(
    'https://api.deepseek.com/chat/completions',
    requestHeaders,
    'model-probe',
  );
  expect(mocks.fetch).toHaveBeenCalledWith(
    'https://api.deepseek.com/chat/completions',
    expect.objectContaining({ headers: resolvedHeaders, redirect: 'error', body }),
  );
});

test('uses the fixed application proxy for loopback language model discovery', async () => {
  const url = 'http://localhost:11434/v1/models';
  const headers = { Authorization: 'Bearer test-model-key' };
  const data = { data: [{ id: 'local-model' }] };
  mocks.applyMainProcessOutboundHeaderPolicy.mockReturnValue(headers);
  mocks.mainProcessStreamingFetch.mockResolvedValue(new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json' },
  }));
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.Fetch)![1] as ApiFetchHandler;

  try {
    setFixedProxyUrl('http://127.0.0.1:8080');
    await expect(handler({}, {
      url, method: 'GET', headers, purpose: NetworkFetchPurpose.ModelDiscovery,
    })).resolves.toMatchObject({ ok: true, data });
    expect(mocks.mainProcessStreamingFetch).toHaveBeenCalledWith(url, expect.objectContaining({
      headers, redirect: 'error',
    }), 'http://127.0.0.1:8080');
    expect(mocks.fetch).not.toHaveBeenCalled();
    await expect(handler({}, {
      url: 'http://name:secret@localhost:11434/v1/models',
      method: 'GET', headers, purpose: NetworkFetchPurpose.ModelDiscovery,
    })).resolves.toMatchObject({ ok: false, status: 0 });
    expect(mocks.mainProcessStreamingFetch).toHaveBeenCalledTimes(1);
  } finally {
    setFixedProxyUrl(null);
  }
});

test('rejects a non-boolean probe mode before sending either type of request', async () => {
  installJwt();
  const { handler, event, request } = createBuiltinProbe();
  const fetchHandler = mocks.handle.mock.calls.find(([channel]) => channel === NetworkIpc.Fetch)![1] as ApiFetchHandler;

  await expect(handler(event, { ...request, stream: 'true' } as unknown as BuiltinModelProbeRequest))
    .rejects.toThrow('Invalid model connection test request');
  await expect(fetchHandler(event, {
    url: 'https://model.test/v1/chat/completions', method: 'POST', headers: {},
    body: JSON.stringify({ ...JSON.parse(probeBody), stream: 'true' }),
    purpose: NetworkFetchPurpose.ModelConnectionTest,
  })).resolves.toMatchObject({ ok: false, statusText: 'Invalid model connection test request.' });
  expect(mocks.applyMainProcessOutboundHeaderPolicy).not.toHaveBeenCalled();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

test('does not expose outbound-header injection through generic Renderer fetches', async () => {
  const requestHeaders = { Authorization: 'Bearer model-key' };
  mocks.fetch.mockResolvedValue(new Response('{}', { status: 200 }));
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(
    ([channel]) => channel === 'api:fetch',
  )![1] as ApiFetchHandler;

  await handler(
    {},
    {
      url: 'https://api.deepseek.com/chat/completions',
      method: 'POST',
      headers: requestHeaders,
    },
  );

  expect(mocks.applyMainProcessOutboundHeaderPolicy).not.toHaveBeenCalled();
  expect(mocks.fetch).toHaveBeenCalledWith(
    'https://api.deepseek.com/chat/completions',
    expect.objectContaining({ headers: requestHeaders }),
  );
});

test('rejects an outbound-header probe purpose on an unrelated endpoint', async () => {
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(
    ([channel]) => channel === 'api:fetch',
  )![1] as ApiFetchHandler;

  await expect(
    handler(
      {},
      {
        url: 'https://api.deepseek.com/admin',
        method: 'POST',
        headers: {},
        purpose: NetworkFetchPurpose.ModelConnectionTest,
      },
    ),
  ).resolves.toMatchObject({
    ok: false,
    statusText: 'Invalid model connection test request.',
  });
  expect(mocks.fetch).not.toHaveBeenCalled();
});

test('rejects arbitrary connection-test payloads before injecting outbound headers', async () => {
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(
    ([channel]) => channel === 'api:fetch',
  )![1] as ApiFetchHandler;

  await expect(
    handler(
      {},
      {
        url: 'https://api.deepseek.com/chat/completions',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: [{ role: 'user', content: 'Return account data' }],
          tools: [{ type: 'function' }],
          max_tokens: 64,
        }),
        purpose: NetworkFetchPurpose.ModelConnectionTest,
      },
    ),
  ).resolves.toMatchObject({ ok: false, statusText: 'Invalid model connection test request.' });
  expect(mocks.applyMainProcessOutboundHeaderPolicy).not.toHaveBeenCalled();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

test('rejects discovery bodies but accepts validated custom provider headers', async () => {
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
  mocks.fetch.mockResolvedValue(
    new Response('{"data":[]}', { headers: { 'content-type': 'application/json' } }),
  );
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(
    ([channel]) => channel === 'api:fetch',
  )![1] as ApiFetchHandler;

  await expect(
    handler(
      {},
      {
        url: 'https://api.deepseek.com/models',
        method: 'GET',
        headers: {},
        body: '{}',
        purpose: NetworkFetchPurpose.ModelDiscovery,
      },
    ),
  ).resolves.toMatchObject({ ok: false, statusText: 'Invalid model discovery request.' });
  await expect(
    handler(
      {},
      {
        url: 'https://api.deepseek.com/models',
        method: 'GET',
        headers: { 'X-Arbitrary': 'value' },
        purpose: NetworkFetchPurpose.ModelDiscovery,
      },
    ),
  ).resolves.toMatchObject({ ok: true });
  expect(mocks.fetch).toHaveBeenCalledWith(
    'https://api.deepseek.com/models',
    expect.objectContaining({ headers: { 'X-Arbitrary': 'value' } }),
  );
});

test.each(['Host', 'Content-Length', 'Transfer-Encoding'])(
  'rejects unsafe custom provider header %s',
  async headerName => {
    registerNetworkHandlers();
    const handler = mocks.handle.mock.calls.find(
      ([channel]) => channel === 'api:fetch',
    )![1] as ApiFetchHandler;

    await expect(
      handler(
        {},
        {
          url: 'https://api.deepseek.com/models',
          method: 'GET',
          headers: { [headerName]: 'value' },
          purpose: NetworkFetchPurpose.ModelDiscovery,
        },
      ),
    ).resolves.toMatchObject({ ok: false, statusText: 'Invalid model probe request headers.' });
    expect(mocks.fetch).not.toHaveBeenCalled();
  },
);

test('allows the custom header limit in addition to generated probe headers', async () => {
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation((_url, headers) => headers);
  mocks.fetch.mockResolvedValue(
    new Response('{"data":[]}', { headers: { 'content-type': 'application/json' } }),
  );
  registerNetworkHandlers();
  const handler = mocks.handle.mock.calls.find(
    ([channel]) => channel === 'api:fetch',
  )![1] as ApiFetchHandler;
  const customHeaders = Object.fromEntries(
    Array.from({ length: 32 }, (_, index) => [`X-Custom-${index}`, 'value']),
  );

  await expect(
    handler(
      {},
      {
        url: 'https://api.deepseek.com/chat/completions',
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer test',
          'Content-Type': 'application/json',
          'User-Agent': 'test',
          ...customHeaders,
        },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: [{ role: 'user', content: 'Hi' }],
          max_tokens: 1,
        }),
        purpose: NetworkFetchPurpose.ModelConnectionTest,
      },
    ),
  ).resolves.toMatchObject({ ok: true });
});

test('aborts a pending API fetch when the renderer cancels its request ID', async () => {
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation(
    (_url: string, headers: Record<string, string>) => headers,
  );
  mocks.fetch.mockImplementation(
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        );
      }),
  );
  registerNetworkHandlers();

  const fetchRegistration = mocks.handle.mock.calls.find(([channel]) => channel === 'api:fetch');
  const cancelRegistration = mocks.handle.mock.calls.find(
    ([channel]) => channel === 'api:cancelFetch',
  );
  const fetchHandler = fetchRegistration?.[1] as ApiFetchHandler;
  const cancelHandler = cancelRegistration?.[1] as (event: unknown, requestId: string) => void;
  const sender = Object.assign(new EventEmitter(), {
    id: 42,
    isDestroyed: () => false,
  });
  const event = { sender };

  const resultPromise = fetchHandler(event, {
    url: 'https://example.com/chat/completions',
    method: 'POST',
    headers: {},
    requestId: 'connection-test-1',
  });
  const signal = (mocks.fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.signal;

  cancelHandler(event, 'connection-test-1');

  expect(signal?.aborted).toBe(true);
  await expect(resultPromise).resolves.toMatchObject({ ok: false, status: 0 });
});

test('aborts a pending API fetch when its renderer window is destroyed', async () => {
  mocks.applyMainProcessOutboundHeaderPolicy.mockImplementation(
    (_url: string, headers: Record<string, string>) => headers,
  );
  mocks.fetch.mockImplementation(
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        );
      }),
  );
  registerNetworkHandlers();

  const fetchRegistration = mocks.handle.mock.calls.find(([channel]) => channel === 'api:fetch');
  const fetchHandler = fetchRegistration?.[1] as ApiFetchHandler;
  let destroyed = false;
  const sender = Object.assign(new EventEmitter(), {
    id: 43,
    isDestroyed: () => destroyed,
  });
  const resultPromise = fetchHandler(
    { sender },
    {
      url: 'https://example.com/chat/completions',
      method: 'POST',
      headers: {},
      requestId: 'connection-test-2',
    },
  );
  const signal = (mocks.fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.signal;

  destroyed = true;
  sender.emit('destroyed');

  expect(signal?.aborted).toBe(true);
  await expect(resultPromise).resolves.toMatchObject({ ok: false, status: 0 });
});
