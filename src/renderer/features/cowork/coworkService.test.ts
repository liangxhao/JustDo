import { SessionCopyErrorCode } from '@shared/cowork/sessionCopy';
import { SessionRunBeginErrorCode } from '@shared/cowork/sessionRun';
import { ExternalSessionSource, ExternalSessionStatus } from '@shared/integrations/externalSession';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { coworkService } from '@/features/cowork/coworkService';
import {
  clearCurrentSession,
  clearPendingInteractions,
  deleteSession,
  dequeuePendingInteraction,
  enqueuePendingInteraction,
  setConfig as setCoworkConfig,
  setCurrentSession,
  setPlanMode,
  setSessionListStatus,
  setSessionRuntimeActivity,
  setSessionRuntimeSnapshot,
  setSessions,
} from '@/features/cowork/coworkSlice';
import type { CoworkSession } from '@/features/cowork/coworkTypes';
import { i18nService } from '@/services/i18n';
import { store } from '@/store';

describe('cowork interaction responses', () => {
  afterEach(() => {
    store.dispatch(clearPendingInteractions());
    store.dispatch(deleteSession('session-plan'));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test.each([
    ['an unsuccessful response', vi.fn().mockResolvedValue({ success: false, error: 'offline' })],
    ['a rejected IPC request', vi.fn().mockRejectedValue(new Error('transport closed'))],
  ])('keeps a pending interaction retryable after %s', async (_name, respondToInteraction) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('window', { electron: { cowork: { respondToInteraction } } });
    store.dispatch(
      enqueuePendingInteraction({
        sessionId: 'session-1',
        requestId: 'request-1',
        toolName: 'ask_user_question',
        interactionKind: 'structured-question',
        toolInput: {},
      }),
    );

    await expect(
      coworkService.respondToInteraction('request-1', {
        behavior: 'cancel',
        message: 'cancelled',
      }),
    ).resolves.toBe(false);

    expect(store.getState().cowork.pendingInteractions).toHaveLength(1);
  });

  test('disables Plan mode after approval even if the resolved event dequeues first', async () => {
    let finishResponse: ((value: { success: true }) => void) | undefined;
    const response = new Promise<{ success: true }>(resolve => {
      finishResponse = resolve;
    });
    vi.stubGlobal('window', {
      electron: { cowork: { respondToInteraction: vi.fn(() => response) } },
    });
    store.dispatch(setPlanMode({ sessionId: 'session-plan', enabled: true }));
    store.dispatch(
      enqueuePendingInteraction({
        sessionId: 'session-plan',
        requestId: 'plan-1',
        toolName: 'present_plan',
        interactionKind: 'plan-approval',
        toolInput: { plan: 'Inspect and implement' },
      }),
    );

    const responding = coworkService.respondToInteraction('plan-1', {
      behavior: 'plan',
      decision: 'implement',
    });
    store.dispatch(dequeuePendingInteraction({ requestId: 'plan-1' }));
    finishResponse?.({ success: true });

    await expect(responding).resolves.toBe(true);
    expect(store.getState().cowork.planModeBySession['session-plan']).toBe(false);
  });

  test.each([
    [
      'reports failure',
      vi.fn().mockResolvedValue({ success: false, error: 'plan resolve response lost' }),
    ],
    ['rejects the IPC call', vi.fn().mockRejectedValue(new Error('transport closed'))],
  ])('keeps plan approval retryable when implementation admission %s', async (_name, respond) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          respondToInteraction: respond,
        },
      },
    });
    store.dispatch(
      enqueuePendingInteraction({
        sessionId: 'session-plan',
        requestId: 'plan-refresh',
        toolName: 'present_plan',
        interactionKind: 'plan-approval',
        toolInput: { plan: 'Inspect and implement' },
      }),
    );

    await expect(
      coworkService.respondToInteraction('plan-refresh', {
        behavior: 'plan',
        decision: 'implement',
      }),
    ).resolves.toBe(false);

    expect(store.getState().cowork.pendingInteractions).toHaveLength(1);
  });

  test('coalesces concurrent responses for the same interaction', async () => {
    let finishResponse: ((value: { success: true }) => void) | undefined;
    const response = new Promise<{ success: true }>(resolve => {
      finishResponse = resolve;
    });
    const respondToInteraction = vi.fn(() => response);
    vi.stubGlobal('window', { electron: { cowork: { respondToInteraction } } });
    store.dispatch(
      enqueuePendingInteraction({
        sessionId: 'session-1',
        requestId: 'request-concurrent',
        toolName: 'present_plan',
        interactionKind: 'plan-approval',
        toolInput: { plan: 'Implement once' },
      }),
    );

    const first = coworkService.respondToInteraction('request-concurrent', {
      behavior: 'plan',
      decision: 'implement',
    });
    const second = coworkService.respondToInteraction('request-concurrent', {
      behavior: 'plan',
      decision: 'implement',
    });
    finishResponse?.({ success: true });

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(respondToInteraction).toHaveBeenCalledTimes(1);
  });

  test('cancels a pending Plan review before leaving Plan mode', async () => {
    const respondToInteraction = vi.fn().mockResolvedValue({ success: true });
    const setPlanModeIpc = vi.fn().mockResolvedValue({ success: true, enabled: false });
    vi.stubGlobal('window', {
      electron: { cowork: { respondToInteraction, setPlanMode: setPlanModeIpc } },
    });
    store.dispatch(setPlanMode({ sessionId: 'session-plan', enabled: true }));
    store.dispatch(
      enqueuePendingInteraction({
        sessionId: 'session-plan',
        requestId: 'plan-switch-mode',
        toolName: 'present_plan',
        interactionKind: 'plan-approval',
        toolInput: { plan: 'Review before switching modes' },
      }),
    );

    await expect(coworkService.setPlanMode('session-plan', false)).resolves.toBe(true);

    expect(respondToInteraction).toHaveBeenCalledWith({
      requestId: 'plan-switch-mode',
      result: { behavior: 'plan', decision: 'cancel' },
    });
    expect(setPlanModeIpc).toHaveBeenCalledWith('session-plan', false);
    expect(store.getState().cowork.pendingInteractions).toHaveLength(0);
  });
});

describe('cowork session startup', () => {
  afterEach(() => {
    store.dispatch(clearCurrentSession());
    store.dispatch(deleteSession('session-race'));
    vi.unstubAllGlobals();
  });

  test.each([
    ['fixturePluginAdmissionFailed', 'The extension request is still being verified.'],
    ['Native session: permission denied (EACCES)', 'Native session: permission denied (EACCES)'],
  ])('localizes the initial-start toast while preserving the returned error: %s', async (error, display) => {
    const previousLanguage = i18nService.getLanguage();
    const release = i18nService.registerPluginTranslations('startup-error-fixture', {
      en: { fixturePluginAdmissionFailed: 'The extension request is still being verified.' },
      zh: { fixturePluginAdmissionFailed: '扩展请求尚未完成核实。' },
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const dispatchEvent = vi.fn();
    vi.stubGlobal('CustomEvent', class {
      constructor(public readonly type: string, public readonly init: { detail: string }) {}
      get detail() { return this.init.detail; }
    });
    vi.stubGlobal('window', {
      dispatchEvent,
      electron: { cowork: { startSession: vi.fn().mockResolvedValue({ success: false, error }) } },
    });
    try {
      i18nService.setLanguage('en', { persist: false });
      const result = await coworkService.startSession({ prompt: 'Start a request' });
      expect(result).toMatchObject({ session: null, error });
      expect(dispatchEvent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: 'app:showToast', detail: display }),
      );
    } finally {
      release();
      i18nService.setLanguage(previousLanguage, { persist: false });
      log.mockRestore();
      warn.mockRestore();
    }
  });

  test('registers session promotion before selecting the canonical session', async () => {
    const session: CoworkSession = {
      id: 'session-1',
      title: 'New session',
      status: 'running',
      pinned: false,
      cwd: '',
      executionMode: 'local',
      permissionMode: 'ask',
      activeSkillIds: [],
      agentId: 'main',
      createdAt: 1_000,
      updatedAt: 1_000,
    };
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          startSession: vi.fn().mockResolvedValue({ success: true, session }),
        },
      },
    });
    store.dispatch(clearCurrentSession());
    let selectedSessionIdDuringHook: string | null | undefined;

    await coworkService.startSession(
      { prompt: 'start' },
      {
        beforeSessionSelected: () => {
          selectedSessionIdDuringHook = store.getState().cowork.currentSessionId;
        },
      },
    );

    expect(selectedSessionIdDuringHook).toBeNull();
    expect(store.getState().cowork.currentSessionId).toBe('session-1');
  });

  test('does not duplicate a canonical session discovered before startSession resolves', async () => {
    const temporarySession: CoworkSession = {
      id: 'temp-race',
      title: 'Race title',
      status: 'running',
      pinned: false,
      cwd: '',
      executionMode: 'local',
      permissionMode: 'ask',
      activeSkillIds: [],
      agentId: 'main',
      createdAt: 1_000,
      updatedAt: 1_000,
    };
    const canonicalSession: CoworkSession = {
      ...temporarySession,
      id: 'session-race',
    };
    let finishStart!: (value: { success: true; session: CoworkSession }) => void;
    const startResult = new Promise<{ success: true; session: CoworkSession }>(resolve => {
      finishStart = resolve;
    });
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          startSession: vi.fn(() => startResult),
        },
      },
    });
    store.dispatch(setCurrentSession(temporarySession));

    const starting = coworkService.startSession({ prompt: 'start' });
    const existingSessions = store
      .getState()
      .cowork.sessions.filter(session => session.id !== canonicalSession.id);
    store.dispatch(
      setSessions([
        {
          id: canonicalSession.id,
          title: canonicalSession.title,
          status: 'idle',
          pinned: false,
          createdAt: canonicalSession.createdAt,
          updatedAt: canonicalSession.updatedAt,
        },
        ...existingSessions,
      ]),
    );
    finishStart({ success: true, session: canonicalSession });

    await expect(starting).resolves.toMatchObject({
      session: expect.objectContaining({ id: canonicalSession.id }),
    });
    expect(
      store.getState().cowork.sessions.filter(session => session.id === canonicalSession.id),
    ).toEqual([expect.objectContaining({ id: canonicalSession.id, status: 'running' })]);
    expect(store.getState().cowork.currentSessionId).toBe(canonicalSession.id);
  });
});

const setRuntimeStatusResponse = (response: {
  success: boolean;
  known: boolean;
  mainRunning: boolean;
  subagentRunning: boolean;
  running: boolean;
}) => {
  vi.stubGlobal('window', {
    electron: {
      cowork: {
        getSessionRuntimeStatus: vi.fn().mockResolvedValue({ revision: 1, ...response }),
      },
    },
  });
};

describe('cowork session permission selection', () => {
  afterEach(() => {
    store.dispatch(clearCurrentSession());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test('queues permission changes made while a temporary session is promoted', async () => {
    const temporarySession: CoworkSession = {
      id: 'temp-123',
      title: 'Starting',
      status: 'running',
      pinned: false,
      cwd: 'C:\\workspace',
      executionMode: 'local',
      permissionMode: 'full',
      activeSkillIds: [],
      agentId: 'main',
      createdAt: 1,
      updatedAt: 1,
    };
    const canonicalSession: CoworkSession = {
      ...temporarySession,
      id: 'session-promoted',
      permissionMode: 'full',
    };
    let resolveStart!: (value: { success: true; session: CoworkSession }) => void;
    const startSession = vi.fn(
      () =>
        new Promise<{ success: true; session: CoworkSession }>(resolve => {
          resolveStart = resolve;
        }),
    );
    const setSessionPermissionMode = vi.fn().mockResolvedValue({
      success: true,
      deferred: true,
    });
    vi.stubGlobal('window', {
      electron: { cowork: { startSession, setSessionPermissionMode } },
    });
    store.dispatch(setCurrentSession(temporarySession));

    const starting = coworkService.startSession({ prompt: 'start' });
    await expect(coworkService.updatePermissionMode('ask')).resolves.toEqual({ success: true });
    expect(setSessionPermissionMode).not.toHaveBeenCalled();
    expect(store.getState().cowork.currentSession?.permissionMode).toBe('ask');

    resolveStart({ success: true, session: canonicalSession });
    await expect(starting).resolves.toMatchObject({
      session: { id: canonicalSession.id, permissionMode: 'ask' },
    });
    expect(setSessionPermissionMode).toHaveBeenCalledWith({
      sessionId: canonicalSession.id,
      permissionMode: 'ask',
      deferIfActive: true,
    });
  });

  test('promotes the latest temporary permission selected while an earlier update is in flight', async () => {
    const temporarySession: CoworkSession = {
      id: 'temp-racing-permission',
      title: 'Starting',
      status: 'running',
      pinned: false,
      cwd: 'C:\\workspace',
      executionMode: 'local',
      permissionMode: 'full',
      activeSkillIds: [],
      agentId: 'main',
      createdAt: 1,
      updatedAt: 1,
    };
    const canonicalSession = { ...temporarySession, id: 'session-racing-permission' };
    let resolveStart!: (value: { success: true; session: CoworkSession }) => void;
    let resolveFirstUpdate!: (value: { success: true; deferred: true }) => void;
    const setSessionPermissionMode = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ success: true; deferred: true }>(resolve => {
            resolveFirstUpdate = resolve;
          }),
      )
      .mockResolvedValue({ success: true, deferred: true });
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          startSession: vi.fn(
            () =>
              new Promise<{ success: true; session: CoworkSession }>(resolve => {
                resolveStart = resolve;
              }),
          ),
          setSessionPermissionMode,
        },
      },
    });
    store.dispatch(setCurrentSession(temporarySession));

    const starting = coworkService.startSession({ prompt: 'start' });
    await coworkService.updatePermissionMode('ask');
    resolveStart({ success: true, session: canonicalSession });
    await vi.waitFor(() => expect(setSessionPermissionMode).toHaveBeenCalledTimes(1));
    await coworkService.updatePermissionMode('auto');
    resolveFirstUpdate({ success: true, deferred: true });

    await expect(starting).resolves.toMatchObject({
      session: { id: canonicalSession.id, permissionMode: 'auto' },
    });
    expect(setSessionPermissionMode).toHaveBeenNthCalledWith(1, {
      sessionId: canonicalSession.id,
      permissionMode: 'ask',
      deferIfActive: true,
    });
    expect(setSessionPermissionMode).toHaveBeenNthCalledWith(2, {
      sessionId: canonicalSession.id,
      permissionMode: 'auto',
      deferIfActive: true,
    });
  });

  test('keeps the authoritative mode and notifies the user when temporary promotion fails', async () => {
    const temporarySession: CoworkSession = {
      id: 'temp-failed-permission',
      title: 'Starting',
      status: 'running',
      pinned: false,
      cwd: 'C:\\workspace',
      executionMode: 'local',
      permissionMode: 'full',
      activeSkillIds: [],
      agentId: 'main',
      createdAt: 1,
      updatedAt: 1,
    };
    const canonicalSession = { ...temporarySession, id: 'session-failed-permission' };
    let resolveStart!: (value: { success: true; session: CoworkSession }) => void;
    const dispatchEvent = vi.fn();
    vi.stubGlobal(
      'CustomEvent',
      class {
        constructor(
          public readonly type: string,
          public readonly init: { detail: string },
        ) {}

        get detail(): string {
          return this.init.detail;
        }
      },
    );
    vi.stubGlobal('window', {
      dispatchEvent,
      electron: {
        cowork: {
          startSession: vi.fn(
            () =>
              new Promise<{ success: true; session: CoworkSession }>(resolve => {
                resolveStart = resolve;
              }),
          ),
          setSessionPermissionMode: vi.fn().mockResolvedValue({
            success: false,
            error: 'SQLite unavailable',
          }),
        },
      },
    });
    store.dispatch(setCurrentSession(temporarySession));

    const starting = coworkService.startSession({ prompt: 'start' });
    await coworkService.updatePermissionMode('ask');
    resolveStart({ success: true, session: canonicalSession });

    await expect(starting).resolves.toMatchObject({
      session: { id: canonicalSession.id, permissionMode: 'full' },
    });
    expect(dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'app:showToast',
        detail: i18nService.t('coworkPermissionModeUpdateFailed'),
      }),
    );
  });

  test('loads the persisted new-session permission default without changing it', async () => {
    store.dispatch(clearCurrentSession());
    store.dispatch(
      setCoworkConfig({
        workingDirectory: 'C:\\workspace',
        executionMode: 'local',
        agentEngine: 'openclaw',
        permissionMode: 'ask',
      }),
    );
    const setConfig = vi.fn();
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          getConfig: vi.fn(async () => ({
            success: true,
            config: {
              workingDirectory: 'C:\\workspace',
              executionMode: 'local',
              agentEngine: 'openclaw',
              permissionMode: 'ask',
            },
          })),
          setConfig,
        },
      },
    });

    await coworkService.loadConfig();

    expect(setConfig).not.toHaveBeenCalled();
    expect(store.getState().cowork.config.permissionMode).toBe('ask');
  });

  test('reflects a permission selection before runtime synchronization completes', async () => {
    store.dispatch(
      setCoworkConfig({
        workingDirectory: 'C:\\workspace',
        executionMode: 'local',
        agentEngine: 'openclaw',
        permissionMode: 'ask',
      }),
    );
    let finishSync: ((value: { success: true }) => void) | undefined;
    const pendingSync = new Promise<{ success: true }>(resolve => {
      finishSync = resolve;
    });
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          setConfig: vi.fn(() => pendingSync),
          getConfig: vi.fn().mockResolvedValue({
            success: true,
            config: {
              workingDirectory: 'C:\\workspace',
              executionMode: 'local',
              agentEngine: 'openclaw',
              permissionMode: 'auto',
            },
          }),
        },
      },
    });

    const updating = coworkService.updatePermissionMode('auto');

    expect(store.getState().cowork.config.permissionMode).toBe('auto');
    finishSync?.({ success: true });
    await expect(updating).resolves.toEqual({ success: true });
  });

  test('rolls back an optimistic permission selection when synchronization fails', async () => {
    store.dispatch(
      setCoworkConfig({
        workingDirectory: 'C:\\workspace',
        executionMode: 'local',
        agentEngine: 'openclaw',
        permissionMode: 'ask',
      }),
    );
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          setConfig: vi.fn().mockResolvedValue({ success: false, error: 'reload failed' }),
          getConfig: vi.fn(),
        },
      },
    });

    const result = await coworkService.updatePermissionMode('full');

    expect(result).toEqual({ success: false, error: 'reload failed' });
    expect(store.getState().cowork.config.permissionMode).toBe('ask');
  });

  test('restores an old session permission without changing the active runtime on view', async () => {
    store.dispatch(clearCurrentSession());
    store.dispatch(
      setCoworkConfig({
        workingDirectory: 'C:\\workspace',
        executionMode: 'local',
        agentEngine: 'openclaw',
        permissionMode: 'full',
      }),
    );
    const session = {
      id: 'session-permission-ask',
      title: 'Existing session',
      status: 'idle' as const,
      pinned: false,
      cwd: 'C:\\workspace',
      executionMode: 'local' as const,
      permissionMode: 'ask' as const,
      activeSkillIds: [],
      agentId: 'main',
      createdAt: 1,
      updatedAt: 2,
    };
    const setConfig = vi.fn();
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          getSession: vi.fn().mockResolvedValue({ success: true, session }),
          setConfig,
          remoteManaged: vi.fn().mockResolvedValue({ success: true, remoteManaged: false }),
        },
      },
    });

    await coworkService.loadSession(session.id);

    expect(setConfig).not.toHaveBeenCalled();
    expect(store.getState().cowork.currentSession?.permissionMode).toBe('ask');
    expect(store.getState().cowork.config.permissionMode).toBe('full');
  });

  test('opening an inactive external session preserves the confirmed idle observation', async () => {
    const session: CoworkSession = {
      id: 'inactive-external', title: 'External session', status: 'running', pinned: false,
      cwd: 'C:\\workspace', executionMode: 'local', permissionMode: 'ask',
      activeSkillIds: [], agentId: 'main', createdAt: 1, updatedAt: 2,
      external: {
        origin: ExternalSessionSource.Cli, readOnly: true, status: ExternalSessionStatus.Running,
        sessionKey: 'native-key',
      },
    };
    store.dispatch(setCurrentSession(session));
    store.dispatch(setSessionRuntimeSnapshot({
      sessionId: session.id,
      snapshot: { revision: 1, known: true, mainRunning: false, subagentRunning: false, running: false },
    }));
    vi.stubGlobal('window', { electron: { cowork: {
      getSession: vi.fn().mockResolvedValue({ success: true, session }),
      remoteManaged: vi.fn().mockResolvedValue({ success: true, remoteManaged: false }),
    } } });

    try {
      await coworkService.loadSession(session.id);
      expect(store.getState().cowork.sessionRuntimeActivity[session.id]).toBe(false);
      expect(store.getState().cowork.isStreaming).toBe(false);
    } finally {
      store.dispatch(deleteSession(session.id));
    }
  });

  test('keeps a new session selected when an older session load finishes late', async () => {
    store.dispatch(clearCurrentSession());
    store.dispatch(
      setCoworkConfig({
        workingDirectory: 'C:\\workspace',
        executionMode: 'local',
        agentEngine: 'openclaw',
        permissionMode: 'full',
      }),
    );
    let resolveSession: ((value: { success: true; session: CoworkSession }) => void) | undefined;
    const pendingSession = new Promise<{ success: true; session: CoworkSession }>(resolve => {
      resolveSession = resolve;
    });
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          getSession: vi.fn(() => pendingSession),
          getConfig: vi.fn().mockResolvedValue({
            success: true,
            config: {
              workingDirectory: 'C:\\workspace',
              executionMode: 'local',
              agentEngine: 'openclaw',
              permissionMode: 'full',
            },
          }),
          setConfig: vi.fn().mockResolvedValue({ success: true }),
        },
      },
    });

    const loading = coworkService.loadSession('old-session');
    coworkService.clearSession();
    resolveSession?.({
      success: true,
      session: {
        id: 'old-session',
        title: 'Old session',
        status: 'idle',
        pinned: false,
        cwd: 'C:\\workspace',
        executionMode: 'local',
        permissionMode: 'ask',
        activeSkillIds: [],
        agentId: 'main',
        createdAt: 1,
        updatedAt: 2,
      },
    });
    await loading;

    expect(store.getState().cowork.currentSession).toBeNull();
    expect(store.getState().cowork.config.permissionMode).toBe('full');
  });

  test('does not select a linked task after its origin closes during the session read', async () => {
    store.dispatch(clearCurrentSession());
    const session: CoworkSession = {
      id: 'cancelled-linked-task', title: 'Linked task', status: 'idle', pinned: false,
      cwd: 'C:\\workspace', executionMode: 'local', permissionMode: 'ask', activeSkillIds: [],
      agentId: 'main', createdAt: 1, updatedAt: 2,
    };
    let finishRead!: () => void;
    const pending = new Promise<void>(resolve => { finishRead = resolve; });
    const getSession = vi.fn(async () => {
      await pending;
      return { success: true, session };
    });
    const getSessionModel = vi.fn();
    const remoteManaged = vi.fn();
    vi.stubGlobal('window', {
      electron: { cowork: { getSession, getSessionModel, remoteManaged } },
    });
    let originOpen = true;
    const onSelected = vi.fn();
    const loading = coworkService.loadSession(session.id, {
      canSelect: () => originOpen, onSelected,
    });
    originOpen = false;
    finishRead();

    await expect(loading).resolves.toBeNull();
    expect(store.getState().cowork.currentSession).toBeNull();
    expect(getSessionModel).not.toHaveBeenCalled();
    expect(remoteManaged).not.toHaveBeenCalled();
    expect(onSelected).not.toHaveBeenCalled();
  });

  test.each(['origin_closed', 'closed', 'replaced'] as const)(
    'selects before background model metadata and handles %s without changing another target',
    async targetChange => {
      store.dispatch(clearCurrentSession());
      const session: CoworkSession = {
        id: 'background-model-' + targetChange, title: 'Linked task', status: 'idle', pinned: false,
        cwd: 'C:\\workspace', executionMode: 'local', permissionMode: 'ask', activeSkillIds: [],
        agentId: 'main', createdAt: 1, updatedAt: 2,
      };
      let finishModelRead!: (value: { success: true; source: 'gateway'; modelRef: string }) => void;
      const modelRead = new Promise<{ success: true; source: 'gateway'; modelRef: string }>(resolve => {
        finishModelRead = resolve;
      });
      const getSession = vi.fn().mockResolvedValue({ success: true, session });
      const getSessionModel = vi.fn(() => modelRead);
      const remoteManaged = vi.fn().mockResolvedValue({ success: true, remoteManaged: false });
      const refreshModel = vi.spyOn(coworkService, 'refreshSessionModel');
      vi.stubGlobal('window', {
        electron: { cowork: { getSession, getSessionModel, remoteManaged } },
      });
      let originOpen = true;
      const onSelected = vi.fn(() => {
        if (targetChange === 'origin_closed') originOpen = false;
      });
      const loading = coworkService.loadSession(session.id, {
        canSelect: () => originOpen, onSelected,
      });
      await vi.waitFor(() => expect(getSessionModel).toHaveBeenCalledOnce());

      expect(store.getState().cowork.currentSession?.id).toBe(session.id);
      expect(onSelected).toHaveBeenCalledOnce();
      expect(originOpen).toBe(targetChange !== 'origin_closed');
      await expect(loading).resolves.toEqual(session);
      expect(remoteManaged).toHaveBeenCalledOnce();
      expect(refreshModel).toHaveBeenCalledOnce();
      const backgroundRead = refreshModel.mock.results[0].value as Promise<void>;
      const replacement = { ...session, id: 'replacement-' + targetChange, modelRef: 'provider/current' };
      if (targetChange === 'closed') coworkService.clearSession();
      else if (targetChange === 'replaced') store.dispatch(setCurrentSession(replacement));
      finishModelRead({ success: true, source: 'gateway', modelRef: 'provider/stale' });
      await backgroundRead;

      if (targetChange === 'origin_closed') {
        expect(store.getState().cowork.currentSession).toEqual({ ...session, modelRef: 'provider/stale' });
        expect(store.getState().cowork.userConfirmedSessionModelRefs[session.id]).toBe('provider/stale');
      } else {
        expect(store.getState().cowork.currentSession).toEqual(targetChange === 'closed' ? null : replacement);
        expect(store.getState().cowork.userConfirmedSessionModelRefs[session.id]).toBeUndefined();
      }
      expect(onSelected).toHaveBeenCalledOnce();
    },
  );

  test.each([false, true])(
    'commits selection-owned drafts before hydration and completes hydration after callback failure=%s',
    async callbackFails => {
      store.dispatch(clearCurrentSession());
      const session = {
        id: 'source-reference',
        title: 'Source',
        status: 'idle',
        pinned: false,
        cwd: 'C:\\workspace',
        executionMode: 'local',
        permissionMode: 'ask',
        activeSkillIds: [],
        agentId: 'main',
        createdAt: 1,
        updatedAt: 2,
      } as CoworkSession;
      let finishHydration!: () => void;
      const remoteManaged = vi.fn(
        () =>
          new Promise<{ remoteManaged: boolean }>(resolve => {
            finishHydration = () => resolve({ remoteManaged: false });
          }),
      );
      vi.stubGlobal('window', {
        electron: {
          cowork: {
            getSession: vi.fn().mockResolvedValue({ success: true, session }),
            remoteManaged,
          },
        },
      });
      let originOpen = true;
      const onSelected = vi.fn(() => {
        expect(store.getState().cowork.currentSession?.id).toBe(session.id);
        if (callbackFails) throw new Error('teamReferenceLimit');
      });
      const loading = coworkService.loadSession(session.id, {
        canSelect: () => originOpen,
        onSelected,
      });
      await vi.waitFor(() => expect(remoteManaged).toHaveBeenCalledOnce());
      // React reacts to the selected source while remoteManaged is still pending.
      originOpen = false;
      expect(onSelected).toHaveBeenCalledOnce();
      finishHydration();
      if (callbackFails) await expect(loading).rejects.toThrow('teamReferenceLimit');
      else await loading;
      expect(onSelected).toHaveBeenCalledOnce();
    },
  );

  test('does not overwrite a Plan mode toggle with an older load response', async () => {
    const session = {
      id: 'session-plan',
      title: 'Plan session',
      status: 'idle' as const,
      pinned: false,
      cwd: 'C:\\workspace',
      executionMode: 'local' as const,
      permissionMode: 'ask' as const,
      activeSkillIds: [],
      agentId: 'main',
      createdAt: 1,
      updatedAt: 2,
    };
    let finishPlanMode: ((value: { success: true; enabled: false }) => void) | undefined;
    const planMode = new Promise<{ success: true; enabled: false }>(resolve => {
      finishPlanMode = resolve;
    });
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          getSession: vi.fn().mockResolvedValue({ success: true, session }),
          getPlanMode: vi.fn(() => planMode),
          remoteManaged: vi.fn().mockResolvedValue({ success: true, remoteManaged: false }),
        },
      },
    });

    await coworkService.loadSession(session.id);
    store.dispatch(setPlanMode({ sessionId: session.id, enabled: true }));
    finishPlanMode?.({ success: true, enabled: false });
    await planMode;
    await Promise.resolve();

    expect(store.getState().cowork.planModeBySession[session.id]).toBe(true);
    store.dispatch(deleteSession(session.id));
  });

  test('updates the selected session without changing the new-session default', async () => {
    const session: CoworkSession = {
      id: 'session-current',
      title: 'Current session',
      status: 'idle',
      pinned: false,
      cwd: 'C:\\workspace',
      executionMode: 'local',
      permissionMode: 'ask',
      activeSkillIds: [],
      agentId: 'main',
      createdAt: 1,
      updatedAt: 2,
    };
    store.dispatch(clearCurrentSession());
    store.dispatch(
      setCoworkConfig({
        workingDirectory: 'C:\\workspace',
        executionMode: 'local',
        agentEngine: 'openclaw',
        permissionMode: 'full',
      }),
    );
    store.dispatch(setCurrentSession(session));
    const setSessionPermissionMode = vi.fn().mockResolvedValue({ success: true });
    const setConfig = vi.fn();
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          setSessionPermissionMode,
          setConfig,
        },
      },
    });

    await expect(coworkService.updatePermissionMode('auto')).resolves.toEqual({ success: true });

    expect(setSessionPermissionMode).toHaveBeenCalledWith({
      sessionId: session.id,
      permissionMode: 'auto',
      deferIfActive: true,
    });
    expect(setConfig).not.toHaveBeenCalled();
    expect(store.getState().cowork.currentSession?.permissionMode).toBe('auto');
    expect(store.getState().cowork.config.permissionMode).toBe('full');
  });

  test('waits for an in-flight permission change before reconciling a send', async () => {
    const session: CoworkSession = {
      id: 'session-current',
      title: 'Current session',
      status: 'idle',
      pinned: false,
      cwd: 'C:\\workspace',
      executionMode: 'local',
      permissionMode: 'full',
      activeSkillIds: [],
      agentId: 'main',
      createdAt: 1,
      updatedAt: 2,
    };
    store.dispatch(setCurrentSession(session));
    let resolveChange!: (value: { success: true }) => void;
    const setSessionPermissionMode = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ success: true }>(resolve => {
            resolveChange = resolve;
          }),
      )
      .mockResolvedValue({ success: true });
    vi.stubGlobal('window', { electron: { cowork: { setSessionPermissionMode } } });

    const change = coworkService.updatePermissionMode('ask');
    const reconcile = coworkService.reconcileSessionPermissionMode(session.id);
    await Promise.resolve();
    expect(setSessionPermissionMode).toHaveBeenCalledTimes(1);

    resolveChange({ success: true });
    await expect(change).resolves.toEqual({ success: true });
    await expect(reconcile).resolves.toEqual({ success: true, workspaceRoot: session.cwd });

    expect(setSessionPermissionMode).toHaveBeenNthCalledWith(2, {
      sessionId: session.id,
      permissionMode: 'ask',
      deferIfActive: false,
    });
    expect(store.getState().cowork.currentSession?.permissionMode).toBe('ask');
  });

  test('prepares a sidebar member permission without selecting it or borrowing the source mode', async () => {
    const source = { id: 'source', permissionMode: 'full' } as CoworkSession;
    const member = { id: 'peer', permissionMode: 'ask', cwd: '/peer-workspace' } as CoworkSession;
    store.dispatch(setCurrentSession(source));
    const getSession = vi.fn().mockResolvedValue({ success: true, session: member });
    const setSessionPermissionMode = vi.fn().mockResolvedValue({ success: true });
    vi.stubGlobal('window', {
      electron: { cowork: { getSession, setSessionPermissionMode } },
    });

    await expect(coworkService.reconcileSessionPermissionMode('peer')).resolves.toEqual({
      success: true,
      workspaceRoot: '/peer-workspace',
    });

    expect(getSession).toHaveBeenCalledExactlyOnceWith('peer');
    expect(setSessionPermissionMode).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'peer',
      permissionMode: 'ask',
      deferIfActive: false,
    });
    expect(store.getState().cowork.currentSession?.id).toBe('source');
    expect(store.getState().cowork.currentSession?.permissionMode).toBe('full');
  });

  test('rejects mismatched member metadata instead of applying another session permission', async () => {
    store.dispatch(setCurrentSession({ id: 'source', permissionMode: 'full' } as CoworkSession));
    const setSessionPermissionMode = vi.fn();
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          getSession: vi
            .fn()
            .mockResolvedValue({ success: true, session: { id: 'other', permissionMode: 'full' } }),
          setSessionPermissionMode,
        },
      },
    });
    await expect(coworkService.reconcileSessionPermissionMode('peer')).resolves.toEqual({
      success: false,
      error: 'Session not found',
    });
    expect(setSessionPermissionMode).not.toHaveBeenCalled();
  });
});

describe('cowork runtime activity reconciliation', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test('keeps the previous running state when the Gateway result is unknown', async () => {
    const sessionId = 'runtime-unknown-session';
    store.dispatch(setSessionRuntimeActivity({ sessionId, running: true }));
    setRuntimeStatusResponse({
      success: true,
      known: false,
      mainRunning: false,
      subagentRunning: false,
      running: false,
    });

    await coworkService.refreshSessionRuntimeActivity(sessionId, { includeSubagents: true });

    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBe(true);
  });

  test('updates verified start evidence during reconnect without applying unconfirmed execution status', async () => {
    const sessionId = 'runtime-execution-start-session';
    const executionStart = { runId: 'native-run', nativeSessionId: 'physical-session', startedAt: 1_000, verifiedAt: 2_000 };
    const reverifiedStart = { ...executionStart, verifiedAt: 3_000 };
    const running = { success: true, known: true, mainRunning: true, subagentRunning: false, running: true };
    const unconfirmed = { ...running, known: false, mainRunning: false, running: false };
    const getSessionRuntimeStatus = vi.fn()
      .mockResolvedValueOnce({ ...running, revision: 1, rootRunId: executionStart.runId, executionStart })
      .mockResolvedValueOnce({
        ...unconfirmed, revision: 2, executionStart: reverifiedStart,
        timing: { id: 'unconfirmed-receipt', sessionId, clientTurnId: 'old-input', startedAt: 500, state: 'failed' },
      })
      .mockResolvedValueOnce({ ...unconfirmed, revision: 3, executionStart })
      .mockResolvedValueOnce({ ...unconfirmed, revision: 4 })
      .mockResolvedValueOnce({ ...running, revision: 5, rootRunId: 'successor-run' });
    vi.stubGlobal('window', { electron: { cowork: { getSessionRuntimeStatus } } });

    await coworkService.refreshSessionRuntimeActivity(sessionId);
    expect(store.getState().cowork.sessionExecutionStarts[sessionId]).toEqual(executionStart);

    await coworkService.refreshSessionRuntimeActivity(sessionId);
    expect(store.getState().cowork.sessionExecutionStarts[sessionId]).toEqual(reverifiedStart);
    expect(store.getState().cowork.sessionMainRuntimeActivity[sessionId]).toBe(true);
    expect(store.getState().cowork.sessionRunTimings[sessionId]).toBeUndefined();

    await coworkService.refreshSessionRuntimeActivity(sessionId);
    expect(store.getState().cowork.sessionExecutionStarts[sessionId]).toEqual(reverifiedStart);

    await coworkService.refreshSessionRuntimeActivity(sessionId);
    expect(store.getState().cowork.sessionExecutionStarts[sessionId]).toEqual(reverifiedStart);

    await coworkService.refreshSessionRuntimeActivity(sessionId);
    expect(store.getState().cowork.sessionExecutionStarts[sessionId]).toBeUndefined();
    expect(store.getState().cowork.sessionMainRuntimeActivity[sessionId]).toBe(true);
  });

  test('ignores an idle response that started before a new user run', async () => {
    const sessionId = 'runtime-begin-race-session';
    let resolveStatus:
      | ((value: {
          success: true;
          revision: number;
          known: true;
          mainRunning: false;
          subagentRunning: false;
          running: false;
        }) => void)
      | undefined;
    const getSessionRuntimeStatus = vi.fn(
      () =>
        new Promise(resolve => {
          resolveStatus = resolve;
        }),
    );
    const timing = {
      id: 'timing-race-1',
      sessionId,
      clientTurnId: 'turn-race-1',
      rootRunId: 'turn-race-1',
      startedAt: 1_000,
      state: 'running' as const,
    };
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          getSessionRuntimeStatus,
          beginSessionRun: vi.fn().mockResolvedValue({
            success: true,
            timing,
            snapshot: {
              revision: 2,
              known: true,
              mainRunning: true,
              subagentRunning: false,
              running: true,
              timing,
            },
          }),
        },
      },
    });

    const staleRefresh = coworkService.refreshSessionRuntimeActivity(sessionId, {
      includeSubagents: true,
    });
    await Promise.resolve();
    await coworkService.beginSessionRun({
      sessionId,
      clientTurnId: 'turn-race-1',
      startedAt: 1_000,
    });
    resolveStatus?.({
      success: true,
      revision: 1,
      known: true,
      mainRunning: false,
      subagentRunning: false,
      running: false,
    });
    await staleRefresh;

    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBe(true);
    expect(store.getState().cowork.sessionRunTimings[sessionId]).toEqual([timing]);
  });

  test('applies an active recovery snapshot when beginning a new run is rejected', async () => {
    const sessionId = 'runtime-rejected-begin-session';
    const timing = {
      id: 'timing-recovered-1',
      sessionId,
      clientTurnId: 'turn-old',
      rootRunId: 'turn-old',
      startedAt: 1_000,
      acceptedAt: 1_100,
      state: 'running' as const,
    };
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          beginSessionRun: vi.fn().mockResolvedValue({
            success: false,
            errorCode: SessionRunBeginErrorCode.RuntimeActive,
            snapshot: {
              revision: 2,
              known: true,
              mainRunning: true,
              subagentRunning: false,
              running: true,
              timing,
            },
          }),
        },
      },
    });

    await expect(
      coworkService.beginSessionRun({
        sessionId,
        clientTurnId: 'turn-new',
        startedAt: 2_000,
      }),
    ).rejects.toThrow(i18nService.t('coworkSessionRuntimeActive'));

    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBe(true);
    expect(store.getState().cowork.sessionRunTimings[sessionId]).toEqual([timing]);
  });

  test('offers followup only for the explicit pre-send response and an opting-in caller', async () => {
    const beginSessionRun = vi.fn().mockResolvedValue({
      success: false,
      errorCode: SessionRunBeginErrorCode.FollowupAvailable,
    });
    vi.stubGlobal('window', { electron: { cowork: { beginSessionRun } } });
    const input = { sessionId: 'active-receipt', clientTurnId: 'next-input', startedAt: 1_000 };

    await expect(coworkService.beginSessionRun(input, { allowFollowup: true })).resolves.toBeNull();
    await expect(coworkService.beginSessionRun(input)).rejects.toThrow(
      i18nService.t('coworkSessionRuntimeActive'),
    );

    beginSessionRun.mockResolvedValue({ success: false, errorCode: SessionRunBeginErrorCode.RuntimeActive });
    await expect(coworkService.beginSessionRun(input, { allowFollowup: true })).rejects.toThrow(
      i18nService.t('coworkSessionRuntimeActive'),
    );
  });

  test('keeps a runtime observation in flight when begin hands the input to native followup', async () => {
    const sessionId = 'followup-runtime-observation';
    let finishStatus!: (status: unknown) => void;
    const getSessionRuntimeStatus = vi.fn(() =>
      new Promise(resolve => { finishStatus = resolve; }),
    );
    vi.stubGlobal('window', { electron: { cowork: {
      getSessionRuntimeStatus,
      beginSessionRun: vi.fn().mockResolvedValue({
        success: false, errorCode: SessionRunBeginErrorCode.FollowupAvailable,
      }),
    } } });
    const refresh = coworkService.refreshSessionRuntimeActivity(sessionId, { includeSubagents: true });
    await Promise.resolve();

    await expect(coworkService.beginSessionRun({
      sessionId, clientTurnId: 'next-input', startedAt: 1_000,
    }, { allowFollowup: true })).resolves.toBeNull();
    finishStatus({ success: true, revision: 1, known: true, mainRunning: false,
      subagentRunning: true, running: true });
    await refresh;

    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBe(true);
    expect(store.getState().cowork.sessionMainRuntimeActivity[sessionId]).toBeUndefined();
  });

  test('applies an authoritative idle snapshot with a native revision', async () => {
    const sessionId = 'runtime-idle-session';
    store.dispatch(setSessionRuntimeActivity({ sessionId, running: true }));
    setRuntimeStatusResponse({
      success: true,
      known: true,
      mainRunning: false,
      subagentRunning: false,
      running: false,
    });

    await coworkService.refreshSessionRuntimeActivity(sessionId, { includeSubagents: true });

    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBeUndefined();
  });

  test.each([undefined, 0])('keeps activity unknown when a successful read has revision %s', async revision => {
    const sessionId = `runtime-unrevisioned-${revision}`;
    store.dispatch(setSessionRuntimeActivity({ sessionId, running: true }));
    const response = {
      success: true, revision, known: true,
      mainRunning: false, subagentRunning: false, running: false,
    };
    vi.stubGlobal('window', { electron: { cowork: {
      getSessionRuntimeStatus: vi.fn().mockResolvedValue(response),
    } } });

    await expect(coworkService.getSessionRuntimeStatus(sessionId)).resolves.toMatchObject({ known: false });
    await coworkService.refreshSessionRuntimeActivity(sessionId);
    await coworkService.refreshSessionRuntimeActivity(sessionId);

    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBe(true);
  });

  test('clears running state only after a confirmed session stop', async () => {
    vi.useFakeTimers();
    const sessionId = 'confirmed-stop-session';
    store.dispatch(setSessionRuntimeActivity({ sessionId, running: true }));
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          stopSession: vi.fn().mockResolvedValue({ success: true }),
          getSessionRuntimeStatus: vi
            .fn()
            .mockResolvedValueOnce({
              success: true,
              revision: 1,
              known: true,
              mainRunning: false,
              subagentRunning: false,
              running: true,
            })
            .mockResolvedValue({
              success: true,
              revision: 2,
              known: true,
              mainRunning: false,
              subagentRunning: false,
              running: false,
            }),
        },
      },
      setTimeout,
      clearTimeout,
    });

    await expect(coworkService.stopSession(sessionId)).resolves.toBe(true);

    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBe(true);
    await vi.advanceTimersByTimeAsync(750);
    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBeUndefined();
  });

  test('keeps running state when a session stop is rejected', async () => {
    const sessionId = 'rejected-stop-session';
    store.dispatch(setSessionRuntimeActivity({ sessionId, running: true }));
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          stopSession: vi.fn().mockResolvedValue({
            success: false,
            error: 'Gateway did not confirm abort',
          }),
        },
      },
    });

    await expect(coworkService.stopSession(sessionId)).resolves.toBe(false);

    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBe(true);
  });

  test('clears completed activity from an authoritative aggregate idle snapshot', async () => {
    vi.useFakeTimers();
    const sessionId = 'terminal-idle-session';
    store.dispatch(setSessionRuntimeActivity({ sessionId, running: true }));
    const getSessionRuntimeStatus = vi.fn().mockResolvedValue({
      success: true,
      revision: 1,
      known: true,
      mainRunning: false,
      subagentRunning: false,
      running: false,
    });
    vi.stubGlobal('window', {
      electron: { cowork: { getSessionRuntimeStatus } },
      setTimeout,
      clearTimeout,
    });

    (
      coworkService as unknown as {
        confirmTerminalSessionIdle: (id: string) => void;
      }
    ).confirmTerminalSessionIdle(sessionId);
    await Promise.resolve();

    expect(getSessionRuntimeStatus).toHaveBeenLastCalledWith(sessionId, {
      includeSubagents: true,
      forceRefresh: true,
      fullScan: true,
    });

    await vi.advanceTimersByTimeAsync(750);

    expect(getSessionRuntimeStatus).toHaveBeenCalledTimes(1);
    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBeUndefined();
  });

  test('keeps a completed main session running throughout the fast window for a subagent', async () => {
    vi.useFakeTimers();
    const sessionId = 'terminal-subagent-session';
    store.dispatch(setSessionRuntimeActivity({ sessionId, running: true }));
    const getSessionRuntimeStatus = vi.fn().mockResolvedValue({
      success: true,
      revision: 1,
      known: true,
      mainRunning: false,
      subagentRunning: true,
      running: true,
    });
    vi.stubGlobal('window', {
      electron: { cowork: { getSessionRuntimeStatus } },
      setTimeout,
      clearTimeout,
    });

    (
      coworkService as unknown as {
        confirmTerminalSessionIdle: (id: string) => void;
      }
    ).confirmTerminalSessionIdle(sessionId);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(3_000);

    expect(getSessionRuntimeStatus).toHaveBeenCalledTimes(5);
    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBe(true);
  });

  test('recovers from a transient running snapshot with a newer aggregate idle snapshot', async () => {
    vi.useFakeTimers();
    const sessionId = 'terminal-transient-running-session';
    store.dispatch(setSessionRuntimeActivity({ sessionId, running: true }));
    const getSessionRuntimeStatus = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        revision: 1,
        known: true,
        mainRunning: true,
        subagentRunning: false,
        running: true,
      })
      .mockResolvedValue({
        success: true,
        revision: 2,
        known: true,
        mainRunning: false,
        subagentRunning: false,
        running: false,
      });
    vi.stubGlobal('window', {
      electron: { cowork: { getSessionRuntimeStatus } },
      setTimeout,
      clearTimeout,
    });

    (
      coworkService as unknown as {
        confirmTerminalSessionIdle: (id: string) => void;
      }
    ).confirmTerminalSessionIdle(sessionId);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1_500);

    expect(getSessionRuntimeStatus).toHaveBeenCalledTimes(2);
    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBeUndefined();
  });

  test('cancels terminal idle confirmation when a new turn starts', async () => {
    vi.useFakeTimers();
    const sessionId = 'terminal-restarted-session';
    store.dispatch(setSessionRuntimeActivity({ sessionId, running: true }));
    const getSessionRuntimeStatus = vi.fn().mockResolvedValue({
      success: true,
      revision: 1,
      known: true,
      mainRunning: false,
      subagentRunning: false,
      running: false,
    });
    vi.stubGlobal('window', {
      electron: { cowork: { getSessionRuntimeStatus } },
      setTimeout,
      clearTimeout,
    });

    (
      coworkService as unknown as {
        confirmTerminalSessionIdle: (id: string) => void;
      }
    ).confirmTerminalSessionIdle(sessionId);
    await Promise.resolve();
    coworkService.markSessionInProgress(sessionId);
    await vi.advanceTimersByTimeAsync(750);

    expect(getSessionRuntimeStatus).toHaveBeenCalledTimes(1);
    expect(store.getState().cowork.sessionRuntimeActivity[sessionId]).toBe(true);
  });
});

test('a delayed startup adds its canonical session without stealing selection from B', async () => {
  const session: CoworkSession = {
    id: 'temp-navigation',
    title: 'A',
    status: 'running',
    pinned: false,
    cwd: '',
    executionMode: 'local',
    permissionMode: 'ask',
    activeSkillIds: [],
    agentId: 'main',
    createdAt: 1,
    updatedAt: 1,
  };
  let resolveStart!: (result: unknown) => void;
  const beforeSessionSelected = vi.fn();
  vi.stubGlobal('window', {
    electron: {
      cowork: {
        startSession: vi.fn(
          () =>
            new Promise(resolve => {
              resolveStart = resolve;
            }),
        ),
      },
    },
  });
  store.dispatch(setCurrentSession(session));
  const starting = coworkService.startSession({ prompt: 'A' }, { beforeSessionSelected });
  store.dispatch(setCurrentSession({ ...session, id: 'navigation-b', title: 'B' }));
  resolveStart({ success: true, session: { ...session, id: 'navigation-a' } });
  await starting;
  expect(store.getState().cowork.currentSessionId).toBe('navigation-b');
  expect(store.getState().cowork.sessions.some(item => item.id === 'navigation-a')).toBe(true);
  expect(beforeSessionSelected).not.toHaveBeenCalled();
  store.dispatch(clearCurrentSession());
  vi.unstubAllGlobals();
});

test.each([undefined, 'canonical-start-run'])(
  'preserves the accepted initial run identity for stop settlement (root=%s)',
  async rootRunId => {
    const initial: CoworkSession = {
      id: 'start-identity-session',
      title: 'Initial',
      status: 'idle',
      pinned: false,
      cwd: '',
      executionMode: 'local',
      permissionMode: 'ask',
      activeSkillIds: [],
      agentId: 'main',
      createdAt: 1,
      updatedAt: 1,
    };
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          startSession: vi.fn().mockResolvedValue({
            success: true,
            session: initial,
            timing: {
              id: 'start-identity-receipt',
              sessionId: initial.id,
              clientTurnId: 'justdo-initial',
              rootRunId,
              startedAt: 1,
              state: 'aborted',
            },
          }),
        },
      },
    });
    try {
      const result = await coworkService.startSession({
        prompt: 'first turn',
        clientTurnId: 'justdo-initial',
      });
      expect(result.acceptedRunId).toBe(rootRunId ?? 'justdo-initial');
    } finally {
      store.dispatch(deleteSession(initial.id));
      vi.unstubAllGlobals();
    }
  },
);

test('publishes the unknown admission receipt only after Main confirms recording it', async () => {
  let recordUnknown!: (result: unknown) => void;
  const marker = vi.fn(
    () =>
      new Promise(resolve => {
        recordUnknown = resolve;
      }),
  );
  vi.stubGlobal('window', { electron: { cowork: { markSessionRunUnknown: marker } } });
  let settled = false;
  const marking = coworkService
    .markSessionRunUnknown({
      sessionId: 'unknown-marker-session',
      id: 'unknown-marker-receipt',
      cancelled: true,
    })
    .then(() => {
      settled = true;
    });
  expect(marker).toHaveBeenCalledWith({
    sessionId: 'unknown-marker-session',
    id: 'unknown-marker-receipt',
    cancelled: true,
  });
  expect(settled).toBe(false);
  recordUnknown({
    success: true,
    snapshot: {
      revision: 99999,
      known: false,
      running: true,
      mainRunning: false,
      subagentRunning: false,
      timing: {
        id: 'unknown-marker-receipt',
        sessionId: 'unknown-marker-session',
        clientTurnId: 'unknown-client-turn',
        state: 'running',
        startedAt: 1,
      },
    },
  });
  await marking;
  expect(store.getState().cowork.sessionRuntimeActivity['unknown-marker-session']).toBe(true);
  vi.unstubAllGlobals();
});

test('copies and selects a session returned by Main', async () => {
  const source: CoworkSession = {
    id: 'copy-source',
    title: 'Source session',
    status: 'completed',
    pinned: false,
    cwd: 'C:\\workspace',
    executionMode: 'local',
    permissionMode: 'ask',
    activeSkillIds: [],
    agentId: 'main',
    createdAt: 1,
    updatedAt: 2,
  };
  const copied: CoworkSession = {
    ...source,
    id: 'copy-target',
    title: i18nService.t('coworkCopySessionTitle').replace('{title}', source.title),
    status: 'idle',
    createdAt: 3,
    updatedAt: 3,
  };
  const copySession = vi.fn().mockResolvedValue({
    success: true,
    session: copied,
    planModeEnabled: true,
  });
  vi.stubGlobal('window', { electron: { cowork: { copySession } } });
  store.dispatch(setCurrentSession(source));

  await expect(coworkService.copySession(source)).resolves.toEqual(copied);
  expect(copySession).toHaveBeenCalledWith({ sessionId: source.id, title: copied.title });
  expect(store.getState().cowork.currentSession).toEqual(copied);
  expect(store.getState().cowork.planModeBySession[copied.id]).toBe(true);

  store.dispatch(deleteSession(copied.id));
  store.dispatch(deleteSession(source.id));
  store.dispatch(clearCurrentSession());
  vi.unstubAllGlobals();
});

test.each([
  { code: SessionCopyErrorCode.RuntimeUnknown, rejected: false },
  { code: SessionCopyErrorCode.CreationUnconfirmed, rejected: true },
])('preserves the copy failure category ($code) without changing selection', async ({ code, rejected }) => {
  const source = { id: 'copy-failure-source', title: 'Source', status: 'idle' } as CoworkSession;
  const copySession = rejected
    ? vi.fn().mockRejectedValue(new Error('response lost'))
    : vi.fn().mockResolvedValue({ success: false, errorCode: code, error: 'unverified activity' });
  const failure = vi.fn();
  vi.stubGlobal('window', { electron: { cowork: { copySession } } });
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  store.dispatch(setCurrentSession(source));
  try {
    await expect(coworkService.copySession(source, failure)).resolves.toBeNull();
    expect(failure).toHaveBeenCalledExactlyOnceWith(code);
    expect(store.getState().cowork.currentSession?.id).toBe(source.id);
    expect(copySession).toHaveBeenCalledOnce();
  } finally {
    store.dispatch(deleteSession(source.id));
    store.dispatch(clearCurrentSession());
    error.mockRestore();
    vi.unstubAllGlobals();
  }
});

test('does not select a copied session after the user navigates away', async () => {
  const source: CoworkSession = {
    id: 'copy-navigation-source',
    title: 'Source session',
    status: 'completed',
    pinned: false,
    cwd: 'C:\\workspace',
    executionMode: 'local',
    permissionMode: 'ask',
    activeSkillIds: [],
    agentId: 'main',
    createdAt: 1,
    updatedAt: 2,
  };
  const other = { ...source, id: 'copy-navigation-other', title: 'Other session' };
  const copied = { ...source, id: 'copy-navigation-target', title: 'Copied session' };
  let finishCopy!: (value: { success: true; session: CoworkSession }) => void;
  const copySession = vi.fn().mockReturnValue(
    new Promise(resolve => {
      finishCopy = resolve;
    }),
  );
  vi.stubGlobal('window', { electron: { cowork: { copySession } } });
  store.dispatch(setCurrentSession(source));

  const copying = coworkService.copySession(source);
  store.dispatch(setCurrentSession(other));
  finishCopy({ success: true, session: copied });

  await expect(copying).resolves.toEqual(copied);
  expect(store.getState().cowork.currentSession).toEqual(other);
  expect(store.getState().cowork.sessions.some(session => session.id === copied.id)).toBe(true);

  store.dispatch(deleteSession(copied.id));
  store.dispatch(deleteSession(source.id));
  store.dispatch(deleteSession(other.id));
  store.dispatch(clearCurrentSession());
  vi.unstubAllGlobals();
});

test('opens a fork with an empty composer and loads inherited run timings', async () => {
  const source: CoworkSession = {
    id: 'fork-source',
    title: 'Source session',
    status: 'completed',
    pinned: false,
    cwd: 'C:\\workspace',
    executionMode: 'local',
    permissionMode: 'ask',
    activeSkillIds: [],
    agentId: 'main',
    createdAt: 1,
    updatedAt: 2,
  };
  const forked: CoworkSession = {
    ...source,
    id: 'fork-target',
    title: i18nService.t('coworkForkSessionTitle').replace('{title}', source.title),
    forkSource: { sessionId: source.id, title: source.title, entryId: 'assistant-1' },
  };
  const forkSession = vi.fn().mockResolvedValue({
    success: true,
    session: forked,
  });
  const timing = {
    id: 'inherited-run',
    sessionId: forked.id,
    clientTurnId: 'inherited-turn',
    rootRunId: 'run-1',
    startedAt: 1,
    endedAt: 2,
    state: 'completed',
  };
  let finishRunRead!: (value: { success: true; timings: (typeof timing)[] }) => void;
  const listSessionRuns = vi.fn(() => new Promise(resolve => {
    finishRunRead = resolve;
  }));
  vi.stubGlobal('window', { electron: { cowork: { forkSession, listSessionRuns } } });
  store.dispatch(setCurrentSession(source));

  await expect(coworkService.forkSession(source, 'assistant-1')).resolves.toEqual({
    session: forked,
    draft: {
      text: '',
      attachments: [],
      filePaths: [],
    },
  });
  expect(forkSession).toHaveBeenCalledWith({
    sessionId: source.id,
    title: forked.title,
    entryId: 'assistant-1',
  });
  expect(store.getState().cowork.currentSession).toEqual(forked);
  expect(listSessionRuns).toHaveBeenCalledExactlyOnceWith(forked.id);
  finishRunRead({ success: true, timings: [timing] });
  await vi.waitFor(() => expect(store.getState().cowork.sessionRunTimings[forked.id]).toEqual([timing]));

  store.dispatch(deleteSession(forked.id));
  store.dispatch(deleteSession(source.id));
  store.dispatch(clearCurrentSession());
  vi.unstubAllGlobals();
});

test.each(['copy', 'fork'] as const)(
  'keeps a failed %s recovery entry visible without selecting it or reporting success',
  async action => {
    const source: CoworkSession = {
      id: 'recovery-source',
      title: 'Source',
      status: 'completed',
      pinned: false,
      cwd: 'C:\\workspace',
      executionMode: 'local',
      permissionMode: 'ask',
      activeSkillIds: [],
      agentId: 'main',
      createdAt: 1,
      updatedAt: 2,
    };
    const recovery = { ...source, id: 'recovery-target', status: 'error' as const };
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          [action === 'copy' ? 'copySession' : 'forkSession']: vi.fn().mockResolvedValue({
            success: false,
            session: recovery,
            error: 'creation unconfirmed',
          }),
        },
      },
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    store.dispatch(setCurrentSession(source));
    try {
      const result =
        action === 'copy'
          ? await coworkService.copySession(source)
          : await coworkService.forkSession(source, 'answer');
      expect(result).toBeNull();
      expect(store.getState().cowork.currentSession?.id).toBe(source.id);
      expect(store.getState().cowork.sessions.find(item => item.id === recovery.id)?.status).toBe(
        'error',
      );
    } finally {
      store.dispatch(deleteSession(recovery.id));
      store.dispatch(deleteSession(source.id));
      store.dispatch(clearCurrentSession());
      error.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);

test('copy selection invalidates an older in-flight session load', async () => {
  const source: CoworkSession = {
    id: 'copy-load-source',
    title: 'Source session',
    status: 'completed',
    pinned: false,
    cwd: 'C:\\workspace',
    executionMode: 'local',
    permissionMode: 'ask',
    activeSkillIds: [],
    agentId: 'main',
    createdAt: 1,
    updatedAt: 2,
  };
  const copied = { ...source, id: 'copy-load-target', title: 'Copied session' };
  let finishLoad!: (value: { success: true; session: CoworkSession }) => void;
  const getSession = vi.fn().mockReturnValue(
    new Promise(resolve => {
      finishLoad = resolve;
    }),
  );
  const copySession = vi.fn().mockResolvedValue({ success: true, session: copied });
  const remoteManaged = vi.fn().mockResolvedValue({ success: true, remoteManaged: false });
  vi.stubGlobal('window', {
    electron: { cowork: { copySession, getSession, remoteManaged } },
  });
  store.dispatch(setCurrentSession(source));

  const loading = coworkService.loadSession(source.id);
  await expect(coworkService.copySession(source)).resolves.toEqual(copied);
  finishLoad({ success: true, session: source });
  await expect(loading).resolves.toEqual(source);

  expect(store.getState().cowork.currentSession).toEqual(copied);
  expect(remoteManaged).not.toHaveBeenCalled();

  store.dispatch(deleteSession(copied.id));
  store.dispatch(deleteSession(source.id));
  store.dispatch(clearCurrentSession());
  vi.unstubAllGlobals();
});

describe('session list startup state', () => {
  afterEach(() => {
    store.dispatch(setSessions([]));
    vi.unstubAllGlobals();
  });

  test('shows an empty state only after the list successfully loads', async () => {
    store.dispatch(setSessionListStatus('loading'));
    vi.stubGlobal('window', {
      electron: {
        cowork: { listSessions: vi.fn().mockResolvedValue({ success: true, sessions: [] }) },
      },
    });
    await coworkService.loadSessions();
    expect(store.getState().cowork.sessionListStatus).toBe('ready');
  });

  test('reports a failed read instead of an empty list and recovers on refresh', async () => {
    const listSessions = vi
      .fn()
      .mockResolvedValueOnce({ success: false })
      .mockResolvedValueOnce({ success: true, sessions: [] });
    vi.stubGlobal('window', { electron: { cowork: { listSessions } } });
    await coworkService.loadSessions();
    expect(store.getState().cowork.sessionListStatus).toBe('error');
    await coworkService.loadSessions();
    expect(store.getState().cowork.sessionListStatus).toBe('ready');
  });

  test('does not let an older failed request replace a newer successful read', async () => {
    let rejectOlder!: (error: Error) => void;
    const older = new Promise<never>((_resolve, reject) => {
      rejectOlder = reject;
    });
    const listSessions = vi
      .fn()
      .mockReturnValueOnce(older)
      .mockResolvedValueOnce({ success: true, sessions: [] });
    vi.stubGlobal('window', { electron: { cowork: { listSessions } } });
    const pending = coworkService.loadSessions();
    await coworkService.loadSessions();
    rejectOlder(new Error('offline'));
    await expect(pending).rejects.toThrow('offline');
    expect(store.getState().cowork.sessionListStatus).toBe('ready');
  });
});

test.each([false, true])(
  'retains the adopted conversation after preparation fails (navigated=%s)',
  async navigated => {
    const temporary: CoworkSession = {
      id: 'temp-app-start',
      title: 'Drawing',
      status: 'running',
      pinned: false,
      cwd: 'E:/workspace',
      executionMode: 'local',
      permissionMode: 'auto',
      activeSkillIds: [],
      agentId: 'main',
      createdAt: 1,
      updatedAt: 1,
    };
    const canonical = { ...temporary, id: 'app-start-retained', status: 'error' as const };
    const selected = navigated ? { ...temporary, id: 'another-chat' } : temporary;
    const errorOutput = vi.spyOn(console, 'error').mockImplementation(() => {});
    store.dispatch(setCurrentSession(temporary));
    const promotion = vi.fn(() =>
      expect(store.getState().cowork.currentSessionId).toBe(selected.id),
    );
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn(),
      electron: {
        cowork: {
          startSession: vi.fn().mockResolvedValue({
            success: false,
            session: canonical,
            appWorkspaceAdopted: true,
            error: 'Could not prepare context',
          }),
        },
      },
    });
    try {
      const starting = coworkService.startSession(
        { prompt: 'Summarize my drawing', appWorkspaceRequestId: crypto.randomUUID() },
        { beforeSessionSelected: promotion },
      );
      if (navigated) store.dispatch(setCurrentSession(selected));
      expect(await starting).toMatchObject({ session: null });
      expect(promotion).toHaveBeenCalledExactlyOnceWith(canonical, true);
      expect(store.getState().cowork.currentSessionId).toBe(navigated ? selected.id : canonical.id);
      expect(store.getState().cowork.sessions.some(session => session.id === canonical.id)).toBe(
        true,
      );
    } finally {
      store.dispatch(clearCurrentSession());
      store.dispatch(deleteSession(canonical.id));
      errorOutput.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);
