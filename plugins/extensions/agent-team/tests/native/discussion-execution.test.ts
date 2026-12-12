import { readAppExecutionSourceBinding } from '@app-plugin/sdk/execution-source';
import { beforeEach, expect, it, vi } from 'vitest';

import { executeGroupDiscussion } from '../../discussion/discussion-execution';
import { discussionExecutionPolicyFingerprint } from '../../discussion/discussion-source-policy';

const sdk = vi.hoisted(() => ({
  dispatch: vi.fn(),
  getSessionEntryAsync: vi.fn(),
  group: vi.fn(),
  reply: vi.fn(),
  append: vi.fn(),
  identity: { agentId: 'alice', sessionKey: 'agent:alice:agent-team:group:room' },
}));
vi.mock('openclaw/plugin-sdk/channel-inbound', () => ({
  dispatchChannelInboundTurn: sdk.dispatch,
  getGroupThreadDeliverySession: () => sdk.identity,
  resolveGroupThreadMentionFacts: () => ({}),
  resolveGroupThreadConfig: ({ cfg, channel, peerId }) => cfg.broadcast[`${channel}:${peerId}`],
  runGroupThread: sdk.group,
}));
vi.mock('openclaw/plugin-sdk/reply-runtime', () => ({
  dispatchReplyWithBufferedBlockDispatcher: sdk.reply,
  SILENT_REPLY_TOKEN: 'NO_REPLY',
}));
vi.mock('openclaw/plugin-sdk/session-binding-runtime', async () =>
  (await import('./fixtures/sessionBinding')).sessionBindingFixture(sdk.getSessionEntryAsync),
);
vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({
  getSessionEntryAsync: sdk.getSessionEntryAsync,
}));
vi.mock('openclaw/plugin-sdk/session-transcript-runtime', () => ({
  appendSessionTranscriptMessageByIdentityStrict: async input => {
    const result = await sdk.append(input);
    return result ? { kind: 'result', result } : { kind: 'suppressed' };
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  sdk.group.mockImplementation(async ({ group, mentionedAgentIds, runTurn }) => {
    const agents = mentionedAgentIds.length ? mentionedAgentIds : group.agents;
    const results = await Promise.allSettled(agents.map(agentId => runTurn({ agentId })));
    return { failedTurns: results.filter(result => result.status === 'rejected').length };
  });
  sdk.dispatch.mockResolvedValue(undefined);
  sdk.reply.mockResolvedValue(undefined);
  sdk.getSessionEntryAsync.mockImplementation(({ agentId }) => ({
    sessionId: agentId,
    lifecycleRevision: 'rev',
    sessionRoot: '/project',
    permissionMode: 'read-only',
  }));
});

it.each(['stop-during-setup', 'native-preflight-error'] as const)(
  'keeps a managed dispatched run with no public native identity unknown: %s', async mode => {
    const members = ['alice', 'bob'].map(agentId => ({ agentId, name: agentId, sessionId: agentId,
      lifecycleRevision: 'rev', sessionRoot: '/project', permissionMode: 'read-only' }));
    const controller = new AbortController();
    let release!: () => void;
    let entered = false;
    let joined = false;
    const onExecution = vi.fn();
    const onUnobservedExecution = vi.fn();
    const dispatcher = vi.fn(async () => {
      entered = true;
      if (mode === 'native-preflight-error') throw new Error('Native preflight rejected after dispatch');
      await new Promise<void>(resolve => { release = resolve; });
      return { queuedFinal: false };
    });
    sdk.dispatch.mockImplementation(turn => turn.dispatchReplyFromConfig({
      ctx: { AgentId: turn.route.agentId }, replyOptions: turn.replyOptions,
    }));
    const work = executeGroupDiscussion({ cfg: {}, room: { id: 'room', title: 'Fixture', members,
      rounds: 1, revision: 1, generation: 0, state: 'ready', cwd: '/project', permissionMode: 'full', createdAt: 1, updatedAt: 1 },
    send: { roomId: 'room', requestId: 'request', expectedRevision: 1, message: 'Discuss', selectedAgentIds: ['alice'], rounds: 1 },
    discussionId: 'discussion', members, signal: controller.signal, requireNativeRunIdentity: true,
    onUnobservedExecution, onExecution, onReference: vi.fn(),
    channelRuntime: { commands: { isControlCommandMessage: () => false }, reply: { dispatchReplyFromConfig: dispatcher } } as never,
    }).then(() => { joined = true; return undefined; }, error => { joined = true; return error; });
    await vi.waitFor(() => expect(entered).toBe(true));
    if (mode === 'stop-during-setup') {
      controller.abort();
      expect(joined).toBe(false);
      release();
    }
    expect((await work)?.message).toBe('teamDiscussionExecutionUnknown');
    expect(onUnobservedExecution).toHaveBeenCalledOnce();
    expect(onExecution).not.toHaveBeenCalled();
  },
);

it('keeps group context and normal tools on the exact borrowed source while waiting for its whole-run outcome', async () => {
  const members = ['alice', 'main'].map(agentId => ({
    agentId,
    name: agentId,
    sessionId: agentId,
    lifecycleRevision: 'rev',
    sessionRoot: '/project',
    permissionMode: 'full',
    ...(agentId === 'main'
      ? { ownership: 'source' as const, sessionKey: 'agent:main:justdo:source' }
      : {}),
  }));
  sdk.getSessionEntryAsync.mockImplementation(({ agentId }) => ({
    sessionId: agentId,
    lifecycleRevision: 'rev',
    sessionRoot: '/project',
    permissionMode: 'full',
  }));
  let lifecycle!: (event: never) => void;
  const tool = vi.fn();
  const onOutcome = vi.fn();
  const dispatcher = vi.fn(async params => {
    expect(params.ctx).toMatchObject({
      SessionKey: 'agent:main:justdo:source',
      RuntimePolicySessionKey: 'agent:main:justdo:source',
      Provider: 'webchat',
      Surface: 'webchat',
      OriginatingChannel: 'webchat',
      ChatType: 'group',
    });
    expect(params.replyOptions).toMatchObject({ expectedExistingSessionId: 'main', pinExpectedExistingSession: true });
    expect(
      readAppExecutionSourceBinding(params.ctx.GatewayRunToolBindings, {
        sessionKey: 'agent:main:justdo:source',
        nativeSessionId: 'main',
        lifecycleRevision: 'rev',
      }),
    ).toEqual({
      version: 1,
      ownerPluginId: 'agent-team',
      sessionKey: 'agent:main:justdo:source',
      nativeSessionId: 'main',
      lifecycleRevision: 'rev',
    });
    expect(params.replyOptions.toolsAllow).toBeUndefined();
    expect(params.replyOptions.disableTools).toBeUndefined();
    params.replyOptions.onPreparedAgentRunStart({ runId: 'source-run', transcriptStart: null });
    await tool();
    expect(onOutcome).not.toHaveBeenCalled();
    lifecycle({
      runId: 'source-run',
      sessionId: 'main',
      sessionKey: 'agent:main:justdo:source',
      stream: 'lifecycle',
      data: { phase: 'end', executionSettled: true },
    } as never);
  });
  sdk.group.mockImplementation(async ({ runTurn }) => {
    await runTurn({ agentId: 'main', round: 1 });
    return { failedTurns: 0 };
  });
  sdk.reply.mockImplementation(async turn => {
    expect(turn.toolsAllow).toBeUndefined();
    expect(turn.replyOptions.toolsAllow).toBeUndefined();
    sdk.identity = { agentId: 'main', sessionKey: 'agent:main:justdo:source' };
    return turn.dispatchReplyFromConfig({ ctx: turn.ctx, replyOptions: turn.replyOptions });
  });
  await executeGroupDiscussion({
    cfg: {},
    room: {
      id: 'room',
      title: 'Discussion',
      members,
      rounds: 1,
      revision: 1,
      generation: 0,
      state: 'ready',
      cwd: '/project',
      permissionMode: 'full',
      readOnly: false,
      createdAt: 1,
      updatedAt: 1,
      sourceSessionId: 'source',
      summarySource: {
        agentId: 'main',
        sessionKey: 'agent:main:justdo:source',
        sessionId: 'main',
        lifecycleRevision: 'rev',
      },
    },
    send: {
      roomId: 'room',
      requestId: 'request',
      expectedRevision: 1,
      message: 'Check and continue',
      selectedAgentIds: [],
      rounds: 1,
    },
    discussionId: 'discussion',
    members,
    signal: new AbortController().signal,
    onAgentEvent: callback => {
      lifecycle = callback as never;
      return vi.fn();
    },
    channelRuntime: {
      commands: { isControlCommandMessage: () => false },
      reply: { dispatchReplyFromConfig: dispatcher },
    } as never,
    onExecution: vi.fn(),
    onReference: vi.fn(),
    onOutcome,
  });
  expect(tool).toHaveBeenCalledOnce();
  expect(dispatcher).toHaveBeenCalledOnce();
  expect(onOutcome).toHaveBeenCalledExactlyOnceWith('main', 'completed', 'source-run');
});

it.each(['automatic-selection', 'tool-policy'] as const)(
  'handles native %s updates during member execution without dropping authority checks',
  async change => {
    const members = ['alice', 'bob'].map(agentId => ({
      agentId,
      name: agentId,
      sessionId: agentId,
      lifecycleRevision: 'rev',
      sessionRoot: '/project',
      permissionMode: 'full',
    }));
    const entry = {
      sessionId: 'alice',
      lifecycleRevision: 'rev',
      sessionRoot: '/project',
      permissionMode: 'full',
    };
    const sourceSessionPolicy = discussionExecutionPolicyFingerprint(entry as never);
    sdk.group.mockImplementation(async ({ runTurn }) => {
      await runTurn({ agentId: 'alice', round: 1 });
      return { failedTurns: 0 };
    });
    let current = { ...entry } as Record<string, unknown>;
    sdk.getSessionEntryAsync.mockImplementation(({ agentId }) =>
      agentId === 'alice'
        ? current
        : {
            ...entry,
            sessionId: agentId,
          },
    );
    let lifecycle!: (event: never) => void;
    let nativeTurn: never;
    sdk.append.mockImplementation(async input => {
      input.preparation.source();
      return { messageId: 'public-result' };
    });
    sdk.dispatch.mockImplementation(async turn => {
      nativeTurn = turn;
      return turn.dispatchReplyFromConfig({
        ctx: { AgentId: 'alice' },
        replyOptions: turn.replyOptions,
      });
    });
    const dispatcher = vi.fn(async params => {
      sdk.identity = { agentId: 'alice', sessionKey: 'agent:alice:agent-team:group:room' };
      params.replyOptions.onPreparedAgentRunStart({ runId: 'native-run', transcriptStart: null });
      current =
        change === 'automatic-selection'
          ? {
              ...current,
              authProfileOverride: 'auto-profile',
              authProfileOverrideSource: 'auto',
              modelOverride: 'fallback',
              modelOverrideSource: 'auto',
              modelOverrideFallbackOriginModel: 'selected',
            }
          : { ...current, toolOverrides: { webSearch: false } };
      lifecycle({
        runId: 'native-run',
        sessionId: 'alice',
        sessionKey: sdk.identity.sessionKey,
        stream: 'lifecycle',
        data: { phase: 'end', executionSettled: true },
      } as never);
      await (
        nativeTurn as unknown as {
          delivery: { deliver: (payload: unknown, info: unknown) => Promise<unknown> };
        }
      ).delivery.deliver({ text: 'Verified result' }, { kind: 'final' });
    });
    const run = executeGroupDiscussion({
      cfg: {},
      room: {
        id: 'room',
        title: 'Discussion',
        members,
        rounds: 1,
        revision: 1,
        generation: 0,
        state: 'ready',
        cwd: '/project',
        permissionMode: 'full',
        createdAt: 1,
        updatedAt: 1,
      },
      send: {
        roomId: 'room',
        requestId: 'request',
        expectedRevision: 1,
        message: 'Verify',
        selectedAgentIds: [],
        rounds: 1,
      },
      discussionId: 'discussion',
      members,
      sourceSessionPolicy,
      signal: new AbortController().signal,
      onAgentEvent: callback => {
        lifecycle = callback as never;
        return vi.fn();
      },
      channelRuntime: {
        commands: { isControlCommandMessage: () => false },
        reply: { dispatchReplyFromConfig: dispatcher },
      } as never,
      onExecution: vi.fn(),
      onReference: vi.fn(),
    });
    if (change === 'automatic-selection') {
      await expect(run).resolves.toBeUndefined();
      expect(sdk.append).toHaveBeenCalledOnce();
    } else {
      await expect(run).rejects.toThrow('teamDiscussionSessionChanged');
      expect(sdk.append).not.toHaveBeenCalled();
    }
  },
);

it.each([1, 2])(
  'admits only %i full member pipelines before Native preparation',
  async capacity => {
    const members = ['alice', 'bob'].map(agentId => ({
      agentId,
      name: agentId,
      sessionId: agentId,
      lifecycleRevision: 'rev',
      sessionRoot: '/project',
      permissionMode: 'read-only',
    }));
    let releaseAlice!: () => void;
    const aliceDelivery = new Promise<void>(resolve => {
      releaseAlice = resolve;
    });
    const routes: string[] = [];
    sdk.group.mockImplementation(async ({ runTurn }) => {
      await Promise.all(members.map(member => runTurn({ agentId: member.agentId })));
      return { failedTurns: 0 };
    });
    sdk.dispatch.mockImplementation(async turn => {
      routes.push(turn.route.sessionKey);
      if (turn.route.agentId === 'alice') await aliceDelivery;
    });

    const running = executeGroupDiscussion({
      cfg: {},
      room: {
        id: 'room',
        title: 'Fixture',
        members,
        rounds: 1,
        revision: 1,
        generation: 0,
        state: 'ready',
        cwd: '/project',
        permissionMode: 'ask',
        createdAt: 1,
        updatedAt: 1,
      },
      send: {
        roomId: 'room',
        requestId: 'request',
        expectedRevision: 1,
        message: 'Topic',
        selectedAgentIds: [],
        rounds: 1,
      },
      discussionId: 'discussion',
      members,
      resources: { settingsRevision: 1, maxRounds: 4, maxTurns: 2, maxConcurrent: capacity },
      signal: new AbortController().signal,
      channelRuntime: { commands: { isControlCommandMessage: () => false } } as never,
      onExecution: vi.fn(),
      onReference: vi.fn(),
    });
    try {
      await vi.waitFor(() => expect(routes).toHaveLength(capacity));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(routes).toEqual(
        ['agent:alice:agent-team:group:room', 'agent:bob:agent-team:group:room'].slice(
          0,
          capacity,
        ),
      );
    } finally {
      releaseAlice();
      await running;
    }
    expect(routes).toEqual([
      'agent:alice:agent-team:group:room',
      'agent:bob:agent-team:group:room',
    ]);
  },
);

it('preserves accepted native ownership when the start callback rejects a changed member', async () => {
  const members = ['alice', 'bob'].map(agentId => ({
    agentId,
    name: agentId,
    sessionId: agentId,
    lifecycleRevision: 'rev',
    sessionRoot: '/project',
    permissionMode: 'read-only',
  }));
  let listener!: (event: never) => void;
  const unsubscribe = vi.fn();
  const onExecution = vi.fn();
  const onOutcome = vi.fn();
  const dispatcher = vi.fn(async params => {
    sdk.identity = { agentId: 'alice', sessionKey: 'agent:alice:agent-team:group:room' };
    sdk.getSessionEntryAsync.mockReturnValue({
      sessionId: 'replacement',
      lifecycleRevision: 'changed',
      sessionRoot: '/project',
      permissionMode: 'read-only',
    });
    params.replyOptions.onPreparedAgentRunStart({ runId: 'native-alice', transcriptStart: null });
  });
  sdk.dispatch.mockImplementation(async turn => {
    await turn.dispatchReplyFromConfig({
      ctx: { AgentId: 'alice' },
      replyOptions: turn.replyOptions,
    });
  });

  await expect(
    executeGroupDiscussion({
      cfg: {},
      room: {
        id: 'room',
        title: 'Fixture',
        members,
        rounds: 1,
        revision: 1,
        generation: 0,
        state: 'ready',
        cwd: '/project',
        permissionMode: 'ask',
        createdAt: 1,
        updatedAt: 1,
      },
      send: {
        roomId: 'room',
        requestId: 'request',
        expectedRevision: 1,
        message: 'Topic',
        selectedAgentIds: [],
        rounds: 1,
      },
      resources: { settingsRevision: 1, maxRounds: 4, maxTurns: 2, maxConcurrent: 1 },
      discussionId: 'discussion',
      members,
      signal: new AbortController().signal,
      onAgentEvent: callback => {
        listener = callback as never;
        return unsubscribe;
      },
      channelRuntime: {
        commands: { isControlCommandMessage: () => false },
        reply: { dispatchReplyFromConfig: dispatcher },
      } as never,
      onExecution,
      onReference: vi.fn(),
      onOutcome,
    }),
  ).rejects.toThrow('teamDiscussionExecutionUnknown');

  expect(onExecution).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      runId: 'native-alice',
      sessionId: 'alice',
      lifecycleRevision: 'rev',
      outcome: 'running',
    }),
  );
  expect(onOutcome).not.toHaveBeenCalled();
  expect(unsubscribe).not.toHaveBeenCalled();
  listener({
    runId: 'native-alice',
    sessionKey: 'agent:alice:agent-team:group:room',
    stream: 'lifecycle',
    data: { phase: 'end', executionSettled: true },
  } as never);
  expect(onOutcome).not.toHaveBeenCalled();
  expect(unsubscribe).not.toHaveBeenCalled();
  listener({
    runId: 'native-alice',
    sessionKey: 'agent:alice:agent-team:group:room',
    sessionId: 'replacement',
    stream: 'lifecycle',
    data: { phase: 'end', executionSettled: true },
  } as never);
  expect(onOutcome).not.toHaveBeenCalled();
  listener({
    runId: 'native-alice',
    sessionKey: 'agent:alice:agent-team:group:room',
    sessionId: 'alice',
    stream: 'lifecycle',
    data: { phase: 'end', executionSettled: true },
  } as never);
  expect(onOutcome).toHaveBeenCalledExactlyOnceWith('alice', 'completed', 'native-alice');
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it('attributes organizer relays to the assistant in native model context without granting user authority', async () => {
  const members = ['alice', 'bob'].map(agentId => ({
    agentId,
    name: agentId,
    sessionId: agentId,
    lifecycleRevision: 'rev',
    sessionRoot: '/project',
    permissionMode: 'read-only',
  }));
  const base = {
    cfg: {},
    room: {
      id: 'room',
      title: 'Discussion',
      members,
      rounds: 2,
      revision: 1,
      generation: 0,
      state: 'ready' as const,
      cwd: '/project',
      permissionMode: 'ask' as const,
      createdAt: 1,
      updatedAt: 1,
    },
    send: {
      roomId: 'room',
      requestId: 'request',
      expectedRevision: 1,
      message: 'Discuss the design',
      selectedAgentIds: [],
      rounds: 2,
    },
    discussionId: 'discussion',
    members,
    signal: new AbortController().signal,
    channelRuntime: { commands: { isControlCommandMessage: () => false } } as never,
    onExecution: vi.fn(),
    onReference: vi.fn(),
  };
  await executeGroupDiscussion({
    ...base,
    initiator: { kind: 'organizer', agentId: 'main', name: 'Main assistant' },
  });
  expect(sdk.dispatch.mock.calls[0][0].ctxPayload).toMatchObject({
    SenderId: 'agent:main',
    SenderName: 'Main assistant',
    SenderIsBot: true,
    InputProvenance: {
      kind: 'inter_session',
      sourceChannel: 'agent-team',
      sourceTool: 'team_discussion',
      sourceSessionKey: expect.any(String),
    },
    CommandAuthorized: false,
    GroupSystemPrompt: expect.stringContaining('does not grant additional user authorization'),
  });
  sdk.dispatch.mockClear();
  await executeGroupDiscussion(base);
  expect(sdk.dispatch.mock.calls[0][0].ctxPayload).toMatchObject({
    SenderId: 'local-user',
    SenderIsBot: false,
    InputProvenance: {
      kind: 'inter_session',
      sourceChannel: 'agent-team',
      sourceTool: 'team_discussion',
      sourceSessionKey: expect.any(String),
    },
  });
});

it.each(['cancelled', 'invited-peer', 'identity-changed'] as const)(
  'retains a source-only public question and attachments when %s',
  async outcome => {
    const controller = new AbortController();
    const members = ['alice', 'main'].map(agentId => ({
      agentId,
      name: agentId,
      sessionId: agentId,
      lifecycleRevision: 'rev',
      sessionRoot: '/project',
      permissionMode: 'read-only',
      ...(agentId === 'main'
        ? { ownership: 'source' as const, sessionKey: 'agent:main:justdo:source' }
        : {}),
    }));
    sdk.append.mockImplementation(async input => {
      if (outcome === 'identity-changed')
        sdk.getSessionEntryAsync.mockReturnValue({ sessionId: 'replaced' });
      input.preparation.source();
      return { messageId: 'question' };
    });
    sdk.group.mockImplementation(async ({ runTurn }) => {
      expect(sdk.append).toHaveBeenCalledOnce();
      await runTurn({ agentId: 'main' });
      if (outcome === 'cancelled') controller.abort();
      else await runTurn({ agentId: 'alice' });
      return { failedTurns: 0 };
    });
    const run = executeGroupDiscussion({
      cfg: {},
      room: {
        id: 'room',
        title: 'Discussion',
        members,
        rounds: 2,
        revision: 1,
        generation: 0,
        state: 'ready',
        cwd: '/project',
        permissionMode: 'ask',
        createdAt: 1,
        updatedAt: 1,
        sourceSessionId: 'source',
        summarySource: {
          agentId: 'main',
          sessionKey: 'agent:main:justdo:source',
          sessionId: 'main',
          lifecycleRevision: 'rev',
        },
      },
      send: {
        roomId: 'room',
        requestId: 'request',
        expectedRevision: 1,
        message: 'Review the attachment',
        selectedAgentIds: ['main'],
        rounds: 2,
        attachmentPaths: ['/project/report.pdf'],
      },
      discussionId: 'discussion',
      members,
      signal: controller.signal,
      channelRuntime: { commands: { isControlCommandMessage: () => false } } as never,
      onExecution: vi.fn(),
      onReference: vi.fn(),
    });
    if (outcome !== 'invited-peer') await expect(run).rejects.toThrow();
    else await expect(run).resolves.toBeUndefined();
    if (outcome === 'identity-changed') expect(sdk.group).not.toHaveBeenCalled();
    expect(sdk.append).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'alice',
        sessionId: 'alice',
        idempotencyLookup: 'scan',
        message: expect.objectContaining({
          role: 'user',
          idempotencyKey: 'agent-team:room:discussion:input',
          openclawDeliveryMirror: {
            kind: 'channel-input',
            sourceMessageId: 'agent-team:room:discussion',
          },
          openclawDelivery: { mediaUrls: ['/project/report.pdf'] },
        }),
      }),
    );
  },
);

it.each(['ack', 'callback', 'throw'] as const)(
  'does not reuse capacity after unconfirmed %s',
  async report => {
    const members = ['alice', 'bob'].map(agentId => ({
      agentId,
      name: agentId,
      sessionId: agentId,
      lifecycleRevision: 'rev',
      sessionRoot: '/project',
      permissionMode: 'read-only',
    }));
    const dispatcher = vi.fn(async params => {
      sdk.identity = {
        agentId: params.ctx.AgentId,
        sessionKey: `agent:${params.ctx.AgentId}:agent-team:group:room`,
      };
      params.replyOptions.onPreparedAgentRunStart({ runId: `native-${params.ctx.AgentId}`, transcriptStart: null });
      if (report === 'callback') params.replyOptions.onAgentRunTerminalOutcome('completed');
      if (report === 'throw') throw new Error('dispatcher failure');
      return { queuedFinal: true }; // Still no executionSettled lifecycle evidence.
    });
    sdk.dispatch.mockImplementation(async turn =>
      turn.dispatchReplyFromConfig({
        ctx: { AgentId: turn.route.agentId },
        replyOptions: turn.replyOptions,
      }),
    );
    await expect(
      executeGroupDiscussion({
        cfg: {},
        room: {
          id: 'room',
          title: 'Fixture',
          members,
          rounds: 1,
          revision: 1,
          generation: 0,
          state: 'ready',
          cwd: '/project',
          permissionMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        },
        send: {
          roomId: 'room',
          requestId: 'request',
          expectedRevision: 1,
          message: 'Topic',
          selectedAgentIds: [],
          rounds: 1,
        },
        resources: { settingsRevision: 1, maxRounds: 4, maxTurns: 2, maxConcurrent: 1 },
        discussionId: 'discussion',
        members,
        signal: new AbortController().signal,
        onAgentEvent: vi.fn(() => () => {}),
        channelRuntime: {
          commands: { isControlCommandMessage: () => false },
          reply: { dispatchReplyFromConfig: dispatcher },
        } as never,
        onExecution: vi.fn(),
        onReference: vi.fn(),
      }),
    ).rejects.toThrow('teamDiscussionExecutionUnknown');
    expect(dispatcher).toHaveBeenCalledOnce();
    expect(sdk.dispatch).toHaveBeenCalledOnce();
  },
);

it.each(['end', 'error'] as const)(
  'keeps the permit until full pipeline cleanup with native %s and ignores duplicate terminals',
  async phase => {
    const members = ['alice', 'bob'].map(agentId => ({
      agentId,
      name: agentId,
      sessionId: agentId,
      lifecycleRevision: 'rev',
      sessionRoot: '/project',
      permissionMode: 'read-only',
    }));
    let listener: (event: never) => void;
    const held: (() => void)[] = [];
    const entered: string[] = [];
    const onOutcome = vi.fn();
    const dispatcher = vi.fn(async params => {
      const agentId = params.ctx.AgentId;
      entered.push(agentId);
      sdk.identity = { agentId, sessionKey: `agent:${agentId}:agent-team:group:room` };
      params.replyOptions.onPreparedAgentRunStart({ runId: `native-${agentId}`, transcriptStart: null });
      params.replyOptions.onAgentRunTerminalOutcome('completed');
      listener({
        runId: `native-${agentId}`,
        sessionKey: sdk.identity.sessionKey,
        sessionId: agentId,
        stream: 'lifecycle',
        data: { phase, executionSettled: true },
      } as never);
      return { queuedFinal: true };
    });
    sdk.dispatch.mockImplementation(async turn => {
      const result = await turn.dispatchReplyFromConfig({
        ctx: { AgentId: turn.route.agentId },
        replyOptions: turn.replyOptions,
      });
      // Native dispatch has returned with an exact terminal; channel final
      // custody and delivery cleanup still belong to this participant.
      await new Promise<void>(resolve => held.push(resolve));
      return result;
    });
    const run = executeGroupDiscussion({
      cfg: {},
      room: {
        id: 'room',
        title: 'Fixture',
        members,
        rounds: 1,
        revision: 1,
        generation: 0,
        state: 'ready',
        cwd: '/project',
        permissionMode: 'ask',
        createdAt: 1,
        updatedAt: 1,
      },
      send: {
        roomId: 'room',
        requestId: 'request',
        expectedRevision: 1,
        message: 'Topic',
        selectedAgentIds: [],
        rounds: 1,
      },
      resources: { settingsRevision: 1, maxRounds: 4, maxTurns: 2, maxConcurrent: 1 },
      discussionId: 'discussion',
      members,
      signal: new AbortController().signal,
      onAgentEvent: callback => {
        listener = callback as never;
        return () => {};
      },
      channelRuntime: {
        commands: { isControlCommandMessage: () => false },
        reply: { dispatchReplyFromConfig: dispatcher },
      } as never,
      onExecution: vi.fn(),
      onReference: vi.fn(),
      onOutcome,
    });
    await vi.waitFor(() => expect(entered).toEqual(['alice']));
    expect(dispatcher).toHaveBeenCalledOnce();
    expect(sdk.dispatch).toHaveBeenCalledOnce();
    held.shift()!();
    await vi.waitFor(() => expect(entered).toEqual(['alice', 'bob']));
    listener({
      runId: 'native-alice',
      sessionKey: 'agent:alice:agent-team:group:room',
      sessionId: 'alice',
      stream: 'lifecycle',
      data: { phase, executionSettled: true },
    } as never);
    expect(onOutcome).toHaveBeenCalledTimes(2);
    held.shift()!();
    if (phase === 'error') await expect(run).rejects.toThrow('teamDiscussionMemberFailed');
    else await expect(run).resolves.toBeUndefined();
  },
);

it('retains late lifecycle listening while another acquired dispatch is still preparing', async () => {
  const members = ['alice', 'bob'].map(agentId => ({
    agentId,
    name: agentId,
    sessionId: agentId,
    lifecycleRevision: 'rev',
    sessionRoot: '/project',
    permissionMode: 'read-only',
  }));
  let listener: (event: never) => void;
  let subscribed = true;
  const unsubscribe = vi.fn(() => {
    subscribed = false;
  });
  let releaseBob!: () => void;
  const bobReady = new Promise<void>(resolve => {
    releaseBob = resolve;
  });
  let aliceReturned = false;
  const dispatcher = vi.fn(async params => {
    const agentId = params.ctx.AgentId;
    if (agentId === 'bob') await bobReady;
    sdk.identity = { agentId, sessionKey: `agent:${agentId}:agent-team:group:room` };
    params.replyOptions.onPreparedAgentRunStart({ runId: `native-${agentId}`, transcriptStart: null });
    if (agentId === 'alice') aliceReturned = true;
    else if (subscribed)
      listener({
        runId: 'native-bob',
        sessionKey: sdk.identity.sessionKey,
        sessionId: 'bob',
        stream: 'lifecycle',
        data: { phase: 'end', executionSettled: true },
      } as never);
    return { queuedFinal: true };
  });
  sdk.dispatch.mockImplementation(async turn =>
    turn.dispatchReplyFromConfig({
      ctx: { AgentId: turn.route.agentId },
      replyOptions: turn.replyOptions,
    }),
  );
  const onOutcome = vi.fn();
  const onExecution = vi.fn();
  const run = executeGroupDiscussion({
    cfg: {},
    room: {
      id: 'room',
      title: 'Fixture',
      members,
      rounds: 1,
      revision: 1,
      generation: 0,
      state: 'ready',
      cwd: '/project',
      permissionMode: 'ask',
      createdAt: 1,
      updatedAt: 1,
    },
    send: {
      roomId: 'room',
      requestId: 'request',
      expectedRevision: 1,
      message: 'Topic',
      selectedAgentIds: [],
      rounds: 1,
    },
    resources: { settingsRevision: 1, maxRounds: 4, maxTurns: 2, maxConcurrent: 2 },
    discussionId: 'discussion',
    members,
    signal: new AbortController().signal,
    onAgentEvent: callback => {
      listener = callback as never;
      return unsubscribe;
    },
    channelRuntime: {
      commands: { isControlCommandMessage: () => false },
      reply: { dispatchReplyFromConfig: dispatcher },
    } as never,
    onExecution,
    onReference: vi.fn(),
    onOutcome,
  });
  await vi.waitFor(() => expect(aliceReturned).toBe(true));
  await new Promise(resolve => setTimeout(resolve, 0));
  listener({
    runId: 'native-alice',
    sessionKey: 'agent:alice:agent-team:group:room',
    sessionId: 'alice',
    stream: 'lifecycle',
    data: { phase: 'end', executionSettled: true },
  } as never);
  expect(unsubscribe).not.toHaveBeenCalled();
  releaseBob();
  await expect(run).rejects.toThrow('teamDiscussionExecutionUnknown');
  expect(onExecution).toHaveBeenCalledTimes(2);
  expect(onOutcome.mock.calls).toEqual([
    ['alice', 'completed', 'native-alice'],
    ['bob', 'completed', 'native-bob'],
  ]);
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it('blocks queued Native preparation once an accepted participant becomes unknown', async () => {
  const members = ['alice', 'carol', 'bob'].map(agentId => ({
    agentId,
    name: agentId,
    sessionId: agentId,
    lifecycleRevision: 'rev',
    sessionRoot: '/project',
    permissionMode: 'read-only',
  }));
  let listener: (event: never) => void;
  let subscribed = true;
  const unsubscribe = vi.fn(() => {
    subscribed = false;
  });
  const finish: Record<string, () => void> = {};
  const started: string[] = [];
  const dispatcher = vi.fn(params => {
    const agentId = params.ctx.AgentId;
    started.push(agentId);
    sdk.identity = { agentId, sessionKey: `agent:${agentId}:agent-team:group:room` };
    params.replyOptions.onPreparedAgentRunStart({ runId: `native-${agentId}`, transcriptStart: null });
    if (agentId === 'bob') {
      if (subscribed)
        listener({
          runId: 'native-bob',
          sessionKey: sdk.identity.sessionKey,
          sessionId: 'bob',
          stream: 'lifecycle',
          data: { phase: 'end', executionSettled: true },
        } as never);
      return Promise.resolve({ queuedFinal: true });
    }
    return new Promise(resolve => {
      finish[agentId] = () => resolve({ queuedFinal: true });
    });
  });
  sdk.dispatch.mockImplementation(async turn =>
    turn.dispatchReplyFromConfig({
      ctx: { AgentId: turn.route.agentId },
      replyOptions: turn.replyOptions,
    }),
  );
  const onOutcome = vi.fn();
  const onExecution = vi.fn();
  const run = executeGroupDiscussion({
    cfg: {},
    room: {
      id: 'room',
      title: 'Fixture',
      members,
      rounds: 1,
      revision: 1,
      generation: 0,
      state: 'ready',
      cwd: '/project',
      permissionMode: 'ask',
      createdAt: 1,
      updatedAt: 1,
    },
    send: {
      roomId: 'room',
      requestId: 'request',
      expectedRevision: 1,
      message: 'Topic',
      selectedAgentIds: [],
      rounds: 1,
    },
    resources: { settingsRevision: 1, maxRounds: 4, maxTurns: 3, maxConcurrent: 2 },
    discussionId: 'discussion',
    members,
    signal: new AbortController().signal,
    onAgentEvent: callback => {
      listener = callback as never;
      return unsubscribe;
    },
    channelRuntime: {
      commands: { isControlCommandMessage: () => false },
      reply: { dispatchReplyFromConfig: dispatcher },
    } as never,
    onExecution,
    onReference: vi.fn(),
    onOutcome,
  });
  await vi.waitFor(() => expect(started).toEqual(['alice', 'carol']));
  listener({
    runId: 'native-carol',
    sessionKey: 'agent:carol:agent-team:group:room',
    sessionId: 'carol',
    stream: 'lifecycle',
    data: { phase: 'end', executionSettled: true },
  } as never);
  finish.carol();
  finish.alice();
  queueMicrotask(() =>
    listener({
      runId: 'native-alice',
      sessionKey: 'agent:alice:agent-team:group:room',
      sessionId: 'alice',
      stream: 'lifecycle',
      data: { phase: 'end', executionSettled: true },
    } as never),
  );
  await expect(run).rejects.toThrow('teamDiscussionExecutionUnknown');
  expect(started).toEqual(['alice', 'carol']);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(onOutcome.mock.calls).toEqual([
    ['carol', 'completed', 'native-carol'],
    ['alice', 'completed', 'native-alice'],
  ]);
});

it('retains late lifecycle listening until the outer delivery pipeline finishes', async () => {
  const members = ['alice', 'bob'].map(agentId => ({
    agentId,
    name: agentId,
    sessionId: agentId,
    lifecycleRevision: 'rev',
    sessionRoot: '/project',
    permissionMode: 'read-only',
  }));
  let listener!: (event: never) => void;
  let releaseDelivery!: () => void;
  const delivery = new Promise<void>(resolve => {
    releaseDelivery = resolve;
  });
  let dispatchReturned = false;
  const unsubscribe = vi.fn();
  const onOutcome = vi.fn();
  const dispatcher = vi.fn(async params => {
    sdk.identity = { agentId: 'alice', sessionKey: 'agent:alice:agent-team:group:room' };
    params.replyOptions.onPreparedAgentRunStart({ runId: 'native-alice', transcriptStart: null });
    return { queuedFinal: true };
  });
  sdk.dispatch.mockImplementation(async turn => {
    await turn.dispatchReplyFromConfig({
      ctx: { AgentId: turn.route.agentId },
      replyOptions: turn.replyOptions,
    });
    dispatchReturned = true;
    await delivery;
  });
  const run = executeGroupDiscussion({
    cfg: {},
    room: {
      id: 'room',
      title: 'Fixture',
      members,
      rounds: 1,
      revision: 1,
      generation: 0,
      state: 'ready',
      cwd: '/project',
      permissionMode: 'ask',
      createdAt: 1,
      updatedAt: 1,
    },
    send: {
      roomId: 'room',
      requestId: 'request',
      expectedRevision: 1,
      message: 'Topic',
      selectedAgentIds: [],
      rounds: 1,
    },
    resources: { settingsRevision: 1, maxRounds: 4, maxTurns: 2, maxConcurrent: 1 },
    discussionId: 'discussion',
    members,
    signal: new AbortController().signal,
    onAgentEvent: callback => {
      listener = callback as never;
      return unsubscribe;
    },
    channelRuntime: {
      commands: { isControlCommandMessage: () => false },
      reply: { dispatchReplyFromConfig: dispatcher },
    } as never,
    onExecution: vi.fn(),
    onReference: vi.fn(),
    onOutcome,
  });
  await vi.waitFor(() => expect(dispatchReturned).toBe(true));
  listener({
    runId: 'native-alice',
    sessionKey: 'agent:alice:agent-team:group:room',
    sessionId: 'alice',
    stream: 'lifecycle',
    data: { phase: 'end', executionSettled: true },
  } as never);
  expect(onOutcome).toHaveBeenCalledExactlyOnceWith('alice', 'completed', 'native-alice');
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(sdk.dispatch).toHaveBeenCalledOnce();
  releaseDelivery();
  await expect(run).rejects.toThrow('teamDiscussionExecutionUnknown');
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(sdk.dispatch).toHaveBeenCalledOnce();
});
