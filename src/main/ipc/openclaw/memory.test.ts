import { ipcMain } from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MemoryIndexHealth, MemoryIpc } from '../../../shared/openclaw/memory';
import type { OpenClawEngineManager } from '../../openclaw/runtime/openclawEngineManager';
import {
  normalizeMemoryIndexStatus,
  registerOpenClawMemoryHandlers,
  resolveMemoryWorkspace,
  scanMemoryDocuments,
} from './memory';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));

const temporaryDirectories: string[] = [];

const createTemporaryDirectory = (): string => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-memory-test-'));
  temporaryDirectories.push(directory);
  return directory;
};

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('scanMemoryDocuments', () => {
  it('groups profile, long-term, daily, and dreaming Markdown without including unrelated files', async () => {
    const workspace = createTemporaryDirectory();
    fs.mkdirSync(path.join(workspace, 'memory', 'dreaming', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(workspace, 'MEMORY.md'), '# Durable facts\n\n- Prefer TypeScript.');
    fs.writeFileSync(
      path.join(workspace, 'USER.md'),
      '# User profile\n\n- Prefers concise replies.',
    );
    fs.writeFileSync(
      path.join(workspace, 'memory', '2026-07-19-project.md'),
      '# ***\r\n# **Project update**\r\n\r\nThe release is ready.',
    );
    fs.writeFileSync(
      path.join(workspace, 'memory', 'dreaming', 'deep', '2026-07-19.md'),
      '# Deep review\n\nA lasting update.',
    );
    fs.writeFileSync(path.join(workspace, 'notes.md'), '# Not memory');

    const documents = await scanMemoryDocuments(workspace);

    expect(documents).toHaveLength(4);
    expect(documents.map(document => [document.relativePath, document.kind])).toEqual(
      expect.arrayContaining([
        ['USER.md', 'profile'],
        ['MEMORY.md', 'longTerm'],
        ['memory/2026-07-19-project.md', 'daily'],
        ['memory/dreaming/deep/2026-07-19.md', 'dreaming'],
      ]),
    );
    expect(
      documents.find(document => document.relativePath === 'memory/2026-07-19-project.md'),
    ).toMatchObject({
      title: 'Project update',
      date: '2026-07-19',
      preview: 'Project update The release is ready.',
    });
  });
});

describe('resolveMemoryWorkspace', () => {
  it('prefers the keyed main agent workspace over legacy and default workspaces', async () => {
    const root = createTemporaryDirectory();
    const configPath = path.join(root, 'openclaw.json');
    const mainWorkspace = path.join(root, 'main-workspace');
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        agents: {
          defaults: { workspace: path.join(root, 'default-workspace') },
          entries: { main: { workspace: mainWorkspace } },
          list: [{ id: 'main', workspace: path.join(root, 'legacy-workspace') }],
        },
      }),
    );
    const manager = {
      getConfigPath: () => configPath,
      getStateDir: () => path.join(root, 'state'),
    } as OpenClawEngineManager;

    await expect(resolveMemoryWorkspace(manager, vi.fn())).resolves.toBe(
      path.resolve(mainWorkspace),
    );
  });
});

const nativeStatus = (overrides: Record<string, unknown> = {}, agentId = 'main') => ({
  version: 2,
  agentId,
  providerId: 'memory-core',
  status: 'ready',
  details: {
    legacy: {
      backend: 'builtin',
      provider: 'runtime-services',
      chunks: 7,
      dirty: false,
      fts: { enabled: true, available: true },
      vector: { enabled: true, semanticAvailable: true },
      ...overrides,
    },
  },
});

const nativeSearch = (hits: unknown[] = [], agentId = 'main', providerId = 'memory-core') => ({
  version: 2,
  agentId,
  providerId,
  hits,
});

const nativeHit = (
  id: string,
  excerpt: string,
  source = 'memory',
  providerId = 'memory-core',
) => ({
  reference: { providerId, id, fragment: 'L1-L2' },
  excerpt,
  source,
  score: 0.8,
  citations: [{ label: id, startLine: 1, endLine: 2 }],
});

describe('memory health diagnostics', () => {
  it('distinguishes semantic readiness, keyword-only recall, stale identity and unprobed vectors', () => {
    expect(normalizeMemoryIndexStatus(nativeStatus(), 'main')).toMatchObject({
      health: MemoryIndexHealth.Ready,
      chunks: 7,
    });
    expect(
      normalizeMemoryIndexStatus(
        nativeStatus({ provider: 'none', vector: { enabled: false } }),
        'main',
      ).health,
    ).toBe(MemoryIndexHealth.KeywordOnly);
    expect(
      normalizeMemoryIndexStatus(
        nativeStatus({ custom: { indexIdentity: { status: 'mismatched', reason: 'model changed' } } }),
        'main',
      ),
    ).toMatchObject({ health: MemoryIndexHealth.Stale, warning: 'model changed' });
    expect(
      normalizeMemoryIndexStatus(nativeStatus({ lastSyncError: 'sync failed' }), 'main'),
    ).toMatchObject({ health: MemoryIndexHealth.Stale, warning: 'sync failed' });
    expect(
      normalizeMemoryIndexStatus(nativeStatus({ vector: { available: true } }), 'main').health,
    ).toBe(MemoryIndexHealth.Unknown);
  });

  it('distinguishes stored vectors from an incomplete index and honors native degradation', () => {
    const vector = { enabled: true, index: { state: 'complete' } };
    const custom = { indexIdentity: { status: 'valid' } };
    expect(normalizeMemoryIndexStatus(nativeStatus({ vector, custom }), 'main').health).toBe(
      MemoryIndexHealth.Indexed,
    );
    expect(
      normalizeMemoryIndexStatus(
        nativeStatus({ vector: { ...vector, index: { state: 'incomplete' } }, custom }),
        'main',
      ).health,
    ).toBe(MemoryIndexHealth.Unknown);
    expect(
      normalizeMemoryIndexStatus(
        {
          ...nativeStatus({ vector: { semanticAvailable: true, loadError: 'Vector warning' } }),
          status: 'degraded',
          message: 'Indexing is pending',
        },
        'main',
      ),
    ).toMatchObject({
      health: MemoryIndexHealth.Degraded,
      warning: 'Indexing is pending\nVector warning',
    });
  });
});

describe('resolveMemoryWorkspace native fallback', () => {
  it('delegates implicit, home and relative workspace resolution to the native owner', async () => {
    const root = createTemporaryDirectory();
    const configPath = path.join(root, 'config.json');
    const manager = { getConfigPath: () => configPath } as OpenClawEngineManager;
    const gateway = vi.fn().mockResolvedValue({ workspace: path.join(root, 'native-main') });
    fs.writeFileSync(configPath, JSON.stringify({ agents: { defaults: { workspace: root } } }));
    await expect(resolveMemoryWorkspace(manager, gateway)).resolves.toBe(
      path.join(root, 'native-main'),
    );
    expect(gateway).toHaveBeenCalledWith('agents.files.list', { agentId: 'main' });
    vi.stubEnv('OPENCLAW_HOME', '~/custom-home');
    gateway.mockResolvedValue({ workspace: path.join(root, 'native-home', 'notes') });
    fs.writeFileSync(
      configPath,
      JSON.stringify({ agents: { entries: { main: { workspace: '~/notes' } } } }),
    );
    await expect(resolveMemoryWorkspace(manager, gateway)).resolves.toBe(
      path.join(root, 'native-home', 'notes'),
    );
    fs.writeFileSync(
      configPath,
      JSON.stringify({ agents: { entries: { main: { workspace: './notes' } } } }),
    );
    await expect(resolveMemoryWorkspace(manager, gateway)).resolves.toBe(
      path.join(root, 'native-home', 'notes'),
    );
    expect(gateway).toHaveBeenCalledTimes(3);
  });
});

function registerHandlers(
  gateway = vi.fn().mockResolvedValue(nativeSearch()),
  setup?: (root: string) => void,
  connectedGateway: typeof gateway | null = gateway,
) {
  const root = createTemporaryDirectory();
  const configPath = path.join(root, 'config.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({ agents: { entries: { main: { workspace: root } } } }),
  );
  setup?.(root);
  registerOpenClawMemoryHandlers({
    isAgentAvailable: id => id === 'main' || id === 'research',
    getConnectedGatewayClient: () => (connectedGateway ? { request: connectedGateway } : null),
    getManager: () =>
      ({
        getConfigPath: () => configPath,
      }) as unknown as OpenClawEngineManager,
    requestGateway: gateway,
  });
  return (channel: string) => {
    const handler = vi.mocked(ipcMain.handle).mock.calls.find(call => call[0] === channel)?.[1];
    if (!handler) throw new Error('Missing IPC handler');
    return handler;
  };
}

describe('memory Gateway IPC', () => {
  it('reads online status for the selected assistant without resolving a workspace', async () => {
    const gateway = vi.fn().mockResolvedValue(nativeStatus({}, 'research'));
    const get = registerHandlers(gateway);

    expect(await get(MemoryIpc.GetIndexStatus)({} as never, 'research')).toMatchObject({
      success: true,
      index: { health: MemoryIndexHealth.Ready, chunks: 7 },
    });
    expect(gateway).toHaveBeenCalledExactlyOnceWith('memory.status', { agentId: 'research' });
  });

  it('keeps local memory files available without starting a disconnected Gateway for status', async () => {
    const requestGateway = vi.fn();
    const get = registerHandlers(requestGateway, root => {
      fs.writeFileSync(path.join(root, 'MEMORY.md'), 'local memory');
    }, null);

    expect(await get(MemoryIpc.GetOverview)({} as never)).toMatchObject({
      success: true,
      overview: { documents: [{ relativePath: 'MEMORY.md' }] },
    });
    expect(await get(MemoryIpc.GetIndexStatus)({} as never)).toMatchObject({ success: false });
    expect(await get(MemoryIpc.GetDocument)({} as never, 'MEMORY.md')).toMatchObject({
      success: true,
      document: { content: 'local memory' },
    });
    expect(requestGateway).not.toHaveBeenCalled();
  });

  it.each([
    { ...nativeStatus(), message: 'Memory index is ready.' },
    {
      version: 2,
      agentId: 'main',
      providerId: 'knowledge',
      status: 'ready',
      message: "This agent's store is created on first authorized use.",
    },
  ])('keeps $providerId readiness text out of index diagnostics', async status => {
    const get = registerHandlers(vi.fn().mockResolvedValue(status));

    const result = await get(MemoryIpc.GetIndexStatus)({} as never);

    expect(result).toMatchObject({ success: true, index: { available: true } });
    expect(result).not.toHaveProperty('index.warning');
  });

  it('reports provider health without inventing index metrics', async () => {
    const gateway = vi.fn().mockResolvedValue({
      version: 2,
      agentId: 'main',
      providerId: 'provider-fixture',
      status: 'degraded',
      message: 'Pending sync token=secret-value',
    });
    const get = registerHandlers(gateway);

    expect(await get(MemoryIpc.GetIndexStatus)({} as never)).toEqual({
      success: true,
      index: {
        available: true,
        dirty: false,
        health: MemoryIndexHealth.Degraded,
        providerId: 'provider-fixture',
        warning: 'Pending sync token=***',
      },
    });
  });

  it('distinguishes Gateway errors, wrong assistant status, and invalid search envelopes from empty results', async () => {
    const gateway = vi.fn()
      .mockRejectedValueOnce(new Error('Unavailable token=secret-value'))
      .mockResolvedValueOnce(nativeStatus({}, 'research'))
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce(nativeSearch([nativeHit('MEMORY.md', 'mismatched', 'memory', 'other')]));
    const get = registerHandlers(gateway);

    expect(await get(MemoryIpc.GetIndexStatus)({} as never)).toMatchObject({
      success: false,
      error: 'Unavailable token=***',
    });
    expect(await get(MemoryIpc.GetIndexStatus)({} as never)).toMatchObject({ success: false });
    expect(await get(MemoryIpc.Search)({} as never, 'preference')).toMatchObject({ success: false });
    expect(await get(MemoryIpc.Search)({} as never, 'preference')).toMatchObject({ success: false });
  });

  it('preserves partial coverage and previews only canonical workspace memory files', async () => {
    const gateway = vi.fn().mockResolvedValue({
      ...nativeSearch([
        nativeHit('memory/daily.md', 'local fact'),
        nativeHit('memory/daily.md', 'another local fact'),
        nativeHit('../extra/notes.md', 'authorized extra-path snippet'),
        nativeHit('memory/daily.md', 'authorized session snippet', 'sessions'),
      ]),
      coverage: 'partial',
      warning: 'sync failed token=secret-value',
    });
    const get = registerHandlers(gateway, root => {
      fs.mkdirSync(path.join(root, 'memory'));
      fs.writeFileSync(path.join(root, 'memory', 'daily.md'), 'local fact');
    });

    const result = await get(MemoryIpc.Search)({} as never, 'preference');
    expect(result).toMatchObject({
      success: true,
      coverage: 'partial',
      warning: 'sync failed token=***',
      hits: [
        {
          label: 'memory/daily.md', documentPath: 'memory/daily.md', source: 'memory',
          startLine: 1, endLine: 2, score: 0.8, snippet: 'local fact',
        },
        { documentPath: 'memory/daily.md', source: 'memory', snippet: 'another local fact' },
        { source: 'memory', snippet: 'authorized extra-path snippet' },
        { source: 'sessions', snippet: 'authorized session snippet' },
      ],
    });
    expect(result.hits.slice(2).map((hit: {documentPath?: string}) => hit.documentPath)).toEqual([
      undefined, undefined,
    ]);
  });

  it('displays opaque provider results without a file preview or fabricated score', async () => {
    const providerId = 'provider-fixture';
    const hit = nativeHit('MEMORY.md', 'record', 'knowledge', providerId);
    const gateway = vi.fn().mockResolvedValue(
      nativeSearch([{ ...hit, citations: [{ label: 'Project decision' }] }], 'main', providerId),
    );
    const get = registerHandlers(gateway, root => {
      fs.writeFileSync(path.join(root, 'MEMORY.md'), 'local file');
    });

    expect(await get(MemoryIpc.Search)({} as never, 'decision')).toEqual({
      success: true,
      hits: [{ label: 'Project decision', snippet: 'record' }],
    });
    expect(gateway).toHaveBeenCalledTimes(1);
  });
});

it('rejects preview reads outside canonical workspace memory even after an authorized search hit', async () => {
  const outside = createTemporaryDirectory();
  fs.writeFileSync(path.join(outside, 'external.md'), 'private outside content');
  const get = registerHandlers(undefined, root => {
    fs.mkdirSync(path.join(root, 'memory'));
    fs.symlinkSync(outside, path.join(root, 'memory', 'external'), 'junction');
    fs.writeFileSync(path.join(root, 'private.md'), 'private workspace content');
    fs.writeFileSync(path.join(root, 'memory', 'allowed.md'), 'allowed memory');
  });
  for (const target of [
    '../extra/notes.md',
    'sessions/example.jsonl',
    'memory/../../private.md',
    'memory/../private.md',
    'memory/external/external.md',
  ]) {
    expect(await get(MemoryIpc.GetDocument)({} as never, target)).toMatchObject({ success: false });
  }
  expect(await get(MemoryIpc.GetDocument)({} as never, 'memory/allowed.md')).toMatchObject({
    success: true,
    document: { content: 'allowed memory' },
  });
});

it('lists oversized memory files but keeps explicit previews within the established byte limit', async () => {
  const get = registerHandlers(undefined, root => {
    const filePath = path.join(root, 'MEMORY.md');
    fs.writeFileSync(filePath, '# Large memory');
    fs.truncateSync(filePath, 2 * 1024 * 1024 + 1);
  });

  expect(await get(MemoryIpc.GetOverview)({} as never)).toMatchObject({
    success: true,
    overview: { documents: [{ relativePath: 'MEMORY.md', title: 'Large memory' }] },
  });
  expect(await get(MemoryIpc.GetDocument)({} as never, 'MEMORY.md')).toMatchObject({ success: false });
});

it('does not read a replacement that appears after preview path validation', async () => {
  const get = registerHandlers(undefined, root => {
    fs.writeFileSync(path.join(root, 'MEMORY.md'), 'original memory');
  });
  const nativeOpen = fs.promises.open;
  const open = vi.spyOn(fs.promises, 'open').mockImplementationOnce(async (file, flags) => {
    const filePath = String(file);
    fs.renameSync(filePath, `${filePath}.previous`);
    fs.writeFileSync(filePath, 'replacement memory');
    return nativeOpen(file, flags);
  });

  try {
    const result = await get(MemoryIpc.GetDocument)({} as never, 'MEMORY.md');
    expect(result).toMatchObject({ success: false });
  } finally {
    open.mockRestore();
  }
});

it('rejects unavailable assistants before searching the gateway', async () => {
  const gateway = vi.fn();
  const handler = registerHandlers(gateway)(MemoryIpc.Search);
  const result = await handler({} as never, 'preference', 'deleted');
  expect(result.success).toBe(false);
  expect(gateway).not.toHaveBeenCalled();
});

it('routes search to the selected assistant and retains snippets if its workspace is unavailable', async () => {
  const gateway = vi.fn()
    .mockResolvedValueOnce(nativeSearch([nativeHit('MEMORY.md', 'research fact')], 'research'))
    .mockRejectedValueOnce(new Error('workspace unavailable'));
  const handler = registerHandlers(gateway)(MemoryIpc.Search);

  const result = await handler({} as never, 'preference', 'research');
  expect(result).toMatchObject({
    success: true,
    hits: [{ label: 'MEMORY.md', snippet: 'research fact' }],
  });
  expect(result.hits[0]).not.toHaveProperty('documentPath');
  expect(gateway).toHaveBeenNthCalledWith(1, 'memory.search', {
    version: 2,
    query: 'preference',
    agentId: 'research',
    maxResults: 20,
  });
  expect(gateway).toHaveBeenNthCalledWith(2, 'agents.files.list', { agentId: 'research' });
});
