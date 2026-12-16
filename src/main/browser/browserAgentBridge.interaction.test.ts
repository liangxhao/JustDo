import fs from 'fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const electron = vi.hoisted(() => {
  const createPartition = (id: string, storagePath: string) => ({
    id,
    storagePath,
    setProxy: vi.fn().mockResolvedValue(undefined),
    closeAllConnections: vi.fn().mockResolvedValue(undefined),
  });
  return {
    handlers: new Map<string, (event: unknown, value: unknown) => void>(),
    guests: new Map<number, Record<string, unknown>>(),
    createPartition,
    partition: createPartition('browser-partition', 'C:\\profiles\\embedded'),
    partitions: new Map<string, ReturnType<typeof createPartition>>(),
  };
});

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, value: unknown) => void) =>
      electron.handlers.set(channel, handler),
    removeHandler: (channel: string) => electron.handlers.delete(channel),
    on: (channel: string, handler: (event: unknown, value: unknown) => void) =>
      electron.handlers.set(channel, handler),
  },
  nativeImage: {
    createFromBuffer: (buffer: Buffer) => {
      const image = {
        getSize: () => ({ width: 1, height: 1 }),
        resize: () => image,
        toJPEG: () => buffer,
        toPNG: () => buffer,
      };
      return image;
    },
  },
  session: {
    fromPartition: (partition: string) => electron.partitions.get(partition) ?? electron.partition,
  },
  webContents: { fromId: (id: number) => electron.guests.get(id) ?? null },
}));

import {
  BROWSER_CONTROL_RELEASED_EVENT,
  BROWSER_CONTROL_REQUESTED_EVENT,
} from '../../../plugins/extensions/browser-control/browserExecutionContract';
import {
  BROWSER_AGENT_PANEL_TARGET_ID,
  type BrowserAgentInteractionState,
  BrowserIpc,
} from '../../shared/browser/browser';
import {
  BrowserInterventionIpc,
  type BrowserInterventionResult,
} from '../../shared/browser/browserIntervention';
import { BrowserRecordingChannel } from '../../shared/browser/browserRecording';
import { ENSURE_TAB_TIMEOUT_MS } from './agent/browserAgentProtocol';
import { BrowserAgentBridge } from './browserAgentBridge';
import { BrowserControlGatewayBridge } from './browserControlGatewayBridge';

let bridge: BrowserAgentBridge | null = null;

const temporaryRoots: string[] = [];

const trustedEvent = (senderId = 10) => {
  const mainFrame = { processId: 20, routingId: 30 };
  return {
    sender: {
      id: senderId,
      getType: () => 'window',
      mainFrame,
      once: vi.fn(),
      removeListener: vi.fn(),
    },
    // Electron can return different WebFrameMain wrappers for the same
    // underlying frame, so the bridge must compare stable frame identifiers.
    senderFrame: { processId: 20, routingId: 30 },
  };
};

const registerGuest = (
  webContentsId: number,
  targetId = 'embedded-1',
  profile: 'embedded' | 'imported' = 'embedded',
  resourceSessionId = 'session-1',
): void => {
  const guest = electron.guests.get(webContentsId);
  if (
    guest &&
    (profile === 'imported' || !(guest.session as { storagePath?: string })?.storagePath)
  ) {
    guest.session =
      electron.partitions.get(
        profile === 'imported' ? 'persist:justdo-browser-imported' : 'persist:justdo-browser',
      ) ?? electron.partition;
  }
  if (guest && !guest.debugger) {
    guest.debugger = {
      isAttached: vi.fn(() => false),
      attach: vi.fn(),
      detach: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      sendCommand: vi.fn().mockResolvedValue(undefined),
    };
  }
  if (guest && !guest.focus) guest.focus = vi.fn();
  if (guest && !guest.isLoadingMainFrame) guest.isLoadingMainFrame = () => false;
  electron.handlers.get(BrowserIpc.AgentRegisterTab)?.(trustedEvent(), {
    sessionId: resourceSessionId,
    targetId,
    webContentsId,
    profile,
  });
};

beforeEach(() => {
  electron.handlers.clear();
  electron.guests.clear();
  electron.partitions.clear();
  electron.partitions.set('persist:justdo-browser', electron.partition);
  electron.partitions.set(
    'persist:justdo-browser-imported',
    electron.createPartition('browser-imported-partition', 'C:\\profiles\\imported'),
  );
});

afterEach(async () => {
  try {
    await bridge?.stop();
  } finally {
    vi.useRealTimers();
    bridge = null;
    for (const temporaryRoot of temporaryRoots.splice(0)) {
      fs.rmSync(temporaryRoot, { recursive: true, force: true });
    }
  }
});

test('protects all tabs in a recording profile and ignores releases from a different recording', async () => {
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  const loadURL = vi.fn().mockResolvedValue(undefined);
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Example',
    getURL: () => 'https://example.com/',
    loadURL,
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue({
      title: 'Example',
      url: 'https://example.com/next',
      text: '',
      elements: [],
    }),
  });
  registerGuest(7);
  const lease = electron.handlers.get(BrowserRecordingChannel.Lease)!;
  const request = {
    recordingId: 'recording-1',
    sessionId: 'session-1',
    profile: 'embedded',
    acquire: true,
  };
  expect(lease(trustedEvent(), request)).toBe(true);
  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'navigate',
      url: 'https://example.com/next',
    }),
  ).rejects.toThrow('recording');
  lease(trustedEvent(), { ...request, recordingId: 'stale-recording', acquire: false });
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'open', url: 'https://example.com/new' }),
  ).rejects.toThrow('recording');
  expect(loadURL).not.toHaveBeenCalled();
  lease(trustedEvent(), { ...request, acquire: false });
  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'navigate',
      url: 'https://example.com/next',
    }),
  ).resolves.toMatchObject({ details: { ok: true } });
  expect(loadURL).toHaveBeenCalled();
});

test.each(['destroyed', 'render-process-gone', 'did-start-navigation'])(
  'releases a recording lease when its owner emits %s',
  eventName => {
    bridge = new BrowserAgentBridge(vi.fn(), () => true);
    bridge.registerIpc();
    electron.guests.set(7, {
      id: 7,
      getType: () => 'webview',
      isDestroyed: () => false,
      session: electron.partition,
      hostWebContents: { id: 10 },
      getTitle: () => 'Example',
      getURL: () => 'https://example.com/',
    });
    registerGuest(7);
    const event = trustedEvent();
    const lease = electron.handlers.get(BrowserRecordingChannel.Lease)!;
    const request = {
      recordingId: 'first',
      sessionId: 'session-1',
      profile: 'embedded',
      acquire: true,
    };
    expect(lease(event, request)).toBe(true);
    expect(lease(event, { ...request, recordingId: 'next' })).toBe(false);
    expect(lease(trustedEvent(11), request)).toBe(false);
    lease(event, { ...request, sessionId: 'wrong-session', acquire: false });
    expect(lease(event, { ...request, recordingId: 'next' })).toBe(false);
    const release = event.sender.once.mock.calls.find(([name]) => name === eventName)?.[1];
    expect(release).toBeTypeOf('function');
    release();
    expect(lease(event, { ...request, recordingId: 'next' })).toBe(true);
  },
);

test('acknowledges a panel lock before lazily creating the first tab', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(
    sendToRenderer,
    () => true,
    () => null,
    true,
  );
  bridge.registerIpc();

  const pending = bridge.executeCommand('justdo:session-1', {
    action: 'open',
    targetUrl: 'https://example.com/',
  });
  await vi.waitFor(() =>
    expect(sendToRenderer).toHaveBeenCalledWith(
      BrowserIpc.AgentInteractionState,
      expect.objectContaining({
        targetId: BROWSER_AGENT_PANEL_TARGET_ID,
        busy: true,
        operationId: expect.any(String),
      }),
    ),
  );
  expect(sendToRenderer).not.toHaveBeenCalledWith(BrowserIpc.AgentEnsureTab, expect.anything());
  const interaction = sendToRenderer.mock.calls.find(
    call =>
      call[0] === BrowserIpc.AgentInteractionState &&
      call[1]?.targetId === BROWSER_AGENT_PANEL_TARGET_ID &&
      call[1]?.busy === true,
  )?.[1] as { operationId: string };
  electron.handlers.get(BrowserIpc.AgentInteractionReady)?.(trustedEvent(), {
    sessionId: 'session-1',
    targetId: BROWSER_AGENT_PANEL_TARGET_ID,
    profile: 'embedded',
    operationId: interaction.operationId,
  });

  await vi.waitFor(() =>
    expect(sendToRenderer).toHaveBeenCalledWith(
      BrowserIpc.AgentEnsureTab,
      expect.objectContaining({ sessionId: 'session-1', targetId: expect.any(String) }),
    ),
  );
  const targetId = (
    sendToRenderer.mock.calls.find(call => call[0] === BrowserIpc.AgentEnsureTab)?.[1] as {
      targetId: string;
    }
  ).targetId;
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Example',
    getURL: () => 'https://example.com/',
    loadURL: vi.fn().mockResolvedValue(undefined),
  });
  registerGuest(7, targetId);

  await expect(pending).resolves.toMatchObject({ ok: true, targetId });
});

test('keeps sibling foreground resources separate behind one product sidebar and checks their exact ACKs', async () => {
  const send = vi.fn();
  bridge = new BrowserAgentBridge(
    send,
    () => true,
    () => null,
    true,
  );
  bridge.registerIpc();
  const scopes = ['a', 'b'].map(id => ({
    sessionId: `resource-${id}`,
    ownerSessionId: 'product-owner',
    runId: `run-${id}`,
    workspaceDir: process.cwd(),
    headlessOnly: false,
  }));
  const targets: string[] = [];
  for (const [index, scope] of scopes.entries()) {
    const pending = bridge
      .executeCommand(
        `agent:worker:subagent:${index}`,
        { action: 'open', url: 'https://example.test/' },
        undefined,
        scope,
      )
      .then(
        result => ({ result, error: undefined }),
        error => ({ result: undefined, error }),
      );
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        BrowserIpc.AgentInteractionState,
        expect.objectContaining({
          sessionId: scope.sessionId,
          ownerSessionId: 'product-owner',
          busy: true,
        }),
      ),
    );
    const interaction = send.mock.calls.find(
      ([channel, value]) =>
        channel === BrowserIpc.AgentInteractionState &&
        value.sessionId === scope.sessionId &&
        value.busy === true,
    )![1];
    electron.handlers.get(BrowserIpc.AgentInteractionReady)?.(trustedEvent(), {
      sessionId: 'product-owner',
      targetId: BROWSER_AGENT_PANEL_TARGET_ID,
      profile: 'embedded',
      operationId: interaction.operationId,
    });
    expect(
      send.mock.calls.some(
        ([channel, value]) =>
          channel === BrowserIpc.AgentEnsureTab && value.sessionId === scope.sessionId,
      ),
    ).toBe(false);
    electron.handlers.get(BrowserIpc.AgentInteractionReady)?.(trustedEvent(), {
      sessionId: scope.sessionId,
      targetId: BROWSER_AGENT_PANEL_TARGET_ID,
      profile: 'embedded',
      operationId: interaction.operationId,
    });
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        BrowserIpc.AgentEnsureTab,
        expect.objectContaining({ sessionId: scope.sessionId, ownerSessionId: 'product-owner' }),
      ),
    );
    const targetId = send.mock.calls.find(
      ([channel, value]) =>
        channel === BrowserIpc.AgentEnsureTab && value.sessionId === scope.sessionId,
    )![1].targetId;
    targets.push(targetId);
    const id = 7 + index;
    electron.guests.set(id, {
      id,
      getType: () => 'webview',
      isDestroyed: () => false,
      session: electron.partition,
      hostWebContents: { id: 10 },
      getTitle: () => `Child ${index}`,
      getURL: () => 'about:blank',
      loadURL: vi.fn().mockResolvedValue(undefined),
    });
    registerGuest(id, targetId, 'embedded', scope.sessionId);
    await expect(pending).resolves.toMatchObject({ result: { targetId }, error: undefined });
  }
  await expect(
    bridge.executeCommand(
      'agent:worker:subagent:a',
      { action: 'close', targetId: targets[1] },
      undefined,
      scopes[0],
    ),
  ).rejects.toThrow('not found');
  bridge.releaseExecutionScope(scopes[0].sessionId, true);
  expect(send).toHaveBeenCalledWith(BrowserIpc.AgentCloseTab, {
    sessionId: scopes[0].sessionId,
    ownerSessionId: 'product-owner',
    targetId: targets[0],
  });
  expect(
    send.mock.calls.some(
      ([channel, value]) => channel === BrowserIpc.AgentCloseTab && value.targetId === targets[1],
    ),
  ).toBe(false);
  await expect(
    bridge.executeCommand('agent:worker:subagent:b', { action: 'tabs' }, undefined, scopes[1]),
  ).resolves.toMatchObject({ tabs: [expect.objectContaining({ targetId: targets[1] })] });
  bridge.releaseExecutionScope('product-owner', true);
  expect(
    send.mock.calls.some(
      ([channel, value]) => channel === BrowserIpc.AgentCloseTab && value.targetId === targets[1],
    ),
  ).toBe(false);
  await expect(
    bridge.executeCommand('agent:worker:subagent:b', { action: 'tabs' }, undefined, scopes[1]),
  ).resolves.toMatchObject({ tabs: [expect.objectContaining({ targetId: targets[1] })] });
});

test('parent terminal page cleanup leaves independent child pages live while owner deletion closes every associated page', async () => {
  const send = vi.fn();
  const browser = (bridge = new BrowserAgentBridge(
    send,
    () => true,
    () => null,
  ));
  browser.registerIpc();
  const parent = {
    sessionKey: 'agent:main:justdo:product-owner',
    sessionId: 'native-parent',
    lifecycleRevision: 'one',
    runId: 'parent-run',
    trigger: 'user',
    workspaceDir: process.cwd(),
  };
  const execute = vi.fn(browser.executeCommand.bind(browser));
  const releaseScope = vi.fn(browser.releaseExecutionScope.bind(browser));
  const resolve = vi.fn(async () => undefined);
  const gateway = new BrowserControlGatewayBridge({
    getDesktopSession: key =>
      key === parent.sessionKey
        ? {
            id: 'product-owner',
            cwd: process.cwd(),
            historyBinding: { nativeSessionId: parent.sessionId },
          }
        : null,
    getScheduledTask: async () => null,
    resolveExecutionSession: async query =>
      query.sessionKey === parent.sessionKey
        ? null
        : {
            ownerSessionId: 'product-owner',
            pluginId: 'swarm-workflow',
            nativePluginId: 'swarm-workflow',
            epoch: 'current',
          },
    isExecutionSourceCurrent: () => true,
    execute,
    releaseScope,
    revokeAll: () => browser.revokeBackgroundPages(),
    resolve,
  });
  const request = (run: typeof parent, requestId: string, command: Record<string, unknown>) => ({
    event: BROWSER_CONTROL_REQUESTED_EVENT,
    payload: {
      requestId,
      sessionKey: run.sessionKey,
      run,
      admissionRevision: 1,
      toolCallId: requestId,
      command,
      policy: { allowLocalFiles: true },
    },
  });
  gateway.handleEvent(request(parent, 'parent', { action: 'profiles' }));
  await vi.waitFor(() =>
    expect(resolve).toHaveBeenCalledWith('parent', expect.objectContaining({ ok: true })),
  );
  expect(execute.mock.calls.find(([key]) => key === parent.sessionKey)?.[3]?.sessionId).toBe(
    'product-owner',
  );
  const children = [];
  for (const index of [0, 1]) {
    const run = {
      ...parent,
      sessionKey: `agent:worker:subagent:workflow-${index}`,
      sessionId: `native-child-${index}`,
      runId: `child-run-${index}`,
    };
    gateway.handleEvent(
      request(run, `child-${index}`, { action: 'open', url: 'https://example.test/' }),
    );
    await vi.waitFor(() =>
      expect(
        send.mock.calls.filter(([channel]) => channel === BrowserIpc.AgentEnsureTab),
      ).toHaveLength(index + 1),
    );
    const ensured = send.mock.calls.filter(([channel]) => channel === BrowserIpc.AgentEnsureTab)[
      index
    ][1];
    const guestId = 7 + index;
    electron.guests.set(guestId, {
      id: guestId,
      getType: () => 'webview',
      isDestroyed: () => false,
      session: electron.partition,
      hostWebContents: { id: 10 },
      getTitle: () => `Child ${index}`,
      getURL: () => 'about:blank',
      loadURL: vi.fn().mockResolvedValue(undefined),
    });
    registerGuest(guestId, ensured.targetId, 'embedded', ensured.sessionId);
    await vi.waitFor(() =>
      expect(resolve).toHaveBeenCalledWith(`child-${index}`, expect.objectContaining({ ok: true })),
    );
    const scope = execute.mock.calls.find(([key]) => key === run.sessionKey)![3]!;
    children.push({ run, scope, targetId: ensured.targetId });
  }

  gateway.handleEvent({
    event: BROWSER_CONTROL_RELEASED_EVENT,
    payload: { run: parent, reason: 'settled', discardPages: true },
  });
  expect(releaseScope).toHaveBeenCalledWith('product-owner', true);
  expect(send.mock.calls.some(([channel]) => channel === BrowserIpc.AgentCloseTab)).toBe(false);
  for (const child of children)
    await expect(
      browser.executeCommand(child.run.sessionKey, { action: 'tabs' }, undefined, child.scope),
    ).resolves.toMatchObject({ tabs: [expect.objectContaining({ targetId: child.targetId })] });

  gateway.deleteSession('product-owner');
  for (const child of children) {
    expect(releaseScope).toHaveBeenCalledWith(child.scope.sessionId, true);
    expect(send).toHaveBeenCalledWith(BrowserIpc.AgentCloseTab, {
      sessionId: child.scope.sessionId,
      ownerSessionId: 'product-owner',
      targetId: child.targetId,
    });
  }
});

test.each(['abort', 'timeout'] as const)(
  'closes only the original delegated pending tab on %s even after its scope was released',
  async outcome => {
    if (outcome === 'timeout') vi.useFakeTimers();
    const send = vi.fn();
    bridge = new BrowserAgentBridge(
      send,
      () => true,
      () => null,
    );
    bridge.registerIpc();
    const controller = new AbortController();
    const pending = bridge
      .executeCommand(
        'agent:worker:subagent:pending',
        {
          action: 'open',
          url: 'https://example.test/',
        },
        controller.signal,
        {
          sessionId: 'pending-resource',
          ownerSessionId: 'original-owner',
          runId: 'pending-run',
          workspaceDir: process.cwd(),
          headlessOnly: false,
        },
      )
      .then(
        result => ({ result, error: undefined }),
        error => ({ result: undefined, error }),
      );
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        BrowserIpc.AgentEnsureTab,
        expect.objectContaining({
          sessionId: 'pending-resource',
          ownerSessionId: 'original-owner',
        }),
      ),
    );
    const targetId = send.mock.calls.find(([channel]) => channel === BrowserIpc.AgentEnsureTab)![1]
      .targetId;
    bridge.releaseExecutionScope('pending-resource', true);
    expect(send.mock.calls.some(([channel]) => channel === BrowserIpc.AgentCloseTab)).toBe(false);
    if (outcome === 'abort') controller.abort();
    else await vi.advanceTimersByTimeAsync(ENSURE_TAB_TIMEOUT_MS);

    const completed = await pending;
    expect(completed.error).toBeInstanceOf(Error);
    expect(completed.error.message).toContain(outcome === 'abort' ? 'cancelled' : 'not available');
    expect(send.mock.calls.filter(([channel]) => channel === BrowserIpc.AgentCloseTab)).toEqual([
      [
        BrowserIpc.AgentCloseTab,
        { sessionId: 'pending-resource', ownerSessionId: 'original-owner', targetId },
      ],
    ]);
  },
);

test('reports panel capacity only to the matching delegated tab request', async () => {
  const send = vi.fn();
  bridge = new BrowserAgentBridge(send, id => id === 10);
  bridge.registerIpc();
  const outcome = vi.fn();
  const pending = bridge
    .executeCommand(
      'agent:worker:subagent:pending',
      { action: 'open', url: 'https://example.test/' },
      undefined,
      {
        sessionId: 'pending-resource',
        ownerSessionId: 'original-owner',
        runId: 'pending-run',
        workspaceDir: process.cwd(),
        headlessOnly: false,
      },
    )
    .then(outcome, outcome);
  await vi.waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      BrowserIpc.AgentEnsureTab,
      expect.objectContaining({ sessionId: 'pending-resource', ownerSessionId: 'original-owner' }),
    ),
  );
  const { sessionId, targetId, profile } = send.mock.calls.find(([channel]) =>
    channel === BrowserIpc.AgentEnsureTab,
  )![1];
  const receipt = { sessionId, targetId, profile };
  const reject = electron.handlers.get(BrowserIpc.AgentTabCapacityRejected)!;
  reject({ ...trustedEvent(), senderFrame: { processId: 2, routingId: -1 } }, receipt);
  reject(trustedEvent(), { ...receipt, sessionId: 'original-owner' });
  reject(trustedEvent(), { ...receipt, profile: 'imported' });
  reject(trustedEvent(), { ...receipt, targetId: 'different-page' });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(outcome).not.toHaveBeenCalled();

  reject(trustedEvent(), receipt);
  await pending;
  expect(outcome).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    message: expect.stringContaining('tab limit'),
  }));
  expect(send).not.toHaveBeenCalledWith(BrowserIpc.AgentCloseTab, expect.anything());
});

test('rechecks a delegated plugin epoch after the renderer ACK before creating a page', async () => {
  const send = vi.fn();
  let active = true;
  bridge = new BrowserAgentBridge(
    send,
    () => true,
    () => null,
    true,
  );
  bridge.registerIpc();
  const pending = bridge
    .executeCommand(
      'agent:worker:subagent:work',
      { action: 'open', url: 'https://example.test/' },
      undefined,
      {
        sessionId: 'resource',
        ownerSessionId: 'owner',
        runId: 'run',
        workspaceDir: process.cwd(),
        headlessOnly: false,
        assertCurrent: () => {
          if (!active) throw new Error('Source plugin retired');
        },
      },
    )
    .then(
      result => ({ result, error: undefined }),
      error => ({ result: undefined, error }),
    );
  await vi.waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      BrowserIpc.AgentInteractionState,
      expect.objectContaining({ sessionId: 'resource', busy: true }),
    ),
  );
  const interaction = send.mock.calls.find(
    ([channel, value]) => channel === BrowserIpc.AgentInteractionState && value.busy,
  )![1];
  active = false;
  electron.handlers.get(BrowserIpc.AgentInteractionReady)?.(trustedEvent(), {
    sessionId: 'resource',
    targetId: BROWSER_AGENT_PANEL_TARGET_ID,
    profile: 'embedded',
    operationId: interaction.operationId,
  });
  const outcome = await pending;
  expect(outcome.error).toBeInstanceOf(Error);
  expect(outcome.error.message).toContain('Source plugin retired');
  expect(outcome.result).toBeUndefined();
  expect(send.mock.calls.some(([channel]) => channel === BrowserIpc.AgentEnsureTab)).toBe(false);
});

test.each([false, true])(
  'settles pending and queued interactions when a parallel command closes the page (ACK during close: %s)',
  async acknowledgeOnClose => {
    let tabInteraction: BrowserAgentInteractionState | undefined;
    const sendToRenderer = vi.fn((channel: string, state: unknown) => {
      const acknowledge = electron.handlers.get(BrowserIpc.AgentInteractionReady);
      if (channel === BrowserIpc.AgentCloseTab && acknowledgeOnClose) {
        acknowledge?.(trustedEvent(), tabInteraction);
      }
      if (channel !== BrowserIpc.AgentInteractionState) return;
      const interaction = state as BrowserAgentInteractionState;
      if (!interaction.busy) return;
      if (interaction.targetId === BROWSER_AGENT_PANEL_TARGET_ID) {
        acknowledge?.(trustedEvent(), interaction);
      } else {
        tabInteraction = interaction;
      }
    });
    bridge = new BrowserAgentBridge(sendToRenderer, () => true, () => null, true);
    bridge.registerIpc();
    const loadURL = vi.fn().mockResolvedValue(undefined);
    electron.guests.set(7, {
      id: 7,
      getType: () => 'webview',
      isDestroyed: () => false,
      session: electron.partition,
      hostWebContents: { id: 10 },
      getURL: () => 'about:blank',
      loadURL,
    });
    registerGuest(7);

    const onNavigateError = vi.fn();
    const navigation = bridge.executeCommand('justdo:session-1', {
      action: 'navigate', targetId: 'embedded-1', url: 'https://example.com/',
    });
    void navigation.catch(onNavigateError);
    await vi.waitFor(() => expect(tabInteraction).toMatchObject({ targetId: 'embedded-1' }));
    const onQueuedNavigateError = vi.fn();
    const queuedNavigation = bridge.executeCommand('justdo:session-1', {
      action: 'navigate', targetId: 'embedded-1', url: 'https://example.com/next',
    });
    void queuedNavigation.catch(onQueuedNavigateError);

    await expect(bridge.executeCommand('justdo:session-1', {
      action: 'close', targetId: 'embedded-1',
    })).resolves.toMatchObject({ ok: true });
    await vi.waitFor(() => {
      const unavailable = new Error('The browser page is no longer available.');
      expect(onNavigateError).toHaveBeenCalledWith(unavailable);
      expect(onQueuedNavigateError).toHaveBeenCalledWith(unavailable);
    });
    expect(loadURL).not.toHaveBeenCalled();
  },
);

test('keeps a shared panel lock ready when the first concurrent caller is cancelled', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(
    sendToRenderer,
    () => true,
    () => null,
    true,
  );
  bridge.registerIpc();
  for (const [id, targetId] of [
    [7, 'embedded-1'],
    [8, 'embedded-2'],
  ] as const) {
    electron.guests.set(id, {
      id,
      getType: () => 'webview',
      isDestroyed: () => false,
      session: electron.partition,
      hostWebContents: { id: 10 },
      getTitle: () => targetId,
      getURL: () => `https://example.com/${targetId}`,
      focus: vi.fn(),
      loadURL: vi.fn().mockResolvedValue(undefined),
      executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue({
        title: targetId,
        url: 'https://example.com/selected',
        text: '',
        elements: [],
      }),
    });
    registerGuest(id, targetId);
  }
  const firstController = new AbortController();
  const first = bridge.executeCommand(
    'justdo:session-1',
    { action: 'focus', targetId: 'embedded-1' },
    firstController.signal,
  );
  const second = bridge.executeCommand('justdo:session-1', {
    action: 'focus',
    targetId: 'embedded-2',
  });
  await vi.waitFor(() =>
    expect(
      sendToRenderer.mock.calls.filter(
        call =>
          call[0] === BrowserIpc.AgentInteractionState &&
          call[1]?.targetId === BROWSER_AGENT_PANEL_TARGET_ID &&
          call[1]?.busy === true,
      ),
    ).toHaveLength(1),
  );
  firstController.abort(new Error('cancel first'));
  await expect(first).rejects.toThrow('Browser request was cancelled');

  const interaction = sendToRenderer.mock.calls.find(
    call =>
      call[0] === BrowserIpc.AgentInteractionState &&
      call[1]?.targetId === BROWSER_AGENT_PANEL_TARGET_ID &&
      call[1]?.busy === true,
  )?.[1] as { operationId: string };
  electron.handlers.get(BrowserIpc.AgentInteractionReady)?.(trustedEvent(), {
    sessionId: 'session-1',
    targetId: BROWSER_AGENT_PANEL_TARGET_ID,
    profile: 'embedded',
    operationId: interaction.operationId,
  });

  await expect(second).resolves.toMatchObject({ ok: true, targetId: 'embedded-2' });
  expect(electron.guests.get(7)?.focus).not.toHaveBeenCalled();
  expect(electron.guests.get(8)?.focus).not.toHaveBeenCalled();
  sendToRenderer.mockImplementation((channel, state) => {
    if (channel === BrowserIpc.AgentInteractionState && state.busy)
      queueMicrotask(() =>
        electron.handlers.get(BrowserIpc.AgentInteractionReady)?.(trustedEvent(), state),
      );
  });
  await bridge.executeCommand('justdo:session-1', {
    action: 'navigate',
    url: 'https://example.com/selected',
  });
  expect(electron.guests.get(8)?.loadURL).toHaveBeenCalledExactlyOnceWith(
    'https://example.com/selected',
  );
  expect(electron.guests.get(7)?.loadURL).not.toHaveBeenCalled();
});

test('rejects a cross-profile panel operation while the user annotates this session', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(
    sendToRenderer,
    () => true,
    () => null,
    true,
  );
  bridge.registerIpc();
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Embedded',
    getURL: () => 'https://example.com/',
  });
  registerGuest(7);
  electron.handlers.get(BrowserIpc.UserInteractionState)?.(trustedEvent(), {
    sessionId: 'session-1',
    targetId: 'embedded-1',
    profile: 'embedded',
    busy: true,
  });

  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'importprofile',
      into: 'imported',
    }),
  ).rejects.toThrow('user is annotating');
  expect(sendToRenderer).not.toHaveBeenCalledWith(
    BrowserIpc.AgentInteractionState,
    expect.objectContaining({ targetId: BROWSER_AGENT_PANEL_TARGET_ID, busy: true }),
  );
});

test('routes concurrent sibling keyboard input to separate guests without selecting a sidebar tab', async () => {
  const send = vi.fn();
  bridge = new BrowserAgentBridge(send, () => true);
  bridge.registerIpc();
  const children = ['a', 'b'].map((name, index) => {
    const id = 7 + index;
    const targetId = `page-${name}`;
    const sessionId = `resource-${name}`;
    const sendCommand = vi.fn().mockResolvedValue(undefined);
    const focus = vi.fn();
    const sendInputEvent = vi.fn(() => expect(bridge!.isAutomatingGuest(id)).toBe(true));
    electron.guests.set(id, {
      id,
      getType: () => 'webview',
      isDestroyed: () => false,
      session: electron.partition,
      hostWebContents: { id: 10 },
      getTitle: () => name,
      getURL: () => 'https://example.test/',
      focus,
      sendInputEvent,
      debugger: {
        isAttached: vi.fn(() => false),
        attach: vi.fn(),
        detach: vi.fn(),
        on: vi.fn(),
        off: vi.fn(),
        sendCommand,
      },
    });
    registerGuest(id, targetId, 'embedded', sessionId);
    return {
      key: `agent:worker:subagent:${name}`,
      scope: {
        sessionId,
        ownerSessionId: 'product-owner',
        runId: `run-${name}`,
        workspaceDir: process.cwd(),
        headlessOnly: false,
      },
      targetId,
      sendCommand,
      focus,
      sendInputEvent,
    };
  });
  await Promise.all(
    children.map((child, index) =>
      bridge!.executeCommand(
        child.key,
        {
          action: 'act',
          request: {
            kind: 'press',
            targetId: child.targetId,
            key: index ? 'Escape' : 'Enter',
            delayMs: 30,
          },
        },
        undefined,
        child.scope,
      ),
    ),
  );

  for (const [index, child] of children.entries()) {
    const key = index ? 'Escape' : 'Enter';
    expect(child.sendInputEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'keyDown', keyCode: key }),
    );
    expect(child.sendInputEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ keyCode: index ? 'Enter' : 'Escape' }),
    );
    expect(child.sendCommand).not.toHaveBeenCalledWith('Input.dispatchKeyEvent', expect.anything());
    expect(child.focus).not.toHaveBeenCalled();
    expect(bridge.isAutomatingGuest(7 + index)).toBe(false);
  }
  expect(send).not.toHaveBeenCalledWith(BrowserIpc.AgentEnsureTab, expect.anything());

  // Annotation is a per-resource veto; a sibling sharing its display owner keeps working.
  electron.handlers.get(BrowserIpc.UserInteractionState)?.(trustedEvent(), {
    sessionId: children[0].scope.sessionId,
    targetId: children[0].targetId,
    profile: 'embedded',
    busy: true,
  });
  await expect(
    bridge.executeCommand(
      children[0].key,
      { action: 'act', request: { kind: 'press', key: 'Enter' } },
      undefined,
      children[0].scope,
    ),
  ).rejects.toThrow('user is annotating');
  await expect(
    bridge.executeCommand(
      children[1].key,
      { action: 'act', request: { kind: 'press', key: 'Escape' } },
      undefined,
      children[1].scope,
    ),
  ).resolves.toMatchObject({ details: { pressed: 'Escape' } });
});

test('rejects page mutations while the user is annotating and resumes afterward', async () => {
  const sendInputEvent = vi.fn();
  const executeJavaScriptInIsolatedWorld = vi.fn(
    (_worldId: number, scripts: Array<{ code: string }>) => {
      const code = scripts[0]?.code ?? '';
      if (code.includes('globalThis.__justdoBrowserAgentState =')) {
        return {
          title: 'Example',
          url: 'https://example.com/',
          text: '',
          ariaNext: 1,
          elements: [],
        };
      }
      return { x: 10, y: 20, disabled: false, editable: false };
    },
  );
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Example',
    getURL: () => 'https://example.com/',
    executeJavaScriptInIsolatedWorld,
    sendInputEvent,
  });
  registerGuest(7);
  const interactionState = {
    sessionId: 'session-1',
    targetId: 'embedded-1',
    busy: true,
  };
  electron.handlers.get(BrowserIpc.UserInteractionState)?.(trustedEvent(), interactionState);

  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'act',
      request: { kind: 'click', selector: '#save' },
    }),
  ).rejects.toThrow('user is annotating');
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'snapshot' }),
  ).resolves.toMatchObject({ details: { ok: true } });
  expect(sendInputEvent).not.toHaveBeenCalled();

  electron.handlers.get(BrowserIpc.UserInteractionState)?.(trustedEvent(), {
    ...interactionState,
    busy: false,
  });
  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'act',
      request: { kind: 'click', selector: '#save' },
    }),
  ).resolves.toMatchObject({ details: { clicked: '#save' } });
});

test('rechecks the user annotation lock after a mutating command leaves the queue', async () => {
  let releaseSnapshot!: (value: unknown) => void;
  const snapshotResult = new Promise(resolve => {
    releaseSnapshot = resolve;
  });
  const executeJavaScriptInIsolatedWorld = vi.fn().mockReturnValue(snapshotResult);
  const loadURL = vi.fn().mockResolvedValue(undefined);
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Example',
    getURL: () => 'https://example.com/',
    executeJavaScriptInIsolatedWorld,
    loadURL,
  });
  registerGuest(7);

  const first = bridge.executeCommand('justdo:session-1', { action: 'snapshot' });
  await vi.waitFor(() => expect(executeJavaScriptInIsolatedWorld).toHaveBeenCalled());
  const queuedNavigation = bridge.executeCommand('justdo:session-1', {
    action: 'navigate',
    targetUrl: 'https://example.com/next',
  });
  electron.handlers.get(BrowserIpc.UserInteractionState)?.(trustedEvent(), {
    sessionId: 'session-1',
    targetId: 'embedded-1',
    busy: true,
  });
  releaseSnapshot({
    title: 'Example',
    url: 'https://example.com/',
    text: '',
    crossOriginFrames: [],
    elements: [],
  });

  await expect(first).resolves.toMatchObject({ details: { ok: true } });
  await expect(queuedNavigation).rejects.toThrow('user is annotating');
  expect(loadURL).not.toHaveBeenCalled();
});

test('locks the live page while navigation is in progress', async () => {
  let finishNavigation!: () => void;
  const loadURL = vi.fn().mockImplementation(
    () =>
      new Promise<void>(resolve => {
        finishNavigation = resolve;
      }),
  );
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(
    sendToRenderer,
    () => true,
    () => null,
    true,
  );
  bridge.registerIpc();
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Example',
    getURL: () => 'https://example.com/',
    loadURL,
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue({
      title: 'Next',
      url: 'https://example.com/next',
      text: '',
      crossOriginFrames: [],
      elements: [],
    }),
  });
  registerGuest(7);

  const pending = bridge.executeCommand('justdo:session-1', {
    action: 'navigate',
    targetUrl: 'https://example.com/next',
  });
  await vi.waitFor(() =>
    expect(sendToRenderer).toHaveBeenCalledWith(
      BrowserIpc.AgentInteractionState,
      expect.objectContaining({
        sessionId: 'session-1',
        targetId: BROWSER_AGENT_PANEL_TARGET_ID,
        profile: 'embedded',
        busy: true,
        operationId: expect.any(String),
      }),
    ),
  );
  expect(loadURL).not.toHaveBeenCalled();
  const panelInteraction = sendToRenderer.mock.calls.find(
    call =>
      call[0] === BrowserIpc.AgentInteractionState &&
      call[1]?.busy === true &&
      call[1]?.targetId === BROWSER_AGENT_PANEL_TARGET_ID,
  )?.[1] as { operationId: string };
  electron.handlers.get(BrowserIpc.AgentInteractionReady)?.(trustedEvent(), {
    sessionId: 'session-1',
    targetId: BROWSER_AGENT_PANEL_TARGET_ID,
    profile: 'embedded',
    operationId: panelInteraction.operationId,
  });
  await vi.waitFor(() =>
    expect(sendToRenderer).toHaveBeenCalledWith(
      BrowserIpc.AgentInteractionState,
      expect.objectContaining({
        sessionId: 'session-1',
        targetId: 'embedded-1',
        profile: 'embedded',
        busy: true,
        operationId: expect.any(String),
      }),
    ),
  );
  const tabInteraction = sendToRenderer.mock.calls.find(
    call =>
      call[0] === BrowserIpc.AgentInteractionState &&
      call[1]?.busy === true &&
      call[1]?.targetId === 'embedded-1',
  )?.[1] as { operationId: string };
  electron.handlers.get(BrowserIpc.AgentInteractionReady)?.(trustedEvent(), {
    sessionId: 'session-1',
    targetId: 'embedded-1',
    profile: 'embedded',
    operationId: tabInteraction.operationId,
  });
  await vi.waitFor(() => expect(loadURL).toHaveBeenCalledOnce());
  finishNavigation();
  await expect(pending).resolves.toMatchObject({ details: { ok: true } });
  expect(sendToRenderer).toHaveBeenCalledWith(
    BrowserIpc.AgentInteractionState,
    expect.objectContaining({
      sessionId: 'session-1',
      targetId: 'embedded-1',
      profile: 'embedded',
      busy: false,
      operationId: tabInteraction.operationId,
    }),
  );
  expect(sendToRenderer).toHaveBeenLastCalledWith(
    BrowserIpc.AgentInteractionState,
    expect.objectContaining({
      sessionId: 'session-1',
      targetId: BROWSER_AGENT_PANEL_TARGET_ID,
      profile: 'embedded',
      busy: false,
      operationId: panelInteraction.operationId,
    }),
  );
});

test('manual handoff waits for navigation to settle and rejects stale or foreign releases', async () => {
  let finish!: () => void;
  const navigation = new Promise<void>(resolve => {
    finish = resolve;
  });
  const loadURL = vi.fn(() => navigation);
  const stop = vi.fn();
  bridge = new BrowserAgentBridge(vi.fn(), id => id === 10);
  bridge.registerIpc();
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Example',
    getURL: () => 'https://example.com/',
    loadURL,
    stop,
  });
  registerGuest(7);
  const invoke = (action: string, token?: string, sender = 10) =>
    electron.handlers.get(BrowserInterventionIpc)!(trustedEvent(sender), {
      action,
      token,
      sessionId: 'session-1',
      targetId: 'embedded-1',
      profile: 'embedded',
    }) as unknown as BrowserInterventionResult;
  const pending = bridge.executeCommand('justdo:session-1', {
    action: 'navigate',
    url: 'https://example.com/next',
  });
  const rejected = expect(pending).rejects.toThrow('cancelled');
  await vi.waitFor(() => expect(loadURL).toHaveBeenCalledOnce());
  expect(invoke('begin', undefined, 99).success).toBe(false);
  const hold = invoke('begin');
  if (!hold.success || !hold.value) throw new Error('missing hold');
  await rejected;
  expect(stop).toHaveBeenCalledOnce();
  const token = hold.value.token;
  expect(invoke('confirmStop', token)).toMatchObject({ value: { phase: 'stopping' } });
  expect(invoke('resume', token)).toEqual({ success: false, error: 'busy' });
  await expect(bridge.executeCommand('justdo:session-1', { action: 'tabs' })).rejects.toThrow(
    'manually operating',
  );
  finish();
  await vi.waitFor(() => expect(invoke('read')).toMatchObject({ value: { phase: 'manual' } }));
  expect(invoke('resume', 'old-token')).toEqual({ success: false, error: 'stale' });
  expect(invoke('resume', token)).toMatchObject({ value: { phase: 'resuming' } });
  expect(invoke('resume', token)).toEqual({ success: false, error: 'busy' });
  expect(invoke('complete', token)).toEqual({ success: true, value: null });
});

test('the owning renderer can recover a hold after its last guest closes', () => {
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Example',
    getURL: () => 'https://example.com/',
  });
  registerGuest(7);
  const invoke = (action: string, token?: string, sender = 10, targetId = 'embedded-1') =>
    electron.handlers.get(BrowserInterventionIpc)!(trustedEvent(sender), {
      action,
      token,
      sessionId: 'session-1',
      targetId,
      profile: 'embedded',
    }) as unknown as BrowserInterventionResult;
  const first = invoke('begin');
  if (!first.success || !first.value) throw new Error('missing hold');
  electron.guests.delete(7);
  const target = BROWSER_AGENT_PANEL_TARGET_ID;
  expect(invoke('read', undefined, 10, target)).toMatchObject({ value: first.value });
  for (const action of ['read', 'begin', 'confirmStop', 'resume', 'complete']) {
    expect(invoke(action, first.value.token, 99, target)).toEqual({
      success: false,
      error: 'unavailable',
    });
  }
  const renewed = invoke('begin', undefined, 10, target);
  if (!renewed.success || !renewed.value) throw new Error('missing renewed hold');
  expect(invoke('confirmStop', first.value.token, 10, target)).toEqual({
    success: false,
    error: 'stale',
  });
  const token = renewed.value.token;
  expect(invoke('confirmStop', token, 10, target)).toMatchObject({ value: { phase: 'manual' } });
  expect(invoke('resume', token, 10, target)).toMatchObject({ value: { phase: 'resuming' } });
  expect(invoke('complete', token, 10, target)).toEqual({ success: true, value: null });
  expect(invoke('read', undefined, 10, target)).toEqual({ success: true, value: null });
  expect(invoke('begin', undefined, 10, target)).toEqual({ success: false, error: 'unavailable' });
});

test('a replacement window can recover a hold only after its former owner is destroyed', () => {
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  let ownerDestroyed = false;
  electron.guests.set(10, { isDestroyed: () => ownerDestroyed });
  electron.guests.set(99, { isDestroyed: () => false });
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Example',
    getURL: () => 'https://example.com/',
  });
  registerGuest(7);
  const invoke = (action: string, sender = 10, targetId = 'embedded-1') =>
    electron.handlers.get(BrowserInterventionIpc)!(trustedEvent(sender), {
      action,
      sessionId: 'session-1',
      targetId,
      profile: 'embedded',
    }) as unknown as BrowserInterventionResult;
  const hold = invoke('begin');
  electron.guests.set(8, {
    ...electron.guests.get(7),
    id: 8,
    hostWebContents: { id: 99 },
  });
  electron.handlers.get(BrowserIpc.AgentRegisterTab)!(trustedEvent(99), {
    sessionId: 'session-1',
    targetId: 'replacement',
    webContentsId: 8,
    profile: 'embedded',
  });
  expect(invoke('read', 99, 'replacement')).toEqual({ success: false, error: 'unavailable' });
  ownerDestroyed = true;
  expect(invoke('read', 99, BROWSER_AGENT_PANEL_TARGET_ID)).toEqual({
    success: false,
    error: 'unavailable',
  });
  expect(invoke('read', 99, 'replacement')).toEqual(hold);
  expect(invoke('read', 10)).toEqual({ success: false, error: 'unavailable' });
});

test('cleanup failure cannot retain a finished browser operation in the intervention drain', async () => {
  let finish!: () => void;
  const navigation = new Promise<void>(resolve => {
    finish = resolve;
  });
  const loadURL = vi.fn(() => navigation);
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Example',
    getURL: () => 'https://example.com/',
    loadURL,
    stop: vi.fn(),
  });
  registerGuest(7);
  const invoke = (action: string, token?: string) =>
    electron.handlers.get(BrowserInterventionIpc)!(trustedEvent(), {
      action,
      token,
      sessionId: 'session-1',
      targetId: 'embedded-1',
      profile: 'embedded',
    }) as unknown as BrowserInterventionResult;
  const pending = bridge.executeCommand('justdo:session-1', {
    action: 'navigate',
    url: 'https://example.com/next',
  });
  const rejection = expect(pending).rejects.toThrow('cancelled');
  await vi.waitFor(() => expect(loadURL).toHaveBeenCalledOnce());
  const cleanup = vi
    .spyOn(
      bridge as unknown as { clearInterventionActions: () => void },
      'clearInterventionActions',
    )
    .mockImplementation(() => {
      throw new Error('guest cleanup failed');
    });
  expect(invoke('begin').success).toBe(false);
  await rejection;
  const hold = invoke('read');
  if (!hold.success || !hold.value) throw new Error('missing hold');
  invoke('confirmStop', hold.value.token);
  finish();
  await vi.waitFor(() => expect(invoke('read')).toMatchObject({ value: { phase: 'manual' } }));
  cleanup.mockRestore();
});

test('cancels an in-flight page action without committing its result', async () => {
  let finishNavigation!: () => void;
  const navigation = new Promise<void>(resolve => {
    finishNavigation = resolve;
  });
  const getTitle = vi.fn(() => 'Should not be returned');
  const stop = vi.fn();
  const loadURL = vi.fn(() => navigation);
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle,
    getURL: () => 'https://example.com/',
    loadURL,
    stop,
  });
  registerGuest(7);
  const controller = new AbortController();

  const pending = bridge.executeCommand(
    'justdo:session-1',
    { action: 'navigate', url: 'https://example.com/next' },
    controller.signal,
  );
  await vi.waitFor(() => expect(loadURL).toHaveBeenCalledOnce());
  controller.abort();
  await expect(pending).rejects.toThrow('cancelled');
  expect(stop).toHaveBeenCalledOnce();
  finishNavigation();
  await Promise.resolve();
  expect(getTitle).not.toHaveBeenCalled();
});

test('stops a slow trusted-input sequence promptly after cancellation', async () => {
  const sendInputEvent = vi.fn();
  const appliedTypeScripts: string[] = [];
  const executeJavaScriptInIsolatedWorld = vi
    .fn()
    .mockImplementation((_worldId: number, scripts: Array<{ code: string }>) => {
      const code = scripts[0]?.code ?? '';
      if (code.includes('__justdoBrowserAgentState =')) {
        return {
          title: 'Example',
          url: 'https://example.com/',
          text: '',
          elements: [{ ref: 'e1', tag: 'input', editable: true }],
        };
      }
      if (code.includes('const rect = element.getBoundingClientRect')) {
        return { x: 10, y: 10, disabled: false, editable: true };
      }
      if (code.includes("new view.InputEvent('input'")) {
        appliedTypeScripts.push(code);
        return true;
      }
      throw new Error('Unexpected browser script.');
    });
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getURL: () => 'https://example.com/',
    executeJavaScriptInIsolatedWorld,
    sendInputEvent,
    stop: vi.fn(),
  });
  registerGuest(7);
  await bridge.executeCommand('justdo:session-1', {
    action: 'snapshot',
  });
  const controller = new AbortController();
  const pending = bridge.executeCommand(
    'justdo:session-1',
    {
      action: 'act',
      request: { kind: 'type', ref: 'e1', text: 'hello', slowly: true, delayMs: 1_000 },
    },
    controller.signal,
  );
  await vi.waitFor(() =>
    expect(appliedTypeScripts.some(code => code.includes('const value = "h"'))).toBe(true),
  );

  controller.abort();
  await expect(pending).rejects.toThrow('cancelled');
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(sendInputEvent).not.toHaveBeenCalled();
  expect(appliedTypeScripts.some(code => code.includes('const value = "he"'))).toBe(false);
});

test.each([
  {
    request: { kind: 'clickCoords', x: 10, y: 20, delayMs: 1_000 },
    down: 'mouseDown',
    up: 'mouseUp',
  },
  {
    request: { kind: 'press', key: 'Enter', delayMs: 1_000 },
    down: 'keyDown',
    up: 'keyUp',
  },
])(
  'releases trusted input when a delayed $down action is cancelled',
  async ({ request, down, up }) => {
    const sendInputEvent = vi.fn();
    bridge = new BrowserAgentBridge(vi.fn(), () => true);
    bridge.registerIpc();
    electron.guests.set(7, {
      id: 7,
      getType: () => 'webview',
      isDestroyed: () => false,
      session: electron.partition,
      hostWebContents: { id: 10 },
      getURL: () => 'https://example.com/',
      sendInputEvent,
      stop: vi.fn(),
    });
    registerGuest(7);
    const controller = new AbortController();
    const pending = bridge.executeCommand(
      'justdo:session-1',
      { action: 'act', request },
      controller.signal,
    );
    await vi.waitFor(() =>
      expect(sendInputEvent).toHaveBeenCalledWith(expect.objectContaining({ type: down })),
    );

    controller.abort();

    await expect(pending).rejects.toThrow('cancelled');
    await vi.waitFor(() =>
      expect(sendInputEvent).toHaveBeenCalledWith(expect.objectContaining({ type: up })),
    );
    const downCalls = sendInputEvent.mock.calls.filter(call => call[0]?.type === down);
    const upCalls = sendInputEvent.mock.calls.filter(call => call[0]?.type === up);
    expect(downCalls).toHaveLength(1);
    expect(upCalls).toHaveLength(1);
    expect(sendInputEvent.mock.calls.indexOf(downCalls[0]!)).toBeLessThan(
      sendInputEvent.mock.calls.indexOf(upCalls[0]!),
    );
    if (up === 'mouseUp') {
      expect(upCalls[0]?.[0]).toMatchObject({ x: 10, y: 20, button: 'left' });
    } else {
      expect(upCalls[0]?.[0]).toMatchObject({ keyCode: 'Enter' });
    }
  },
);

test('releases a trusted drag when it is cancelled after mouse press', async () => {
  const sendInputEvent = vi.fn();
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getURL: () => 'https://example.com/',
    stop: vi.fn(),
    sendInputEvent,
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue({
      start: { x: 10, y: 20 },
      end: { x: 100, y: 120 },
    }),
  });
  registerGuest(7);
  const controller = new AbortController();
  const pending = bridge.executeCommand(
    'justdo:session-1',
    {
      action: 'act',
      request: { kind: 'drag', startSelector: '#source', endSelector: '#target' },
    },
    controller.signal,
  );
  await vi.waitFor(() =>
    expect(sendInputEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'mouseDown' })),
  );

  controller.abort();

  await expect(pending).rejects.toThrow('cancelled');
  await vi.waitFor(() =>
    expect(sendInputEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'mouseUp',
        button: 'left',
        modifiers: [],
      }),
    ),
  );
  const mouseCommands = sendInputEvent.mock.calls;
  const pressedIndex = mouseCommands.findIndex(call => call[0]?.type === 'mouseDown');
  const released = mouseCommands.filter(call => call[0]?.type === 'mouseUp');
  expect(released).toHaveLength(1);
  expect(pressedIndex).toBeGreaterThanOrEqual(0);
  expect(mouseCommands.indexOf(released[0]!)).toBeGreaterThan(pressedIndex);
  const lastDraggedPoint = mouseCommands
    .slice(0, mouseCommands.indexOf(released[0]!))
    .findLast(
      call => call[0]?.type === 'mouseMove' && call[0]?.modifiers?.includes('leftbuttondown'),
    );
  const expectedReleasePoint = lastDraggedPoint?.[0] ?? mouseCommands[pressedIndex]?.[0];
  expect(released[0]?.[0]).toEqual(
    expect.objectContaining({ x: expectedReleasePoint?.x, y: expectedReleasePoint?.y }),
  );
});

test('removes a cancelled tab waiter before a delayed guest registers', async () => {
  const sendToRenderer = vi.fn();
  const getTitle = vi.fn(() => 'Late tab');
  bridge = new BrowserAgentBridge(sendToRenderer, () => true);
  bridge.registerIpc();
  const controller = new AbortController();
  const pending = bridge.executeCommand(
    'justdo:session-1',
    { action: 'navigate', url: 'https://example.com/' },
    controller.signal,
  );
  await vi.waitFor(() =>
    expect(sendToRenderer).toHaveBeenCalledWith(
      BrowserIpc.AgentEnsureTab,
      expect.objectContaining({ sessionId: 'session-1', targetId: expect.any(String) }),
    ),
  );

  controller.abort();
  await expect(pending).rejects.toThrow('cancelled');
  electron.guests.set(7, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle,
    getURL: () => 'https://example.com/',
  });
  registerGuest(7);
  await Promise.resolve();
  expect(getTitle).not.toHaveBeenCalled();
});

test('terminates a timed-out evaluation and keeps the tab queue usable', async () => {
  let attached = false;
  const sendCommand = vi.fn(async (method: string) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame-1' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 12 };
    if (method === 'Runtime.evaluate') throw new Error('Script execution timed out');
    return undefined;
  });
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getURL: () => 'https://example.com/',
    stop: vi.fn(),
    debugger: {
      isAttached: () => attached,
      attach: vi.fn(() => {
        attached = true;
      }),
      detach: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      sendCommand,
    },
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue({
      title: 'Recovered',
      url: 'https://example.com/',
      text: '',
      elements: [],
    }),
  });
  registerGuest(7);

  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'act',
      request: { kind: 'evaluate', fn: '() => { while (true) {} }', timeoutMs: 1_000 },
    }),
  ).rejects.toThrow('timed out');
  expect(sendCommand).toHaveBeenCalledWith('Runtime.terminateExecution');

  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'snapshot' }),
  ).resolves.toMatchObject({ details: { ok: true, targetId: 'embedded-1' } });
});

test('terminates an evaluation immediately when the tool request is aborted', async () => {
  let attached = false;
  let rejectEvaluation: ((error: Error) => void) | undefined;
  const evaluation = new Promise<never>((_resolve, reject) => {
    rejectEvaluation = reject;
  });
  const sendCommand = vi.fn(async (method: string) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame-1' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 12 };
    if (method === 'Runtime.evaluate') return evaluation;
    if (method === 'Runtime.terminateExecution') {
      rejectEvaluation?.(new Error('Execution was terminated'));
    }
    return undefined;
  });
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getURL: () => 'https://example.com/',
    stop: vi.fn(),
    debugger: {
      isAttached: () => attached,
      attach: vi.fn(() => {
        attached = true;
      }),
      detach: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      sendCommand,
    },
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue({
      title: 'Recovered',
      url: 'https://example.com/',
      text: '',
      elements: [],
    }),
  });
  registerGuest(7);
  const controller = new AbortController();
  const pending = bridge.executeCommand(
    'justdo:session-1',
    { action: 'act', request: { kind: 'evaluate', fn: 'async () => await new Promise(() => {})' } },
    controller.signal,
  );
  await vi.waitFor(() =>
    expect(sendCommand).toHaveBeenCalledWith('Runtime.evaluate', expect.anything()),
  );

  controller.abort();

  await expect(pending).rejects.toThrow('cancelled');
  await vi.waitFor(() => expect(sendCommand).toHaveBeenCalledWith('Runtime.terminateExecution'));
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'snapshot' }),
  ).resolves.toMatchObject({ details: { ok: true } });
});

test('does not let a long-lived action request hold the interaction lock until timeout', async () => {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const sendToRenderer = vi.fn();
  const stop = vi.fn();
  const sendInputEvent = vi.fn((event: { type?: string }) => {
    if (event.type !== 'mouseUp') return;
    listeners.get('message')?.({}, 'Network.requestWillBeSent', {
      requestId: 'live-events',
      type: 'EventSource',
      request: { url: 'https://example.com/events', method: 'GET' },
    });
  });
  bridge = new BrowserAgentBridge(sendToRenderer, () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getURL: () => 'https://example.com/',
    sendInputEvent,
    stop,
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue({
      x: 10,
      y: 20,
      disabled: false,
      editable: false,
    }),
    debugger: {
      isAttached: vi.fn(() => false),
      attach: vi.fn(),
      detach: vi.fn(),
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) =>
        listeners.set(event, listener),
      ),
      off: vi.fn(),
      sendCommand: vi.fn().mockResolvedValue(undefined),
    },
  });
  registerGuest(7);

  const startedAt = Date.now();
  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'act',
      request: { kind: 'click', selector: '#subscribe' },
    }),
  ).resolves.toMatchObject({ details: { clicked: '#subscribe' } });

  expect(Date.now() - startedAt).toBeLessThan(2_500);
  expect(stop).not.toHaveBeenCalled();
  expect(sendToRenderer).toHaveBeenCalledWith(BrowserIpc.AgentInteractionState, {
    sessionId: 'session-1',
    targetId: 'embedded-1',
    profile: 'embedded',
    busy: false,
  });
});

test('reports a dialog opened by an act as blocked browser state', async () => {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const sendInputEvent = vi.fn((event: { type?: string }) => {
    if (event.type === 'mouseUp') {
      listeners.get('message')?.({}, 'Page.javascriptDialogOpening', {
        type: 'confirm',
        message: 'Continue?',
      });
    }
  });
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getURL: () => 'https://example.com/',
    sendInputEvent,
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue({
      x: 10,
      y: 20,
      disabled: false,
      editable: false,
    }),
    debugger: {
      isAttached: vi.fn(() => false),
      attach: vi.fn(),
      detach: vi.fn(),
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) =>
        listeners.set(event, listener),
      ),
      off: vi.fn(),
      sendCommand: vi.fn().mockResolvedValue(undefined),
    },
  });
  registerGuest(7);

  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'act',
      request: { kind: 'click', selector: '#confirm' },
    }),
  ).resolves.toMatchObject({
    details: {
      blockedByDialog: true,
      browserState: {
        dialogs: { pending: [expect.objectContaining({ type: 'confirm', message: 'Continue?' })] },
      },
    },
  });
});
