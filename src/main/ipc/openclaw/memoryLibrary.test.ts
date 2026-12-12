import { ipcMain } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { MemoryIpc } from '../../../shared/openclaw/memory';
import type { GatewayClientLike } from '../../engine/gateway/types';
import { registerMemoryLibraryHandlers } from './memoryLibrary';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));

function fixture() {
  const request = vi.fn<GatewayClientLike['request']>();
  const getConnectedGatewayClient = vi.fn<() => Pick<GatewayClientLike, 'request'> | null>();
  getConnectedGatewayClient.mockReturnValue({ request });
  vi.mocked(ipcMain.handle).mockClear();
  registerMemoryLibraryHandlers({
    assertAgentAvailable: agentId => {
      if (!['main', 'research'].includes(agentId)) throw new Error('unavailable');
    },
    getConnectedGatewayClient,
  });
  const invoke = (channel: string, args: unknown) => {
    const handler = vi.mocked(ipcMain.handle).mock.calls.find(call => call[0] === channel)?.[1];
    if (!handler) throw new Error('missing handler');
    return handler({} as never, args);
  };
  return {
    request,
    getConnectedGatewayClient,
    browse: (args: unknown) => invoke(MemoryIpc.BrowseLibrary, args),
    open: (args: unknown) => invoke(MemoryIpc.ReadLibraryEntry, args),
  };
}

const decision = {
  id: 'claim.postgres',
  title: 'Adopt PostgreSQL',
  kind: 'claim',
  type: 'decision',
  lifecycle: 'active',
  valid: true,
  hash: 'a'.repeat(64),
  updatedAt: '2026-12-12T09:00:00.000Z',
};
const nativeKnowledge = (result: unknown) => ({ ok: true, result });
const catalogSnapshot = 'c'.repeat(64);
const store = (vault: string, agent = 'research', snapshot = catalogSnapshot) =>
  nativeKnowledge({ vault, agent, snapshot, scope: 'private', store: vault ? 'ready' : 'unprovisioned' });
const topic = 'syntheses/平台迁移.md';

describe('desktop memory libraries', () => {
  it('lists Knowledge records for the explicit assistant and carries the observed vault into pagination', async () => {
    const { browse, request } = fixture();
    request
      .mockResolvedValueOnce(store('vault-a'))
      .mockResolvedValueOnce(nativeKnowledge({ records: [decision], nextOffset: 25 }))
      .mockResolvedValueOnce(store('vault-a'));

    await expect(browse({ library: 'knowledge', agentId: 'research' })).resolves.toMatchObject({
      status: 'ready',
      data: {
        entries: [{ title: 'Adopt PostgreSQL' }],
        scope: 'vault-a',
        snapshot: catalogSnapshot,
        nextOffset: 25,
      },
    });
    expect(request).toHaveBeenNthCalledWith(2, 'plugins.sessionAction', {
      pluginId: 'knowledge',
      actionId: 'agent_query',
      payload: {
        agent: 'research',
        operation: 'records_detail',
        input: { limit: 25, offset: 0, lifecycle: 'all' },
      },
    });

    request.mockResolvedValueOnce(store('other-vault'));
    await expect(
      browse({
        library: 'knowledge',
        agentId: 'research',
        scope: 'vault-a',
        snapshot: catalogSnapshot,
        offset: 25,
      }),
    ).resolves.toEqual({ status: 'changed' });
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('discards a continued list if records change in the same vault during the read', async () => {
    const { browse, request } = fixture();
    request
      .mockResolvedValueOnce(store('vault-a'))
      .mockResolvedValueOnce(nativeKnowledge({ records: [decision], nextOffset: 50 }))
      .mockResolvedValueOnce(store('vault-a', 'research', 'd'.repeat(64)));

    await expect(
      browse({
        library: 'knowledge',
        agentId: 'research',
        scope: 'vault-a',
        snapshot: catalogSnapshot,
        offset: 25,
      }),
    ).resolves.toEqual({ status: 'changed' });
  });

  it('distinguishes an unprovisioned Knowledge store from a failed search index', async () => {
    const { browse, request } = fixture();
    request.mockResolvedValueOnce(store(''));
    await expect(
      browse({ library: 'knowledge', agentId: 'research', query: 'PostgreSQL' }),
    ).resolves.toEqual({ status: 'ready', data: { entries: [] } });
    expect(request).toHaveBeenCalledTimes(1);

    request
      .mockResolvedValueOnce(store('vault-a'))
      .mockResolvedValueOnce(
        nativeKnowledge({ hits: [], total: null, index: { state: 'unavailable' } }),
      );
    await expect(
      browse({ library: 'knowledge', agentId: 'research', query: 'PostgreSQL' }),
    ).resolves.toEqual({ status: 'failed' });
    expect(request).toHaveBeenLastCalledWith('plugins.sessionAction', {
      pluginId: 'knowledge',
      actionId: 'agent_query',
      payload: {
        agent: 'research',
        operation: 'grep',
        input: { query: 'PostgreSQL', limit: 25, offset: 0 },
      },
    });
  });

  it('opens the selected Knowledge record with native evidence, history and references', async () => {
    const { open, request } = fixture();
    request
      .mockResolvedValueOnce(store('vault-a'))
      .mockResolvedValueOnce(
        nativeKnowledge({
          record: { ...decision, body: 'Use a relational database.' },
          content: { offset: 0, nextOffset: 21 },
          evidence: [
            {
              path: 'evidence/评审纪要.md',
              excerpt: 'Approved PostgreSQL.',
              verified: true,
              start_line: 4,
              end_line: 5,
            },
            { path: '', verified: false },
          ],
          nextEvidenceOffset: 12,
          references: [
            { id: 'page.platform', title: 'Data platform', kind: 'page', type: 'project' },
          ],
        }),
      )
      .mockResolvedValueOnce(
        nativeKnowledge({
          entries: [{ id: decision.id, revision: 1, provenance: 'agent', at: decision.updatedAt }],
          nextOffset: null,
        }),
      )
      .mockResolvedValueOnce(store('vault-a'));

    await expect(
      open({ library: 'knowledge', agentId: 'research', id: decision.id, scope: 'vault-a' }),
    ).resolves.toMatchObject({
      status: 'ready',
      data: {
        entry: { id: decision.id },
        body: 'Use a relational database.',
        nextOffset: 21,
        sources: [
          {
            label: 'evidence/评审纪要.md',
            excerpt: 'Approved PostgreSQL.',
            verified: true,
            startLine: 4,
            endLine: 5,
          },
          { label: '', verified: false },
        ],
        evidencePartial: true,
        related: [{ id: 'page.platform' }],
        history: [{ revision: 1, timestamp: decision.updatedAt }],
      },
    });
    expect(request).toHaveBeenNthCalledWith(
      2,
      'plugins.sessionAction',
      expect.objectContaining({
        payload: {
          agent: 'research',
          operation: 'record_detail',
          input: expect.objectContaining({ id: decision.id, includeEvidence: true }),
        },
      }),
    );
  });

  it('preserves partial search coverage even when the provider returns no matches', async () => {
    const { browse, request } = fixture();
    request
      .mockResolvedValueOnce(store('vault-a'))
      .mockResolvedValueOnce(nativeKnowledge({ hits: [], total: 0, coverage: { complete: false } }))
      .mockResolvedValueOnce(store('vault-a'));

    await expect(
      browse({ library: 'knowledge', agentId: 'research', query: 'PostgreSQL' }),
    ).resolves.toMatchObject({ status: 'ready', data: { entries: [], limited: true } });
  });

  it('rejects continuation when the native FTS snapshot changed', async () => {
    const { browse, request } = fixture();
    request
      .mockResolvedValueOnce(store('vault-a'))
      .mockResolvedValueOnce(
        nativeKnowledge({ hits: [], total: 0, index: { state: 'ready', snapshot: 'new-index' } }),
      );

    await expect(
      browse({
        library: 'knowledge',
        agentId: 'research',
        scope: 'vault-a',
        snapshot: 'old-index',
        query: 'PostgreSQL',
        offset: 25,
      }),
    ).resolves.toEqual({ status: 'changed' });
  });

  it('rejects continuation when the native record version changed between body windows', async () => {
    const { open, request } = fixture();
    request.mockResolvedValueOnce(store('vault-a')).mockResolvedValueOnce(
      nativeKnowledge({
        record: { ...decision, hash: 'b'.repeat(64), body: 'Edited decision.' },
        content: { offset: 21, nextOffset: null },
      }),
    );

    await expect(
      open({
        library: 'knowledge',
        agentId: 'research',
        scope: 'vault-a',
        id: decision.id,
        recordHash: decision.hash,
        offset: 21,
      }),
    ).resolves.toEqual({ status: 'changed' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('continues Knowledge text with the same vault and hash without fetching history again', async () => {
    const { open, request } = fixture();
    request
      .mockResolvedValueOnce(store('vault-a'))
      .mockResolvedValueOnce(nativeKnowledge({
        record: { ...decision, body: 'Continued body.' },
        content: { offset: 21, nextOffset: null },
      }))
      .mockResolvedValueOnce(store('vault-a'));

    await expect(open({
      library: 'knowledge', agentId: 'research', scope: 'vault-a',
      id: decision.id, recordHash: decision.hash, offset: 21,
    })).resolves.toMatchObject({ status: 'ready', data: { body: 'Continued body.' } });
    expect(request).toHaveBeenCalledTimes(3);
    expect(request).toHaveBeenNthCalledWith(2, 'plugins.sessionAction', {
      pluginId: 'knowledge',
      actionId: 'agent_query',
      payload: {
        agent: 'research', operation: 'record_detail',
        input: { id: decision.id, view: 'content', offset: 21, maxChars: 32_768, metadataView: 'none', evidenceLimit: 1 },
      },
    });
  });

  it('discards a Knowledge result if the scope changes while native details are in flight', async () => {
    const { open, request } = fixture();
    request
      .mockResolvedValueOnce(store('vault-a'))
      .mockResolvedValueOnce(
        nativeKnowledge({
          record: { ...decision, body: 'A private record.' },
          content: { offset: 0 },
        }),
      )
      .mockResolvedValueOnce(nativeKnowledge({ entries: [] }))
      .mockResolvedValueOnce(store('other-vault'));

    await expect(
      open({ library: 'knowledge', agentId: 'research', id: decision.id, scope: 'vault-a' }),
    ).resolves.toEqual({ status: 'changed' });
  });

  it('keeps Wiki search and reads in the Wiki corpus and follows relative source links inside the vault', async () => {
    const { browse, open, request } = fixture();
    request
      .mockResolvedValueOnce({
        totalPages: 2,
        clusters: [
          { kind: 'synthesis', items: [{ pagePath: topic, title: '平台迁移', kind: 'synthesis' }] },
        ],
      })
      .mockResolvedValueOnce([
        {
          corpus: 'wiki',
          path: topic,
          title: '平台迁移',
          kind: 'synthesis',
          snippet: 'PostgreSQL',
        },
      ])
      .mockResolvedValueOnce({
        corpus: 'wiki',
        path: topic,
        title: '平台迁移',
        kind: 'synthesis',
        fromLine: 1,
        lineCount: 160,
        truncated: true,
        content:
          '[评审纪要](../sources/会议%20纪要.md)\n[[sources/发布纪要|发布纪要]]\n[越界](../../private.md)\n[网页](https://example.com/external.md)\n`[[sources/代码示例]]`',
      });

    await expect(browse({ library: 'wiki', agentId: 'research' })).resolves.toMatchObject({
      status: 'ready',
      data: { overviewHasPages: true, entries: [{ id: topic }] },
    });
    await expect(
      browse({ library: 'wiki', agentId: 'research', query: 'PostgreSQL' }),
    ).resolves.toMatchObject({
      status: 'ready',
      data: { entries: [{ id: topic }] },
    });
    await expect(open({ library: 'wiki', agentId: 'research', id: topic })).resolves.toMatchObject({
      status: 'ready',
      data: {
        entry: { id: topic },
        nextOffset: 160,
        related: [
          { id: 'sources/会议 纪要.md', title: '评审纪要' },
          { id: 'sources/发布纪要.md', title: '发布纪要' },
        ],
      },
    });
    expect(request).toHaveBeenNthCalledWith(2, 'wiki.search', {
      agentId: 'research',
      query: 'PostgreSQL',
      maxResults: 25,
      backend: 'local',
      corpus: 'wiki',
    });
    expect(request).toHaveBeenNthCalledWith(3, 'wiki.get', {
      agentId: 'research',
      lookup: topic,
      fromLine: 1,
      lineCount: 160,
      backend: 'local',
      corpus: 'wiki',
    });
  });

  it('keeps deeply nested Wiki paths that the Gateway can read', async () => {
    const { browse, open, request } = fixture();
    const id = `sources/${'archived-architecture-review/'.repeat(18)}release.md`;
    request
      .mockResolvedValueOnce({ clusters: [{ items: [{ pagePath: id, title: 'Release review' }] }] })
      .mockResolvedValueOnce({ corpus: 'wiki', path: id, fromLine: 1, lineCount: 160, content: 'Review notes.' });

    await expect(browse({ library: 'wiki', agentId: 'research' })).resolves.toMatchObject({
      status: 'ready', data: { entries: [{ id }] },
    });
    await expect(open({ library: 'wiki', agentId: 'research', id })).resolves.toMatchObject({
      status: 'ready', data: { body: 'Review notes.' },
    });
    expect(request).toHaveBeenLastCalledWith('wiki.get', expect.objectContaining({ lookup: id }));
  });

  it('continues long Wiki previews from the first undisplayed line', async () => {
    const { open, request } = fixture();
    const lines = ['Opening paragraph', 'm'.repeat(32_755), 'Final paragraph'];
    const page = { corpus: 'wiki', path: topic, title: '平台迁移', lineCount: 160, truncated: false };
    request
      .mockResolvedValueOnce({ ...page, fromLine: 1, content: lines.join('\n') })
      .mockResolvedValueOnce({ ...page, fromLine: 2, content: lines.slice(1).join('\n') });

    await expect(open({ library: 'wiki', agentId: 'research', id: topic })).resolves.toMatchObject({
      status: 'ready',
      data: { body: lines[0], nextOffset: 1, partial: false },
    });
    await expect(
      open({ library: 'wiki', agentId: 'research', id: topic, offset: 1 }),
    ).resolves.toMatchObject({
      status: 'ready',
      data: { body: lines[1], nextOffset: 2, partial: false },
    });
    expect(request).toHaveBeenLastCalledWith('wiki.get', expect.objectContaining({ fromLine: 2 }));
  });

  it('admits only the selected assistant and refuses filesystem paths or replacement connections', async () => {
    const { browse, open, request, getConnectedGatewayClient } = fixture();
    await expect(browse({ library: 'wiki', agentId: 'deleted' })).resolves.toEqual({
      status: 'failed',
    });
    await expect(open({ library: 'wiki', agentId: 'main', id: '../private.md' })).resolves.toEqual({
      status: 'failed',
    });
    expect(request).not.toHaveBeenCalled();

    request.mockImplementationOnce(async () => {
      getConnectedGatewayClient.mockReturnValue(null);
      return { totalPages: 2, clusters: [] };
    });
    await expect(browse({ library: 'wiki', agentId: 'main' })).resolves.toEqual({
      status: 'changed',
    });
  });

  it('distinguishes an absent native extension, a rejected query and a disconnected Gateway', async () => {
    const { browse, request, getConnectedGatewayClient } = fixture();
    request
      .mockRejectedValueOnce(
        Object.assign(new Error('unknown method: wiki.overview'), {
          gatewayCode: 'INVALID_REQUEST',
        }),
      )
      .mockResolvedValueOnce({ ok: false, error: 'Operator read not permitted' });

    await expect(browse({ library: 'wiki', agentId: 'main' })).resolves.toEqual({
      status: 'unavailable',
    });
    await expect(browse({ library: 'knowledge', agentId: 'main' })).resolves.toEqual({
      status: 'failed',
    });
    getConnectedGatewayClient.mockReturnValue(null);
    await expect(browse({ library: 'wiki', agentId: 'main' })).resolves.toEqual({
      status: 'offline',
    });
    expect(request).toHaveBeenCalledTimes(2);
  });
});
