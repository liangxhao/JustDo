import { EventEmitter } from 'events';
import fs from 'fs';
import { JSDOM } from 'jsdom';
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

import { BrowserIpc } from '../../shared/browser/browser';
import { BrowserRecordingChannel } from '../../shared/browser/browserRecording';
import { BrowserAgentBridge } from './browserAgentBridge';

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
    sessionId: 'session-1',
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

test('keeps lifecycle and tab inspection actions lazy', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(sendToRenderer, () => true);
  bridge.registerIpc();

  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'status' }),
  ).resolves.toMatchObject({ running: false, tabCount: 0 });
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'doctor' }),
  ).resolves.toMatchObject({
    checks: expect.arrayContaining([
      expect.objectContaining({ id: 'embedded-page', status: 'info' }),
    ]),
    status: expect.objectContaining({ profile: 'embedded', running: false }),
  });
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'start' }),
  ).resolves.toMatchObject({ running: true });
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'tabs' }),
  ).resolves.toMatchObject({ running: true, tabs: [], tabCount: 0 });

  expect(sendToRenderer).not.toHaveBeenCalled();
});

test('binds network recording IPC to a trusted frame, the exact lease, and the registered guest', async () => {
  bridge = new BrowserAgentBridge(vi.fn(), owner => owner === 10);
  bridge.registerIpc();
  const debuggerEvents = new EventEmitter();
  let debuggerAttached = false;
  const url = 'https://example.test/';
  electron.guests.set(100, {
    id: 100,
    getType: () => 'webview',
    isDestroyed: () => false,
    getURL: () => url,
    hostWebContents: { id: 10 },
    debugger: Object.assign(debuggerEvents, {
      isAttached: () => debuggerAttached,
      attach: () => { debuggerAttached = true; },
      detach: () => { debuggerAttached = false; },
      sendCommand: vi.fn(async (method: string) => method === 'Page.getFrameTree'
        ? { frameTree: { frame: { id: 'root', loaderId: 'loader', url } } }
        : {}),
    }),
  });
  registerGuest(100);
  const event = trustedEvent();
  const lease = { recordingId: 'recording-1', sessionId: 'session-1', profile: 'embedded' };
  const apply = electron.handlers.get(BrowserRecordingChannel.Network)!;
  const start = {
    lease, sequence: 1, action: 'start',
    page: { resourceSessionId: 'session-1', targetId: 'embedded-1', expectedWebContentsId: 100 },
  };

  expect(await apply(event, start)).toEqual({ status: 'denied' });
  expect(await electron.handlers.get(BrowserRecordingChannel.Lease)!(event, { ...lease, acquire: true })).toBe(true);
  expect(await apply({ ...event, senderFrame: { processId: 20, routingId: 31 } }, start)).toEqual({ status: 'denied' });
  expect(await apply(event, { ...start, lease: { ...lease, sessionId: 'other-session' } })).toEqual({ status: 'denied' });
  expect(await apply(event, start)).toMatchObject({ status: 'ready', segmentId: 1 });

  // Closed guests may still yield the already-authorized sealed review snapshot.
  electron.handlers.get(BrowserIpc.AgentUnregisterTab)!(event, { sessionId: 'session-1', targetId: 'embedded-1' });
  expect(await apply(event, { lease, sequence: 2, action: 'finish', requestedAtMs: Date.now() }))
    .toMatchObject({ status: 'finished', snapshot: { entries: [], coverage: ['detached'] } });
  await electron.handlers.get(BrowserRecordingChannel.Lease)!(event, { ...lease, acquire: false });
  expect(await apply(event, { lease, sequence: 3, action: 'finish', requestedAtMs: Date.now() })).toEqual({ status: 'denied' });
});

test('retains main operator ownership for its exact workspace host and revokes it on reset', async () => {
  let allowedHost: number | null = 50;
  bridge = new BrowserAgentBridge(
    vi.fn(),
    owner => owner === 10,
    () => null,
    false,
    (owner, host) => owner === 10 && host === allowedHost,
  );
  bridge.registerIpc();
  electron.guests.set(100, {
    id: 100,
    hostWebContents: { id: 50 },
    getType: () => 'webview',
    isDestroyed: () => false,
    getURL: () => 'https://example.test/',
    getTitle: () => 'Workspace browser',
    session: electron.partition,
    once: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
  });
  registerGuest(100);
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'tabs' }),
  ).resolves.toMatchObject({ tabCount: 1 });
  allowedHost = null;
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'tabs' }),
  ).resolves.toMatchObject({ tabCount: 0 });
});

test('opens, labels, resolves, and closes a distinct internal tab', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(sendToRenderer, () => true);
  bridge.registerIpc();

  const pending = bridge.executeCommand('justdo:session-1', {
    action: 'open',
    targetUrl: 'https://example.com/report',
    label: 'report',
  });
  await vi.waitFor(() =>
    expect(sendToRenderer).toHaveBeenCalledWith(
      BrowserIpc.AgentEnsureTab,
      expect.objectContaining({
        sessionId: 'session-1',
        targetId: expect.any(String),
        label: 'report',
      }),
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
    getTitle: () => 'Report',
    getURL: () => 'https://example.com/report',
    loadURL: vi.fn().mockResolvedValue(undefined),
  });
  registerGuest(7, targetId);

  await expect(pending).resolves.toMatchObject({
    ok: true,
    suggestedTargetId: 'report',
    tabId: 't1',
    label: 'report',
    targetId,
  });
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'close', targetId: 'report' }),
  ).resolves.toEqual({ ok: true, targetId });
  expect(sendToRenderer).toHaveBeenCalledWith(BrowserIpc.AgentCloseTab, {
    sessionId: 'session-1',
    targetId,
  });
});

test('serializes the first open with a parallel navigation to the same guest', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(sendToRenderer, () => true);
  bridge.registerIpc();
  const firstUrl = 'https://example.com/first';
  const nextUrl = 'https://example.com/next';
  const opening = bridge.executeCommand('justdo:session-1', {
    action: 'open', url: firstUrl,
  });
  await vi.waitFor(() => expect(sendToRenderer).toHaveBeenCalledWith(
    BrowserIpc.AgentEnsureTab, expect.objectContaining({ targetId: expect.any(String) }),
  ));
  const targetId = sendToRenderer.mock.calls.find(
    ([channel]) => channel === BrowserIpc.AgentEnsureTab,
  )![1].targetId;
  let url = 'about:blank';
  let finishFirstLoad!: () => void;
  const firstLoad = new Promise<void>(resolve => { finishFirstLoad = resolve; });
  const guest = Object.assign(new EventEmitter(), {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Report',
    getURL: () => url,
    loadURL: vi.fn(async (value: string) => {
      url = value;
      if (value === firstUrl) await firstLoad;
    }),
    executeJavaScriptInIsolatedWorld: vi.fn(async () => ({
      title: 'Report', url, text: '', elements: [],
    })),
  });
  electron.guests.set(7, guest);
  registerGuest(7, targetId);
  await vi.waitFor(() => expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith(firstUrl));

  const navigating = bridge.executeCommand('justdo:session-1', {
    action: 'navigate', targetId, url: nextUrl,
  });
  // Drain the second command's admission microtasks while the first actual
  // navigation remains pending; neither command waits for a fixed delay.
  await new Promise<void>(resolve => setImmediate(resolve));
  const loadsBeforeFirstCompletion = guest.loadURL.mock.calls.map(([value]) => value);
  finishFirstLoad();
  const [firstResult, nextResult] = await Promise.all([opening, navigating]);

  expect(loadsBeforeFirstCompletion).toEqual([firstUrl]);
  expect(firstResult).toMatchObject({ ok: true, targetId, url: firstUrl });
  expect(nextResult).toMatchObject({
    details: expect.objectContaining({ ok: true, targetId, url: nextUrl }),
  });
  expect(guest.loadURL.mock.calls.map(([value]) => value)).toEqual([firstUrl, nextUrl]);
});

test('rechecks manual protection when a first open reaches its guest queue', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(sendToRenderer, () => true);
  bridge.registerIpc();
  const opening = bridge.executeCommand('justdo:session-1', {
    action: 'open', url: 'https://example.com/open',
  }).catch(error => error as Error);
  await vi.waitFor(() => expect(sendToRenderer).toHaveBeenCalledWith(
    BrowserIpc.AgentEnsureTab, expect.objectContaining({ targetId: expect.any(String) }),
  ));
  const targetId = sendToRenderer.mock.calls.find(
    ([channel]) => channel === BrowserIpc.AgentEnsureTab,
  )![1].targetId;
  let url = 'about:blank';
  let loading = true;
  let finishNavigation!: () => void;
  const navigation = new Promise<void>(resolve => { finishNavigation = resolve; });
  const guest = Object.assign(new EventEmitter(), {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    isLoadingMainFrame: () => loading,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Report',
    getURL: () => url,
    loadURL: vi.fn(async (value: string) => { url = value; await navigation; }),
  });
  electron.guests.set(7, guest);
  registerGuest(7, targetId);
  await vi.waitFor(() => expect(guest.listenerCount('did-stop-loading')).toBe(1));
  const navigating = bridge.executeCommand('justdo:session-1', {
    action: 'navigate', targetId, url: 'https://example.com/direct',
  }).catch(error => error as Error);
  await vi.waitFor(() => expect(guest.listenerCount('did-stop-loading')).toBe(2));
  loading = false;
  guest.emit('did-stop-loading');
  await vi.waitFor(() => expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith('https://example.com/direct'));

  electron.handlers.get(BrowserIpc.UserInteractionState)!(trustedEvent(), {
    sessionId: 'session-1', targetId, busy: true,
  });
  finishNavigation();
  const [opened, navigated] = await Promise.all([opening, navigating]);

  expect(opened).toBeInstanceOf(Error);
  expect((opened as Error).message).toContain('user is annotating');
  expect(navigated).toBeInstanceOf(Error);
  expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith('https://example.com/direct');
});

test.each([
  { action: 'open', urlField: 'url', outcome: 'loaded' },
  { action: 'open', urlField: 'targetUrl', outcome: 'loaded' },
  { action: 'navigate', urlField: 'url', outcome: 'loaded' },
  { action: 'open', urlField: 'url', outcome: 'withdrawn' },
  { action: 'open', urlField: 'url', outcome: 'replaced' },
  { action: 'open', urlField: 'url', outcome: 'cancelled' },
])(
  'keeps first $action $outcome with $urlField during guest initialization',
  async ({ action, urlField, outcome }) => {
    const sendToRenderer = vi.fn();
    bridge = new BrowserAgentBridge(sendToRenderer, () => true);
    bridge.registerIpc();
    const requestedUrl = 'https://example.com/report';
    const controller = new AbortController();
    const pending = bridge.executeCommand(
      'justdo:session-1',
      { action, [urlField]: requestedUrl },
      controller.signal,
    );
    await vi.waitFor(() =>
      expect(sendToRenderer).toHaveBeenCalledWith(
        BrowserIpc.AgentEnsureTab,
        expect.objectContaining({ targetId: expect.any(String) }),
      ),
    );
    const targetId = sendToRenderer.mock.calls.find(
      ([channel]) => channel === BrowserIpc.AgentEnsureTab,
    )![1].targetId;
    let url = 'about:blank';
    let loading = true;
    const guest = Object.assign(new EventEmitter(), {
      id: 7,
      getType: () => 'webview',
      isDestroyed: () => false,
      isLoadingMainFrame: () => loading,
      session: electron.partition,
      hostWebContents: { id: 10 },
      getTitle: () => (url === requestedUrl ? 'Report' : 'about:blank'),
      getURL: () => url,
      loadURL: vi.fn(async (value: string) => {
        url = value;
      }),
      executeJavaScriptInIsolatedWorld: vi.fn(async () => ({
        title: 'Report', url, text: '', elements: [],
      })),
    });
    electron.guests.set(7, guest);
    registerGuest(7, targetId);
    await vi.waitFor(() => expect(guest.listenerCount('did-stop-loading')).toBeGreaterThan(0));
    guest.emit('did-finish-load');
    expect(guest.loadURL).not.toHaveBeenCalled();
    if (outcome === 'cancelled') {
      const failure = expect(pending).rejects.toThrow('cancelled');
      controller.abort();
      await failure;
      expect(guest.loadURL).not.toHaveBeenCalled();
      return;
    }
    if (outcome === 'withdrawn') {
      electron.handlers.get(BrowserIpc.AgentUnregisterTab)!(trustedEvent(), {
        sessionId: 'session-1',
        targetId,
      });
    } else if (outcome === 'replaced') {
      electron.guests.set(8, { ...guest, id: 8 });
      registerGuest(8, targetId);
    }
    loading = false;
    guest.emit('did-stop-loading');
    if (outcome === 'withdrawn' || outcome === 'replaced') {
      await expect(pending).rejects.toThrow('no longer available');
      expect(guest.loadURL).not.toHaveBeenCalled();
      return;
    }
    const result = await pending;
    expect(action === 'navigate' ? (result as { details: unknown }).details : result).toMatchObject({
      ok: true,
      targetId,
      url: requestedUrl,
      title: 'Report',
    });
    expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith(requestedUrl);
    expect(
      sendToRenderer.mock.calls.filter(([channel]) => channel === BrowserIpc.AgentEnsureTab),
    ).toHaveLength(1);
  },
);

test.each([
  { initialUrl: 'about:blank', outcome: 'loaded' },
  { initialUrl: 'about:blank', outcome: 'withdrawn' },
  { initialUrl: 'about:blank', outcome: 'cancelled' },
  { initialUrl: 'https://example.com/old', outcome: 'loaded' },
])('navigates an existing loading target without bootstrap bypass or replay: %j', async ({ initialUrl, outcome }) => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(sendToRenderer, () => true);
  bridge.registerIpc();
  let url = initialUrl;
  let loading = true;
  const guest = Object.assign(new EventEmitter(), {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    isLoadingMainFrame: () => loading,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Report',
    getURL: () => url,
    loadURL: vi.fn(async (value: string) => {
      url = value;
      loading = false;
    }),
    executeJavaScriptInIsolatedWorld: vi.fn(async () => ({
      title: 'Report', url, text: '', elements: [],
    })),
  });
  electron.guests.set(7, guest);
  registerGuest(7, 'existing');
  const controller = new AbortController();
  const pending = bridge.executeCommand('justdo:session-1', {
    action: 'navigate', targetId: 'existing', url: 'https://example.com/report',
  }, controller.signal);
  if (initialUrl === 'about:blank') {
    await vi.waitFor(() => expect(guest.listenerCount('did-stop-loading')).toBeGreaterThan(0));
    guest.emit('did-finish-load');
    expect(guest.loadURL).not.toHaveBeenCalled();
    if (outcome === 'cancelled') {
      const failure = expect(pending).rejects.toThrow('cancelled');
      controller.abort();
      await failure;
      expect(guest.loadURL).not.toHaveBeenCalled();
      return;
    }
    if (outcome === 'withdrawn') electron.handlers.get(BrowserIpc.AgentUnregisterTab)!(trustedEvent(), {
      sessionId: 'session-1', targetId: 'existing',
    });
    loading = false;
    guest.emit('did-stop-loading');
  }
  if (outcome === 'withdrawn') {
    await expect(pending).rejects.toThrow('no longer available');
    expect(guest.loadURL).not.toHaveBeenCalled();
    return;
  }
  await expect(pending).resolves.toMatchObject({
    details: expect.objectContaining({ url: 'https://example.com/report', targetId: 'existing' }),
  });
  expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith('https://example.com/report');
  expect(sendToRenderer.mock.calls.some(([channel]) => channel === BrowserIpc.AgentEnsureTab)).toBe(false);
});

test('reads the current configured tab limit for agent creation and preserves existing tabs when lowered', async () => {
  let limit = 10;
  const sendToRenderer = vi.fn((channel, payload) => {
    if (channel !== BrowserIpc.AgentEnsureTab) return;
    const id = electron.guests.size + 100;
    electron.guests.set(id, {
      id,
      getType: () => 'webview',
      isDestroyed: () => false,
      session: electron.partition,
      hostWebContents: { id: 10 },
      getTitle: () => 'Page',
      getURL: () => payload.url ?? 'about:blank',
      loadURL: vi.fn().mockResolvedValue(undefined),
    });
    registerGuest(id, payload.targetId);
  });
  bridge = new BrowserAgentBridge(
    sendToRenderer,
    () => true,
    undefined,
    false,
    undefined,
    () => limit,
  );
  bridge.registerIpc();
  for (let index = 0; index < 10; index++) {
    await expect(
      bridge.executeCommand('justdo:session-1', {
        action: 'open',
        targetUrl: 'https://example.com/',
      }),
    ).resolves.toMatchObject({ ok: true });
  }
  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'open',
      targetUrl: 'https://example.com/',
    }),
  ).rejects.toThrow('at most 10 tabs');

  limit = 11;
  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'open',
      targetUrl: 'https://example.com/',
    }),
  ).resolves.toMatchObject({ ok: true });
  limit = 1;
  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'open',
      targetUrl: 'https://example.com/',
    }),
  ).rejects.toThrow('at most 1 tabs');
  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'open',
      profile: 'imported',
      targetUrl: 'https://example.com/imported',
    }),
  ).rejects.toThrow('at most 1 tabs');
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'tabs' }),
  ).resolves.toMatchObject({
    tabCount: 11,
  });
  expect(
    sendToRenderer.mock.calls.filter(([channel]) => channel === BrowserIpc.AgentEnsureTab),
  ).toHaveLength(11);
});

test('counts pending tab requests across profiles without sharing capacity between conversations', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(
    sendToRenderer,
    () => true,
    undefined,
    false,
    undefined,
    () => 1,
  );
  bridge.registerIpc();
  const firstController = new AbortController();
  const otherController = new AbortController();
  const first = bridge
    .executeCommand(
      'justdo:session-1',
      { action: 'open', targetUrl: 'https://example.com/' },
      firstController.signal,
    )
    .catch(error => error);
  try {
    await vi.waitFor(() =>
      expect(sendToRenderer).toHaveBeenCalledWith(
        BrowserIpc.AgentEnsureTab,
        expect.objectContaining({ sessionId: 'session-1', profile: 'embedded' }),
      ),
    );
    await expect(
      bridge.executeCommand('justdo:session-1', {
        action: 'open',
        profile: 'imported',
        targetUrl: 'https://example.com/',
      }),
    ).rejects.toThrow('at most 1 tabs');

    const other = bridge
      .executeCommand(
        'justdo:session-2',
        { action: 'open', profile: 'imported', targetUrl: 'https://example.com/' },
        otherController.signal,
      )
      .catch(error => error);
    await vi.waitFor(() =>
      expect(sendToRenderer).toHaveBeenCalledWith(
        BrowserIpc.AgentEnsureTab,
        expect.objectContaining({ sessionId: 'session-2', profile: 'imported' }),
      ),
    );
    expect(
      sendToRenderer.mock.calls.filter(([channel]) => channel === BrowserIpc.AgentEnsureTab),
    ).toHaveLength(2);
    otherController.abort();
    expect(await other).toBeInstanceOf(Error);
  } finally {
    firstController.abort();
    otherController.abort();
    await first;
  }
});

test('guides capacity recovery across profiles without closing pages until explicitly requested', async () => {
  const sendToRenderer = vi.fn((channel, payload) => {
    if (channel !== BrowserIpc.AgentEnsureTab) return;
    const id = electron.guests.size + 100;
    let url = payload.url ?? 'about:blank';
    electron.guests.set(id, {
      id,
      getType: () => 'webview',
      isDestroyed: () => false,
      session: electron.partition,
      hostWebContents: { id: 10 },
      getTitle: () => 'Page',
      getURL: () => url,
      executeJavaScriptInIsolatedWorld: vi.fn(async () => ({
        title: 'Page',
        url,
        text: '',
        elements: [],
      })),
      loadURL: vi.fn(async (value: string) => {
        url = value;
      }),
    });
    registerGuest(id, payload.targetId, payload.profile);
  });
  bridge = new BrowserAgentBridge(
    sendToRenderer,
    () => true,
    undefined,
    false,
    undefined,
    () => 1,
  );
  bridge.registerIpc();
  const existing = (await bridge.executeCommand('justdo:session-1', {
    action: 'open',
    profile: 'imported',
    targetUrl: 'https://example.com/existing',
  })) as { targetId: string };

  const failure = await bridge
    .executeCommand('justdo:session-1', {
      action: 'open',
      targetUrl: 'https://example.com/new',
    })
    .catch(error => error);

  expect(failure).toBeInstanceOf(Error);
  expect(failure.message).toContain('at most 1 tabs');
  expect(failure.message).toContain('Currently 1 slots');
  expect(failure.message).toContain('open or pending pages across all profiles');
  expect(failure.message).toContain('sidebar and headless pages');
  expect(failure.message).toContain('action=tabs with the relevant profile');
  expect(failure.message).toContain('action=profiles');
  expect(failure.message).toContain('action=navigate');
  expect(failure.message).toContain('action=close with its targetId and the same profile');
  expect(failure.message).toContain('Ask the user');
  expect(failure.message).toContain('Do not blindly retry');
  expect(
    sendToRenderer.mock.calls.filter(([channel]) => channel === BrowserIpc.AgentCloseTab),
  ).toEqual([]);
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'tabs' }),
  ).resolves.toMatchObject({ tabCount: 0 });
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'tabs', profile: 'imported' }),
  ).resolves.toMatchObject({
    tabCount: 1,
    tabs: [expect.objectContaining({ targetId: existing.targetId })],
  });
  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'navigate',
      profile: 'imported',
      targetId: existing.targetId,
      url: 'https://example.com/reused',
    }),
  ).resolves.toMatchObject({ details: { ok: true, targetId: existing.targetId } });
  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'close',
      profile: 'imported',
      targetId: existing.targetId,
    }),
  ).resolves.toMatchObject({ ok: true, targetId: existing.targetId });
  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'open',
      targetUrl: 'https://example.com/new',
    }),
  ).resolves.toMatchObject({ ok: true });
});

test('lists and logically focuses only registered live guests while redacting sensitive URLs', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(sendToRenderer, senderId => senderId === 10);
  bridge.registerIpc();
  electron.guests.set(7, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Example',
    getURL: () =>
      'https://alice:secret@example.com/?client_secret=secret&x-amz-signature=signed&key=plain&AWSAccessKeyId=legacy&view=all#/callback?access_token=hidden',
  });
  registerGuest(7);

  await expect(
    bridge.executeCommand('agent:main:justdo:session-1', { action: 'tabs' }),
  ).resolves.toMatchObject({
    ok: true,
    running: true,
    tabs: [
      {
        targetId: 'embedded-1',
        title: 'Example',
        url: 'https://example.com/?client_secret=%5BREDACTED%5D&x-amz-signature=%5BREDACTED%5D&key=%5BREDACTED%5D&AWSAccessKeyId=%5BREDACTED%5D&view=all#/callback?access_token=%5BREDACTED%5D',
      },
    ],
  });
  await expect(
    bridge.executeCommand('agent:main:justdo:session-1', {
      action: 'focus',
      targetId: 'embedded-1',
    }),
  ).resolves.toMatchObject({ targetId: 'embedded-1' });
  expect(sendToRenderer.mock.calls.some(([channel]) => channel === BrowserIpc.AgentFocusTab)).toBe(
    false,
  );
});

test('keeps imported-profile tabs isolated from the default embedded profile', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(sendToRenderer, () => true);
  bridge.registerIpc();

  const pending = bridge.executeCommand('justdo:session-1', {
    action: 'open',
    profile: 'imported',
    targetUrl: 'https://example.com/imported',
  });
  await vi.waitFor(() =>
    expect(sendToRenderer).toHaveBeenCalledWith(
      BrowserIpc.AgentEnsureTab,
      expect.objectContaining({ profile: 'imported' }),
    ),
  );
  const targetId = (
    sendToRenderer.mock.calls.find(call => call[0] === BrowserIpc.AgentEnsureTab)?.[1] as {
      targetId: string;
    }
  ).targetId;
  electron.guests.set(8, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Imported',
    getURL: () => 'https://example.com/imported',
    loadURL: vi.fn().mockResolvedValue(undefined),
  });
  registerGuest(8, targetId, 'imported');
  await pending;

  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'tabs' }),
  ).resolves.toMatchObject({ profile: 'embedded', tabs: [] });
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'tabs', profile: 'imported' }),
  ).resolves.toMatchObject({
    profile: 'imported',
    tabs: [expect.objectContaining({ targetId })],
  });
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'profiles' }),
  ).resolves.toMatchObject({
    profiles: expect.arrayContaining([
      expect.objectContaining({ name: 'embedded', isRemote: false }),
      expect.objectContaining({ name: 'imported', isRemote: false }),
    ]),
  });
});

test('rejects registrations from a subframe or an untrusted renderer', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(sendToRenderer, senderId => senderId === 10);
  bridge.registerIpc();
  electron.guests.set(7, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
  });
  const subframeEvent = trustedEvent();
  subframeEvent.senderFrame = { processId: 20, routingId: 31 };
  electron.handlers.get(BrowserIpc.AgentRegisterTab)?.(subframeEvent, {
    sessionId: 'session-1',
    targetId: 'embedded-1',
    webContentsId: 7,
    profile: 'embedded',
  });
  electron.handlers.get(BrowserIpc.AgentRegisterTab)?.(trustedEvent(11), {
    sessionId: 'session-1',
    targetId: 'embedded-1',
    webContentsId: 7,
    profile: 'embedded',
  });

  const pending = bridge.executeCommand('justdo:session-1', {
    action: 'navigate',
    url: 'https://example.com/',
  });
  await vi.waitFor(() =>
    expect(sendToRenderer).toHaveBeenCalledWith(
      BrowserIpc.AgentEnsureTab,
      expect.objectContaining({ sessionId: 'session-1', targetId: expect.any(String) }),
    ),
  );
  await bridge.stop();
  await expect(pending).rejects.toThrow('stopping');
});

test('rejects a profile registration whose guest uses another partition', async () => {
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partitions.get('persist:justdo-browser-imported'),
    hostWebContents: { id: 10 },
  });

  registerGuest(7, 'embedded-1', 'embedded');

  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'tabs' }),
  ).resolves.toMatchObject({ tabs: [], tabCount: 0 });
});

test('replaces a destroyed guest before executing the next command', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(sendToRenderer, senderId => senderId === 10);
  bridge.registerIpc();
  electron.guests.set(7, {
    getType: () => 'webview',
    isDestroyed: () => true,
    session: electron.partition,
    hostWebContents: { id: 10 },
  });
  registerGuest(7);

  const responsePromise = bridge.executeCommand('agent:main:justdo:session-1', {
    action: 'navigate',
    url: 'https://example.com/replacement',
  });
  await vi.waitFor(() =>
    expect(sendToRenderer).toHaveBeenCalledWith(
      BrowserIpc.AgentEnsureTab,
      expect.objectContaining({ sessionId: 'session-1', targetId: expect.any(String) }),
    ),
  );
  const requestedTargetId = (
    sendToRenderer.mock.calls.find(call => call[0] === BrowserIpc.AgentEnsureTab)?.[1] as {
      targetId: string;
    }
  ).targetId;
  electron.guests.set(8, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Replacement',
    getURL: () => 'https://example.com/replacement',
    loadURL: vi.fn().mockResolvedValue(undefined),
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue({
      title: 'Replacement',
      url: 'https://example.com/replacement',
      text: '',
      elements: [],
    }),
  });
  registerGuest(8, requestedTargetId);

  await expect(responsePromise).resolves.toMatchObject({
    details: expect.objectContaining({ targetId: requestedTargetId }),
  });
});

test('opens a missing embedded tab at the requested URL and accepts its live guest', async () => {
  const sendToRenderer = vi.fn();
  const loadURL = vi.fn().mockResolvedValue(undefined);
  bridge = new BrowserAgentBridge(sendToRenderer, senderId => senderId === 10);
  bridge.registerIpc();

  const pending = bridge.executeCommand('justdo:session-1', {
    action: 'navigate',
    url: 'https://example.com/path',
  });
  await vi.waitFor(() =>
    expect(sendToRenderer).toHaveBeenCalledWith(
      BrowserIpc.AgentEnsureTab,
      expect.objectContaining({
        sessionId: 'session-1',
        targetId: expect.any(String),
      }),
    ),
  );
  const requestedTargetId = (
    sendToRenderer.mock.calls.find(call => call[0] === BrowserIpc.AgentEnsureTab)?.[1] as {
      targetId: string;
    }
  ).targetId;
  electron.guests.set(8, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: {
      id: 'equivalent-browser-partition-wrapper',
      storagePath: electron.partition.storagePath,
    },
    hostWebContents: { id: 10 },
    getTitle: () => 'Example',
    getURL: () => 'https://example.com/path',
    loadURL,
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue({
      title: 'Example',
      url: 'https://example.com/path',
      text: '',
      elements: [],
    }),
  });
  registerGuest(8, requestedTargetId);

  await expect(pending).resolves.toMatchObject({
    details: expect.objectContaining({
      targetId: requestedTargetId,
      title: 'Example',
      url: 'https://example.com/path',
    }),
  });
  expect(loadURL).toHaveBeenCalledWith('https://example.com/path');
});

test('sanitizes sensitive URLs in browser errors', async () => {
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getURL: () => 'https://example.com/',
    stop: vi.fn(),
    loadURL: () =>
      Promise.reject(
        new Error(
          'Navigation failed: https://example.com/callback?client_secret=secret#/done?access_token=hidden',
        ),
      ),
  });
  registerGuest(7);

  const error = await bridge
    .executeCommand('justdo:session-1', {
      action: 'navigate',
      url: 'https://example.com/callback',
    })
    .catch(candidate => candidate as Error);
  expect(error.message).toContain('%5BREDACTED%5D');
  expect(error.message).not.toContain('=secret');
  expect(error.message).not.toContain('=hidden');
});

test('allows a label to be reused after the user manually unregisters its tab', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(sendToRenderer, () => true);
  bridge.registerIpc();

  const firstOpen = bridge.executeCommand('justdo:session-1', {
    action: 'open',
    targetUrl: 'https://example.com/first',
    label: 'report',
  });
  await vi.waitFor(() =>
    expect(sendToRenderer).toHaveBeenCalledWith(
      BrowserIpc.AgentEnsureTab,
      expect.objectContaining({ label: 'report' }),
    ),
  );
  const firstTargetId = (
    sendToRenderer.mock.calls.find(call => call[0] === BrowserIpc.AgentEnsureTab)?.[1] as {
      targetId: string;
    }
  ).targetId;
  electron.guests.set(7, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'First',
    getURL: () => 'https://example.com/first',
    loadURL: vi.fn().mockResolvedValue(undefined),
  });
  registerGuest(7, firstTargetId);
  await expect(firstOpen).resolves.toMatchObject({ label: 'report' });

  electron.handlers.get(BrowserIpc.AgentUnregisterTab)?.(trustedEvent(), {
    sessionId: 'session-1',
    targetId: firstTargetId,
  });
  sendToRenderer.mockClear();

  const secondOpen = bridge.executeCommand('justdo:session-1', {
    action: 'open',
    targetUrl: 'https://example.com/second',
    label: 'report',
  });
  void secondOpen.catch((): void => undefined);
  await vi.waitFor(() =>
    expect(sendToRenderer).toHaveBeenCalledWith(
      BrowserIpc.AgentEnsureTab,
      expect.objectContaining({ label: 'report' }),
    ),
  );
  const secondTargetId = (
    sendToRenderer.mock.calls.find(call => call[0] === BrowserIpc.AgentEnsureTab)?.[1] as {
      targetId: string;
    }
  ).targetId;
  electron.guests.set(8, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getTitle: () => 'Second',
    getURL: () => 'https://example.com/second',
    loadURL: vi.fn().mockResolvedValue(undefined),
  });
  registerGuest(8, secondTargetId);

  await expect(secondOpen).resolves.toMatchObject({
    label: 'report',
    targetId: secondTargetId,
  });
  expect(secondTargetId).not.toBe(firstTargetId);
});

test('keeps the active tab stable and selects the adjacent tab when closing it', async () => {
  const sendToRenderer = vi.fn();
  bridge = new BrowserAgentBridge(sendToRenderer, () => true);
  bridge.registerIpc();
  for (const [webContentsId, targetId] of [
    [7, 'embedded-a'],
    [8, 'embedded-b'],
    [9, 'embedded-c'],
  ] as const) {
    electron.guests.set(webContentsId, {
      getType: () => 'webview',
      isDestroyed: () => false,
      session: electron.partition,
      hostWebContents: { id: 10 },
      getTitle: () => targetId,
      getURL: () => `https://example.com/${targetId}`,
    });
    registerGuest(webContentsId, targetId);
  }

  await bridge.executeCommand('justdo:session-1', {
    action: 'focus',
    targetId: 'embedded-c',
  });
  await bridge.executeCommand('justdo:session-1', {
    action: 'close',
    targetId: 'embedded-b',
  });
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'close' }),
  ).resolves.toMatchObject({ targetId: 'embedded-c' });

  registerGuest(8, 'embedded-b');
  registerGuest(9, 'embedded-c');
  await bridge.executeCommand('justdo:session-1', {
    action: 'focus',
    targetId: 'embedded-b',
  });
  await bridge.executeCommand('justdo:session-1', {
    action: 'close',
    targetId: 'embedded-b',
  });
  await expect(
    bridge.executeCommand('justdo:session-1', { action: 'close' }),
  ).resolves.toMatchObject({ targetId: 'embedded-c' });
});

test('discovers, names, and clicks a control inside an open shadow root', async () => {
  const dom = new JSDOM('<!doctype html><title>Shadow page</title><x-panel></x-panel>', {
    runScripts: 'outside-only',
    url: 'https://example.com/',
  });
  const { window } = dom;
  const host = window.document.querySelector('x-panel')!;
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML =
    '<label for="email">Email address</label><input id="email"><span id="save-label">Save from label</span><button aria-label="Wrong" aria-labelledby="save-label">Ignored</button><input type="submit" value="Search">';
  const button = shadow.querySelector('button')!;
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    configurable: true,
    get() {
      return this.textContent ?? '';
    },
  });
  window.Element.prototype.getBoundingClientRect = () =>
    ({
      x: 10,
      y: 20,
      left: 10,
      top: 20,
      right: 110,
      bottom: 44,
      width: 100,
      height: 24,
      toJSON: () => ({}),
    }) as DOMRect;
  window.Element.prototype.scrollIntoView = vi.fn();
  window.document.elementFromPoint = () => button;
  const executeJavaScriptInIsolatedWorld = vi.fn(
    (_worldId: number, scripts: Array<{ code: string }>) => window.eval(scripts[0]!.code),
  );
  const sendInputEvent = vi.fn();
  const sendCommand = vi.fn().mockResolvedValue(undefined);
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    id: 7,
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getURL: () => 'https://example.com/',
    executeJavaScriptInIsolatedWorld,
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
  registerGuest(7);

  const snapshot = (await bridge.executeCommand('justdo:session-1', {
    action: 'snapshot',
    interactive: true,
  })) as { content: Array<{ text: string }> };
  expect(snapshot.content[0]?.text).toContain('textbox "Email address" [ref=e1]');
  expect(snapshot.content[0]?.text).toContain('button "Save from label" [ref=e2]');
  expect(snapshot.content[0]?.text).toContain('button "Search" [ref=e3]');

  await expect(
    bridge.executeCommand('justdo:session-1', {
      action: 'act',
      request: { kind: 'click', ref: 'e2' },
    }),
  ).resolves.toMatchObject({ details: { clicked: 'e2' } });
  expect(sendInputEvent).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'mouseDown', x: 60, y: 32 }),
  );
  expect(sendCommand).not.toHaveBeenCalledWith('Input.dispatchMouseEvent', expect.anything());
  dom.window.close();
});

test('reattaches and re-enables debugger domains after DevTools releases the tab', async () => {
  let attached = false;
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const attach = vi.fn(() => {
    attached = true;
  });
  const sendCommand = vi.fn().mockResolvedValue(undefined);
  const guestDebugger = {
    isAttached: () => attached,
    attach,
    detach: vi.fn(() => {
      attached = false;
    }),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) =>
      listeners.set(event, listener),
    ),
    off: vi.fn(),
    sendCommand,
  };
  bridge = new BrowserAgentBridge(vi.fn(), () => true);
  bridge.registerIpc();
  electron.guests.set(7, {
    getType: () => 'webview',
    isDestroyed: () => false,
    session: electron.partition,
    hostWebContents: { id: 10 },
    getURL: () => 'https://example.com/',
    debugger: guestDebugger,
  });
  registerGuest(7);
  await vi.waitFor(() => expect(sendCommand).toHaveBeenCalledWith(
    'Network.enable', expect.objectContaining({ maxResourceBufferSize: expect.any(Number) }),
  ));

  attached = false;
  listeners.get('detach')?.();
  sendCommand.mockClear();
  await bridge.executeCommand('justdo:session-1', { action: 'requests' });

  expect(attach).toHaveBeenCalledTimes(2);
  expect(sendCommand).toHaveBeenCalledWith(
    'Network.enable', expect.objectContaining({ maxResourceBufferSize: expect.any(Number) }),
  );
  expect(sendCommand).toHaveBeenCalledWith('Runtime.enable');
  expect(sendCommand).toHaveBeenCalledWith('Page.enable');
});
