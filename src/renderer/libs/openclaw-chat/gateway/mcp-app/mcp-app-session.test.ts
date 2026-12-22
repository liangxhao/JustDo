import {
  MCP_APP_FILE_WRITE_CHUNK_BYTES,
  MCP_APP_HISTORY_DOCUMENT_METHOD_PREFIX,
  type McpAppDiscovery,
  McpAppEvent,
  McpAppMethod,
} from '@shared/plugins/mcpApps';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MCP_APP_HISTORY_TOOL_METHOD,
  MCP_APP_HISTORY_VIEW_METHOD,
} from '../../../../../../plugins/extensions/runtime-services/contracts/mcp-apps';
import { EDITOR_ADMIT, EDITOR_OPERATION, EDITOR_REFRESH, EDITOR_RESTORE, EDITOR_SEND, EDITOR_SEND_NOT_ISSUED, editorAdapter, editorSource } from '../../../../../../tests/mcp-apps/editor-adapter-fixture';
import { registerMcpAppAdapter } from '../../pipeline/mcp-app-adapters';
import { decodeMcpAppLaunch } from '../../pipeline/native-mcp-app';
import type { GatewayClient, GatewayEventFrame, GatewayRequestOptions } from '../client';
import {
  hasMcpAppCanvasPreparations,
  McpAppOpenedFileReopenRequired,
  McpAppSession,
  prepareMcpAppChatSend,
} from './mcp-app-session';

let releaseAdapter: () => void;
beforeEach(() => { releaseAdapter = registerMcpAppAdapter(editorAdapter); });
afterEach(() => { releaseAdapter(); });

function fixture(background = false) {
  let current = true;
  let ownerCurrent = true;
  const listeners = new Set<(event: GatewayEventFrame) => void>();
  const request = vi.fn(
    async (
      _method: string,
      _params?: unknown,
      _options?: GatewayRequestOptions,
    ): Promise<unknown> => ({}),
  );
  const client = {
    generation: 3,
    gatewayUrl: 'ws://127.0.0.1:18789',
    request,
    subscribeEvents: vi.fn((listener: (event: GatewayEventFrame) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  const apps = new McpAppSession(() => ({
    client: client as unknown as GatewayClient,
    generation: 3,
    sessionKey: 'agent:a:conversation',
    sessionId: 'native-incarnation',
    agentId: 'a',
    isCurrent: () => current,
    isOwnerCurrent: background ? () => ownerCurrent : undefined,
  }));
  return {
    apps,
    client,
    request,
    emit: (event: GatewayEventFrame) => { for (const listener of listeners) listener(event); },
    expire: () => {
      current = false;
    },
    expireOwner: () => { ownerCurrent = false; },
  };
}

describe('MCP App native session authority', () => {
  it('releases a retained run only with proof that its prepared send was not issued', async () => {
    const f = fixture(true);
    const view = f.apps.bind('mcp-app-canvas');
    await view.view();
    const unregister = f.apps.registerCanvasPreparation(editorAdapter, view.viewId!, async () => ({
      token: 'private', viewId: view.nativeViewId!, selected: false, priority: 1,
    }), () => view.isCurrent(), runId => view.retainPreparedRun(runId));
    try {
      const send = await f.apps.prepareChatSend({
        sessionKey: view.sessionKey, sessionId: view.sessionId, idempotencyKey: 'run-one',
      });
      send.onRequest?.();
      send.onRejected?.(Object.assign(new Error('outcome unknown'), { gatewayCode: 'UNAVAILABLE' }));
      expect(view.hasPendingPreparedRun).toBe(true);
      send.onRejected?.({ requestSent: false });
      expect(view.hasPendingPreparedRun).toBe(false);
      const refused = await f.apps.prepareChatSend({
        sessionKey: view.sessionKey, sessionId: view.sessionId, idempotencyKey: 'run-two',
      });
      refused.onRequest?.();
      refused.onRejected?.({ details: { code: EDITOR_SEND_NOT_ISSUED } });
      expect(view.hasPendingPreparedRun).toBe(false);
    } finally {
      unregister();
      await view.close();
    }
  });

  it('retains only the exact prepared runs until whole-run terminal evidence arrives', async () => {
    const f = fixture(true);
    const view = f.apps.bind('mcp-app-canvas');
    await view.view();
    view.preservePresentation = true;
    const unregister = f.apps.registerCanvasPreparation(editorAdapter, view.viewId!, async () => ({
      token: 'private', viewId: view.nativeViewId!, selected: false, priority: 1,
    }), () => view.isCurrent(), runId => view.retainPreparedRun(runId));
    const send = await f.apps.prepareChatSend({
      sessionKey: view.sessionKey, sessionId: view.sessionId, idempotencyKey: 'run-one',
    });
    expect(view.hasPendingPreparedRun).toBe(false);
    send.onRequest?.();
    expect(send.params.canvases).toEqual([{
      token: 'private', viewId: view.nativeViewId, selected: true,
    }]);
    view.retainPreparedRun('run-two');
    f.apps.invalidate(true);
    f.expire();
    const payload = {
      sessionKey: view.sessionKey, sessionId: view.sessionId, runId: 'run-one',
      stream: 'lifecycle', data: { phase: 'end', executionSettled: true },
    };
    for (const wrong of [
      { ...payload, sessionId: 'replacement' },
      { ...payload, sessionKey: 'agent:a:other' },
      { ...payload, runId: 'unrelated' },
      { ...payload, data: { phase: 'end', executionSettled: false } },
      { ...payload, data: { phase: 'finishing', executionSettled: true } },
    ]) f.emit({ type: 'event', event: 'agent', payload: wrong });
    f.emit({ type: 'event', event: 'chat', payload: { ...payload, state: 'final' } });
    expect(view.hasPendingPreparedRun).toBe(true);
    f.emit({ type: 'event', event: 'agent', payload });
    expect(view.hasPendingPreparedRun).toBe(true);
    f.emit({ type: 'event', event: 'agent', payload: { ...payload, runId: 'run-two' } });
    expect(view.hasPendingPreparedRun).toBe(false);
    unregister();
    await view.close();
  });

  it('keeps only canvas next/ack on the original owner across navigation and resume', async () => {
    const f = fixture(true);
    const view = f.apps.bind('mcp-app-canvas');
    await view.view(undefined, {
      ...editorSource, viewId: view.viewId!, originSessionKey: view.sessionKey,
    });
    const transport = view.editorTransport(editorAdapter);
    view.preservePresentation = true;
    let finish!: (value: unknown) => void;
    f.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = transport.retainedRequest(EDITOR_OPERATION, { action: 'next', token: 'private' });
    const options = f.request.mock.calls.at(-1)![2];
    f.apps.invalidate(true);
    f.expire();
    expect(view.isCurrent()).toBe(false);
    expect(view.isRetainedEditorCurrent()).toBe(true);
    expect(options?.signal?.aborted).toBe(false);
    await expect(transport.request(EDITOR_OPERATION, { action: 'prepare' })).rejects.toThrow('expired');
    await expect(view.request(McpAppMethod.CallTool, { name: 'business' })).rejects.toThrow('expired');
    await transport.retainedRequest(EDITOR_OPERATION, { action: 'ack', token: 'private' });
    finish({ operation: null });
    await expect(pending).resolves.toEqual({ operation: null });
    f.expireOwner();
    expect(view.isRetainedEditorCurrent()).toBe(false);
    await expect(transport.retainedRequest(EDITOR_OPERATION, { action: 'next' })).rejects.toThrow('expired');
    await view.close();
  });

  it('accepts an in-flight canvas response across pause/resume but retires it on close', async () => {
    const f = fixture(true);
    const view = f.apps.bind('mcp-app-canvas');
    await view.view(undefined, {
      ...editorSource, viewId: view.viewId!, originSessionKey: view.sessionKey,
    });
    const transport = view.editorTransport(editorAdapter);
    view.preservePresentation = true;
    let finish!: (value: unknown) => void;
    f.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = transport.retainedRequest(EDITOR_OPERATION, { action: 'next', token: 'private' });
    f.apps.invalidate(true);
    expect(f.apps.resume(view)).toBe(true);
    finish({ operation: null });
    await expect(pending).resolves.toEqual({ operation: null });
    f.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const closing = transport.retainedRequest(EDITOR_OPERATION, { action: 'ack', token: 'private' });
    const rejected = expect(closing).rejects.toThrow('superseded');
    const options = f.request.mock.calls.at(-1)![2];
    await view.close();
    expect(options?.signal?.aborted).toBe(true);
    finish({});
    await rejected;
  });

  it('projects only the latest existing discovery for icons without replaying any App operation', async () => {
    const { apps, request } = fixture();
    const notify = vi.fn();
    apps.subscribe(notify);
    const first = { servers: [] } as McpAppDiscovery;
    const second = { servers: [], onboarding: [] } as McpAppDiscovery;
    let finish!: (value: McpAppDiscovery) => void;
    request.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const old = apps.discover();
    request.mockResolvedValueOnce(second);
    await apps.discover();
    expect(apps.iconCatalog).toBe(second);
    finish(first);
    await old;
    expect(apps.iconCatalog).toBe(second);
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      McpAppMethod.Discover,
      McpAppMethod.Discover,
    ]);
    expect(notify).toHaveBeenCalledOnce();
    apps.invalidate(true);
    expect(apps.iconCatalog).toBeUndefined();
  });

  it('drops icon metadata on failed refresh, binding loss and stale discovery completion', async () => {
    const { apps, request, expire } = fixture();
    request.mockResolvedValueOnce({ servers: [] });
    await apps.discover();
    request.mockRejectedValueOnce(new Error('Unavailable'));
    await expect(apps.discover()).rejects.toThrow('Unavailable');
    expect(apps.iconCatalog).toBeUndefined();
    let finish!: (value: unknown) => void;
    request.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const pending = apps.discover();
    const rejected = expect(pending).rejects.toThrow('superseded');
    expire();
    finish({ servers: [] });
    await rejected;
    expect(apps.iconCatalog).toBeUndefined();
  });

  it('keeps retained canvas registration on its original session and prepares again after resume', async () => {
    const { client } = fixture();
    let sessionKey = 'agent:a:one';
    let sessionId = 'physical-one';
    const binding = () => ({
      client: client as unknown as GatewayClient,
      generation: 3,
      sessionKey,
      sessionId,
      agentId: 'a',
      isCurrent: () => true,
    });
    const apps = new McpAppSession(binding);
    const view = apps.bind('mcp-app-original');
    await view.view();
    view.preservePresentation = true;
    const prepare = vi.fn(async () => ({
      token: 'private',
      viewId: view.nativeViewId!,
      selected: false,
      priority: 2,
    }));
    const unregister = apps.registerCanvasPreparation(editorAdapter, view.viewId!, prepare, () =>
      view.isCurrent(),
    );
    try {
      expect(hasMcpAppCanvasPreparations(binding())).toBe(true);
      apps.invalidate(true);
      sessionKey = 'agent:a:two';
      sessionId = 'physical-two';
      const send = { sessionKey, sessionId };
      expect(hasMcpAppCanvasPreparations(binding())).toBe(false);
      expect(await prepareMcpAppChatSend(binding(), send)).toEqual({
        method: 'chat.send',
        params: send,
      });
      expect(prepare).not.toHaveBeenCalled();
      sessionKey = 'agent:a:one';
      sessionId = 'physical-one';
      expect(apps.resume(view)).toBe(true);
      expect(hasMcpAppCanvasPreparations(binding())).toBe(true);
      expect((await prepareMcpAppChatSend(binding(), { sessionKey, sessionId })).method).toBe(
        EDITOR_SEND,
      );
      expect(prepare).toHaveBeenCalledOnce();
    } finally {
      unregister();
      await view.close();
    }
  });

  it('suspends a retained presentation without rereading it and rejects responses from before navigation', async () => {
    const { apps, request } = fixture();
    const view = apps.bind('mcp-app-retained');
    await view.view();
    view.preservePresentation = true;
    let finish!: (value: unknown) => void;
    request.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const pending = view.request(McpAppMethod.CallTool, { toolName: 'edit' });
    const rejected = expect(pending).rejects.toThrow('superseded');
    apps.invalidate(true);
    expect(view.suspended).toBe(true);
    expect(view.isCurrent()).toBe(false);
    await expect(view.request(McpAppMethod.CallTool)).rejects.toThrow('expired');
    expect(apps.resume(view)).toBe(true);
    expect(view.isCurrent()).toBe(true);
    finish({ ok: true });
    await rejected;
    await view.request(McpAppMethod.ListTools);
    expect(request.mock.calls.filter(([method]) => method === McpAppMethod.View)).toHaveLength(1);
    apps.reportContext(view.viewId!, 'Editor', { updateId: 'new-selection' } as never);
    await view.close();
    expect(request).toHaveBeenLastCalledWith(
      McpAppMethod.RemoveModelContext,
      expect.objectContaining({
        sessionKey: 'agent:a:conversation',
        viewId: 'mcp-app-retained',
        updateId: 'new-selection',
      }),
      expect.anything(),
    );
    expect(apps.getContexts()).toEqual([]);
  });

  it('does not resume a retained presentation through another connection generation or a hard invalidation', async () => {
    const { apps, client } = fixture();
    const view = apps.bind('mcp-app-retained');
    await view.view();
    view.preservePresentation = true;
    apps.invalidate(true);
    client.generation++;
    expect(apps.resume(view)).toBe(false);
    client.generation--;
    apps.invalidate();
    expect(view.suspended).toBe(false);
    expect(apps.resume(view)).toBe(false);
  });

  it('captures only resource invalidations for a suspended view with its original owner', async () => {
    const { apps, client, request, emit, expire, expireOwner } = fixture(true);
    const view = apps.bind('mcp-app-retained');
    await view.view();
    view.preservePresentation = true;
    const foregroundEvent = vi.fn();
    const suspendedResource = vi.fn();
    const stop = view.subscribe(foregroundEvent, suspendedResource);
    const uri = 'openclaw-file://current';
    const update: GatewayEventFrame = {
      type: 'event', event: McpAppEvent.ResourceUpdated, payload: { viewId: view.viewId, uri },
    };
    try {
      emit(update);
      expect(foregroundEvent).toHaveBeenCalledWith(update);
      expect(suspendedResource).not.toHaveBeenCalled();

      apps.invalidate(true);
      expire();
      emit({ ...update, event: McpAppEvent.HostContextChanged });
      emit({ ...update, payload: { viewId: 'mcp-app-other', uri } });
      emit(update);
      expect(suspendedResource).toHaveBeenCalledWith(uri);
      client.generation++;
      emit(update);
      client.generation--;
      expireOwner();
      emit(update);

      expect(view.suspended).toBe(true);
      expect(foregroundEvent).toHaveBeenCalledOnce();
      expect(suspendedResource).toHaveBeenCalledOnce();
      expect(request).toHaveBeenCalledOnce();
    } finally {
      stop();
      await view.close();
    }
  });

  it('binds plugin resource access to the authenticated view and strips forged scope', async () => {
    const { apps, request, expire } = fixture();
    const uri = `app-file://${'a'.repeat(64)}`;
    request.mockImplementation(async method =>
      method === McpAppMethod.View
        ? {
            messageSupported: true,
            hostContext: { 'openai/deepLink': { url: `/workspace-file/${'a'.repeat(64)}` } },
          }
        : { uri, name: 'budget.xlsx', writable: true },
    );
    const view = apps.bind('mcp-app-file');
    const payload = await view.view(undefined, {
      viewId: 'mcp-app-file',
      serverName: 'sheets',
      toolName: 'open_editor',
      uiResourceUri: 'ui://sheets/app.html',
      toolCallId: 'open',
      originSessionKey: 'agent:a:conversation',
    });
    expect(payload.workspaceFile).toEqual({ uri, name: 'budget.xlsx', writable: true });
    await view.fileResource('write', {
      uri,
      ifMatch: 'hash',
      blob: 'data',
      sessionKey: 'foreign',
      sessionId: 'foreign',
      viewId: 'foreign',
      uploadId: 'untrusted-upload',
    });
    expect(request).toHaveBeenLastCalledWith(
      'mcp-app-files.resource.sheets',
      {
        action: 'write',
        uri,
        ifMatch: 'hash',
        blob: 'data',
        sessionKey: 'agent:a:conversation',
        sessionId: 'native-incarnation',
        agentId: 'a',
        viewId: 'mcp-app-file',
      },
      expect.anything(),
    );
    expect(() => view.fileResource('read', { uri: 'app-file://foreign' })).toThrow('unavailable');
    expire();
    await expect(view.fileResource('write', { uri })).rejects.toThrow('expired');
  });

  it.each([true, false])('stages a large source save and commits only while presented (%s)', async stillVisible => {
    const { apps, request } = fixture();
    const token = 'a'.repeat(64);
    const uri = `app-file://${token}`;
    const chunkBytes = MCP_APP_FILE_WRITE_CHUNK_BYTES;
    const calls: unknown[] = [];
    let visible = true;
    request.mockImplementation(async (method, input) => {
      if (method === McpAppMethod.View) return {
        messageSupported: true,
        hostContext: { 'openai/deepLink': { url: `/workspace-file/${token}` } },
      };
      const { action, offset, size, uploadId, blob, viewId } = input as Record<string, unknown>;
      if (action === 'describe') return { uri, name: 'budget.xlsx', writable: true, writeChunkBytes: chunkBytes };
      calls.push({ action, offset, size, uploadId, blobLength: typeof blob === 'string' ? blob.length : undefined, viewId });
      if (action === 'stage-write') {
        if (offset === chunkBytes) visible = stillVisible;
        return { uploadId: 'pending-save', offset: Math.min(Number(size), Number(offset) + chunkBytes) };
      }
      return { outcome: 'saved' };
    });
    const view = apps.bind('mcp-app-file');
    await view.view(undefined, {
      viewId: 'mcp-app-file', serverName: 'sheets', toolName: 'open_editor',
      uiResourceUri: 'ui://sheets/app.html', toolCallId: 'open', originSessionKey: 'agent:a:conversation',
    });
    const chunkChars = chunkBytes / 3 * 4;
    try {
      await expect(view.fileResource('write', { uri, ifMatch: 'hash', blob: 'A'.repeat(chunkChars) + 'AA==' },
        undefined, () => visible)).resolves.toEqual({ outcome: stillVisible ? 'saved' : 'not-written' });
      expect(calls).toEqual([
        { action: 'stage-write', offset: 0, size: chunkBytes + 1, uploadId: undefined,
          blobLength: chunkChars, viewId: 'mcp-app-file' },
        { action: 'stage-write', offset: chunkBytes, size: chunkBytes + 1, uploadId: 'pending-save',
          blobLength: 4, viewId: 'mcp-app-file' },
        ...(stillVisible ? [{ action: 'write', offset: undefined, size: undefined, uploadId: 'pending-save',
          blobLength: undefined, viewId: 'mcp-app-file' }] : []),
      ]);
    } finally {
      await view.close();
    }
  });

  it('keeps older file plugins readable when their resource adapter is absent', async () => {
    const { apps, request } = fixture();
    request.mockResolvedValueOnce({
      messageSupported: true,
      hostContext: { 'openai/deepLink': { url: `/workspace-file/${'a'.repeat(64)}` } },
    });
    request.mockRejectedValueOnce(
      Object.assign(new Error('unknown method: mcp-app-files.resource.sheets'), {
        gatewayCode: 'INVALID_REQUEST',
      }),
    );
    const view = apps.bind('mcp-app-file');
    expect(
      (
        await view.view(undefined, {
          viewId: 'mcp-app-file',
          serverName: 'sheets',
          toolName: 'open_editor',
          uiResourceUri: 'ui://sheets/app.html',
          toolCallId: 'open',
          originSessionKey: 'agent:a:conversation',
        })
      ).workspaceFile,
    ).toBeUndefined();
    expect(() => view.fileResource('write', { uri: 'app-file://any' })).toThrow('unavailable');
  });

  const fileInput = {
    serverName: 'univer',
    toolName: 'preview_file',
    entrypointType: 'file' as const,
    filePath: 'E:/workspace/预算.xlsx',
  };

  const ticketPath = `/api/artifacts/download/12345678-1234-1234-1234-123456789abc/${'a'.repeat(43)}`;
  const openedFileLaunch = () => ({
    viewId: 'mcp-app-file',
    preview: {
      kind: 'canvas',
      mcpApp: {
        viewId: 'mcp-app-file', serverName: fileInput.serverName, toolName: 'open_editor',
        uiResourceUri: 'ui://editor/main', originSessionKey: 'agent:a:conversation',
        toolCallId: 'file-editor',
      },
      view: { id: 'mcp-app-file', title: 'File editor' },
      presentation: { target: 'assistant_message', sandbox: 'scripts' },
    },
    openedFile: {
      version: 1, maxBytes: 25 * 1024 * 1024, lifecycleRevision: 'file-r1',
      workspace: {
        sessionRoot: 'E:/workspace', spawnedCwd: null, spawnedWorkspaceDir: null,
        worktreeId: null, sandboxMode: null,
      },
    },
  });
  const fileDownload = { filename: '预算.xlsx', url: ticketPath, expiresAt: '2099-01-01T00:00:00.000Z' };
  const fileSession = { session: {
    sessionId: 'native-incarnation', lifecycleRevision: 'file-r1', sessionRoot: 'E:/workspace',
  } };

  it('binds an original-file download to the exact admitted preview and session', async () => {
    const { apps, request, client } = fixture();
    const response = openedFileLaunch();
    const input = { ...fileInput };
    request.mockImplementationOnce(async () => {
      input.filePath = 'E:/workspace/another.xlsx';
      return response;
    }).mockResolvedValueOnce(fileDownload).mockResolvedValueOnce(fileSession);
    const openedFileBytes = vi.fn(async () => ({ success: true, value: { byteLength: 14_000_000 } }));
    vi.stubGlobal('window', { electron: { mcpApps: { openedFileBytes } } });
    try {
      const launch = await apps.launch(input);
      expect(request).toHaveBeenNthCalledWith(2, 'sessions.files.download', {
        path: fileInput.filePath, sessionKey: 'agent:a:conversation', agentId: 'a',
      }, expect.objectContaining({ timeoutMs: 10_000 }));
      const preview = decodeMcpAppLaunch(launch)!;
      expect(apps.openedFile(preview)).toBeUndefined();
      apps.admitOpenedFile(launch, preview);
      expect(openedFileBytes).toHaveBeenCalledExactlyOnceWith({
        operation: 'stat', ticketPath, gatewayUrl: client.gatewayUrl,
      });
      expect(apps.openedFile(preview)).toEqual({
        name: '预算.xlsx', byteLength: 14_000_000, read: expect.any(Function),
      });
      expect(apps.openedFile(decodeMcpAppLaunch(launch)!)).toBeUndefined();
      apps.invalidate();
      expect(apps.openedFile(preview)).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reacquires an unused expired download on demand, even after a canceled read', async () => {
    const { apps, request, client } = fixture();
    const expiredAt = Date.UTC(2026, 11, 11, 17, 5);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(expiredAt - 300_000);
    const renewedPath = ticketPath.replace(/a{43}$/, 'b'.repeat(43));
    const initial = { ...fileDownload, expiresAt: new Date(expiredAt).toISOString() };
    const renewed = { ...fileDownload, url: renewedPath, expiresAt: new Date(expiredAt + 300_000).toISOString() };
    const canceled = new AbortController();
    request.mockResolvedValueOnce(openedFileLaunch())
      .mockResolvedValueOnce(initial).mockResolvedValueOnce(fileSession)
      .mockImplementationOnce(async () => { canceled.abort(); return renewed; })
      .mockResolvedValueOnce(renewed).mockResolvedValueOnce(fileSession);
    const bytes = Uint8Array.of(90, 133);
    const metadata = { success: true, value: { byteLength: 4 } };
    const openedFileBytes = vi.fn().mockResolvedValueOnce(metadata).mockResolvedValueOnce(metadata)
      .mockResolvedValueOnce({ success: true, value: { byteLength: 4, bytes } });
    vi.stubGlobal('window', { electron: { mcpApps: { openedFileBytes } } });
    try {
      const launch = await apps.launch(fileInput);
      const preview = decodeMcpAppLaunch(launch)!;
      apps.admitOpenedFile(launch, preview);
      clock.mockReturnValue(expiredAt + 1);
      expect(request).toHaveBeenCalledTimes(3);
      expect(openedFileBytes).toHaveBeenCalledOnce();

      await expect(apps.openedFile(preview)?.read(2, 2, canceled.signal)).rejects.toThrow();
      expect(openedFileBytes).toHaveBeenCalledOnce();
      await expect(apps.openedFile(preview)?.read(2, 2)).resolves.toEqual(bytes);
      expect(request).toHaveBeenNthCalledWith(5, 'sessions.files.download', {
        path: fileInput.filePath, sessionKey: 'agent:a:conversation', agentId: 'a',
      }, expect.anything());
      expect(openedFileBytes).toHaveBeenNthCalledWith(2, {
        operation: 'stat', gatewayUrl: client.gatewayUrl, ticketPath: renewedPath,
      });
      expect(openedFileBytes).toHaveBeenNthCalledWith(3, {
        operation: 'read', gatewayUrl: client.gatewayUrl, ticketPath: renewedPath,
        offset: 2, length: 2, byteLength: 4,
      });
    } finally {
      clock.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('requires explicit reopening after a download that supplied bytes expires', async () => {
    const { apps, request, client } = fixture();
    const expiredAt = Date.UTC(2026, 11, 11, 17, 5);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(expiredAt - 300_000);
    request.mockResolvedValueOnce(openedFileLaunch())
      .mockResolvedValueOnce({ ...fileDownload, expiresAt: new Date(expiredAt).toISOString() })
      .mockResolvedValueOnce(fileSession);
    const metadata = { success: true, value: { byteLength: 4 } };
    const bytes = Uint8Array.of(90, 133);
    const openedFileBytes = vi.fn().mockResolvedValueOnce(metadata)
      .mockResolvedValueOnce({ success: true, value: { byteLength: 4, bytes } });
    vi.stubGlobal('window', { electron: { mcpApps: { openedFileBytes } } });
    try {
      const launch = await apps.launch(fileInput);
      const preview = decodeMcpAppLaunch(launch)!;
      apps.admitOpenedFile(launch, preview);
      const source = apps.openedFile(preview)!;
      await expect(source.read(0, 2)).resolves.toEqual(bytes);
      clock.mockReturnValue(expiredAt);

      await expect(source.read(2, 2)).rejects.toThrow(McpAppOpenedFileReopenRequired);
      expect(request).toHaveBeenCalledTimes(3);
      expect(openedFileBytes).toHaveBeenCalledTimes(2);
      expect(openedFileBytes).toHaveBeenLastCalledWith({
        operation: 'read', gatewayUrl: client.gatewayUrl, ticketPath, offset: 0, length: 2, byteLength: 4,
      });
    } finally {
      clock.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('preserves an unavailable response while the issued download grant is still within its lifetime', async () => {
    const { apps, request } = fixture();
    request.mockResolvedValueOnce(openedFileLaunch()).mockResolvedValueOnce(fileDownload).mockResolvedValueOnce(fileSession);
    const openedFileBytes = vi.fn().mockResolvedValueOnce({ success: true, value: { byteLength: 4 } })
      .mockResolvedValueOnce({ success: false, error: 'Not found' });
    vi.stubGlobal('window', { electron: { mcpApps: { openedFileBytes } } });
    try {
      const launch = await apps.launch(fileInput);
      const preview = decodeMcpAppLaunch(launch)!;
      apps.admitOpenedFile(launch, preview);
      await expect(apps.openedFile(preview)?.read(0, 2)).rejects.toThrow('Opened App file is unavailable');
      expect(request).toHaveBeenCalledTimes(3);
      expect(openedFileBytes).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reports the App size limit before offering the file to the editor', async () => {
    const { apps, request } = fixture();
    const response = openedFileLaunch();
    request.mockResolvedValueOnce(response).mockResolvedValueOnce(fileDownload).mockResolvedValueOnce(fileSession);
    vi.stubGlobal('window', { electron: { mcpApps: {
      openedFileBytes: async () => ({ success: true, value: { byteLength: response.openedFile.maxBytes + 1 } }),
    } } });
    try {
      await expect(apps.launch(fileInput)).rejects.toMatchObject({
        gatewayCode: 'INVALID_REQUEST',
        details: { type: 'mcp_app_file_too_large', maxBytes: response.openedFile.maxBytes },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([{ lifecycleRevision: 'file-r2' }, { spawnedCwd: 'E:/different-workspace' }])(
    'does not inspect an original-file download across a native session change (%o)', async change => {
    const { apps, request } = fixture();
    request.mockResolvedValueOnce(openedFileLaunch()).mockResolvedValueOnce(fileDownload)
      .mockResolvedValueOnce({ session: { ...fileSession.session, ...change } });
    const openedFileBytes = vi.fn();
    vi.stubGlobal('window', { electron: { mcpApps: { openedFileBytes } } });
    try {
      await expect(apps.launch(fileInput)).rejects.toThrow('file session changed');
      expect(openedFileBytes).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('launches plugin file handlers with the captured native incarnation', async () => {
    const { apps, request } = fixture();
    request.mockResolvedValue({ viewId: 'mcp-app-file' });
    await expect(apps.launch(fileInput)).resolves.toEqual({ viewId: 'mcp-app-file' });
    expect(request).toHaveBeenCalledExactlyOnceWith(
      'mcp-app-files.open.univer',
      {
        ...fileInput,
        sessionKey: 'agent:a:conversation',
        sessionId: 'native-incarnation',
        agentId: 'a',
      },
      expect.anything(),
    );
  });

  it('does not use the native file launch when an installed App lacks the plugin handler', async () => {
    const { apps, request } = fixture();
    const externalFile = { ...fileInput, serverName: 'third-party-editor' };
    const error = Object.assign(new Error('unknown method: mcp-app-files.open.third-party-editor'), {
      gatewayCode: 'INVALID_REQUEST',
    });
    request.mockRejectedValueOnce(error);
    await expect(apps.launch(externalFile)).rejects.toBe(error);
    expect(request.mock.calls.map(([method]) => method)).toEqual(['mcp-app-files.open.third-party-editor']);
  });

  it('rejects direct native file launches and file servers that cannot name a plugin handler', async () => {
    const { apps, request } = fixture();
    await expect(apps.bind().request(McpAppMethod.Launch, fileInput))
      .rejects.toThrow('File entries must use the plugin file RPC');
    await expect(apps.launch({ ...fileInput, serverName: 'invalid.file.server' }))
      .rejects.toThrow('Invalid file App server name');
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    new Error('request timeout'),
    Object.assign(new Error('outside workspace'), { gatewayCode: 'UNAVAILABLE' }),
    Object.assign(new Error('unknown method: different'), { gatewayCode: 'INVALID_REQUEST' }),
  ])('does not replay failed or uncertain file operations: %s', async error => {
    const { apps, request } = fixture();
    request.mockRejectedValueOnce(error);
    await expect(apps.launch(fileInput)).rejects.toBe(error);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('discards a late file launch after the native binding changes', async () => {
    const { apps, request, expire } = fixture();
    request.mockImplementationOnce(async () => {
      expire();
      return { viewId: 'mcp-app-stale' };
    });
    await expect(apps.launch(fileInput)).rejects.toThrow('superseded');
    expect(request).toHaveBeenCalledTimes(1);
  });
  const original = {
    viewId: 'mcp-app-original',
    ...editorSource,
    toolCallId: 'child',
    originSessionKey: 'agent:a:conversation',
  };
  const expired = () =>
    Object.assign(new Error('expired'), { details: { code: 'MCP_APP_VIEW_EXPIRED' } });

  it('scopes adapter admission and applies refreshed view data before returning the editor', async () => {
    const { apps, request } = fixture();
    const initial = { id: 'document-one' };
    const editorResource = {
      html: 'stable editor', csp: { resourceDomains: ['http://127.0.0.1:4567'] },
      sandboxUrl: '/sandbox/new', sandboxPort: 4568,
    };
    request.mockResolvedValueOnce({
      html: 'original editor', sandboxUrl: '/sandbox/old', sandboxPort: 1234,
      messageSupported: true, updateModelContextSupported: true, richModelContextSupported: true,
      toolResult: { structuredContent: initial },
    }).mockResolvedValueOnce({ admitted: true }).mockResolvedValueOnce({
      ...editorResource, updateModelContextSupported: false, richModelContextSupported: false,
    });
    const result = await apps.bind(original.viewId).view(undefined, original);
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      McpAppMethod.View, EDITOR_ADMIT, EDITOR_REFRESH,
    ]);
    expect(request.mock.calls[1][1]).toMatchObject({
      contentId: initial.id,
      source: { serverName: original.serverName, toolName: original.toolName,
        uiResourceUri: original.uiResourceUri, originSessionKey: original.originSessionKey },
      sessionId: 'native-incarnation', viewId: original.viewId,
    });
    expect(result).toMatchObject({
      ...editorResource, messageSupported: true,
      updateModelContextSupported: false, richModelContextSupported: false,
      toolResult: { structuredContent: initial },
    });
  });

  it('does not expose an editor when source admission is unconfirmed', async () => {
    const { apps, request } = fixture();
    request.mockResolvedValueOnce({
      html: 'editor', messageSupported: true,
      toolResult: { structuredContent: { id: 'document-one' } },
    }).mockResolvedValueOnce({ admitted: false });
    await expect(apps.bind(original.viewId).view(undefined, original)).rejects.toThrow('admission');
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      McpAppMethod.View, EDITOR_ADMIT,
    ]);
  });

  it('releases attempted source admission when closing an editor that failed before its bridge initialized', async () => {
    const { apps, request } = fixture();
    request.mockResolvedValueOnce({
      html: 'editor', messageSupported: true,
      toolResult: { structuredContent: { id: 'document-one' } },
    }).mockResolvedValueOnce({ admitted: true }).mockRejectedValueOnce(new Error('asset service failed'));
    const view = apps.bind(original.viewId);
    await expect(view.view(undefined, original)).rejects.toThrow('asset service failed');
    await view.close();
    expect(request).toHaveBeenLastCalledWith(EDITOR_ADMIT, expect.objectContaining({
      release: true, viewId: original.viewId,
      sessionKey: original.originSessionKey, sessionId: 'native-incarnation',
    }), expect.anything());
  });

  it('restores the expired editor directly from its authenticated history payload', async () => {
    const { apps, request } = fixture();
    const payload = {
      html: 'recovered editor',
      toolResult: { structuredContent: { id: 'document-one' } },
      messageSupported: false,
    };
    request
      .mockRejectedValueOnce(expired())
      .mockResolvedValueOnce({ viewId: 'mcp-app-fresh', payload })
      .mockResolvedValue({ ...payload, messageSupported: true, openFilesSupported: true,
        workspaceFile: { uri: 'file', name: 'old', writable: true },
        hostContext: { 'openai/modelContext': { updateId: 'old' } },
      });
    const view = apps.bind(original.viewId);
    expect(await view.view(undefined, original)).toMatchObject(payload);
    expect(request.mock.calls.map(([method]) => method)).toEqual([McpAppMethod.View, EDITOR_RESTORE]);
    expect(request.mock.calls[1]).toEqual([
      EDITOR_RESTORE,
      {
        sessionKey: 'agent:a:conversation',
        agentId: 'a',
        sessionId: 'native-incarnation',
        viewId: original.viewId,
      },
      expect.anything(),
    ]);
    const reread = await view.view(undefined, original);
    expect(request).toHaveBeenLastCalledWith(
      McpAppMethod.View,
      expect.objectContaining({ viewId: 'mcp-app-fresh' }),
      expect.anything(),
    );
    expect(reread).toMatchObject({
      ...payload,
      openFilesSupported: false,
      fileResourcesSupported: false,
      richModelContextSupported: false,
      updateModelContextSupported: false,
    });
    expect(reread.workspaceFile).toBeUndefined();
    expect(reread.hostContext?.['openai/modelContext']).toBeUndefined();
  });

  it('ends a stalled adapter preparation read without replaying the app tool', async () => {
    vi.useFakeTimers();
    try {
      const { apps, request } = fixture();
      request.mockResolvedValueOnce({
        html: 'editor',
        messageSupported: true,
        toolResult: { structuredContent: { id: 'document-one' } },
      }).mockImplementationOnce((_method, _params, options) => new Promise((_, reject) => {
        const signal = options!.signal!;
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }));
      const view = apps.bind(original.viewId);
      const loaded = view.view(undefined, original);
      const outcome = loaded.catch(error => error);
      await vi.advanceTimersByTimeAsync(30_000);
      const signal = request.mock.calls[1][2]?.signal;
      expect(signal?.aborted).toBe(true);
      await expect(outcome).resolves.toMatchObject({ name: 'TimeoutError' });
      expect(request.mock.calls.map(([method]) => method)).toEqual([McpAppMethod.View, EDITOR_ADMIT]);
      view.detach();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['network', 'session', 'view'])(
    'does not recover a %s failure or identity mismatch',
    async kind => {
      const { apps, request } = fixture();
      request.mockRejectedValue(kind === 'network' ? new Error('disconnected') : expired());
      const descriptor = { ...original };
      if (kind === 'session') descriptor.originSessionKey = 'agent:other:conversation';
      if (kind === 'view') descriptor.viewId = 'mcp-app-other';
      await expect(apps.bind(original.viewId).view(undefined, descriptor)).rejects.toThrow();
      expect(request).toHaveBeenCalledOnce();
    },
  );

  it('uses native history recovery for an expired third-party App without replaying the tool', async () => {
    const { apps, request } = fixture();
    const descriptor = {
      ...original,
      serverName: 'budget-allocator',
      toolName: 'get-budget-data',
      uiResourceUri: 'ui://budget/app',
    };
    request.mockRejectedValueOnce(expired()).mockResolvedValueOnce({
      viewId: 'mcp-app-history',
      payload: { html: 'history', messageSupported: false },
    });
    const view = apps.bind(descriptor.viewId);
    expect(await view.view(undefined, descriptor)).toMatchObject({
      html: 'history',
      messageSupported: false,
    });
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      McpAppMethod.View,
      MCP_APP_HISTORY_VIEW_METHOD,
    ]);
    expect(request.mock.calls[1][1]).toEqual({
      sessionKey: 'agent:a:conversation',
      sessionId: 'native-incarnation',
      agentId: 'a',
      viewId: descriptor.viewId,
    });
    request.mockResolvedValueOnce({ content: [], structuredContent: { total: 100 } });
    expect(await view.readHistoricalTool('get-budget-data', {})).toEqual({
      content: [],
      structuredContent: { total: 100 },
    });
    expect(request).toHaveBeenLastCalledWith(
      MCP_APP_HISTORY_TOOL_METHOD,
      {
        sessionKey: 'agent:a:conversation',
        sessionId: 'native-incarnation',
        agentId: 'a',
        viewId: descriptor.viewId,
        toolName: 'get-budget-data',
        arguments: {},
      },
      expect.anything(),
    );
    request.mockRejectedValueOnce(new Error('Different input is not a historical result'));
    await expect(view.readHistoricalTool('edit', { value: 2 })).rejects.toThrow('Different input');
    expect(request.mock.calls.some(([method]) => method === McpAppMethod.CallTool)).toBe(false);
    request.mockResolvedValueOnce({ html: 'reread', messageSupported: true });
    expect(await view.view()).toMatchObject({
      html: 'reread',
      messageSupported: false,
      updateModelContextSupported: false,
    });
    await view.close();
    await expect(view.readHistoricalTool('get-budget-data')).rejects.toThrow('expired');
  });

  it.each(['native', 'nested'])(
    'reads the saved document of a %s historical view using the original scope',
    async source => {
      const { apps, request } = fixture();
      const descriptor = {
        ...original,
        serverName: 'fixture-documents',
        toolName: 'show',
        uiResourceUri: 'ui://fixture/app',
      };
      const payload = { html: 'history', messageSupported: false };
      if (source === 'nested') {
        request.mockRejectedValueOnce(expired()).mockResolvedValueOnce({
          viewId: 'mcp-app-restored', payload,
        });
      } else {
        request.mockResolvedValueOnce(payload);
      }
      const view = apps.bind(descriptor.viewId);
      await view.view(undefined, descriptor);
      expect(view.canReadHistoryDocument).toBe(true);
      const pending = Promise.withResolvers<unknown>();
      request.mockReturnValueOnce(pending.promise);
      const read = view.readHistoryDocument({ mode: 'latest', offset: 0, revision: 2 });
      const requestSignal = request.mock.lastCall?.[2]?.signal;
      expect(request).toHaveBeenLastCalledWith(
        `${MCP_APP_HISTORY_DOCUMENT_METHOD_PREFIX}${descriptor.serverName}`,
        {
          sessionKey: 'agent:a:conversation',
          sessionId: 'native-incarnation',
          agentId: 'a',
          viewId: descriptor.viewId,
          mode: 'latest',
          offset: 0,
          revision: 2,
        },
        expect.objectContaining({ signal: expect.any(AbortSignal), timeoutMs: 30_000 }),
      );
      view.detach();
      expect(requestSignal?.aborted).toBe(true);
      pending.resolve({ offset: 0, blob: 'YWJj' });
      await expect(read).rejects.toThrow('superseded');
    },
  );

  it('does not expose a saved history document for a live view or a foreign descriptor', async () => {
    const { apps, request } = fixture();
    const descriptor = { ...original, serverName: 'fixture-documents' };
    const view = apps.bind(descriptor.viewId);
    request.mockResolvedValueOnce({ html: 'live', messageSupported: true });
    await view.view(undefined, descriptor);
    expect(view.canReadHistoryDocument).toBe(false);
    request.mockResolvedValueOnce({ html: 'history', messageSupported: false });
    await view.view(undefined, { ...descriptor, originSessionKey: 'agent:a:foreign' });
    expect(view.canReadHistoryDocument).toBe(false);
    await expect(view.readHistoryDocument({ mode: 'original' })).rejects.toThrow('unavailable');
    expect(request.mock.calls.map(([method]) => method)).toEqual([McpAppMethod.View, McpAppMethod.View]);
    view.detach();
  });

  it('aborts recovery and rejects its late result after the presentation closes', async () => {
    const { apps, request } = fixture();
    let finish!: (value: unknown) => void;
    request.mockRejectedValueOnce(expired()).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const view = apps.bind(original.viewId);
    const pending = view.view(undefined, original);
    const rejection = expect(pending).rejects.toThrow('superseded');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    const options = request.mock.calls[1][2];
    await view.close();
    expect(options?.signal?.aborted).toBe(true);
    finish({ viewId: 'mcp-app-fresh', payload: { html: 'late' } });
    await rejection;
  });

  it('aborts a recovery wait when the owning session is invalidated', async () => {
    const { apps, request } = fixture();
    let finish!: (value: unknown) => void;
    request.mockRejectedValueOnce(expired()).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const pending = apps.bind(original.viewId).view(undefined, original);
    const rejection = expect(pending).rejects.toThrow('superseded');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    const signal = request.mock.calls[1][2]?.signal;

    apps.invalidate();
    const aborted = signal?.aborted;
    finish({ viewId: 'mcp-app-fresh', payload: { html: 'late' } });

    await rejection;
    expect(aborted).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('cancels historical result waits locally and rejects their late response after close', async () => {
    const { apps, request } = fixture();
    const descriptor = {
      ...original,
      serverName: 'cohort-heatmap',
      toolName: 'get-cohort-data',
      uiResourceUri: 'ui://get-cohort-data/mcp-app.html',
    };
    request.mockRejectedValueOnce(expired()).mockResolvedValueOnce({
      viewId: 'mcp-app-history',
      payload: { html: 'history', messageSupported: false },
    });
    const view = apps.bind(original.viewId);
    await view.view(undefined, descriptor);
    let finish!: (value: unknown) => void;
    request.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const pending = view.readHistoricalTool('get-cohort-data', {});
    const rejected = expect(pending).rejects.toThrow('superseded');
    const options = request.mock.lastCall![2];
    await view.close();
    expect(options?.signal?.aborted).toBe(true);
    finish({ content: [] });
    await rejected;
  });
  it('transfers context cleanup to a replacement presentation on the same session epoch', async () => {
    const { apps, request } = fixture();
    const old = apps.bind('view');
    await old.view();
    apps.reportContext('view', 'Diagram', { updateId: 'selection' });
    old.detach();
    const next = apps.bind('view');
    await next.view();
    request.mockClear();
    await old.close();
    expect(request).not.toHaveBeenCalled();
    expect(apps.getContexts()).toHaveLength(1);
    apps.reportContext('view', 'Diagram', { updateId: 'replacement' });
    await next.close();
    expect(request).toHaveBeenCalledWith(
      McpAppMethod.RemoveModelContext,
      expect.objectContaining({ updateId: 'replacement' }),
      expect.anything(),
    );
  });
  it('never lets a detached old presentation clear the new selection after returning to the same session', async () => {
    const { apps, request } = fixture();
    const old = apps.bind('view');
    await old.view();
    apps.reportContext('view', 'Diagram', { updateId: 'old' });
    old.detach();
    apps.invalidate();
    await apps.bind('view').view();
    apps.reportContext('view', 'Diagram', { updateId: 'new' });
    request.mockClear();
    await old.close();
    expect(request).not.toHaveBeenCalled();
    expect(apps.getContexts()).toEqual([{ viewId: 'view', title: 'Diagram', updateId: 'new' }]);
  });

  it('preserves a newer context reported while an exact cleanup is in flight', async () => {
    const { apps, request } = fixture();
    const old = apps.bind('view');
    await old.view();
    apps.reportContext('view', 'Diagram', { updateId: 'old' });
    let finish!: (value: unknown) => void;
    request.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const closing = old.close();
    apps.reportContext('view', 'Diagram', { updateId: 'new' });
    finish({});
    await closing;
    expect(apps.getContexts()).toEqual([{ viewId: 'view', title: 'Diagram', updateId: 'new' }]);
    expect(request).toHaveBeenCalledWith(
      McpAppMethod.RemoveModelContext,
      expect.objectContaining({ updateId: 'old' }),
      expect.anything(),
    );
  });
  it('injects only the captured owner into native requests', async () => {
    const { apps, request } = fixture();
    const view = apps.bind('view');
    await view.view();
    await view.request(McpAppMethod.CallTool, {
      toolName: 'edit',
      sessionKey: 'other',
      agentId: 'other',
      viewId: 'other',
      requesterId: 'other',
      requestId: 'other',
      sessionId: 'other',
    });
    expect(request).toHaveBeenLastCalledWith(
      McpAppMethod.CallTool,
      {
        toolName: 'edit',
        sessionKey: 'agent:a:conversation',
        agentId: 'a',
        viewId: 'view',
      },
      expect.objectContaining({ timeoutMs: null }),
    );
  });

  it('aborts the local wait without inventing a native cancellation or retry', async () => {
    const { apps, request } = fixture();
    request.mockImplementation(
      async (_method, _params, options) =>
        new Promise((_resolve, reject) =>
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          }),
        ),
    );
    const controller = new AbortController();
    const operation = apps
      .bind('view')
      .request(McpAppMethod.CallTool, { toolName: 'edit' }, controller.signal);
    const rejected = expect(operation).rejects.toThrow('aborted');
    controller.abort();
    await rejected;
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('never revives a stale binding after switching away and back on the same socket', async () => {
    const { apps, request } = fixture();
    const old = apps.bind('view');
    apps.invalidate();
    await expect(old.request(McpAppMethod.CallTool)).rejects.toThrow('expired');
    expect(request).not.toHaveBeenCalled();
    await expect(apps.bind('view').request(McpAppMethod.ListTools)).resolves.toEqual({});
  });

  it('retires a pending launch locally without replaying its unknown native outcome', async () => {
    const { apps, request } = fixture();
    request.mockImplementation(
      async (_method, _params, options) =>
        new Promise((_resolve, reject) =>
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          }),
        ),
    );
    const operation = apps.launch({
      serverName: 'demo',
      toolName: 'show',
      entrypointType: 'global',
    });
    const rejected = expect(operation).rejects.toThrow('aborted');
    apps.invalidate();
    await rejected;
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('closes once and removes only the known native context update', async () => {
    const { apps, request } = fixture();
    const view = apps.bind('view');
    await view.view();
    apps.reportContext('view', 'Diagram', { updateId: 'selection-1' });
    await view.close();
    await view.close();
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      McpAppMethod.View,
      McpAppMethod.RemoveModelContext,
    ]);
    expect(request).toHaveBeenLastCalledWith(
      McpAppMethod.RemoveModelContext,
      {
        sessionKey: 'agent:a:conversation',
        agentId: 'a',
        viewId: 'view',
        updateId: 'selection-1',
      },
      expect.objectContaining({ timeoutMs: 10_000 }),
    );
    expect(apps.getContexts()).toEqual([]);
    await expect(view.request(McpAppMethod.CallTool)).rejects.toThrow('expired');
  });

  it('uses the acknowledged update ID to close while the context projection is pending', async () => {
    const { apps, request } = fixture();
    const view = apps.bind('view', 'Editor');
    await view.view();
    let rejectProjection!: (error: Error) => void;
    request.mockImplementation(async method => {
      if (method === McpAppMethod.UpdateModelContext)
        return { _meta: { 'openai/modelContext': { updateId: 'confirmed-native-update' } } };
      if (method === McpAppMethod.ModelContext)
        return new Promise((_resolve, reject) => { rejectProjection = reject; });
      return {};
    });

    await view.request(McpAppMethod.UpdateModelContext, {
      content: [{ type: 'text', text: 'Confirmed draft' }],
    });
    const projection = expect(view.request(McpAppMethod.ModelContext)).rejects.toThrow('unavailable');
    await view.close();
    rejectProjection(new Error('Projection unavailable'));
    await projection;

    expect(request).toHaveBeenLastCalledWith(
      McpAppMethod.RemoveModelContext,
      expect.objectContaining({ viewId: 'view', updateId: 'confirmed-native-update' }),
      expect.anything(),
    );
    expect(apps.getContexts()).toEqual([]);
  });

  it('keeps acknowledgements out of the projection and retires them on an authenticated clear read', async () => {
    const { apps, request } = fixture();
    const view = apps.bind('view', 'Editor');
    await view.view();
    let finishRead!: (value: unknown) => void;
    request.mockImplementationOnce(async () => new Promise(resolve => { finishRead = resolve; }));
    request.mockResolvedValueOnce({ _meta: { 'openai/modelContext': { updateId: 'new' } } });
    request.mockResolvedValueOnce({ state: null });

    const staleRead = expect(view.request(McpAppMethod.ModelContext)).rejects.toThrow('superseded');
    await view.request(McpAppMethod.UpdateModelContext, { structuredContent: { selection: 1 } });
    view.noteModelContextCleared('older');
    finishRead({ state: { updateId: 'older' } });
    await staleRead;
    expect(apps.getContexts()).toEqual([]);

    await view.request(McpAppMethod.ModelContext);
    await view.close();

    expect(apps.getContexts()).toEqual([]);
    expect(request.mock.calls.some(([method]) => method === McpAppMethod.RemoveModelContext)).toBe(false);
  });

  it('does not restore a context cleared before its write acknowledgement arrives', async () => {
    const { apps, request } = fixture();
    const view = apps.bind('view', 'Editor');
    await view.view();
    let acknowledge!: (value: unknown) => void;
    request.mockImplementationOnce(async () => new Promise(resolve => { acknowledge = resolve; }));

    const write = view.request(McpAppMethod.UpdateModelContext, { structuredContent: { selection: 1 } });
    view.noteModelContextCleared('cleared');
    acknowledge({ _meta: { 'openai/modelContext': { updateId: 'cleared' } } });
    await write;
    expect(apps.getContexts()).toEqual([]);
    await view.close();
  });

  it.each([
    { title: 'cleans the live receipt when an older acknowledgement arrives last', replacement: false, ids: ['older', 'live'] },
    { title: 'stops cleanup when a replacement has adopted the native view', replacement: true, ids: ['older'] },
  ])('$title', async ({ replacement, ids }) => {
    const { apps, request } = fixture();
    const view = apps.bind('view', 'Editor');
    await view.view();
    let acknowledgeFirst!: (value: unknown) => void;
    let rejectRemoval!: (error: Error) => void;
    request.mockImplementationOnce(async () => new Promise(resolve => { acknowledgeFirst = resolve; }));
    request.mockResolvedValueOnce({ _meta: { 'openai/modelContext': { updateId: 'live' } } });
    request.mockImplementationOnce(async () => new Promise((_resolve, reject) => { rejectRemoval = reject; }));

    const first = view.request(McpAppMethod.UpdateModelContext, { structuredContent: { selection: 0 } });
    await view.request(McpAppMethod.UpdateModelContext, { structuredContent: { selection: 1 } });
    acknowledgeFirst({ _meta: { 'openai/modelContext': { updateId: 'older' } } });
    await first;
    expect(apps.getContexts()).toEqual([]);
    const closed = view.close();
    if (replacement) await apps.bind('view', 'Replacement').view();
    rejectRemoval(Object.assign(
      new Error('MCP App context changed; refresh before removing it'),
      { gatewayCode: 'UNAVAILABLE' },
    ));
    await closed;
    expect(request.mock.calls.filter(([method]) => method === McpAppMethod.RemoveModelContext)
      .map(([, params]) => params?.updateId)).toEqual(ids);
  });

  it('removes context retained by a detached frame on session retirement', async () => {
    const { apps, request } = fixture();
    const view = apps.bind('view');
    await view.view();
    apps.reportContext('view', 'Diagram', { updateId: 'selection-1' });
    view.detach();
    apps.invalidate();
    expect(request).toHaveBeenLastCalledWith(
      McpAppMethod.RemoveModelContext,
      expect.objectContaining({ updateId: 'selection-1' }),
      expect.anything(),
    );
    expect(apps.getContexts()).toEqual([]);
  });

  it('never sends stale cleanup through a replacement socket generation', async () => {
    const { apps, client, request } = fixture();
    const view = apps.bind('view');
    await view.view();
    apps.reportContext('view', 'Diagram', { updateId: 'selection-1' });
    client.generation++;
    await view.close();
    expect(request).toHaveBeenCalledTimes(1);
    await expect(view.request(McpAppMethod.CallTool)).rejects.toThrow('expired');
  });

  it('rejects a late native response after local cancellation', async () => {
    const { apps, request } = fixture();
    let complete!: (value: unknown) => void;
    request.mockImplementation(
      () =>
        new Promise(resolve => {
          complete = resolve;
        }),
    );
    const view = apps.bind('view');
    const operation = view.request(McpAppMethod.CallTool);
    const rejected = expect(operation).rejects.toThrow('superseded');
    await view.close();
    complete({ result: 'already completed on server' });
    await rejected;
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('reports failed context cleanup without retrying or blocking a fresh native read', async () => {
    const { apps, request } = fixture();
    const view = apps.bind('view');
    await view.view();
    apps.reportContext('view', 'Diagram', { updateId: 'selection-1' });
    request.mockImplementation(async method => {
      if (method === McpAppMethod.RemoveModelContext) throw new Error('unavailable');
      return {};
    });
    await expect(view.close()).rejects.toThrow('unavailable');
    await expect(apps.bind('view').view()).resolves.toEqual({});
    expect(
      request.mock.calls.filter(([method]) => method === McpAppMethod.RemoveModelContext),
    ).toHaveLength(1);
  });
});
