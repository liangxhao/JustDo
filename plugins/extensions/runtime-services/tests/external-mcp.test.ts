import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExternalMcpOpenRequest } from '../contracts/external-mcp';
import { ExternalMcpRegistry, type NativeEntry } from '../external-mcp/registry';
import type { ExternalMcpConnection } from '../external-mcp/transport';
import { parseOpenRequest } from '../external-mcp/validation';

const directories: string[] = [];
const registries: ExternalMcpRegistry[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.allSettled(registries.splice(0).map(registry => registry.closeSession()));
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'external-mcp-'));
  directories.push(directory);
  const cwd = fs.realpathSync(directory);
  const entries = new Map<string, NativeEntry>();
  const handles: ExternalMcpConnection[] = [];
  const connect = vi.fn(async server => {
    const handle: ExternalMcpConnection = {
      tools: [
        {
          name: 'echo',
          description: 'Fixture tool',
          inputSchema: {
            type: 'object',
            properties: { value: { $ref: '#/$defs/value' } },
            $defs: { value: { type: 'string' } },
            required: ['value'],
            additionalProperties: false,
          },
        },
      ],
      invoke: vi.fn(async (_name, args) => ({
        content: [{ type: 'text', text: `${server.args[0]}:${args.value}` }],
        structuredContent: { server: server.args[0], args },
      })),
      close: vi.fn(async () => {}),
    };
    handles.push(handle);
    return handle;
  });
  const getEntry = vi.fn(async key => entries.get(key));
  const registry = new ExternalMcpRegistry({ getEntry, loadConnect: async () => connect });
  registries.push(registry);
  const request = (suffix = 'one'): ExternalMcpOpenRequest => {
    const sessionKey = `agent:main:external-${suffix}`;
    entries.set(sessionKey, {
      sessionId: `native-${suffix}`,
      sessionRoot: cwd,
      permissionMode: 'workspace',
      lifecycleRevision: `revision-${suffix}`,
    });
    return {
      leaseId: `lease-${suffix}`,
      sessionKey,
      sessionId: `native-${suffix}`,
      cwd,
      servers: [{ name: 'fixture', command: 'fixture.exe', args: [suffix], env: [] }],
    };
  };
  return { registry, entries, getEntry, connect, request, handles, cwd };
}

const call = { action: 'call', server: 'fixture', tool: 'echo', arguments: { value: 'hello' } };
const contextFor = (request: ExternalMcpOpenRequest, id = 'call-one') => ({
  sessionKey: request.sessionKey,
  sessionId: request.sessionId,
  runId: 'native-run',
  toolCallId: id,
  assertInvocationCurrent: vi.fn(),
});

describe('session-scoped external MCP', () => {
  it.each(['server', 'tool'] as const)(
    'validates independent schemas with a shared $id for each %s',
    async scope => {
      const f = fixture();
      const request = f.request();
      if (scope === 'server') request.servers.push({ ...request.servers[0], name: 'numbers' });
      const schema = (type: 'string' | 'number') => ({
        $id: 'urn:external-mcp:shared-input',
        type: 'object',
        properties: { value: { $ref: '#/$defs/value' } },
        $defs: { value: { type } },
        required: ['value'],
        additionalProperties: false,
      });
      const connect = f.connect.getMockImplementation()!;
      f.connect.mockImplementation(async server => {
        const connection = await connect(server);
        const tool = connection.tools[0];
        connection.tools =
          scope === 'tool'
            ? [
                { ...tool, inputSchema: schema('string') },
                { ...tool, name: 'number', inputSchema: schema('number') },
              ]
            : [{ ...tool, inputSchema: schema(server.name === 'numbers' ? 'number' : 'string') }];
        return connection;
      });
      await f.registry.open(request);
      const context = contextFor(request);
      const target = {
        action: 'call',
        server: scope === 'server' ? 'numbers' : 'fixture',
        tool: scope === 'tool' ? 'number' : 'echo',
      };
      await expect(
        f.registry.approval(context, { ...target, arguments: { value: 'wrong type' } }),
      ).rejects.toThrow('arguments');
      const input = { ...target, arguments: { value: 42 } };
      (await f.registry.approval(context, input))!.onResolution('allow-once');
      const result = await f.registry.execute(context, context.toolCallId, input);
      expect(result.details.structuredContent).toMatchObject({ args: { value: 42 } });
    },
  );

  it('keeps catalogs, arguments and results isolated between sessions with identical tool names', async () => {
    const f = fixture();
    const one = f.request('one');
    const two = f.request('two');
    await f.registry.open(one);
    await f.registry.open(two);
    for (const request of [one, two]) {
      const context = contextFor(request);
      const catalog = await f.registry.execute(context, 'catalog', { action: 'list' });
      expect(catalog.details.tools[0].inputSchema.$defs).toEqual({ value: { type: 'string' } });
      const approval = (await f.registry.approval(context, call))!;
      approval.onResolution('allow-once');
      const result = await f.registry.execute(context, context.toolCallId, call);
      expect(result.details.structuredContent).toEqual({
        server: request.servers[0].args[0],
        args: { value: 'hello' },
      });
    }
    expect(f.connect).toHaveBeenCalledTimes(2);
  });

  it('requires a one-use approval bound to exact native identity and input', async () => {
    const f = fixture();
    const request = f.request();
    await f.registry.open(request);
    const context = contextFor(request);
    await expect(f.registry.execute(context, context.toolCallId, call)).rejects.toThrow('approval');
    const approval = (await f.registry.approval(context, call))!;
    approval.onResolution('allow-once');
    await expect(
      f.registry.execute(context, context.toolCallId, {
        ...call,
        arguments: { value: 'changed' },
      }),
    ).rejects.toThrow('approval');
    expect(f.handles[0].invoke).not.toHaveBeenCalled();
    (await f.registry.approval(context, call))!.onResolution('allow-once');
    await f.registry.execute(context, context.toolCallId, call);
    await expect(f.registry.execute(context, context.toolCallId, call)).rejects.toThrow('approval');
    expect(f.handles[0].invoke).toHaveBeenCalledTimes(1);
  });

  it('consumes approval when an invocation is cancelled during its native check', async () => {
    const f = fixture();
    const request = f.request();
    await f.registry.open(request);
    const context = contextFor(request);
    (await f.registry.approval(context, call))!.onResolution('allow-once');
    const read = Promise.withResolvers<NativeEntry | undefined>();
    f.getEntry.mockImplementationOnce(() => read.promise);
    const cancelled = new AbortController();
    const rejected = expect(f.registry.execute(context, context.toolCallId, call, cancelled.signal))
      .rejects.toThrow('cancelled locally');

    cancelled.abort(new Error('cancelled locally'));
    await rejected;
    read.resolve(f.entries.get(request.sessionKey));

    await expect(f.registry.execute(context, context.toolCallId, call)).rejects.toThrow('approval');
    expect(f.handles[0].invoke).not.toHaveBeenCalled();
    expect(f.registry.hasTools(context)).toBe(true);
  });

  it('does not let an old approval callback authorize another native run reusing the call ID', async () => {
    const f = fixture();
    const request = f.request();
    await f.registry.open(request);
    const oldContext = contextFor(request);
    const currentContext = { ...oldContext, runId: 'replacement-run' };
    const oldApproval = (await f.registry.approval(oldContext, call))!;
    const currentApproval = (await f.registry.approval(currentContext, call))!;
    oldApproval.onResolution('allow-once');
    await expect(
      f.registry.execute(currentContext, currentContext.toolCallId, call),
    ).rejects.toThrow('approval');
    currentApproval.onResolution('allow-once');
    // The denied attempt consumed that admission; a late callback cannot restore it.
    await expect(
      f.registry.execute(currentContext, currentContext.toolCallId, call),
    ).rejects.toThrow('approval');
    expect(f.handles[0].invoke).not.toHaveBeenCalled();
  });

  it('does not let an older native read replace the approval of a newer tool request', async () => {
    const f = fixture();
    const request = f.request();
    await f.registry.open(request);
    const oldContext = contextFor(request);
    const currentContext = { ...oldContext, runId: 'replacement-run' };
    const read = Promise.withResolvers<NativeEntry | undefined>();
    f.getEntry.mockImplementationOnce(() => read.promise);
    const oldApproval = expect(f.registry.approval(oldContext, call)).rejects.toThrow('replaced');
    const currentApproval = (await f.registry.approval(currentContext, call))!;
    currentApproval.onResolution('allow-once');
    read.resolve(f.entries.get(request.sessionKey));
    await oldApproval;

    await f.registry.execute(currentContext, currentContext.toolCallId, call);
    expect(f.handles[0].invoke).toHaveBeenCalledOnce();
  });

  it('allows the full approval interval after a slow native read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const f = fixture();
    const request = f.request();
    await f.registry.open(request);
    const context = contextFor(request);
    const read = Promise.withResolvers<NativeEntry | undefined>();
    f.getEntry.mockImplementationOnce(() => read.promise);
    const startedAt = Date.now();
    const pending = f.registry.approval(context, call);
    vi.setSystemTime(startedAt + 10_000);
    read.resolve(f.entries.get(request.sessionKey));
    const approval = (await pending)!;

    vi.setSystemTime(startedAt + 125_000);
    approval.onResolution('allow-once');
    await f.registry.execute(context, context.toolCallId, call);
    expect(f.handles[0].invoke).toHaveBeenCalledOnce();
  });

  it('disposes ready leases on their owner connection disconnect without another RPC', async () => {
    const f = fixture();
    const request = f.request();
    const owner = new AbortController();
    await f.registry.open(request, undefined, () => {}, owner.signal);
    const context = contextFor(request);
    const approval = (await f.registry.approval(context, call))!;
    owner.abort();
    approval.onResolution('allow-once');
    expect(f.registry.hasTools(context)).toBe(false);
    await vi.waitFor(() => expect(f.handles[0].close).toHaveBeenCalled());
    await expect(f.registry.execute(context, context.toolCallId, call)).rejects.toThrow();
  });

  it('rechecks ready owner authority and cleans processes after access is revoked', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const request = f.request();
    let current = true;
    await f.registry.open(request, undefined, () => {
      if (!current) throw new Error('revoked');
    });
    current = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.handles[0].close).toHaveBeenCalled();
    expect(f.registry.hasTools(contextFor(request))).toBe(false);
  });

  it('keeps the lease after a failed idle read and retires it when the native session disappears', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const request = f.request();
    await f.registry.open(request);
    const context = contextFor(request);
    f.getEntry.mockRejectedValueOnce(new Error('Native reader is unavailable'));

    await vi.advanceTimersByTimeAsync(1000);
    expect(f.handles[0].close).not.toHaveBeenCalled();
    await expect(f.registry.execute(context, 'catalog', { action: 'list' })).resolves.toMatchObject({
      details: { tools: [expect.objectContaining({ name: 'echo' })] },
    });

    f.entries.delete(request.sessionKey);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.handles[0].close).toHaveBeenCalledOnce();
    expect(f.registry.hasTools(context)).toBe(false);
  });

  it('denies a tool call while the native reader is unavailable and accepts a later approved call', async () => {
    const f = fixture();
    const request = f.request();
    await f.registry.open(request);
    const context = contextFor(request);
    (await f.registry.approval(context, call))!.onResolution('allow-once');
    f.getEntry.mockRejectedValueOnce(new Error('Native reader is unavailable'));

    await expect(f.registry.execute(context, context.toolCallId, call)).rejects.toThrow('authority is unavailable');
    expect(f.handles[0].invoke).not.toHaveBeenCalled();
    expect(f.handles[0].close).not.toHaveBeenCalled();
    await expect(f.registry.execute(context, context.toolCallId, call)).rejects.toThrow('approval');

    const next = contextFor(request, 'next-call');
    (await f.registry.approval(next, call))!.onResolution('allow-once');
    await expect(f.registry.execute(next, next.toolCallId, call)).resolves.toMatchObject({ isError: false });
    expect(f.handles[0].invoke).toHaveBeenCalledOnce();
    expect(f.connect).toHaveBeenCalledOnce();
  });

  it('does not grant on deny, cancellation, missing run identity or mismatched arguments', async () => {
    const f = fixture();
    const request = f.request();
    await f.registry.open(request);
    const context = contextFor(request);
    (await f.registry.approval(context, call))!.onResolution('deny');
    await expect(f.registry.execute(context, context.toolCallId, call)).rejects.toThrow('approval');
    await expect(f.registry.approval({ ...context, runId: undefined }, call)).rejects.toThrow('identity');
    await expect(f.registry.approval(context, { ...call, arguments: { value: 5 } })).rejects.toThrow(
      'arguments',
    );
    const controller = new AbortController();
    const approval = (await f.registry.approval({ ...context, abortSignal: controller.signal }, call))!;
    controller.abort();
    approval.onResolution('allow-once');
    await expect(f.registry.execute(context, context.toolCallId, call)).rejects.toThrow('approval');
  });

  it('revokes old tools and approvals after incarnation, policy, root or lifecycle changes', async () => {
    for (const update of [
      { sessionId: 'replacement' },
      { lifecycleRevision: 'new-revision' },
      { permissionMode: 'full' },
      { toolOverrides: { toolsDeny: ['external_mcp'] } },
      { sessionRoot: os.tmpdir() },
    ]) {
      const f = fixture();
      const request = f.request();
      await f.registry.open(request);
      const context = contextFor(request);
      const approval = (await f.registry.approval(context, call))!;
      Object.assign(f.entries.get(request.sessionKey)!, update);
      approval.onResolution('allow-once');
      await expect(f.registry.execute(context, context.toolCallId, call)).rejects.toThrow();
      expect(f.registry.hasTools(context)).toBe(false);
      expect(f.handles[0].invoke).not.toHaveBeenCalled();
    }
  });

  it('retires the lease when the workspace directory is replaced by a file', async () => {
    const f = fixture();
    const request = f.request();
    const workspace = path.join(request.cwd, 'task');
    fs.mkdirSync(workspace);
    request.cwd = workspace;
    f.entries.get(request.sessionKey)!.sessionRoot = workspace;
    await f.registry.open(request);

    fs.rmdirSync(workspace);
    fs.writeFileSync(workspace, 'replacement');
    const context = contextFor(request);
    await expect(f.registry.execute(context, 'catalog', { action: 'list' })).rejects.toThrow('session changed');
    expect(f.registry.hasTools(context)).toBe(false);
    expect(f.handles[0].close).toHaveBeenCalledOnce();
  });

  it('rejects unprepared, read-only and unknown permission modes before launching a process', async () => {
    for (const mode of [undefined, 'read-only', 'unknown']) {
      const f = fixture();
      const request = f.request();
      f.entries.get(request.sessionKey)!.permissionMode = mode;
      await expect(f.registry.open(request)).rejects.toThrow('could not be prepared');
      expect(f.connect).not.toHaveBeenCalled();
    }
  });

  it('is idempotent for an exact lease and refuses configuration or ownership replacement', async () => {
    const f = fixture();
    const request = f.request();
    const result = await f.registry.open(request);
    expect(await f.registry.open(request)).toEqual(result);
    expect(f.connect).toHaveBeenCalledTimes(1);
    await expect(f.registry.open({ ...request, servers: [] })).rejects.toThrow('conflicting');
    await expect(f.registry.open({ ...request, leaseId: 'other' })).rejects.toThrow('already');
    await expect(f.registry.close({ ...request, sessionId: 'foreign' })).rejects.toThrow(
      'ownership',
    );
    expect(f.handles[0].close).not.toHaveBeenCalled();
    await f.registry.close(request);
    await f.registry.close(request);
    expect(f.handles[0].close).toHaveBeenCalledTimes(1);
  });

  it('closes prepared servers after a later preparation failure', async () => {
    const f = fixture();
    const request = f.request();
    request.servers.push({ name: 'broken', command: 'broken.exe', args: [], env: [] });
    f.connect
      .mockImplementationOnce(f.connect.getMockImplementation()!)
      .mockRejectedValueOnce(new Error('private token that must not escape'));
    await expect(f.registry.open(request)).rejects.toThrow('could not be prepared');
    expect(f.handles[0].close).toHaveBeenCalledTimes(1);
    expect(f.registry.hasTools(contextFor(request))).toBe(false);
    expect(
      await f.registry.open({ ...request, servers: request.servers.slice(0, 1) }),
    ).toMatchObject({ ok: true });
  });

  it('does not connect when preparation is cancelled before schema validation loads', async () => {
    const f = fixture();
    const controller = new AbortController();
    const opened = f.registry.open(f.request(), controller.signal);

    controller.abort();

    await expect(opened).rejects.toThrow('could not be prepared');
    expect(f.connect).not.toHaveBeenCalled();
  });

  it('reserves and closes a lease while its first native read is still pending', async () => {
    const f = fixture();
    const request = f.request();
    const read = Promise.withResolvers<NativeEntry | undefined>();
    f.getEntry.mockImplementationOnce(() => read.promise);
    const opened = expect(f.registry.open(request)).rejects.toThrow('could not be prepared');

    await expect(f.registry.open({ ...request, leaseId: 'other' })).rejects.toThrow('already');
    await f.registry.close(request);
    await opened;
    read.resolve(f.entries.get(request.sessionKey));
    expect(f.connect).not.toHaveBeenCalled();
    expect(f.registry.hasTools(contextFor(request))).toBe(false);

    await expect(f.registry.open(request)).resolves.toMatchObject({ ok: true });
    expect(f.connect).toHaveBeenCalledOnce();
  });

  it('checks each joining caller without cancelling the owning preparation', async () => {
    const f = fixture();
    const request = f.request();
    const read = Promise.withResolvers<NativeEntry | undefined>();
    f.getEntry.mockImplementationOnce(() => read.promise);
    const opening = f.registry.open(request);
    const caller = new AbortController();
    const cancelled = expect(f.registry.open(request, caller.signal)).rejects.toThrow('cancelled join');
    let allowed = true;
    const revoked = expect(f.registry.open(request, undefined, () => {
      if (!allowed) throw new Error('revoked join');
    })).rejects.toThrow('revoked join');

    caller.abort(new Error('cancelled join'));
    allowed = false;
    await cancelled;
    expect(f.connect).not.toHaveBeenCalled();

    read.resolve(f.entries.get(request.sessionKey));
    await expect(opening).resolves.toMatchObject({ ok: true });
    await revoked;
    expect(f.connect).toHaveBeenCalledOnce();
    expect(f.registry.hasTools(contextFor(request))).toBe(true);
  });

  it('cleans a late connection when the owner closes during preparation', async () => {
    const f = fixture();
    const request = f.request();
    const started = Promise.withResolvers<void>();
    const connection = Promise.withResolvers<ExternalMcpConnection>();
    const late: ExternalMcpConnection = {
      tools: [],
      invoke: vi.fn(),
      close: vi.fn(async () => {}),
    };
    f.connect.mockImplementationOnce(() => {
      started.resolve();
      return connection.promise;
    });
    const opened = f.registry.open(request);
    await started.promise;
    const closed = f.registry.close(request);
    connection.resolve(late);
    await expect(opened).rejects.toThrow('could not be prepared');
    await closed;
    expect(late.close).toHaveBeenCalled();
    expect(f.registry.hasTools(contextFor(request))).toBe(false);
  });

  it('preserves non-text MCP output without fabricating text or dropping structured data', async () => {
    const f = fixture();
    const request = f.request();
    await f.registry.open(request);
    const output = {
      content: [{ type: 'resource_link', name: 'report', uri: 'file:///report' }],
      structuredContent: { count: 3 },
      isError: true,
    };
    vi.mocked(f.handles[0].invoke).mockResolvedValueOnce(output);
    const context = contextFor(request);
    (await f.registry.approval(context, call))!.onResolution('allow-once');
    const result = await f.registry.execute(context, context.toolCallId, call);
    expect(result.details).toEqual(output);
    expect(JSON.parse(String(result.content[0].text))).toEqual(output);
    expect(result.isError).toBe(true);
  });

  it('rejects late output from a revoked native invocation', async () => {
    const f = fixture();
    const request = f.request();
    await f.registry.open(request);
    const context = contextFor(request);
    const approval = (await f.registry.approval(context, call))!;
    approval.onResolution('allow-once');
    vi.mocked(f.handles[0].invoke).mockImplementationOnce(async () => {
      f.entries.get(request.sessionKey)!.lifecycleRevision = 'replacement';
      return { content: [{ type: 'text', text: 'late result' }] };
    });
    await expect(f.registry.execute(context, context.toolCallId, call)).rejects.toThrow('changed');
  });

  it('refuses environment injection and duplicate names before any process launch', () => {
    const f = fixture();
    const request = f.request();
    for (const name of [
      'NODE_OPTIONS',
      'OPENCLAW_GATEWAY_TOKEN',
      'ELECTRON_RUN_AS_NODE',
      'LD_PRELOAD',
    ])
      expect(() =>
        parseOpenRequest({
          ...request,
          servers: [{ ...request.servers[0], env: [{ name, value: 'private' }] }],
        }),
      ).toThrow('environment');
    expect(() =>
      parseOpenRequest({ ...request, servers: [request.servers[0], request.servers[0]] }),
    ).toThrow('server');
  });
});
