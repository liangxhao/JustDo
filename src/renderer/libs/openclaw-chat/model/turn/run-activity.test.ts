import { describe, expect, it } from 'vitest';

import {
  advanceRunActivity,
  projectWaitingStatus,
  RUN_LONG_NOTICE_MS,
  RUN_SLOW_NOTICE_MS,
  RUN_STALL_NOTICE_MS,
  type RunActivity,
  type RunProgressDetail,
  type RunProgressStage,
} from './run-activity';

const activity = (overrides: Partial<RunActivity> = {}): RunActivity => ({
  runId: 'run-1',
  stage: 'waiting-model',
  startedAt: 1_000,
  stageChangedAt: 1_000,
  lastAgentEventAt: 1_000,
  lastModelActivityAt: null,
  hasRunningTool: false,
  activeRunConfirmedAt: null,
  probeState: 'idle',
  ...overrides,
});

describe('content-free model activity', () => {
  const details: Array<{ stage: RunProgressStage; progress: RunProgressDetail }> = [
    { stage: 'thinking', progress: { kind: 'model-stream', receivedChars: 120 } },
    { stage: 'responding', progress: { kind: 'model-stream', receivedChars: 240 } },
    {
      stage: 'generating-tool-input',
      progress: {
        kind: 'tool-input', toolCallId: 'call-1', name: 'tool_call',
        receivedChars: 2_000, complete: false,
      },
    },
    {
      stage: 'preparing-tool',
      progress: {
        kind: 'tool-input', toolCallId: 'call-1', name: 'tool_call',
        receivedChars: 2_000, complete: true,
      },
    },
    {
      stage: 'running-tool',
      progress: { kind: 'tool', toolCallId: 'call-1', name: 'read', summary: 'Reading' },
    },
    { stage: 'receiving-model', progress: { kind: 'model-stream', receivedChars: 360 } },
  ];

  it.each(details)('preserves the $stage stage and its real detail', ({ stage, progress }) => {
    const previous = activity({ stage, progress });
    const next = advanceRunActivity(previous, 'receiving-model', {
      modelActivity: true, progress: { kind: 'model-activity' }, at: 2_000,
    }, stage === 'running-tool');

    expect(next).toMatchObject({
      stage, progress, lastAgentEventAt: 2_000, lastModelActivityAt: 2_000,
      hasRunningTool: stage === 'running-tool',
    });
    expect(next.progress).toBe(progress);
    expect(next.stageChangedAt).toBe(previous.stageChangedAt);
    expect(previous.lastModelActivityAt).toBeNull();
  });

  it('supplies only activity freshness when thinking has no public counters', () => {
    const next = advanceRunActivity(activity({ stage: 'thinking' }), 'receiving-model', {
      modelActivity: true, progress: { kind: 'model-activity' }, at: 2_000,
    }, false);
    expect(next).toMatchObject({ stage: 'thinking', progress: { kind: 'model-activity' } });
    expect(next.progress).not.toHaveProperty('receivedChars');
  });

  it('leaves a retry when the current model produces activity', () => {
    const previous = activity({
      stage: 'retrying', retryAttempt: 1,
      retryAt: 8_000, progress: { kind: 'model-stream', receivedChars: 120 },
    });
    const next = advanceRunActivity(previous, 'receiving-model', {
      modelActivity: true, progress: { kind: 'model-activity' }, at: 2_000,
    }, false);
    expect(next).toMatchObject({
      stage: 'receiving-model', progress: { kind: 'model-activity' }, stageChangedAt: 2_000,
    });
    for (const field of ['retryAttempt', 'retryAt']) {
      expect(next).not.toHaveProperty(field);
    }
  });
});

describe('projectWaitingStatus', () => {
  it('keeps connection preparation neutral even after a long wait', () => {
    expect(
      projectWaitingStatus({
        activity: activity({ stage: 'retrying', probeState: 'failed' }),
        transportStatus: 'connecting',
        now: 1_000 + RUN_LONG_NOTICE_MS,
      }),
    ).toBeNull();
  });

  it('leaves an explicit retry to the normal progress row', () => {
    expect(
      projectWaitingStatus({
        activity: activity({ stage: 'retrying' }),
        transportStatus: 'connected',
        now: 2_000,
      }),
    ).toBeNull();
  });

  it('keeps the existing UI unchanged before the stall threshold', () => {
    expect(
      projectWaitingStatus({
        activity: activity(),
        transportStatus: 'connected',
        now: 1_000 + RUN_STALL_NOTICE_MS - 1,
      }),
    ).toBeNull();
  });

  it('shows model waiting at the stall threshold', () => {
    expect(
      projectWaitingStatus({
        activity: activity(),
        transportStatus: 'connected',
        now: 1_000 + RUN_STALL_NOTICE_MS,
      }),
    ).toMatchObject({ kind: 'waiting-model', tone: 'neutral' });
  });

  it.each(['queued', 'preparing'] as const)(
    'keeps the explicit %s stage instead of inventing a model wait',
    stage => {
      expect(
        projectWaitingStatus({
          activity: activity({ stage }),
          transportStatus: 'connected',
          now: 1_000 + RUN_STALL_NOTICE_MS,
        }),
      ).toBeNull();
    },
  );

  it('shows failed progress checks during context preparation', () => {
    expect(projectWaitingStatus({
      activity: activity({ stage: 'preparing', probeState: 'failed' }),
      transportStatus: 'connected',
      now: 1_000 + RUN_STALL_NOTICE_MS,
    })).toMatchObject({ kind: 'probe-failed' });
  });

  it('starts a fresh silence window when a tool finishes after a long run', () => {
    expect(
      projectWaitingStatus({
        activity: activity({ stageChangedAt: 100_000, lastModelActivityAt: 1000 }),
        transportStatus: 'connected',
        now: 100_001,
      }),
    ).toBeNull();
  });

  it('only claims a slow active run after a fresh gateway confirmation', () => {
    const now = 1_000 + RUN_SLOW_NOTICE_MS;
    expect(
      projectWaitingStatus({ activity: activity(), transportStatus: 'connected', now }),
    ).toMatchObject({ kind: 'waiting-model' });
    expect(
      projectWaitingStatus({
        activity: activity({ activeRunConfirmedAt: now - 1_000, probeState: 'active' }),
        transportStatus: 'connected',
        now,
      }),
    ).toMatchObject({ kind: 'slow-active' });
  });

  it('uses warning copy for a long wait only after fresh active-run confirmation', () => {
    const now = 1_000 + RUN_LONG_NOTICE_MS;
    expect(
      projectWaitingStatus({
        activity: activity({ activeRunConfirmedAt: now - 1_000, probeState: 'active' }),
        transportStatus: 'connected',
        now,
      }),
    ).toMatchObject({ kind: 'long-wait', tone: 'warning' });
  });

  it('does not claim a four-minute request is active without fresh confirmation', () => {
    const now = 1_000 + RUN_LONG_NOTICE_MS;
    expect(
      projectWaitingStatus({ activity: activity(), transportStatus: 'connected', now }),
    ).toMatchObject({ kind: 'waiting-model', tone: 'neutral' });
    expect(
      projectWaitingStatus({
        activity: activity({
          activeRunConfirmedAt: now - 31_000,
          probeState: 'idle',
        }),
        transportStatus: 'connected',
        now,
      }),
    ).toMatchObject({ kind: 'waiting-model', tone: 'neutral' });
    expect(
      projectWaitingStatus({
        activity: activity({ probeState: 'failed' }),
        transportStatus: 'connected',
        now,
      }),
    ).toMatchObject({ kind: 'probe-failed', tone: 'neutral' });
  });

  it('keeps a retry on its normal progress row even after four minutes', () => {
    const now = 1_000 + RUN_LONG_NOTICE_MS;
    expect(
      projectWaitingStatus({
        activity: activity({
          stage: 'retrying',
          activeRunConfirmedAt: now - 1_000,
          probeState: 'active',
        }),
        transportStatus: 'connected',
        now,
      }),
    ).toBeNull();
  });

  it('distinguishes a pause in the reply and clears it when content resumes', () => {
    const now = 1_000 + RUN_STALL_NOTICE_MS;
    expect(
      projectWaitingStatus({
        activity: activity({ stage: 'responding' }),
        transportStatus: 'connected',
        now,
      }),
    ).toMatchObject({ kind: 'response-paused' });
    expect(
      projectWaitingStatus({
        activity: activity({ stage: 'responding', lastModelActivityAt: now }),
        transportStatus: 'connected',
        now,
      }),
    ).toBeNull();
  });

  it('does not claim a disconnected run is active or reconnecting', () => {
    const now = 1_000 + RUN_LONG_NOTICE_MS;
    expect(
      projectWaitingStatus({
        activity: activity({ activeRunConfirmedAt: now, hasRunningTool: true }),
        transportStatus: 'disconnected',
        now,
      }),
    ).toMatchObject({ kind: 'disconnected', tone: 'warning' });
  });

  it('prioritizes reconnecting during a retry', () => {
    expect(
      projectWaitingStatus({
        activity: activity({ stage: 'retrying' }),
        transportStatus: 'reconnecting',
        now: 2_000,
      }),
    ).toMatchObject({ kind: 'reconnecting', tone: 'warning' });
  });

  it('does not show a model-stall notice while a tool is still running', () => {
    const now = 1_000 + RUN_LONG_NOTICE_MS;
    expect(
      projectWaitingStatus({
        activity: activity({
          stage: 'running-tool',
          hasRunningTool: true,
          activeRunConfirmedAt: now - 1_000,
          probeState: 'active',
        }),
        transportStatus: 'connected',
        now,
      }),
    ).toBeNull();
  });

  it('keeps tool execution free of model-stall notices at the first threshold', () => {
    expect(
      projectWaitingStatus({
        activity: activity({ stage: 'running-tool', hasRunningTool: true }),
        transportStatus: 'connected',
        now: 1_000 + RUN_STALL_NOTICE_MS,
      }),
    ).toBeNull();
  });
});
