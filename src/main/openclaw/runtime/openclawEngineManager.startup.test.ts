import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { StartupRoute } from '../../../shared/app/startup/routing';
import { EngineStartupOutcome, EngineStartupStage } from '../../../shared/openclaw/engineStartupProgress';
import { EnginePhase, type OpenClawEngineStatus } from '../../../shared/openclaw/engineStatus';
import { t } from '../../core/i18n';
import { AppInitialization } from '../../startup/initialization/appInitialization';
import { StartupEnginePreparation } from '../../startup/initialization/startupEnginePreparation';
import { GatewayConfigReloadMonitor } from './gatewayConfigReloadMonitor';
import { OpenClawEngineManager } from './openclawEngineManager';

const fakeChild = (pid: number) => Object.assign(new EventEmitter(), {
  pid, exitCode: null as number | null, signalCode: null,
});
type FakeChild = ReturnType<typeof fakeChild>;

function fixture() {
  // Test the cold-start completion boundary without preparing or launching a runtime.
  const manager = Object.create(OpenClawEngineManager.prototype) as OpenClawEngineManager;
  EventEmitter.call(manager);
  const internal = manager as unknown as {
    status: OpenClawEngineStatus;
    gatewayProcess: FakeChild | null;
    gatewayProcessGeneration: number;
    gatewayConfigReloadMonitor: GatewayConfigReloadMonitor;
    gatewayRestartWait: AbortController;
    coldStartingGateway?: { child: FakeChild; processGeneration: number };
    shutdownRequested: boolean;
    applicationShuttingDown: boolean;
    setStatus: (status: OpenClawEngineStatus) => void;
    observeGatewayProcessLine: (child: FakeChild, line: string) => void;
    attachGatewayExitHandlers: (child: FakeChild) => void;
    doStartGateway: () => Promise<OpenClawEngineStatus>;
    completeGatewayStart: (options: {
      child: FakeChild; processGeneration: number; lifecycleBeforeStart: number;
      port: number; version: string; startedAt: number; signal: AbortSignal; timeoutMs?: number;
    }) => Promise<OpenClawEngineStatus>;
  };
  const child = fakeChild(4101);
  const monitor = new GatewayConfigReloadMonitor();
  const controller = new AbortController();
  const health = vi.fn(async () => true);
  const stop = vi.fn(async (_target: FakeChild) => {});
  Object.assign(internal, {
    status: { phase: EnginePhase.Starting, version: 'fixture', canRetry: false },
    gatewayProcess: child, gatewayProcessGeneration: 7,
    gatewayConfigReloadMonitor: monitor, gatewayRestartWait: controller,
    coldStartingGateway: { child, processGeneration: 7 },
    expectedGatewayExits: new WeakSet(),
    gatewayShutdown: { observe: vi.fn() },
    gatewayRestartAttempt: 0, startGatewayPromise: null, restartGatewayPromise: null,
    shutdownRequested: false, applicationShuttingDown: false,
    isGatewayHealthy: health, stopGatewayProcess: stop,
  });
  const statuses: OpenClawEngineStatus[] = [];
  manager.on('status', status => statuses.push(status));
  const line = (target: FakeChild, value: string) => internal.observeGatewayProcessLine(target, value);
  const start = (timeoutMs?: number) => internal.completeGatewayStart({
    child, processGeneration: 7, lifecycleBeforeStart: monitor.getGatewayLifecycleGeneration(),
    port: 18789, version: 'fixture', startedAt: Date.now(), signal: controller.signal, timeoutMs,
  });
  return { manager, internal, child, monitor, controller, health, stop, statuses, line, start };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

test('HTTP health before native ready admits the final lifecycle only after permission verification', async () => {
  const f = fixture();
  const initialization = new AppInitialization('/unused', StartupRoute.Normal, vi.fn());
  await initialization.complete();
  const verify = Promise.withResolvers<void>();
  const refresh = vi.fn(async () => f.manager.getStatus());
  const preparation = new StartupEnginePreparation({
    initialization, manager: f.manager, isQuitting: () => false, prepare: refresh,
  });
  f.manager.on('status', status => preparation.observe(status));
  const pending = preparation.run(async () => {
    const status = await f.start();
    await verify.promise;
    return status;
  });

  await vi.advanceTimersByTimeAsync(0);
  expect(f.health).toHaveBeenCalledOnce();
  expect(f.manager.getStatus().phase).toBe(EnginePhase.Starting);
  expect(f.statuses).toEqual([]);
  expect(preparation.isReady()).toBe(false);

  f.line(f.child, '[gateway] ready');
  await vi.advanceTimersByTimeAsync(0);
  expect(f.manager.getStatus().phase).toBe(EnginePhase.Running);
  expect(f.manager.getGatewayLifecycleGeneration()).toBe(1);
  expect(preparation.isReady()).toBe(false);
  verify.resolve();

  await expect(pending).resolves.toMatchObject({ phase: EnginePhase.Running });
  expect(preparation.isReady()).toBe(true);
  expect(refresh).not.toHaveBeenCalled();
  expect(f.stop).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test('measures current-child startup stages and finishes after execution admission', async () => {
  const f = fixture();
  const initialization = new AppInitialization('/unused', StartupRoute.Normal, vi.fn());
  await initialization.complete();
  const verification = Promise.withResolvers<void>();
  const progress = f.manager.startupProgress;
  progress.bind(snapshot => initialization.setEngineStartupProgress(snapshot));
  const preparation = new StartupEnginePreparation({
    initialization, manager: f.manager, progress, isQuitting: () => false, prepare: vi.fn(),
  });
  f.manager.on('status', status => preparation.observe(status));
  const attempt = progress.startStage(EngineStartupStage.SyncingConfiguration);
  await vi.advanceTimersByTimeAsync(2400);
  progress.completeStep(attempt, EngineStartupStage.SyncingConfiguration);
  const pending = preparation.run(async () => {
    const status = await f.start();
    await verification.promise;
    return status;
  });
  const snapshot = () => initialization.getState().engineStartupProgress!;
  await vi.advanceTimersByTimeAsync(600);
  progress.advance(attempt, EngineStartupStage.BootstrappingGateway);
  const configStart = '[gateway] startup phase: config.auth starting total=1000.0ms';
  f.line(fakeChild(4102), configStart);
  f.line(f.child, `[unrelated] received ${configStart}`);
  expect(snapshot().steps.at(-1)?.stage).toBe(EngineStartupStage.BootstrappingGateway);

  await vi.advanceTimersByTimeAsync(1000);
  f.line(f.child, configStart);
  await vi.advanceTimersByTimeAsync(2200);
  const configFinishedAt = new Date(Date.now() - 100).toISOString();
  f.line(f.child, `${configFinishedAt} [gateway] startup phase: config.auth 2100.0ms total=3100.0ms`);
  f.line(f.child, '[gateway] starting HTTP server...');
  f.line(f.child, '[gateway] startup phase: plugins.runtime-post-bind starting total=3200.0ms');
  f.line(f.child, configStart);
  expect(snapshot().steps.at(-1)?.stage).toBe(EngineStartupStage.LoadingPlugins);

  f.line(f.child, '[gateway] ready');
  await vi.advanceTimersByTimeAsync(800);
  expect(snapshot().steps.at(-1)?.stage).toBe(EngineStartupStage.VerifyingPermissions);
  expect(snapshot().outcome).toBeUndefined();
  verification.resolve();
  await pending;

  expect(snapshot().outcome).toBe(EngineStartupOutcome.Ready);
  const durations = Object.fromEntries(snapshot().steps.map(step => [
    step.stage, step.finishedAt! - step.startedAt,
  ]));
  expect(durations).toMatchObject({
    [EngineStartupStage.SyncingConfiguration]: 2400,
    [EngineStartupStage.WaitingForConfiguration]: 600,
    [EngineStartupStage.BootstrappingGateway]: 1000,
    [EngineStartupStage.PreparingGatewayConfiguration]: 2100,
    [EngineStartupStage.VerifyingPermissions]: 800,
  });
});

test('backs off and stops relaunching after five crashes even when each attempt briefly reached Running', async () => {
  const f = fixture();
  let currentChild = f.child;
  f.internal.attachGatewayExitHandlers(currentChild);
  const first = f.start();
  f.line(currentChild, '[gateway] ready');
  await first;

  const launch = vi.fn(async () => {
    f.internal.setStatus({ phase: EnginePhase.Starting, version: 'fixture', canRetry: false });
    const generation = ++f.internal.gatewayProcessGeneration;
    currentChild = fakeChild(4100 + generation);
    f.internal.gatewayProcess = currentChild;
    f.internal.coldStartingGateway = { child: currentChild, processGeneration: generation };
    f.internal.attachGatewayExitHandlers(currentChild);
    const result = f.internal.completeGatewayStart({
      child: currentChild, processGeneration: generation,
      lifecycleBeforeStart: f.monitor.getGatewayLifecycleGeneration(),
      port: 18789, version: 'fixture', startedAt: Date.now(), signal: new AbortController().signal,
    });
    f.line(currentChild, '[gateway] ready');
    return result;
  });
  f.internal.doStartGateway = launch;
  const crash = () => {
    currentChild.exitCode = 1;
    currentChild.emit('exit', 1, null);
  };

  for (const [index, delay] of [3000, 5000, 10000, 20000, 30000].entries()) {
    crash();
    await expect(f.manager.startGateway()).resolves.toMatchObject({ phase: EnginePhase.Starting });
    expect(launch).toHaveBeenCalledTimes(index);
    const explicitJoin = index === 0 ? f.manager.startGateway({ userInitiated: true }) : undefined;
    await vi.advanceTimersByTimeAsync(delay);
    expect(f.manager.getStatus().phase).toBe(EnginePhase.Running);
    if (explicitJoin) await expect(explicitJoin).resolves.toMatchObject({ phase: EnginePhase.Running });
  }
  crash();
  await vi.advanceTimersByTimeAsync(60_000);
  await expect(f.manager.startGateway()).resolves.toMatchObject({ phase: EnginePhase.Error, canRetry: true });
  await expect(f.manager.restartGateway()).resolves.toMatchObject({ phase: EnginePhase.Error });
  expect(launch).toHaveBeenCalledTimes(5);
  expect(vi.getTimerCount()).toBe(0);

  await expect(f.manager.startGateway({ userInitiated: true })).resolves.toMatchObject({ phase: EnginePhase.Running });
  expect(launch).toHaveBeenCalledTimes(6);
});

test('an ordinary automatic launch exception settles the error after backoff', async () => {
  const f = fixture();
  f.internal.attachGatewayExitHandlers(f.child);
  f.internal.doStartGateway = vi.fn().mockRejectedValue(new Error('Launch failed before spawn'));
  f.child.exitCode = 1;
  f.child.emit('exit', 1, null);
  const diagnosticId = f.manager.getStatus().diagnosticId!;
  expect(f.manager.getStatus()).toMatchObject({ phase: EnginePhase.Starting, restarting: true });

  await vi.advanceTimersByTimeAsync(3000);
  expect(f.manager.getStatus()).toMatchObject({ phase: EnginePhase.Error, message: 'Launch failed before spawn' });
  expect(f.manager.getDiagnosticContext(diagnosticId)).toMatchObject({
    status: { phase: EnginePhase.Error, message: 'OpenClaw gateway exited unexpectedly (code=1).' },
  });
  expect(vi.getTimerCount()).toBe(0);
});

test('an older admission failure cannot finish a native restart in the same process', async () => {
  const f = fixture();
  const initialization = new AppInitialization('/unused', StartupRoute.Normal, vi.fn());
  await initialization.complete();
  const progress = f.manager.startupProgress;
  progress.bind(snapshot => initialization.setEngineStartupProgress(snapshot));
  const preparation = new StartupEnginePreparation({
    initialization, manager: f.manager, progress, isQuitting: () => false,
    prepare: async () => f.manager.getStatus(),
  });
  f.manager.on('status', status => preparation.observe(status));
  progress.startStage(EngineStartupStage.BootstrappingGateway);
  const verification = Promise.withResolvers<void>();
  const pending = preparation.run(async () => {
    const status = await f.start();
    await verification.promise;
    return status;
  });
  await vi.advanceTimersByTimeAsync(0);
  f.line(f.child, '[gateway] ready');
  await vi.advanceTimersByTimeAsync(0);
  const firstId = progress.activeId;

  f.line(f.child, '[gateway] received SIGUSR2; restarting');
  const restartId = progress.activeId;
  expect(restartId).not.toBe(firstId);
  verification.reject(new Error('Old verification disconnected'));
  await expect(pending).rejects.toThrow('Old verification disconnected');
  expect(initialization.getState().enginePreparationFailure).toBeUndefined();
  expect(progress.activeId).toBe(restartId);
  f.line(f.child, '[gateway] startup phase: config.auth starting total=1000.0ms');
  expect(progress.activeStage).toBe(EngineStartupStage.PreparingGatewayConfiguration);

  f.line(f.child, '[gateway] ready');
  await preparation.settle();
  expect(initialization.getState().engineStartupProgress).toMatchObject({
    attemptId: restartId, outcome: EngineStartupOutcome.Ready,
  });
});

test('native ready before HTTP health is retained without publishing Running early', async () => {
  const f = fixture();
  const health = Promise.withResolvers<boolean>();
  f.health.mockImplementationOnce(() => health.promise);
  const pending = f.start();

  f.line(f.child, '[gateway] ready');
  expect(f.manager.getStatus().phase).toBe(EnginePhase.Starting);
  health.resolve(true);

  await expect(pending).resolves.toMatchObject({ phase: EnginePhase.Running });
  expect(f.statuses.filter(status => status.phase === EnginePhase.Running)).toHaveLength(1);
  expect(f.stop).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test('an earlier ready marker cannot discharge a native restart still pending during cold startup', async () => {
  const f = fixture();
  const health = Promise.withResolvers<boolean>();
  f.health.mockImplementationOnce(() => health.promise);
  const pending = f.start();
  f.line(f.child, '[gateway] ready');
  f.line(f.child, '[gateway] received SIGUSR2; restarting');
  health.resolve(true);
  await vi.advanceTimersByTimeAsync(0);

  expect(f.manager.getStatus().phase).toBe(EnginePhase.Starting);
  f.line(f.child, '[gateway] ready');
  expect(f.manager.getStatus().phase).toBe(EnginePhase.Starting);

  await expect(pending).resolves.toMatchObject({ phase: EnginePhase.Running });
  expect(f.manager.getGatewayLifecycleGeneration()).toBe(2);
  expect(f.statuses.filter(status => status.phase === EnginePhase.Running)).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});

test('application shutdown cancels native ready waiting and rejects late Running publication', async () => {
  const f = fixture();
  const pending = f.start();
  await vi.advanceTimersByTimeAsync(0);

  f.manager.beginApplicationShutdown();

  await expect(pending).resolves.toMatchObject({ phase: EnginePhase.Starting });
  f.line(f.child, '[gateway] received SIGUSR2; restarting');
  f.line(f.child, '[gateway] ready');
  expect(f.statuses.some(status => status.phase === EnginePhase.Running)).toBe(false);
  expect(f.stop).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test('application shutdown waits for an admitted Gateway launch to finish writing', async () => {
  const { manager } = fixture();
  const preparing = Promise.withResolvers<OpenClawEngineStatus>();
  const stop = vi.spyOn(manager, 'stopGateway').mockResolvedValue(undefined);
  Object.assign(manager, { startGatewayPromise: preparing.promise });
  manager.beginApplicationShutdown();

  let settled = false;
  const stopping = manager.stopForApplicationShutdown().then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(0);
  expect(stop).toHaveBeenCalledOnce();
  expect(settled).toBe(false);

  preparing.resolve(manager.getStatus());
  await stopping;
  expect(settled).toBe(true);
});

test('start cancellation releases an in-flight HTTP probe before its late response', async () => {
  const f = fixture();
  const health = Promise.withResolvers<boolean>();
  f.health.mockImplementationOnce(() => health.promise);
  const pending = f.start();

  f.controller.abort();

  await expect(pending).resolves.toMatchObject({ phase: EnginePhase.Starting });
  f.line(f.child, '[gateway] ready');
  health.resolve(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.statuses.some(status => status.phase === EnginePhase.Running)).toBe(false);
  expect(f.stop).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test('foreign ready markers and an old child exit cannot activate or retire a successor', async () => {
  const f = fixture();
  const pending = f.start();
  await vi.advanceTimersByTimeAsync(0);
  const successor = fakeChild(4102);
  f.line(successor, '[gateway] ready');
  expect(f.manager.getGatewayLifecycleGeneration()).toBe(0);
  expect(f.manager.getStatus().phase).toBe(EnginePhase.Starting);

  f.internal.gatewayProcess = successor;
  f.internal.gatewayProcessGeneration++;
  const failure: OpenClawEngineStatus = {
    phase: EnginePhase.Error, version: 'fixture', canRetry: true, message: 'Successor startup failed',
  };
  f.internal.setStatus(failure);
  f.monitor.observeGatewayExit();
  f.child.exitCode = 1;
  f.child.emit('exit', 1, null);

  await expect(pending).resolves.toMatchObject(failure);
  expect(f.internal.gatewayProcess).toBe(successor);
  expect(f.stop).not.toHaveBeenCalled();
  expect(f.statuses.some(status => status.phase === EnginePhase.Running)).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test('health and native readiness share one cold-start deadline', async () => {
  const f = fixture();
  const health = Promise.withResolvers<boolean>();
  f.health.mockImplementationOnce(() => health.promise);
  const pending = f.start(1_000);
  await vi.advanceTimersByTimeAsync(400);
  health.resolve(true);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(599);
  expect(f.manager.getStatus().phase).toBe(EnginePhase.Starting);

  await vi.advanceTimersByTimeAsync(1);

  await expect(pending).resolves.toMatchObject({
    phase: EnginePhase.Error, message: t('gatewayStartupUnconfirmed'),
  });
  expect(f.stop).toHaveBeenCalledExactlyOnceWith(f.child);
  expect(f.statuses.some(status => status.phase === EnginePhase.Running)).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test('a native ready response preserves an existing failure from the same cold-start process', async () => {
  const f = fixture();
  const pending = f.start();
  await vi.advanceTimersByTimeAsync(0);
  const failure: OpenClawEngineStatus = {
    phase: EnginePhase.Error, version: 'fixture', canRetry: true, message: 'Gateway process error',
  };
  f.internal.setStatus(failure);

  f.line(f.child, '[gateway] received SIGUSR2; restarting');
  f.line(f.child, '[gateway] ready');

  await expect(pending).resolves.toMatchObject(failure);
  expect(f.stop).not.toHaveBeenCalled();
  expect(f.statuses.some(status => status.phase === EnginePhase.Running)).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
