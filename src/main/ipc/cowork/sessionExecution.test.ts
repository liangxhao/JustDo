import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { appendBehaviorPluginPrompt, behaviorSessionParticipants, type BehaviorSubmissionParticipant } from '../../../../tests/plugins/host/mainBehaviorParticipants';
import type { AssistantRuntimeModelOverride } from '../../../shared/agents/agentExecutionSelection';
import { composeBrowserGatewayPrompt, parseBrowserAnnotationPrompt } from '../../../shared/browser/browserMessageContext';
import { SessionStartIpc } from '../../../shared/cowork/sessionStart';
import {
  WorktreeInitialCommitIpc,
  type WorktreeInitialCommitOffer,
} from '../../../shared/cowork/worktreeInitialCommit';
import { t } from '../../core/i18n';
import type { CoworkSession, CoworkStore } from '../../data/coworkStore';
import type { CoworkEngineRouter } from '../../engine';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const providerCatalog = vi.hoisted(() => vi.fn(() => [] as Array<{
  providerName: string; displayName?: string; models: { id: string }[];
}>));
vi.mock('../../providers/providerApiConfig', () => ({
  resolveAllEnabledProviderConfigs: providerCatalog,
}));
let temporaryDirectory: string;
let workspaceRoot: string;

beforeEach(() => {
  providerCatalog.mockReset().mockReturnValue([]);
  temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'session-execution-'));
  workspaceRoot = path.join(temporaryDirectory, 'workspace');
});

afterEach(() => {
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
});

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

import { registerCoworkSessionExecutionHandlers as registerGenericHandlers } from './sessionExecution';

test('rejects startup input before waiting for config or starting the engine', async () => {
  const waitForConfigUpdates = vi.fn(() => new Promise<void>(() => {}));
  const ensureEngineRunning = vi.fn();
  const getCoworkStore = vi.fn();
  registerCoworkSessionExecutionHandlers({
    getStartupEngineNotReadyResponse: () => ({ success: false, code: 'ENGINE_NOT_READY', error: 'starting' }),
    ensureEngineRunning, getCoworkStore, getCoworkEngineRouter: vi.fn(),
    waitForConfigUpdates, getEngineNotReadyResponse: vi.fn(),
  });
  await expect(handlers.get('cowork:session:start')!({}, { prompt: 'Draft to keep' }))
    .resolves.toMatchObject({ success: false, code: 'ENGINE_NOT_READY' });
  expect(waitForConfigUpdates).not.toHaveBeenCalled();
  expect(ensureEngineRunning).not.toHaveBeenCalled();
  expect(getCoworkStore).not.toHaveBeenCalled();
});

test('rechecks engine preparation after config waiting without silently queuing a send', async () => {
  let pending = false;
  const ensureEngineRunning = vi.fn();
  registerCoworkSessionExecutionHandlers({
    getStartupEngineNotReadyResponse: () => pending
      ? { success: false, code: 'ENGINE_NOT_READY', error: 'starting' } : undefined,
    ensureEngineRunning, getCoworkStore: vi.fn(), getCoworkEngineRouter: vi.fn(),
    waitForConfigUpdates: async () => { pending = true; }, getEngineNotReadyResponse: vi.fn(),
  });
  await expect(handlers.get('cowork:session:start')!({}, { prompt: 'Draft to keep' }))
    .resolves.toMatchObject({ success: false, code: 'ENGINE_NOT_READY' });
  expect(ensureEngineRunning).not.toHaveBeenCalled();
});

test('keeps plugin launch hooks when the first message is delegated to its current viewer', async () => {
  const created = session('ask');
  const frame = { url: 'http://127.0.0.1:43127/' };
  const owner = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    getURL: () => frame.url,
    isDestroyed: () => false,
  });
  const window = { webContents: owner, isDestroyed: () => false };
  const launch = {
    register: vi.fn().mockResolvedValue(undefined),
    markSubmissionStarted: vi.fn().mockResolvedValue(undefined),
    abortBeforeSend: vi.fn().mockResolvedValue(true),
  };
  const startSession = vi.fn(
    async (
      _id: string,
      _prompt: string,
      options: {
        dispatchChatSend?: unknown;
        beforeNativeSend?: () => Promise<void>;
        onNativeSendAbandoned?: () => Promise<void>;
        onAccepted: () => void;
      },
    ) => {
      expect(options.dispatchChatSend).toBeTypeOf('function');
      await options.beforeNativeSend!();
      await options.onNativeSendAbandoned!();
      options.onAccepted();
    },
  );
  registerCoworkSessionExecutionHandlers({
    getMainWindow: () => window as never,
    getSubmissionParticipant: () => launch as unknown as BehaviorSubmissionParticipant,
    ensureEngineRunning: vi.fn().mockResolvedValue({ phase: 'running' }),
    getCoworkStore: () =>
      ({
        getConfig: () => ({ workingDirectory: workspaceRoot, permissionMode: 'ask' }),
        getAgent: () => ({ enabled: true, model: '' }),
        getSessionRunByClientTurnId: () => undefined,
        createSession: () => created,
        getSession: () => created,
        updateSession: vi.fn(),
      }) as unknown as CoworkStore,
    getCoworkEngineRouter: () => ({ startSession }) as unknown as CoworkEngineRouter,
    waitForConfigUpdates: async () => {},
    getEngineNotReadyResponse: vi.fn(),
  });
  const prompt = appendBehaviorPluginPrompt('Compare two designs', 'group');
  await expect(
    handlers.get('cowork:session:start')!(
      { sender: owner, senderFrame: frame },
      {
        prompt,
        rendererDispatch: true,
        clientTurnId: 'plugin-initial-viewer',
      },
    ),
  ).resolves.toMatchObject({ success: true });

  expect(launch.register).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: created.id,
      clientTurnId: 'plugin-initial-viewer',
      prompt,
    }),
  );
  expect(launch.markSubmissionStarted).toHaveBeenCalledExactlyOnceWith(
    created.id,
    'plugin-initial-viewer',
  );
  expect(launch.abortBeforeSend).toHaveBeenCalledExactlyOnceWith(created.id, 'plugin-initial-viewer');
  expect(owner.listenerCount('did-start-navigation')).toBe(0);
});

test.each([
  { bound: true, onlyRecording: false },
  { bound: false, onlyRecording: false },
  { bound: false, onlyRecording: true },
])('validates the initial recording before dispatch ($bound, recording only $onlyRecording)', async ({ bound, onlyRecording }) => {
  const created = session('ask');
  const frame = { url: 'http://127.0.0.1:43127/' };
  const owner = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    getURL: () => frame.url,
    isDestroyed: () => false,
  });
  const reference = { recordingId: 'rec-7m4k9q2x8d', revision: 'rev-a13f70b21c4d', requestCount: 1 };
  const prompt = onlyRecording ? '' : '复现保存操作';
  const gatewayPrompt = composeBrowserGatewayPrompt(prompt, [], {
    id: 'draft', sessionId: '__home__', profile: 'embedded', title: '订单', note: '',
    images: [], startedAt: 0,
    steps: onlyRecording ? [] : [{ id: 'step', pageId: 'page', action: 'click', at: 0, title: '保存', url: 'https://example.test/' }],
    recordingRef: reference,
  });
  const bindInitialRecordingReference = vi.fn().mockResolvedValue(bound);
  const deleteSession = vi.fn();
  const startSession = vi.fn(async (_id: string, outbound: string, options: { onAccepted: () => void }) => {
    expect(bindInitialRecordingReference).toHaveBeenCalledExactlyOnceWith(created.id, workspaceRoot, reference);
    const parsed = parseBrowserAnnotationPrompt(outbound);
    expect(parsed?.userText).toBe(prompt);
    expect(parsed?.recording?.steps[0].id).toBe('step');
    if (bound) expect(outbound).toBe(gatewayPrompt);
    else {
      expect(parsed?.recording?.recordingRef).toBeUndefined();
      expect(parsed?.recording?.recordingDetailsUnavailable).toBe(true);
      expect(outbound).not.toContain(reference.recordingId);
    }
    options.onAccepted();
  });
  registerCoworkSessionExecutionHandlers({
    getMainWindow: () => ({ webContents: owner, isDestroyed: () => false }) as never,
    bindInitialRecordingReference,
    ensureEngineRunning: vi.fn().mockResolvedValue({ phase: 'running' }),
    getCoworkStore: () => ({
      getConfig: () => ({ workingDirectory: workspaceRoot, permissionMode: 'ask' }),
      getAgent: () => ({ enabled: true, model: '' }),
      getSessionRunByClientTurnId: () => undefined,
      createSession: () => created,
      getSession: () => created,
      updateSession: vi.fn(),
      deleteSession,
    }) as unknown as CoworkStore,
    getCoworkEngineRouter: () => ({ startSession }) as unknown as CoworkEngineRouter,
    waitForConfigUpdates: async () => {},
    getEngineNotReadyResponse: vi.fn(),
  });

  const operation = handlers.get('cowork:session:start')!({ sender: owner, senderFrame: frame }, {
    prompt, gatewayPrompt, rendererDispatch: true, clientTurnId: 'recording-first-turn',
  });
  if (onlyRecording) {
    await expect(operation).resolves.toEqual({ success: false, error: t('recordingNetworkOnlySubmission') });
    expect(deleteSession).toHaveBeenCalledWith(created.id);
    expect(startSession).not.toHaveBeenCalled();
  } else {
    await expect(operation).resolves.toMatchObject({ success: true });
    expect(startSession).toHaveBeenCalledOnce();
  }
});

const session = (permissionMode: 'ask' | 'auto' | 'full'): CoworkSession => ({
  id: 'session-1',
  title: 'Session',
  status: 'idle',
  pinned: false,
  cwd: workspaceRoot,
  executionMode: 'local',
  permissionMode,
  activeSkillIds: [],
  agentId: 'main',
  createdAt: 1,
  updatedAt: 2,
});

describe('explicit first-message model selection', () => {
  const setup = ({
    duringPreparation,
    hasNativeLanguageModel,
    executionSelection,
  }: {
    duringPreparation?: () => void;
    hasNativeLanguageModel?: (ref: string) => boolean;
    executionSelection?: { runtimeId: string; model: { kind: 'native'; id: string } | { kind: 'runtime-default' } };
  } = {}) => {
    const created = session('ask');
    const createSession = vi.fn().mockReturnValue(created);
    const nativeSend = vi.fn();
    const startSession = vi.fn(async (_id: string, _prompt: string, options: {
      onAccepted: () => void; beforeNativeSend?: () => Promise<void>;
    }) => {
      duringPreparation?.();
      await options.beforeNativeSend?.();
      nativeSend();
      options.onAccepted();
    });
    const ensureEngineRunning = vi.fn().mockResolvedValue({ phase: 'running' });
    registerCoworkSessionExecutionHandlers({
      ensureEngineRunning,
      getCoworkStore: () => ({
        getConfig: () => ({ workingDirectory: workspaceRoot, permissionMode: 'ask' }),
        getAgent: () => ({ enabled: true, model: 'outdated/model', ...(executionSelection ? { executionSelection, executionRevision: 4 } : {}) }),
        getSession: () => created,
        createSession,
        updateSession: vi.fn(),
      }) as unknown as CoworkStore,
      getCoworkEngineRouter: () => ({ startSession }) as unknown as CoworkEngineRouter,
      waitForConfigUpdates: async () => {},
      hasNativeLanguageModel,
      getEngineNotReadyResponse: vi.fn(),
    });
    const start = (modelRef: unknown, requireExternalModel?: true, externalRuntimeModel?: AssistantRuntimeModelOverride) =>
      handlers.get('cowork:session:start')!({}, { prompt: 'hello', modelRef, requireExternalModel, externalRuntimeModel });
    return { start, createSession, startSession, ensureEngineRunning, nativeSend };
  };

  test('pins a runtime model without requiring application provider credentials', async () => {
    const selection = { runtimeId: 'acp-claude', model: { kind: 'native' as const, id: 'Vendor/Model' } };
    const h = setup({ executionSelection: selection });
    await expect(h.start(undefined)).resolves.toMatchObject({ success: true });
    expect(h.createSession.mock.calls[0][6]).toBe('acp-claude/Vendor/Model');
    expect(h.createSession.mock.calls[0][10]).toMatchObject({ executionDefault: {
      selection, sourceRevision: 4, origin: 'assistant-default',
    } });
    expect(providerCatalog).not.toHaveBeenCalled();
  });

  test('pins an explicit native model for the new conversation while keeping the assistant preference', async () => {
    const runtimeId = 'acp-claude';
    const selection = { runtimeId, model: { kind: 'native' as const, id: 'Vendor/Default' } };
    const h = setup({ executionSelection: selection });

    await expect(h.start(undefined, undefined, { runtimeId, modelId: 'Vendor/Selected' }))
      .resolves.toMatchObject({ success: true });
    await expect(h.start(undefined)).resolves.toMatchObject({ success: true });

    expect(h.createSession.mock.calls.map(call => call[6])).toEqual([
      'acp-claude/Vendor/Selected', 'acp-claude/Vendor/Default',
    ]);
    expect(h.createSession.mock.calls[0][10]).toMatchObject({ executionDefault: {
      sourceRevision: 4,
      selection: { runtimeId, model: { kind: 'native', id: 'Vendor/Selected' } },
    } });
    expect(providerCatalog).not.toHaveBeenCalled();
  });

  test('rejects a model choice for a runtime the assistant no longer uses', async () => {
    const h = setup({ executionSelection: { runtimeId: 'acp-opencode', model: { kind: 'runtime-default' } } });
    await expect(h.start(undefined, undefined, { runtimeId: 'acp-claude', modelId: 'opus' }))
      .resolves.toMatchObject({ success: false, error: 'agentExecutionBindingConflict' });
    expect(h.createSession).not.toHaveBeenCalled();
  });

  test('rejects an application provider choice with the same reference as the fixed runtime model', async () => {
    const modelRef = 'acp-claude/Vendor/Model';
    const h = setup({
      executionSelection: { runtimeId: 'acp-claude', model: { kind: 'native', id: 'Vendor/Model' } },
      hasNativeLanguageModel: ref => ref === modelRef,
    });

    await expect(h.start(modelRef, true)).resolves.toMatchObject({
      success: false, error: 'agentExecutionBindingConflict',
    });
    expect(h.createSession).not.toHaveBeenCalled();
  });

  test('resolves a runtime default later and rejects a stale application model override', async () => {
    const selection = { runtimeId: 'acp-claude', model: { kind: 'runtime-default' as const } };
    const h = setup({ executionSelection: selection });
    await expect(h.start('internal/stale')).resolves.toMatchObject({ success: false, error: 'agentExecutionBindingConflict' });
    expect(h.createSession).not.toHaveBeenCalled();
    await expect(h.start(undefined)).resolves.toMatchObject({ success: true });
    expect(h.createSession.mock.calls[0][6]).toBeUndefined();
    expect(h.startSession.mock.calls[0][2]).not.toHaveProperty('initialModelRef');
  });

  test('captures a configured slash-containing model without inheriting the older default', async () => {
    providerCatalog.mockReturnValue([{
      providerName: 'custom_0', displayName: 'internal', models: [{ id: 'family/chosen' }],
    }]);
    const h = setup();
    await expect(h.start(' internal/family/chosen ')).resolves.toMatchObject({ success: true });
    expect(h.createSession.mock.calls[0][6]).toBe('internal/family/chosen');
    expect(h.startSession).toHaveBeenCalledWith('session-1', 'hello', expect.objectContaining({
      initialModelRef: 'internal/family/chosen',
    }));
  });

  test('normalizes a built-in native alias to its configured route before native admission', async () => {
    providerCatalog.mockReturnValue([{
      providerName: 'builtin_models', models: [{ id: 'vendor/chosen' }],
    }]);
    const h = setup();
    await expect(h.start('vendor/chosen')).resolves.toMatchObject({ success: true });
    expect(h.startSession).toHaveBeenCalledWith('session-1', 'hello', expect.objectContaining({
      initialModelRef: 'builtin_models/vendor/chosen',
    }));
  });

  test('pins an external chat model on the first send without a model in app settings', async () => {
    const modelRef = 'team/family/Chat';
    const h = setup({ hasNativeLanguageModel: ref => ref === modelRef });

    await expect(h.start(modelRef, true)).resolves.toMatchObject({ success: true });
    expect(h.startSession).toHaveBeenCalledWith('session-1', 'hello', expect.objectContaining({
      initialModelRef: modelRef,
    }));
    expect(h.nativeSend).toHaveBeenCalledOnce();
  });

  test.each([false, true])('rejects an unavailable external route despite a built-in alias (removed during preparation: %s)', async (removedDuringPreparation) => {
    const modelRef = 'team/family/Chat';
    providerCatalog.mockReturnValue([
      { providerName: 'builtin_models', models: [{ id: modelRef }] },
    ]);
    let externalAvailable = removedDuringPreparation;
    const h = setup({
      duringPreparation: () => { externalAvailable = false; },
      hasNativeLanguageModel: ref => externalAvailable && ref === modelRef,
    });

    await expect(h.start(modelRef, true)).resolves.toMatchObject({ success: false });
    expect(h.startSession).toHaveBeenCalledTimes(removedDuringPreparation ? 1 : 0);
    expect(h.nativeSend).not.toHaveBeenCalled();
  });

  test('preserves an exact provider route when a built-in native alias has the same spelling', async () => {
    providerCatalog.mockReturnValue([
      { providerName: 'builtin_models', models: [{ id: 'vendor/chosen' }] },
      { providerName: 'vendor', models: [{ id: 'chosen' }] },
    ]);
    const h = setup();
    await expect(h.start('vendor/chosen')).resolves.toMatchObject({ success: true });
    expect(h.startSession).toHaveBeenCalledWith('session-1', 'hello', expect.objectContaining({
      initialModelRef: 'vendor/chosen',
    }));
  });

  test.each([null, 12, '', ' ', 'unqualified'])('rejects an invalid model selection before preparation: %j', async model => {
    const h = setup();
    await expect(h.start(model)).resolves.toMatchObject({ success: false });
    expect(h.ensureEngineRunning).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.startSession).not.toHaveBeenCalled();
  });

  test('rejects a removed or credential-unavailable model rather than using a fallback', async () => {
    providerCatalog.mockReturnValue([{
      providerName: 'internal', models: [{ id: 'available' }],
    }]);
    const h = setup();
    await expect(h.start('internal/removed')).resolves.toMatchObject({ success: false });
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.startSession).not.toHaveBeenCalled();
  });

  test('rechecks the current catalog and credentials at the final native send boundary', async () => {
    providerCatalog.mockReturnValue([{
      providerName: 'internal', models: [{ id: 'chosen' }],
    }]);
    const h = setup({ duringPreparation: () => providerCatalog.mockReturnValue([]) });
    await expect(h.start('internal/chosen')).resolves.toMatchObject({ success: false });
    expect(h.createSession).toHaveBeenCalledOnce();
    expect(h.nativeSend).not.toHaveBeenCalled();
  });
});

describe('worktree first-message admission', () => {
  const setup = (
    rendererDispatch = false,
    bindInitialRecordingReference?: (sessionId: string, workspaceRoot: string) => Promise<boolean>,
  ) => {
    const created = session('ask');
    const root = path.join(temporaryDirectory, 'native-worktrees', 'task-1');
    const frame = { url: 'http://127.0.0.1:43127/' };
    const sender = Object.assign(new EventEmitter(), {
      mainFrame: frame,
      getURL: () => frame.url,
      isDestroyed: () => false,
    });
    const window = { webContents: sender, isDestroyed: () => false };
    const event = { sender, senderFrame: frame };
    let resolveCreation!: (value: unknown) => void;
    const nativeCreation = new Promise(resolve => {
      resolveCreation = resolve;
    });
    const requestGateway = vi.fn((method: string) =>
      method === 'sessions.create' ? nativeCreation : Promise.resolve({ ok: true, deleted: true }),
    );
    const store = {
      getConfig: () => ({ workingDirectory: workspaceRoot, permissionMode: 'ask' }),
      getAgent: () => ({ enabled: true, model: '' }),
      createSession: () => created,
      getSession: () => created,
      getSessionRunByClientTurnId: () => undefined,
      updateSession: vi.fn((_id: string, changes: Partial<CoworkSession>) =>
        Object.assign(created, changes),
      ),
      bindNativeSession: vi.fn((_id: string, key: string) => {
        created.nativeSessionKey = key;
      }),
      deleteSession: vi.fn(),
    };
    const startSession = vi.fn(
      async (_id: string, _prompt: string, options: { onAccepted: () => void }) => {
        options.onAccepted();
      },
    );
    const stopSession = vi.fn().mockResolvedValue(undefined);
    registerCoworkSessionExecutionHandlers({
      getMainWindow: () => window as never,
      bindInitialRecordingReference,
      ensureEngineRunning: vi.fn().mockResolvedValue({ phase: 'running' }),
      getCoworkStore: () => store as unknown as CoworkStore,
      getCoworkEngineRouter: () => ({ startSession, stopSession }) as unknown as CoworkEngineRouter,
      waitForConfigUpdates: async () => {},
      getEngineNotReadyResponse: vi.fn(),
      requestGateway: requestGateway as <T>(method: string, params?: unknown) => Promise<T>,
    });
    const resolve = () =>
      resolveCreation({
        key: 'agent:main:justdo:session-1',
        sessionId: 'native-1',
        entry: { sessionRoot: root, permissionMode: 'guarded', worktree: { id: 'tree-1' } },
        worktree: { id: 'tree-1', path: root },
      });
    const start = (gatewayPrompt?: string) =>
      handlers.get('cowork:session:start')!(
        event,
        {
          prompt: 'work independently',
          worktree: true,
          rendererDispatch,
          clientTurnId: 'worktree-client-1',
          gatewayPrompt,
        },
      ) as Promise<{ worktreeInitialCommit?: WorktreeInitialCommitOffer }>;
    return { start, resolve, requestGateway, store, startSession, root, event };
  };

  const rejectUnbornRepository = () => Object.assign(
    new Error(`git checkout has no commits:  ${workspaceRoot}. Create an initial commit, then retry.`),
    { gatewayCode: 'INVALID_REQUEST' },
  );

  test('waits for worktree preparation and sends the first message in the confirmed checkout', async () => {
    const fixture = setup();
    const pending = fixture.start();
    await vi.waitFor(() => expect(fixture.requestGateway).toHaveBeenCalled());
    expect(fixture.startSession).not.toHaveBeenCalled();
    fixture.resolve();
    await expect(pending).resolves.toMatchObject({ success: true, session: { cwd: fixture.root } });
    expect(fixture.startSession).toHaveBeenCalledWith(
      'session-1',
      'work independently',
      expect.objectContaining({ workspaceRoot: fixture.root }),
    );
  });

  test('explains how to proceed when the selected repository has no commits', async () => {
    const fixture = setup();
    fixture.requestGateway
      .mockRejectedValueOnce(rejectUnbornRepository())
      .mockResolvedValueOnce({ session: null });

    await expect(fixture.start()).resolves.toMatchObject({
      success: false,
      error: t('worktreeRepositoryNoCommits'),
    });
    expect(fixture.store.deleteSession).toHaveBeenCalledWith('session-1');
    expect(fixture.startSession).not.toHaveBeenCalled();
  });

  test('uses the confirmed initial commit as the checkout base without a remote', async () => {
    const fixture = setup(true);
    const git = (...args: string[]) => execFileSync('git', ['-C', workspaceRoot, ...args], {
      encoding: 'utf8',
    }).trim();
    fs.mkdirSync(workspaceRoot);
    git('init', '--quiet', '--template=');
    fs.writeFileSync(path.join(workspaceRoot, 'include.txt'), 'included');
    fs.writeFileSync(path.join(workspaceRoot, 'later.txt'), 'later');
    fixture.requestGateway
      .mockRejectedValueOnce(rejectUnbornRepository())
      .mockResolvedValueOnce({ session: null });

    const result = await fixture.start();
    expect(result).toMatchObject({ success: false, worktreeInitialCommit: { files: [
      { path: 'include.txt', staged: false }, { path: 'later.txt', staged: false },
    ] } });
    expect(git('for-each-ref', 'refs/heads')).toBe('');
    const input = { id: result.worktreeInitialCommit!.id, paths: ['include.txt'] };
    const confirm = handlers.get(WorktreeInitialCommitIpc.Confirm)!;
    await expect(confirm({ ...fixture.event, senderFrame: {} }, input)).resolves.toMatchObject({ success: false });
    await expect(confirm(fixture.event, { ...input, paths: ['../outside.txt'] })).resolves.toMatchObject({ success: false });
    expect(git('for-each-ref', 'refs/heads')).toBe('');

    await expect(confirm(fixture.event, input)).resolves.toEqual({ success: true });
    expect(git('ls-tree', '-r', '--name-only', 'HEAD')).toBe('include.txt');
    await expect(confirm(fixture.event, input)).resolves.toMatchObject({ success: false });
    expect(fixture.startSession).not.toHaveBeenCalled();

    fixture.resolve();
    await expect(fixture.start()).resolves.toMatchObject({ success: true });
    expect(fixture.requestGateway).toHaveBeenLastCalledWith('sessions.create', expect.objectContaining({
      cwd: workspaceRoot,
      worktree: true,
      worktreeBaseRef: git('rev-parse', 'HEAD'),
    }));
  });

  test('does not offer a commit when the original native creation cannot be reconciled', async () => {
    const fixture = setup(true);
    fixture.requestGateway
      .mockRejectedValueOnce(rejectUnbornRepository())
      .mockRejectedValueOnce(new Error('Disconnected while describing the session'));

    await expect(fixture.start()).resolves.toEqual({
      success: false,
      error: t('worktreeCreateUnconfirmed'),
    });
    expect(fixture.store.deleteSession).not.toHaveBeenCalled();
    expect(fixture.startSession).not.toHaveBeenCalled();
  });

  test('invalidates the commit offer when its owner cancels the confirmation', async () => {
    const fixture = setup(true);
    fs.mkdirSync(workspaceRoot);
    execFileSync('git', ['init', '--quiet', '--template=', workspaceRoot]);
    fixture.requestGateway
      .mockRejectedValueOnce(rejectUnbornRepository())
      .mockResolvedValueOnce({ session: null });
    const { worktreeInitialCommit } = await fixture.start();
    expect(worktreeInitialCommit).toBeDefined();
    handlers.get(WorktreeInitialCommitIpc.Dismiss)!(fixture.event, worktreeInitialCommit!.id);

    await expect(handlers.get(WorktreeInitialCommitIpc.Confirm)!(fixture.event, {
      id: worktreeInitialCommit!.id,
      paths: [],
    })).resolves.toMatchObject({ success: false });
    expect(fixture.event.sender.listenerCount('did-start-navigation')).toBe(0);
  });

  test('cleans a cancelled native creation without submitting a message', async () => {
    const fixture = setup();
    const pending = fixture.start();
    await vi.waitFor(() => expect(fixture.requestGateway).toHaveBeenCalled());
    await handlers.get(SessionStartIpc.Cancel)!({}, { clientTurnId: 'worktree-client-1' });
    fixture.resolve();
    await expect(pending).resolves.toMatchObject({ success: false, cancelled: true });
    expect(fixture.requestGateway).toHaveBeenCalledWith('sessions.delete', {
      key: 'agent:main:justdo:session-1',
      deleteTranscript: true,
    });
    expect(fixture.store.deleteSession).toHaveBeenCalledWith('session-1');
    expect(fixture.startSession).not.toHaveBeenCalled();
  });

  test('discards a confirmed checkout when cancelled during recording reference validation', async () => {
    let finishBinding!: (bound: boolean) => void;
    const bind = vi.fn(() => new Promise<boolean>(resolve => { finishBinding = resolve; }));
    const fixture = setup(true, bind);
    const pending = fixture.start(composeBrowserGatewayPrompt('work independently', [], {
      id: 'recording', sessionId: '__home__', profile: 'embedded', title: 'Recording', note: '',
      startedAt: 0, steps: [], images: [],
      recordingRef: { recordingId: 'rec-7m4k9q2x8d', revision: 'rev-a13f70b21c4d', requestCount: 1 },
    }));
    fixture.resolve();
    await vi.waitFor(() => expect(bind).toHaveBeenCalledOnce());
    await handlers.get(SessionStartIpc.Cancel)!(fixture.event, { clientTurnId: 'worktree-client-1' });
    finishBinding(false);

    await expect(pending).resolves.toEqual({ success: false, cancelled: true });
    expect(fixture.requestGateway).toHaveBeenCalledWith('sessions.delete', {
      key: 'agent:main:justdo:session-1', deleteTranscript: true,
    });
    expect(fixture.store.deleteSession).toHaveBeenCalledWith('session-1');
    expect(fixture.startSession).not.toHaveBeenCalled();
  });

  test('discards a confirmed checkout when cancelled before the renderer handoff', async () => {
    const fixture = setup(true);
    let finishPreparation!: () => void;
    fixture.startSession.mockImplementationOnce((_id, _prompt, options) =>
      new Promise<void>(resolve => {
        finishPreparation = () => {
          const handoff = (options as unknown as {
            dispatchChatSend: (params: Record<string, unknown>, prepared: { sessionKey: string }) => unknown;
          }).dispatchChatSend;
          expect(() => handoff({}, { sessionKey: 'agent:main:justdo:session-1' }))
            .toThrow(t('coworkInitialDispatchCancelled'));
          resolve();
        };
      }),
    );
    const pending = fixture.start();
    fixture.resolve();
    await vi.waitFor(() => expect(fixture.startSession).toHaveBeenCalledOnce());
    await handlers.get(SessionStartIpc.Cancel)!(fixture.event, { clientTurnId: 'worktree-client-1' });

    await expect(pending).resolves.toEqual({ success: false, cancelled: true });
    expect(fixture.requestGateway).toHaveBeenCalledWith('sessions.delete', {
      key: 'agent:main:justdo:session-1',
      deleteTranscript: true,
    });
    finishPreparation();
  });
});

describe('initial admission cancellation', () => {
  const setup = (preparation?: 'config' | 'engine') => {
    let timing:
      | { id: string; sessionId: string; clientTurnId: string; startedAt: number; state: string }
      | undefined;
    const createdSession = session('ask');
    const createSession = vi.fn(() => createdSession);
    const startSession = vi.fn(() => new Promise<void>(() => undefined));
    const stopSession = vi.fn().mockResolvedValue(undefined);
    const cancelLaunch = vi.fn().mockResolvedValue(undefined);
    const store = {
      getConfig: () => ({ workingDirectory: workspaceRoot, permissionMode: 'ask' }),
      getAgent: () => ({ enabled: true, model: '' }),
      createSession,
      updateSession: vi.fn(),
      getSession: () => createdSession,
      getSessionRunByClientTurnId: () => timing,
      getLatestSessionRun: vi.fn(() => timing),
      beginSessionRun: (input: { sessionId: string; clientTurnId: string; startedAt: number }) => {
        timing = { ...input, id: 'receipt-1', state: 'running' };
        return timing;
      },
      finishSessionRun: vi.fn((_id: string, state: string) => {
        if (timing) timing = { ...timing, state };
        return timing;
      }),
    };
    const ensureEngineRunning = vi.fn(() =>
      preparation === 'engine'
        ? new Promise<never>(() => undefined)
        : Promise.resolve({ phase: 'running' as const, message: '' }),
    );
    registerCoworkSessionExecutionHandlers({
      getSubmissionParticipant: () => ({ cancel: cancelLaunch }) as unknown as BehaviorSubmissionParticipant,
      ensureEngineRunning: ensureEngineRunning as never,
      waitForConfigUpdates: () =>
        preparation === 'config' ? new Promise<void>(() => undefined) : Promise.resolve(),
      getCoworkStore: () => store as unknown as CoworkStore,
      getCoworkEngineRouter: () => ({ startSession, stopSession }) as unknown as CoworkEngineRouter,
      getEngineNotReadyResponse: vi.fn(),
    });
    const start = () =>
      handlers.get('cowork:session:start')!(
        {},
        {
          prompt: 'slow model',
          clientTurnId: 'client-1',
          startedAt: 100,
        },
      ) as Promise<unknown>;
    const cancel = () =>
      handlers.get(SessionStartIpc.Cancel)!({}, { clientTurnId: 'client-1' }) as Promise<unknown>;
    return {
      start,
      cancel,
      startSession,
      stopSession,
      cancelLaunch,
      createSession,
      store,
      ensureEngineRunning,
    };
  };

  test('cancels an initial run without waiting for a lost admission acknowledgement', async () => {
    const fixture = setup();
    const starting = fixture.start();
    await vi.waitFor(() => expect(fixture.startSession).toHaveBeenCalled());
    await expect(fixture.cancel()).resolves.toEqual({ success: true });
    expect(fixture.stopSession).toHaveBeenCalledWith('session-1', {
      diagnosticUserInitiated: true,
    });
    await expect(starting).resolves.toMatchObject({ success: true, timing: { state: 'aborted' } });
  });

  test.each([false, true])(
    'stops an initial run while plugin guard cancellation is pending (admitted=%s)',
    async admitted => {
      const fixture = setup();
      let finishGuard!: () => void;
      fixture.cancelLaunch.mockImplementation(
        () =>
          new Promise<void>(resolve => {
            finishGuard = resolve;
          }),
      );
      if (admitted) fixture.startSession.mockResolvedValueOnce(undefined);
      const starting = fixture.start();
      await vi.waitFor(() => expect(fixture.startSession).toHaveBeenCalled());
      if (admitted) await starting;
      const stopping = fixture.cancel();
      await vi.waitFor(() =>
        expect(fixture.stopSession).toHaveBeenCalledWith('session-1', {
          diagnosticUserInitiated: true,
        }),
      );
      expect(fixture.cancelLaunch).toHaveBeenCalledWith('session-1', 'client-1');
      await expect(stopping).resolves.toEqual({ success: true });
      await starting;
      finishGuard();
    },
  );

  test.each(['config', 'engine'] as const)(
    'cancels during %s preparation without creating a run',
    async preparation => {
      const fixture = setup(preparation);
      const starting = fixture.start();
      if (preparation === 'engine')
        await vi.waitFor(() => expect(fixture.ensureEngineRunning).toHaveBeenCalled());
      await expect(fixture.cancel()).resolves.toEqual({ success: true });
      await expect(starting).resolves.toEqual({ success: false, cancelled: true });
      expect(fixture.createSession).not.toHaveBeenCalled();
      expect(fixture.startSession).not.toHaveBeenCalled();
    },
  );

  test('keeps uncertain admission cancellable after a failed stop', async () => {
    const fixture = setup();
    fixture.stopSession.mockRejectedValueOnce(new Error('unconfirmed abort'));
    const starting = fixture.start();
    let admitted = false;
    void starting.then(() => {
      admitted = true;
    });
    await vi.waitFor(() => expect(fixture.startSession).toHaveBeenCalled());
    await expect(fixture.cancel()).resolves.toEqual({ success: false, error: 'unconfirmed abort' });
    expect(admitted).toBe(false);
    expect(fixture.store.finishSessionRun).not.toHaveBeenCalled();
    await expect(fixture.cancel()).resolves.toEqual({ success: true });
    await expect(starting).resolves.toMatchObject({ timing: { state: 'aborted' } });
  });

  test('rejects an old start cancellation when a different receipt owns the session', async () => {
    const fixture = setup();
    const starting = fixture.start();
    await vi.waitFor(() => expect(fixture.startSession).toHaveBeenCalled());
    await fixture.cancel();
    await starting;
    const timing = fixture.store.getSessionRunByClientTurnId()!;
    timing.state = 'running';
    fixture.store.getLatestSessionRun.mockReturnValue({ ...timing, id: 'new-receipt' });
    fixture.stopSession.mockClear();
    await expect(fixture.cancel()).resolves.toMatchObject({ success: false });
    expect(fixture.stopSession).not.toHaveBeenCalled();
  });
});

describe('cowork session execution permissions', () => {
  beforeEach(() => handlers.clear());

  test('uses the persisted new-session default and ignores a renderer-supplied mode', async () => {
    const createSession = vi.fn().mockReturnValue(session('ask'));
    const store = {
      getConfig: () => ({
        workingDirectory: workspaceRoot,
        executionMode: 'local',
        agentEngine: 'openclaw',
        permissionMode: 'full',
      }),
      createSession,
      updateSession: vi.fn(),
      addMessage: vi.fn(),
      getSession: vi.fn().mockReturnValue(session('ask')),
      listAgents: () => [{ id: 'main', enabled: true, isDefault: true }],
      getAgent: vi.fn().mockReturnValue({ enabled: true, model: 'openai/gpt-5' }),
    } as unknown as CoworkStore;
    const startSession = vi.fn(
      (_sessionId: string, _prompt: string, options?: { onAccepted?: () => void }) => {
        options?.onAccepted?.();
        return new Promise<void>(() => undefined);
      },
    );
    registerCoworkSessionExecutionHandlers({
      ensureEngineRunning: vi.fn().mockResolvedValue({ phase: 'running' }),
      getCoworkStore: () => store,
      getCoworkEngineRouter: () => ({ startSession }) as unknown as CoworkEngineRouter,
      waitForConfigUpdates: vi.fn().mockResolvedValue(undefined),
      getEngineNotReadyResponse: vi.fn(),
    });

    const result = await handlers.get('cowork:session:start')?.(
      {},
      {
        prompt: 'hello',
        gatewayPrompt:
          '<<<EXTERNAL_UNTRUSTED_CONTENT id="0123456789abcdef">>>context<<<END_EXTERNAL_UNTRUSTED_CONTENT id="0123456789abcdef">>>\n\nhello',
        permissionMode: 'ask',
      },
    );
    expect(result).toMatchObject({ success: true });
    expect(createSession.mock.calls[0]?.[5]).toBe('full');
    // Legacy main profile models must not override the composer/application selection.
    expect(createSession.mock.calls[0]?.[6]).toBeUndefined();
    expect(startSession).toHaveBeenCalledWith(
      'session-1',
      '<<<EXTERNAL_UNTRUSTED_CONTENT id="0123456789abcdef">>>context<<<END_EXTERNAL_UNTRUSTED_CONTENT id="0123456789abcdef">>>\n\nhello',
      expect.objectContaining({ workspaceRoot }),
    );
  });

  test('admits image-only first messages and preserves their attachments', async () => {
    const createSession = vi.fn().mockReturnValue(session('ask'));
    const store = {
      getConfig: () => ({
        workingDirectory: workspaceRoot,
        executionMode: 'local',
        agentEngine: 'openclaw',
        permissionMode: 'full',
      }),
      createSession,
      updateSession: vi.fn(),
      addMessage: vi.fn(),
      getSession: vi.fn().mockReturnValue(session('ask')),
      listAgents: () => [{ id: 'main', enabled: true, isDefault: true }],
      getAgent: vi.fn().mockReturnValue({ enabled: true, model: 'openai/gpt-5' }),
    } as unknown as CoworkStore;
    const startSession = vi.fn(
      (_sessionId: string, _prompt: string, options?: { onAccepted?: () => void }) => {
        options?.onAccepted?.();
        return new Promise<void>(() => undefined);
      },
    );
    registerCoworkSessionExecutionHandlers({
      ensureEngineRunning: vi.fn().mockResolvedValue({ phase: 'running' }),
      getCoworkStore: () => store,
      getCoworkEngineRouter: () => ({ startSession }) as unknown as CoworkEngineRouter,
      waitForConfigUpdates: vi.fn().mockResolvedValue(undefined),
      getEngineNotReadyResponse: vi.fn(),
    });

    const result = await handlers.get('cowork:session:start')?.(
      {},
      {
        prompt: '',
        attachments: [{ name: 'image.png', mimeType: 'image/png', base64Data: 'aGVsbG8=' }],
        permissionMode: 'ask',
      },
    );
    expect(result).toMatchObject({ success: true });
    expect(createSession.mock.calls[0]?.[5]).toBe('full');
    // Legacy main profile models must not override the composer/application selection.
    expect(createSession.mock.calls[0]?.[6]).toBeUndefined();
    expect(startSession).toHaveBeenCalledWith(
      'session-1',
      '',
      expect.objectContaining({
        attachments: [{ name: 'image.png', mimeType: 'image/png', base64Data: 'aGVsbG8=' }],
      }),
    );
  });

  test('waits for queued config writes before reading the new-session default', async () => {
    let releaseConfig!: () => void;
    const waitForConfigUpdates = vi.fn(
      () =>
        new Promise<void>(resolve => {
          releaseConfig = resolve;
        }),
    );
    const ensureEngineRunning = vi.fn().mockResolvedValue({ phase: 'running' });
    const createSession = vi.fn().mockReturnValue(session('ask'));
    const store = {
      getConfig: () => ({
        workingDirectory: workspaceRoot,
        executionMode: 'local',
        agentEngine: 'openclaw',
        permissionMode: 'ask',
      }),
      createSession,
      updateSession: vi.fn(),
      addMessage: vi.fn(),
      getSession: vi.fn().mockReturnValue(session('ask')),
      listAgents: () => [{ id: 'main', enabled: true, isDefault: true }],
      getAgent: vi.fn().mockReturnValue({ enabled: true, model: '' }),
    } as unknown as CoworkStore;
    registerCoworkSessionExecutionHandlers({
      ensureEngineRunning,
      getCoworkStore: () => store,
      getCoworkEngineRouter: () =>
        ({ startSession: vi.fn().mockResolvedValue(undefined) }) as unknown as CoworkEngineRouter,
      waitForConfigUpdates,
      getEngineNotReadyResponse: vi.fn(),
    });

    const pending = handlers.get('cowork:session:start')?.(
      {},
      { prompt: 'hello', cwd: workspaceRoot, permissionMode: 'full' },
    ) as Promise<unknown>;
    await Promise.resolve();
    expect(ensureEngineRunning).not.toHaveBeenCalled();

    releaseConfig();
    await expect(pending).resolves.toMatchObject({ success: true });
    expect(createSession.mock.calls[0]?.[5]).toBe('ask');
  });

  test('replays a start request without creating or starting a second session', async () => {
    const existingSession = { ...session('ask'), status: 'running' as const };
    const existingTiming = {
      id: 'timing-1',
      sessionId: existingSession.id,
      clientTurnId: 'turn-1',
      rootRunId: 'run-1',
      startedAt: 1_000,
      state: 'running' as const,
    };
    const createSession = vi.fn();
    const startSession = vi.fn();
    const ensureEngineRunning = vi.fn();
    const store = {
      getSessionRunByClientTurnId: vi.fn().mockReturnValue(existingTiming),
      getSession: vi.fn().mockReturnValue(existingSession),
      createSession,
    } as unknown as CoworkStore;
    registerCoworkSessionExecutionHandlers({
      ensureEngineRunning,
      getCoworkStore: () => store,
      getCoworkEngineRouter: () => ({ startSession }) as unknown as CoworkEngineRouter,
      waitForConfigUpdates: vi.fn().mockResolvedValue(undefined),
      getEngineNotReadyResponse: vi.fn(),
    });

    await expect(
      handlers.get('cowork:session:start')?.(
        {},
        { prompt: 'hello', clientTurnId: 'turn-1', startedAt: 1_000 },
      ),
    ).resolves.toEqual({ success: true, session: existingSession, timing: existingTiming });
    expect(ensureEngineRunning).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
    expect(startSession).not.toHaveBeenCalled();
  });

  test('rejects an empty prompt before creating a session', async () => {
    const createSession = vi.fn();
    const store = {
      getSessionRunByClientTurnId: vi.fn(),
      createSession,
    } as unknown as CoworkStore;
    const ensureEngineRunning = vi.fn();
    registerCoworkSessionExecutionHandlers({
      ensureEngineRunning,
      getCoworkStore: () => store,
      getCoworkEngineRouter: () => ({}) as CoworkEngineRouter,
      waitForConfigUpdates: vi.fn(),
      getEngineNotReadyResponse: vi.fn(),
    });

    await expect(handlers.get('cowork:session:start')?.({}, { prompt: '   ' })).resolves.toEqual({
      success: false,
      error: 'Prompt is required.',
    });
    expect(ensureEngineRunning).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  test.each(['research', 'helper', 'unknown'])(
    'rejects non-main agent %s for user conversations',
    async agentId => {
      const ensureEngineRunning = vi.fn();
      registerCoworkSessionExecutionHandlers({
        ensureEngineRunning,
        getCoworkStore: () => ({ getConfig: () => ({}) }) as CoworkStore,
        getCoworkEngineRouter: () => ({}) as CoworkEngineRouter,
        waitForConfigUpdates: vi.fn(),
        getEngineNotReadyResponse: vi.fn(),
      });

      await expect(
        handlers.get('cowork:session:start')?.({}, { prompt: 'hello', agentId }),
      ).resolves.toEqual({
        success: false,
        error: 'agentUnavailable',
      });
      expect(ensureEngineRunning).not.toHaveBeenCalled();
    },
  );

  test('returns an asynchronous runtime admission failure and preserves the error state', async () => {
    const createdSession = { ...session('ask'), status: 'idle' as const };
    const updateSession = vi.fn((_sessionId: string, updates: Partial<CoworkSession>) =>
      Object.assign(createdSession, updates),
    );
    const store = {
      getConfig: () => ({
        workingDirectory: workspaceRoot,
        executionMode: 'local',
        permissionMode: 'ask',
      }),
      createSession: vi.fn().mockReturnValue(createdSession),
      updateSession,
      getSession: vi.fn().mockImplementation(() => createdSession),
      listAgents: () => [{ id: 'main', enabled: true, isDefault: true }],
      getAgent: vi.fn().mockReturnValue({ enabled: true, model: '' }),
    } as unknown as CoworkStore;
    registerCoworkSessionExecutionHandlers({
      ensureEngineRunning: vi.fn().mockResolvedValue({ phase: 'running' }),
      getCoworkStore: () => store,
      getCoworkEngineRouter: () =>
        ({
          startSession: vi.fn().mockRejectedValue(new Error('gateway unavailable')),
        }) as unknown as CoworkEngineRouter,
      waitForConfigUpdates: vi.fn().mockResolvedValue(undefined),
      getEngineNotReadyResponse: vi.fn(),
    });

    await expect(
      handlers.get('cowork:session:start')?.({}, { prompt: 'hello' }),
    ).resolves.toMatchObject({ success: false, error: 'gateway unavailable' });
    await vi.waitFor(() =>
      expect(updateSession).toHaveBeenCalledWith(createdSession.id, { status: 'error' }),
    );
    expect(createdSession.status).toBe('error');
  });
});

test.each([undefined, { enabled: false, model: '' }])(
  'rejects an unavailable selected role before persisting a session',
  async agent => {
    const createSession = vi.fn();
    registerCoworkSessionExecutionHandlers({
      ensureEngineRunning: vi.fn().mockResolvedValue({ phase: 'running' }),
      getCoworkStore: () =>
        ({
          getConfig: () => ({ workingDirectory: workspaceRoot }),
          getAgent: () => agent,
          createSession,
        }) as unknown as CoworkStore,
      getCoworkEngineRouter: () => ({ startSession: vi.fn() }) as unknown as CoworkEngineRouter,
      waitForConfigUpdates: async () => {},
      getEngineNotReadyResponse: vi.fn(),
    });
    await expect(
      handlers.get('cowork:session:start')?.({}, { prompt: 'hello', agentId: 'main' }),
    ).resolves.toMatchObject({ success: false, error: 'agentUnavailable' });
    expect(createSession).not.toHaveBeenCalled();
  },
);

test('uses main even when a specialist was previously configured as the default', async () => {
  const created = { ...session('ask'), agentId: 'main' };
  const createSession = vi.fn().mockReturnValue(created);
  const startSession = vi.fn().mockResolvedValue(undefined);
  registerCoworkSessionExecutionHandlers({
    ensureEngineRunning: vi.fn().mockResolvedValue({ phase: 'running' }),
    getCoworkStore: () =>
      ({
        getConfig: () => ({ workingDirectory: workspaceRoot }),
        listAgents: () => [{ id: 'research', enabled: true, isDefault: true }],
        getAgent: () => ({ enabled: true, model: '' }),
        createSession,
        getSession: () => created,
        updateSession: vi.fn(),
      }) as unknown as CoworkStore,
    getCoworkEngineRouter: () => ({ startSession }) as unknown as CoworkEngineRouter,
    waitForConfigUpdates: async () => {},
    getEngineNotReadyResponse: vi.fn(),
  });
  await expect(
    handlers.get('cowork:session:start')?.({}, { prompt: 'hello' }),
  ).resolves.toMatchObject({ success: true });
  expect(createSession.mock.calls[0][4]).toBe('main');
  expect(startSession).toHaveBeenCalledWith(
    created.id,
    'hello',
    expect.objectContaining({ agentId: 'main', workspaceRoot: createSession.mock.calls[0][1] }),
  );
});

test('rejects a direct conversation with a peer before preparing any runtime', async () => {
  const ensureEngineRunning = vi.fn();
  const getCoworkStore = vi.fn(
    () => ({ getConfig: () => ({ allowMainAgentSwitch: false }) }) as CoworkStore,
  );
  registerCoworkSessionExecutionHandlers({
    ensureEngineRunning,
    getCoworkStore,
    getCoworkEngineRouter: vi.fn(),
    waitForConfigUpdates: vi.fn(),
    getEngineNotReadyResponse: vi.fn(),
  });
  await expect(
    handlers.get('cowork:session:start')?.({}, { prompt: 'hello', agentId: 'research' }),
  ).resolves.toMatchObject({ success: false, error: 'agentUnavailable' });
  expect(ensureEngineRunning).not.toHaveBeenCalled();
  expect(getCoworkStore).toHaveBeenCalled();
});

test.each([
  { enabled: true, deletedAt: undefined, allowed: true },
  { enabled: false, deletedAt: undefined, allowed: false },
  { enabled: true, deletedAt: 123, allowed: false },
])(
  'routes an opted-in specialist only when available: %j',
  async ({ enabled, deletedAt, allowed }) => {
    const created = { ...session('ask'), agentId: 'research' };
    const createSession = vi.fn().mockReturnValue(created);
    const startSession = vi.fn().mockResolvedValue(undefined);
    registerCoworkSessionExecutionHandlers({
      ensureEngineRunning: vi.fn().mockResolvedValue({ phase: 'running' }),
      getCoworkStore: () =>
        ({
          getConfig: () => ({ workingDirectory: workspaceRoot, allowMainAgentSwitch: true }),
          getAgent: () => ({ enabled, deletedAt, model: 'provider/research-model' }),
          createSession,
          getSession: () => created,
          updateSession: vi.fn(),
        }) as unknown as CoworkStore,
      getCoworkEngineRouter: () => ({ startSession }) as unknown as CoworkEngineRouter,
      waitForConfigUpdates: async () => {},
      getEngineNotReadyResponse: vi.fn(),
    });
    const result = await handlers.get('cowork:session:start')?.(
      {},
      { prompt: 'hello', agentId: 'research' },
    );
    if (!allowed) {
      expect(result).toEqual({ success: false, error: 'agentUnavailable' });
      expect(createSession).not.toHaveBeenCalled();
      expect(startSession).not.toHaveBeenCalled();
      return;
    }
    expect(result).toMatchObject({ success: true, session: { agentId: 'research' } });
    expect(createSession.mock.calls[0][4]).toBe('research');
    expect(createSession.mock.calls[0][6]).toBe('provider/research-model');
    expect(startSession).toHaveBeenCalledWith(
      created.id,
      'hello',
      expect.objectContaining({
        agentId: 'research',
        workspaceRoot: createSession.mock.calls[0][1],
      }),
    );
  },
);

describe('homepage App adoption at first-message admission', () => {
  const input = {
    prompt: 'Summarize my current drawing',
    rendererDispatch: true,
    clientTurnId: 'fixture-first-send',
    appWorkspaceRequestId: '12345678-1234-1234-1234-123456789abc',
  };
  const setup = async (fails = false, launch?: Partial<BehaviorSubmissionParticipant>) => {
    const cwd = path.join(temporaryDirectory, 'first-send-fixture');
    const frame = { url: 'http://127.0.0.1:43127/' };
    const owner = Object.assign(new EventEmitter(), {
      mainFrame: frame,
      getURL: () => frame.url,
      isDestroyed: () => false,
    });
    const row = session('auto');
    row.cwd = cwd;
    const createSession = vi.fn((...args: unknown[]) => ({
      ...row,
      id: (args[9] as string | undefined) ?? 'standalone-chat',
    }));
    let persisted = row;
    const store = {
      getConfig: () => ({ workingDirectory: cwd, permissionMode: 'auto' }),
      getAgent: () => ({ enabled: true, model: '' }),
      getSessionRunByClientTurnId: () => undefined,
      createSession: (...args: unknown[]) => (persisted = createSession(...args)),
      getSession: () => persisted,
      updateSession: vi.fn(),
    };
    const native = {
      sessionId: 'native-app',
      lifecycleRevision: 'revision-app',
      sessionRoot: cwd,
      permissionMode: 'workspace',
    };
    let nativeCreated = false;
    const request = vi.fn(async (method: string, raw: unknown) => {
      if (method === 'sessions.create') {
        nativeCreated = true;
        return {
            key: (raw as { key: string }).key,
            sessionId: native.sessionId,
            entry: native,
            runStarted: false,
          };
      }
      return { session: nativeCreated ? native : null };
    });
    const { WorkspaceAppSessions } = await import('../../plugins/mcp/workspaceAppSession');
    const workspaces = new WorkspaceAppSessions({
      getStore: () => store as unknown as CoworkStore,
      waitForStartup: async assertCurrent => { assertCurrent(); },
      request: request as never,
      captureResponseContext: async () => ({ isCurrent: () => true, isResponseError: () => false }),
    });
    const binding = await workspaces.prepare(owner as never, {
      requestId: input.appWorkspaceRequestId,
      cwd,
      agentId: 'main',
    });
    const startSession = vi.fn(
      async (
        _id: string,
        _prompt: string,
        options: { expectedInitialSessionId?: string; onAccepted: () => void },
      ) => {
        if (fails) throw new Error('initial sender unavailable');
        options.onAccepted();
      },
    );
    registerCoworkSessionExecutionHandlers({
      workspaceAppSessions: workspaces,
      getMainWindow: () => ({ webContents: owner, isDestroyed: () => false }) as never,
      ...(launch ? { getSubmissionParticipant: () => launch as BehaviorSubmissionParticipant } : {}),
      ensureEngineRunning: async () => ({ phase: 'running' }) as never,
      getCoworkStore: () => store as unknown as CoworkStore,
      getCoworkEngineRouter: () =>
        ({
          startSession,
          stopSession: vi.fn().mockResolvedValue(undefined),
        }) as unknown as CoworkEngineRouter,
      waitForConfigUpdates: async () => {},
      getEngineNotReadyResponse: vi.fn(),
    });
    const start = (overrides: Partial<typeof input> = {}) =>
      handlers.get('cowork:session:start')!(
        { sender: owner, senderFrame: frame },
        { ...input, ...overrides },
      ) as Promise<Record<string, unknown>>;
    return { start, owner, workspaces, binding, createSession, startSession, request, native };
  };

  test('uses the preview reserved identity and checks its native incarnation before sending', async () => {
    const f = await setup();
    const result = await f.start();
    expect(result).toMatchObject({ success: true, appWorkspaceAdopted: true });
    const created = result.session as CoworkSession;
    expect(f.binding.sessionKey).toBe(`agent:main:justdo:${created.id}`);
    expect(f.createSession).toHaveBeenCalledOnce();
    expect(f.startSession).toHaveBeenCalledExactlyOnceWith(
      created.id,
      input.prompt,
      expect.objectContaining({ expectedInitialSessionId: f.native.sessionId }),
    );
    await f.workspaces.release(f.owner as never, input.appWorkspaceRequestId);
    expect(f.request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
  });

  test('retains the adopted conversation when preparation fails before native send', async () => {
    const f = await setup(true);
    const result = await f.start();
    expect(result).toMatchObject({
      success: false,
      error: 'initial sender unavailable',
      appWorkspaceAdopted: true,
      session: { id: expect.any(String) },
    });
    f.owner.emit('destroyed');
    expect(f.request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
  });

  test('starts a separate chat when the preview native incarnation has changed', async () => {
    const f = await setup();
    f.native.sessionId = 'changed';
    const result = await f.start();
    expect(result).toMatchObject({ success: true, session: { id: 'standalone-chat' } });
    expect(result).not.toHaveProperty('appWorkspaceAdopted');
    expect(f.createSession).toHaveBeenCalledOnce();
    expect(f.startSession).toHaveBeenCalledExactlyOnceWith(
      'standalone-chat',
      input.prompt,
      expect.not.objectContaining({ expectedInitialSessionId: expect.anything() }),
    );
    expect(f.request.mock.calls.filter(([method]) => method === 'sessions.create')).toHaveLength(1);
  });

  test('returns the adopted conversation when plugin preparation is cancelled', async () => {
    let finishRegistration!: () => void;
    const registration = new Promise<void>(resolve => {
      finishRegistration = resolve;
    });
    const launch = {
      register: vi.fn(() => registration),
      cancel: vi.fn().mockResolvedValue(undefined),
    };
    const f = await setup(false, launch as never);
    const starting = f.start({ prompt: appendBehaviorPluginPrompt(input.prompt, 'group') });
    await vi.waitFor(() => expect(launch.register).toHaveBeenCalledOnce());
    await expect(
      handlers.get(SessionStartIpc.Cancel)!({}, { clientTurnId: input.clientTurnId }),
    ).resolves.toMatchObject({ success: true });
    finishRegistration();
    await expect(starting).resolves.toMatchObject({
      success: false,
      cancelled: true,
      session: { id: expect.any(String) },
    });
    expect(f.startSession).not.toHaveBeenCalled();
    f.owner.emit('destroyed');
    expect(f.request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
  });
});
function registerCoworkSessionExecutionHandlers(
  input: Parameters<typeof registerGenericHandlers>[0] & {
    getCollaboration?: () => BehaviorResourceParticipant;
    getSubmissionParticipant?: () => BehaviorSubmissionParticipant;
  },
) {
  const collaboration = input.getCollaboration?.();
  const launch = input.getSubmissionParticipant?.();
  registerGenericHandlers({
    ...input,
    ...(collaboration || launch
      ? { getSessionPlugins: () => behaviorSessionParticipants(collaboration, launch) }
      : {}),
  });
}
