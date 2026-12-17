import { randomUUID } from 'crypto';

import { type CopyCoworkSessionInput, SessionCopyErrorCode } from '../../../shared/cowork/sessionCopy';
import { type ForkCoworkSessionInput, SessionForkErrorCode } from '../../../shared/cowork/sessionFork';
import { normalizeSessionGoal } from '../../../shared/cowork/sessionGoal';
import { toOpenClawSessionPermissionMode } from '../../../shared/security/approvals';
import { assertUnboundSessionExecution } from '../../agents/sessionExecutionPreparation';
import { t } from '../../core/i18n';
import type { CoworkSession, CoworkStore } from '../../data/coworkStore';
import type { CoworkEngineRouter } from '../../engine';
import { buildManagedSessionKey, DEFAULT_MANAGED_AGENT_ID } from '../../openclaw/sessions/openclawSessionKeys';
import { isHistoryWorkspaceAvailable } from './historyWorkspace';
import {
  hasSessionBranchCreationResponse,
  readSessionBranchRunIds,
  recoverFailedSessionBranch,
  type SessionBranchGatewayRequest,
} from './sessionBranching';

type SessionBranchStore = Pick<CoworkStore,
  'getSession' | 'applyHistorySessionDefaults' | 'createSession' | 'markSessionBranchPending' | 'clearSessionBranchPending' |
  'copyTerminalSessionRuns' | 'deleteSession' | 'updateSession'
>;
type SessionBranchRouter = Pick<CoworkEngineRouter,
  'prepareSession' | 'onSessionDeleted'
>;

export interface SessionBranchOperationDependencies {
  getCoworkStore: () => SessionBranchStore;
  getCoworkEngineRouter: () => SessionBranchRouter;
  requestGateway?: SessionBranchGatewayRequest;
  isManagedSession?: (sessionId: string) => boolean | undefined;
}

type SessionBranchOperationResult<ErrorCode> =
  | { success: true; session: CoworkSession }
  | { success: false; session?: CoworkSession; error: string; errorCode?: ErrorCode };

function readBranchSource(store: SessionBranchStore, sessionId: string): CoworkSession | null {
  const source = store.getSession(sessionId);
  return source?.historyBinding && store.applyHistorySessionDefaults(sessionId)
    ? store.getSession(sessionId)
    : source;
}

async function assertBranchSource(
  source: CoworkSession,
  sessionKey: string,
  nativeSession: Record<string, unknown> | null | undefined,
): Promise<void> {
  assertUnboundSessionExecution(nativeSession);
  if (source.historyBinding) {
    if (sessionKey !== source.historyBinding.sessionKey ||
      nativeSession?.sessionId !== source.historyBinding.nativeSessionId)
      throw new Error('The historical source identity changed before creating a branch.');
    if (!(await isHistoryWorkspaceAvailable(source.cwd)))
      throw new Error('The historical workspace is unavailable. Select an existing folder before continuing.');
  }
}

function isGatewayUnavailable(error: unknown, message: string): boolean {
  return error instanceof Error &&
    'gatewayCode' in error &&
    error.gatewayCode === 'UNAVAILABLE' &&
    error.message === message;
}

const clearInheritedSessionGoal = async (
  requestGateway: SessionBranchGatewayRequest,
  options: { sessionKey: string; gatewaySessionId: string; agentId: string },
): Promise<void> => {
  const described = await requestGateway<{
    session?: { sessionId?: unknown; goal?: unknown } | null;
  }>('sessions.describe', { key: options.sessionKey });
  if (!described.session) {
    throw new Error('OpenClaw did not return the copied session for Goal verification.');
  }
  if (described.session.sessionId !== options.gatewaySessionId) {
    throw new Error('The copied session identity changed during Goal verification.');
  }
  if (described.session.goal === undefined || described.session.goal === null) return;
  const goal = normalizeSessionGoal(described.session.goal);
  if (!goal) throw new Error('OpenClaw returned invalid Goal metadata on the copied session.');
  const gatewaySessionId = options.gatewaySessionId;
  const operationId = randomUUID();
  const cleared = await requestGateway<{
    operationId?: unknown;
    action?: unknown;
    sessionId?: unknown;
    goalId?: unknown;
    status?: unknown;
  }>('sessions.goal.clear', {
    sessionKey: options.sessionKey,
    agentId: options.agentId,
    sessionId: gatewaySessionId,
    goalId: goal.id,
    operationId,
    issuedAtMs: Date.now(),
  });
  if (
    cleared.operationId !== operationId ||
    cleared.action !== 'clear' ||
    cleared.sessionId !== gatewaySessionId ||
    cleared.goalId !== goal.id ||
    cleared.status !== 'cleared'
  ) {
    throw new Error('OpenClaw did not confirm that the copied Goal was cleared.');
  }
  const verified = await requestGateway<{
    session?: { sessionId?: unknown; goal?: unknown } | null;
  }>('sessions.describe', { key: options.sessionKey });
  if (
    !verified.session ||
    verified.session.sessionId !== gatewaySessionId ||
    (verified.session.goal !== undefined && verified.session.goal !== null)
  ) {
    throw new Error('OpenClaw did not clear Goal metadata from the copied session.');
  }
};

export async function copyCoworkSession(
  { getCoworkStore, getCoworkEngineRouter, requestGateway, isManagedSession }: SessionBranchOperationDependencies,
  input: CopyCoworkSessionInput,
): Promise<SessionBranchOperationResult<SessionCopyErrorCode>> {
  const { sessionId: sourceSessionId, title } = input;
  const store = getCoworkStore();
  const router = getCoworkEngineRouter();
  const source = readBranchSource(store, sourceSessionId);
  if (!source) {
    return { success: false, errorCode: SessionCopyErrorCode.SourceUnavailable, error: 'Source session not found.' };
  }
  if (source.executionSelection) {
    return { success: false, errorCode: SessionCopyErrorCode.SourceRestricted, error: t('agentExecutionBranchUnavailable') };
  }
  if (source.branchCreationPending) {
    return { success: false, errorCode: SessionCopyErrorCode.SourceUnavailable, error: t('coworkBranchCreationPending') };
  }
  if (source.nativeSessionKey && !source.historyBinding) {
    return { success: false, errorCode: SessionCopyErrorCode.SourceRestricted, error: t('nativeBoundSessionCopyUnavailable') };
  }
  if (isManagedSession?.(sourceSessionId)) {
    return { success: false, errorCode: SessionCopyErrorCode.SourceRestricted, error: 'collaborationCopyUnavailable' };
  }
  if (!requestGateway) {
    return {
      success: false,
      errorCode: SessionCopyErrorCode.GatewayUnavailable,
      error: 'OpenClaw Gateway session copy is unavailable.',
    };
  }

  let copiedSession: ReturnType<CoworkStore['createSession']> | null = null;
  let copiedSessionKey = '';
  let creationResponseReceived = false;
  let creationRequestIssued = false;
  try {
    const parentSessionKey =
      source.nativeSessionKey ||
      buildManagedSessionKey(sourceSessionId, source.agentId || DEFAULT_MANAGED_AGENT_ID);
    const describeSource = () => requestGateway<{ session?: Record<string, unknown> | null }>(
      'sessions.describe',
      { key: parentSessionKey },
    );
    const { session: nativeSource } = await describeSource();
    await assertBranchSource(source, parentSessionKey, nativeSource);
    const nativeSourceId = typeof nativeSource?.sessionId === 'string'
      ? nativeSource.sessionId
      : undefined;
    const completedPrefix = nativeSource?.hasActiveRun === true && !!nativeSourceId;
    copiedSession = store.createSession(
      title,
      source.cwd,
      source.executionMode,
      source.activeSkillIds,
      source.agentId,
      source.permissionMode,
      source.modelRef,
      undefined, undefined, undefined, { captureExecutionDefault: false },
    );
    copiedSessionKey = buildManagedSessionKey(
      copiedSession.id,
      copiedSession.agentId || DEFAULT_MANAGED_AGENT_ID,
    );
    store.markSessionBranchPending(copiedSession.id);
    creationRequestIssued = true;
    const createInput = {
      key: copiedSessionKey,
      parentSessionKey,
      fork: true,
      cwd: source.cwd,
      permissionMode: toOpenClawSessionPermissionMode(source.permissionMode),
      ...(completedPrefix ? { forkFrom: 'last-completed' } : {}),
    };
    type CreatedSession = {
      key?: unknown;
      sessionId?: unknown;
      entry?: { sessionId?: unknown; forkSource?: { sessionId?: unknown; sessionKey?: unknown } };
    };
    let expectedSourceId = completedPrefix ? nativeSourceId : source.historyBinding?.nativeSessionId;
    let created: CreatedSession;
    try {
      created = await requestGateway<CreatedSession>('sessions.create', createInput);
    } catch (error) {
      // This specific response precedes native creation. A lost response
      // still belongs to branch recovery.
      if (
        completedPrefix ||
        !isGatewayUnavailable(error, `Parent session ${parentSessionKey} is still active; try again in a moment.`)
      ) throw error;

      creationRequestIssued = false;
      const { session } = await describeSource();
      if (
        !nativeSourceId ||
        session?.sessionId !== nativeSourceId ||
        session.lifecycleRevision !== nativeSource?.lifecycleRevision
      ) throw new Error('The source session identity changed before the copy could be confirmed.');
      assertUnboundSessionExecution(session);
      expectedSourceId = nativeSourceId;
      creationRequestIssued = true;
      created = await requestGateway<CreatedSession>('sessions.create', {
        ...createInput,
        forkFrom: 'last-completed',
      });
    }
    creationResponseReceived = true;
    const gatewaySessionId =
      typeof created.sessionId === 'string'
        ? created.sessionId.trim()
        : typeof created.entry?.sessionId === 'string'
          ? created.entry.sessionId.trim()
          : '';
    const returnedKey = typeof created.key === 'string' ? created.key.trim() : copiedSessionKey;
    if (!gatewaySessionId || returnedKey !== copiedSessionKey) {
      throw new Error('OpenClaw did not create the requested copied session.');
    }
    if (expectedSourceId &&
      (created.entry?.forkSource?.sessionId !== expectedSourceId ||
        created.entry.forkSource.sessionKey !== parentSessionKey))
      throw new Error('OpenClaw did not confirm the source identity of the copied session.');
    // Adopting the explicit key verifies the copied workspace and permission
    // boundary and records the runtime key in the adapter cache.
    const prepared = await router.prepareSession(copiedSession.id, {
      pendingBranchPreparation: true,
    });
    if (
      prepared.sessionKey !== copiedSessionKey ||
      prepared.gatewaySessionId !== gatewaySessionId
    ) {
      throw new Error('The copied session identity changed during preparation.');
    }
    const copiedRunIds = await readSessionBranchRunIds(
      requestGateway,
      copiedSessionKey,
      gatewaySessionId,
    );
    await clearInheritedSessionGoal(requestGateway, {
      sessionKey: copiedSessionKey,
      gatewaySessionId,
      agentId: copiedSession.agentId || DEFAULT_MANAGED_AGENT_ID,
    });
    if (isManagedSession?.(sourceSessionId))
      throw new Error('collaborationCopyUnavailable');
    store.copyTerminalSessionRuns(source.id, copiedSession.id, copiedRunIds);
    store.clearSessionBranchPending(copiedSession.id);
    return { success: true, session: copiedSession };
  } catch (error) {
    const creationAcknowledged = creationResponseReceived || hasSessionBranchCreationResponse(error);
    const retainedSession =
      copiedSession && copiedSessionKey
        ? await recoverFailedSessionBranch({
            requestGateway,
            store,
            router,
            session: copiedSession,
            sessionKey: copiedSessionKey,
            creationResponseReceived: creationAcknowledged,
            creationRequestIssued,
          })
        : undefined;
    return {
      success: false,
      ...(retainedSession ? { session: retainedSession } : {}),
      errorCode: creationRequestIssued && !creationAcknowledged
        ? SessionCopyErrorCode.CreationUnconfirmed
        : creationResponseReceived ? SessionCopyErrorCode.PreparationFailed : undefined,
      error: error instanceof Error ? error.message : 'Failed to copy session.',
    };
  }
}

export async function forkCoworkSession(
  { getCoworkStore, getCoworkEngineRouter, requestGateway, isManagedSession }: SessionBranchOperationDependencies,
  input: ForkCoworkSessionInput,
): Promise<SessionBranchOperationResult<SessionForkErrorCode>> {
  const { sessionId: sourceSessionId, title, entryId } = input;
  const store = getCoworkStore();
  const router = getCoworkEngineRouter();
  const source = readBranchSource(store, sourceSessionId);
  if (!source) return { success: false, error: 'Source session not found.' };
  if (source.executionSelection) return { success: false, error: t('agentExecutionBranchUnavailable') };
  if (source.branchCreationPending)
    return { success: false, error: t('coworkBranchCreationPending') };
  if (source.nativeSessionKey && !source.historyBinding)
    return { success: false, error: t('nativeBoundSessionCopyUnavailable') };
  if (!requestGateway) {
    return { success: false, error: 'OpenClaw Gateway session fork is unavailable.' };
  }
  if (isManagedSession?.(sourceSessionId))
    return { success: false, error: 'collaborationCopyUnavailable' };

  const sourceSessionKey =
    source.nativeSessionKey ||
    buildManagedSessionKey(sourceSessionId, source.agentId || DEFAULT_MANAGED_AGENT_ID);

  let forkedSession: ReturnType<CoworkStore['createSession']> | null = null;
  let forkedSessionKey = '';
  let creationResponseReceived = false;
  let creationRequestIssued = false;
  try {
    const sourceRouting = await requestGateway<{ session?: Record<string, unknown> | null }>(
      'sessions.describe', { key: sourceSessionKey, agentId: source.agentId || DEFAULT_MANAGED_AGENT_ID },
    );
    await assertBranchSource(source, sourceSessionKey, sourceRouting.session);
    forkedSession = store.createSession(
      title,
      source.cwd,
      source.executionMode,
      source.activeSkillIds,
      source.agentId,
      source.permissionMode,
      source.modelRef,
      { sessionId: source.id, title: source.title, entryId },
      undefined, undefined, { captureExecutionDefault: false },
    );
    forkedSessionKey = buildManagedSessionKey(
      forkedSession.id,
      forkedSession.agentId || DEFAULT_MANAGED_AGENT_ID,
    );
    store.markSessionBranchPending(forkedSession.id);
    creationRequestIssued = true;
    const forked = await requestGateway<{ sessionKey?: unknown }>('sessions.fork', {
      sessionKey: sourceSessionKey,
      agentId: source.agentId || DEFAULT_MANAGED_AGENT_ID,
      entryId,
      targetKey: forkedSessionKey,
      includeEntry: true,
    });
    creationResponseReceived = true;
    const returnedKey = typeof forked.sessionKey === 'string' ? forked.sessionKey.trim() : '';
    if (returnedKey !== forkedSessionKey) {
      throw new Error('OpenClaw did not create the requested forked session.');
    }

    const described = await requestGateway<{
      session?: {
        sessionId?: unknown;
        forkSource?: { sessionKey?: unknown; sessionId?: unknown; entryId?: unknown };
      } | null;
    }>(
      'sessions.describe',
      { key: forkedSessionKey },
    );
    const gatewaySessionId = described.session?.sessionId;
    if (typeof gatewaySessionId !== 'string' || !gatewaySessionId.trim()) {
      throw new Error('OpenClaw did not return the forked session identity.');
    }
    if (source.historyBinding &&
      (described.session?.forkSource?.sessionId !== source.historyBinding.nativeSessionId ||
        described.session.forkSource.sessionKey !== sourceSessionKey ||
        described.session.forkSource.entryId !== entryId))
      throw new Error('OpenClaw did not confirm the historical source identity of the forked session.');
    const prepared = await router.prepareSession(forkedSession.id, {
      pendingBranchPreparation: true,
    });
    if (
      prepared.sessionKey !== forkedSessionKey ||
      prepared.gatewaySessionId !== gatewaySessionId
    ) {
      throw new Error('The forked session identity changed during preparation.');
    }
    const nativeRunIds = await readSessionBranchRunIds(
      requestGateway,
      forkedSessionKey,
      gatewaySessionId,
      entryId,
    );
    await clearInheritedSessionGoal(requestGateway, {
      sessionKey: forkedSessionKey,
      gatewaySessionId,
      agentId: forkedSession.agentId || DEFAULT_MANAGED_AGENT_ID,
    });
    if (isManagedSession?.(sourceSessionId))
      throw new Error('collaborationCopyUnavailable');
    store.copyTerminalSessionRuns(source.id, forkedSession.id, nativeRunIds);
    store.clearSessionBranchPending(forkedSession.id);
    return { success: true, session: forkedSession };
  } catch (error) {
    const sourceBusy = creationRequestIssued && !creationResponseReceived &&
      isGatewayUnavailable(error, 'Fork is unavailable while the agent is working.');
    const retainedSession =
      forkedSession && forkedSessionKey
        ? await recoverFailedSessionBranch({
            requestGateway,
            store,
            router,
            session: forkedSession,
            sessionKey: forkedSessionKey,
            creationResponseReceived:
              creationResponseReceived || hasSessionBranchCreationResponse(error),
            creationRequestIssued: creationRequestIssued && !sourceBusy,
          })
        : undefined;
    return {
      success: false,
      ...(retainedSession ? { session: retainedSession } : {}),
      ...(sourceBusy ? { errorCode: SessionForkErrorCode.SourceBusy } : {}),
      error: error instanceof Error ? error.message : 'Failed to fork session.',
    };
  }
}
