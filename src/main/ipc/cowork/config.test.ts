import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const temporaryDirectories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const directory of temporaryDirectories.splice(0)) {
    const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(directory));
    if (
      !relative ||
      path.isAbsolute(relative) ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`)
    ) {
      throw new Error('Refusing to remove a workspace fixture outside the temporary directory.');
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const createWorkspaceFixture = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-switch-'));
  temporaryDirectories.push(directory);
  const marker = path.join(directory, 'openclaw-workspace-state.json');
  fs.writeFileSync(marker, '{"version":1,"setupCompletedAt":"legacy"}');
  return { directory, marker };
};

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

import {
  type AgentRuntimeSettings,
  AgentRuntimeSettingsIpc,
  createDefaultAgentRuntimeSettings,
} from '../../../shared/agents/agentRuntimeSettings';
import {
  createDefaultExternalAgentSettings,
  ExternalAgentIpc,
  type ExternalAgentSettings,
} from '../../../shared/integrations/externalAgents';
import type { CoworkConfig, CoworkStore } from '../../data/coworkStore';
import { readPublishedRetryBudget } from '../../openclaw/config/retryBudgetPublication';
import { registerCoworkConfigHandlers, waitForCoworkConfigUpdates } from './config';

const baseConfig: CoworkConfig = {
  workingDirectory: 'E:/workspace/project',
  executionMode: 'local',
  sandboxNetworkEnabled: false,
  agentEngine: 'openclaw',
  permissionMode: 'full',
  maxGoalContinuationTurns: 25,
  maxRetainedDisplayTabs: 30,
};

describe('cowork config IPC', () => {
  const syncOpenClawConfig = vi.fn();
  const updateWorkingDirectory = vi.fn();
  const handleEngineConfigChanged = vi.fn();
  const setConfig = vi.fn();
  const setAgentRuntimeSettings = vi.fn();
  const setExternalAgentSettings = vi.fn();
  const ensureEngineRunning = vi.fn();
  const getEngineStatus = vi.fn();
  const requestGateway = vi.fn();
  const getWindowsSandboxStatus = vi.fn();
  let currentConfig: CoworkConfig;
  let currentAgentRuntimeSettings: AgentRuntimeSettings;
  let currentExternalAgentSettings: ExternalAgentSettings;
  let store: CoworkStore;

  beforeEach(() => {
    handlers.clear();
    syncOpenClawConfig.mockReset();
    syncOpenClawConfig.mockResolvedValue({ success: true, changed: true });
    updateWorkingDirectory.mockReset();
    updateWorkingDirectory.mockImplementation(async (_cwd: string, savePreference: () => void) => {
      savePreference();
      return true;
    });
    handleEngineConfigChanged.mockReset();
    setConfig.mockReset();
    setAgentRuntimeSettings.mockReset();
    setExternalAgentSettings.mockReset();
    ensureEngineRunning.mockReset();
    ensureEngineRunning.mockResolvedValue({ phase: 'running' });
    getEngineStatus.mockReset();
    getEngineStatus.mockReturnValue({ phase: 'running' });
    requestGateway.mockReset();
    getWindowsSandboxStatus.mockReset();
    getWindowsSandboxStatus.mockResolvedValue({ ready: true });
    currentConfig = { ...baseConfig };
    currentAgentRuntimeSettings = createDefaultAgentRuntimeSettings();
    currentExternalAgentSettings = createDefaultExternalAgentSettings();
    setConfig.mockImplementation((update: Partial<CoworkConfig>) => {
      currentConfig = {
        ...currentConfig,
        ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined)),
      };
    });
    setAgentRuntimeSettings.mockImplementation((settings: AgentRuntimeSettings) => {
      currentAgentRuntimeSettings = settings;
    });
    setExternalAgentSettings.mockImplementation((settings: ExternalAgentSettings) => {
      currentExternalAgentSettings = settings;
    });
    store = {
      getConfig: () => currentConfig,
      setConfig,
      getAgentRuntimeSettings: () => currentAgentRuntimeSettings,
      setAgentRuntimeSettings,
      getExternalAgentSettings: () => currentExternalAgentSettings,
      setExternalAgentSettings,
    } as unknown as CoworkStore;
    registerCoworkConfigHandlers({
      getCoworkStore: () => store,
      getCoworkEngineRouter: () => ({ handleEngineConfigChanged }) as never,
      getEngineManager: () => ({ getStatus: getEngineStatus }) as never,
      syncOpenClawConfig,
      updateWorkingDirectory,
      ensureEngineRunning,
      requestGateway,
      getWindowsSandboxService: () => ({ getStatus: getWindowsSandboxStatus }) as never,
      engineNotReadyCode: 'ENGINE_NOT_READY',
    });
  });

  it('persists assistant switching without changing Gateway configuration', async () => {
    await expect(
      handlers.get('cowork:config:set')?.({}, { allowMainAgentSwitch: true }),
    ).resolves.toMatchObject({ success: true });
    expect(currentConfig.allowMainAgentSwitch).toBe(true);
    await expect(
      handlers.get('cowork:config:set')?.({}, { allowMainAgentSwitch: false }),
    ).resolves.toMatchObject({ success: true });
    expect(currentConfig.allowMainAgentSwitch).toBe(false);
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });
  it('rejects non-boolean assistant switching settings', async () => {
    await expect(
      handlers.get('cowork:config:set')?.({}, { allowMainAgentSwitch: 'true' }),
    ).resolves.toMatchObject({ success: false });
    expect(setConfig).not.toHaveBeenCalled();
  });

  it('rejects an invalid permission mode instead of silently succeeding', async () => {
    const result = await handlers.get('cowork:config:set')?.({}, { permissionMode: 'unsafe' });

    expect(result).toEqual({ success: false, error: 'Invalid permission mode.' });
    expect(setConfig).not.toHaveBeenCalled();
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('persists a permission change as the default for new sessions without reloading Gateway', async () => {
    const result = await handlers.get('cowork:config:set')?.({}, { permissionMode: 'ask' });

    expect(result).toEqual({ success: true, config: currentConfig });
    expect(setConfig).toHaveBeenCalledWith({
      workingDirectory: undefined,
      executionMode: undefined,
      agentEngine: undefined,
      permissionMode: 'ask',
    });
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('normalizes and persists the retained display tab limit without reloading Gateway', async () => {
    const result = await handlers.get('cowork:config:set')?.({}, { maxRetainedDisplayTabs: 999 });

    expect(result).toMatchObject({ success: true });
    expect(setConfig).toHaveBeenCalledWith(
      expect.objectContaining({ maxRetainedDisplayTabs: 200 }),
    );
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('serializes rapid default permission changes in request order', async () => {
    const handler = handlers.get('cowork:config:set');

    const first = handler?.({}, { permissionMode: 'ask' });
    const second = handler?.({}, { permissionMode: 'auto' });
    await expect(first).resolves.toMatchObject({ success: true });
    await expect(second).resolves.toMatchObject({ success: true });
    await waitForCoworkConfigUpdates();
    expect(setConfig).toHaveBeenCalledTimes(2);
    expect(setConfig).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ permissionMode: 'auto' }),
    );
    expect(currentConfig.permissionMode).toBe('auto');
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('does not couple a pure permission preference change to config sync', async () => {
    currentConfig = { ...baseConfig, permissionMode: 'ask' };

    const result = await handlers.get('cowork:config:set')?.({}, { permissionMode: 'auto' });

    expect(result).toMatchObject({ success: true });
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('uses the directory-only publication for a directory selection', async () => {
    const result = await handlers.get('cowork:config:set')?.(
      {},
      { workingDirectory: 'E:/workspace/other-project' },
    );

    expect(result).toEqual({ success: true, config: currentConfig });
    expect(updateWorkingDirectory).toHaveBeenCalledWith('E:/workspace/other-project', expect.any(Function));
    expect(currentConfig.workingDirectory).toBe('E:/workspace/other-project');
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('removes the selected project legacy setup file before synchronizing the new directory', async () => {
    const previous = createWorkspaceFixture();
    const selected = createWorkspaceFixture();
    currentConfig = { ...baseConfig, workingDirectory: previous.directory };
    const removeMarker = Promise.withResolvers<void>();
    const unlink = fs.promises.unlink.bind(fs.promises);
    const pendingUnlink = vi.spyOn(fs.promises, 'unlink').mockImplementationOnce(async file => {
      await removeMarker.promise;
      await unlink(file);
    });
    updateWorkingDirectory.mockImplementation(async (_cwd: string, savePreference: () => void) => {
      expect(fs.existsSync(selected.marker)).toBe(false);
      expect(currentConfig.workingDirectory).toBe(previous.directory);
      savePreference();
      return true;
    });

    const update = handlers.get('cowork:config:set')?.(
      {},
      { workingDirectory: selected.directory },
    );

    try {
      await vi.waitFor(() => expect(pendingUnlink).toHaveBeenCalledWith(selected.marker));
      expect(currentConfig.workingDirectory).toBe(previous.directory);
      expect(updateWorkingDirectory).not.toHaveBeenCalled();
    } finally {
      removeMarker.resolve();
    }
    await expect(update).resolves.toMatchObject({ success: true });
    expect(fs.existsSync(previous.marker)).toBe(true);
    expect(updateWorkingDirectory).toHaveBeenCalledOnce();
  });

  it('keeps the previous directory and avoids Gateway changes when legacy cleanup is denied', async () => {
    const selected = createWorkspaceFixture();
    const previous = { ...currentConfig };
    vi.spyOn(fs.promises, 'unlink').mockRejectedValue(
      Object.assign(new Error('permission denied'), { code: 'EACCES' }),
    );

    const result = await handlers.get('cowork:config:set')?.(
      {},
      { workingDirectory: selected.directory },
    );

    expect(result).toMatchObject({
      success: false,
      error: expect.stringContaining(selected.marker),
    });
    expect(currentConfig).toEqual(previous);
    expect(setConfig).not.toHaveBeenCalled();
    expect(fs.existsSync(selected.marker)).toBe(true);
    expect(updateWorkingDirectory).not.toHaveBeenCalled();
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
    expect(handleEngineConfigChanged).not.toHaveBeenCalled();
  });

  it(
    'keeps the saved directory without publishing another configuration when native application fails',
    async () => {
      const selected = createWorkspaceFixture();
      updateWorkingDirectory.mockResolvedValueOnce(false);

      await expect(
        handlers.get('cowork:config:set')?.({}, { workingDirectory: selected.directory }),
      ).resolves.toMatchObject({
        success: false,
        code: 'ENGINE_NOT_READY',
      });

      expect(currentConfig.workingDirectory).toBe(baseConfig.workingDirectory);
      expect(setConfig).not.toHaveBeenCalled();
      expect(syncOpenClawConfig).not.toHaveBeenCalled();
    },
  );

  it('cleans the effective default directory when the stored directory is reset', async () => {
    const selected = createWorkspaceFixture();
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('JUSTDO_DEV_WORKSPACE_DIR', selected.directory);
    setConfig.mockImplementationOnce((update: Partial<CoworkConfig>) => {
      currentConfig = { ...currentConfig, ...update, workingDirectory: selected.directory };
    });

    const result = await handlers.get('cowork:config:set')?.({}, { workingDirectory: '' });

    expect(result).toMatchObject({ success: true, config: { workingDirectory: selected.directory } });
    expect(currentConfig.workingDirectory).toBe(selected.directory);
    expect(fs.existsSync(selected.marker)).toBe(false);
    expect(updateWorkingDirectory).toHaveBeenCalledWith(selected.directory, expect.any(Function));
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('does not add cleanup to unchanged directory saves or external Agent enablement', async () => {
    const selected = createWorkspaceFixture();
    currentConfig = { ...baseConfig, workingDirectory: selected.directory };

    await expect(
      handlers.get('cowork:config:set')?.({}, { workingDirectory: selected.directory }),
    ).resolves.toMatchObject({ success: true });
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
    const settings = createDefaultExternalAgentSettings();
    settings.agents.claude.enabled = true;
    await expect(
      handlers.get(ExternalAgentIpc.SET_SETTINGS)?.({}, settings),
    ).resolves.toMatchObject({ success: true });

    expect(fs.existsSync(selected.marker)).toBe(true);
  });

  it('uses the full configuration path when the directory and execution mode change together', async () => {
    currentConfig = { ...baseConfig, permissionMode: 'ask' };

    const result = await handlers.get('cowork:config:set')?.(
      {},
      { workingDirectory: 'E:/workspace/other-project', permissionMode: 'auto', executionMode: 'sandbox' },
    );

    expect(result).toMatchObject({ success: true });
    expect(syncOpenClawConfig).toHaveBeenCalledWith({ reason: 'cowork-config-change' });
  });

  it('rejects sandbox mode while the native backend is not ready', async () => {
    getWindowsSandboxStatus.mockResolvedValue({
      ready: false,
      code: 'check_failed',
      supported: true,
      helperAvailable: true,
      initialized: false,
    });

    const result = await handlers.get('cowork:config:set')?.({}, { executionMode: 'sandbox' });

    expect(result).toMatchObject({ success: false, sandboxStatus: { code: 'check_failed' } });
    expect(setConfig).not.toHaveBeenCalled();
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('rejects the retired automatic execution mode', async () => {
    const result = await handlers.get('cowork:config:set')?.({}, { executionMode: 'auto' });

    expect(result).toEqual({ success: false, error: 'Invalid execution mode.' });
    expect(setConfig).not.toHaveBeenCalled();
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('persists explicit sandbox network access and synchronizes OpenClaw', async () => {
    const result = await handlers.get('cowork:config:set')?.({}, { sandboxNetworkEnabled: true });

    expect(result).toMatchObject({ success: true });
    expect(setConfig).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxNetworkEnabled: true }),
    );
    expect(syncOpenClawConfig).toHaveBeenCalledWith({ reason: 'cowork-config-change' });
  });

  it('rejects an invalid sandbox network preference', async () => {
    const result = await handlers.get('cowork:config:set')?.({}, { sandboxNetworkEnabled: 'yes' });

    expect(result).toEqual({ success: false, error: 'Invalid sandbox network setting.' });
    expect(setConfig).not.toHaveBeenCalled();
  });

  it('returns the persisted Agent runtime settings', async () => {
    const result = await handlers.get(AgentRuntimeSettingsIpc.Get)?.({});

    expect(result).toEqual({ success: true, settings: currentAgentRuntimeSettings });
  });

  it('validates and synchronizes Agent runtime settings', async () => {
    const next = createDefaultAgentRuntimeSettings();
    next.subagents.maxConcurrent = 6;
    next.subagents.delegationMode = 'prefer';

    const result = await handlers.get(AgentRuntimeSettingsIpc.Set)?.({}, next);

    expect(result).toMatchObject({ success: true, changed: true, settings: next });
    expect(setAgentRuntimeSettings).toHaveBeenCalledWith(next);
    expect(syncOpenClawConfig).toHaveBeenCalledWith({
      reason: 'agent-runtime-settings-change',
    });
  });

  it('publishes a retry count change for both the host and the native finalizer', async () => {
    const next = createDefaultAgentRuntimeSettings();
    next.automaticErrorRetry.maxContinuations = 0;

    const result = await handlers.get(AgentRuntimeSettingsIpc.Set)?.({}, next);

    expect(result).toMatchObject({ success: true, changed: true, settings: next });
    expect(currentAgentRuntimeSettings.automaticErrorRetry.maxContinuations).toBe(0);
    expect(readPublishedRetryBudget(store)).toBe(0);
    expect(setAgentRuntimeSettings).toHaveBeenCalledOnce();
    expect(syncOpenClawConfig).toHaveBeenCalledExactlyOnceWith({ reason: 'agent-runtime-settings-change' });
    expect(ensureEngineRunning).not.toHaveBeenCalled();
  });

  it('still synchronizes when a retry preference and a native setting change together', async () => {
    const next = createDefaultAgentRuntimeSettings();
    next.automaticErrorRetry.maxContinuations = 3;
    next.agent.thinking = 'high';

    const result = await handlers.get(AgentRuntimeSettingsIpc.Set)?.({}, next);

    expect(result).toMatchObject({ success: true, changed: true, settings: next });
    expect(syncOpenClawConfig).toHaveBeenCalledOnce();
  });

  it('returns the storage failure and keeps the previous retry preference', async () => {
    const previous = currentAgentRuntimeSettings;
    const next = createDefaultAgentRuntimeSettings();
    next.automaticErrorRetry.maxContinuations = 2;
    setAgentRuntimeSettings.mockImplementationOnce(() => {
      throw new Error('write failed');
    });

    const result = await handlers.get(AgentRuntimeSettingsIpc.Set)?.({}, next);

    expect(result).toEqual({ success: false, error: 'write failed' });
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
    expect(currentAgentRuntimeSettings).toEqual(previous);
  });

  it('rejects an invalid retry budget before persistence or native synchronization', async () => {
    const next = createDefaultAgentRuntimeSettings();
    next.automaticErrorRetry.maxContinuations = 51;

    const result = await handlers.get(AgentRuntimeSettingsIpc.Set)?.({}, next);

    expect(result).toMatchObject({ success: false });
    expect(setAgentRuntimeSettings).not.toHaveBeenCalled();
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('rejects invalid Agent runtime settings before persistence', async () => {
    const invalid = createDefaultAgentRuntimeSettings();
    invalid.subagents.maxConcurrent = 0;

    const result = await handlers.get(AgentRuntimeSettingsIpc.Set)?.({}, invalid);

    expect(result).toMatchObject({ success: false });
    expect(setAgentRuntimeSettings).not.toHaveBeenCalled();
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('rejects an unsupported session visibility before persistence', async () => {
    const invalid = createDefaultAgentRuntimeSettings();
    invalid.sessions.visibility = 'siblings' as never;

    const result = await handlers.get(AgentRuntimeSettingsIpc.Set)?.({}, invalid);

    expect(result).toMatchObject({ success: false });
    expect(setAgentRuntimeSettings).not.toHaveBeenCalled();
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('restores the saved retry count when native configuration cannot be applied', async () => {
    const previous = currentAgentRuntimeSettings;
    const next = createDefaultAgentRuntimeSettings();
    next.automaticErrorRetry.maxContinuations = 0;
    const publishStarted = Promise.withResolvers<void>();
    const publication = Promise.withResolvers<{ success: boolean; changed: boolean; error: string }>();
    syncOpenClawConfig.mockImplementationOnce(() => {
      publishStarted.resolve();
      return publication.promise;
    }).mockResolvedValueOnce({ success: true, changed: true });

    const saving = handlers.get(AgentRuntimeSettingsIpc.Set)?.({}, next);
    await publishStarted.promise;
    try {
      expect(currentAgentRuntimeSettings.automaticErrorRetry.maxContinuations).toBe(0);
      expect(readPublishedRetryBudget(store)).toBe(previous.automaticErrorRetry.maxContinuations);
    } finally {
      publication.resolve({ success: false, changed: true, error: 'reload failed' });
    }
    const result = await saving;

    expect(result).toMatchObject({
      success: false,
      error: expect.stringContaining('rolled back'),
    });
    expect(setAgentRuntimeSettings).toHaveBeenNthCalledWith(1, next);
    expect(setAgentRuntimeSettings).toHaveBeenNthCalledWith(2, previous);
    expect(currentAgentRuntimeSettings).toEqual(previous);
    expect(readPublishedRetryBudget(store)).toBe(previous.automaticErrorRetry.maxContinuations);
    expect(syncOpenClawConfig).toHaveBeenNthCalledWith(2, {
      reason: 'agent-runtime-settings-change-rollback',
    });
  });

  it('returns and synchronizes external Agent settings', async () => {
    await expect(handlers.get(ExternalAgentIpc.GET_SETTINGS)?.({})).resolves.toEqual({
      success: true,
      settings: currentExternalAgentSettings,
    });

    const next = createDefaultExternalAgentSettings();
    next.agents.claude.enabled = true;
    const result = await handlers.get(ExternalAgentIpc.SET_SETTINGS)?.({}, next);

    expect(result).toMatchObject({ success: true, changed: true, settings: next });
    expect(setExternalAgentSettings).toHaveBeenCalledWith(next);
    expect(syncOpenClawConfig).toHaveBeenCalledWith({
      reason: 'external-agent-settings-change',
    });
  });

  it('tests a catalog Agent without restarting or synchronizing a running engine', async () => {
    requestGateway.mockResolvedValue({ ok: true, message: 'ACP runtime is available.' });

    const result = await handlers.get(ExternalAgentIpc.TEST)?.({}, 'hermes');

    expect(ensureEngineRunning).not.toHaveBeenCalled();
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
    expect(requestGateway).toHaveBeenCalledWith('acpx.agent.doctor', { agentId: 'hermes' });
    expect(result).toEqual({
      success: true,
      ready: true,
      message: 'ACP runtime is available.',
    });
  });

  it('rejects an Agent test outside the build-time catalog', async () => {
    const result = await handlers.get(ExternalAgentIpc.TEST)?.({}, 'custom-command');

    expect(result).toEqual({ success: false, error: 'Unsupported external agent.' });
    expect(ensureEngineRunning).not.toHaveBeenCalled();
    expect(requestGateway).not.toHaveBeenCalled();
  });

  it('does not probe an Agent before the Gateway is ready', async () => {
    getEngineStatus.mockReturnValue({ phase: 'ready' });
    ensureEngineRunning.mockResolvedValue({ phase: 'error', message: 'Gateway failed to start.' });

    const result = await handlers.get(ExternalAgentIpc.TEST)?.({}, 'codex');

    expect(result).toEqual({ success: false, error: 'Gateway failed to start.' });
    expect(ensureEngineRunning).toHaveBeenCalledOnce();
    expect(requestGateway).not.toHaveBeenCalled();
  });

  it('rolls external Agent settings back when config synchronization fails', async () => {
    const previous = currentExternalAgentSettings;
    const next = createDefaultExternalAgentSettings();
    next.permissionMode = 'full-access';
    syncOpenClawConfig
      .mockResolvedValueOnce({ success: false, changed: true, error: 'reload failed' })
      .mockResolvedValueOnce({ success: true, changed: true });

    const result = await handlers.get(ExternalAgentIpc.SET_SETTINGS)?.({}, next);

    expect(result).toMatchObject({ success: false, error: expect.stringContaining('rolled back') });
    expect(setExternalAgentSettings).toHaveBeenNthCalledWith(1, next);
    expect(setExternalAgentSettings).toHaveBeenNthCalledWith(2, previous);
    expect(currentExternalAgentSettings).toEqual(previous);
  });

  it('returns a controlled failure when external Agent settings cannot be persisted', async () => {
    const next = createDefaultExternalAgentSettings();
    next.agents.claude.enabled = true;
    setExternalAgentSettings.mockImplementationOnce(() => {
      throw new Error('database unavailable');
    });

    const result = await handlers.get(ExternalAgentIpc.SET_SETTINGS)?.({}, next);

    expect(result).toEqual({ success: false, error: 'database unavailable' });
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  it('reports an unconfirmed external Agent rollback without rejecting IPC', async () => {
    const next = createDefaultExternalAgentSettings();
    next.agents.claude.enabled = true;
    setExternalAgentSettings
      .mockImplementationOnce((settings: ExternalAgentSettings) => {
        currentExternalAgentSettings = settings;
      })
      .mockImplementationOnce(() => {
        throw new Error('rollback database unavailable');
      });
    syncOpenClawConfig.mockRejectedValueOnce(new Error('gateway unavailable'));

    const result = await handlers.get(ExternalAgentIpc.SET_SETTINGS)?.({}, next);

    expect(result).toMatchObject({
      success: false,
      error: expect.stringContaining('rollback could not be confirmed'),
    });
    expect(currentExternalAgentSettings).toEqual(next);
  });
});
