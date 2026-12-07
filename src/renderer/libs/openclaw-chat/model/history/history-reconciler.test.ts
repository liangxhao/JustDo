import { describe, expect, test } from 'vitest';

import { beginAssistantTurn, createChatTranscriptState } from '../chat-transcript-state';
import {
  deterministicHistoryKey,
  mergeActiveSteeringHistory,
  reconcileHistory,
} from './history-reconciler';

describe('history reconciliation', () => {

  test('rejects a stale shorter Gateway tail', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    state.historySource = 'gateway';
    state.persistedMessages = [
      { id: '1', role: 'user', content: 'hello' },
      { id: '2', role: 'assistant', content: 'complete' },
    ];
    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [{ id: '1', role: 'user', content: 'hello' }],
    });

    expect(result).toMatchObject({ accepted: false, reason: 'regressive-tail' });
    expect(state.persistedMessages).toHaveLength(2);
  });

  test('prevents optimistic history from pruning Gateway-backed state', () => {
    const state = createChatTranscriptState('session-1', null);
    state.historySource = 'gateway';
    state.persistedMessages = [{ id: 'gateway' }];

    expect(
      reconcileHistory(state, {
        request: { sessionKey: 'session-1', sessionId: null, historyGeneration: 0 },
        source: 'optimistic',
        messages: [{ id: 'fallback' }],
      }),
    ).toMatchObject({ accepted: false, reason: 'lower-authority' });
  });

  test('invalidates an older request after a session generation change', () => {
    const state = createChatTranscriptState('session-1', null);
    state.historyGeneration = 2;

    expect(
      reconcileHistory(state, {
        request: { sessionKey: 'session-1', sessionId: null, historyGeneration: 1 },
        source: 'gateway',
        messages: [],
      }),
    ).toMatchObject({ accepted: false, reason: 'stale-request' });
  });

  test('keeps OpenClaw transcript identity stable across text changes and prepends', () => {
    const message = {
      role: 'assistant',
      content: 'first',
      __openclaw: { id: 'entry-1', seq: 7 },
    };
    const key = deterministicHistoryKey(message, 0);

    expect(deterministicHistoryKey({ ...message, content: 'updated' }, 19)).toBe(key);
  });

  test('keeps an annotation received while a settled history page was in flight', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    state.historySource = 'gateway';
    const guide = { role: 'user', content: 'Guide', __openclaw: { id: 'guide', seq: 2, idempotencyKey: 'guide:user' } };
    const confirmed = { ...guide, __openclaw: { ...guide.__openclaw, steerTargetRunId: 'running' } };
    const answer = { role: 'assistant', content: 'Final', __openclaw: { id: 'answer', seq: 3, runId: 'running' } };
    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      requestStartMessages: [guide, answer],
      currentMessages: [confirmed, answer],
      messages: [guide, answer],
    });

    expect(result).toMatchObject({ accepted: true, messages: [confirmed, answer] });
    expect(state.persistedMessages).toEqual([confirmed, answer]);
  });

  test('rejects a shorter prefix by OpenClaw transcript identity even when text changed', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    state.historySource = 'gateway';
    state.persistedMessages = [
      { role: 'user', content: 'old', __openclaw: { seq: 1 } },
      { role: 'assistant', content: 'answer', __openclaw: { seq: 2 } },
    ];

    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [{ role: 'user', content: 'edited', __openclaw: { seq: 1 } }],
    });

    expect(result).toMatchObject({ accepted: false, reason: 'regressive-tail' });
  });

  test('preserves an optimistic terminal tail until Gateway history replaces it', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const user = { role: 'user', content: 'hello', timestamp: 1000 };
    const optimisticFinal = {
      role: 'assistant',
      content: 'complete',
      timestamp: 2000,
      __justdoOptimisticHistoryTail: true,
    };
    state.persistedMessages = [user, optimisticFinal];

    const waiting = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [user],
      requestStartMessages: state.persistedMessages,
      currentMessages: state.persistedMessages,
    });

    expect(waiting).toMatchObject({
      accepted: true,
      messages: [user, optimisticFinal],
      preservedOptimisticTailCount: 1,
    });

    const persistedFinal = {
      role: 'assistant',
      content: 'complete with details',
      timestamp: 2100,
      __openclaw: { seq: 2 },
    };
    const settled = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [user, persistedFinal],
      requestStartMessages: state.persistedMessages,
      currentMessages: state.persistedMessages,
    });

    expect(settled).toMatchObject({
      accepted: true,
      messages: [user, persistedFinal],
      preservedOptimisticTailCount: 0,
    });
  });

  test('preserves the known prefix when an empty Gateway snapshot races an optimistic turn', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const previous = [
      { role: 'assistant', content: 'earlier answer', timestamp: 500 },
      {
        role: 'user',
        content: 'stop this run',
        timestamp: 1000,
        __justdoOptimisticHistoryTail: true,
      },
    ];
    state.persistedMessages = previous;

    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [],
      requestStartMessages: previous,
      currentMessages: previous,
    });

    expect(result).toMatchObject({
      accepted: true,
      messages: previous,
      preservedOptimisticTailCount: 2,
    });
  });

  test('restores an optimistic user prompt before its interrupted overlay', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const user = {
      role: 'user',
      content: 'stop this run',
      timestamp: 1000,
      __justdoOptimisticHistoryTail: true,
    };
    const interrupted = {
      role: 'assistant',
      content: 'The run was interrupted.',
      timestamp: 1100,
      __justdoInterruptedOverlayId: 'session-1:run-1',
      __justdoOptimisticHistoryTail: true,
    };
    state.persistedMessages = [user, interrupted];

    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [
        {
          ...interrupted,
          __justdoOptimisticHistoryTail: undefined,
        },
      ],
      requestStartMessages: state.persistedMessages,
      currentMessages: state.persistedMessages,
    });

    expect(result.accepted).toBe(true);
    expect(result.messages).toEqual([
      user,
      expect.objectContaining({
        role: 'assistant',
        __justdoInterruptedOverlayId: 'session-1:run-1',
      }),
    ]);
  });

  test('rejects a response overtaken by a concurrent visible update and requests catch-up', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const waiting = { role: 'assistant', content: 'waiting', timestamp: 1000 };
    const final = { role: 'assistant', content: 'complete', timestamp: 2000 };
    state.persistedMessages = [waiting, final];

    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [waiting],
      requestStartMessages: [waiting],
      currentMessages: state.persistedMessages,
    });

    expect(result).toMatchObject({
      accepted: false,
      reason: 'stale-concurrent-update',
      catchUp: 'deferred',
      messages: [waiting, final],
    });
  });

  test('accepts a concurrent update already covered by stable transcript identity', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const first = { role: 'user', content: 'hello', __openclaw: { seq: 1 } };
    const final = { role: 'assistant', content: 'complete', __openclaw: { seq: 2 } };
    state.persistedMessages = [first, final];

    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [first, { ...final, content: 'complete with details' }],
      requestStartMessages: [first],
      currentMessages: state.persistedMessages,
    });

    expect(result).toMatchObject({
      accepted: true,
      messages: [first, { ...final, content: 'complete with details' }],
    });
  });

  test('keeps materialized lifecycle fallback until persisted history catches up', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const fallback = {
      role: 'assistant',
      content: 'materialized',
      __openclawStreamFallback: true,
    };
    state.persistedMessages = [fallback];

    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [],
      requestStartMessages: state.persistedMessages,
      currentMessages: state.persistedMessages,
    });

    expect(result).toMatchObject({
      accepted: false,
      reason: 'materialized-fallback',
      catchUp: 'deferred',
      messages: [fallback],
    });
  });

  test('rejects history admission while a newer active run owns the display', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const current = [{ role: 'user', content: 'new prompt' }];
    state.persistedMessages = current;

    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [{ role: 'assistant', content: 'old answer' }],
      currentMessages: current,
      activeRun: true,
    });

    expect(result).toMatchObject({
      accepted: false,
      reason: 'active-run',
      catchUp: 'none',
      messages: current,
    });
  });

  test('retires a settled active turn when authoritative history takes over', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const turn = beginAssistantTurn(
      state,
      { runId: 'run-1' },
      { now: () => 1000, createId: prefix => `${prefix}-1` },
    );
    turn.status = 'final';

    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [
        {
          role: 'assistant',
          content: 'persisted final',
          __openclaw: { seq: 1 },
        },
      ],
    });

    expect(result.activeTurnTakeover).toBe('retired');
    expect(state.activeTurn).toBeNull();
  });

  test('admits an initial history prefix while retaining the exact live turn', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const turn = beginAssistantTurn(
      state,
      { runId: 'run-current', startedAt: 1000 },
      {
        now: () => 1000,
        createId: prefix => `${prefix}-1`,
      },
    );
    const prefix = [
      { role: 'user', content: 'earlier question', timestamp: 100 },
      { role: 'assistant', content: 'earlier answer', timestamp: 200 },
      { role: 'user', content: 'current question', __openclaw: { runId: turn.runId } },
    ];
    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [
        ...prefix,
        { role: 'assistant', content: 'older live snapshot', runId: turn.runId },
      ],
      activeRun: true,
      bootstrapActiveRun: { runId: turn.runId },
    });
    expect(result).toMatchObject({
      accepted: true,
      messages: prefix,
      activeTurnTakeover: 'retained',
    });
    expect(state.activeTurn).toBe(turn);
  });

  test('rejects a bootstrap snapshot from a different run', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    beginAssistantTurn(
      state,
      { runId: 'run-current' },
      {
        now: () => 1000,
        createId: prefix => `${prefix}-1`,
      },
    );
    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [],
      activeRun: true,
      bootstrapActiveRun: { runId: 'run-stale' },
    });
    expect(result).toMatchObject({ accepted: false, reason: 'active-run' });
  });

  test('recovers saved output and steer metadata without replacing a newer live append', () => {
    const previous = [
      { role: 'toolResult', __openclaw: { id: 'old-tool', seq: 3 } },
      { role: 'assistant', content: 'Previous answer', __openclaw: { id: 'old-answer', seq: 2 } },
    ];
    const original = { role: 'user', content: 'Original', __openclaw: { id: 'original', seq: 4, runId: 'active' } };
    const earlier = { role: 'toolResult', content: 'Nested activity', __openclaw: { id: 'earlier', seq: 8, runId: 'active' } };
    const received = { role: 'user', content: 'Guide', __openclaw: { id: 'guide', seq: 6, idempotencyKey: 'input:user' } };
    const guide = { ...received, __openclaw: { ...received.__openclaw, steerTargetRunId: 'active' } };
    const newer = { role: 'assistant', content: 'Current', __openclaw: { id: 'newer', seq: 7, runId: 'active' } };
    const snapshot = [original, earlier, guide];

    expect(mergeActiveSteeringHistory([...previous, original, received, newer], snapshot, 'active'))
      .toEqual([...previous, original, earlier, guide, newer]);

    const commentary = { role: 'assistant', content: 'Earlier commentary', __openclaw: earlier.__openclaw,
      openclawStreamFallback: { source: 'segment', itemId: 'earlier-commentary' } };
    expect(mergeActiveSteeringHistory([...previous, original, newer, earlier], [original, commentary, earlier, guide], 'active'))
      .toEqual([...previous, original, commentary, earlier, guide, newer]);

    const renumberedGuide = { ...guide, __openclaw: { ...guide.__openclaw, seq: 5 } };
    expect(mergeActiveSteeringHistory([original, guide, newer], [original, earlier, renumberedGuide], 'active'))
      .toBeNull();
  });

  test('preserves current native run appends while rejecting another run concurrent update', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    beginAssistantTurn(
      state,
      { runId: 'run-current', startedAt: 1000 },
      {
        now: () => 1000,
        createId: prefix => `${prefix}-1`,
      },
    );
    const prefix = [{ role: 'user', content: 'older question', timestamp: 100 }];
    const append = {
      role: 'assistant',
      content: 'current native append',
      timestamp: 1100,
      __openclaw: { id: 'native-current', seq: 4, runId: 'run-current' },
    };
    const params = {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway' as const,
      messages: [...prefix, { ...append, content: 'older snapshot' }],
      activeRun: true,
      bootstrapActiveRun: { runId: 'run-current' },
      requestStartMessages: [],
      currentMessages: [append],
    };
    const result = reconcileHistory(state, params);
    expect(result).toMatchObject({ accepted: true, messages: [...prefix, append] });
    const sibling = { ...append, content: 'another admitted projection of the same native row' };
    const withSiblings = reconcileHistory(state, { ...params, currentMessages: [append, sibling] });
    expect(withSiblings).toMatchObject({
      accepted: true,
      messages: [...prefix, append, sibling],
    });
    const foreignAppend = {
      ...append,
      __openclaw: { id: 'native-other', seq: 5, runId: 'other-run' },
    };
    expect(
      reconcileHistory(state, { ...params, currentMessages: [append, foreignAppend] }),
    ).toMatchObject({ accepted: false, reason: 'stale-concurrent-update' });
  });

  test('keeps a live failure when history has no matching persisted failure', () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const turn = beginAssistantTurn(
      state,
      { runId: 'run-current' },
      {
        now: () => 1000,
        createId: prefix => `${prefix}-1`,
      },
    );
    turn.status = 'error';
    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: 0 },
      source: 'gateway',
      messages: [{ role: 'assistant', content: 'partial output', runId: turn.runId }],
    });
    expect(result).toMatchObject({ accepted: true, activeTurnTakeover: 'retained' });
    expect(state.activeTurn).toBe(turn);
  });
});
