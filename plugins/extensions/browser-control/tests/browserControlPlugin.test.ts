import { createAppExecutionSourceBindings } from '@app-plugin/sdk/execution-source';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prepareTestSessionEntry } from '../../../../tests/plugins/host/prepareTestSessionEntry';
import type { BrowserExecutionRun } from '../browserExecutionContract';
import { BrowserToolSchema } from '../browserToolContract';
import plugin from '../index';

const sdk = vi.hoisted(() => ({ session: vi.fn(), captureSession: vi.fn(), saveMedia: vi.fn() }));
vi.mock('openclaw/plugin-sdk/session-binding-runtime', () => ({
  captureSessionEntryCurrentCheckAsync: sdk.captureSession,
}));
vi.mock('openclaw/plugin-sdk/media-store', () => ({ saveMediaBuffer: sdk.saveMedia }));

let sequence = 0;
const stops: Array<() => void> = [];
afterEach(() => {
  stops.splice(0).forEach(stop => stop());
  vi.restoreAllMocks();
});

function fixture(
  trigger: 'user' | 'cron' = 'user',
  start = true,
  nativeContext: Record<string, unknown> = {},
  sessionKey?: string,
) {
  const run: BrowserExecutionRun = {
    sessionKey:
      sessionKey ??
      (trigger === 'user'
        ? 'agent:main:justdo:product-session'
        : 'agent:main:cron:job:run:native-session'),
    sessionId: 'native-session',
    lifecycleRevision: 'one',
    runId: `native-run-${++sequence}`,
    trigger,
    workspaceDir: 'E:\\workspace\\task',
    ...(trigger === 'cron' ? { jobId: 'job' } : {}),
  };
  sdk.session.mockReturnValue({ sessionId: run.sessionId, lifecycleRevision: 'one' });
  sdk.captureSession.mockReset().mockImplementation(async ({ fields }: { fields: string[] }) => {
    const prepared = prepareTestSessionEntry<{
      sessionId: string;
      lifecycleRevision: string;
      pluginOwnerId?: string;
    }>(sdk.session);
    return {
      ...prepared,
      source() {
        prepared.source();
        if (fields.includes('pluginOwnerId') &&
            sdk.session()?.pluginOwnerId !== prepared.entry?.pluginOwnerId)
          throw new Error('Native plugin owner changed.');
      },
    };
  });
  sdk.saveMedia.mockResolvedValue({ path: 'E:\\media\\outbound.png' });
  const hooks = new Map<string, { handler: (...args: any[]) => any; options: any }>();
  const methods = new Map<string, (...args: any[]) => any>();
  let service: any;
  let factory: any;
  let lifecycle: (...args: any[]) => any;
  const unsubscribe = vi.fn();
  const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const api = {
    logger,
    registerService(value: any) {
      service = value;
    },
    registerTool(value: any) {
      factory = value;
    },
    registerGatewayMethod(name: string, handler: (...args: any[]) => any) {
      methods.set(name, handler);
    },
    on(name: string, handler: (...args: any[]) => any, options: any) {
      hooks.set(name, { handler, options });
    },
    runtime: {
      events: {
        onAgentEvent(handler: (...args: any[]) => any) {
          lifecycle = handler;
          return unsubscribe;
        },
      },
    },
  };
  plugin.register(api as any);
  let autoResponse = true;
  let response: any = { ok: true, targetId: 'target', url: 'https://example.test/' };
  const respond = vi.fn();
  const emit = vi.fn((name: string, event: any) => {
    if (name === 'requested' && autoResponse) {
      methods.get('browserControl.resolve')!({
        params: { requestId: event.requestId, ok: true, result: response },
        respond,
      });
    }
  });
  if (start) service.start({ gatewayEvents: { emit } });
  stops.push(() => service.stop());
  const assertInvocationCurrent = vi.fn();
  const tool = factory.create({ ...run, ...nativeContext, assertInvocationCurrent });
  const toolContext = { ...run, toolCallId: 'call', toolName: 'browser', abortSignal: undefined };
  const prompt = () =>
    hooks.get('before_prompt_build')!.handler(
      {},
      {
        ...run,
        toolAuthority: { allows: (name: string) => name === 'browser', assertActive() {} },
      },
    );
  const prepare = (id = 'call', abortSignal?: AbortSignal) => {
    toolContext.toolCallId = id;
    return hooks
      .get('before_tool_call')!
      .handler(
        { toolName: 'browser', runId: run.runId, toolCallId: id },
        { ...toolContext, abortSignal },
      );
  };
  return {
    run,
    hooks,
    tool,
    factory,
    service,
    emit,
    unsubscribe,
    assertInvocationCurrent,
    prompt,
    prepare,
    lifecycle: (event: any) => lifecycle!(event),
    autoRespond: (value: boolean) => {
      autoResponse = value;
    },
    setResponse: (value: any) => {
      response = value;
    },
    respondWithError: (requestId: string, error: string) => {
      methods.get('browserControl.resolve')!({ params: { requestId, ok: false, error }, respond });
    },
    requested: () =>
      emit.mock.calls.filter(([name]) => name === 'requested').map(([, event]) => event),
  };
}

describe('embedded browser trusted execution integration', () => {
  it('lists the browser for session discovery without consuming a prepared tool call', async () => {
    const f = fixture();
    await f.prompt();
    f.prepare();

    const preview = f.factory.create({
      sessionKey: f.run.sessionKey,
      assertInvocationCurrent: f.assertInvocationCurrent,
    });

    expect(preview).toMatchObject({ name: 'browser', label: 'Browser' });
    await expect(preview.execute('call', { action: 'status', sessionId: f.run.sessionId }))
      .resolves.toMatchObject({ isError: true });
    expect(f.requested()).toEqual([]);
    await expect(f.tool.execute('call', { action: 'status' })).resolves.toMatchObject({
      details: { ok: true },
    });
    expect(f.requested()).toHaveLength(1);
  });

  it.each([
    [{ chosenBrowser: 'electron' }, 'evaluate', 'upload', undefined],
    [{ connection: 'extension' }, 'fill', 'text', 'screenshot'],
    [{ connection: 'cdp' }, 'hover', 'screenshot', 'upload'],
  ])('reports capabilities of the actual browser status %j', async (status, kind, action, unavailable) => {
    const f = fixture();
    f.setResponse({ enabled: true, ...status });
    await f.prompt();
    f.prepare();

    const result = await f.tool.execute('call', { action: 'status' });
    expect(result.details.capabilities.act).toContain(kind);
    expect(result.details.capabilities.actions).toContain(action);
    if (unavailable) expect(result.details.capabilities.actions).not.toContain(unavailable);
  });

  it('delivers host capacity guidance as a tool error without retrying or closing pages', async () => {
    const f = fixture();
    f.autoRespond(false);
    await f.prompt();
    f.prepare();
    const pending = f.tool.execute('call', { action: 'open', url: 'https://example.test/' });
    await vi.waitFor(() => expect(f.requested()).toHaveLength(1));
    const guidance =
      'Tab limit reached. Use action=tabs with profile, reuse a target or use action=close with targetId and the same profile.';

    f.respondWithError(f.requested()[0].requestId, guidance);

    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      expect.objectContaining({ type: 'text', text: expect.stringContaining(guidance) }),
    ]);
    expect(f.requested()).toHaveLength(1);
    expect(f.requested()[0].command.action).toBe('open');
  });

  it('reuses the retained native owner across service-created worker calls and rejects an owner change', async () => {
    const sessionKey = 'agent:worker:subagent:workflow-node';
    const f = fixture('user', true, {}, sessionKey);
    sdk.session.mockReturnValue({
      sessionId: f.run.sessionId,
      lifecycleRevision: 'one',
      pluginOwnerId: 'swarm-workflow',
    });
    await f.prompt();
    f.prepare();
    await f.tool.execute('call', { action: 'status', headless: true, ownerPluginId: 'forged' });
    expect(f.requested()[0].executionSource).toEqual({
      version: 1,
      ownerPluginId: 'swarm-workflow',
      sessionKey,
      nativeSessionId: f.run.sessionId,
      lifecycleRevision: 'one',
    });
    expect(f.requested()[0].command).not.toHaveProperty('ownerPluginId');
    f.prepare('next');
    await f.tool.execute('next', { action: 'tabs', headless: true });
    expect(f.requested()[1].executionSource).toEqual(f.requested()[0].executionSource);
    expect(sdk.captureSession).toHaveBeenCalledExactlyOnceWith({
      agentId: 'worker',
      sessionKey,
      fields: ['pluginOwnerId'],
    });

    expect(f.prepare('stale-owner')).toBeUndefined();
    sdk.session.mockReturnValue({
      sessionId: f.run.sessionId,
      lifecycleRevision: 'one',
      pluginOwnerId: 'agent-team',
    });
    expect(await f.tool.execute('stale-owner', { action: 'tabs', headless: true })).toMatchObject({
      isError: true,
    });
    expect(f.requested()).toHaveLength(2);
  });
  it('forwards only the exact initiator binding and rejects a retained foreign incarnation', async () => {
    const sessionKey = 'agent:worker:agent-team:group:room';
    const toolBindings = createAppExecutionSourceBindings({
      ownerPluginId: 'agent-team',
      sessionKey,
      nativeSessionId: 'native-session',
      lifecycleRevision: 'one',
    });
    const f = fixture('user', true, { toolBindings }, sessionKey);
    await f.prompt();
    expect(f.prepare()).toBeUndefined();
    await f.tool.execute('call', {
      action: 'status',
      ownerPluginId: 'forged',
      executionSource: { ownerPluginId: 'forged' },
    });
    expect(f.requested()).toHaveLength(1);
    expect(f.requested()[0]).toMatchObject({
      executionSource: toolBindings.executionSource,
      run: { sessionKey, sessionId: 'native-session', lifecycleRevision: 'one' },
    });
    expect(f.requested()[0].command).not.toHaveProperty('executionSource');
    const stale = fixture(
      'user',
      true,
      {
        toolBindings: createAppExecutionSourceBindings({
          ownerPluginId: 'agent-team',
          sessionKey,
          nativeSessionId: 'old-native',
          lifecycleRevision: 'one',
        }),
      },
      sessionKey,
    );
    await stale.prompt();
    stale.prepare();
    expect(await stale.tool.execute('call', { action: 'status', headless: true })).toMatchObject({
      isError: true,
    });
    expect(stale.requested()).toHaveLength(0);
  });
  it('keeps one browser tool and foreground schema default, with post-policy and v2 guards', async () => {
    const f = fixture();
    expect(f.factory.contextVersion).toBe(2);
    expect(f.tool.name).toBe('browser');
    expect(BrowserToolSchema.properties.headless.default).toBe(false);
    expect(f.hooks.get('before_prompt_build')!.options).toEqual({ requiresToolAuthority: true });
    expect(f.hooks.get('before_tool_call')!.options).toEqual({ matcher: ['browser'] });
    expect((await f.tool.execute('call', { action: 'open' })).isError).toBe(true);
    expect(f.requested()).toEqual([]);
    await f.prompt();
    expect(f.prepare()).toBeUndefined();
    expect(
      (await f.tool.execute('call', { action: 'open', url: 'https://example.test/' })).isError,
    ).toBeUndefined();
    expect(f.requested()[0]).toMatchObject({
      run: f.run,
      sessionKey: f.run.sessionKey,
      toolCallId: 'call',
      command: { action: 'open' },
    });
    expect(f.requested()[0].command.headless).toBeUndefined();
  });

  it('preserves explicit ordinary background mode and strips forged execution identity', async () => {
    const f = fixture();
    await f.prompt();
    f.prepare();
    await f.tool.execute('call', {
      action: 'open',
      headless: true,
      run: { runId: 'forged' },
      sessionKey: 'foreign',
      workspaceDir: 'foreign',
    });
    expect(f.requested()[0].run).toEqual(f.run);
    expect(f.requested()[0].command).toEqual({ action: 'open', headless: true });
  });

  it.each([
    { action: 'open' },
    { action: 'open', browser: 'embedded', headless: false },
    { action: 'open', browser: 'chrome', headless: true },
    { action: 'launch', browser: 'chrome' },
  ])('passes the scheduled browser request to Main for routing: %j', async command => {
    const f = fixture('cron');
    await f.prompt();
    f.prepare();

    const result = await f.tool.execute('call', command);

    expect(result.isError).toBeUndefined();
    expect(f.requested()).toEqual([expect.objectContaining({ run: f.run, command })]);
  });

  it('rejects mismatched event identity and a retained native invocation', async () => {
    const f = fixture();
    await f.prompt();
    expect(
      f.hooks
        .get('before_tool_call')!
        .handler({ toolName: 'browser', runId: 'foreign' }, { ...f.run, toolCallId: 'call' }),
    ).toMatchObject({ block: true });
    f.prepare();
    f.assertInvocationCurrent.mockImplementation(() => {
      throw new Error('retired');
    });
    expect((await f.tool.execute('call', { action: 'open' })).isError).toBe(true);
    expect(f.requested()).toEqual([]);
  });

  it('cancels with exact native identity and ignores late responses', async () => {
    const f = fixture('cron');
    f.autoRespond(false);
    await f.prompt();
    const controller = new AbortController();
    f.prepare('call', controller.signal);
    const result = f.tool.execute('call', { action: 'open' });
    await vi.waitFor(() => expect(f.requested()).toHaveLength(1));
    controller.abort();
    expect((await result).isError).toBe(true);
    expect(f.emit.mock.calls.find(([name]) => name === 'cancelled')?.[1]).toMatchObject({
      run: f.run,
      toolCallId: 'call',
    });
    expect(f.emit).toHaveBeenCalledWith(
      'revoked',
      { run: f.run, admissionRevision: 1 },
      { scope: 'operator.read' },
    );
    expect(f.emit.mock.calls.filter(([name]) => name === 'released')).toEqual([]);
  });

  it('releases only a current exact settled native lifecycle and revokes on owner stop', async () => {
    const f = fixture('cron');
    await f.prompt();
    const terminal = {
      ...f.run,
      stream: 'lifecycle',
      data: { phase: 'end', executionSettled: true },
    };
    f.lifecycle({ ...terminal, data: { phase: 'end' } });
    f.lifecycle({ ...terminal, runId: 'another-run' });
    expect(f.emit.mock.calls.filter(([name]) => name === 'released')).toEqual([]);
    f.lifecycle(terminal);
    expect(f.emit).toHaveBeenCalledWith(
      'released',
      { run: f.run, reason: 'settled', discardPages: false },
      { scope: 'operator.read' },
    );
    expect(f.prepare()).toMatchObject({ block: true });
    f.service.stop();
    expect(f.unsubscribe).toHaveBeenCalledOnce();
    expect(f.emit).toHaveBeenCalledWith('stopped', {}, { scope: 'operator.read' });
  });

  it.each([
    { browser: { allowHostControl: false } },
    { sandboxed: true },
    { browser: { sandboxBridgeUrl: 'http://sandbox.invalid' } },
    { fsPolicy: { workspaceOnly: true, root: 'E:\\different-root' } },
  ])('does not widen native host or filesystem constraints %j', async nativeContext => {
    const f = fixture('user', true, nativeContext);
    await f.prompt();
    f.prepare();
    await expect(
      f.tool.execute('call', { action: 'open', url: 'https://example.test', headless: true }),
    ).resolves.toMatchObject({ isError: true });
    expect(f.emit.mock.calls.filter(([name]) => name === 'requested')).toEqual([]);
  });

  it('accepts an unrestricted browser request when the native root differs from the workspace', async () => {
    const f = fixture('user', true, {
      fsPolicy: { workspaceOnly: false, root: 'E:\\different-root' },
    });
    await f.prompt();
    f.prepare();
    const result = await f.tool.execute('call', { action: 'open', url: 'https://example.test/' });
    expect(result.isError).toBeUndefined();
    expect(f.requested()).toMatchObject([{
      policy: { allowLocalFiles: true },
      command: { action: 'open', url: 'https://example.test/' },
    }]);
  });

  it('projects the trusted workspace-only policy and strips a model-supplied policy override', async () => {
    const f = fixture('user', true, {
      fsPolicy: { workspaceOnly: true, root: 'E:\\workspace\\task' },
    });
    await f.prompt();
    f.prepare();
    await expect(
      f.tool.execute('call', { action: 'snapshot', policy: { allowLocalFiles: true } }),
    ).resolves.not.toHaveProperty('isError', true);
    expect(f.emit).toHaveBeenCalledWith(
      'requested',
      expect.objectContaining({
        policy: { allowLocalFiles: false },
        command: { action: 'snapshot' },
      }),
      { scope: 'operator.read' },
    );
  });

  it('keeps screenshots visible to the model and returns a literal Windows attachment directive', async () => {
    const f = fixture();
    sdk.saveMedia.mockResolvedValueOnce({ path: 'E:\\media\\验收 工作区\\outbound.png' });
    await f.prompt();
    f.prepare();
    const image = { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' };
    f.setResponse({
      content: [image],
      details: { ok: true, targetId: 'target', url: 'https://example.test/' },
      media: { outbound: false },
    });
    const result = await f.tool.execute('call', { action: 'screenshot' });
    expect(result.content).toContainEqual(image);
    expect(result.media).toEqual({ outbound: false });
    expect(result.details).toMatchObject({
      ok: true,
      targetId: 'target',
      url: 'https://example.test/',
      screenshotPath: 'E:\\media\\验收 工作区\\outbound.png',
      screenshotDirective: 'MEDIA: "E:/media/验收 工作区/outbound.png"',
      externalContent: { untrusted: true, source: 'browser' },
    });
    expect(result.content).toContainEqual({
      type: 'text',
      text: expect.stringContaining(`\`\`\`text\n${result.details.screenshotDirective}\n\`\`\``),
    });
    expect(f.tool.outputSchema.properties.screenshotDirective).toMatchObject({
      type: 'string',
      description: expect.stringContaining('MEDIA:'),
    });
    expect(f.tool.description).toContain('call screenshot with deliver=true');
    expect(result.details.media).toBeUndefined();
    expect(sdk.saveMedia).toHaveBeenLastCalledWith(
      Buffer.from(image.data, 'base64'), image.mimeType, 'outbound', expect.any(Number),
      'browser-control-screenshot.png', undefined, { assertCommitAllowed: expect.any(Function) },
    );
  });

  it('queues only requested screenshots for native reply delivery', async () => {
    const f = fixture();
    sdk.saveMedia.mockResolvedValueOnce({ path: 'E:\\media\\outbound\\screenshot.png' });
    await f.prompt();
    f.prepare();
    const image = { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' };
    f.setResponse({ content: [image], details: { ok: true, media: { outbound: false } } });

    const result = await f.tool.execute('call', { action: 'screenshot', deliver: true });

    expect(result.content).toContainEqual(image);
    expect(result.details).toMatchObject({
      screenshotDeliveryQueued: true,
      media: { path: 'E:/media/outbound/screenshot.png', trustedLocalMedia: true },
    });
    expect(result.details).not.toHaveProperty('screenshotDirective');
  });

  it('honors cancellation at the outbound screenshot commit boundary', async () => {
    const f = fixture();
    const controller = new AbortController();
    await f.prompt();
    f.prepare('call', controller.signal);
    f.setResponse({ content: [{ type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }] });
    const commit = vi.fn(() => ({ path: 'screenshot.png' }));
    sdk.saveMedia.mockImplementationOnce(async (...args) => {
      controller.abort();
      args[6]?.assertCommitAllowed();
      return commit();
    });

    expect((await f.tool.execute('call', { action: 'screenshot' })).isError).toBe(true);
    expect(commit).not.toHaveBeenCalled();
  });

  it('keeps the screenshot available for observation when its outbound copy cannot be saved', async () => {
    const f = fixture();
    await f.prompt();
    f.prepare();
    sdk.saveMedia.mockRejectedValueOnce(new Error('Media store unavailable.'));
    const image = { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' };
    f.setResponse({ content: [image], details: { ok: true, targetId: 'target' } });

    const result = await f.tool.execute('call', { action: 'screenshot' });

    expect(result.content).toContainEqual(image);
    expect(result.content).toContainEqual({
      type: 'text',
      text: expect.stringContaining('Screenshot sharing is unavailable'),
    });
    expect(result.details).toMatchObject({ ok: true, targetId: 'target' });
    expect(result.details).not.toHaveProperty('screenshotPath');
    expect(result.details).not.toHaveProperty('screenshotDirective');
  });

  it('connects a prepared registry tool to the separate live Gateway service', async () => {
    const serviceRegistry = fixture();
    const toolRegistry = fixture('cron', false);
    await toolRegistry.prompt();
    toolRegistry.prepare();
    const result = await toolRegistry.tool.execute('call', { action: 'status' });
    expect(result.isError).toBeUndefined();
    expect(toolRegistry.emit).not.toHaveBeenCalled();
    expect(serviceRegistry.requested()[0]).toMatchObject({ run: toolRegistry.run });
    toolRegistry.service.stop();
    expect(serviceRegistry.unsubscribe).not.toHaveBeenCalled();
    expect(serviceRegistry.emit.mock.calls.filter(([name]) => name === 'stopped')).toEqual([]);
    serviceRegistry.service.stop();
    expect(serviceRegistry.emit).toHaveBeenCalledWith(
      'released',
      { run: toolRegistry.run, reason: 'revoked', discardPages: true },
      { scope: 'operator.read' },
    );
  });

  it('separates native successful tool cleanup from the exact settled run release', async () => {
    const f = fixture();
    await f.prompt();
    const source = new AbortController();
    f.prepare('armed', source.signal);
    await f.tool.execute('armed', { action: 'dialog', accept: true });
    f.hooks.get('after_tool_call')!.handler({}, { ...f.run, toolCallId: 'armed' });

    source.abort();

    expect(f.emit).toHaveBeenCalledWith(
      'revoked',
      { run: f.run, admissionRevision: 1 },
      { scope: 'operator.read' },
    );
    expect(f.emit.mock.calls.filter(([name]) => name === 'released')).toEqual([]);
    await f.prompt();
    expect(f.prepare('later', new AbortController().signal)).toBeUndefined();
    expect((await f.tool.execute('later', { action: 'status' })).isError).toBeUndefined();
    expect(f.requested().at(-1)).toMatchObject({ admissionRevision: 2 });
    f.lifecycle({ ...f.run, stream: 'lifecycle', data: { phase: 'end' } });
    expect(f.emit.mock.calls.filter(([name]) => name === 'released')).toEqual([]);

    f.lifecycle({
      ...f.run,
      stream: 'lifecycle',
      data: { phase: 'end', executionSettled: true, aborted: false },
    });

    expect(f.emit).toHaveBeenLastCalledWith(
      'released',
      { run: f.run, reason: 'settled', discardPages: false },
      { scope: 'operator.read' },
    );
  });
});
