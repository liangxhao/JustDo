import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  classifyGatewayConfigReloadPath,
  GATEWAY_RESTART_COMPLETION_TIMEOUT_MS,
  GatewayConfigReloadMonitor,
  parseGatewayConfigReloadPaths,
} from './gatewayConfigReloadMonitor';

describe('GatewayConfigReloadMonitor', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('parses changed paths from Gateway reload logs', () => {
    expect(
      parseGatewayConfigReloadPaths(
        '[reload] config change detected; evaluating reload (agents.entries, meta.lastTouchedVersion)',
      ),
    ).toEqual(['agents.entries', 'meta.lastTouchedVersion']);
  });

  it('correlates versioned native reload hints for overlapping config prefixes', () => {
    expect(classifyGatewayConfigReloadPath('mcp.apps.port')).toBe('restart');
    expect(classifyGatewayConfigReloadPath('mcp.servers.local')).toBe('hot');
    expect(classifyGatewayConfigReloadPath('models.providers.builtin_models')).toBe('hot');
    expect(classifyGatewayConfigReloadPath('plugins.load.paths')).toBe('hot');
    expect(classifyGatewayConfigReloadPath('plugins.installs.example.source')).toBe('hot');
    expect(classifyGatewayConfigReloadPath('tools.exec.mode')).toBe('hot');
    expect(classifyGatewayConfigReloadPath('plugins.entries.skill-workshop.config.autonomous.mode')).toBe('hot');
    expect(classifyGatewayConfigReloadPath('plugins.entries.ask-user.enabled')).toBe('hot');
    expect(classifyGatewayConfigReloadPath('acp.allowedAgents')).toBe('hot');
    expect(classifyGatewayConfigReloadPath('gateway.remote.url')).toBe('dynamic');
    expect(classifyGatewayConfigReloadPath('gateway.bind')).toBe('restart');
    expect(
      classifyGatewayConfigReloadPath('plugins.installs.ask-user.installedAt'),
    ).toBe('dynamic');
  });

  it('waits for native snapshot publication even for dynamically-read config', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const generation = monitor.getGeneration();
    expect(monitor.getSettledGeneration()).toBe(generation);

    monitor.observeLine(
      '[reload] config change detected; evaluating reload (meta.lastTouchedVersion)',
    );
    expect(monitor.getSettledGeneration()).toBeUndefined();

    const result = monitor.waitForReloadAfter(generation);
    const settled = vi.fn();
    void result.then(settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    monitor.observeLine('[reload] config change applied (dynamic reads: meta.lastTouchedVersion)');
    await expect(result).resolves.toBe(true);
    expect(monitor.getSettledGeneration()).toBe(generation + 1);
  });

  it.each([false, true])('verifies a source-only acknowledgement before settling the reload (strict=%s)', async strict => {
    const monitor = new GatewayConfigReloadMonitor();
    const verify = vi.fn(async () => true);
    const awaiting = monitor.waitForReloadAfter(monitor.getGeneration(), 1000, verify, strict);
    monitor.observeLine('[reload] config change detected; evaluating reload (tts.providers.tts-local-cli.command)');
    expect(verify).not.toHaveBeenCalled();

    monitor.observeLine('[reload] config source revision 2 accepted (file)');

    expect(monitor.getSettledGeneration()).toBeUndefined();
    await expect(awaiting).resolves.toBe(true);
    expect(monitor.getSettledGeneration()).toBe(1);
  });

  it.each([false, true])('requires exact verification even after a hot completion (proof=%s)', async applied => {
    const monitor = new GatewayConfigReloadMonitor();
    const generation = monitor.getGeneration();
    monitor.observeLine('[reload] config change detected; evaluating reload (models.providers.custom.models)');
    monitor.observeLine('[reload] config hot reload applied (models.providers.custom.models)');
    const verify = vi.fn(async () => applied);
    const awaiting = monitor.waitForReloadAfter(generation, 1000, verify, true);
    const settled = vi.fn();
    void awaiting.then(settled);

    await Promise.resolve();
    expect(verify).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();

    monitor.observeLine('[reload] config source revision 2 accepted (file)');
    await expect(awaiting).resolves.toBe(applied);
    expect(verify).toHaveBeenCalledOnce();
  });

  it('does not settle an accepted source with an unconfirmed native revision', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const verify = vi.fn(async () => false);
    const awaiting = monitor.waitForReloadAfter(monitor.getGeneration(), 10, verify);
    monitor.observeLine('[reload] config change detected; evaluating reload (tts.providers.tts-local-cli.command)');

    monitor.observeLine('[reload] config source revision 2 accepted (file)');
    await vi.advanceTimersByTimeAsync(10);

    expect(verify).toHaveBeenCalledOnce();
    await expect(awaiting).resolves.toBe(false);
  });

  it('discards source verification when the Gateway lifecycle changes', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    let resolveVerification!: (applied: boolean) => void;
    const verification = new Promise<boolean>(resolve => { resolveVerification = resolve; });
    const awaiting = monitor.waitForReloadAfter(monitor.getGeneration(), 10, () => verification);
    monitor.observeLine('[reload] config change detected; evaluating reload (tts.providers.tts-local-cli.command)');
    monitor.observeLine('[reload] config source revision 2 accepted (file)');

    monitor.observeGatewayExit();
    resolveVerification(true);
    await vi.advanceTimersByTimeAsync(10);

    await expect(awaiting).resolves.toBe(false);
  });

  it.each([
    'config reload failed: publication rejected',
    'config reload disabled (gateway.reload.mode=off)',
    'config reload skipped by writer intent (deferred)',
  ])('does not report dynamic configuration as applied after %s', async failure => {
    const monitor = new GatewayConfigReloadMonitor();
    const result = monitor.waitForReloadAfter(monitor.getGeneration());
    monitor.observeLine('[reload] config change detected; evaluating reload (meta.lastTouchedVersion)');
    monitor.observeLine(`[reload] ${failure}`);
    await expect(result).resolves.toBe(false);
  });

  it('does not let a dynamic completion settle an unrelated earlier hot reload', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const hot = monitor.waitForReloadAfter(monitor.getGeneration());
    monitor.observeLine('[reload] config change detected; evaluating reload (models.providers.local)');
    const dynamic = monitor.waitForReloadAfter(monitor.getGeneration());
    monitor.observeLine('[reload] config change detected; evaluating reload (meta.lastTouchedVersion)');
    monitor.observeLine('[reload] config change applied (dynamic reads: meta.lastTouchedVersion)');
    await expect(dynamic).resolves.toBe(true);
    monitor.observeLine('[reload] config reload failed: model publication failed');
    await expect(hot).resolves.toBe(false);
  });

  it('waits for unknown future fields instead of racing a possible restart', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const generation = monitor.getGeneration();
    monitor.observeLine(
      '[reload] config change detected; evaluating reload (futureRuntime.option)',
    );
    const result = monitor.waitForReloadAfter(generation);

    monitor.observeLine('[reload] config hot reload applied (futureRuntime.option)');

    await expect(result).resolves.toBe(true);
  });

  it('waits for hot reload completion', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const generation = monitor.getGeneration();
    monitor.observeLine(
      '[reload] config change detected; evaluating reload (models.providers.builtin_models)',
    );
    const result = monitor.waitForReloadAfter(generation);

    monitor.observeLine('[reload] config hot reload applied (models.providers.builtin_models)');

    await expect(result).resolves.toBe(true);
  });

  it('releases concurrent session waiters after the same reload completes', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const generation = monitor.getGeneration();
    const first = monitor.waitForReloadAfter(generation);
    const second = monitor.waitForReloadAfter(generation);

    monitor.observeLine(
      '[reload] config change detected; evaluating reload (agents.entries)',
    );
    monitor.observeLine('[reload] config hot reload applied (agents.entries)');

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  });

  it('allows a delayed sandbox reload to finish without triggering a competing restart', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const result = monitor.waitForReloadAfter(monitor.getGeneration(), 15_000);
    const settled = vi.fn();
    void result.then(settled);

    await vi.advanceTimersByTimeAsync(9_000);
    monitor.observeLine(
      '[reload] config change detected; evaluating reload (agents.defaults.sandbox.mode, plugins.entries.mxc.enabled)',
    );
    await vi.advanceTimersByTimeAsync(9_000);
    expect(settled).not.toHaveBeenCalled();
    monitor.observeLine(
      '[reload] config hot reload applied (agents.defaults.sandbox.mode, plugins.entries.mxc.enabled)',
    );

    await expect(result).resolves.toBe(true);
  });

  it('allows slow change detection before starting the default completion window', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const result = monitor.waitForReloadAfter(monitor.getGeneration());
    const settled = vi.fn();
    void result.then(settled);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(settled).not.toHaveBeenCalled();
    monitor.observeLine(
      '[reload] config change detected; evaluating reload (plugins.entries.mxc.enabled)',
    );
    await vi.advanceTimersByTimeAsync(20_000);
    expect(settled).not.toHaveBeenCalled();
    monitor.observeLine('[reload] config hot reload applied (plugins.entries.mxc.enabled)');

    await expect(result).resolves.toBe(true);
  });

  it('bounds an unfinished reload even when unrelated lifecycle events keep arriving', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const result = monitor.waitForReloadAfter(monitor.getGeneration(), 100);
    await vi.advanceTimersByTimeAsync(90);
    monitor.observeLine(
      '[reload] config change detected; evaluating reload (agents.defaults.sandbox.mode)',
    );
    await vi.advanceTimersByTimeAsync(90);
    monitor.observeLine('[gateway] ready');
    await vi.advanceTimersByTimeAsync(10);

    await expect(result).resolves.toBe(false);
  });

  it('reports a failed reload immediately during the completion window', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const result = monitor.waitForReloadAfter(monitor.getGeneration(), 100);
    await vi.advanceTimersByTimeAsync(90);
    monitor.observeLine(
      '[reload] config change detected; evaluating reload (agents.defaults.sandbox.mode)',
    );
    monitor.observeLine('[reload] config reload failed: sandbox unavailable');

    await expect(result).resolves.toBe(false);
  });

  it('matches same-path reload completion to the current Gateway after a restart', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const detected = '[reload] config change detected; evaluating reload (agents.entries)';
    monitor.observeLine(detected);
    monitor.observeLine('[gateway] ready');
    const generation = monitor.getGeneration();
    monitor.observeLine(detected);
    const current = monitor.waitForReloadAfter(generation);

    monitor.observeLine('[reload] config hot reload applied (agents.entries)');

    expect(monitor.getSettledGeneration()).toBe(generation + 1);
    await expect(current).resolves.toBe(true);
  });

  it('matches interleaved hot and restart completions to their own generations', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const beforeRestart = monitor.getGeneration();
    monitor.observeLine(
      '[reload] config change detected; evaluating reload (gateway.bind)',
    );
    const beforeHot = monitor.getGeneration();
    monitor.observeLine(
      '[reload] config change detected; evaluating reload (agents.entries)',
    );
    const restartResult = monitor.waitForReloadAfter(beforeRestart, 100);
    const hotResult = monitor.waitForReloadAfter(beforeHot, 100);

    monitor.observeLine('[reload] config hot reload applied (agents.entries)');
    await expect(hotResult).resolves.toBe(true);

    await vi.advanceTimersByTimeAsync(100);
    await expect(restartResult).resolves.toBe(false);
  });

  it('preserves an unassigned native restart without marking overlapping reloads applied', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const first = monitor.waitForReloadAfter(monitor.getGeneration(), 10);
    monitor.observeOversizedLine('[reload] config change detected; evaluating reload (agents.entries');
    const second = monitor.waitForReloadAfter(monitor.getGeneration(), 10);
    monitor.observeLine('[reload] config change detected; evaluating reload (models.providers.local)');
    monitor.observeOversizedLine('[reload] config change requires gateway restart (agents.entries');

    expect(monitor.hasUnattributedRestart()).toBe(true);
    const settled = vi.fn();
    void Promise.all([first, second]).then(settled);
    await vi.advanceTimersByTimeAsync(GATEWAY_RESTART_COMPLETION_TIMEOUT_MS - 1);
    expect(settled).not.toHaveBeenCalled();

    monitor.observeLine('[plugin] [gateway] ready');
    expect(monitor.hasUnattributedRestart()).toBe(true);
    expect(settled).not.toHaveBeenCalled();

    monitor.observeLine('2026-08-30T14:55:15.430+08:00 [gateway] ready');
    await expect(Promise.all([first, second])).resolves.toEqual([false, false]);
    expect(monitor.hasUnattributedRestart()).toBe(false);
  });

  it('holds native restart custody when its notice arrives before detection', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const verify = vi.fn(async () => true);
    const result = monitor.waitForReloadAfter(monitor.getGeneration(), 1000, verify, true);

    monitor.observeOversizedLine('[reload] config change requires gateway restart (gateway.bind');
    expect(monitor.hasUnattributedRestart()).toBe(true);
    expect(monitor.getGeneration()).toBe(0);
    expect(monitor.confirmGatewayReadyFromProbe(0)).toBe(false);
    monitor.observeOversizedLine('[reload] config change detected; evaluating reload (gateway.bind');
    monitor.observeLine('[reload] config source revision 1 accepted (file)');

    await expect(result).resolves.toBe(false);
    expect(verify).not.toHaveBeenCalled();
    expect(monitor.getSettledGeneration()).toBeUndefined();
  });

  it('releases an external oversized reload from matching after source acceptance without reporting it applied', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const initial = monitor.getGeneration();
    monitor.observeOversizedLine('[reload] config change detected; evaluating reload (agents.entries');
    expect(monitor.getSettledGeneration()).toBeUndefined();

    monitor.observeLine('[reload] config source revision 1 accepted (file)');
    expect(monitor.getSettledGeneration()).toBe(initial + 1);
    const verify = vi.fn(async () => false);
    await expect(monitor.waitForReloadAfter(initial, 1000, verify, true)).resolves.toBe(false);
    expect(verify).toHaveBeenCalledOnce();

    const next = monitor.waitForReloadAfter(monitor.getGeneration(), 1000);
    monitor.observeLine('[reload] config change detected; evaluating reload (models.providers.local)');
    monitor.observeLine('[reload] config hot reload applied (models.providers.local)');
    await expect(next).resolves.toBe(true);
  });

  it.each([
    '[reload] config source revision 1 accepted (write)',
    '[reload] config reload failed: sandbox unavailable',
  ])('retires unknown paths on native settlement: %s', async settlement => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const result = monitor.waitForReloadAfter(monitor.getGeneration(), 10);
    monitor.observeOversizedLine('[reload] config change detected; evaluating reload (agents.entries');
    monitor.observeLine(settlement);

    expect(monitor.getSettledGeneration()).toBe(monitor.getGeneration());
    await vi.advanceTimersByTimeAsync(10);
    await expect(result).resolves.toBe(false);
  });

  it.each(['ready', 'exit', 'rejection'])('retires an earlier restart claim after unattributed %s', async event => {
    const monitor = new GatewayConfigReloadMonitor();
    const initial = monitor.getGeneration();
    monitor.observeLine('[reload] config change detected; evaluating reload (gateway.bind)');
    monitor.observeLine('[reload] config change requires gateway restart (gateway.bind) — restarting now');
    monitor.observeOversizedLine('[reload] config change detected; evaluating reload (gateway.bind');
    monitor.observeOversizedLine('[reload] config change requires gateway restart (gateway.bind');
    if (event === 'exit') monitor.observeGatewayExit();
    else if (event === 'rejection') {
      monitor.observeLine('[reload] gateway restart recovery emission failed; reapply the config or restart the Gateway manually');
    }
    monitor.observeLine('[gateway] ready');

    expect(monitor.getSettledGeneration()).toBe(monitor.getGeneration());
    await expect(monitor.waitForReloadAfter(initial)).resolves.toBe(false);
  });

  it.each(['preparation', 'recovery emission'])('releases an unassigned restart after native %s is rejected', async failure => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const result = monitor.waitForReloadAfter(monitor.getGeneration(), 10);
    monitor.observeOversizedLine('[reload] config change detected; evaluating reload (agents.entries');
    monitor.observeLine('[reload] config change detected; evaluating reload (models.providers.local)');
    monitor.observeOversizedLine('[reload] config change requires gateway restart (agents.entries');

    const rejection = `gateway restart ${failure} failed; reapply the config or restart the Gateway manually`;
    monitor.observeLine('[reload] gateway restart preflight failed: error');
    monitor.observeLine(`[plugin] [reload] ${rejection}`);
    await vi.advanceTimersByTimeAsync(10);
    expect(monitor.hasUnattributedRestart()).toBe(true);

    monitor.observeLine(`[reload] ${rejection}`);
    await expect(result).resolves.toBe(false);
    expect(monitor.hasUnattributedRestart()).toBe(false);
    expect(monitor.getSettledGeneration()).toBe(monitor.getGeneration());
  });

  it('waits for verified source when a pending oversized change can overlap a complete notice', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const first = monitor.waitForReloadAfter(monitor.getGeneration(), 10);
    monitor.observeOversizedLine('[reload] config change detected; evaluating reload (agents.entries');
    const verify = vi.fn(async () => true);
    const second = monitor.waitForReloadAfter(monitor.getGeneration(), 10, verify);
    const settled = vi.fn();
    void second.then(settled);
    monitor.observeLine('[reload] config change detected; evaluating reload (models.providers.local)');
    monitor.observeLine('[reload] config hot reload applied (models.providers.local)');
    monitor.observeLine('[plugin] diagnostic: [reload] config change requires gateway restart (models.providers.local)');
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(monitor.hasUnattributedRestart()).toBe(false);

    monitor.observeLine('[reload] config source revision 2 accepted (file)');

    await expect(second).resolves.toBe(true);
    expect(verify).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10);
    await expect(first).resolves.toBe(false);
  });

  it('waits for Gateway ready after OpenClaw accepts a restart-required reload', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const generation = monitor.getGeneration();
    monitor.observeLine(
      '[reload] config change detected; evaluating reload (gateway.bind)',
    );
    monitor.observeLine(
      '[reload] config change requires gateway restart (gateway.bind) — restarting now',
    );
    expect(monitor.isGatewayRestartPending()).toBe(false);
    monitor.observeLine('[gateway] received SIGUSR1; restarting');
    expect(monitor.isGatewayRestartPending()).toBe(true);
    const result = monitor.waitForReloadAfter(generation);
    let settled = false;
    void result.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    monitor.observeLine('[gateway] ready');

    await expect(result).resolves.toBe(true);
    expect(monitor.isGatewayRestartPending()).toBe(false);
  });

  it('clears the in-process restart marker when the managed process exits', () => {
    const monitor = new GatewayConfigReloadMonitor();
    monitor.observeLine('[gateway] received SIGUSR1; restarting');
    expect(monitor.isGatewayRestartPending()).toBe(true);

    monitor.observeGatewayExit();

    expect(monitor.isGatewayRestartPending()).toBe(false);
  });

  it('tracks an explicit native restart without a preceding config change', () => {
    const monitor = new GatewayConfigReloadMonitor();

    monitor.observeLine('[gateway] received SIGUSR1; restarting');
    expect(monitor.isGatewayRestartPending()).toBe(true);

    monitor.observeLine('[gateway] ready');
    expect(monitor.isGatewayRestartPending()).toBe(false);
  });

  it.each([
    '[gateway] received SIGUSR1; restarting',
    '2026-10-25T22:35:57.133+08:00 [gateway] received SIGUSR2; restarting',
    '[gateway] restart mode: in-process restart (OPENCLAW_NO_RESPAWN)',
    '[gateway] restart mode: in-process restart',
  ])('recognizes the complete native restart marker: %s', line => {
    const monitor = new GatewayConfigReloadMonitor();

    monitor.observeLine(line);

    expect(monitor.isGatewayRestartPending()).toBe(true);
  });

  it.each([
    '[ws] event preview="[gateway] received SIGUSR2; restarting"',
    '[plugin] message: [gateway] restart mode: in-process restart',
    '[gateway] received SIGUSR2; restarting failed',
  ])('ignores restart text embedded in unrelated log content: %s', line => {
    const monitor = new GatewayConfigReloadMonitor();

    monitor.observeLine(line);

    expect(monitor.isGatewayRestartPending()).toBe(false);
  });

  it('cancels a ready waiter and releases its timer and abort subscription', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
    const result = monitor.waitForGatewayReadyAfter(
      monitor.getGatewayLifecycleGeneration(),
      600_000,
      controller.signal,
    );
    expect(vi.getTimerCount()).toBe(1);

    controller.abort();

    await expect(result).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
    const nextResult = monitor.waitForGatewayReadyAfter(
      monitor.getGatewayLifecycleGeneration(),
      100,
    );
    monitor.observeLine('[gateway] ready');
    await expect(nextResult).resolves.toBe(true);
    await expect(result).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not subscribe or accept cached ready for an already cancelled waiter', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const controller = new AbortController();
    const addListener = vi.spyOn(controller.signal, 'addEventListener');
    controller.abort();
    monitor.observeLine('[gateway] ready');

    await expect(monitor.waitForGatewayReadyAfter(0, 100, controller.signal)).resolves.toBe(false);

    expect(addListener).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['ready', 'exit', 'timeout'] as const)(
    'releases a cancellable waiter after %s',
    async outcome => {
      vi.useFakeTimers();
      const monitor = new GatewayConfigReloadMonitor();
      const controller = new AbortController();
      const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
      const result = monitor.waitForGatewayReadyAfter(0, 100, controller.signal);

      if (outcome === 'ready') monitor.observeLine('[gateway] ready');
      if (outcome === 'exit') monitor.observeGatewayExit();
      if (outcome === 'timeout') await vi.advanceTimersByTimeAsync(100);

      await expect(result).resolves.toBe(outcome === 'ready');
      expect(vi.getTimerCount()).toBe(0);
      expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
      controller.abort();
      await expect(result).resolves.toBe(outcome === 'ready');
    },
  );

  it('tracks Gateway ready independently from config reload records', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const generation = monitor.getGatewayLifecycleGeneration();
    const result = monitor.waitForGatewayReadyAfter(generation);

    monitor.observeLine('2026-08-30T14:55:15.430+08:00 [gateway] ready');

    await expect(result).resolves.toBe(true);
    expect(monitor.getGatewayLifecycleGeneration()).toBeGreaterThan(generation);
  });

  it('ignores Gateway ready text embedded in unrelated log content', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const result = monitor.waitForGatewayReadyAfter(
      monitor.getGatewayLifecycleGeneration(),
      100,
    );

    monitor.observeLine('[ws] event preview="[gateway] ready"');
    await vi.advanceTimersByTimeAsync(100);

    await expect(result).resolves.toBe(false);
  });

  it('fails a Gateway ready waiter immediately when the managed process exits', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const generation = monitor.getGatewayLifecycleGeneration();
    const result = monitor.waitForGatewayReadyAfter(generation);

    monitor.observeGatewayExit();

    await expect(result).resolves.toBe(false);
  });

  it('uses the latest lifecycle event when ready and exit occur before waiting', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const beforeExit = monitor.getGatewayLifecycleGeneration();
    monitor.observeLine('[gateway] ready');
    monitor.observeGatewayExit();

    await expect(monitor.waitForGatewayReadyAfter(beforeExit)).resolves.toBe(false);

    const beforeReady = monitor.getGatewayLifecycleGeneration();
    monitor.observeGatewayExit();
    monitor.observeLine('[gateway] ready');

    await expect(monitor.waitForGatewayReadyAfter(beforeReady)).resolves.toBe(true);
  });

  it('times out while waiting for a new Gateway ready lifecycle', async () => {
    vi.useFakeTimers();
    const monitor = new GatewayConfigReloadMonitor();
    const result = monitor.waitForGatewayReadyAfter(
      monitor.getGatewayLifecycleGeneration(),
      100,
    );

    await vi.advanceTimersByTimeAsync(100);

    await expect(result).resolves.toBe(false);
  });

  it('falls back when hot-only mode ignores a restart-required change', async () => {
    const monitor = new GatewayConfigReloadMonitor();
    const generation = monitor.getGeneration();
    monitor.observeLine(
      '[reload] config change detected; evaluating reload (gateway.bind)',
    );
    const result = monitor.waitForReloadAfter(generation);
    monitor.observeLine(
      '[reload] config reload requires gateway restart; hot mode ignoring (gateway.bind)',
    );

    await expect(result).resolves.toBe(false);
  });

  it('reports reload failures and timeouts', async () => {
    const failedMonitor = new GatewayConfigReloadMonitor();
    const failedGeneration = failedMonitor.getGeneration();
    failedMonitor.observeLine(
      '[reload] config change detected; evaluating reload (mcp.servers.local)',
    );
    const failedResult = failedMonitor.waitForReloadAfter(failedGeneration);
    failedMonitor.observeLine('[reload] config reload failed: invalid MCP server');
    await expect(failedResult).resolves.toBe(false);

    vi.useFakeTimers();
    const timedOutMonitor = new GatewayConfigReloadMonitor();
    const timedOutResult = timedOutMonitor.waitForReloadAfter(
      timedOutMonitor.getGeneration(),
      100,
    );
    await vi.advanceTimersByTimeAsync(100);
    await expect(timedOutResult).resolves.toBe(false);
  });
});
