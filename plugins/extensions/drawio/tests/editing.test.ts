import { createHash } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { prepareTestSessionEntry } from '../../../../tests/plugins/host/prepareTestSessionEntry';

const sdk = vi.hoisted(() => ({ dispatch: vi.fn(), entry: vi.fn(), prepareEntry: vi.fn() }));
vi.mock('openclaw/plugin-sdk/gateway-method-runtime', () => ({
  dispatchGatewayMethod: sdk.dispatch,
}));
vi.mock('openclaw/plugin-sdk/session-binding-runtime', () => ({
  captureSessionEntryCurrentCheckAsync: sdk.prepareEntry,
}));
vi.mock('openclaw/plugin-sdk/session-key-runtime', () => ({ isIncognitoSessionKey: () => false }));

import {
  DRAWIO_CANVAS_METHOD, DRAWIO_EDIT_TOOL, DRAWIO_SEND_METHOD, DRAWIO_SEND_NOT_ISSUED,
} from '../contracts';
import { getDiagramEditingState, registerDiagramEditing } from '../editing';

const scope = { sessionKey: 'agent:main:canvas', sessionId: 'physical', agentId: 'main' };
const xml = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
const snapshot = { diagramId: 'diagram-one', xml, title: 'Current', contentStamp: 'base' };
const admitted = {
  serverName: 'drawio',
  toolName: 'open_editor',
  uiResourceUri: 'ui://drawio/editor',
  originSessionKey: scope.sessionKey,
};
type Handler = (request: Record<string, unknown>) => Promise<void>;
let handlers: Map<string, Handler>;
let factory: { create: (context: Record<string, unknown>) => any };
let service: { start: (ctx: unknown) => void; stop: () => void };
let live: boolean;
let emitted: ReturnType<typeof vi.fn>;
let connections: Map<string, AbortController>;
let observeLifecycle: (event: Record<string, unknown>) => void;
const blobStore = { registerIfAbsent: vi.fn(), lookup: vi.fn() };
async function request(
  method: string,
  params: Record<string, unknown>,
  connectionId = 'connection',
  signal?: AbortSignal,
) {
  const respond = vi.fn();
  if (!connections.has(connectionId)) connections.set(connectionId, new AbortController());
  await handlers.get(method)!({
    params,
    respond,
    signal,
    client: { connId: connectionId, connectionSignal: connections.get(connectionId)!.signal },
    hasCurrentClientAuthority: () => live,
  });
  const call = respond.mock.calls[0];
  if (call[0] !== true)
    throw Object.assign(new Error(call[2]?.message ?? 'RPC failed'), { details: call[2]?.details });
  return call[1];
}
const admit = (override: Record<string, unknown> = {}, signal?: AbortSignal) =>
  request(DRAWIO_CANVAS_METHOD, {
    ...scope,
    viewId: 'mcp-app-original',
    action: 'admit',
    source: admitted,
    diagramId: snapshot.diagramId,
    ...override,
  }, undefined, signal);
const prepareOnly = (override: Record<string, unknown> = {}, connectionId?: string) =>
  request(
    DRAWIO_CANVAS_METHOD,
    {
      ...scope,
      viewId: 'mcp-app-original',
      action: 'prepare',
      source: admitted,
      snapshot,
      ...override,
    },
    connectionId,
  );
const prepare = async (override: Record<string, unknown> = {}) => {
  await admit({ ...override, action: 'admit' });
  return prepareOnly(override);
};
beforeEach(() => {
  live = true;
  handlers = new Map();
  emitted = vi.fn();
  connections = new Map();
  blobStore.registerIfAbsent.mockResolvedValue(true);
  sdk.entry.mockReturnValue({ sessionId: scope.sessionId, lifecycleRevision: 'generation' });
  sdk.prepareEntry.mockImplementation(async () => {
    const prepared = prepareTestSessionEntry(sdk.entry);
    return { ...prepared, release: vi.fn(prepared.release) };
  });
  sdk.dispatch.mockImplementation(async (method, params) => {
    if (method === 'chat.history') return { ok: true, payload: { ...scope } };
    if (method === 'mcp.app.view')
      return { ok: true, payload: { toolResult: { structuredContent: snapshot } } };
    if (method === 'mcp.app.readResource')
      return {
        ok: true,
        payload: {
          contents: [
            {
              uri: params.uri,
              text: JSON.stringify({ diagramId: snapshot.diagramId, toolName: 'open_editor' }),
            },
          ],
        },
      };
    if (method === 'chat.send') return { ok: true, payload: { runId: params.idempotencyKey } };
    throw new Error('Unexpected SDK method');
  });
  registerDiagramEditing({
    source: '/plugin/index.cjs',
    runtime: {
      config: { current: () => ({ mcp: { apps: { enabled: true } } }) },
      events: {
        onAgentEvent(listener: typeof observeLifecycle) {
          observeLifecycle = listener;
          return () => {};
        },
      },
      state: { openBlobStore: () => blobStore },
    },
    registerService: (value: typeof service) => {
      service = value;
    },
    registerGatewayMethod: (name: string, handler: Handler) => handlers.set(name, handler),
    registerTool: (value: typeof factory) => {
      factory = value;
    },
  } as never);
  service.start({ gatewayEvents: { emit: emitted } });
});
afterEach(() => {
  service.stop();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('authenticated draw.io editing adapter', () => {
  it.each(['service restart', 'request cancellation'])(
    'rejects the old request before the first SDK dispatch after %s',
    async event => {
      const controller = new AbortController();
      const pending = admit({}, controller.signal);
      if (event === 'service restart') {
        service.stop();
        service.start({ gatewayEvents: { emit: emitted } });
      } else {
        controller.abort();
      }

      await expect(pending).rejects.toThrow('Diagram operation unavailable');
      expect(sdk.dispatch).not.toHaveBeenCalled();
      await expect(admit()).resolves.toEqual({ admitted: true });
    },
  );

  it('marks only pre-dispatch send rejection as proof that no native request was issued', async () => {
    await expect(request(DRAWIO_SEND_METHOD, {
      ...scope, send: { ...scope, idempotencyKey: 'invalid' }, canvases: [],
    })).rejects.toMatchObject({ details: { code: DRAWIO_SEND_NOT_ISSUED } });
    expect(sdk.dispatch.mock.calls.some(([method]) => method === 'chat.send')).toBe(false);
    const { token } = await prepare();
    const dispatch = sdk.dispatch.getMockImplementation()!;
    sdk.dispatch.mockImplementation(async (method, params) => {
      if (method === 'chat.send') throw new Error('lost native response');
      return dispatch(method, params);
    });
    await expect(request(DRAWIO_SEND_METHOD, {
      ...scope,
      send: { ...scope, idempotencyKey: 'unknown' },
      canvases: [{ token, viewId: 'mcp-app-original', selected: true }],
    })).rejects.not.toMatchObject({ details: { code: DRAWIO_SEND_NOT_ISSUED } });
  });

  const refreshing = {
    ok: false,
    error: {
      code: 'UNAVAILABLE',
      message: 'Session access is refreshing; retry the operation shortly.',
    },
  };
  it.each(['mcp.app.view', 'mcp.app.readResource'])(
    'waits only for explicit native access refresh during read-only %s preparation',
    async method => {
      vi.useFakeTimers();
      const normal = sdk.dispatch.getMockImplementation()!;
      let attempts = 0;
      sdk.dispatch.mockImplementation((name, params) =>
        name === method && ++attempts <= 2 ? Promise.resolve(refreshing) : normal(name, params),
      );
      const preparation = prepare();
      await vi.runAllTimersAsync();
      await expect(preparation).resolves.toHaveProperty('token');
      expect(attempts).toBe(3);
      expect(sdk.dispatch.mock.calls.some(([name]) => name === 'chat.send')).toBe(false);
      vi.useRealTimers();
    },
  );
  it('bounds native refresh reads and rejects permanent errors immediately', async () => {
    vi.useFakeTimers();
    const normal = sdk.dispatch.getMockImplementation()!;
    sdk.dispatch.mockImplementation((name, params) =>
      name === 'mcp.app.readResource' ? Promise.resolve(refreshing) : normal(name, params),
    );
    const pending = expect(prepare()).rejects.toThrow();
    await vi.runAllTimersAsync();
    await pending;
    expect(
      sdk.dispatch.mock.calls.filter(([name]) => name === 'mcp.app.readResource'),
    ).toHaveLength(5);
    for (const error of [
      { code: 'UNAVAILABLE', message: 'Runtime disposed' },
      { code: 'FORBIDDEN', message: refreshing.error.message },
    ]) {
      sdk.dispatch.mockClear();
      sdk.dispatch.mockImplementation((name, params) =>
        name === 'mcp.app.readResource'
          ? Promise.resolve({ ok: false, error })
          : normal(name, params),
      );
      await expect(prepare()).rejects.toThrow();
      expect(
        sdk.dispatch.mock.calls.filter(([name]) => name === 'mcp.app.readResource'),
      ).toHaveLength(1);
    }
    vi.useRealTimers();
  });
  it.each(['cleanup', 'disconnect'])(
    'does not re-read or bind after %s during a waiting preparation',
    async mode => {
      vi.useFakeTimers();
      const normal = sdk.dispatch.getMockImplementation()!;
      sdk.dispatch.mockImplementation((name, params) =>
        name === 'mcp.app.readResource' ? Promise.resolve(refreshing) : normal(name, params),
      );
      const pending = expect(prepare()).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(0);
      if (mode === 'disconnect') live = false;
      else
        await request(DRAWIO_CANVAS_METHOD, {
          ...scope,
          viewId: 'mcp-app-original',
          action: 'detach',
          token: '',
        });
      await vi.runAllTimersAsync();
      await pending;
      expect(
        sdk.dispatch.mock.calls.filter(([name]) => name === 'mcp.app.readResource'),
      ).toHaveLength(1);
      vi.useRealTimers();
    },
  );

  it('checks native view, same-runtime mint, incarnation and fixed desktop admission', async () => {
    expect((await prepare()).token).toBeTypeOf('string');
    expect(sdk.dispatch).toHaveBeenCalledWith(
      'mcp.app.readResource',
      expect.objectContaining({ viewId: 'mcp-app-original', uri: 'diagram://origin/diagram-one' }),
    );
    await expect(prepare({ source: { ...admitted, serverName: 'other' } })).rejects.toThrow();
    await expect(
      prepareOnly({ source: { ...admitted, toolName: 'create_diagram' } }),
    ).rejects.toThrow();
    await expect(prepare({ sessionId: 'rotated' })).rejects.toThrow();
    await request(DRAWIO_CANVAS_METHOD, {
      ...scope,
      viewId: 'mcp-app-original',
      action: 'detach',
      token: '',
      forgetSource: true,
    });
    sdk.dispatch.mockImplementation(async method =>
      method === 'chat.history'
        ? { ok: true, payload: { ...scope } }
        : {
            ok: true,
            payload: { toolResult: { structuredContent: { diagramId: 'diagram-foreign' } } },
          },
    );
    await expect(prepare()).rejects.toThrow();
  });

  it('requires separate provenance admission before preparing a writable canvas', async () => {
    await expect(prepareOnly()).rejects.toThrow();
    expect(await admit()).toEqual({ admitted: true });
    expect(getDiagramEditingState().canvases).toBeDefined();
    expect((await prepareOnly()).token).toBeTypeOf('string');
  });

  it('admits an authenticated recovery without reinstating its original MCP tools', async () => {
    getDiagramEditingState().recovered.set('mcp-app-original', {
      diagramId: snapshot.diagramId,
      source: {
        ...scope,
        kind: 'native-history-recovery',
        diagramId: snapshot.diagramId,
        serverName: 'drawio',
        toolName: 'create_diagram',
        uiResourceUri: 'ui://drawio/editor',
        originViewId: 'mcp-app-historical',
      },
    });
    const source = { ...admitted, toolName: 'create_diagram' };
    await expect(prepare({ source })).resolves.toHaveProperty('token');
    expect(sdk.dispatch.mock.calls.some(([method]) => method === 'mcp.app.readResource')).toBe(
      false,
    );
  });

  it('keeps admitted provenance after a model change and exports fresh content without old native grants', async () => {
    await admit();
    const normal = sdk.dispatch.getMockImplementation()!;
    sdk.dispatch.mockClear();
    sdk.dispatch.mockImplementation((name, params) =>
      name.startsWith('mcp.app.')
        ? Promise.resolve({
            ok: false,
            error: { code: 'UNAVAILABLE', message: 'runtime selection changed' },
          })
        : normal(name, params),
    );
    const edited = {
      ...snapshot,
      xml: xml.replace('id="1"', 'value="Manual edit" id="1"'),
      contentStamp: 'fresh',
    };
    const { token } = await prepareOnly({ snapshot: edited });
    expect(sdk.dispatch.mock.calls.some(([name]) => name.startsWith('mcp.app.'))).toBe(false);
    await request(DRAWIO_SEND_METHOD, {
      ...scope,
      send: { ...scope, idempotencyKey: 'changed-model', message: 'Edit the same diagram' },
      canvases: [{ token, viewId: 'mcp-app-original', selected: true }],
    });
    const tool = factory.create({ ...scope, assertInvocationCurrent: vi.fn() });
    tool.prepareBeforeToolCallParams(
      {},
      {
        toolCallId: 'read-new-model',
        hookContext: { ...scope, runId: 'changed-model' },
      },
    );
    expect(
      JSON.parse((await tool.execute('read-new-model', { action: 'read' })).content[0].text),
    ).toEqual(edited);
  });

  it('retains provenance across ordinary suspension but forgets it on explicit editor disposal', async () => {
    const first = await prepare();
    await request(DRAWIO_CANVAS_METHOD, {
      ...scope,
      viewId: 'mcp-app-original',
      action: 'detach',
      token: '',
    });
    const next = await prepareOnly({ retire: true });
    expect(next.token).not.toBe(first.token);
    await request(DRAWIO_CANVAS_METHOD, {
      ...scope,
      viewId: 'mcp-app-original',
      action: 'detach',
      token: '',
      forgetSource: true,
    });
    await expect(prepareOnly()).rejects.toThrow();
  });

  it.each(['connection', 'lifecycle', 'service', 'diagram', 'view'])(
    'refuses stale or mismatched %s provenance',
    async kind => {
      await admit();
      if (kind === 'connection') connections.get('connection')!.abort();
      if (kind === 'lifecycle')
        sdk.entry.mockReturnValue({ sessionId: scope.sessionId, lifecycleRevision: 'replaced' });
      if (kind === 'service') {
        service.stop();
        service.start({ gatewayEvents: { emit: emitted } });
      }
      await expect(
        prepareOnly({
          ...(kind === 'diagram' ? { snapshot: { ...snapshot, diagramId: 'diagram-other' } } : {}),
          ...(kind === 'view' ? { viewId: 'mcp-app-other' } : {}),
        }),
      ).rejects.toThrow();
      if (kind === 'connection')
        await expect(prepareOnly({}, 'foreign-connection')).rejects.toThrow();
    },
  );

  it('freezes one exact native send and admits read/update only through trusted tool preparation', async () => {
    const { token } = await prepare();
    const send = { ...scope, idempotencyKey: 'run', message: 'Edit current diagram' };
    expect(sdk.prepareEntry).toHaveBeenCalledTimes(1);
    await request(DRAWIO_SEND_METHOD, {
      ...scope,
      send,
      canvases: [{ token, viewId: 'mcp-app-original', selected: true }],
    });
    expect(sdk.dispatch).toHaveBeenCalledWith('chat.send', send);
    const sendProof = await sdk.prepareEntry.mock.results[1].value;
    observeLifecycle({ ...scope, runId: 'run', stream: 'lifecycle', data: { phase: 'end' } });
    expect(sendProof.release).not.toHaveBeenCalled();
    const guard = vi.fn();
    const tool = factory.create({ ...scope, assertInvocationCurrent: guard });
    await expect(tool.execute('unprepared', { action: 'read', runId: 'run' })).rejects.toThrow(
      'identity unavailable',
    );
    const metadata = (call: string, runId = 'run') => ({
      toolCallId: call,
      hookContext: { ...scope, runId },
    });
    tool.prepareBeforeToolCallParams({}, metadata('read'));
    const current = await tool.execute('read', { action: 'read' });
    expect(JSON.parse(current.content[0].text)).toEqual(snapshot);
    tool.prepareBeforeToolCallParams({}, metadata('update'));
    const updating = tool.execute('update', {
      action: 'update',
      diagramId: 'diagram-one',
      baseContentStamp: 'base',
      xml,
      title: 'Updated',
    });
    expect(emitted).toHaveBeenCalledWith(
      'canvas-changed',
      { viewId: 'mcp-app-original' },
      { scope: 'operator.admin' },
    );
    const { operation } = await request(DRAWIO_CANVAS_METHOD, {
      ...scope,
      viewId: 'mcp-app-original',
      token,
      action: 'next',
    });
    await expect(
      request(
        DRAWIO_CANVAS_METHOD,
        {
          ...scope,
          viewId: 'mcp-app-original',
          token,
          action: 'ack',
          operationId: operation.operationId,
          result: { status: 'applied', snapshot: { ...snapshot, contentStamp: 'applied' } },
        },
        'foreign-connection',
      ),
    ).rejects.toThrow();
    await request(DRAWIO_CANVAS_METHOD, {
      ...scope,
      viewId: 'mcp-app-original',
      token,
      action: 'ack',
      operationId: operation.operationId,
      result: { status: 'applied', snapshot: { ...snapshot, contentStamp: 'applied' } },
    });
    expect((await updating).details.diagramUpdate).toMatchObject({
      status: 'applied',
      runId: 'run',
      toolCallId: 'update',
    });
    expect(sdk.prepareEntry).toHaveBeenCalledTimes(2);
    expect(sdk.dispatch.mock.calls.filter(([method]) => method === 'chat.history')).toHaveLength(2);
    observeLifecycle({
      ...scope, runId: 'run', stream: 'lifecycle', data: { phase: 'end', executionSettled: true },
    });
    expect(sendProof.release).toHaveBeenCalledOnce();
    await expect(prepareOnly({ token })).resolves.toEqual({ token });
    expect(
      (
        await request(DRAWIO_CANVAS_METHOD, {
          ...scope,
          viewId: 'mcp-app-original',
          token,
          action: 'next',
        })
      ).operation,
    ).toBeNull();
    await expect(
      request(DRAWIO_SEND_METHOD, {
        ...scope,
        send,
        canvases: [{ token, viewId: 'mcp-app-original', selected: true }],
      }),
    ).rejects.toThrow();
  });

  it.each([true, false])('applies a regenerated candidate with snapshot storage available=%s', async stored => {
    const { token } = await prepare();
    const send = (runId: string) => request(DRAWIO_SEND_METHOD, {
      ...scope,
      send: { ...scope, idempotencyKey: runId, message: 'Edit the current diagram' },
      canvases: [{ token, viewId: 'mcp-app-original', selected: true }],
    });
    const metadata = (runId: string, toolCallId: string) => ({
      toolCallId,
      hookContext: { ...scope, runId },
    });
    await send('previous-run');
    const previousTool = factory.create({ ...scope, assertInvocationCurrent: () => {} });
    previousTool.prepareBeforeToolCallParams({}, metadata('previous-run', 'previous-read'));
    const previous = JSON.parse(
      (await previousTool.execute('previous-read', { action: 'read' })).content[0].text,
    );
    const manualCell = '<mxCell id="manual-node" value="Keep this" parent="1"/>';
    const fresh = {
      ...snapshot,
      xml: xml.replace('</root>', `${manualCell}</root>`),
      contentStamp: 'fresh-preparation',
    };
    await prepareOnly({ snapshot: fresh, token });
    await send('current-run');
    const tool = factory.create({ ...scope, assertInvocationCurrent: () => {} });
    const staleXml = previous.xml.replace('</root>', '<mxCell id="stale-ai" parent="1"/></root>');
    tool.prepareBeforeToolCallParams({}, metadata('current-run', 'stale-update'));

    await expect(tool.execute('stale-update', {
      action: 'update',
      diagramId: previous.diagramId,
      baseContentStamp: previous.contentStamp,
      xml: staleXml,
      title: 'Stale candidate',
    })).rejects.toThrow('no update was dispatched');
    expect(emitted).not.toHaveBeenCalled();
    const canvas = { ...scope, viewId: 'mcp-app-original', token };
    expect((await request(DRAWIO_CANVAS_METHOD, { ...canvas, action: 'next' })).operation).toBeNull();

    tool.prepareBeforeToolCallParams({}, metadata('current-run', 'current-read'));
    const current = JSON.parse(
      (await tool.execute('current-read', { action: 'read' })).content[0].text,
    );
    expect(current).toEqual(fresh);
    const regeneratedXml = current.xml.replace(
      '</root>', '<mxCell id="current-ai" parent="1"/></root>',
    );
    tool.prepareBeforeToolCallParams({}, metadata('current-run', 'regenerated-update'));
    const updating = tool.execute('regenerated-update', {
      action: 'update',
      diagramId: current.diagramId,
      baseContentStamp: current.contentStamp,
      xml: regeneratedXml,
      title: 'Regenerated candidate',
    });
    expect(emitted).toHaveBeenCalledTimes(1);
    const { operation } = await request(DRAWIO_CANVAS_METHOD, { ...canvas, action: 'next' });
    expect(operation).toMatchObject({
      baseContentStamp: current.contentStamp,
      xml: regeneratedXml,
    });
    expect(operation.xml).not.toBe(staleXml);
    expect(operation.xml).toContain(manualCell);
    const padding = '"'.repeat(1024 * 1024 - Buffer.byteLength(regeneratedXml) - 7);
    const exportedXml = regeneratedXml.replace('</root>', `<!--${padding}--></root>`);
    if (!stored) blobStore.registerIfAbsent.mockRejectedValueOnce(new Error('Blob worker unavailable'));
    await request(DRAWIO_CANVAS_METHOD, {
      ...canvas,
      action: 'ack',
      operationId: operation.operationId,
      result: {
        status: 'applied',
        snapshot: { ...fresh, xml: exportedXml, contentStamp: 'confirmed' },
      },
    });
    const result = await updating;
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      status: 'applied',
      runId: 'current-run',
      toolCallId: 'regenerated-update',
      operationId: operation.operationId,
    });
    expect(result.details).toEqual({
      diagramUpdateInputSha256: createHash('sha256').update(regeneratedXml).digest('hex'),
      ...(stored ? { diagramUpdateSnapshotSha256: createHash('sha256').update(exportedXml).digest('hex') } : {}),
    });
    expect(blobStore.registerIfAbsent).toHaveBeenCalledTimes(1);
    const [, bytes] = blobStore.registerIfAbsent.mock.calls[0];
    expect(bytes.byteLength).toBe(1024 * 1024);
    expect(bytes.toString() === exportedXml).toBe(true);
  });

  it('does not authorize a guessed run or retained invocation after source invalidation', async () => {
    const tool = factory.create({
      ...scope,
      assertInvocationCurrent: () => {
        if (!live) throw new Error('expired');
      },
    });
    expect(() =>
      tool.prepareBeforeToolCallParams({}, { toolCallId: 'call', hookContext: { ...scope } }),
    ).toThrow();
    tool.prepareBeforeToolCallParams(
      {},
      { toolCallId: 'call', hookContext: { ...scope, runId: 'guessed' } },
    );
    await expect(tool.execute('call', { action: 'read' })).rejects.toThrow('No prepared diagram');
    live = false;
    expect(() =>
      tool.prepareBeforeToolCallParams(
        {},
        { toolCallId: 'later', hookContext: { ...scope, runId: 'guessed' } },
      ),
    ).toThrow('expired');
    expect(getDiagramEditingState().canvases).toBeDefined();
    expect(tool.name).toBe(DRAWIO_EDIT_TOOL);
  });
});
