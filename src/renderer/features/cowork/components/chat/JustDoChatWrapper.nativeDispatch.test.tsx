// @vitest-environment jsdom

import { McpAppMethod } from '@shared/plugins/mcpApps';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { type ComponentProps, createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatController } from '@/libs/openclaw-chat/gateway/chat-controller';
import { McpAppSession } from '@/libs/openclaw-chat/gateway/mcp-app/mcp-app-session';

import type { McpAppComposerMenu } from '../mcpApps/McpAppsControls';
import {
  MCP_APP_WORKSPACE_EVENT,
  type McpAppWorkspaceLoadEntry,
} from '../mcpApps/workspaceApps';
import JustDoChatWrapper, { type JustDoChatWrapperRef } from './JustDoChatWrapper';

const nativeKey = 'agent:main:native-worktree-fixture';
const fixture = vi.hoisted(() => ({
  session: { id: 'native-product-session', agentId: 'main', nativeSessionKey: '' },
}));
vi.mock('react-redux', () => ({ useSelector: () => fixture.session }));
vi.mock('@/app/shell/startup/routing/useEngineReadiness', () => ({
  useEngineReadiness: () => ({ ready: true, pending: false, failed: false }),
}));
vi.mock('@/services/i18n', () => ({ i18nService: { t: (key: string) => key } }));
vi.mock('./ChatMessageDisplay', () => ({ default: () => <div /> }));

beforeEach(() => {
  vi.spyOn(McpAppSession.prototype, 'discover').mockResolvedValue({ servers: [] });
  fixture.session.nativeSessionKey = nativeKey;
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      mcpApps: {
        questions: vi.fn().mockResolvedValue({ success: true, value: [] }),
        onQuestionsChanged: vi.fn(() => () => undefined),
      },
      openclaw: {
        engine: {
          getPort: vi.fn().mockResolvedValue({ success: true, port: 1 }),
          getToken: vi.fn().mockResolvedValue({ success: true, token: 'fixture' }),
        },
      },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function setup(
  request = vi.fn().mockResolvedValue({ ok: true, aborted: false, runIds: [] }),
  props?: Pick<ComponentProps<typeof JustDoChatWrapper>, 'onActivityChange' | 'onMcpAppMenuChange'>,
) {
  const reload = vi.spyOn(ChatController.prototype, 'loadHistory').mockResolvedValue(true);
  const connect = vi.spyOn(ChatController.prototype, 'connect').mockImplementation(async function (
    this: ChatController,
  ) {
    this.state.connected = true;
    this.state.initialHistoryReady = true;
    this.state.currentSessionId = 'native-runtime-session';
    this.state.client = { request, stop: vi.fn(), generation: 1 } as unknown as NonNullable<
      ChatController['state']['client']
    >;
  });
  const ref = createRef<JustDoChatWrapperRef>();
  render(<JustDoChatWrapper ref={ref} {...props} />);
  await waitFor(() => expect(connect).toHaveBeenCalledOnce());
  const controller = connect.mock.instances[0] as ChatController;
  act(() => controller.setPendingUserMessage('please stop'));
  const params = { sessionKey: nativeKey, idempotencyKey: 'initial-stop', message: 'please stop' };
  return { ref, controller, request, reload, params };
}

it('opens a global App on the authenticated session while chat draft input is unavailable', async () => {
  const entry = {
    serverName: 'drawio',
    toolName: 'open_editor',
    uiResourceUri: 'ui://drawio/editor',
  };
  vi.mocked(McpAppSession.prototype.discover).mockResolvedValue({
    servers: [
      {
        serverName: entry.serverName,
        label: 'draw.io',
        entrypoints: [
          {
            toolName: entry.toolName,
            resourceUri: entry.uiResourceUri,
            title: 'draw.io',
            entrypoint: { type: 'global' },
          },
        ],
      },
    ],
  });
  const viewId = 'mcp-app-editor';
  const request = vi.fn().mockResolvedValue({
    viewId,
    preview: {
      kind: 'canvas',
      mcpApp: { ...entry, viewId, originSessionKey: nativeKey },
      view: { id: viewId, title: 'draw.io' },
      presentation: { target: 'assistant_message', sandbox: 'scripts' },
    },
  });
  const onMcpAppMenuChange = vi.fn<(menu: McpAppComposerMenu) => void>();
  await setup(request, { onMcpAppMenuChange });
  await waitFor(() => expect(onMcpAppMenuChange.mock.lastCall?.[0].items).toHaveLength(1));

  const onOpen = vi.fn<(event: CustomEvent<McpAppWorkspaceLoadEntry>) => void>();
  window.addEventListener(MCP_APP_WORKSPACE_EVENT, onOpen as EventListener, { once: true });
  const [editor] = onMcpAppMenuChange.mock.lastCall![0].items;
  editor.onSelect();
  const result = await onOpen.mock.lastCall![0].detail.load(new AbortController().signal);

  expect(result.preview.viewId).toBe(viewId);
  expect(result.context.canDraft()).toBe(false);
  expect(request).toHaveBeenCalledExactlyOnceWith(
    McpAppMethod.Launch,
    expect.objectContaining({
      serverName: entry.serverName,
      toolName: entry.toolName,
      sessionKey: nativeKey,
    }),
    expect.anything(),
  );
});

describe('actual wrapper initial native dispatch lifecycle', () => {
  it('reports a native foreground run to the composer only while it owns execution', async () => {
    const reports = vi.fn();
    const { ref, controller, params } = await setup(
      vi.fn().mockRejectedValue(new Error('Transport lost')), { onActivityChange: reports },
    );
    await act(async () => {
      await expect(ref.current!.dispatchInitialTurn(params)).rejects.toMatchObject({ requestSent: true });
    });
    expect(reports).toHaveBeenLastCalledWith(expect.any(Object), nativeKey, null);
    const { handleEvent } = controller as unknown as {
      handleEvent: (event: { event: string; payload: unknown }) => void;
    };
    const emitLifecycle = (seq: number, data: Record<string, unknown>) => act(() => {
      handleEvent.call(controller, {
        event: 'agent', payload: {
          runId: params.idempotencyKey, sessionKey: nativeKey, sessionId: 'native-runtime-session',
          seq, ts: Date.now(), stream: 'lifecycle', data,
        },
      });
    });

    emitLifecycle(1, { phase: 'start' });
    expect(reports).toHaveBeenLastCalledWith(expect.any(Object), nativeKey, params.idempotencyKey);
    emitLifecycle(2, {
      phase: 'end', executionSettled: true, yielded: true, livenessState: 'paused', stopReason: 'end_turn',
    });
    expect(reports).toHaveBeenLastCalledWith(expect.any(Object), nativeKey, null);
  });

  it('admits the prepared first send after subscription while history is still loading', async () => {
    const { ref, controller, request, params } = await setup();
    controller.state.initialHistoryReady = false;
    controller.state.chatLoading = true;
    const internals = controller as unknown as {
      subscribedMessageSessionKey: string | null;
      suspendedRunId: string | null;
    };
    internals.subscribedMessageSessionKey = null;
    expect(ref.current!.isInitialDispatchReady(nativeKey)).toBe(false);
    internals.subscribedMessageSessionKey = nativeKey;
    expect(ref.current!.isInitialDispatchReady(nativeKey)).toBe(true);
    expect(ref.current!.isInitialDispatchReady('other-session')).toBe(false);
    internals.suspendedRunId = 'unresolved-run';
    expect(ref.current!.isInitialDispatchReady(nativeKey)).toBe(false);
    internals.suspendedRunId = null;
    await act(async () => {
      await ref.current!.dispatchInitialTurn(params);
    });
    expect(request).toHaveBeenCalledWith('chat.send', params);
    controller.state.connected = false;
    expect(ref.current!.isInitialDispatchReady(nativeKey)).toBe(false);
  });

  it.each([false, true])('retains the delegated send owner while acceptance is unknown (in-flight=%s)', async inFlight => {
    const request = inFlight
      ? vi.fn().mockResolvedValue({ runId: 'initial-stop', status: 'in_flight' })
      : vi.fn().mockRejectedValue(new Error('Transport lost'));
    const { ref, controller, params } = await setup(request);
    const onUnconfirmed = vi.fn();
    await expect(ref.current!.dispatchInitialTurn(params, undefined, onUnconfirmed)).rejects.toMatchObject({
      requestSent: true,
    });
    expect(onUnconfirmed).toHaveBeenCalledWith('native-runtime-session');
    expect(controller.state.chatRunId).toBe(params.idempotencyKey);
    expect(request).toHaveBeenCalledExactlyOnceWith('chat.send', params);
    const internal = controller as unknown as {
      handleClose(): void;
      suspendedRunId: string | null;
    };
    internal.handleClose();
    expect(internal.suspendedRunId).toBe(params.idempotencyKey);
    expect(controller.state.chatSending).toBe(true);
  });

  it('does not bind a send owner when preflight rejects the selected session', async () => {
    const { ref, controller, request, params } = await setup();
    await expect(
      ref.current!.dispatchInitialTurn({ ...params, sessionKey: 'other-session' }),
    ).rejects.toMatchObject({ requestSent: false });
    expect(controller.state.chatRunId).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('retires a confirmed cancelled first send before its first native stream frame', async () => {
    const { ref, controller, params } = await setup(
      vi.fn().mockResolvedValue({ runId: 'initial-stop' }),
    );
    await ref.current!.dispatchInitialTurn(params);
    expect(controller.state.transcript.activeTurn).toBeNull();
    controller.settleConfirmedRun(nativeKey, params.idempotencyKey, 'aborted');
    controller.clearSending(nativeKey, params.idempotencyKey);
    controller.clearSending(nativeKey, null);
    expect(controller.state.chatSending).toBe(false);
    expect(controller.state.pendingUserMessage).toBeNull();
  });

  it('lets start-failure cleanup retire an owner after a definite client rejection', async () => {
    const request = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('Not sent'), { requestSent: false }));
    const { ref, controller, params } = await setup(request);
    await expect(ref.current!.dispatchInitialTurn(params)).rejects.toMatchObject({
      requestSent: false,
    });
    expect(request).toHaveBeenCalledExactlyOnceWith('chat.send', params);
    // CoworkView owns failed-start cleanup; the wrapper must propagate the
    // definite result without retrying or claiming a terminal execution.
    controller.clearSending(nativeKey);
    expect(controller.state.chatRunId).toBeNull();
    expect(controller.state.chatSending).toBe(false);
    expect(controller.state.transcript.terminalRunIds.has(params.idempotencyKey)).toBe(false);
  });

  it('connects a cold native worktree session using its persisted key', async () => {
    const { controller } = await setup();
    expect(controller.state.sessionKey).toBe(nativeKey);
  });

  it('retires the optimistic initial control prompt so a normal next message can be sent', async () => {
    const { ref, controller, request, reload, params } = await setup();
    expect(controller.state.chatSending).toBe(true);
    await act(async () => {
      await expect(ref.current!.dispatchInitialTurn(params)).resolves.toEqual({
        ok: true,
        aborted: false,
        runIds: [],
      });
    });
    expect(controller.state.chatSending).toBe(false);
    expect(controller.state.pendingUserMessage).toBeNull();
    expect(reload).toHaveBeenCalledExactlyOnceWith(true);
    request.mockResolvedValueOnce({ runId: 'normal-next-message', status: 'ok' });
    await act(async () => {
      await expect(
        ref.current!.sendMessage('Now explore this scenario', [], undefined, {
          clientTurnId: 'normal-next-message',
        }),
      ).resolves.toBeUndefined();
    });
    expect(request.mock.calls.map(([method]) => method)).toEqual(['chat.send', 'chat.send']);
  });

  it('does not clear a replacement run after a late control acknowledgement', async () => {
    let acknowledge!: (receipt: unknown) => void;
    const response = new Promise(resolve => {
      acknowledge = resolve;
    });
    const { ref, controller, params } = await setup(vi.fn(() => response));
    const pending = ref.current!.dispatchInitialTurn(params);
    controller.state.chatRunId = 'replacement-run';
    acknowledge({ ok: true, aborted: false, runIds: [] });
    await act(async () => {
      await pending;
    });
    expect(controller.state.chatSending).toBe(true);
    expect(controller.state.chatRunId).toBe('replacement-run');
    expect(controller.state.pendingUserMessage).not.toBeNull();
  });

  it('does not mutate another selected conversation after a late control acknowledgement', async () => {
    let acknowledge!: (receipt: unknown) => void;
    const response = new Promise(resolve => {
      acknowledge = resolve;
    });
    const { ref, controller, reload, params } = await setup(vi.fn(() => response));
    const pending = ref.current!.dispatchInitialTurn(params);
    controller.state.sessionKey = 'agent:main:other';
    controller.state.chatRunId = 'other-run';
    acknowledge({ ok: true, aborted: false, runIds: [] });
    await act(async () => {
      await pending;
    });
    expect(controller.state.chatSending).toBe(true);
    expect(controller.state.chatRunId).toBe('other-run');
    expect(reload).not.toHaveBeenCalled();
  });
});
