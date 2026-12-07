import {
  AutomaticErrorRetryDisposition as Disposition,
  AutomaticErrorRetryPhase as Phase,
  type AutomaticErrorRetryPresentation,
} from '@shared/cowork/automaticErrorRetry';
import type { SessionRunTiming } from '@shared/cowork/sessionRun';
import { isKnownAutomaticRetryFailureCopy } from '@shared/openclaw/automaticErrorRetryDisplay';
import { FAILED_RUN_MESSAGE_FLAG } from '@shared/openclaw/runFailureDisplay';
import { describe, expect, it } from 'vitest';

import type { AssistantTurn } from '../model/chat-transcript-state';
import type { WaitingTimelineItem } from '../model/timeline/project-turn-items';
import { createRunActivity } from '../model/turn/run-activity';
import {
  hasExactFinalRetryTiming,
  projectRetryFailureMessages,
  projectRetryFailureTurn,
  projectRetryWaitingItem,
} from './automatic-error-retry-display';

const failure = {
  role: 'assistant', content: [{ type: 'text', text: 'terminal failure' }],
  runId: 'run', stopReason: 'error', errorMessage: 'terminal failure',
};

describe('automatic error retry display projection', () => {
  it('retires retry activity only for an exact durably finalized run', () => {
    const run = {
      chainId: 'chain', attempt: 20, maxContinuations: 20, runId: 'native-run', clientTurnId: 'turn',
      sessionKey: 'agent:main:justdo:product', nativeSessionId: 'native-session', lifecycleRevision: 'revision',
      disposition: Disposition.Pending,
    };
    const metadata = { ...run, sessionKey: 'justdo:product', disposition: Disposition.Final };
    const timing: SessionRunTiming = {
      id: 'id', sessionId: 'product', clientTurnId: 'turn', rootRunId: run.runId, startedAt: 1, endedAt: 2,
      executionTiming: { startedAt: 1, endedAt: 2 }, state: 'failed', automaticErrorRetry: metadata,
    };
    expect(hasExactFinalRetryTiming('product', run, [timing])).toBe(true);
    expect(hasExactFinalRetryTiming('product', run, [{ ...timing, state: 'running' }])).toBe(true);
    for (const different of [
      { ...timing, executionTiming: undefined },
      { ...timing, sessionId: 'other-product' },
      { ...timing, rootRunId: 'other-run' },
      { ...timing, automaticErrorRetry: { ...metadata, chainId: 'other-chain' } },
      { ...timing, automaticErrorRetry: { ...metadata, nativeSessionId: 'other-native' } },
      { ...timing, automaticErrorRetry: { ...metadata, lifecycleRevision: 'other-revision' } },
      { ...timing, automaticErrorRetry: { ...metadata, disposition: Disposition.Pending } },
    ]) expect(hasExactFinalRetryTiming('product', run, [different])).toBe(false);
  });

  it('hands the waiting row to the exact retry successor when its native execution starts or reports progress', () => {
    const run = {
      chainId: 'chain', attempt: 0, maxContinuations: 2, runId: 'original', clientTurnId: 'original',
      sessionKey: 'session-key', nativeSessionId: 'native-session', lifecycleRevision: 'revision',
      disposition: Disposition.Superseded,
    };
    const presentation: AutomaticErrorRetryPresentation = {
      sessionId: 'product-session', chainId: 'chain', revision: 3, phase: Phase.Running,
      attempt: 1, maxContinuations: 2, runs: [run, {
        ...run, attempt: 1, runId: 'successor', clientTurnId: 'successor', disposition: Disposition.Pending,
      }],
    };
    const turn: AssistantTurn = {
      runId: 'successor', sessionId: 'native-session', sessionKey: 'session-key', lifecycleGeneration: null,
      id: 'turn', status: 'running', lastAgentSeq: 1, startedAt: 1, toolById: new Map(), items: [],
    };
    const waiting = (runId: string): WaitingTimelineItem => ({
      kind: 'waiting', key: `waiting:${runId}`, activity: { ...createRunActivity(runId, 1), stage: 'starting-model' },
    });

    expect(projectRetryWaitingItem(presentation, turn, [waiting('original')], false))
      .toMatchObject({ labelKey: 'coworkErrorRetryPreparing', retry: { retryAttempt: 1 } });
    const starting = { ...waiting('successor'), activity: createRunActivity('successor', 1), executionStartedAt: null };
    expect(projectRetryWaitingItem(presentation, turn, [starting], false))
      .toMatchObject({ labelKey: 'coworkErrorRetryPreparing', retry: { retryAttempt: 1 } });
    expect(projectRetryWaitingItem(presentation, turn, [{ ...starting, executionStartedAt: 2 }], false)).toBeUndefined();
    expect(projectRetryWaitingItem(presentation, turn, [waiting('successor')], false)).toBeUndefined();
    const uncertain = { ...presentation, phase: Phase.Unknown };
    expect(projectRetryWaitingItem(uncertain, turn, [waiting('successor')], false)).toBeUndefined();
    expect(projectRetryWaitingItem(uncertain, null, [waiting('different')], false)).toBeUndefined();
  });

  it('hides only selected intermediate failure copies and retains tools, media and original messages', () => {
    const tool = { role: 'toolResult', content: 'tool failure details', toolCallId: 'tool' };
    const file = { type: 'file', path: 'output.txt' };
    const failed = { ...failure, content: [...failure.content, file], __justdoAttachedToolMessages: [tool] };
    const other = { ...failure, runId: 'other' };
    const valid = { role: 'assistant', runId: 'run', content: 'Useful partial reply' };
    const input = [failed, other, valid];
    const projected = projectRetryFailureMessages(input, new Set(['run']));
    expect(projected[0]).toMatchObject({ content: [file], __justdoAttachedToolMessages: [tool] });
    expect(projected[0]).not.toHaveProperty('errorMessage');
    expect(projected[1]).toBe(other);
    expect(projected[2]).toBe(valid);
    expect(failed.content).toEqual([...failure.content, file]);
    expect(failed.errorMessage).toBe('terminal failure');
  });

  it('filters active terminal copy without changing native status, valid content or tools', () => {
    const terminal = { type: 'terminal', status: 'error', message: 'terminal failure' };
    const useful = { type: 'content', runId: 'run', text: 'Useful partial reply' };
    const echoed = { type: 'content', runId: 'run', text: 'terminal failure' };
    const tool = { type: 'tool', id: 'tool' };
    const turn = { runId: 'run', status: 'error', items: [useful, echoed, tool, terminal], toolById: new Map() } as unknown as AssistantTurn;
    const projected = projectRetryFailureTurn(turn, new Set(['run']))!;
    expect(projected.status).toBe('error');
    expect(projected.items).toEqual([useful, tool]);
    expect(turn.items).toHaveLength(4);
  });

  it('does not hide a final failure overlay or an unrelated authored message', () => {
    const overlay = { role: 'system', runId: 'final', content: 'Final error', [FAILED_RUN_MESSAGE_FLAG]: true };
    const authored = { role: 'user', runId: 'run', content: 'terminal failure' };
    expect(projectRetryFailureMessages([overlay, authored], new Set(['run']))).toEqual([overlay, authored]);
  });

  it('preserves useful failed assistant text even with an error code or no error message', () => {
    const partial = { ...failure, errorCode: 'openclaw_repeated_tool_error',
      content: [{ type: 'text', text: 'Useful partial answer' }, ...failure.content] };
    const withoutDetail = { role: 'assistant', runId: 'run', stopReason: 'error',
      content: [{ type: 'text', text: 'Another useful answer' }] };
    const stringPartial = { ...withoutDetail, content: 'Useful string answer' };
    const projected = projectRetryFailureMessages([partial, withoutDetail, stringPartial], new Set(['run']));
    expect(projected[0].content).toEqual([{ type: 'text', text: 'Useful partial answer' }]);
    expect(projected[1].content).toEqual(withoutDetail.content);
    expect(projected[2].content).toBe(stringPartial.content);
  });

  it('keeps an identified assistant paragraph while holding a distinct unbound diagnostic', () => {
    const diagnostic = "Agent couldn't generate a response. Please try again.";
    const paragraph = `${diagnostic}\n\nThe report explains why.`;
    const authored = { role: 'assistant', stopReason: 'error', content: paragraph,
      __openclaw: { runId: 'run', idempotencyKey: 'run:assistant' } };
    const unbound = { role: 'assistant', stopReason: 'error', content: `${diagnostic}\n\nUseful partial` };
    const inconsistent = { ...authored, run_id: 'other-run' };

    const provisional = projectRetryFailureMessages([authored, unbound, inconsistent], new Set(), new Set(['run']));
    expect(provisional[0].content).toBe(paragraph);
    expect(provisional[1].content).toBe('Useful partial');
    expect(provisional[2]).toBe(inconsistent);
    expect(projectRetryFailureMessages([authored], new Set(['run']), new Set(['run']))[0].content).toBe(paragraph);
  });

  it.each([
    'OpenClaw stopped this turn after 3 consecutive identical tool failures. Check the tool arguments or switch to a model with native tool calling before retrying.',
    'This conversation is too long for the model. Try /compact, or start a new conversation with /new.',
    '⚠️ Auto-compaction failed before the next model request. Try again or run /compact. Completed tool actions were not replayed; verify their effects before retrying.',
    'Auto-compaction timed out before the next model request. Try again or run /compact.',
    '⚠️ Auto-compaction timed out before the next model request. Try again or run /compact. Completed tool actions were not replayed; verify their effects before retrying.',
    'Your request couldn\'t be completed: Auto-compaction could not recover this turn. I kept this conversation mapped to the current session. Please try again, use /compact, or use /new to start a fresh session.' +
      '\n\nTry starting a fresh session or using a model with a larger context window.',
    "⚠️ Agent couldn't generate a response. Please try again.",
    "Your request couldn't be completed: Agent couldn't generate a response. Please try again.",
    "⚠️ Agent couldn't generate a response. Note: some tool actions may have already been executed — please verify before retrying.",
  ])('hides native failure copy in public history while retaining partial text and media (%s)', failureCopy => {
    const copy = { type: 'text', text: failureCopy };
    const partial = { type: 'text', text: 'Useful partial answer' };
    const file = { type: 'file', path: 'output.txt' };
    const message = {
      role: 'assistant', stopReason: 'error', content: [partial, copy, file],
      __openclaw: { runId: 'run', idempotencyKey: 'run:terminal-error' },
    };
    const prefixed = { ...message, content: [{ ...partial, text: `${copy.text}\n\n${partial.text}` }] };
    const ordinary = { ...message, __openclaw: { runId: 'run', idempotencyKey: 'run:assistant' } };
    const final = { ...message, __openclaw: { runId: 'final', idempotencyKey: 'final:terminal-error' } };
    const conflicting = { runId: 'final', message };

    const projected = projectRetryFailureMessages([message, prefixed, ordinary, final, conflicting], new Set(['run']));

    expect(projected[0].content).toEqual([partial, file]);
    expect(projected[1].content).toEqual([partial]);
    expect(projected[2].content).toEqual([partial, copy, file]);
    expect(projected[3]).toBe(final);
    expect(projected[4]).toBe(conflicting);
  });

  it.each([
    'Context overflow: prompt too large for the model',
    'Context overflow: prompt too large for the model.',
    'Session reader operation is no longer current',
    'SessionWorkStartChangedError: Session reader operation is no longer current',
  ])('removes a standalone short diagnostic and retains authored paragraphs (%s)', failureCopy => {
    const diagnostic = { type: 'text', text: failureCopy };
    const partial = { type: 'text', text: `${failureCopy}\n\nUseful partial answer` };
    const message = {
      role: 'assistant', stopReason: 'error', content: [diagnostic, partial],
      __openclaw: { runId: 'run', idempotencyKey: 'run:terminal-error' },
    };

    const projected = projectRetryFailureMessages([message], new Set(['run']));

    expect(projected[0].content).toEqual([partial]);
  });

  it('leaves general timeout diagnostics and longer authored text outside fixed retry copy', () => {
    expect(isKnownAutomaticRetryFailureCopy('Error: Auto-compaction timed out.')).toBe(false);
    expect(isKnownAutomaticRetryFailureCopy('Your request timed out. Please try again.')).toBe(false);
    expect(isKnownAutomaticRetryFailureCopy("Agent couldn't generate a response. Please try again. This is an example.")).toBe(false);
  });

  it('recognizes the projection diagnostic only for its expected native session', () => {
    const copy = 'Session transcript projection is rebuilding: native-id';
    expect(isKnownAutomaticRetryFailureCopy(copy, 'native-id')).toBe(true);
    expect(isKnownAutomaticRetryFailureCopy(copy, 'other-id')).toBe(false);
    expect(isKnownAutomaticRetryFailureCopy(copy)).toBe(false);
  });
});
