import {
  type ListToolsRequest,
  type ListToolsResult,
  specTypeSchemas,
  type StandardSchemaV1Sync,
} from '@modelcontextprotocol/client';
import { AppBridge, type McpUiHostContext } from '@modelcontextprotocol/ext-apps/app-bridge';
import {
  MCP_APP_PREVIEW_RESOURCE,
  type McpAppResourcePreviewStageInput,
} from '@shared/plugins/mcpAppResourcePreview';
import {
  MCP_APP_HISTORY_DOCUMENT_CHUNK_BYTES,
  MCP_APP_HISTORY_DOCUMENT_MAX_BYTES,
  MCP_APP_OPEN_MANAGED_FILE,
  MCP_APP_OPENED_FILE_CHUNK_BYTES,
  MCP_APP_PREPARE_CONTEXT_META,
  MCP_APP_READ_HISTORY_DOCUMENT,
  MCP_APP_READ_OPENED_FILE,
  MCP_APP_SHARED_HEADER,
  McpAppEvent,
  McpAppMethod,
  type McpAppModelContext,
  mcpAppRecord,
  type McpAppViewPayload,
  readMcpAppHistoryDocumentRequest,
} from '@shared/plugins/mcpApps';
import { z } from 'zod';

import { McpAppOpenedFileReopenRequired, type McpAppSessionView } from '../../gateway/mcp-app/mcp-app-session';
import { readMcpAppResourcePreview } from './resource-preview';

const recordSchema = z.record(z.string(), z.unknown());
const historyDocumentSchema = z.union([
  z.object({
    status: z.literal('available'),
    document: z.object({
      id: z.string().min(1).max(256),
      kind: z.string().min(1).max(128),
      title: z.string().min(1).max(200),
      revision: z.number().int().positive(),
      updatedAt: z.string().min(1).max(64),
      dataBytes: z.number().int().positive().max(MCP_APP_HISTORY_DOCUMENT_MAX_BYTES),
    }),
  }),
  z.object({ status: z.enum(['changed', 'unavailable']) }),
]);
const historyDocumentChunkSchema = z.object({
  offset: z.number().int().nonnegative(),
  blob: z.base64().min(4).max((MCP_APP_HISTORY_DOCUMENT_CHUNK_BYTES / 3) * 4),
});
type AppRequestContext = Parameters<NonNullable<AppBridge['oncalltool']>>[1];
function result<T>(schema: StandardSchemaV1Sync<unknown, T>, value: unknown): T {
  const parsed = schema['~standard'].validate(value);
  if (parsed.issues) throw new Error('Invalid Gateway MCP result');
  return parsed.value;
}

export class McpAppHostBridge extends AppBridge {
  setMessages(handler: NonNullable<AppBridge['onmessage']>): void {
    Reflect.set(this, 'onmessage', handler);
  }

  setContextUpdates(handler: NonNullable<AppBridge['onupdatemodelcontext']>): void {
    Reflect.set(this, 'onupdatemodelcontext', handler);
  }

  setTools(
    handler: (
      params: ListToolsRequest['params'],
      extra: AppRequestContext,
    ) => Promise<ListToolsResult>,
  ): void {
    this.replaceRequestHandler('tools/list', (request, extra) => handler(request.params, extra));
  }

  setExtension(
    method:
      | 'openai/resources/write'
      | 'resources/subscribe'
      | 'resources/unsubscribe'
      | typeof MCP_APP_PREVIEW_RESOURCE
      | typeof MCP_APP_OPEN_MANAGED_FILE
      | typeof MCP_APP_READ_HISTORY_DOCUMENT
      | typeof MCP_APP_READ_OPENED_FILE
      | 'openai/files/open',
    handler: (
      params: Record<string, unknown>,
      extra: AppRequestContext,
    ) => Promise<Record<string, unknown>>,
  ): void {
    this.replaceRequestHandler(method, { params: recordSchema, result: recordSchema }, handler);
  }
}

export interface McpAppBridgeHost {
  session: McpAppSessionView;
  payload: McpAppViewPayload;
  hostContext: () => McpUiHostContext;
  canInteract: () => boolean;
  canReadHistory: () => boolean;
  canTeardown: () => boolean;
  canPrepareContext?: () => boolean;
  confirmDraft: (content: unknown[], target: 'active' | 'new', signal: AbortSignal) => Promise<boolean>;
  confirmFile: (path: string, signal: AbortSignal) => Promise<boolean>;
  openFile: (file: { path: string; name: string }) => Promise<boolean>;
  openedFile?: {
    name: string;
    byteLength: number;
    isCurrent: () => boolean;
    read: (offset: number, length: number, signal: AbortSignal) => Promise<Uint8Array>;
  };
  openManagedFile?: (
    relativePath: string,
    isCurrent: () => boolean,
    signal: AbortSignal,
  ) => Promise<boolean>;
  previewResource?: (
    input: McpAppResourcePreviewStageInput,
    isCurrent: () => boolean,
  ) => Promise<boolean>;
  contextChanged: (state: McpAppModelContext | null) => void;
  close: () => void;
}

export function createMcpAppBridge(host: McpAppBridgeHost): {
  bridge: McpAppHostBridge;
  dispose: () => void;
  flushResourceUpdates: () => void;
  resumeHistoryDocument: () => void;
  refreshContext: (clearedUpdateId?: string) => Promise<void>;
  prepareContext: (signal?: AbortSignal) => Promise<void>;
} {
  const { session, payload } = host;
  const interactive = payload.messageSupported === true;
  const openedFile = interactive ? host.openedFile : undefined;
  const historyDocument = !interactive && session.canReadHistoryDocument;
  const initialHostContext = host.hostContext();
  const initialContext = mcpAppRecord(initialHostContext['openai/modelContext']);
  let disposed = false;
  let context: McpAppModelContext | null =
    typeof initialContext?.updateId === 'string' ? (initialContext as McpAppModelContext) : null;
  let revision = 0;
  let preparingContext = false;
  type Subscription = { uri: string; updated: boolean };
  const subscriptions = new Map<string, Subscription>();
  const subscribing = new Set<Subscription>();
  const pendingResourceUpdates = new Set<string>();
  const canReadHistory = (signal: AbortSignal) =>
    !interactive && !disposed && !signal.aborted && session.isCurrent() && host.canReadHistory();
  let historyReads = 0;
  let historyTransfer: { revision: number; dataBytes: number } | undefined;
  let historyNeedsResume = false;
  const stopHistorySuspend = historyDocument ? session.onSuspend(() => {
    if (historyReads || historyTransfer) historyNeedsResume = true;
  }) : undefined;
  const request = (
    method: Parameters<McpAppSessionView['request']>[0],
    params: Record<string, unknown> = {},
    signal?: AbortSignal,
  ) => {
    if (preparingContext && method !== McpAppMethod.UpdateModelContext)
      throw new Error('Only model context updates are allowed during send preparation');
    if (
      disposed ||
      (!host.canInteract() &&
        !(
          preparingContext &&
          method === McpAppMethod.UpdateModelContext &&
          host.canPrepareContext?.()
        ))
    )
      throw new Error('MCP App is not interactive');
    return session.request(method, params, signal);
  };
  const fileRequest = (
    action: 'read' | 'write',
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) => {
    const canUseFile = () => !disposed && !preparingContext && host.canInteract();
    if (!canUseFile()) throw new Error('MCP App is not interactive');
    return session.fileResource(action, params, signal, canUseFile);
  };
  const bridge = new McpAppHostBridge(
    null,
    { name: 'Desktop MCP Apps Host', version: '1.0.0' },
    {
      openLinks: {},
      downloadFile: {},
      sandbox: { csp: payload.csp ?? {} },
      ...(interactive || session.canReadHistoricalTool ? { serverTools: {} } : {}),
      ...(interactive ? { serverResources: {} } : {}),
      ...(interactive
        ? {
            message: {
              text: {},
              ...(payload.richModelContextSupported
                ? { image: {}, resource: {}, resourceLink: {} }
                : {}),
            },
          }
        : {}),
      ...(payload.updateModelContextSupported
        ? {
            updateModelContext: {
              text: {},
              ...(payload.richModelContextSupported
                ? {
                    image: {},
                    resource: {},
                    resourceLink: {},
                    structuredContent: {},
                  }
                : {}),
            },
          }
        : {}),
      experimental: {
        [MCP_APP_SHARED_HEADER]: { version: 1 },
        ...(historyDocument ? { [MCP_APP_READ_HISTORY_DOCUMENT]: { version: 1 } } : {}),
        ...(openedFile ? {
          [MCP_APP_READ_OPENED_FILE]: {
            version: 1,
            name: openedFile.name,
            byteLength: openedFile.byteLength,
            maxChunkBytes: MCP_APP_OPENED_FILE_CHUNK_BYTES,
          },
        } : {}),
        ...(interactive && host.previewResource ? { [MCP_APP_PREVIEW_RESOURCE]: { version: 1 } } : {}),
        ...(interactive && host.openManagedFile ? { [MCP_APP_OPEN_MANAGED_FILE]: { version: 1 } } : {}),
        ...(payload.richModelContextSupported ? { 'openai/modelContext': {} } : {}),
        ...(interactive ? { 'openai/message': {} } : {}),
        ...(payload.fileResourcesSupported || payload.workspaceFile
          ? { 'openai/resource': {} }
          : {}),
        ...(payload.openFilesSupported ? { 'openai/files': {} } : {}),
      },
    },
    { hostContext: initialHostContext },
  );

  if (historyDocument) {
    bridge.setExtension(MCP_APP_READ_HISTORY_DOCUMENT, async (params, extra) => {
      const input = readMcpAppHistoryDocumentRequest(params);
      const signal = extra.mcpReq.signal;
      if (!input || !canReadHistory(signal)) {
        // The next request can reach the bridge between suspension and rebinding.
        if (input && !disposed && !signal.aborted && session.suspended) historyNeedsResume = true;
        throw new Error('Historical App document is unavailable');
      }
      const transfer = historyTransfer;
      historyReads++;
      try {
        const response = await session.readHistoryDocument(input, signal);
        if (!canReadHistory(signal)) throw new Error('Historical App document is unavailable');
        if (input.offset === undefined) {
          const metadata = historyDocumentSchema.parse(response);
          historyTransfer = metadata.status === 'available'
            ? { revision: metadata.document.revision, dataBytes: metadata.document.dataBytes }
            : undefined;
          return metadata;
        }
        const chunk = historyDocumentChunkSchema.parse(response);
        if (chunk.offset !== input.offset) throw new Error('Invalid historical App document chunk');
        if (transfer && historyTransfer === transfer && transfer.revision === input.revision &&
          chunk.offset + MCP_APP_HISTORY_DOCUMENT_CHUNK_BYTES >= transfer.dataBytes)
          historyTransfer = undefined;
        return chunk;
      } catch (error) {
        if (historyTransfer === transfer) historyTransfer = undefined;
        throw error;
      } finally {
        historyReads--;
      }
    });
  }

  bridge.oncalltool = async (params, extra) => {
    if (disposed) throw new Error('MCP App bridge is closed');
    if (session.canReadHistoricalTool) {
      const signal = extra.mcpReq.signal;
      if (!canReadHistory(signal)) throw new Error('MCP App is unavailable');
      const response = await session.readHistoricalTool(params.name, params.arguments, signal);
      if (!canReadHistory(signal)) throw new Error('MCP App is unavailable');
      return result(specTypeSchemas.CallToolResult, response);
    }
    return result(
      specTypeSchemas.CallToolResult,
      await request(
        McpAppMethod.CallTool,
        { toolName: params.name, arguments: params.arguments },
        extra.mcpReq.signal,
      ),
    );
  };
  bridge.setTools(async (params, extra) =>
    result(
      specTypeSchemas.ListToolsResult,
      await request(
        McpAppMethod.ListTools,
        params?.cursor !== undefined ? { cursor: params.cursor } : {},
        extra.mcpReq.signal,
      ),
    ),
  );
  bridge.onlistresources = async (params, extra) =>
    result(
      specTypeSchemas.ListResourcesResult,
      await request(
        McpAppMethod.ListResources,
        params?.cursor !== undefined ? { cursor: params.cursor } : {},
        extra.mcpReq.signal,
      ),
    );
  bridge.onlistresourcetemplates = async (params, extra) =>
    result(
      specTypeSchemas.ListResourceTemplatesResult,
      await request(
        McpAppMethod.ListResourceTemplates,
        params?.cursor !== undefined ? { cursor: params.cursor } : {},
        extra.mcpReq.signal,
      ),
    );
  bridge.onreadresource = async (params, extra) =>
    result(
      specTypeSchemas.ReadResourceResult,
      await (payload.workspaceFile?.uri === params.uri
        ? fileRequest('read', { uri: params.uri }, extra.mcpReq.signal)
        : request(
            McpAppMethod.ReadResource,
            {
              uri: params.uri,
              _meta: extra.mcpReq._meta ?? params._meta,
            },
            extra.mcpReq.signal,
          )),
    );

  const refreshContext = async (clearedUpdateId?: string) => {
    if (disposed || !session.isCurrent()) return;
    if (clearedUpdateId) session.noteModelContextCleared(clearedUpdateId);
    const current = ++revision;
    const next = clearedUpdateId && context?.updateId === clearedUpdateId
      ? null
      : (await session.request<{ state: McpAppModelContext | null }>(McpAppMethod.ModelContext))
          .state;
    if (disposed || current !== revision || !session.isCurrent()) return;
    context = next;
    bridge.setHostContext({ ...host.hostContext(), 'openai/modelContext': context });
    host.contextChanged(context);
  };
  if (interactive)
    bridge.setMessages(async (params, extra) => {
      const meta = mcpAppRecord(extra.mcpReq._meta);
      const message = mcpAppRecord(meta?.['openai/message']);
      if (
        preparingContext ||
        params.role !== 'user' ||
        !params.content.length ||
        (!payload.richModelContextSupported &&
          params.content.some(block => block.type !== 'text')) ||
        !host.canInteract() ||
        (message?.target !== undefined &&
          message.target !== 'active' &&
          message.target !== 'new') ||
        JSON.stringify(params.content).length > 8 * 1024 * 1024
      )
        return { isError: true };
      return (await host.confirmDraft(
        params.content,
        message?.target === 'new' ? 'new' : 'active',
        extra.mcpReq.signal,
      ))
        ? {}
        : { isError: true };
    });
  if (payload.updateModelContextSupported)
    bridge.setContextUpdates(async (params, extra) => {
      const response = recordSchema.parse(
        await request(McpAppMethod.UpdateModelContext, { ...params }, extra.mcpReq.signal),
      );
      // The Gateway has acknowledged the write. A separate projection read may fail.
      void refreshContext().catch(() => undefined);
      return response;
    });
  if (payload.fileResourcesSupported || payload.workspaceFile) {
    bridge.setExtension('openai/resources/write', async (params, extra) =>
      recordSchema.parse(
        await (payload.workspaceFile?.uri === params.uri
          ? fileRequest('write', params, extra.mcpReq.signal)
          : request(McpAppMethod.WriteResource, params, extra.mcpReq.signal)),
      ),
    );
  }
  if (payload.fileResourcesSupported) {
    bridge.setExtension('resources/subscribe', async (params, extra) => {
      const signal = extra.mcpReq.signal;
      const subscription = typeof params.uri === 'string' ? { uri: params.uri, updated: false } : undefined;
      if (subscription) subscribing.add(subscription);
      try {
        const response = recordSchema.parse(await request(McpAppMethod.SubscribeResource, params, signal));
        if (subscription && subscribing.has(subscription) && !signal.aborted && !disposed) {
          const { uri } = subscription;
          subscriptions.set(uri, subscription);
          if (subscription.updated) {
            // The SDK sends its response after the handler returns. Give the
            // App a chance to attach its subscription listener after that ACK.
            setTimeout(() => {
              if (!signal.aborted && subscriptions.get(uri) === subscription) queueResourceUpdate(uri);
            }, 0);
          }
        }
        return response;
      } finally {
        if (subscription) subscribing.delete(subscription);
      }
    });
    bridge.setExtension('resources/unsubscribe', async (params, extra) => {
      const uri = params.uri;
      const pending = [...subscribing].filter(subscription => subscription.uri === uri);
      const active = typeof uri === 'string' ? subscriptions.get(uri) : undefined;
      const response = recordSchema.parse(
        await request(McpAppMethod.UnsubscribeResource, params, extra.mcpReq.signal),
      );
      for (const subscription of pending) subscribing.delete(subscription);
      if (typeof uri === 'string') {
        const subscription = subscriptions.get(uri);
        if (subscription === active || (subscription && pending.includes(subscription))) {
          subscriptions.delete(uri);
          pendingResourceUpdates.delete(uri);
        }
      }
      return response;
    });
  }
  if (openedFile) {
    let readPending = false;
    bridge.setExtension(MCP_APP_READ_OPENED_FILE, async ({ offset, length }, extra) => {
      const signal = extra.mcpReq.signal;
      const isCurrent = () =>
        !disposed && !signal.aborted && session.isCurrent() && openedFile.isCurrent();
      if (
        readPending || !isCurrent() ||
        typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
        typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1 ||
        length > MCP_APP_OPENED_FILE_CHUNK_BYTES || offset > openedFile.byteLength - length
      ) throw new Error('Opened file range is unavailable');
      readPending = true;
      try {
        const bytes = await openedFile.read(offset, length, signal);
        if (!isCurrent() || bytes.byteLength !== length)
          throw new Error('Opened file range is unavailable');
        return { bytes };
      } catch (error) {
        if (isCurrent() && error instanceof McpAppOpenedFileReopenRequired)
          return { error: 'reopen_required' };
        throw error;
      } finally {
        readPending = false;
      }
    });
  }
  const previewResource = host.previewResource;
  if (interactive && previewResource) {
    let previewPending = false;
    bridge.setExtension(MCP_APP_PREVIEW_RESOURCE, async (params, extra) => {
      const signal = extra.mcpReq.signal;
      const isCurrent = () =>
        !disposed && !preparingContext && !signal.aborted && host.canInteract() && session.isCurrent();
      if (previewPending || !isCurrent()) return { isError: true };
      previewPending = true;
      try {
        const preview = await readMcpAppResourcePreview(
          params,
          uri => request(McpAppMethod.ReadResource, { uri }, signal),
          isCurrent,
        );
        return isCurrent() && await previewResource(preview, isCurrent) ? {} : { isError: true };
      } catch {
        return { isError: true };
      } finally {
        previewPending = false;
      }
    });
  }
  const openManagedFile = host.openManagedFile;
  if (interactive && openManagedFile) {
    bridge.setExtension(MCP_APP_OPEN_MANAGED_FILE, async (params, extra) => {
      const signal = extra.mcpReq.signal;
      const isCurrent = () =>
        !disposed && !preparingContext && !signal.aborted && host.canInteract() && session.isCurrent();
      if (typeof params.path !== 'string' || !isCurrent()) return { isError: true };
      try {
        return await openManagedFile(params.path, isCurrent, signal) ? {} : { isError: true };
      } catch {
        return { isError: true };
      }
    });
  }
  if (payload.openFilesSupported)
    bridge.setExtension('openai/files/open', async (params, extra) => {
      const path = typeof params.path === 'string' ? params.path.trim() : '';
      const signal = extra.mcpReq.signal;
      if (
        !path ||
        !host.canInteract() ||
        !(await host.confirmFile(path, signal)) ||
        signal.aborted ||
        !host.canInteract()
      )
        return { isError: true };
      const file = recordSchema.parse(
        await request(McpAppMethod.OpenFile, { ...params, path }, signal),
      );
      if (
        disposed ||
        !host.canInteract() ||
        signal.aborted ||
        typeof file.path !== 'string' ||
        typeof file.name !== 'string' ||
        !session.isCurrent()
      )
        return { isError: true };
      // Native returns a workspace-relative display path. The original absolute
      // path has just been authorized by Gateway and is unambiguous to desktop IPC.
      return (await host.openFile({ path, name: file.name })) ? {} : { isError: true };
    });
  bridge.onrequestteardown = () => {
    if (!disposed && host.canTeardown()) host.close();
  };
  const flushResourceUpdates = () => {
    if (
      !pendingResourceUpdates.size ||
      disposed ||
      preparingContext ||
      !session.isCurrent() ||
      !host.canInteract()
    )
      return;
    for (const uri of pendingResourceUpdates) {
      void bridge
        .notification({ method: 'notifications/resources/updated', params: { uri } })
        .catch(() => undefined);
    }
    pendingResourceUpdates.clear();
  };
  const queueResourceUpdate = (uri: string) => {
    if (disposed) return;
    if (!subscriptions.has(uri)) {
      for (const pending of subscribing)
        if (pending.uri === uri) pending.updated = true;
      return;
    }
    // Subscribers commonly read immediately. Keep one invalidation per
    // subscribed URI until the exact view can accept that read again.
    pendingResourceUpdates.add(uri);
    flushResourceUpdates();
  };
  const stop = session.subscribe(
    event => {
      if (disposed) return;
      const value = mcpAppRecord(event.payload);
      if (event.event === McpAppEvent.HostContextChanged) {
        void refreshContext(
          value?.modelContext === null && typeof value.updateId === 'string'
            ? value.updateId
            : undefined,
        ).catch(() => undefined);
      }
      if (event.event === McpAppEvent.ResourceUpdated && typeof value?.uri === 'string')
        queueResourceUpdate(value.uri);
    },
    payload.fileResourcesSupported ? queueResourceUpdate : undefined,
  );
  return {
    bridge,
    flushResourceUpdates,
    resumeHistoryDocument() {
      if (!historyNeedsResume || disposed || !session.isCurrent() || !host.canReadHistory() ||
        !payload.toolResult) return;
      historyNeedsResume = false;
      historyTransfer = undefined;
      // Deliver the same read-only receipt to the existing frame so it can
      // fetch a fresh revision. No original tool request is sent.
      void bridge.sendToolResult(payload.toolResult as never).catch(() => undefined);
    },
    refreshContext,
    async prepareContext(signal) {
      if (disposed || !session.isCurrent() || !(host.canPrepareContext?.() ?? host.canInteract()))
        throw new Error('MCP App context is unavailable');
      if (!payload.updateModelContextSupported || !bridge.getAppCapabilities()?.tools) return;
      const preparation = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        signal?.throwIfAborted();
        const page = await bridge.listTools(cursor ? { cursor } : {}, { signal });
        preparation.push(
          ...page.tools.filter(tool => tool._meta?.[MCP_APP_PREPARE_CONTEXT_META] === true),
        );
        cursor = page.nextCursor;
        if (cursor && (cursors.has(cursor) || cursors.size >= 16))
          throw new Error('Invalid App tool pagination');
        if (cursor) cursors.add(cursor);
      } while (cursor);
      if (
        preparation.length > 1 ||
        (preparation[0] && preparation[0].annotations?.readOnlyHint !== true)
      )
        throw new Error('Invalid App context preparation');
      if (!preparation.length) return;
      signal?.throwIfAborted();
      preparingContext = true;
      try {
        const result = await bridge.callTool({ name: preparation[0].name, arguments: {} }, { signal });
        if (result.isError || disposed || !session.isCurrent())
          throw new Error('Could not prepare App context');
      } finally {
        preparingContext = false;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      stopHistorySuspend?.();
      for (const uri of subscriptions.keys())
        void session.request(McpAppMethod.UnsubscribeResource, { uri }).catch(() => undefined);
      subscriptions.clear();
      subscribing.clear();
      pendingResourceUpdates.clear();
      void bridge.close();
    },
  };
}
