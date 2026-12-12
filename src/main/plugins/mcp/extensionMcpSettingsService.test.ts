import { expect, test, vi } from 'vitest';

import type { ExtensionProvidedMcpServer } from '../../../shared/plugins/mcp';
import {
  ExtensionMcpSettingsService,
  withExtensionMcpManagement,
} from './extensionMcpSettingsService';

const raw: ExtensionProvidedMcpServer = {
  id: 'extension:plugin:server',
  name: 'server',
  providerId: 'plugin',
  providerName: 'Plugin',
  providerDescription: '',
  enabled: true,
  supported: true,
  toggleable: true,
  configurable: true,
  transportType: 'stdio',
};
const managed = (server = raw) => withExtensionMcpManagement(server, new Set(), new Set());
const harness = (override?: Record<string, unknown>) => {
  const servers: Record<string, Record<string, unknown>> = override ? { server: override } : {};
  const config = { mcp: { servers } };
  let enabled = override?.enabled !== false;
  let revision = 'revision';
  let appliedConfigHash = revision;
  let applyChanges = true;
  const request = vi.fn(async (method: string, params?: unknown): Promise<unknown> => {
    if (method === 'config.get') {
      return { valid: true, hash: revision, config, configRevisionHash: revision, appliedConfigHash };
    }
    if ((params as { raw: string }).raw === '{}') return { ok: true, noop: true };
    const patch = JSON.parse((params as { raw: string }).raw).mcp.servers.server;
    if (patch === null) delete servers.server;
    else servers.server = { ...servers.server, ...patch };
    enabled = patch === null || patch.enabled !== false;
    revision = 'new-revision';
    if (applyChanges) appliedConfigHash = revision;
    return { ok: true };
  });
  const listServers = vi.fn(async () => [managed({ ...raw, enabled })]);
  const readDefinition = vi.fn(async () => ({ command: 'node', args: ['default.mjs'] }));
  return {
    request,
    listServers,
    deferApplication: () => { applyChanges = false; },
    readDefinition,
    service: new ExtensionMcpSettingsService({
      request: request as never,
      listServers,
      readDefinition,
    }),
  };
};

test('writes only a native disable marker and confirms application before reporting success', async () => {
  const h = harness();
  expect(await h.service.setEnabled({ id: raw.id, enabled: false })).toMatchObject({
    success: true,
    extensionServers: [{ enabled: false }],
  });
  expect(h.request).toHaveBeenCalledWith('config.patch', {
    baseHash: 'revision',
    raw: JSON.stringify({ mcp: { servers: { server: { enabled: false } } } }),
    response: 'summary',
  });
  expect(h.request.mock.calls.map(([method]) => method)).toEqual(['config.get', 'config.patch', 'config.get']);
  expect(h.listServers).toHaveBeenCalledTimes(2);
});

test.each([
  [{ enabled: false }, null],
  [{ enabled: false, command: 'node', args: ['custom.mjs'] }, { enabled: true }],
])(
  're-enabling removes a disable-only marker but preserves custom parameters',
  async (override, expected) => {
    const h = harness(override as Record<string, unknown>);
    expect(await h.service.setEnabled({ id: raw.id, enabled: true })).toMatchObject({
      success: true,
    });
    expect(h.request).toHaveBeenCalledWith('config.patch', {
      baseHash: 'revision',
      raw: JSON.stringify({ mcp: { servers: { server: expected } } }),
      response: 'summary',
    });
  },
);

test('reads selected native parameters without writing configuration', async () => {
  const h = harness({ command: 'node', env: { TOKEN: '__OPENCLAW_REDACTED__' } });
  expect(await h.service.readSettings(raw.id)).toMatchObject({
    success: true,
    value: { definition: { command: 'node', env: { TOKEN: '__OPENCLAW_REDACTED__' } } },
  });
  expect(h.request.mock.calls.some(([method]) => method === 'config.patch')).toBe(false);
});

test('loads complete native defaults behind a disable-only override', async () => {
  const h = harness({ enabled: false });
  expect(await h.service.readSettings(raw.id)).toMatchObject({
    success: true,
    value: {
      override: { enabled: false },
      definition: { command: 'node', args: ['default.mjs'], enabled: false },
    },
  });
  expect(h.readDefinition).toHaveBeenCalledExactlyOnceWith(raw.id);
});

test('reads native source references without expanding or persisting them', async () => {
  const h = harness();
  h.request.mockImplementation(async () => ({
    valid: true,
    hash: 'revision',
    config: {
      mcp: { servers: { server: { command: 'node', env: { TOKEN: '__OPENCLAW_REDACTED__' } } } },
    },
    sourceConfig: {
      mcp: { servers: { server: { command: 'node', env: { TOKEN: '${MCP_TOKEN}' } } } },
    },
  }));
  expect(await h.service.readSettings(raw.id)).toMatchObject({
    success: true,
    value: { override: { env: { TOKEN: '${MCP_TOKEN}' } } },
  });
});

test('rejects forged identities before writing', async () => {
  const h = harness();
  expect(
    await h.service.setEnabled({ id: 'extension:other:server', enabled: false }),
  ).toEqual({ success: false, code: 'forbidden' });
  expect(h.request.mock.calls.filter(([method]) => method === 'config.patch')).toHaveLength(0);
});

test.each([
  undefined,
  {},
  { id: raw.id, enabled: 'false' },
  { id: raw.id, enabled: false, providerId: 'other' },
])('rejects malformed switch payloads', async input => {
  const h = harness();
  expect(await h.service.setEnabled(input)).toEqual({ success: false, code: 'invalid' });
  expect(h.request).not.toHaveBeenCalled();
});

test('uses the applied configuration and current inventory after a lost switch reply', async () => {
  const h = harness();
  const request = h.request.getMockImplementation()!;
  h.request.mockImplementation(async (method, params) => {
    const result = await request(method, params);
    if (method === 'config.patch') {
      throw Object.assign(new Error('request timeout: config.patch'), {
        code: 'CLIENT_TIMEOUT', requestSent: true,
      });
    }
    return result;
  });

  await expect(h.service.setEnabled({ id: raw.id, enabled: false })).resolves.toMatchObject({
    success: true,
    extensionServers: [{ id: raw.id, enabled: false }],
  });
  expect(h.request.mock.calls.map(([method]) => method)).toEqual(['config.get', 'config.patch', 'config.get']);
});

test('reports the actual timeout when readback cannot establish the switch change', async () => {
  const h = harness();
  h.request.mockImplementation(async method => {
    if (method === 'config.get') return { valid: true, hash: 'revision', config: {} };
    throw Object.assign(new Error('request timeout: config.patch'), {
      code: 'CLIENT_TIMEOUT', requestSent: true,
    });
  });
  expect(await h.service.setEnabled({ id: raw.id, enabled: false })).toEqual({
    success: false,
    code: 'timed-out',
    operationUnconfirmed: true,
  });
  expect(h.request.mock.calls.filter(([method]) => method === 'config.patch')).toHaveLength(1);
});

test('reports failure when runtime application cannot be confirmed', async () => {
  const h = harness();
  h.deferApplication();
  const input = { id: raw.id, enabled: false };
  await expect(h.service.setEnabled(input)).resolves.toEqual({
    success: false, code: 'saved-not-applied', mutationCompleted: true,
  });
  // The no-op retry must not mistake the newly saved state for the active revision.
  await expect(h.service.setEnabled(input)).resolves.toEqual({ success: false, code: 'apply-failed' });
  expect(h.request.mock.calls.filter(([method]) => method === 'config.patch')).toHaveLength(1);
});

test('preserves the native save receipt when reading the current state fails', async () => {
  const h = harness();
  const list = h.listServers.getMockImplementation()!;
  h.listServers.mockImplementationOnce(list).mockRejectedValueOnce(new Error('read failed'));

  await expect(h.service.setEnabled({ id: raw.id, enabled: false })).resolves.toEqual({
    success: false, code: 'read-failed', mutationCompleted: true,
  });
});

test('confirms an already applied MCP state against the current authored revision without writing', async () => {
  const h = harness();
  const input = { id: raw.id, enabled: true };

  await expect(h.service.setEnabled(input)).resolves.toMatchObject({ success: true });

  expect(h.request).toHaveBeenLastCalledWith('config.patch', {
    baseHash: 'revision', raw: '{}', response: 'summary',
  });
});

test('protects managed providers, name collisions and unavailable native ownership', () => {
  for (const server of [
    withExtensionMcpManagement(raw, new Set(), new Set(['plugin'])),
    withExtensionMcpManagement(raw, new Set(['server']), new Set()),
    managed({ ...raw, toggleable: false, configurable: false }),
  ]) {
    expect(server.management?.enable.allowed).toBe(false);
    expect(server.management?.disable.allowed).toBe(false);
    expect(server.management?.configure.allowed).toBe(false);
  }
  expect(managed().management?.configure.allowed).toBe(false);
  const repairable = managed({ ...raw, toggleable: false, supported: false });
  expect(repairable.management?.enable.allowed).toBe(false);
  expect(repairable.management?.configure.allowed).toBe(false);
});
