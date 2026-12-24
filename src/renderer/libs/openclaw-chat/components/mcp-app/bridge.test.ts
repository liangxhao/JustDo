import type { JSONRPCMessage, Transport } from '@modelcontextprotocol/client';
import { App } from '@modelcontextprotocol/ext-apps';
import { MCP_APP_PREVIEW_RESOURCE } from '@shared/plugins/mcpAppResourcePreview';
import {
  MCP_APP_OPENED_FILE_CHUNK_BYTES,
  MCP_APP_READ_HISTORY_DOCUMENT,
  MCP_APP_READ_OPENED_FILE,
  McpAppEvent,
  type McpAppHistoryDocumentRequest,
  McpAppMethod,
} from '@shared/plugins/mcpApps';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { GatewayEventFrame } from '../../gateway/client';
import { McpAppOpenedFileReopenRequired, type McpAppSessionView } from '../../gateway/mcp-app/mcp-app-session';
import { createMcpAppBridge } from './bridge';

function pair(): [Transport, Transport] {
  const first: Transport = {
    async start() {},
    async send(message: JSONRPCMessage) {
      const cloned = structuredClone(message);
      queueMicrotask(() => second.onmessage?.(cloned));
    },
    async close() {},
  };
  const second: Transport = {
    async start() {},
    async send(message: JSONRPCMessage) {
      const cloned = structuredClone(message);
      queueMicrotask(() => first.onmessage?.(cloned));
    },
    async close() {},
  };
  return [first, second];
}
async function fixture(
  historyTool?: (name: string, args?: Record<string, unknown>) => Promise<unknown>,
  workspaceFile?: { uri: string; name: string; writable: boolean },
  configure?: (app: App) => void,
  previewResource?: Parameters<typeof createMcpAppBridge>[0]['previewResource'],
  openedFile?: Parameters<typeof createMcpAppBridge>[0]['openedFile'],
  readHistoryDocument?: (params: McpAppHistoryDocumentRequest, signal?: AbortSignal) => Promise<unknown>,
) {
  let visible = true;
  let canDraft = true;
  let current = true;
  let suspended = false;
  let eventListener: ((event: GatewayEventFrame) => void) | undefined;
  let suspensionListener: (() => void) | undefined;
  let suspendedResourceListener: ((uri: string) => void) | undefined;
  const request = vi.fn(
    async (method: string, _params?: unknown, _signal?: AbortSignal): Promise<unknown> => {
      if (method === McpAppMethod.CallTool) return { content: [{ type: 'text', text: 'updated' }] };
      if (method === McpAppMethod.ListTools) return { tools: [] };
      if (method === McpAppMethod.ReadResource)
        return {
          contents: [
            {
              uri: 'openclaw-file://model',
              text: 'content',
              _meta: { 'openai/resource': { writable: true, etag: 'revision-1' } },
            },
          ],
        };
      if (method === McpAppMethod.ModelContext)
        return {
          state: { updateId: 'selection-1', content: [{ type: 'text', text: 'selection' }] },
        };
      if (method === McpAppMethod.OpenFile) return { path: 'fixture.txt', name: 'fixture.txt' };
      return {};
    },
  );
  const confirmDraft = vi.fn(async () => false);
  const confirmFile = vi.fn(async () => false);
  const openFile = vi.fn(async () => false);
  const contextChanged = vi.fn();
  const close = vi.fn();
  const fileResource = vi.fn(async (
    action: string,
    params: Record<string, unknown>,
    _signal?: AbortSignal,
    _canContinue?: () => boolean,
  ) =>
    action === 'read'
      ? {
          contents: [
            {
              uri: params.uri,
              blob: 'YWJj',
              _meta: { 'openai/resource': { etag: 'hash', writable: true } },
            },
          ],
        }
      : { outcome: 'saved', etag: 'updated' },
  );
  const host = createMcpAppBridge({
    session: {
      request,
      fileResource,
      subscribe: (
        listener: (event: GatewayEventFrame) => void,
        onResourceUpdatedWhileSuspended: (uri: string) => void,
      ) => {
        eventListener = listener;
        suspendedResourceListener = onResourceUpdatedWhileSuspended;
        return () => {
          eventListener = undefined;
          suspendedResourceListener = undefined;
        };
      },
      isCurrent: () => current,
      get suspended() { return suspended; },
      onSuspend(listener: () => void) {
        suspensionListener = listener;
        return () => { suspensionListener = undefined; };
      },
      noteModelContextCleared: () => undefined,
      canReadHistoricalTool: Boolean(historyTool),
      readHistoricalTool: historyTool,
      canReadHistoryDocument: Boolean(readHistoryDocument),
      readHistoryDocument,
    } as unknown as McpAppSessionView,
    payload: {
      html: '',
      sandboxPort: 1,
      sandboxUrl: '/mcp-app-sandbox',
      messageSupported: !historyTool && !readHistoryDocument,
      updateModelContextSupported: true,
      richModelContextSupported: true,
      fileResourcesSupported: true,
      openFilesSupported: true,
      ...(readHistoryDocument ? { toolResult: { content: [{ type: 'text', text: 'Saved result' }] } } : {}),
      workspaceFile,
    },
    hostContext: () => ({ theme: 'dark', displayMode: 'inline' }),
    canInteract: () => visible && canDraft,
    canReadHistory: () => visible,
    canTeardown: () => visible && canDraft,
    canPrepareContext: () => true,
    confirmDraft,
    confirmFile,
    openFile,
    openedFile,
    previewResource,
    contextChanged,
    close,
  });
  const app = new App({ name: 'SDK fixture', version: '1' }, {}, { autoResize: false });
  configure?.(app);
  const [a, b] = pair();
  await host.bridge.connect(a);
  await app.connect(b);
  return {
    app,
    host,
    request,
    fileResource,
    confirmDraft,
    confirmFile,
    openFile,
    contextChanged,
    close,
    emit: (event: string, payload: unknown) => eventListener?.({ type: 'event', event, payload }),
    emitSuspendedResourceUpdate: (uri: string) => suspendedResourceListener?.(uri),
    hide: () => {
      visible = false;
    },
    show: () => {
      visible = true;
    },
    disableDraft: () => {
      canDraft = false;
    },
    setSessionCurrent: (value: boolean) => {
      current = value;
    },
    suspend: () => {
      suspended = true;
      current = false;
      suspensionListener?.();
    },
    resume: () => {
      suspended = false;
      current = true;
    },
  };
}

describe('MCP Apps SDK round trip', () => {
  it('reoffers an interrupted history receipt once in the foreground and leaves completed reads alone', async () => {
    const metadata = {
      status: 'available',
      document: {
        id: 'saved-one', kind: 'univer', title: 'Budget', revision: 1,
        updatedAt: '2026-12-22T00:00:00.000Z', dataBytes: 3,
      },
    };
    const read = vi.fn(async ({ offset }: McpAppHistoryDocumentRequest) =>
      offset === undefined ? metadata : { offset, blob: 'YWJj' });
    const result = vi.fn();
    const { app, host, hide, show, suspend, resume, request } = await fixture(
      undefined, undefined, app => { app.ontoolresult = result; }, undefined, undefined, read,
    );
    const readDocument = (params: Record<string, unknown>) =>
      app.request({ method: MCP_APP_READ_HISTORY_DOCUMENT, params }, z.record(z.string(), z.unknown()));
    try {
      await readDocument({ mode: 'latest' });
      // No RPC is in flight between the descriptor and the first chunk.
      suspend();
      host.resumeHistoryDocument();
      hide();
      resume();
      host.resumeHistoryDocument();
      await new Promise(resolve => setImmediate(resolve));
      expect(result).not.toHaveBeenCalled();
      expect(read).toHaveBeenCalledOnce();

      show();
      host.resumeHistoryDocument();
      host.resumeHistoryDocument();
      await vi.waitFor(() => expect(result).toHaveBeenCalledOnce());
      await readDocument({ mode: 'latest' });
      await readDocument({ mode: 'latest', revision: 1, offset: 0 });
      suspend();
      resume();
      host.resumeHistoryDocument();
      await new Promise(resolve => setImmediate(resolve));
      expect(result).toHaveBeenCalledOnce();

      read.mockRejectedValueOnce(new Error('Fixture document read failed'));
      await expect(readDocument({ mode: 'latest' })).rejects.toThrow('Fixture document read failed');
      suspend();
      resume();
      host.resumeHistoryDocument();
      await new Promise(resolve => setImmediate(resolve));
      expect(result).toHaveBeenCalledOnce();
      expect(request).not.toHaveBeenCalled();
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('negotiates exact saved document reads for a historical App', async () => {
    const metadata = {
      status: 'available',
      document: {
        id: 'saved-one', kind: 'univer', title: 'Budget', revision: 1,
        updatedAt: '2026-12-22T00:00:00.000Z', dataBytes: 3,
      },
    };
    const read = vi.fn().mockResolvedValueOnce(metadata).mockResolvedValueOnce({ offset: 0, blob: 'YWJj' });
    const { app, host, request, hide, disableDraft } = await fixture(undefined, undefined, undefined, undefined, undefined, read);
    const readDocument = (params: Record<string, unknown>) =>
      app.request({ method: MCP_APP_READ_HISTORY_DOCUMENT, params }, z.record(z.string(), z.unknown()));
    try {
      expect(app.getHostCapabilities()?.experimental?.[MCP_APP_READ_HISTORY_DOCUMENT]).toEqual({ version: 1 });
      expect(app.getHostCapabilities()?.serverTools).toBeUndefined();
      expect(app.getHostCapabilities()?.serverResources).toBeUndefined();
      disableDraft();
      await expect(readDocument({ mode: 'original' })).resolves.toEqual(metadata);
      await expect(readDocument({ mode: 'original', offset: 0, revision: 1 })).resolves.toEqual({
        offset: 0, blob: 'YWJj',
      });
      await expect(readDocument({ mode: 'latest', documentId: 'other' })).rejects.toThrow('unavailable');
      await expect(readDocument({ mode: 'original', offset: 0 })).rejects.toThrow('unavailable');
      await expect(readDocument({ mode: 'original', offset: 1, revision: 1 })).rejects.toThrow('unavailable');
      hide();
      await expect(readDocument({ mode: 'latest' })).rejects.toThrow('unavailable');
      expect(read.mock.calls).toEqual([
        [{ mode: 'original' }, expect.any(AbortSignal)],
        [{ mode: 'original', offset: 0, revision: 1 }, expect.any(AbortSignal)],
      ]);
      expect(request).not.toHaveBeenCalled();
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('reads a local opened file as bytes without using the Gateway resource path', async () => {
    const bytes = new Uint8Array([0, 128, 255]);
    const read = vi.fn(async () => bytes);
    const file = { name: 'sample.drawio', byteLength: 16 * 1024 * 1024, isCurrent: () => true, read };
    const { app, host, request } = await fixture(undefined, undefined, undefined, undefined, file);
    const range = { offset: file.byteLength - bytes.byteLength, length: bytes.byteLength };
    const readRange = (params: { offset: number; length: number }) =>
      app.request({ method: MCP_APP_READ_OPENED_FILE, params }, z.object({ bytes: z.instanceof(Uint8Array) }));
    try {
      expect(app.getHostCapabilities()?.experimental?.[MCP_APP_READ_OPENED_FILE]).toEqual({
        version: 1,
        name: file.name,
        byteLength: file.byteLength,
        maxChunkBytes: MCP_APP_OPENED_FILE_CHUNK_BYTES,
      });
      const result = await readRange(range);
      expect(result.bytes).toEqual(bytes);
      expect(result.bytes).not.toBe(bytes);
      expect(read).toHaveBeenCalledWith(range.offset, range.length, expect.any(AbortSignal));
      await expect(readRange({ offset: range.offset, length: range.length + 1 })).rejects.toThrow();
      await expect(readRange({ offset: 0, length: MCP_APP_OPENED_FILE_CHUNK_BYTES + 1 })).rejects.toThrow();
      expect(read).toHaveBeenCalledOnce();
      expect(request).not.toHaveBeenCalled();
      read.mockRejectedValueOnce(new McpAppOpenedFileReopenRequired());
      await expect(app.request({ method: MCP_APP_READ_OPENED_FILE, params: range },
        z.object({ error: z.literal('reopen_required') }))).resolves.toEqual({ error: 'reopen_required' });
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('continues the selected file in the same session and drops bytes once its authority changes', async () => {
    let finish!: (bytes: Uint8Array) => void;
    let current = true;
    const read = vi.fn(() => new Promise<Uint8Array>(resolve => { finish = resolve; }));
    const file = { name: 'sample.drawio', byteLength: 2, isCurrent: () => current, read };
    const { app, host, hide } = await fixture(undefined, undefined, undefined, undefined, file);
    const readRange = (offset: number) => app.request({
      method: MCP_APP_READ_OPENED_FILE, params: { offset, length: 1 },
    }, z.object({ bytes: z.instanceof(Uint8Array) }));
    try {
      const first = readRange(0);
      await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
      await expect(readRange(1)).rejects.toThrow();
      hide();
      finish(new Uint8Array([255]));
      await expect(first).resolves.toEqual({ bytes: new Uint8Array([255]) });
      const outcome = expect(readRange(1)).rejects.toThrow();
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      current = false;
      finish(new Uint8Array([254]));
      await outcome;
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('does not expose opened file reads to a historical view', async () => {
    const read = vi.fn(async () => new Uint8Array([255]));
    const file = { name: 'sample.drawio', byteLength: 1, isCurrent: () => true, read };
    const { app, host } = await fixture(vi.fn(), undefined, undefined, undefined, file);
    try {
      expect(app.getHostCapabilities()?.experimental?.[MCP_APP_READ_OPENED_FILE]).toBeUndefined();
      await expect(app.request({
        method: MCP_APP_READ_OPENED_FILE, params: { offset: 0, length: 1 },
      }, z.object({ bytes: z.instanceof(Uint8Array) }))).rejects.toThrow();
      expect(read).not.toHaveBeenCalled();
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('opens a generic resource through the active view and discards a late resource read', async () => {
    const uri = 'archive://source/example?part=0';
    const params = {
      name: 'report.txt', mimeType: 'text/plain', sha256: 'a'.repeat(64),
      resources: [{ uri, byteLength: 3 }],
    };
    const payload = { contents: [{ uri, mimeType: 'text/plain', blob: 'YWJj' }] };
    const preview = vi.fn(async () => true);
    const { app, host, request, hide } = await fixture(undefined, undefined, undefined, preview);
    const open = () => app.request({ method: MCP_APP_PREVIEW_RESOURCE, params },
      z.object({ isError: z.boolean().optional() }));
    try {
      expect(app.getHostCapabilities()?.experimental?.[MCP_APP_PREVIEW_RESOURCE]).toEqual({ version: 1 });
      request.mockResolvedValueOnce(payload);
      await expect(open()).resolves.toEqual({});
      expect(request).toHaveBeenCalledWith(McpAppMethod.ReadResource, { uri }, expect.any(AbortSignal));
      expect(preview).toHaveBeenCalledOnce();
      expect(preview).toHaveBeenCalledWith({
        name: params.name, mimeType: params.mimeType, sha256: params.sha256,
        parts: [{ byteLength: 3, blob: 'YWJj' }],
      }, expect.any(Function));

      let finish!: (value: unknown) => void;
      request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const late = open();
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      hide();
      finish(payload);
      await expect(late).resolves.toEqual({ isError: true });
      expect(preview).toHaveBeenCalledOnce();
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('a hidden retained App cannot read historical tools or request its own teardown', async () => {
    const historical = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'saved' }] });
    const { app, host, close, hide } = await fixture(historical);
    try {
      hide();
      await expect(app.callServerTool({ name: 'report', arguments: {} })).rejects.toThrow();
      await app.requestTeardown();
      await Promise.resolve();
      expect(historical).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    } finally {
      host.dispose();
      await app.close();
    }
  });
  it('coalesces hidden resource updates until a subscribed App can read them again', async () => {
    const { app, host, request, emit, hide, show, emitSuspendedResourceUpdate, setSessionCurrent } = await fixture();
    const uri = 'openclaw-file://model';
    const notified = vi.fn();
    const received = vi.fn();
    app.setNotificationHandler(
      'notifications/resources/updated',
      { params: z.object({ uri: z.string() }) },
      async ({ uri }) => {
        notified(uri);
        const result = await app.readServerResource({ uri });
        received(result.contents[0]?.uri);
      },
    );
    try {
      await app.request({ method: 'resources/subscribe', params: { uri } }, z.object({}));
      hide();
      emit(McpAppEvent.ResourceUpdated, { uri });
      emit(McpAppEvent.ResourceUpdated, { uri });
      emit(McpAppEvent.ResourceUpdated, { uri: 'openclaw-file://other' });
      host.flushResourceUpdates();
      await Promise.resolve();
      expect(notified).not.toHaveBeenCalled();
      expect(request.mock.calls.map(([method]) => method)).toEqual([McpAppMethod.SubscribeResource]);

      show();
      host.flushResourceUpdates();
      host.flushResourceUpdates();
      await vi.waitFor(() => expect(received).toHaveBeenCalledWith(uri));
      expect(notified).toHaveBeenCalledOnce();

      setSessionCurrent(false);
      emitSuspendedResourceUpdate(uri);
      await Promise.resolve();
      expect(notified).toHaveBeenCalledOnce();
      setSessionCurrent(true);
      host.flushResourceUpdates();
      await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));

      hide();
      emit(McpAppEvent.ResourceUpdated, { uri });
      show();
      await app.request({ method: 'resources/unsubscribe', params: { uri } }, z.object({}));
      host.flushResourceUpdates();
      await Promise.resolve();
      expect(notified).toHaveBeenCalledTimes(2);
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('delivers an update received during subscription setup after the App gets its acknowledgement', async () => {
    const { app, host, request, emit } = await fixture();
    const uri = 'openclaw-file://model';
    const notified = vi.fn();
    let acknowledge!: (result: Record<string, unknown>) => void;
    request.mockImplementationOnce(() => new Promise(resolve => {
      acknowledge = resolve;
    }));
    try {
      const subscribing = app.request({ method: 'resources/subscribe', params: { uri } }, z.object({}));
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
      emit(McpAppEvent.ResourceUpdated, { uri });
      acknowledge({});
      await subscribing;
      app.setNotificationHandler(
        'notifications/resources/updated',
        { params: z.object({ uri: z.string() }) },
        notified,
      );
      await vi.waitFor(() => expect(notified).toHaveBeenCalledWith({ uri }, expect.anything()));
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('discards pending setup notifications when the App unsubscribes', async () => {
    const { app, host, request, emit } = await fixture();
    const uri = 'openclaw-file://model';
    const notified = vi.fn();
    app.setNotificationHandler('notifications/resources/updated', { params: z.object({ uri: z.string() }) }, notified);
    let acknowledge!: (result: Record<string, unknown>) => void;
    request.mockImplementationOnce(() => new Promise(resolve => {
      acknowledge = resolve;
    }));
    try {
      const subscribing = app.request({ method: 'resources/subscribe', params: { uri } }, z.object({}));
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
      emit(McpAppEvent.ResourceUpdated, { uri });
      await app.request({ method: 'resources/unsubscribe', params: { uri } }, z.object({}));
      acknowledge({});
      await subscribing;
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(notified).not.toHaveBeenCalled();
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('routes only the bound plugin file through its adapter and denies background writes', async () => {
    const file = { uri: `app-file://${'a'.repeat(64)}`, name: 'file.xlsx', writable: true };
    const { app, host, request, fileResource, hide } = await fixture(undefined, file);
    try {
      expect(await app.readServerResource({ uri: file.uri })).toMatchObject({
        contents: [{ uri: file.uri }],
      });
      expect(
        await app.request(
          {
            method: 'openai/resources/write',
            params: { uri: file.uri, ifMatch: 'hash', blob: 'YWJj' },
          },
          z.record(z.string(), z.unknown()),
        ),
      ).toEqual({ outcome: 'saved', etag: 'updated' });
      expect(fileResource).toHaveBeenCalledWith(
        'write',
        expect.objectContaining({ uri: file.uri, ifMatch: 'hash' }),
        expect.any(AbortSignal),
        expect.any(Function),
      );
      const canContinue = fileResource.mock.calls[1][3];
      expect(canContinue?.()).toBe(true);
      expect(request).not.toHaveBeenCalled();
      hide();
      expect(canContinue?.()).toBe(false);
      await expect(
        app.request(
          { method: 'openai/resources/write', params: { uri: file.uri } },
          z.record(z.string(), z.unknown()),
        ),
      ).rejects.toThrow('not interactive');
      expect(fileResource).toHaveBeenCalledTimes(2);
    } finally {
      host.dispose();
      await app.close();
    }
  });
  it('serves original historical results to an App fetching on mount without calling live tools', async () => {
    const read = vi.fn(async (name: string) => {
      if (name !== 'get-cohort-data') throw new Error('No matching historical result');
      return { content: [], structuredContent: { cohorts: [{ cohortId: '2026-01' }] } };
    });
    const { app, host, request, disableDraft } = await fixture(read);
    try {
      disableDraft();
      expect(app.getHostCapabilities()?.serverTools).toEqual({});
      expect(
        await app.callServerTool({ name: 'get-cohort-data', arguments: { metric: 'retention' } }),
      ).toMatchObject({ structuredContent: { cohorts: [{ cohortId: '2026-01' }] } });
      await expect(app.callServerTool({ name: 'write-data' })).rejects.toThrow(
        'No matching historical result',
      );
      expect(request).not.toHaveBeenCalled();
    } finally {
      host.dispose();
      await app.close();
    }
  });
  it('initializes the standard SDK and routes tool calls through the native facade', async () => {
    const { app, host, request, hide } = await fixture();
    try {
      expect(app.getHostCapabilities()?.serverTools).toEqual({});
      expect(app.getHostContext()?.theme).toBe('dark');
      expect(await app.callServerTool({ name: 'edit', arguments: { value: 1 } })).toMatchObject({
        content: [{ text: 'updated' }],
      });
      expect(request).toHaveBeenCalledWith(
        McpAppMethod.CallTool,
        { toolName: 'edit', arguments: { value: 1 } },
        expect.any(AbortSignal),
      );
      hide();
      await expect(app.callServerTool({ name: 'edit' })).rejects.toThrow('not interactive');
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('keeps ETags and native context, and rejects unconfirmed follow-up messages', async () => {
    const { app, host, request, confirmDraft, contextChanged } = await fixture();
    try {
      expect(
        await app.readServerResource({
          uri: 'openclaw-file://model',
          _meta: { 'openai/resource': { representation: 'text' } },
        }),
      ).toMatchObject({
        contents: [{ _meta: { 'openai/resource': { writable: true, etag: 'revision-1' } } }],
      });
      expect(request).toHaveBeenCalledWith(
        McpAppMethod.ReadResource,
        { uri: 'openclaw-file://model', _meta: { 'openai/resource': { representation: 'text' } } },
        expect.any(AbortSignal),
      );
      await app.updateModelContext({ structuredContent: { selected: 1 } });
      await vi.waitFor(() =>
        expect(contextChanged).toHaveBeenCalledWith(expect.objectContaining({ updateId: 'selection-1' })),
      );
      expect(
        await app.sendMessage({ role: 'user', content: [{ type: 'text', text: 'continue' }] }),
      ).toEqual({ isError: true });
      expect(confirmDraft).toHaveBeenCalledWith(
        [{ type: 'text', text: 'continue' }],
        'active',
        expect.any(AbortSignal),
      );
      expect(request.mock.calls.some(([method]) => method === 'chat.send')).toBe(false);
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('returns the model-context write acknowledgement even when projection is unavailable', async () => {
    const { app, host, request, contextChanged } = await fixture();
    const acknowledgement = { _meta: { 'openai/modelContext': { updateId: 'saved-selection' } } };
    let rejectRead!: (reason: Error) => void;
    request.mockImplementation(async method => {
      if (method === McpAppMethod.UpdateModelContext) return acknowledgement;
      return new Promise((_resolve, reject) => {
        rejectRead = reject;
      });
    });
    try {
      const update = app.updateModelContext({ content: [{ type: 'text', text: 'selection' }] });
      await vi.waitFor(() => expect(rejectRead).toBeDefined());
      await expect(update).resolves.toEqual(acknowledgement);
      rejectRead(new Error('Projection unavailable'));
      expect(contextChanged).not.toHaveBeenCalled();
      request.mockRejectedValueOnce(new Error('Gateway denied update'));
      await expect(app.updateModelContext({ content: [] })).rejects.toThrow('Gateway denied update');
      expect(request.mock.calls.filter(([method]) => method === McpAppMethod.ModelContext)).toHaveLength(1);
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('does not republish a context snapshot cleared while its read was pending', async () => {
    const { host, app, request, contextChanged, emit } = await fixture();
    let finishRead!: (value: unknown) => void;
    request.mockImplementationOnce(async () => new Promise(resolve => { finishRead = resolve; }));
    request.mockResolvedValueOnce({ state: null });
    try {
      const pending = host.refreshContext();
      emit(McpAppEvent.HostContextChanged, { modelContext: null, updateId: 'cleared-selection' });
      await vi.waitFor(() => expect(contextChanged).toHaveBeenCalledWith(null));
      finishRead({ state: { updateId: 'cleared-selection', content: [{ type: 'text', text: 'old' }] } });
      await pending;
      expect(contextChanged).toHaveBeenCalledExactlyOnceWith(null);
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('propagates SDK request cancellation into the native operation signal', async () => {
    const { app, host, request } = await fixture();
    let nativeSignal: AbortSignal | undefined;
    request.mockImplementation(
      async (_method, _params, signal) =>
        new Promise((_resolve, reject) => {
          nativeSignal = signal;
          signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        }),
    );
    const controller = new AbortController();
    try {
      const pending = app.callServerTool({ name: 'slow' }, { signal: controller.signal });
      const rejected = expect(pending).rejects.toThrow();
      await vi.waitFor(() => expect(nativeSignal).toBeDefined());
      controller.abort();
      await rejected;
      await vi.waitFor(() => expect(nativeSignal?.aborted).toBe(true));
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('preserves the confirmed new-conversation target and rejects unknown message targets', async () => {
    const { app, host, confirmDraft, request } = await fixture();
    confirmDraft.mockResolvedValue(true);
    const message = (target: string, text: string) => ({
      role: 'user' as const,
      content: [{ type: 'text' as const, text }],
      _meta: { 'openai/message': { target } },
    });
    try {
      await expect(app.sendMessage(message('new', 'New draft'))).resolves.toEqual({});
      expect(confirmDraft).toHaveBeenLastCalledWith(
        [{ type: 'text', text: 'New draft' }],
        'new',
        expect.any(AbortSignal),
      );
      await expect(app.sendMessage(message('unknown', 'Invalid target'))).resolves.toEqual({
        isError: true,
      });
      expect(confirmDraft).toHaveBeenCalledTimes(1);
      expect(request).not.toHaveBeenCalled();
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('opens the exact authorized absolute path when Gateway returns a relative display path', async () => {
    const { app, host, confirmFile, openFile, request } = await fixture();
    confirmFile.mockResolvedValue(true);
    openFile.mockResolvedValue(true);
    try {
      await expect(
        app.request(
          { method: 'openai/files/open', params: { path: '/workspace/fixture.txt' } },
          z.record(z.string(), z.unknown()),
        ),
      ).resolves.toEqual({});
      expect(request).toHaveBeenCalledWith(
        McpAppMethod.OpenFile,
        { path: '/workspace/fixture.txt' },
        expect.any(AbortSignal),
      );
      expect(openFile).toHaveBeenCalledWith({
        path: '/workspace/fixture.txt',
        name: 'fixture.txt',
      });
      confirmFile.mockResolvedValue(false);
      await expect(
        app.request(
          { method: 'openai/files/open', params: { path: '/workspace/fixture.txt' } },
          z.record(z.string(), z.unknown()),
        ),
      ).resolves.toEqual({ isError: true });
      expect(openFile).toHaveBeenCalledTimes(1);
    } finally {
      host.dispose();
      await app.close();
    }
  });

  it('does not open a file when its confirmed authorization returns after the App is hidden', async () => {
    const { app, host, confirmFile, openFile, request, hide } = await fixture();
    confirmFile.mockResolvedValue(true);
    let finish!: (value: unknown) => void;
    request.mockImplementationOnce(
      async () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    try {
      const pending = app.request(
        { method: 'openai/files/open', params: { path: '/workspace/fixture.txt' } },
        z.record(z.string(), z.unknown()),
      );
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
      hide();
      finish({ path: 'fixture.txt', name: 'fixture.txt' });

      await expect(pending).resolves.toEqual({ isError: true });
      expect(openFile).not.toHaveBeenCalled();
    } finally {
      host.dispose();
      await app.close();
    }
  });
});

it('prepares opted-in App context through the real SDK while other background operations remain denied', async () => {
  const entered = vi.fn();
  const { app, host, request, hide } = await fixture(undefined, undefined, app => {
    app.registerTool(
      'capture-drawing',
      {
        _meta: { 'workspace/prepare-context': true },
        annotations: { readOnlyHint: true },
      },
      async () => {
        entered();
        await app.updateModelContext({ content: [{ type: 'text', text: 'last edited node' }] });
        return { content: [] };
      },
    );
  });
  try {
    hide();
    await host.prepareContext();
    expect(entered).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(
      McpAppMethod.UpdateModelContext,
      { content: [{ type: 'text', text: 'last edited node' }] },
      expect.any(AbortSignal),
    );
    await expect(app.callServerTool({ name: 'edit' })).rejects.toThrow('not interactive');
    await expect(app.updateModelContext({ content: [] })).rejects.toThrow('not interactive');
  } finally {
    host.dispose();
    await app.close();
  }
});
