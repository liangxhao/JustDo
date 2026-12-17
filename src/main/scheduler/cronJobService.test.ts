import { describe, expect, test, vi } from 'vitest';

import {
  DeliveryMode,
  GatewayStatus,
  IpcChannel,
  TaskStatus,
} from '../../shared/scheduledTask/constants';
import { SCHEDULED_TASK_READ_ONLY_TOOLS } from '../../shared/scheduledTask/permissions';
import {
  CronJobService,
  mapGatewayJob,
  mapGatewayRun,
  mapGatewayTaskState,
} from './cronJobService';

const getAllWindowsMock = vi.hoisted(() => vi.fn(() => []));

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: getAllWindowsMock },
}));

function missingJob(jobId: string) {
  return Object.assign(new Error('Native automation missing'), {
    details: { code: 'CRON_JOB_NOT_FOUND', jobId },
  });
}

describe('mapGatewayRun', () => {
  const baseEntry = {
    ts: 1700000000000,
    jobId: 'job-1',
    status: GatewayStatus.Ok,
    sessionId: 'sess-1',
    runAtMs: 1699999990000,
    durationMs: 10000,
    summary: 'All good',
  };

  test('maps ok status to success', () => {
    const run = mapGatewayRun(baseEntry);
    expect(run.status).toBe(TaskStatus.Success);
    expect(run.error).toBeNull();
    expect(run).toMatchObject({
      id: 'job-1:1699999990000',
      summary: 'All good',
      deliveryStatus: null,
      deliveryError: null,
    });
  });

  test('maps error status to error', () => {
    const run = mapGatewayRun({
      ...baseEntry,
      status: GatewayStatus.Error,
      error: 'something broke',
    });
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe('something broke');
  });

  test('preserves the native execution status separately from delivery status', () => {
    const run = mapGatewayRun({
      ...baseEntry,
      status: GatewayStatus.Error,
      error: '⚠️ ✉️ Message failed',
      deliveryStatus: 'not-delivered',
      deliveryError: '⚠️ ✉️ Message failed',
      summary: 'Agent produced a valid summary',
    });
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe('⚠️ ✉️ Message failed');
    expect(run.deliveryStatus).toBe('not-delivered');
    expect(run.deliveryError).toBe('⚠️ ✉️ Message failed');
  });

  test('does not suppress error when error differs from deliveryError', () => {
    const run = mapGatewayRun({
      ...baseEntry,
      status: GatewayStatus.Error,
      error: 'agent crashed',
      deliveryStatus: 'not-delivered',
      deliveryError: '⚠️ ✉️ Message failed',
    });
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe('agent crashed');
  });

  test('does not suppress error when no deliveryError is present', () => {
    const run = mapGatewayRun({
      ...baseEntry,
      status: GatewayStatus.Error,
      error: 'timeout',
    });
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe('timeout');
  });

  test('does not synthesize a delivery error from the execution error', () => {
    const run = mapGatewayRun({
      ...baseEntry,
      status: GatewayStatus.Error,
      error: 'Channel is required',
      deliveryStatus: 'unknown',
      deliveryError: undefined,
    });

    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe('Channel is required');
    expect(run.deliveryStatus).toBe('unknown');
    expect(run.deliveryError).toBeNull();
  });

  test('prefers a native run ID and falls back to a stable start timestamp', () => {
    expect(mapGatewayRun({ ...baseEntry, runId: 'native-run' }).id).toBe('native-run');
    expect(mapGatewayRun({ ...baseEntry, runAtMs: undefined }).id).toBe('job-1:1700000000000');
  });

  test('uses the completion timestamp when a start timestamp is malformed', () => {
    const mapped = mapGatewayRun({
      ...baseEntry,
      runAtMs: Number.NaN,
      durationMs: Number.POSITIVE_INFINITY,
    });
    expect(mapped.startedAt).toBe(new Date(baseEntry.ts).toISOString());
    expect(mapped.durationMs).toBeNull();
  });
});

describe('mapGatewayJob', () => {
  test('keeps a template-declared task editable and preserves its native identity', () => {
    const payload = { kind: 'agentTurn' as const, message: 'Audit workspace', toolsAllow: ['read'] };
    const job = mapGatewayJob({
      id: 'declared-research-check',
      name: 'Renamed monitor',
      declarationKey: 'template:research:workspace-audit',
      agentId: 'research',
      enabled: false,
      schedule: { kind: 'every', everyMs: 3600000 },
      sessionTarget: 'isolated',
      wakeMode: 'next-heartbeat',
      payload,
      state: {},
      createdAtMs: 1,
      updatedAtMs: 2,
    });
    expect(job).toMatchObject({
      id: 'declared-research-check',
      agentId: 'research',
      declarationKey: 'template:research:workspace-audit',
      management: 'editable',
      payload,
      enabled: false,
    });
  });

  test('keeps native cron fields without legacy wrappers', () => {
    const job = mapGatewayJob({
      id: 'job-1',
      name: 'Morning brief',
      description: 'Send a summary',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Shanghai' },
      sessionTarget: 'isolated',
      wakeMode: 'now',
      payload: { kind: 'agentTurn', message: 'Summarize updates', timeoutSeconds: 45 },
      delivery: { mode: 'announce', channel: 'last', to: 'chat-1' },
      agentId: 'agent-42',
      sessionKey: 'session-1',
      state: {
        nextRunAtMs: 100,
        lastRunAtMs: 90,
        lastRunStatus: 'skipped',
      },
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_100_000,
    });

    expect(job.schedule.kind).toBe('cron');
    expect((job.schedule as { expr: string }).expr).toBe('0 9 * * *');
    expect((job.schedule as { tz: string }).tz).toBe('Asia/Shanghai');
    expect(job.payload.kind).toBe('agentTurn');
    expect((job.payload as { timeoutSeconds: number }).timeoutSeconds).toBe(45);
    expect(job.delivery).toEqual({
      mode: 'announce',
      channel: 'last',
      to: 'chat-1',
    });
    expect(job.agentId).toBe('agent-42');
    expect(job.sessionKey).toBe('session-1');
    expect(job.state.lastStatus).toBe('skipped');
    expect(job.management).toBe('editable');
  });

  test('maps v2026.9.2 event schedules and command payloads as advanced read-only edits', () => {
    const job = mapGatewayJob({
      id: 'watch-build',
      name: 'Watch build',
      enabled: true,
      schedule: { kind: 'on-exit', command: './watch-build.ps1', cwd: 'C:\\work' },
      sessionTarget: 'isolated',
      wakeMode: 'now',
      payload: {
        kind: 'command',
        argv: ['npm', 'test'],
        cwd: 'C:\\work',
        toolsAllow: ['exec'],
      },
      state: {},
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_100_000,
    });

    expect(job).toMatchObject({
      management: 'advanced',
      schedule: { kind: 'on-exit', command: './watch-build.ps1', cwd: 'C:\\work' },
      payload: {
        kind: 'command',
        argv: ['npm', 'test'],
        cwd: 'C:\\work',
        toolsAllow: ['exec'],
      },
    });
  });

  test('projects a plugin event schedule without exposing its options to the renderer', () => {
    const job = mapGatewayJob({
      id: 'event-job',
      name: 'Plugin event',
      enabled: true,
      schedule: { kind: 'event', source: 'source.changed', options: { filter: 'internal' } },
      sessionTarget: 'isolated',
      wakeMode: 'now',
      payload: { kind: 'agentTurn', message: 'Summarize the change' },
      state: {},
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_100_000,
    });

    expect(job.management).toBe('advanced');
    expect(job.schedule).toEqual({ kind: 'event', source: 'source.changed' });
  });

  test('uses displayName and keeps legacy heartbeat jobs system-managed', () => {
    const job = mapGatewayJob({
      id: 'heartbeat-main',
      displayName: 'Heartbeat (main)',
      name: 'internal-heartbeat-main',
      enabled: true,
      schedule: { kind: 'every', everyMs: 60_000 },
      sessionTarget: 'main',
      wakeMode: 'now',
      payload: { kind: 'heartbeat' },
      state: {},
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_100_000,
    });

    expect(job).toMatchObject({
      name: 'Heartbeat (main)',
      management: 'managed',
      payload: { kind: 'heartbeat' },
    });
  });

  test('keeps account-scoped and hidden native capabilities out of the basic editor', () => {
    const job = mapGatewayJob({
      id: 'account-job',
      name: 'Account job',
      enabled: true,
      owner: { agentId: 'main', accountId: 'account-1' },
      scheduledToolPolicy: { version: 1, mode: 'account' },
      pacing: { min: '5m' },
      trigger: { script: 'return true' },
      failureAlert: { after: 2 },
      deleteAfterRun: true,
      schedule: { kind: 'every', everyMs: 60_000 },
      sessionTarget: 'isolated',
      wakeMode: 'now',
      payload: { kind: 'agentTurn', message: 'Run safely' },
      state: {},
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_100_000,
    });

    expect(job.management).toBe('advanced');
    expect(job.advancedFeatures).toEqual([
      'owner',
      'account-tool-policy',
      'pacing',
      'trigger',
      'failure-alert',
      'delete-after-run',
    ]);
  });
});

describe('mapGatewayTaskState', () => {
  test('maps ok status to success', () => {
    const state = mapGatewayTaskState({
      lastRunStatus: GatewayStatus.Ok,
      lastRunAtMs: 1700000000000,
    });
    expect(state.lastStatus).toBe(TaskStatus.Success);
    expect(state.lastError).toBeNull();
  });

  test('maps error status to error', () => {
    const state = mapGatewayTaskState({ lastRunStatus: GatewayStatus.Error, lastError: 'fail' });
    expect(state.lastStatus).toBe(TaskStatus.Error);
    expect(state.lastError).toBe('fail');
  });

  test('maps running state', () => {
    const state = mapGatewayTaskState({ runningAtMs: Date.now(), lastRunStatus: GatewayStatus.Ok });
    expect(state.lastStatus).toBe(TaskStatus.Running);
  });

  test('uses the native v2026.9.2 execution status without delivery heuristics', () => {
    const state = mapGatewayTaskState({
      lastRunStatus: GatewayStatus.Error,
      lastError: 'agent failed',
      lastDeliveryStatus: 'not-delivered',
      lastDeliveryError: 'delivery failed',
    });
    expect(state.lastStatus).toBe(TaskStatus.Error);
    expect(state.lastError).toBe('agent failed');
  });

  test('does not suppress non-delivery errors even for mode none', () => {
    const state = mapGatewayTaskState({
      lastRunStatus: GatewayStatus.Error,
      lastError: 'agent timeout',
    });
    expect(state.lastStatus).toBe(TaskStatus.Error);
    expect(state.lastError).toBe('agent timeout');
  });
});

describe('scheduled task agent assignment', () => {
  const input = {
    name: 'Morning brief',
    description: '',
    enabled: true,
    schedule: { kind: 'cron' as const, expr: '0 9 * * *' },
    sessionTarget: 'isolated' as const,
    wakeMode: 'now' as const,
    payload: { kind: 'agentTurn' as const, message: 'Summarize updates' },
    agentId: 'main',
  };
  const gatewayJob = {
    id: 'job-1',
    ...input,
    state: {},
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
  };

  test('creates agent-turn tasks on main without changing global permissions', async () => {
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method !== 'cron.add') throw new Error(`Unexpected method: ${method}`);
      return {
        ...gatewayJob,
        agentId: (params as { agentId: string }).agentId,
      };
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    const task = await service.addJob({ ...input, agentId: undefined });

    expect(request).toHaveBeenCalledWith(
      'cron.add',
      expect.objectContaining({
        agentId: 'main',
        payload: expect.objectContaining({ toolsAllow: [...SCHEDULED_TASK_READ_ONLY_TOOLS] }),
        delivery: { mode: DeliveryMode.None },
      }),
    );
    expect(task.agentId).toBe('main');
  });

  test('keeps system-event creation and ordinary edits on inherited main-session permissions', async () => {
    const systemInput = {
      ...input,
      sessionTarget: 'main' as const,
      payload: { kind: 'systemEvent' as const, text: 'Wake up' },
    };
    const systemJob = { ...gatewayJob, ...systemInput };
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'cron.get' || method === 'cron.add') return systemJob;
      if (method === 'cron.update') return { ...systemJob, ...(params as { patch: object }).patch };
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await service.addJob(systemInput);
    expect(request).toHaveBeenCalledWith(
      'cron.add',
      expect.objectContaining({ payload: systemInput.payload }),
    );
    await service.updateJob(systemJob.id, { name: 'Updated reminder' });
    expect(request).toHaveBeenCalledWith(
      'cron.update',
      expect.objectContaining({ patch: { name: 'Updated reminder' } }),
    );

    for (const permissionMode of ['read-only', 'full', 'custom'] as const) {
      request.mockClear();
      await expect(service.addJob({ ...systemInput, permissionMode })).rejects.toThrow(
        'Permission presets require an agent-turn task payload',
      );
      expect(request).not.toHaveBeenCalled();
      await expect(service.updateJob(systemJob.id, { permissionMode })).rejects.toThrow(
        'Permission presets require an agent-turn task payload',
      );
      expect(request.mock.calls.map(([method]) => method)).toEqual(['cron.get']);
    }
  });

  test('uses the explicitly selected assistant when creating a task', async () => {
    const request = vi.fn(async (_method: string, params: unknown) => ({
      ...gatewayJob,
      ...(params as object),
    }));
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });
    await service.addJob({ ...input, agentId: 'research' });
    expect(request).toHaveBeenCalledWith(
      'cron.add',
      expect.objectContaining({ agentId: 'research', sessionTarget: 'isolated' }),
    );
  });

  test('persists a permission-only edit in the native job payload', async () => {
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'cron.get') return gatewayJob;
      if (method === 'cron.update') {
        return { ...gatewayJob, ...(params as { patch: object }).patch };
      }
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });
    const updated = await service.updateJob(gatewayJob.id, { permissionMode: 'read-only' });
    expect(updated.payload).toMatchObject({ toolsAllow: [...SCHEDULED_TASK_READ_ONLY_TOOLS] });
    expect(request).toHaveBeenCalledWith(
      'cron.update',
      expect.objectContaining({
        patch: {
          payload: {
            kind: 'agentTurn',
            permissionMode: 'read-only',
            toolsAllow: [...SCHEDULED_TASK_READ_ONLY_TOOLS],
          },
        },
      }),
    );
    request.mockClear();
    await service.updateJob(gatewayJob.id, { permissionMode: 'full' });
    expect(request).toHaveBeenCalledWith(
      'cron.update',
      expect.objectContaining({
        patch: { payload: { kind: 'agentTurn', permissionMode: 'full', toolsAllow: ['*'] } },
      }),
    );
  });

  test('grants and restores permissions without replacing a conversation task’s native tool scope', async () => {
    const original = {
      ...gatewayJob,
      sessionTarget: 'current' as const,
      sessionKey: 'agent:main:source-conversation',
      owner: { agentId: 'main', sessionKey: 'agent:main:source-conversation' },
      configRevision: 'revision-1',
      payload: { ...gatewayJob.payload, toolsAllow: ['read', 'exec'] },
    };
    let current = original;
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'cron.get') return current;
      if (method === 'cron.update') {
        const { patch } = params as { patch: { payload: { permissionMode: 'full' | null } } };
        current = patch.payload.permissionMode === 'full'
          ? { ...original, configRevision: 'revision-2', payload: { ...original.payload, ...patch.payload } }
          : original;
        return current;
      }
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    expect((await service.getJob(current.id))?.canSetExecutionPermission).toBe(true);
    await expect(service.updateJob(current.id, {
      executionPermission: { mode: 'full', expectedConfigRevision: 'stale' },
    })).rejects.toThrow('Scheduled task configuration changed');
    const task = await service.updateJob(current.id, {
      executionPermission: { mode: 'full', expectedConfigRevision: 'revision-1' },
    });

    expect(task).toMatchObject({
      sessionKey: current.sessionKey,
      sessionTarget: 'current',
      payload: { permissionMode: 'full', toolsAllow: ['read', 'exec'] },
    });
    const restored = await service.updateJob(original.id, {
      executionPermission: { mode: null, expectedConfigRevision: 'revision-2' },
    });
    expect(restored.payload).toEqual(original.payload);
    expect(request.mock.calls.filter(([method]) => method === 'cron.update')).toEqual([
      ['cron.update', {
        id: original.id,
        patch: { payload: { kind: 'agentTurn', permissionMode: 'full' } },
        expectedConfigRevision: 'revision-1',
      }],
      ['cron.update', {
        id: original.id,
        patch: { payload: { kind: 'agentTurn', permissionMode: null } },
        expectedConfigRevision: 'revision-2',
      }],
    ]);
  });

  test('changes and clears the task model through native merge semantics without losing other options', async () => {
    const current = {
      ...gatewayJob,
      payload: {
        ...gatewayJob.payload,
        model: 'acme/old',
        thinking: 'high',
        fallbacks: ['acme/backup'],
      },
    };
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'cron.get') return current;
      if (method === 'cron.update') {
        const { patch } = params as { patch: { payload?: { model?: string | null } } };
        Object.assign(current.payload, patch.payload);
        if (patch.payload?.model === null) Reflect.deleteProperty(current.payload, 'model');
        return current;
      }
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });
    const changed = await service.updateJob(current.id, {
      payload: { ...input.payload, model: 'acme/new' },
    });
    expect(changed.payload).toMatchObject({
      model: 'acme/new',
      thinking: 'high',
      fallbacks: ['acme/backup'],
    });
    const retained = await service.updateJob(current.id, { payload: input.payload });
    expect(retained.payload).toMatchObject({ model: 'acme/new' });
    const cleared = await service.updateJob(current.id, {
      permissionMode: 'read-only',
      payload: { ...input.payload, model: '' },
    });
    expect(cleared.payload).not.toHaveProperty('model');
    expect(cleared.payload).toMatchObject({
      thinking: 'high',
      fallbacks: ['acme/backup'],
      permissionMode: 'read-only',
    });
    expect(request).toHaveBeenLastCalledWith(
      'cron.update',
      expect.objectContaining({
        patch: expect.objectContaining({ payload: expect.objectContaining({ model: null }) }),
      }),
    );
  });

  test('keeps externally owned agent-turn tasks unchanged while listing', async () => {
    const systemJob = {
      ...gatewayJob,
      id: 'system-job',
      agentId: 'main',
      payload: { kind: 'systemEvent' as const, text: 'Wake up' },
    };
    const request = vi.fn(async (method: string) => {
      if (method === 'cron.list') return { jobs: [gatewayJob, systemJob] };
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    const tasks = await service.listJobs();

    expect(tasks.map(task => [task.id, task.agentId])).toEqual([
      [gatewayJob.id, 'main'],
      [systemJob.id, 'main'],
    ]);
    expect(request.mock.calls.filter(([method]) => method === 'cron.update')).toHaveLength(0);
  });

  test('enables an externally owned declaration without changing its agent or declaration', async () => {
    const declaredJob = { ...gatewayJob, declarationKey: 'template:main:daily-report' };
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'cron.get') return { ...declaredJob, enabled: false };
      if (method === 'cron.update') {
        const patch = (params as { patch: Record<string, unknown> }).patch;
        return { ...declaredJob, ...patch };
      }
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    const task = await service.toggleJob(gatewayJob.id, true);

    expect(task).toMatchObject({
      enabled: true,
      agentId: 'main',
      declarationKey: declaredJob.declarationKey,
    });
    expect(request).toHaveBeenCalledWith('cron.update', {
      id: gatewayJob.id,
      patch: { enabled: true },
    });
  });

  test('runs an externally owned task without changing its agent', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'cron.get') return gatewayJob;
      if (method === 'cron.run') return { ok: true, enqueued: true, runId: 'manual-run-1' };
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await expect(service.runJob(gatewayJob.id)).resolves.toEqual({
      enqueued: true,
      runId: 'manual-run-1',
    });

    expect(request.mock.calls.map(([method]) => method)).toEqual(['cron.get', 'cron.run']);
    expect(request).toHaveBeenCalledWith('cron.run', { id: gatewayJob.id, mode: 'force' });
  });

  test('keeps the original agent during an ordinary update', async () => {
    const current = { ...gatewayJob, configRevision: 'sha256:current' };
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'cron.get') return current;
      if (method === 'cron.update') {
        const patch = (params as { patch: Record<string, unknown> }).patch;
        return { ...current, ...patch };
      }
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    const task = await service.updateJob(gatewayJob.id, { name: 'Renamed' });

    expect(task).toMatchObject({ name: 'Renamed', agentId: 'main' });
    expect(request).toHaveBeenCalledWith('cron.update', {
      id: gatewayJob.id,
      patch: { name: 'Renamed' },
      expectedConfigRevision: 'sha256:current',
    });
  });

  test('renames the visible displayName when an external task defines one', async () => {
    const current = { ...gatewayJob, displayName: 'Visible name' };
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'cron.get') return current;
      if (method === 'cron.update') {
        const patch = (params as { patch: Record<string, unknown> }).patch;
        return { ...current, ...patch };
      }
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    const task = await service.updateJob(gatewayJob.id, { name: 'Renamed display' });

    expect(task.name).toBe('Renamed display');
    expect(request).toHaveBeenCalledWith('cron.update', {
      id: gatewayJob.id,
      patch: { displayName: 'Renamed display' },
    });
  });

  test('reconciles polled tasks without writing their native definitions', async () => {
    const onJobsPolled = vi.fn().mockResolvedValue(undefined);
    const request = vi.fn(async (_method: string) => ({ jobs: [gatewayJob] }));
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
      onJobsPolled,
    });

    service.startPolling();
    try {
      await vi.waitFor(() =>
        expect(onJobsPolled).toHaveBeenCalledWith([expect.objectContaining({ id: gatewayJob.id })]),
      );
      expect(request.mock.calls.map(([method]) => method)).toEqual(['cron.list']);
    } finally {
      service.stopPolling();
    }
  });

  test('discards a completed job read from a retired poll after polling resumes', async () => {
    const older = Promise.withResolvers<{ jobs: typeof gatewayJob[]; hasMore: true; nextOffset: number }>();
    const newer = Promise.withResolvers<{ jobs: typeof gatewayJob[] }>();
    const request = vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const onJobsPolled = vi.fn().mockResolvedValue(undefined);
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
      onJobsPolled,
    });

    service.startPolling();
    service.stopPolling();
    service.startPolling();
    try {
      older.resolve({ jobs: [{ ...gatewayJob, name: 'Older' }], hasMore: true, nextOffset: 200 });
      newer.resolve({ jobs: [{ ...gatewayJob, name: 'Current' }] });
      await vi.waitFor(() => expect(onJobsPolled).toHaveBeenCalledExactlyOnceWith([
        expect.objectContaining({ name: 'Current' }),
      ]));
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      service.stopPolling();
    }
  });

  test('reads every cron.list page without mutating task ownership', async () => {
    const first = { ...gatewayJob, id: 'job-1', agentId: 'main' };
    const second = { ...gatewayJob, id: 'job-201', agentId: 'research' };
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method !== 'cron.list') throw new Error(`Unexpected method: ${method}`);
      const offset = (params as { offset?: number }).offset ?? 0;
      return offset === 0
        ? { jobs: [first], hasMore: true, nextOffset: 200 }
        : { jobs: [second], hasMore: false };
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    const tasks = await service.listJobs();

    expect(tasks.map(task => [task.id, task.agentId])).toEqual([
      ['job-1', 'main'],
      ['job-201', 'research'],
    ]);
    expect(request).toHaveBeenNthCalledWith(1, 'cron.list', {
      includeDisabled: true,
      includeDeliveryPreviews: false,
      limit: 200,
      offset: 0,
    });
    expect(request).toHaveBeenNthCalledWith(2, 'cron.list', {
      includeDisabled: true,
      includeDeliveryPreviews: false,
      limit: 200,
      offset: 200,
    });
  });

  test('rejects cron.list pages from different Gateway snapshots', async () => {
    const request = vi.fn(async (_method: string, params?: unknown) => {
      const offset = (params as { offset?: number }).offset ?? 0;
      return offset === 0
        ? { jobs: [gatewayJob], hasMore: true, nextOffset: 200, snapshotRevision: 'rev-1' }
        : { jobs: [], hasMore: false, nextOffset: null, snapshotRevision: 'rev-2' };
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await expect(service.listJobs()).rejects.toThrow(
      'OpenClaw cron.list changed while pagination was in progress.',
    );
    expect(request).toHaveBeenCalledTimes(6);
  });

  test('restarts cron.list pagination when the first snapshot changes', async () => {
    let firstPageCount = 0;
    const request = vi.fn(async (_method: string, params?: unknown) => {
      const offset = (params as { offset?: number }).offset ?? 0;
      if (offset === 0) {
        firstPageCount += 1;
        return {
          jobs: [gatewayJob],
          hasMore: true,
          nextOffset: 200,
          snapshotRevision: firstPageCount === 1 ? 'rev-1' : 'rev-3',
        };
      }
      return {
        jobs: [],
        hasMore: false,
        nextOffset: null,
        snapshotRevision: firstPageCount === 1 ? 'rev-2' : 'rev-3',
      };
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await expect(service.listJobs()).resolves.toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(4);
  });

  test('converts AgentTurn to SystemEvent in one update without stale session bindings', async () => {
    const current = {
      ...gatewayJob,
      agentId: 'main',
      sessionKey: 'agent:main:cron:job-1',
    };
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'cron.get') return current;
      if (method === 'cron.update') {
        const patch = (params as { patch: Record<string, unknown> }).patch;
        return { ...current, ...patch };
      }
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    const task = await service.updateJob(gatewayJob.id, {
      payload: { kind: 'systemEvent', text: 'Wake up' },
    });

    expect(task).toMatchObject({
      payload: { kind: 'systemEvent', text: 'Wake up' },
      sessionTarget: 'main',
      agentId: null,
      sessionKey: null,
    });
    expect(request.mock.calls.filter(([method]) => method === 'cron.update')).toHaveLength(1);
    expect(request).toHaveBeenCalledWith('cron.update', {
      id: gatewayJob.id,
      patch: {
        payload: { kind: 'systemEvent', text: 'Wake up' },
        sessionTarget: 'main',
        agentId: null,
        sessionKey: null,
      },
    });
  });

  test('honors an explicit agent update for an existing SystemEvent', async () => {
    const current = {
      ...gatewayJob,
      payload: { kind: 'systemEvent' as const, text: 'Wake up' },
      sessionTarget: 'main' as const,
      agentId: null,
    };
    const request = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'cron.get') return current;
      if (method === 'cron.update') {
        const patch = (params as { patch: Record<string, unknown> }).patch;
        return { ...current, ...patch };
      }
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await service.updateJob(current.id, { agentId: 'main' });

    expect(request).toHaveBeenCalledWith('cron.update', {
      id: current.id,
      patch: { agentId: 'main' },
    });
  });

  test('normalizes an update race when the task disappears before cron.update completes', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'cron.get') return gatewayJob;
      if (method === 'cron.update') throw missingJob(gatewayJob.id);
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await expect(service.updateJob(gatewayJob.id, { name: 'Updated' })).rejects.toThrow(
      `Scheduled task not found: ${gatewayJob.id}`,
    );
  });

  test('treats deleting an already removed task as success', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'cron.get') throw missingJob(gatewayJob.id);
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await expect(service.removeJob(gatewayJob.id)).resolves.toBeUndefined();
    expect(request.mock.calls.some(([method]) => method === 'cron.remove')).toBe(false);
  });

  test('treats a concurrent removal during cron.remove as success', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'cron.get') return { ...gatewayJob, configRevision: 'revision-1' };
      if (method === 'cron.remove') throw missingJob(gatewayJob.id);
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await expect(service.removeJob(gatewayJob.id)).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledWith('cron.remove', { id: gatewayJob.id });
    expect(request).toHaveBeenCalledTimes(2);
  });

  test('keeps the OpenClaw memory maintenance job protected from task mutations', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'cron.get') {
        return { ...gatewayJob, declarationKey: 'memory-core:memory-dreaming-promotion' };
      }
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await expect(service.toggleJob(gatewayJob.id, false)).rejects.toThrow('system-managed');
    expect(request.mock.calls.map(([method]) => method)).toEqual(['cron.get']);
  });

  test('rejects advanced task edits at the Main-process boundary', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'cron.get') {
        return {
          ...gatewayJob,
          sessionTarget: 'session:agent:main:source-conversation' as const,
          configRevision: 'revision-1',
          scheduledToolPolicy: { version: 1, mode: 'account' as const },
        };
      }
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await expect(service.updateJob(gatewayJob.id, { name: 'Unsafe rename' })).rejects.toThrow(
      'read-only',
    );
    await expect(service.updateJob(gatewayJob.id, {
      executionPermission: { mode: 'full', expectedConfigRevision: 'revision-1' },
    })).rejects.toThrow('does not support this execution permission edit');
    expect(request.mock.calls.map(([method]) => method)).toEqual(['cron.get', 'cron.get']);
  });

  test('returns native cron.runs pagination metadata', async () => {
    const request = vi.fn(async (method: string) => {
      if (method !== 'cron.runs') throw new Error(`Unexpected method: ${method}`);
      return {
        entries: [
          {
            ts: 1_700_000_001_000,
            jobId: gatewayJob.id,
            action: 'finished',
            status: 'ok',
            runId: 'run-1',
            runAtMs: 1_700_000_000_000,
          },
        ],
        hasMore: true,
        nextOffset: 20,
      };
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await expect(service.listRunsPage(gatewayJob.id, 20, 0)).resolves.toMatchObject({
      runs: [{ id: 'run-1', status: TaskStatus.Success }],
      hasMore: true,
      nextOffset: 20,
    });
  });

  test('notifies the renderer when polling observes a removed task', async () => {
    const send = vi.fn();
    getAllWindowsMock.mockReturnValue([
      { isDestroyed: () => false, webContents: { send } } as never,
    ]);
    let jobs = [{ ...gatewayJob, agentId: 'main' }];
    const request = vi.fn(async (method: string) => {
      if (method === 'cron.list') return { jobs };
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    service.startPolling();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith(IpcChannel.Refresh));
    send.mockClear();
    jobs = [];

    await (service as unknown as { pollOnce: () => Promise<void> }).pollOnce();

    expect(send).toHaveBeenCalledWith(IpcChannel.Refresh);
    service.stopPolling();
    getAllWindowsMock.mockReturnValue([]);
  });

  test('reads a complete job on a compact Gateway event and requests the exact durable result', async () => {
    const send = vi.fn();
    const onJobFinished = vi.fn().mockResolvedValue(undefined);
    getAllWindowsMock.mockReturnValue([
      { isDestroyed: () => false, webContents: { send } } as never,
    ]);
    const request = vi.fn().mockResolvedValue(gatewayJob);
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
      onJobFinished,
    });

    await service.reconcileGatewayChange({
      jobId: gatewayJob.id,
      action: 'finished',
      job: { id: gatewayJob.id, name: gatewayJob.name, state: {} },
      runId: 'run-1',
      runAtMs: 1_700_000_000_000,
      ts: 1_700_000_001_000,
      status: 'ok',
    });

    expect(send).toHaveBeenCalledWith(
      IpcChannel.StatusUpdate,
      expect.objectContaining({ id: gatewayJob.id, schedule: gatewayJob.schedule }),
    );
    expect(onJobFinished).toHaveBeenCalledWith(expect.objectContaining({ id: gatewayJob.id }), 'run-1');
    expect(request).toHaveBeenCalledExactlyOnceWith('cron.get', { id: gatewayJob.id });
    expect(send).not.toHaveBeenCalledWith(IpcChannel.Refresh);
    getAllWindowsMock.mockReturnValue([]);
  });

  test.each([missingJob('one-time'), new Error('read request timed out')])(
    'reconciles a finished one-time task when its job read fails with %s', async error => {
    const request = vi.fn().mockRejectedValue(error);
    const onJobFinished = vi.fn();
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
      onJobFinished,
    });

    await service.reconcileGatewayChange({
      jobId: 'one-time', action: 'finished', job: { name: 'Reminder' }, runId: 'exact-run',
    });

    expect(onJobFinished).toHaveBeenCalledExactlyOnceWith(
      { id: 'one-time', name: 'Reminder' }, 'exact-run',
    );
  });

  test('rejects a manual run when the confirmed configuration is stale', async () => {
    const current = { ...gatewayJob, configRevision: 'sha256:new' };
    const request = vi.fn(async (method: string) => {
      if (method === 'cron.get') return current;
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await expect(service.runJob(gatewayJob.id, 'sha256:old')).rejects.toThrow('changed');
    expect(request).toHaveBeenCalledTimes(1);
  });

  test('does not create a run-history row from a started event without a run ID', async () => {
    const send = vi.fn();
    getAllWindowsMock.mockReturnValue([
      { isDestroyed: () => false, webContents: { send } } as never,
    ]);
    const service = new CronJobService({
      getGatewayClient: () => ({ request: vi.fn().mockResolvedValue({
        ...gatewayJob, state: { runningAtMs: 1_700_000_000_000 },
      }) }) as never,
      ensureGatewayReady: vi.fn(),
    });

    await service.reconcileGatewayChange({
      jobId: gatewayJob.id,
      action: 'started',
      job: { id: gatewayJob.id, state: { runningAtMs: 1_700_000_000_000 } },
      runAtMs: 1_700_000_000_000,
    });

    expect(send).toHaveBeenCalledWith(IpcChannel.StatusUpdate, expect.any(Object));
    expect(send).not.toHaveBeenCalledWith(IpcChannel.Refresh);
    getAllWindowsMock.mockReturnValue([]);
  });
});

describe('system task native configuration', () => {
  test.each([
    { backend: 'default memory backend', config: {} },
    {
      backend: 'Knowledge',
      config: {
        plugins: { slots: { memory: ' knowledge ' }, allow: ['knowledge'] },
      },
    },
  ])(
    'reads and updates native dreaming settings with $backend',
    async ({ config }) => {
      const request = vi.fn()
        .mockResolvedValueOnce({ config })
        .mockResolvedValueOnce({ hash: 'revision-1', config })
        .mockResolvedValueOnce({});
      const service = new CronJobService({
        getGatewayClient: () => ({ request }) as never,
        ensureGatewayReady: vi.fn(),
      });

      await expect(service.getSystemSettings()).resolves.toEqual({
        memoryDreamingEnabled: true,
        memoryAvailable: true,
      });
      await service.updateSystemSettings({ memoryDreamingEnabled: false });

      expect(request).toHaveBeenNthCalledWith(2, 'config.get');
      expect(request).toHaveBeenNthCalledWith(3, 'config.patch', {
        baseHash: 'revision-1',
        raw: JSON.stringify({
          plugins: { entries: { 'memory-core': { config: { dreaming: { enabled: false } } } } },
        }),
      });
    },
  );
  test('rejects a write when the config revision cannot be obtained', async () => {
    const request = vi.fn().mockResolvedValue({ config: {} });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }) as never,
      ensureGatewayReady: vi.fn(),
    });
    await expect(service.updateSystemSettings({ memoryDreamingEnabled: false })).rejects.toThrow(/revision/);
    expect(request).toHaveBeenCalledTimes(1);
  });
});


test('scheduler settings retain the UI revision and do not overwrite fields not edited', async () => {
  const request = vi.fn().mockResolvedValue({ hash: 'viewed-revision', config: { cron: { sessionRetention: '30d', enabled: false, failureAlert: { after: 9 } } } });
  const service = new CronJobService({ getGatewayClient: () => ({ request }) as never, ensureGatewayReady: vi.fn() });
  expect(await service.getSchedulerSettings()).toEqual({ revision: 'viewed-revision', settings: { enabled: false, skipMissedJobs: false, sessionRetention: '30d' } });
  await service.updateSchedulerSettings({ revision: 'viewed-revision', patch: { sessionRetention: false } });
  expect(request).toHaveBeenLastCalledWith('config.patch', { baseHash: 'viewed-revision', raw: JSON.stringify({ cron: { sessionRetention: false } }) });
  request.mockRejectedValueOnce(new Error('revision conflict'));
  await expect(service.updateSchedulerSettings({ revision: 'stale-revision', patch: { enabled: true } })).rejects.toThrow('revision conflict');
});

describe('native automation configuration and diagnostic projections', () => {
  const input = {
    name: 'Report', description: '', enabled: true,
    schedule: { kind: 'at' as const, at: '2027-01-01T00:00:00.000Z' },
    sessionTarget: 'isolated' as const, wakeMode: 'now' as const,
    payload: { kind: 'agentTurn' as const, message: 'Create a report' },
  };
  const job = {
    ...input, id: 'report-task', state: {}, deleteAfterRun: false,
    createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000,
  };

  test.each([
    ['active-hours', { activeHours: { start: '09:00', end: '17:00' } }],
    ['idle-only', { idleOnly: true }],
  ] as const)('allows ordinary edits without replaying native %s or enabled state', async (feature, fields) => {
    const nativeJob = { ...job, ...fields, configRevision: 'native-revision' };
    const request = vi.fn().mockResolvedValue(nativeJob);
    const service = new CronJobService({ getGatewayClient: () => ({ request }) as never, ensureGatewayReady: vi.fn() });

    await expect(service.updateJob(job.id, { name: 'Rename task', enabled: true })).resolves.toMatchObject({
      management: 'editable', advancedFeatures: [feature],
    });
    expect(request).toHaveBeenLastCalledWith('cron.update', {
      id: job.id, patch: { name: 'Rename task' }, expectedConfigRevision: 'native-revision',
    });
  });

  test.each([
    ['cyber-access-program', { cyberAccessProgram: 'daybreak_blue' }],
    ['advanced-delivery', { delivery: { mode: 'announce', target: 'owner' } }],
    ['advanced-delivery', { delivery: { mode: 'announce', directPolicy: 'block' } }],
  ] as const)('keeps native %s outside the ordinary editor without blocking enable or run', async (feature, fields) => {
    const nativeJob = { ...job, ...fields, configRevision: 'native-revision' };
    const request = vi.fn(async (method: string) => {
      if (method === 'cron.get' || method === 'cron.update') return nativeJob;
      if (method === 'cron.run') return { enqueued: true, runId: 'native-run' };
      throw new Error('Unexpected method: ' + method);
    });
    const service = new CronJobService({ getGatewayClient: () => ({ request }) as never, ensureGatewayReady: vi.fn() });

    expect(await service.getJob(job.id)).toMatchObject({ management: 'advanced', advancedFeatures: [feature] });
    await expect(service.updateJob(job.id, { name: 'Rename through ordinary editor' }))
      .rejects.toThrow('read-only');
    expect(request.mock.calls.map(([method]) => method)).toEqual(['cron.get', 'cron.get']);
    await expect(service.toggleJob(job.id, false)).resolves.toMatchObject({ management: 'advanced' });
    await expect(service.runJob(job.id)).resolves.toEqual({ enqueued: true, runId: 'native-run' });
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      'cron.get', 'cron.get', 'cron.get', 'cron.update', 'cron.get', 'cron.run',
    ]);
  });

  test('does not treat a native plugin command placeholder as an editable agent prompt or grant a permission override', async () => {
    const nativeJob = {
      ...job, configRevision: 'native-revision',
      payloadSource: { kind: 'pluginCommand' as const, pluginId: 'workboard', command: 'scheduled-command' },
      payload: { kind: 'agentTurn' as const, message: '<native plugin command placeholder>' },
    };
    const request = vi.fn().mockResolvedValue(nativeJob);
    const service = new CronJobService({ getGatewayClient: () => ({ request }) as never, ensureGatewayReady: vi.fn() });

    const projected = await service.getJob(job.id);
    expect(projected).toMatchObject({
      management: 'advanced', advancedFeatures: ['plugin-command'], payload: { kind: 'agentTurn', message: '' },
    });
    expect(projected?.canSetExecutionPermission).toBeUndefined();
    await expect(service.updateJob(job.id, {
      executionPermission: { mode: 'full', expectedConfigRevision: 'native-revision' },
    })).rejects.toThrow('does not support this execution permission edit');
    expect(request.mock.calls.map(([method]) => method)).toEqual(['cron.get', 'cron.get']);
  });

  test('clears only requested payload overrides and preserves false and empty fallback lists', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'cron.get' || method === 'cron.update') return job;
      throw new Error(`Unexpected method: ${method}`);
    });
    const service = new CronJobService({ getGatewayClient: () => ({ request }) as never, ensureGatewayReady: vi.fn() });
    await service.updateJob(job.id, {
      permissionMode: 'read-only',
      payload: { kind: 'agentTurn', model: null, thinking: null, timeoutSeconds: null, fallbacks: [], lightContext: false },
    });
    expect(request).toHaveBeenLastCalledWith('cron.update', {
      id: job.id,
      patch: { payload: {
        kind: 'agentTurn', model: null, thinking: null, timeoutSeconds: null, fallbacks: [], lightContext: false,
        permissionMode: 'read-only', toolsAllow: [...SCHEDULED_TASK_READ_ONLY_TOOLS],
      } },
    });
    await service.updateJob(job.id, { payload: { kind: 'agentTurn', fallbacks: null } });
    expect(request).toHaveBeenLastCalledWith('cron.update', { id: job.id, patch: { payload: { kind: 'agentTurn', fallbacks: null } } });
    expect(mapGatewayJob(job)).toMatchObject({ management: 'editable', deleteAfterRun: false });
    expect(mapGatewayJob({ ...job, owner: { agentId: 'main' } }).management).toBe('advanced');
    await service.updateJob(job.id, { deleteAfterRun: true });
    expect(request).toHaveBeenLastCalledWith('cron.update', { id: job.id, patch: { deleteAfterRun: true } });
  });

  test('rejects malformed advanced inputs before creating a native task', async () => {
    const request = vi.fn().mockResolvedValue(job);
    const service = new CronJobService({ getGatewayClient: () => ({ request }) as never, ensureGatewayReady: vi.fn() });
    await expect(service.addJob({ ...input, payload: { ...input.payload, timeoutSeconds: -1 } })).rejects.toThrow(/timeout/);
    await expect(service.addJob({ ...input, schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'invalid/timezone' } })).rejects.toThrow(/timezone/);
    await expect(service.updateJob(job.id, { payload: { kind: 'agentTurn', lightContext: null } } as never)).rejects.toThrow(/light context/);
    expect(request).not.toHaveBeenCalled();
  });

  test('preserves execution status separately from completion, failure diagnostics, and actual model use', () => {
    const run = mapGatewayRun({
      jobId: job.id, runId: 'run-1', ts: 10, runAtMs: 5, status: 'ok', completionStatus: 'unknown',
      errorReason: 'timeout', model: 'actual', provider: 'internal', usage: { input_tokens: 0 },
      diagnostics: { entries: [{ ts: 8, source: 'delivery', severity: 'warn', message: 'Not confirmed', details: { token: 'discard' } }] },
    });
    expect(run).toMatchObject({ status: 'success', completionStatus: 'unknown', errorReason: 'timeout', model: 'actual', usage: { input_tokens: 0 } });
    expect(run.diagnostics?.entries[0]).toEqual({ ts: 8, source: 'delivery', severity: 'warn', message: 'Not confirmed' });
  });

  test('publishes complete native task snapshots when polling only observes an enabled/configuration change', async () => {
    const send = vi.fn();
    getAllWindowsMock.mockReturnValue([{ isDestroyed: () => false, webContents: { send } } as never]);
    let current = { ...job, enabled: true, configRevision: 'revision-1' };
    const request = vi.fn().mockImplementation(async (method: string) =>
      method === 'cron.get' ? current : { jobs: [current] },
    );
    const service = new CronJobService({ getGatewayClient: () => ({ request }) as never, ensureGatewayReady: vi.fn() });
    try {
      service.startPolling();
      await vi.waitFor(() => expect(send).toHaveBeenCalledWith(IpcChannel.Refresh));
      send.mockClear();
      current = { ...current, enabled: false, configRevision: 'revision-2' };
      await (service as unknown as { pollOnce: () => Promise<void> }).pollOnce();
      expect(send).toHaveBeenCalledWith(IpcChannel.StatusUpdate, expect.objectContaining({
        id: job.id, enabled: false, configRevision: 'revision-2',
      }));
      current = { ...current, state: {
        autoDisabled: { reason: 'account-unavailable', atMs: 20, consecutiveErrors: 5 },
      } };
      await service.reconcileGatewayChange({ jobId: job.id, action: 'finished', runId: 'run-1' });
      expect(send).toHaveBeenCalledWith(IpcChannel.StatusUpdate, expect.objectContaining({
        enabled: false, state: expect.objectContaining({
          autoDisabled: { reason: 'account-unavailable', atMs: 20, consecutiveErrors: 5 },
        }),
      }));
    } finally {
      service.stopPolling();
      getAllWindowsMock.mockReturnValue([]);
    }
  });
});
