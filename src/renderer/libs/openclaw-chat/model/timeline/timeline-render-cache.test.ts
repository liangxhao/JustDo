import { describe, expect, test } from 'vitest';

import { beginAssistantTurn, type ContentItem, createChatTranscriptState, type ToolItem } from '../chat-transcript-state';
import {
  projectLiveTurnAfterSteering, projectPersistedMessagesForActiveTurn,
  readMessageFollowingActiveTurn, readSteeringHistoryOwners,
} from '../history/optimistic-history-tail';
import { projectLiveSteeringPlacement, rememberLiveSteeringDispatch } from './live-steering-placement';
import { type PersistedTimelineItem, projectPersistedTimeline } from './project-history-timeline';
import {
  type ActiveTurnTimelineItem, type ContentTimelineItem, type ProcessSummaryTimelineItem,
  projectTurnItems, type QuestionPresentationTimelineItem,
} from './project-turn-items';
import {
  PersistedTimelineRenderCache,
  projectIncrementalTimelineView,
} from './timeline-render-cache';

function activeContent(text: string, sequence: number): ContentTimelineItem {
  const item: ContentItem = {
    type: 'content',
    id: `content-${sequence}`,
    runId: 'run-live',
    firstSeq: sequence,
    lastSeq: sequence,
    startedAt: sequence,
    updatedAt: sequence,
    status: 'streaming',
    text,
    sourceMode: 'snapshot',
  };
  return { kind: 'content', key: item.id, item };
}

function summary(key: string): ProcessSummaryTimelineItem {
  return {
    kind: 'process-summary',
    key,
    runId: 'run-1',
    items: [],
    thinkingCount: 1,
    toolCount: 0,
    errorCount: 0,
    interruptedCount: 0,
  };
}

describe('PersistedTimelineRenderCache', () => {
  test('keeps the previous live reply above a later committed followup and successor reply', () => {
    const previous = { role: 'user', content: 'Original request', __openclaw: { id: 'original', seq: 1 } };
    const active = { role: 'assistant', content: 'Delegated result', __openclaw: { id: 'active', seq: 2, runId: 'run-live' } };
    const following = { role: 'user', content: 'Queued followup',
      __openclaw: { id: 'following', seq: 3, idempotencyKey: 'justdo-queue-next:user' } };
    const successor = { role: 'assistant', content: 'Next response', __openclaw: { id: 'successor', seq: 4, runId: 'native-successor' } };
    const persisted = new PersistedTimelineRenderCache().get(
      projectPersistedTimeline([previous, following, successor]), {},
      readMessageFollowingActiveTurn([previous, active, following, successor], 'run-live'),
    );
    const timeline = projectIncrementalTimelineView({
      persisted, activeTimeline: [activeContent('Delegated result', 2)], suppressTrailingAssistantFooter: true,
    });

    const rows = [...timeline.persistedRows, ...timeline.activeRows, ...(timeline.followingRows ?? [])];
    expect(rows.map(({item}) => item.kind === 'history-message' ? item.message.content :
      item.kind === 'content' ? item.item.text : null)).toEqual([
      'Original request', 'Delegated result', 'Queued followup', 'Next response',
    ]);
  });

  test.each(['before', 'after', 'unpublished', 'truncated'] as const)('keeps a single Tool when its result is %s', position => {
    const original = { role: 'user', content: 'Original request', __openclaw: { id: 'original', seq: 1, runId: 'run-live' } };
    const earlier = { role: 'assistant', content: 'Earlier output', __openclaw: {
      id: 'earlier', seq: 2, runId: 'run-live', idempotencyKey: 'assistant-earlier',
    } };
    const call = { role: 'assistant', content: [
      { type: 'thinking', thinking: 'Thinking before guide' }, { type: 'toolCall', id: 'call-id', name: 'read' },
    ],
      __openclaw: { id: 'call', seq: 3, runId: 'run-live' } };
    const result = { role: 'toolResult', toolCallId: 'call-id', content: [{ type: 'text', text: 'Result' }],
      __openclaw: { id: 'result', seq: position === 'after' ? 6 : 4, runId: 'run-live' } };
    const steer = { role: 'user', content: 'Guide the active task', __openclaw: {
      id: 'steer', seq: 5, idempotencyKey: 'justdo-queue-steer:user', steerTargetRunId: 'run-live',
    } };
    const following = { role: 'user', content: 'Queued followup',
      __openclaw: { id: 'following', seq: 7, idempotencyKey: 'justdo-queue-next:user' } };
    const truncated = { ...result, content: 'Omitted', __openclaw: { ...result.__openclaw, truncated: true } };
    const history = [original, earlier, call, ...(position === 'before' ? [result] : []),
      ...(position === 'truncated' ? [truncated] : []), steer,
      ...(position === 'after' ? [result] : []), following];
    const turn = beginAssistantTurn(createChatTranscriptState('session'), { runId: 'run-live' }, {
      now: () => 0, createId: prefix => `${prefix}-id`,
    });
    const tool: ToolItem = {
      type: 'tool', id: 'live-tool', runId: turn.runId, toolCallId: 'call-id', name: 'read', status: 'completed',
      firstSeq: 3, lastSeq: 4, startedAt: 3, updatedAt: 4, output: 'Result',
    };
    turn.items.push({
      ...activeContent('Earlier output', 2).item, assistantItemId: 'assistant-earlier', replyHistoryRunId: turn.runId,
    }, {
      id: 'live-thinking', type: 'thinking', runId: turn.runId, status: 'completed', text: 'Thinking before guide',
      firstSeq: 3, lastSeq: 3, startedAt: 3, updatedAt: 3, historyToolCallId: tool.toolCallId,
    }, tool);
    const scope = { sessionId: turn.sessionId, historyGeneration: 0, client: {}, clientGeneration: 1 };
    rememberLiveSteeringDispatch(turn, scope, turn.runId, 'justdo-queue-steer');
    turn.items.push(activeContent('Guided result', 5).item);
    turn.toolById.set(tool.toolCallId, tool);
    const owners = readSteeringHistoryOwners(history, turn.runId);
    const messages = projectPersistedMessagesForActiveTurn(history, turn);
    const projectedHistory = projectPersistedTimeline(messages, [], { liveSteeringTurn: turn });
    const live = projectLiveTurnAfterSteering(turn, owners, projectedHistory);
    const placement = owners && projectLiveSteeringPlacement(turn, live, scope, projectedHistory, owners);
    const persisted = new PersistedTimelineRenderCache().get(
      projectedHistory, { protectTrailingTurn: true, activeRunId: turn.runId },
      readMessageFollowingActiveTurn(history, turn.runId),
    );
    const timeline = projectIncrementalTimelineView({
      persisted,
      activeTimeline: projectTurnItems(placement?.turn ?? live, false, null, null, false, undefined, placement?.boundaries),
      suppressTrailingAssistantFooter: true,
    });

    const rows = [...timeline.persistedRows, ...timeline.activeRows, ...(timeline.followingRows ?? [])];
    expect(rows.flatMap(({ item }) => {
      if (item.kind === 'history-message') return [item.message.content];
      if (item.kind === 'content') return [item.item.text];
      const processes = item.kind === 'process-summary' ? item.items : item.kind === 'live-process' ? [item.item] : [];
      return processes.flatMap(entry => entry.type === 'tool' ? [{ status: entry.status, output: entry.output }] : []);
    })).toEqual([
      'Original request', 'Earlier output',
      { status: 'completed', output: 'Result' }, 'Guide the active task', 'Guided result', 'Queued followup',
    ]);
  });

  test('keeps durable process between two guides and leaves a separate followup after the live tail', () => {
    const turn = beginAssistantTurn(createChatTranscriptState('session'), { runId: 'run-live', sessionId: 'native' }, {
      now: () => 0, createId: prefix => `${prefix}-id`,
    });
    const scope = { sessionId: turn.sessionId, historyGeneration: 0, client: {}, clientGeneration: 1 };
    const user = (id: string, seq: number, owner: Record<string, string> = {}) => ({
      role: 'user', content: id, __openclaw: { id, seq, ...owner },
    });
    const guide = (id: string, seq: number) => user(id, seq, { idempotencyKey: `${id}:user`, steerTargetRunId: turn.runId });
    turn.items.push({ ...activeContent('First live tool commentary', 2).item, preambleItemId: 'first' });
    rememberLiveSteeringDispatch(turn, scope, turn.runId, 'guide-one');
    turn.items.push({ ...activeContent('Second live tool commentary', 5).item, preambleItemId: 'second' });
    rememberLiveSteeringDispatch(turn, scope, turn.runId, 'guide-two');
    turn.items.push(activeContent('Current reply', 7).item);
    const messages = [user('original', 1, { runId: turn.runId }), guide('guide-one', 3), {
      role: 'assistant', content: 'Saved tool commentary', __openclaw: { id: 'saved', seq: 4, runId: turn.runId },
    }, guide('guide-two', 6), user('followup', 8, { idempotencyKey: 'justdo-queue-next:user' })];
    const history = projectPersistedTimeline(messages);
    const persisted = new PersistedTimelineRenderCache().get(history, { protectTrailingTurn: true, activeRunId: turn.runId },
      readMessageFollowingActiveTurn(messages, turn.runId));
    const owners = readSteeringHistoryOwners(messages, turn.runId)!;
    const placement = projectLiveSteeringPlacement(turn, turn, scope, history, owners);
    const view = projectIncrementalTimelineView({ persisted, suppressTrailingAssistantFooter: true,
      activeTimeline: projectTurnItems(placement?.turn ?? turn, false, null, null, false, undefined, placement?.boundaries) });

    expect([...view.persistedRows, ...view.activeRows, ...(view.followingRows ?? [])].map(({ item }) =>
      item.kind === 'history-message' ? item.message.content : item.kind === 'content' ? item.item.text : item.kind,
    )).toEqual([
      'original', 'First live tool commentary', 'guide-one', 'Saved tool commentary',
      'Second live tool commentary', 'guide-two', 'Current reply', 'followup',
    ]);
    expect(projectLiveSteeringPlacement(turn, turn, { ...scope, clientGeneration: 2 }, history, owners)).toBeUndefined();
  });

  test('shows the settled run duration once when a committed guide separates two live process rows', () => {
    const timeline = projectPersistedTimeline([
      { role: 'user', content: 'Original request' },
      { role: 'user', content: 'Guide', __openclaw: {
        id: 'guide', idempotencyKey: 'guide:user', steerTargetRunId: 'run-live',
      } },
    ]);
    const persisted = new PersistedTimelineRenderCache().get(timeline, {
      activeRunId: 'run-live', protectTrailingTurn: true, showProcessTurnStatus: true,
    });
    const active = (sequence: number): ActiveTurnTimelineItem[] => {
      const reply = activeContent(`Reply ${sequence}`, sequence);
      return [
        { ...summary(`process-${sequence}`), runId: 'run-live', items: [{
          type: 'thinking', id: `thinking-${sequence}`, runId: 'run-live', nativeRunId: 'run-live',
          status: 'completed', text: `Thought ${sequence}`, firstSeq: sequence, lastSeq: sequence,
          startedAt: sequence, updatedAt: sequence,
        }] },
        { ...reply, nativeRunId: 'run-live', item: { ...reply.item, status: 'completed' } },
      ];
    };
    const execution = { runId: 'run-live', outcome: 'completed', durationMs: 30_000 } as const;
    const view = projectIncrementalTimelineView({
      persisted, activeTimeline: [...active(1), timeline[1] as ActiveTurnTimelineItem, ...active(2)],
      suppressTrailingAssistantFooter: true, foldSettledTurn: true, showProcessTurnStatus: true,
      liveRunExecution: execution,
    });
    const groups = view.activeRows.flatMap(({ item }) => item.kind === 'completed-process' ? [item] : []);
    expect(groups.map(group => group.execution)).toEqual([undefined, execution]);
  });

  test('places an earlier recovered Tool without taking later live output with it', () => {
    const turn = beginAssistantTurn(createChatTranscriptState('session'), { runId: 'run-live', sessionId: 'native' }, {
      now: () => 0, createId: prefix => `${prefix}-id`,
    });
    const scope = { sessionId: turn.sessionId, historyGeneration: 0, client: {}, clientGeneration: 1 };
    turn.items.push({ ...activeContent('Before dispatch', 2).item, preambleItemId: 'earlier' });
    rememberLiveSteeringDispatch(turn, scope, turn.runId, 'guide');
    const tool: ToolItem = {
      type: 'tool', id: 'live-tool', toolCallId: 'recovered', name: 'read', runId: turn.runId,
      status: 'running', firstSeq: 4, lastSeq: 4, startedAt: 4, updatedAt: 4,
    };
    turn.items.push({ ...activeContent('After injection', 3).item, assistantItemId: 'later' }, tool);
    turn.toolById.set(tool.toolCallId, tool);
    const call = { role: 'assistant', content: [{ type: 'toolCall', id: 'recovered', name: 'read' }],
      __openclaw: { id: 'tool-call', seq: 2, runId: turn.runId } };
    const commentary = { role: 'assistant', phase: 'commentary', content: 'Saved after the call', __openclaw: {
      id: 'commentary', seq: 3, runId: turn.runId,
    } };
    const guide = { role: 'user', content: 'Guide', __openclaw: {
      id: 'guide', seq: 4, idempotencyKey: 'guide:user', steerTargetRunId: turn.runId,
    } };
    const display = (messages: unknown[]) => {
      const owners = readSteeringHistoryOwners(messages, turn.runId)!;
      const history = projectPersistedTimeline(messages, [], { liveSteeringTurn: turn });
      const placement = projectLiveSteeringPlacement(turn, turn, scope, history, owners);
      const view = projectIncrementalTimelineView({
        persisted: new PersistedTimelineRenderCache().get(history, { protectTrailingTurn: true, activeRunId: turn.runId }),
        suppressTrailingAssistantFooter: true,
        activeTimeline: projectTurnItems(placement?.turn ?? turn, false, null, null, false, undefined, placement?.boundaries),
      });
      return [...view.persistedRows, ...view.activeRows].map(({ item }) =>
        item.kind === 'history-message' ? item.message.content : item.kind === 'content' ? item.item.text : item.kind,
      );
    };
    expect(display([call, commentary, guide])).toEqual(['Before dispatch', 'live-process', 'Saved after the call', 'Guide', 'After injection']);
    const reused = { ...call, __openclaw: { ...call.__openclaw, id: 'different-call', seq: 5 } };
    expect(display([call, commentary, guide, reused])).toEqual(['Saved after the call', 'Before dispatch', 'Guide', 'After injection', 'live-process']);
  });

  test('rebuilds the disclosure when native history remains stable and a queued successor becomes active', () => {
    const guide = { role: 'user', content: 'Guide', __openclaw: {
      id: 'guide', seq: 2, idempotencyKey: 'steer:user', steerTargetRunId: 'run-live',
    } };
    const answer = { role: 'assistant', content: 'Final', stopReason: 'stop',
      __openclaw: { id: 'final', runId: 'run-live' } };
    const next = { role: 'user', content: 'Ordinary followup',
      __openclaw: { id: 'next', seq: 4, idempotencyKey: 'justdo-queue-next:user' } };
    const timeline = projectPersistedTimeline([{ role: 'user', content: 'Original' }, guide, answer, next]);
    const cache = new PersistedTimelineRenderCache();

    const live = cache.get(timeline, { protectTrailingTurn: true, activeRunId: 'run-live' });
    expect(live.rows.map(row => row.item.kind)).toEqual([
      'history-message', 'history-message', 'history-message', 'history-message',
    ]);
    const handedOff = cache.get(timeline, { protectTrailingTurn: true, activeRunId: 'native-successor' });
    expect(handedOff.rows.map(row => row.item)).toMatchObject([
      { kind: 'history-message' },
      { kind: 'completed-process', items: [{ kind: 'history-message', message: guide }] },
      { kind: 'history-message', message: answer },
      { kind: 'history-message', message: next },
    ]);
    expect(handedOff.minimapPrefix.map(entry => entry.userText)).toEqual(['Original']);
    expect(handedOff.minimapTail?.userText).toBe('Ordinary followup');
  });

  test('preserves one reply while an unowned Chat snapshot is still live across a guide', () => {
    const turn = beginAssistantTurn(createChatTranscriptState('session'), { runId: 'run-live' }, {
      now: () => 0, createId: prefix => `${prefix}-id`,
    });
    turn.items.push({ ...activeContent('Previous reply', 2).item, chatFallback: true });
    turn.items.push({ ...activeContent('Preamble', 3).item, preambleItemId: 'preamble' });
    const scope = { sessionId: turn.sessionId, historyGeneration: 0, client: {}, clientGeneration: 1 };
    rememberLiveSteeringDispatch(turn, scope, turn.runId, 'steer');
    const saved = {
      role: 'assistant', content: [{ type: 'thinking', thinking: 'Reasoning' }, { type: 'text', text: 'Previous reply' }],
      __openclaw: { id: 'saved', seq: 2, runId: turn.runId },
    };
    const guide = { role: 'user', content: 'Guide', __openclaw: {
      id: 'guide', seq: 3, idempotencyKey: 'steer:user', steerTargetRunId: turn.runId,
    } };

    expect(projectPersistedMessagesForActiveTurn([saved, guide], turn)).toEqual([guide]);
    expect(projectTurnItems(turn)).toMatchObject([
      { kind: 'content', item: { text: 'Previous reply' } }, { kind: 'content', item: { text: 'Preamble' } },
    ]);
    const history = projectPersistedTimeline([guide]);
    const owners = readSteeringHistoryOwners([guide], turn.runId)!;
    turn.items.push({ ...activeContent('Later preamble', 4).item, preambleItemId: 'later' });
    const display = () => {
      const placement = projectLiveSteeringPlacement(turn, turn, scope, history, owners);
      return projectTurnItems(placement?.turn ?? turn, false, null, null, false, undefined, placement?.boundaries)
        .map(item => item.kind === 'content' ? item.item.text : item.kind === 'history-message' ? item.message.content : item.kind);
    };
    expect(display()).toEqual(['Preamble', 'Guide', 'Previous reply', 'Later preamble']);
    turn.items[0] = { ...activeContent('Previous reply and ongoing text', 2).item, chatFallback: true };
    turn.items[1] = { ...activeContent('Corrected preamble', 3).item, preambleItemId: 'preamble' };
    expect(display()).toEqual(['Corrected preamble', 'Guide', 'Previous reply and ongoing text', 'Later preamble']);
  });

  test.each([false, true])('replaces an unknown historical result with its real native receipt (failure: %s)', failed => {
    const cache = new PersistedTimelineRenderCache();
    const call = {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'missing-read', name: 'read' }],
    };
    const final = { role: 'assistant', content: 'The model continued.' };
    const initial = cache.get(projectPersistedTimeline([call, final]), {
      foldUnresolvedTools: true,
    });
    expect(initial.rows[0].item).toMatchObject({
      kind: 'completed-process', items: [{
        kind: 'process-summary', items: [{
          status: 'running', presentation: { outcome: 'unknown' },
        }],
      }],
    });
    const initialGroup = initial.rows[0].item;
    if (initialGroup.kind !== 'completed-process') throw new Error('Missing process history');
    const updated = cache.get(projectPersistedTimeline([
      call,
      {
        role: 'toolResult', toolCallId: 'missing-read', toolName: 'read', isError: failed,
        content: [{ type: 'text', text: failed ? 'Native read failed.' : 'Native read succeeded.' }],
      },
      final,
    ]), { foldUnresolvedTools: true });
    const group = updated.rows[0].item;
    if (group.kind !== 'completed-process') throw new Error('Missing process history');
    const process = group.items[0];
    if (process.kind !== 'process-summary') throw new Error('Missing process summary');
    expect(group.key).toBe(initialGroup.key);
    expect(process.key).toBe(initialGroup.items[0].key);
    expect(process.items[0]).toMatchObject({
      status: failed ? 'failed' : 'completed',
      output: failed ? 'Native read failed.' : 'Native read succeeded.',
    });
    expect(process.items[0]).not.toHaveProperty('presentation.outcome');
  });

  test('invalidates history folding when missing-result disclosure changes without a history revision', () => {
    const cache = new PersistedTimelineRenderCache();
    const timeline: PersistedTimelineItem[] = [
      {
        kind: 'live-process', key: 'yield', origin: 'persisted',
        item: {
          type: 'tool', id: 'yield', toolCallId: 'yield', name: 'sessions_yield',
          runId: 'old-run', firstSeq: 1, lastSeq: 1, startedAt: 1, updatedAt: 1,
          status: 'running',
        },
      },
      { kind: 'history-message', key: 'final', message: { role: 'assistant', content: 'answer' } },
    ];
    const original = cache.get(timeline);
    expect(original.rows[0].item.kind).toBe('live-process');
    const archived = cache.get(timeline, { foldUnresolvedTools: true });
    expect(archived).not.toBe(original);
    expect(archived.rows[0].item.kind).toBe('completed-process');
    expect(cache.get(timeline, { foldUnresolvedTools: true })).toBe(archived);
    const restored = cache.get(timeline);
    expect(restored.rows[0].item).toBe(timeline[0]);
  });

  test('folds missing historical results across a settled live seam while retaining actual live tools', () => {
    const historical: PersistedTimelineItem = {
      kind: 'live-process', key: 'historical-yield', origin: 'persisted',
      item: {
        type: 'tool', id: 'historical-yield', toolCallId: 'historical-yield', name: 'sessions_yield',
        runId: 'run-live', firstSeq: 1, lastSeq: 1, startedAt: 1, updatedAt: 1,
        status: 'running',
      },
    };
    const actualLive = { ...historical, key: 'actual-live', origin: undefined };
    const final = activeContent('final answer', 4);
    if (final.kind !== 'content') throw new Error('Missing final content');
    final.item.status = 'completed';
    const view = projectIncrementalTimelineView({
      persisted: new PersistedTimelineRenderCache().get([historical], {
        protectTrailingTurn: true, foldUnresolvedTools: true,
      }),
      activeTimeline: [actualLive, final],
      suppressTrailingAssistantFooter: true,
      foldSettledTurn: true,
      foldUnresolvedTools: true,
    });
    const rows = [...view.persistedRows, ...view.activeRows];
    expect(rows.map(row => row.item.kind)).toEqual(['completed-process', 'live-process', 'content']);
    expect(rows[1].item).toBe(actualLive);
    expect(historical.item).not.toHaveProperty('presentation.outcome');
  });

  test('keeps live questions in process disclosure and merges them on settled history takeover', () => {
    const question: QuestionPresentationTimelineItem = {
      kind: 'question-presentation',
      key: 'question-1',
      item: {
        type: 'tool', id: 'question-1', toolCallId: 'call-1', name: 'ask_user_question',
        runId: 'run-live', firstSeq: 1, lastSeq: 1, startedAt: 1, updatedAt: 1,
        status: 'running',
      },
    };
    const cache = new PersistedTimelineRenderCache();
    const live = projectIncrementalTimelineView({
      persisted: cache.get([]),
      activeTimeline: [summary('working'), question],
      suppressTrailingAssistantFooter: true,
    });
    expect(live.activeRows.map(row => row.item.kind)).toEqual(['process-summary', 'completed-process']);

    const finishedQuestion = { ...question, item: { ...question.item, status: 'failed' as const } };
    const working = summary('working');
    const recorded = summary('recorded');
    const following = summary('following');
    const persisted = cache.get([working, finishedQuestion, recorded], { protectTrailingTurn: true });
    const liveAfterFailure = projectIncrementalTimelineView({
      persisted,
      activeTimeline: [following],
      suppressTrailingAssistantFooter: true,
    });
    expect(liveAfterFailure.persistedRows).toMatchObject([
      { item: { kind: 'completed-process', items: [working, finishedQuestion, recorded] } },
    ]);
    expect(liveAfterFailure.activeRows[0].item).toBe(following);

    const final = activeContent('final answer', 4);
    if (final.kind !== 'content') throw new Error('Missing final content');
    final.item.status = 'completed';
    const settled = projectIncrementalTimelineView({
      persisted,
      activeTimeline: [following, final],
      suppressTrailingAssistantFooter: true,
      foldSettledTurn: true,
    });
    const combined = [...settled.persistedRows, ...settled.activeRows];
    expect(combined.map(row => row.item.kind)).toEqual(['completed-process', 'content']);
    expect(combined[0].item).toMatchObject({ items: [working, finishedQuestion, recorded, following] });
  });

  test('folds a settled turn across its persisted/live seam while preserving final content', () => {
    const persistedSummary = summary('persisted-process');
    const activeSummary = summary('active-process');
    const commentary = activeContent('commentary', 2);
    const final = activeContent('final answer', 3);
    if (commentary.kind !== 'content' || final.kind !== 'content')
      throw new Error('Missing content');
    commentary.item.status = 'completed';
    final.item.status = 'completed';
    const timeline: PersistedTimelineItem[] = [
      { kind: 'history-message', key: 'user', message: { role: 'user', content: 'request' } },
      persistedSummary,
    ];
    const view = projectIncrementalTimelineView({
      persisted: new PersistedTimelineRenderCache().get(timeline, { protectTrailingTurn: true }),
      activeTimeline: [activeSummary, commentary, summary('last-process'), final],
      suppressTrailingAssistantFooter: true,
      foldSettledTurn: true,
    });

    expect([...view.persistedRows, ...view.activeRows].map(row => row.item.kind)).toEqual([
      'history-message',
      'completed-process',
      'content',
    ]);
    const folded = view.activeRows[0].item;
    if (folded.kind !== 'completed-process') throw new Error('Missing disclosure');
    expect(folded.items.map(item => item.key)).toEqual([
      'persisted-process',
      'content-2',
      'last-process',
    ]);
    expect(folded.items[0]).toMatchObject({ thinkingCount: 2 });
    expect(view.activeRows[1].item).toBe(final);
    expect(view.seamRow).toBeNull();
    expect(view.persistedRows).toHaveLength(1);
  });

  test('does not fold unfinished final content even when requested', () => {
    const view = projectIncrementalTimelineView({
      persisted: new PersistedTimelineRenderCache().get([]),
      activeTimeline: [summary('process'), activeContent('still streaming', 2)],
      suppressTrailingAssistantFooter: true,
      foldSettledTurn: true,
    });
    expect(view.activeRows.map(row => row.item.kind)).toEqual(['process-summary', 'content']);
  });

  test('reuses history-sized row and minimap projections across live revisions', () => {
    let oldRoleReads = 0;
    const timeline: PersistedTimelineItem[] = Array.from({ length: 10_000 }, (_, index) => ({
      kind: 'history-message' as const,
      key: `message-${index}`,
      message: {
        get role() {
          oldRoleReads += 1;
          return index % 2 === 0 ? 'user' : 'assistant';
        },
        content: `message ${index}`,
      },
    }));
    const cache = new PersistedTimelineRenderCache();
    const persisted = cache.get(timeline);
    oldRoleReads = 0;

    for (let sequence = 0; sequence < 100; sequence += 1) {
      const view = projectIncrementalTimelineView({
        persisted: cache.get(timeline),
        activeTimeline: [activeContent(`stream ${sequence}`, sequence)],
        suppressTrailingAssistantFooter: true,
      });
      expect(view.persistedRows).toBe(persisted.rowsWithSuppressedFooter);
      expect(view.minimapPrefix).toBe(persisted.minimapPrefix);
      expect(view.activeRows).toHaveLength(1);
      expect(view.minimapTail?.assistantText).toContain(`stream ${sequence}`);
    }

    expect(oldRoleReads).toBe(0);
  });

  test('recomputes only the final persisted/active summary seam', () => {
    const cache = new PersistedTimelineRenderCache();
    const timeline: PersistedTimelineItem[] = [
      {
        kind: 'history-message',
        key: 'user-1',
        message: { role: 'user', content: 'request' },
      },
      summary('persisted-summary'),
    ];
    const activeSummary: ActiveTurnTimelineItem = {
      ...summary('active-summary'),
      runId: 'run-live',
    };
    const persisted = cache.get(timeline);

    const view = projectIncrementalTimelineView({
      persisted,
      activeTimeline: [activeSummary, activeContent('answer', 2)],
      suppressTrailingAssistantFooter: true,
    });

    expect(view.persistedRows).toBe(persisted.rowsWithSuppressedFooterWithoutLast);
    expect(view.seamRow?.item).toMatchObject({
      key: 'persisted-summary',
      thinkingCount: 2,
    });
    expect(view.activeRows.map(row => row.item.key)).toEqual(['content-2']);
    expect(view.activeRows[0]?.showAvatar).toBe(false);
  });

  test('keeps an observed tool summary separate from a different historical run', () => {
    const persisted = new PersistedTimelineRenderCache().get([
      summary('earlier-process'),
    ]);
    const active: ProcessSummaryTimelineItem = {
      ...summary('observed-process'),
      runId: 'run-live',
      thinkingCount: 0,
      toolCount: 1,
      items: [{
        type: 'tool', id: 'observed-tool', runId: 'run-live', toolCallId: 'observed-tool',
        status: 'completed', name: 'read', presentation: { observedStatus: 'completed' },
        firstSeq: 0, lastSeq: 0, startedAt: 0, updatedAt: 0,
      }],
    };

    const view = projectIncrementalTimelineView({
      persisted, activeTimeline: [active, activeContent('reply', 2)], suppressTrailingAssistantFooter: true,
    });

    expect(view.seamRow).toBeNull();
    expect(view.persistedRows.map(row => row.item.key)).toEqual(['earlier-process']);
    expect(view.activeRows[0].item).toBe(active);
  });

  test('invalidates when the persisted timeline reference changes', () => {
    const cache = new PersistedTimelineRenderCache();
    const timeline = [summary('summary-1')];

    const original = cache.get(timeline);
    expect(cache.get([...timeline])).not.toBe(original);
  });

  test('starts a new assistant avatar slot after a phase boundary', () => {
    const cache = new PersistedTimelineRenderCache();
    const persisted = cache.get([
      {
        kind: 'history-message',
        key: 'planning-user',
        message: { role: 'user', content: 'Plan this change' },
      },
      {
        kind: 'history-message',
        key: 'planning-assistant',
        message: { role: 'assistant', content: 'Here is the plan' },
      },
      {
        kind: 'phase-boundary',
        key: 'implementation-boundary',
        label: 'Implementation started',
      },
    ] satisfies PersistedTimelineItem[]);

    const view = projectIncrementalTimelineView({
      persisted,
      activeTimeline: [activeContent('Implementing now', 1)],
      suppressTrailingAssistantFooter: true,
    });

    expect(view.activeRows[0]?.showAvatar).toBe(true);
  });

  test('invalidates folding when the live-tail protection changes without a history revision', () => {
    const cache = new PersistedTimelineRenderCache();
    const timeline: PersistedTimelineItem[] = [
      { kind: 'history-message', key: 'user', message: { role: 'user', content: 'request' } },
      summary('process'),
      { kind: 'history-message', key: 'final', message: { role: 'assistant', content: 'answer' } },
    ];
    const live = cache.get(timeline, { protectTrailingTurn: true });
    expect(live.rows.map(row => row.item.kind)).toEqual([
      'history-message',
      'process-summary',
      'history-message',
    ]);
    expect(cache.get(timeline, { protectTrailingTurn: true })).toBe(live);

    const historical = cache.get(timeline, { protectTrailingTurn: false });
    expect(historical.rows.map(row => row.item.kind)).toEqual([
      'history-message',
      'completed-process',
      'history-message',
    ]);
    expect(historical).not.toBe(live);
    expect(cache.get(timeline)).toBe(historical);
  });
});
