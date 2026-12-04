import {
  AutomaticErrorRetryDisposition as Disposition,
  AutomaticErrorRetryPhase as Phase,
  type AutomaticErrorRetryPresentation,
} from '@shared/cowork/automaticErrorRetry';
import type { SessionRunTiming } from '@shared/cowork/sessionRun';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AutomaticErrorRetryPresentationController } from './automatic-error-retry-presentation';

const binding = { sessionKey: 'agent:main:justdo:session', nativeSessionId: 'native' };
const failure = { role: 'assistant', content: [{ type: 'text', text: 'terminal failure' }],
  runId: 'run', stopReason: 'error', errorMessage: 'terminal failure' };
const snapshot = (overrides: Partial<AutomaticErrorRetryPresentation> = {}): AutomaticErrorRetryPresentation => ({
  sessionId: 'session', chainId: 'chain', revision: 1, phase: Phase.Preparing,
  attempt: 1, maxContinuations: 2,
  runs: [{ ...binding, lifecycleRevision: 'revision', chainId: 'chain', attempt: 0,
    maxContinuations: 2, disposition: Disposition.Pending, runId: 'run', clientTurnId: 'turn' }],
  ...overrides,
});
async function fixture(initial = snapshot()) {
  let changed!: (value: AutomaticErrorRetryPresentation) => void;
  const remove = vi.fn();
  const notify = vi.fn();
  const controller = new AutomaticErrorRetryPresentationController(notify, () => ({
    getAutomaticErrorRetry: vi.fn(async () => ({ success: true, presentations: [initial] })),
    onAutomaticErrorRetryChanged: listener => { changed = listener; return remove; },
  }));
  controller.selectSession('session');
  await Promise.resolve();
  await Promise.resolve();
  return { controller, changed, remove, notify };
}
afterEach(() => vi.useRealTimers());

describe('automatic error retry presentation subscription', () => {
  it('uses the newer selected chain after an older retry misses its final notification', async () => {
    const initial = snapshot({ phase: Phase.Running });
    initial.runs.unshift({ ...initial.runs[0], runId: 'previous-retry', disposition: Disposition.Superseded });
    const f = await fixture(initial);
    const before = f.controller.hiddenRuns(binding, [failure], null);
    expect(before.has('run')).toBe(true);
    expect(f.controller.progress(binding, before)?.phase).toBe(Phase.Running);

    f.changed(snapshot({ chainId: 'new-chain', phase: Phase.Completed, revision: 2, runs: [
      { ...initial.runs[1], chainId: 'new-chain', runId: 'second-request', disposition: Disposition.Final },
    ] }));

    const hidden = f.controller.hiddenRuns(binding, [failure], null);
    expect([...hidden]).toEqual(['previous-retry']);
    expect(f.controller.progress(binding, hidden)).toBeUndefined();
    f.controller.dispose();
  });

  it('selects hidden runs only for the exact native session binding', async () => {
    const f = await fixture();
    const input = [failure];
    const hidden = f.controller.hiddenRuns(binding, input, null);
    expect([...hidden]).toEqual(['run']);
    expect(f.controller.hiddenRuns({ ...binding, nativeSessionId: 'foreign' }, input, null).size).toBe(0);
    f.controller.dispose();
  });

  it('hides the failed predecessor from the only finalized successor receipt', async () => {
    const f = await fixture(snapshot({ runs: [] }));
    const retry = { ...snapshot().runs[0], disposition: Disposition.Final, predecessorRunId: 'run' };
    const rejected: SessionRunTiming = {
      id: 'successor', sessionId: 'session', rootRunId: 'successor', clientTurnId: 'successor',
      state: 'failed', startedAt: 1, endedAt: 2, automaticErrorRetry: retry,
    };
    expect(f.controller.hiddenRuns(binding, [failure], null, [rejected]).size).toBe(0);
    const settled = { ...rejected, executionTiming: { startedAt: 1, endedAt: 2 } };
    expect([...f.controller.hiddenRuns(binding, [failure], null, [settled])]).toEqual(['run']);
    f.controller.dispose();
  });

  it('holds an exact candidate until the Main decision even after the old display timeout', async () => {
    vi.useFakeTimers();
    const candidate = snapshot({ phase: Phase.Eligible });
    candidate.runs[0].disposition = Disposition.Candidate;
    const f = await fixture(candidate);
    const hidden = f.controller.hiddenRuns(binding, [failure], null);
    expect(hidden.has('run')).toBe(true);
    expect(f.controller.progress(binding, hidden)?.phase).toBe(Phase.Eligible);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.controller.hiddenRuns(binding, [failure], null).has('run')).toBe(true);
    f.changed(snapshot({ revision: 2, phase: Phase.Failed, runs: [{ ...candidate.runs[0], disposition: Disposition.Final }] }));
    expect(f.controller.hiddenRuns(binding, [failure], null).size).toBe(0);
    f.controller.dispose();
  });

  it('hydrates historical associations and keeps a pending unknown outcome hidden', async () => {
    const f = await fixture(snapshot({ phase: Phase.Completed }));
    f.changed(snapshot({ revision: 3, phase: Phase.Running }));
    f.changed(snapshot({ revision: 2, phase: Phase.Unknown }));
    expect(f.controller.hiddenRuns(binding, [failure], null).has('run')).toBe(true);
    f.changed(snapshot({ revision: 4, phase: Phase.Unknown }));
    const hidden = f.controller.hiddenRuns(binding, [failure], null);
    expect(hidden.has('run')).toBe(true);
    expect(f.controller.progress(binding, hidden)?.phase).toBe(Phase.Unknown);
    f.controller.dispose();
    expect(f.remove).toHaveBeenCalledOnce();
  });

  it('releases provisional suppression on an exact live or durable decision while the first read is pending', () => {
    let publish!: (value: AutomaticErrorRetryPresentation) => void;
    const controller = new AutomaticErrorRetryPresentationController(vi.fn(), () => ({
      getAutomaticErrorRetry: () => new Promise(() => {}),
      onAutomaticErrorRetryChanged: listener => { publish = listener; return () => {}; },
    }));
    controller.selectSession('session');
    expect(controller.checkingRuns(binding, [failure], null).has('run')).toBe(true);

    const final = snapshot({ phase: Phase.Failed });
    final.runs[0].disposition = Disposition.Final;
    const timing: SessionRunTiming = {
      id: 'receipt', sessionId: 'session', rootRunId: 'run', clientTurnId: 'turn', startedAt: 1, endedAt: 2,
      state: 'failed', executionTiming: { startedAt: 1, endedAt: 2 }, automaticErrorRetry: final.runs[0],
    };
    expect(controller.checkingRuns(binding, [failure], null, [timing]).size).toBe(0);
    expect(controller.checkingRuns(binding, [failure], null, [{ ...timing, executionTiming: undefined }]).has('run')).toBe(true);

    publish(final);

    expect(controller.hydrating).toBe(true);
    expect(controller.checkingRuns(binding, [failure], null).size).toBe(0);
    expect(controller.hiddenRuns(binding, [failure], null).size).toBe(0);
    controller.dispose();
  });

});
