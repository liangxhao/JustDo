import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { ChromeExtensionStream } from '../../renderer/chrome/chat/chrome-extension-stream';
import type { ChromeExtensionStreamEvent } from '../../shared/chrome/chromeExtensionStream';
import { CoworkSessionSource } from '../../shared/cowork/sessionSource';
import { OPENCLAW_NESTED_TOOL_CUSTOM_TYPE } from '../../shared/openclaw/constants';
import { MessageFileLinkSourceKind } from '../../shared/preview/messageFileLink';
import { ChromeExtensionChatController } from './chromeExtensionChatController';
import {
  CHROME_EXTENSION_ID,
  CHROME_EXTENSION_PAIR_METHOD,
  type ChromeExtensionChatApi,
  ChromeExtensionChatServer,
} from './chromeExtensionChatServer';
import { ChromeDeliveryOpenError, ChromeDeliveryOpenStage } from './chromeExtensionDelivery';

const token = 'a'.repeat(64);
const fixtureTurnId = 'd28c0cb6-9ddc-4118-885b-4420a16f7a9a';
let server: ChromeExtensionChatServer | null = null;

const createApi = (): ChromeExtensionChatApi => ({
  subscribeThreadEvents: vi.fn(async () => () => {}),
  readThreadStatus: vi.fn(id => id === 'one' ? 'idle' : undefined),
  listSessions: vi.fn(() => [
    {
      createdAt: 1_000,
      cwd: 'C:\\workspace',
      id: 'one',
      permissionMode: 'full',
      modelRef: 'provider/model',
      status: 'idle',
      title: 'One',
      updatedAt: 2_000,
    },
  ]),
  getModels: vi.fn(async () => [{ id: 'provider/model', name: 'Model', isDefault: true }]),
  getHistory: vi.fn(async id => ({ threadId: id, messages: [], runs: [] })),
  getMessages: vi.fn(async () => [{ role: 'assistant', text: 'Hello' }]),
  getComposerOptions: vi.fn(async () => ({
    modelRef: 'provider/model',
    models: [{ id: 'provider/model', name: 'Model' }],
    permissionMode: 'full',
  })),
  startThread: vi.fn(async title => ({
    id: 'new',
    createdAt: 1_000,
    cwd: 'C:\\workspace',
    permissionMode: 'full',
    modelRef: 'provider/model',
    status: 'idle',
    title: title ?? 'New',
    updatedAt: 2,
  })),
  sendMessage: vi.fn(async request => ({ sessionId: request.sessionId!, runId: request.clientTurnId! })),
  getThreadRuntimeStatus: vi.fn(async () => ({ known: true, running: false })),
  consumeTurnError: vi.fn(() => undefined),
  getTurnState: vi.fn(async (_sessionId, turnId) =>
    turnId ? { id: turnId, status: 'completed' as const, executionSettled: true } : null,
  ),
  interruptThread: vi.fn(async () => undefined),
});

const connect = async (url: string, origin = `chrome-extension://${CHROME_EXTENSION_ID}`) => {
  const socket = new WebSocket(url, { origin });
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return socket;
};

const request = async (socket: WebSocket, id: string, method: string, params = {}) => {
  const response = new Promise<Record<string, unknown>>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Timed out.')), 2_000);
    const onMessage = (data: WebSocket.RawData) => {
      const parsed = JSON.parse(data.toString()) as Record<string, unknown>;
      if (parsed.id !== id) return;
      clearTimeout(timeout);
      socket.off('message', onMessage);
      resolve(parsed);
    };
    socket.on('message', onMessage);
  });
  const payload = method === 'initialize'
    ? { clientInfo: { name: 'browser-transport-test', version: '1' }, ...params }
    : method === 'turn/start'
      ? { ...params, chrome: { clientTurnId: fixtureTurnId, ...('chrome' in params ? params.chrome as object : {}) } }
      : params;
  socket.send(JSON.stringify({ id, method, params: payload }));
  return response;
};

afterEach(async () => {
  await server?.stop();
  server = null;
});

describe('ChromeExtensionChatServer', () => {
  it('singleflights startup and keeps a stop from reactivating the old browser hub', async () => {
    server = new ChromeExtensionChatServer(createApi(), token, 'test');
    const first = server.start();
    expect(server.start()).toBe(first);
    const rejected = expect(first).rejects.toThrow('cancelled');
    const stopping = server.stop();
    expect(server.stop()).toBe(stopping);
    await rejected;
    await stopping;
    expect(() => server!.getCapability()).toThrow('not running');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    try {
      expect(await request(socket, 'init', 'initialize')).toHaveProperty('result');
      socket.send(JSON.stringify({ method: 'initialized' }));
      expect(await request(socket, 'list', 'thread/list')).toHaveProperty('result');
    } finally {
      socket.close();
    }
  });

  it('does not let a pending restart revive the listener after an explicit stop', async () => {
    server = new ChromeExtensionChatServer(createApi(), token, 'test');
    await server.start();
    const restarting = server.restart();
    const rejected = expect(restarting).rejects.toThrow('cancelled');
    await server.stop();
    await rejected;
    expect(() => server!.getCapability()).toThrow('not running');
  });

  it.each([
    ['start', 'full stop'],
    ['read', 'full stop'],
    ['start', 'restart'],
    ['read', 'restart'],
  ])(
    'finishes %s %s before a late RPC receipt, preserving the browser observation policy',
    async (kind, mode) => {
      const api = createApi();
      const gate = Promise.withResolvers<never>();
      const turn = { id: fixtureTurnId, status: 'unknown' as const, executionSettled: false };
      const dispose = vi.fn();
      vi.mocked(api.subscribeThreadEvents).mockResolvedValue(dispose);
      vi.mocked(api.getThreadRuntimeStatus).mockResolvedValue({ known: true, running: true });
      vi.mocked(api.getTurnState).mockResolvedValue(turn);
      if (kind === 'start') vi.mocked(api.sendMessage).mockReturnValueOnce(gate.promise);
      else vi.mocked(api.getTurnState).mockReturnValueOnce(gate.promise);
      server = new ChromeExtensionChatServer(api, token, 'test');
      await server.start();
      const socket = await connect(server.getCapability().localAppServerUrl);
      const oldMessages: unknown[] = [];
      let lifecycle: Promise<void> | undefined;
      const release = () =>
        gate.resolve((kind === 'start' ? { sessionId: 'one', runId: turn.id } : turn) as never);
      try {
        await request(socket, 'init', 'initialize');
        socket.send(JSON.stringify({ method: 'initialized' }));
        socket.on('message', raw => oldMessages.push(JSON.parse(raw.toString())));
        socket.send(
          JSON.stringify({
            id: 'pending',
            method: kind === 'start' ? 'turn/start' : 'thread/resume',
            params: { threadId: 'one', input: [{ type: 'text', text: 'Question' }],
              excludeTurns: true, chrome: { clientTurnId: fixtureTurnId, turnId: turn.id } },
          }),
        );
        await vi.waitFor(() =>
          expect(kind === 'start' ? api.sendMessage : api.getTurnState).toHaveBeenCalledOnce(),
        );
        const historyReads = vi.mocked(api.getMessages).mock.calls.length;
        let finished = false;
        lifecycle = mode === 'restart' ? server.restart() : server.stop();
        void lifecycle.then(() => {
          finished = true;
        });
        // The receipt is still pending: a Chrome detach never waits for a native ACK.
        await vi.waitFor(() => expect(finished).toBe(true));
        await lifecycle;
        if (mode === 'full stop') await server.start();
        release();
        if (mode === 'restart' && kind === 'start') {
          await vi.waitFor(() => expect(api.getMessages).toHaveBeenCalledTimes(historyReads + 1));
        } else {
          await new Promise(resolve => setTimeout(resolve, 550));
          expect(api.getMessages).toHaveBeenCalledTimes(historyReads);
        }
        expect(api.subscribeThreadEvents).toHaveBeenCalledTimes(kind === 'start' ? 1 : 0);
        expect(dispose).toHaveBeenCalledTimes(kind === 'start' ? 1 : 0);
        expect(api.interruptThread).not.toHaveBeenCalled();
        expect(oldMessages).toEqual([]);
      } finally {
        release();
        await lifecycle;
        socket.close();
      }
    },
  );

  it('uses the shared protocol while denying non-browser product sessions at the wire boundary', async () => {
    const rows = [
      { id: 'browser', source: CoworkSessionSource.ChromeExtension },
      { id: 'desktop', source: 'desktop' },
      { id: 'cli', external: { origin: 'cli' } },
      { id: 'missing' },
    ].map(row => ({ ...row, title: row.id, cwd: 'C:\\workspace', status: 'idle',
      createdAt: 1000, updatedAt: 2000, permissionMode: 'auto' }));
    const native = vi.fn();
    const controller = new ChromeExtensionChatController({
      getStore: () =>
        ({
          listSessions: () => rows,
          getSession: (id: string) => rows.find(row => row.id === id),
        }) as never,
      ensureEngineRunning: native,
      getRouter: native,
      getRuntime: native,
      readAssistantMedia: native,
    });
    server = new ChromeExtensionChatServer(controller, token, 'test');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    try {
      await request(socket, 'init', 'initialize');
      socket.send(JSON.stringify({ method: 'initialized' }));
      const listed = await request(socket, 'list', 'thread/list');
      expect((listed.result as { data: Array<{ id: string }> }).data.map(row => row.id)).toEqual([
        'browser',
      ]);
      for (const threadId of ['desktop', 'cli', 'missing']) {
        for (const method of [
          'thread/read',
          'chrome/thread/image',
          'chrome/composer/options',
          'turn/start',
          'turn/interrupt',
        ]) {
          const response = await request(socket, `${threadId}:${method}`, method, {
            threadId,
            turnId: 'turn',
            source: 'media://private',
            input: [{ type: 'text', text: 'Do not send' }],
          });
          expect(response).toHaveProperty('error');
          expect(response).not.toHaveProperty('result');
          if (method === 'turn/start')
            expect(response.error).toMatchObject({ data: { requestSent: false } });
        }
      }
      expect(native).not.toHaveBeenCalled();
    } finally {
      socket.close();
    }
  });

  it('folds completed native tools independently of their names, call formats and result blocks', async () => {
    const controller = new ChromeExtensionChatController({
      ensureEngineRunning: vi.fn(),
      getRouter: vi.fn(),
      getRuntime: () =>
        ({
          ensureReady: vi.fn(async () => undefined),
          getSessionKeysForSession: () => ['agent:main:justdo:one'],
          fetchSessionHistoryByKey: vi.fn(async () => ({
            messages: [
              { role: 'user', content: 'Question', idempotencyKey: 'original-input:user' },
              {
                role: 'tool_use',
                name: 'inspect',
                input: { query: 'chart' },
                toolCallId: 'inspect-1',
              },
              {
                role: 'toolResult',
                toolName: 'inspect',
                toolCallId: 'inspect-1',
                content: [
                  { type: 'text', text: 'Chart delivered' },
                  {
                    type: 'image',
                    source: { type: 'base64', media_type: 'image/png', data: 'YWJj' },
                  },
                ],
              },
              {
                role: 'assistant',
                content: [{ type: 'function_call', id: 'audio-1', name: 'transcribe_clip', arguments: {} }],
              },
              {
                role: 'tool_result',
                toolName: 'transcribe_clip',
                toolCallId: 'audio-1',
                content: [{ type: 'audio', mimeType: 'audio/wav' }, { type: 'text', text: 'Transcription ready' }],
              },
              {
                role: 'custom',
                customType: OPENCLAW_NESTED_TOOL_CUSTOM_TYPE,
                content: [
                  { type: 'toolCall', id: 'resource-1', name: 'future_resource_tool', input: {} },
                  { type: 'future_tool_metadata' },
                  {
                    type: 'toolResult',
                    toolName: 'future_resource_tool',
                    toolCallId: 'resource-1',
                    content: [
                      { type: 'resource_link', uri: 'fixture://resource' },
                      { type: 'future_result_block' },
                      { type: 'text', text: 'Resource ready' },
                    ],
                  },
                ],
              },
              { role: 'assistant', content: 'Final reply' },
              { role: 'assistant', content: [{ type: 'image', url: 'data:image/png;base64,AA==' }] },
              { role: 'tool_use', name: 'next_operation', toolCallId: 'waiting-1', input: {} },
            ],
          })),
        }) as never,
      getStore: () =>
        ({
          getSession: () => ({ id: 'one', source: CoworkSessionSource.ChromeExtension }),
        }) as never,
    });
    const api = createApi();
    vi.mocked(api.getMessages).mockImplementation(id => controller.getMessages(id));
    server = new ChromeExtensionChatServer(api, token, 'test');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    try {
      await request(socket, 'init', 'initialize');
      socket.send(JSON.stringify({ method: 'initialized' }));
      const response = await request(socket, 'read', 'thread/read', {
        threadId: 'one',
        includeTurns: false, chrome: { includeDisplay: true },
      });
      const thread = (
        response.result as { thread: { turns: unknown[];
          chrome: { display: { turns: Array<{ items: Array<Record<string, unknown>> }> } } } }
      ).thread;
      expect(thread.turns).toEqual([]);
      expect(thread.chrome.display.turns[0].items[0]).toMatchObject({
        type: 'userMessage',
        inputRunId: 'original-input',
      });
      const tools = thread.chrome.display.turns[0].items.filter(item => item.type === 'toolCall');
      expect(tools.map(item => [item.toolUseId, item.status, item.output])).toEqual([
        ['inspect-1', 'completed', 'Chart delivered'],
        ['audio-1', 'completed', 'Transcription ready'],
        ['resource-1', 'completed', 'Resource ready'],
        ['waiting-1', 'inProgress', null],
      ]);
      for (const tool of tools) expect(tool).not.toHaveProperty('display');
      const { chromeDisplayThread, messagesFromThread } =
        await import('../../../plugins/chrome-extensions/chrome-assistant/conversation-overlay/modules/sidepanel-state.js');
      const projected = messagesFromThread(chromeDisplayThread(thread));
      expect(projected).toMatchObject([
        { role: 'user' },
        { role: 'completed-process', items: [{ role: 'process', toolCount: 3, items: [
          { name: 'inspect', output: 'Chart delivered' },
          { name: 'transcribe_clip', output: 'Transcription ready' },
          { name: 'future_resource_tool', output: 'Resource ready' },
        ] }] },
        { role: 'assistant', text: 'Final reply' },
        { role: 'assistant', display: { keepVisible: true } },
        { role: 'live-process', item: { id: 'waiting-1', status: 'inProgress' } },
      ]);
    } finally {
      socket.close();
    }
  });

  it('forwards empty compaction and reset boundaries with native reply display facts', async () => {
    const api = createApi();
    const rawMessage = {
      role: 'system',
      content: '',
      __openclaw: { kind: 'compaction-status', phase: 'completed', summary: 'Retained summary' },
    };
    vi.mocked(api.getMessages).mockResolvedValue([
      {
        role: 'assistant',
        text: 'Partial reply',
        display: { stopReason: 'error', sourceId: 'native-reply', sourceIndex: 0 },
      },
      {
        role: 'system',
        text: '',
        rawMessage,
        display: { kind: 'compaction-status', phase: 'completed' },
      },
      { role: 'system', text: '', display: { kind: 'phase-boundary' } },
    ]);
    server = new ChromeExtensionChatServer(api, token, 'test');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    try {
      await request(socket, 'init', 'initialize');
      socket.send(JSON.stringify({ method: 'initialized' }));
      const response = await request(socket, 'read', 'thread/read', {
        threadId: 'one',
        includeTurns: false, chrome: { includeDisplay: true },
      });
      const thread = (response.result as { thread: { chrome: { display: unknown } } }).thread;
      expect(thread.chrome.display).toMatchObject({
        turns: [
          {
            items: [
              {
                type: 'agentMessage',
                text: 'Partial reply',
                display: { stopReason: 'error', sourceId: 'native-reply' },
              },
              {
                type: 'systemMessage',
                text: '',
                rawMessage,
                display: { kind: 'compaction-status' },
              },
              { type: 'phaseBoundary', display: { kind: 'phase-boundary' } },
            ],
          },
        ],
      });
      expect(api.sendMessage).not.toHaveBeenCalled();
      expect(api.interruptThread).not.toHaveBeenCalled();
    } finally {
      socket.close();
    }
  });

  it('provides relay pairing only after the authenticated initialization handshake', async () => {
    const createPairing = vi.fn(async () => ({ pairingString: 'fixture-pairing' }));
    const api = createApi();
    server = new ChromeExtensionChatServer(api, token, 'test', 0, createPairing);
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    try {
      expect(await request(socket, 'early', CHROME_EXTENSION_PAIR_METHOD)).toHaveProperty('error');
      expect(createPairing).not.toHaveBeenCalled();
      socket.send(JSON.stringify({ method: 'initialized' }));
      expect(await request(socket, 'premature', CHROME_EXTENSION_PAIR_METHOD)).toHaveProperty(
        'error',
      );
      expect(createPairing).not.toHaveBeenCalled();
      await request(socket, 'init', 'initialize');
      socket.send(JSON.stringify({ method: 'initialized' }));
      expect(await request(socket, 'pair', CHROME_EXTENSION_PAIR_METHOD)).toMatchObject({
        result: { pairingString: 'fixture-pairing' },
      });
      expect(createPairing).toHaveBeenCalledOnce();
      expect(api.listSessions).not.toHaveBeenCalled();
      expect(api.startThread).not.toHaveBeenCalled();
    } finally {
      socket.close();
    }
  });

  it('redacts native pairing errors that may contain credential-bearing CLI output', async () => {
    server = new ChromeExtensionChatServer(createApi(), token, 'test', 0, async () => {
      throw new Error('private-pairing-token in CLI stdout');
    });
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    try {
      await request(socket, 'init', 'initialize');
      socket.send(JSON.stringify({ method: 'initialized' }));
      const response = await request(socket, 'pair', CHROME_EXTENSION_PAIR_METHOD);
      expect(response).toMatchObject({
        error: { message: 'Chrome extension pairing is unavailable.' },
      });
      expect(JSON.stringify(response)).not.toContain('private-pairing-token');
    } finally {
      socket.close();
    }
  });
  it('shares pending pairing across connections and retries after failure', async () => {
    const pending = Promise.withResolvers<{ pairingString: string }>();
    const createPairing = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue({ pairingString: 'fixture-pairing' });
    server = new ChromeExtensionChatServer(createApi(), token, 'test', 0, createPairing);
    await server.start();
    const first = await connect(server.getCapability().localAppServerUrl);
    const second = await connect(server.getCapability().localAppServerUrl);
    try {
      for (const socket of [first, second]) {
        await request(socket, 'init', 'initialize');
        socket.send(JSON.stringify({ method: 'initialized' }));
      }
      const firstRequest = request(first, 'pair-1', CHROME_EXTENSION_PAIR_METHOD);
      const secondRequest = request(second, 'pair-2', CHROME_EXTENSION_PAIR_METHOD);
      // Both transports must have reached dispatch before completing the shared work.
      await request(second, 'barrier', 'initialize');
      expect(createPairing).toHaveBeenCalledOnce();
      pending.reject(new Error('copy failed'));
      const failures = await Promise.all([firstRequest, secondRequest]);
      expect(failures.every(response => Boolean(response.error))).toBe(true);
      expect(await request(first, 'retry', CHROME_EXTENSION_PAIR_METHOD)).toMatchObject({
        result: { pairingString: 'fixture-pairing' },
      });
      expect(createPairing).toHaveBeenCalledTimes(2);
    } finally {
      first.close();
      second.close();
    }
  });
  it.each(['media://inbound/photo.jpg', '/api/chat/media/outgoing/session/artifact/full'])(
    'loads managed images through the session-scoped desktop bridge: %s',
    async source => {
      const api = createApi();
      api.readManagedImage = vi.fn(async () => 'data:image/jpeg;base64,aW1hZ2U=');
      server = new ChromeExtensionChatServer(api, token, 'test');
      await server.start();
      const socket = await connect(server.getCapability().localAppServerUrl);
      try {
        await request(socket, 'init', 'initialize', { clientInfo: { name: 'test', version: '1' } });
        socket.send(JSON.stringify({ method: 'initialized' }));
        expect(
          await request(socket, 'image', 'chrome/thread/image', { threadId: 'one', source }),
        ).toMatchObject({ result: { dataUrl: 'data:image/jpeg;base64,aW1hZ2U=' } });
        expect(api.readManagedImage).toHaveBeenCalledWith('one', source);
        expect(api.getMessages).not.toHaveBeenCalled();
      } finally {
        socket.close();
      }
    },
  );
  it('retains the permitted 20 MiB managed-image reply over the browser output allowance', async () => {
    const api = createApi();
    const prefix = 'data:image/png;base64,';
    const dataUrl = prefix + 'a'.repeat(Math.ceil((20 * 1024 * 1024) / 3) * 4);
    api.readManagedImage = vi.fn(async () => dataUrl);
    server = new ChromeExtensionChatServer(api, token, 'test');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    try {
      await request(socket, 'init', 'initialize');
      socket.send(JSON.stringify({ method: 'initialized' }));
      const result = await request(socket, 'large-image', 'chrome/thread/image', {
        threadId: 'one',
        source: 'media://outbound/large.png',
      });
      const received = (result.result as { dataUrl: string }).dataUrl;
      expect(received.startsWith(prefix)).toBe(true);
      expect(received).toHaveLength(dataUrl.length);
      expect(api.readManagedImage).toHaveBeenCalledExactlyOnceWith(
        'one',
        'media://outbound/large.png',
      );
    } finally {
      socket.close();
    }
  });


  it('opens deliveries only for initialized Chrome RPC requests and suppresses native errors', async () => {
    const api = createApi();
    let release!: () => void;
    const waitForClose = new Promise<void>(resolve => { release = resolve; });
    const open = vi.fn();
    api.openDelivery = vi.fn(async (_threadId, source, assertCurrent) => {
      if (source === 'wait.pdf') await waitForClose;
      assertCurrent();
      if (source === 'missing.pdf') {
        throw new ChromeDeliveryOpenError(ChromeDeliveryOpenStage.LocalFile, 'private local path');
      }
      open(source);
    });
    server = new ChromeExtensionChatServer(api, token, 'test');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    const method = 'chrome/thread/openDelivery';
    const params = { threadId: 'one', source: 'report.pdf', sourceId: 'report-message' };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await request(socket, 'early', method, params)).toHaveProperty('error');
      await request(socket, 'init', 'initialize');
      socket.send(JSON.stringify({ method: 'initialized' }));
      expect(await request(socket, 'unsubscribed', method, params)).toHaveProperty('error');
      expect(await request(socket, 'resume', 'thread/resume', { threadId: 'one' })).toHaveProperty('result');
      expect(await request(socket, 'bad-source-id', method, { ...params, sourceId: '\n' })).toHaveProperty('error');
      socket.send(JSON.stringify({ method, params }));
      expect(await request(socket, 'delivery', method, params)).toMatchObject({
        result: { opened: true },
      });
      expect(api.openDelivery).toHaveBeenCalledExactlyOnceWith('one', 'report.pdf', expect.any(Function), 'report-message');
      const unavailable = await request(socket, 'unavailable', method, { ...params, source: 'missing.pdf' });
      expect(unavailable.error).toMatchObject({ message: 'Unable to open this delivery.' });
      expect(JSON.stringify(unavailable)).not.toContain('private');
      expect(warn).toHaveBeenCalledWith('[ChromeDelivery] Attachment open failed {"stage":"local-file"}');
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private');

      const pending = request(socket, 'pending', method, { ...params, source: 'wait.pdf' });
      await vi.waitFor(() => expect(api.openDelivery).toHaveBeenCalledTimes(3));
      await request(socket, 'detach', 'thread/unsubscribe', { threadId: 'one' });
      await request(socket, 'resume-again', 'thread/resume', { threadId: 'one' });
      release();
      expect(await pending).toHaveProperty('error');
      expect(open).toHaveBeenCalledExactlyOnceWith('report.pdf');
    } finally {
      warn.mockRestore();
      socket.close();
    }
  });

  it('requires an active Chrome thread and a typed message file link before opening', async () => {
    const api = createApi();
    api.openMessageFile = vi.fn(async (_threadId, _link, assertCurrent) => { assertCurrent(); });
    server = new ChromeExtensionChatServer(api, token, 'test');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    const method = 'chrome/thread/openMessageFile';
    const link = { sourceKind: MessageFileLinkSourceKind.MarkdownUri, target: './report.xlsx' };
    const params = { threadId: 'one', link };
    try {
      expect(await request(socket, 'early', method, params)).toHaveProperty('error');
      await request(socket, 'init', 'initialize');
      socket.send(JSON.stringify({ method: 'initialized' }));
      expect(await request(socket, 'unsubscribed', method, params)).toHaveProperty('error');
      expect(await request(socket, 'resume', 'thread/resume', { threadId: 'one' })).toHaveProperty('result');
      socket.send(JSON.stringify({ method, params }));
      expect(await request(socket, 'invalid-link', method, { ...params, link: link.target }))
        .toMatchObject({ error: { code: -32602 } });
      expect(await request(socket, 'open-link', method, params)).toMatchObject({ result: { opened: true } });
      expect(api.openMessageFile).toHaveBeenCalledExactlyOnceWith('one', link, expect.any(Function));
    } finally {
      socket.close();
    }
  });

  it('returns image-only items and rejects image reads before initialization or for another thread', async () => {
    const api = createApi();
    const rawMessage = {
      role: 'assistant',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YWJj' } },
      ],
    };
    vi.mocked(api.getMessages).mockResolvedValue([{ role: 'assistant', text: '', rawMessage }]);
    server = new ChromeExtensionChatServer(api, token, 'test');
    await server.start();
    const capability = server.getCapability();
    const socket = await connect(capability.localAppServerUrl);
    try {
      expect(
        await request(socket, 'early', 'chrome/thread/image', { threadId: 'one', source: 'secret.png' }),
      ).toHaveProperty('error');
      await request(socket, 'init', 'initialize', { clientInfo: { name: 'test', version: '1' } });
      socket.send(JSON.stringify({ method: 'initialized' }));
      const result = await request(socket, 'read', 'thread/read', {
        threadId: 'one',
        includeTurns: false, chrome: { includeDisplay: true },
      });
      expect(result).toMatchObject({
        result: {
          thread: { turns: [], chrome: { display: {
            turns: [{ items: [{ type: 'agentMessage', text: '', rawMessage }] }],
          } } },
        },
      });
      expect(
        await request(socket, 'image', 'chrome/thread/image', { threadId: 'other', source: 'secret.png' }),
      ).toHaveProperty('error');
    } finally {
      socket.close();
    }
  });

  it('delivers and projects text before the send acknowledgement or persisted assistant reply', async () => {
    const api = createApi();
    let emit: (event: ChromeExtensionStreamEvent) => void = () => {
      throw new Error('Not subscribed');
    };
    const dispose = vi.fn();
    vi.mocked(api.subscribeThreadEvents).mockImplementation(async (_id, listener) => {
      emit = listener;
      return dispose;
    });
    const nativeInput = { role: 'user', text: 'Question', inputRunId: fixtureTurnId };
    vi.mocked(api.getMessages).mockResolvedValue([nativeInput]);
    vi.mocked(api.getThreadRuntimeStatus).mockResolvedValue({ known: true, running: true });
    vi.mocked(api.sendMessage).mockImplementation(async () => {
      emit({
        kind: 'agent',
        event: {
          sessionKey: 'agent:main:justdo:one',
          sessionId: null,
          runId: fixtureTurnId,
          agentSeq: 1,
          frameSeq: 1,
          lifecycleGeneration: null,
          agentId: 'main',
          spawnedBy: null,
          deliveryEvent: 'agent',
          stream: 'assistant',
          timestamp: 1,
          data: { text: 'First words' },
        },
      });
      return { sessionId: 'one', runId: fixtureTurnId, nativeRunId: fixtureTurnId };
    });
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    await request(socket, 'init', 'initialize');
    socket.send(JSON.stringify({ method: 'initialized' }));
    const view = new ChromeExtensionStream('one');
    view.start('Question', undefined, fixtureTurnId);
    const received: string[] = [];
    socket.on('message', data => {
      const value = JSON.parse(data.toString());
      received.push(value.method ?? value.id);
      if (value.method === 'chrome/thread/stream') view.accept(value.params);
      if (value.id === 'send') view.bindRun(value.result.chrome.activeTurn.nativeRunId);
      if (value.method === 'chrome/thread/updated' && value.params.display) view.setHistory(value.params.display);
    });
    await request(socket, 'send', 'turn/start', {
      threadId: 'one', input: [{ type: 'text', text: 'Question' }], chrome: { clientTurnId: fixtureTurnId },
    });
    expect(received.indexOf('chrome/thread/stream')).toBeLessThan(received.indexOf('send'));
    await vi.waitFor(() => expect(received).toContain('turn/started'));
    expect(received.indexOf('turn/started')).toBeGreaterThan(received.indexOf('send'));
    expect(view.project().turns[0].items).toMatchObject([
      { type: 'userMessage' },
      { type: 'agentMessage', text: 'First words' },
    ]);
    expect(await api.getMessages('one')).toEqual([nativeInput]);
    await request(socket, 'unsubscribe', 'thread/unsubscribe', { threadId: 'one' });
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  });

  it('shares a stream between panels and releases it after the last panel leaves', async () => {
    const api = createApi();
    const dispose = vi.fn();
    vi.mocked(api.subscribeThreadEvents).mockResolvedValue(dispose);
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const a = await connect(server.getCapability().localAppServerUrl);
    const b = await connect(server.getCapability().localAppServerUrl);
    for (const socket of [a, b]) {
      await request(socket, 'init', 'initialize');
      socket.send(JSON.stringify({ method: 'initialized' }));
      await request(socket, 'resume', 'thread/resume', { threadId: 'one', excludeTurns: true, chrome: { includeDisplay: true } });
    }
    expect(api.subscribeThreadEvents).toHaveBeenCalledTimes(1);
    await request(a, 'leave', 'thread/unsubscribe', { threadId: 'one' });
    expect(dispose).not.toHaveBeenCalled();
    b.close();
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  });
  it('releases a pending subscription after its panel disconnects', async () => {
    const api = createApi();
    const dispose = vi.fn();
    let resolveSubscription!: (dispose: () => void) => void;
    vi.mocked(api.subscribeThreadEvents).mockReturnValue(
      new Promise(resolve => {
        resolveSubscription = resolve;
      }),
    );
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    await request(socket, 'init', 'initialize');
    socket.send(JSON.stringify({ method: 'initialized' }));
    socket.send(JSON.stringify({ id: 'read', method: 'thread/resume', params: { threadId: 'one', excludeTurns: true } }));
    await vi.waitFor(() => expect(api.subscribeThreadEvents).toHaveBeenCalledTimes(1));
    const closed = new Promise<void>(resolve => socket.once('close', () => resolve()));
    socket.close();
    await closed;
    resolveSubscription(dispose);
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
    expect(api.getMessages).not.toHaveBeenCalled();
  });

  it('keeps a pending subscription for a replacement panel after the first disconnects', async () => {
    const api = createApi();
    const dispose = vi.fn();
    let resolveSubscription!: (dispose: () => void) => void;
    vi.mocked(api.subscribeThreadEvents).mockReturnValue(
      new Promise(resolve => {
        resolveSubscription = resolve;
      }),
    );
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const url = server.getCapability().localAppServerUrl;
    const a = await connect(url);
    await request(a, 'init', 'initialize');
    a.send(JSON.stringify({ method: 'initialized' }));
    a.send(JSON.stringify({ id: 'read', method: 'thread/resume', params: { threadId: 'one', excludeTurns: true } }));
    await vi.waitFor(() => expect(api.subscribeThreadEvents).toHaveBeenCalledTimes(1));
    const closed = new Promise<void>(resolve => a.once('close', () => resolve()));
    a.close();
    await closed;
    const b = await connect(url);
    await request(b, 'init', 'initialize');
    b.send(JSON.stringify({ method: 'initialized' }));
    const read = request(b, 'resume', 'thread/resume', { threadId: 'one', excludeTurns: true, chrome: { includeDisplay: true } });
    await vi.waitFor(() => expect(api.getTurnState).toHaveBeenCalledTimes(2));
    resolveSubscription(dispose);
    await expect(read).resolves.toMatchObject({ result: { thread: { id: 'one' } } });
    expect(api.subscribeThreadEvents).toHaveBeenCalledTimes(1);
    expect(dispose).not.toHaveBeenCalled();
    await request(b, 'leave', 'thread/unsubscribe', { threadId: 'one' });
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  });

  it('requires the fixed extension origin and capability URL', async () => {
    server = new ChromeExtensionChatServer(createApi(), token, '1.0.0');
    await server.start();
    const capability = server.getCapability();

    await expect(
      connect(capability.localAppServerUrl, 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
    ).rejects.toThrow();
    await expect(
      connect(capability.localAppServerUrl.replace(token, 'b'.repeat(64))),
    ).rejects.toThrow();
  });

  it('uses the Codex app-server request and notification shape', async () => {
    const api = createApi();
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);

    await expect(request(socket, '1', 'initialize')).resolves.toMatchObject({
      id: '1',
      result: { platformFamily: expect.any(String), userAgent: expect.stringContaining('/codex-compatible'),
        codexHome: expect.any(String) },
    });
    socket.send(JSON.stringify({ method: 'initialized' }));
    await expect(request(socket, '2', 'thread/list')).resolves.toMatchObject({
      result: { data: [{ id: 'one', status: { type: 'notLoaded' } }], nextCursor: null },
    });
    await expect(
      request(socket, '3', 'thread/read', { includeTurns: false, chrome: { includeDisplay: true }, threadId: 'one' }),
    ).resolves.toMatchObject({
      result: {
        thread: {
          id: 'one',
          turns: [],
          chrome: { display: { turns: [{ items: [{ text: 'Hello', type: 'agentMessage', phase: null }] }] } },
        },
      },
    });
    await expect(
      request(socket, 'options', 'chrome/composer/options', { threadId: 'one' }),
    ).resolves.toMatchObject({
      result: {
        modelRef: 'provider/model',
        models: [{ id: 'provider/model', name: 'Model' }],
        permissionMode: 'full',
      },
    });
    await expect(
      request(socket, '4', 'turn/start', {
        input: [{ text: 'Question', type: 'text' }],
        model: 'provider/model',
        chrome: { attachments: [{ base64Data: 'aGVsbG8=', mimeType: 'text/plain', name: 'note.txt' }],
          permissionMode: 'auto' },
        threadId: 'one',
      }),
    ).resolves.toMatchObject({
      result: { turn: { error: null, id: fixtureTurnId, items: [], status: 'inProgress' } },
    });
    expect(api.sendMessage).toHaveBeenCalledWith({
      clientTurnId: fixtureTurnId,
      expectedWorkspaceRoot: 'C:\\workspace',
      attachments: [{ base64Data: 'aGVsbG8=', mimeType: 'text/plain', name: 'note.txt' }],
      message: 'Question',
      modelRef: 'provider/model',
      pageContext: undefined,
      permissionMode: 'auto',
      sessionId: 'one',
    }, expect.objectContaining({ assertCurrent: expect.any(Function) }));
    await expect(
      request(socket, '5', 'turn/start', {
        input: [{ text: 'Question', type: 'text' }],
        chrome: { permissionMode: 'unexpected' },
        threadId: 'one',
      }),
    ).resolves.toMatchObject({ error: { message: 'Invalid permission mode.' } });
    socket.close();
  });

  it('restores a thread notification subscription when the client resumes it', async () => {
    const api = createApi();
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const url = server.getCapability().localAppServerUrl;
    const reader = await connect(url);
    const sender = await connect(url);
    await request(reader, 'reader-init', 'initialize');
    reader.send(JSON.stringify({ method: 'initialized' }));
    await request(sender, 'sender-init', 'initialize');
    sender.send(JSON.stringify({ method: 'initialized' }));
    await request(reader, 'resume', 'thread/resume', { excludeTurns: true, chrome: { includeDisplay: true }, threadId: 'one' });

    const notification = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Timed out waiting for notification.')),
        2_000,
      );
      const onMessage = (data: WebSocket.RawData) => {
        const message = JSON.parse(data.toString()) as Record<string, unknown>;
        if (message.method !== 'turn/started') return;
        clearTimeout(timeout);
        reader.off('message', onMessage);
        resolve(message);
      };
      reader.on('message', onMessage);
    });

    await request(sender, 'turn', 'turn/start', {
      input: [{ text: 'Question', type: 'text' }],
      threadId: 'one',
    });
    await expect(notification).resolves.toMatchObject({
      method: 'turn/started',
      params: { threadId: 'one' },
    });
    reader.close();
    sender.close();
  });

  it('keeps active turn reconciliation running across an app-server restart', async () => {
    const api = createApi();
    let historyReads = 0;
    vi.mocked(api.getMessages).mockImplementation(async () => {
      historyReads += 1;
      return historyReads === 1
        ? [{ role: 'assistant', text: 'Earlier answer' }]
        : [
            { role: 'user', text: 'Question' },
            { role: 'assistant', text: 'Final answer' },
          ];
    });
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const original = await connect(server.getCapability().localAppServerUrl);
    await request(original, 'init', 'initialize');
    original.send(JSON.stringify({ method: 'initialized' }));
    await request(original, 'turn', 'turn/start', {
      input: [{ text: 'Question', type: 'text' }],
      threadId: 'one',
    });

    await server.restart();
    const reconnected = await connect(server.getCapability().localAppServerUrl);
    await request(reconnected, 'reinit', 'initialize');
    reconnected.send(JSON.stringify({ method: 'initialized' }));
    const completion = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Timed out waiting for completion.')),
        3_000,
      );
      const onMessage = (data: WebSocket.RawData) => {
        const message = JSON.parse(data.toString()) as Record<string, unknown>;
        if (message.method !== 'turn/completed') return;
        clearTimeout(timeout);
        reconnected.off('message', onMessage);
        resolve(message);
      };
      reconnected.on('message', onMessage);
    });
    await request(reconnected, 'resume', 'thread/resume', { excludeTurns: true, chrome: { includeDisplay: true }, threadId: 'one' });

    await expect(completion).resolves.toMatchObject({
      method: 'turn/completed',
      params: { threadId: 'one' },
    });
    reconnected.close();
  });

  it('keeps polling briefly when final history lags behind terminal status', async () => {
    const api = createApi();
    let historyReads = 0;
    vi.mocked(api.getMessages).mockImplementation(async () => {
      historyReads += 1;
      return historyReads < 6
        ? [
            { role: 'user', text: 'Question' },
            ...(historyReads > 1
              ? [{ role: 'assistant', text: '', thinking: 'Still working.' }]
              : []),
          ]
        : [
            { role: 'user', text: 'Question' },
            { role: 'assistant', text: 'Delayed answer' },
          ];
    });
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);

    await request(socket, '1', 'initialize');
    socket.send(JSON.stringify({ method: 'initialized' }));
    const finalHistory = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Timed out waiting for final history.')),
        5_000,
      );
      const onMessage = (data: WebSocket.RawData) => {
        const message = JSON.parse(data.toString()) as {
          method?: string;
          params?: { display?: { turns?: Array<{ items?: Array<{ text?: string }> }> } };
        };
        const hasAnswer = message.params?.display?.turns?.some(turn =>
          turn.items?.some(item => item.text === 'Delayed answer'),
        );
        if (message.method !== 'chrome/thread/updated' || !hasAnswer) return;
        clearTimeout(timeout);
        socket.off('message', onMessage);
        resolve(message as Record<string, unknown>);
      };
      socket.on('message', onMessage);
    });

    await request(socket, '2', 'turn/start', {
      input: [{ text: 'Question', type: 'text' }],
      threadId: 'one',
    });

    await expect(finalHistory).resolves.toMatchObject({ method: 'chrome/thread/updated' });
    expect(historyReads).toBeGreaterThanOrEqual(6);
    socket.close();
  });

  it('forwards the real run error in the completion notification', async () => {
    const api = createApi();
    vi.mocked(api.readThreadStatus).mockReturnValue('error');
    vi.mocked(api.listSessions).mockReturnValue([
      {
        createdAt: 1_000,
        cwd: 'C:\\workspace',
        id: 'one',
        permissionMode: 'full',
        status: 'error',
        title: 'One',
        updatedAt: 2_000,
      },
    ]);
    vi.mocked(api.consumeTurnError).mockReturnValue('Provider quota exceeded.');
    vi.mocked(api.getTurnState).mockResolvedValue({
      id: fixtureTurnId,
      status: 'failed',
      executionSettled: true,
    });
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    await request(socket, '1', 'initialize');
    socket.send(JSON.stringify({ method: 'initialized' }));
    const completion = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Timed out waiting for completion.')),
        3_000,
      );
      const onMessage = (data: WebSocket.RawData) => {
        const message = JSON.parse(data.toString()) as Record<string, unknown>;
        if (message.method !== 'turn/completed') return;
        clearTimeout(timeout);
        socket.off('message', onMessage);
        resolve(message);
      };
      socket.on('message', onMessage);
    });

    await request(socket, '2', 'turn/start', {
      input: [{ text: 'Question', type: 'text' }],
      threadId: 'one',
    });

    await expect(completion).resolves.toMatchObject({
      params: {
        turn: {
          error: { message: 'Provider quota exceeded.' },
          status: 'failed',
        },
      },
    });
    expect(api.consumeTurnError).toHaveBeenCalledWith('one', fixtureTurnId);
    socket.close();
  });

  it('does not use an old assistant reply to complete a newly interrupted pending input', async () => {
    const api = createApi();
    vi.mocked(api.readThreadStatus).mockReturnValue('error');
    vi.mocked(api.getTurnState).mockResolvedValue({
      id: fixtureTurnId,
      status: 'failed',
      executionSettled: true,
    });
    vi.mocked(api.listSessions).mockReturnValue([
      {
        createdAt: 1_000,
        cwd: 'C:\\workspace',
        id: 'one',
        permissionMode: 'full',
        status: 'error',
        title: 'One',
        updatedAt: 2_000,
      },
    ]);
    const old = [
      { role: 'user', text: 'Old question' },
      { role: 'assistant', text: 'Old reply' },
    ];
    vi.mocked(api.getMessages)
      .mockResolvedValueOnce(old)
      .mockResolvedValue([
        ...old,
        { role: 'user', text: 'New question', pendingInput: { id: 'p', state: 'interrupted' } },
      ]);
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    await request(socket, '1', 'initialize');
    socket.send(JSON.stringify({ method: 'initialized' }));
    const completion = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Timed out waiting for completion.')),
        10_000,
      );
      const onMessage = (data: WebSocket.RawData) => {
        const message = JSON.parse(data.toString()) as Record<string, unknown>;
        if (message.method !== 'turn/completed') return;
        clearTimeout(timeout);
        socket.off('message', onMessage);
        resolve(message);
      };
      socket.on('message', onMessage);
    });

    await request(socket, '2', 'turn/start', {
      input: [{ text: 'Question', type: 'text' }],
      threadId: 'one',
    });

    await expect(completion).resolves.toMatchObject({
      params: {
        turn: {
          error: null,
          status: 'failed',
        },
      },
    });
    expect(api.consumeTurnError).toHaveBeenCalledWith('one', fixtureTurnId);
    socket.close();
  }, 12_000);

  it('does not fail a turn while Gateway still reports the runtime as active', async () => {
    const api = createApi();
    vi.mocked(api.readThreadStatus).mockReturnValue('error');
    let runtimeReads = 0;
    vi.mocked(api.listSessions).mockReturnValue([
      {
        createdAt: 1_000,
        cwd: 'C:\\workspace',
        id: 'one',
        permissionMode: 'full',
        status: 'error',
        title: 'One',
        updatedAt: 2_000,
      },
    ]);
    vi.mocked(api.getThreadRuntimeStatus).mockImplementation(async () => {
      runtimeReads += 1;
      return { known: true, running: runtimeReads < 4 };
    });
    vi.mocked(api.getTurnState).mockImplementation(async () => ({
      id: fixtureTurnId,
      status: runtimeReads < 4 ? 'inProgress' : 'completed',
      executionSettled: runtimeReads >= 4,
    }));
    vi.mocked(api.getMessages).mockImplementation(async () =>
      runtimeReads < 4
        ? [{ role: 'user', text: 'Question' }]
        : [
            { role: 'user', text: 'Question' },
            { role: 'assistant', text: 'Recovered answer' },
          ],
    );
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    await request(socket, '1', 'initialize');
    socket.send(JSON.stringify({ method: 'initialized' }));
    const completion = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Timed out waiting for completion.')),
        5_000,
      );
      const onMessage = (data: WebSocket.RawData) => {
        const message = JSON.parse(data.toString()) as Record<string, unknown>;
        if (message.method !== 'turn/completed') return;
        clearTimeout(timeout);
        socket.off('message', onMessage);
        resolve(message);
      };
      socket.on('message', onMessage);
    });

    await request(socket, '2', 'turn/start', {
      input: [{ text: 'Question', type: 'text' }],
      threadId: 'one',
    });

    await expect(completion).resolves.toMatchObject({
      params: { turn: { error: null, status: 'completed' } },
    });
    expect(api.getThreadRuntimeStatus).toHaveBeenCalledWith('one', { forceRefresh: true });
    socket.close();
  });

  it('projects thinking and tool activity into thread items', async () => {
    const api = createApi();
    vi.mocked(api.getMessages).mockResolvedValue([
      { role: 'user', text: 'Inspect it' },
      { role: 'assistant', text: '', thinking: 'I should read the file.' },
      {
        role: 'tool_use',
        text: '{"path":"notes.txt"}',
        toolInput: { path: 'notes.txt' },
        toolName: 'read',
        toolUseId: 'tool-1',
      },
      {
        role: 'tool_result',
        text: 'hello',
        isError: false,
        toolName: 'read',
        toolUseId: 'tool-1',
      },
      { role: 'assistant', text: 'Done' },
    ]);
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    await request(socket, '1', 'initialize');
    socket.send(JSON.stringify({ method: 'initialized' }));

    const response = await request(socket, '2', 'thread/read', {
      includeTurns: false, chrome: { includeDisplay: true }, threadId: 'one',
    });
    const thread = (response.result as { thread: { turns: unknown[]; chrome: { display: unknown } } }).thread;
    expect(thread.turns).toEqual([]);
    expect(thread.chrome.display).toMatchObject({
      turns: [
        {
          items: [
            { type: 'userMessage' },
            { content: ['I should read the file.'], type: 'reasoning' },
            {
              input: { path: 'notes.txt' },
              output: 'hello',
              status: 'completed',
              toolName: 'read',
              type: 'toolCall',
            },
            { text: 'Done', type: 'agentMessage' },
          ],
        },
      ],
    });
    socket.close();
  });

  it('keeps the last successful history while transient refreshes fail', async () => {
    const api = createApi();
    let reads = 0;
    vi.mocked(api.getMessages).mockImplementation(async () => {
      reads += 1;
      if (reads === 1) return [{ role: 'user', text: 'Question' }];
      if (reads < 4) throw new Error('Temporary history failure.');
      return [
        { role: 'user', text: 'Question' },
        { role: 'assistant', text: 'Recovered answer' },
      ];
    });
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    await request(socket, '1', 'initialize');
    socket.send(JSON.stringify({ method: 'initialized' }));
    const updates: Array<Record<string, unknown>> = [];
    const recovered = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for recovery.')), 4_000);
      socket.on('message', data => {
        const message = JSON.parse(data.toString()) as { method?: string; params?: { display?: unknown } };
        if (message.method !== 'chrome/thread/updated' || !message.params?.display) return;
        updates.push(message);
        if (JSON.stringify(message).includes('Recovered answer')) {
          clearTimeout(timeout);
          resolve();
        }
      });
    });

    await request(socket, '2', 'turn/start', {
      input: [{ text: 'Question', type: 'text' }],
      threadId: 'one',
    });
    await recovered;

    expect(updates).toHaveLength(1);
    expect(JSON.stringify(updates[0])).toContain('Recovered answer');
    socket.close();
  });

  it('uses delta reads during a running turn instead of rebuilding every poll', async () => {
    const api = createApi();
    vi.mocked(api.readThreadStatus).mockReturnValue('running');
    vi.mocked(api.getTurnState).mockResolvedValue({
      id: fixtureTurnId,
      status: 'inProgress',
      executionSettled: false,
    });
    vi.mocked(api.listSessions).mockReturnValue([
      {
        createdAt: 1_000,
        cwd: 'C:\\workspace',
        id: 'one',
        permissionMode: 'full',
        status: 'running',
        title: 'One',
        updatedAt: 2_000,
      },
    ]);
    vi.mocked(api.getThreadRuntimeStatus).mockResolvedValue({ known: true, running: true });
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    await request(socket, '1', 'initialize');
    socket.send(JSON.stringify({ method: 'initialized' }));
    await request(socket, '2', 'turn/start', {
      input: [{ text: 'Question', type: 'text' }],
      threadId: 'one',
    });

    await new Promise(resolve => setTimeout(resolve, 1_200));

    const pollOptions = vi
      .mocked(api.getMessages)
      .mock.calls.slice(1)
      .map(([, options]) => options);
    expect(pollOptions.filter(options => options?.forceFullSnapshot === true)).toHaveLength(1);
    expect(pollOptions.some(options => options?.forceFullSnapshot === false)).toBe(true);
    socket.close();
  });

  it('retains an exact unconfirmed turn after idle, final content and a Stop ACK', async () => {
    const api = createApi();
    const clientTurnId = 'd28c0cb6-9ddc-4118-885b-4420a16f7a9a';
    vi.mocked(api.sendMessage).mockResolvedValue({
      sessionId: 'one',
      runId: clientTurnId,
      nativeRunId: 'native-run',
    });
    vi.mocked(api.getTurnState).mockResolvedValue({
      id: clientTurnId,
      nativeRunId: 'native-run',
      status: 'unknown',
      executionSettled: false,
    });
    server = new ChromeExtensionChatServer(api, token, 'test');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    await request(socket, 'init', 'initialize');
    socket.send(JSON.stringify({ method: 'initialized' }));
    const notifications: Array<{ method?: string }> = [];
    socket.on('message', data => notifications.push(JSON.parse(data.toString())));
    const started = await request(socket, 'start', 'turn/start', {
      threadId: 'one',
      chrome: { clientTurnId },
      input: [{ type: 'text', text: 'Question' }],
    });
    expect(started).toMatchObject({
      result: {
        turn: {
          id: clientTurnId,
        },
        chrome: { activeTurn: { id: clientTurnId, nativeRunId: 'native-run', executionSettled: false } },
      },
    });
    expect(api.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ clientTurnId }),
      expect.objectContaining({ assertCurrent: expect.any(Function) }));
    expect(
      await request(socket, 'stale-stop', 'turn/interrupt', {
        threadId: 'one',
        turnId: 'old-turn',
      }),
    ).toHaveProperty('error');
    expect(api.interruptThread).not.toHaveBeenCalled();
    expect(
      await request(socket, 'stop', 'turn/interrupt', { threadId: 'one', turnId: clientTurnId }),
    ).toMatchObject({ result: {} });
    expect(api.interruptThread).toHaveBeenCalledWith('one', clientTurnId);
    await new Promise(resolve => setTimeout(resolve, 1_650));
    expect(notifications.some(message => message.method === 'turn/completed')).toBe(false);
    expect(
      await request(socket, 'read', 'thread/read', { threadId: 'one', chrome: { turnId: clientTurnId } }),
    ).toMatchObject({
      result: { thread: { chrome: { activeTurn: { id: clientTurnId, status: 'unknown', executionSettled: false } } } },
    });
    socket.close();
  });

  it('rejects invalid input as explicitly unsent and does not dispatch it', async () => {
    const api = createApi();
    server = new ChromeExtensionChatServer(api, token, 'test');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    await request(socket, 'init', 'initialize');
    socket.send(JSON.stringify({ method: 'initialized' }));
    expect(
      await request(socket, 'invalid', 'turn/start', {
        threadId: 'one',
        chrome: { clientTurnId: 'not-a-uuid' },
        input: [{ type: 'text', text: 'Question' }],
      }),
    ).toMatchObject({ error: { data: { requestSent: false } } });
    expect(api.sendMessage).not.toHaveBeenCalled();
    socket.close();
  });

  it('does not send a turn when its baseline history cannot be established', async () => {
    const api = createApi();
    vi.mocked(api.getMessages).mockRejectedValue(new Error('History unavailable.'));
    server = new ChromeExtensionChatServer(api, token, '1.0.0');
    await server.start();
    const socket = await connect(server.getCapability().localAppServerUrl);
    await request(socket, '1', 'initialize');
    socket.send(JSON.stringify({ method: 'initialized' }));

    await expect(
      request(socket, '2', 'turn/start', {
        input: [{ text: 'Question', type: 'text' }],
        threadId: 'one',
      }),
    ).resolves.toMatchObject({ error: { message: 'History unavailable.' } });
    expect(api.sendMessage).not.toHaveBeenCalled();
    socket.close();
  });
});
