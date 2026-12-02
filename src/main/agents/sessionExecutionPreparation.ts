import { isAbsolute } from 'node:path';

import {
  parseSessionPolicyOwnerSnapshot,
  SESSION_POLICY_OWNER_METHOD,
} from '../../../plugins/extensions/runtime-services/sdk/session-policy-owner';
import { AgentExecutionUseCase } from '../../shared/agents/agentExecutionAvailability';
import {
  AgentExecutionRuntimeId,
  type ExecutionBindingConfirmation,
  getAgentExecutionRuntimeDefinition,
  readSessionExecutionEvidence,
  type SessionExecutionBindingMetadata,
  SessionExecutionPreparationState,
} from '../../shared/agents/agentExecutionSelection';
import { isNativeAcpSessionKey } from '../../shared/openclaw/acpSessionKey';
import type { CoworkSession,CoworkStore } from '../data/coworkStore';
import { areWorkspacePathsEquivalent } from '../engine/openclaw/runtimeAdapterSupport';
import { prepareAcpSessionModel } from './acpSessionModel';

type Request = <T>(method: string, params: Record<string, unknown>, options?: { timeoutMs: number }) => Promise<T>;
export interface PreparedSessionExecution {
  runtimeId: string;
  modelRef: string;
  existingEntry?: Record<string, unknown>;
  isCurrent(): boolean;
  confirm(result: { key?: unknown; entry?: Record<string, unknown> }): void;
  markCreationUnknown(): void;
}

/** Imported/branched metadata does not grant a managed ACP execution binding. */
export function assertUnboundSessionExecution(entry: Record<string, unknown> | null | undefined): void {
  if (!entry) return;
  const runtime = entry.agentRuntimeOverride;
  const projected = entry.agentRuntime && typeof entry.agentRuntime === 'object'
    ? (entry.agentRuntime as { id?: unknown }).id : undefined;
  if (entry.acp || isNativeAcpSessionKey(entry.key) || [runtime, projected].some(value => {
    if (typeof value !== 'string') return false;
    const id = value.trim().toLowerCase();
    return id === 'acpx' || getAgentExecutionRuntimeDefinition(id)?.kind === 'acp';
  })) {
    throw new Error('agentExecutionBindingConflict');
  }
}

/** Revalidate the fixed native subject immediately before submitting a turn. */
export function assertFixedSessionExecutionEntry(
  binding: SessionExecutionBindingMetadata,
  entry: Record<string, unknown> | null | undefined,
  nativeSessionId: string,
  permissionMode: string,
  workspaceRoot: string,
): void {
  const native = binding.nativeBinding;
  const selected = readSessionExecutionEvidence(entry);
  if (binding.state !== SessionExecutionPreparationState.Confirmed || !native || !entry ||
    entry.key !== binding.expectedSessionKey || nativeSessionId !== native.sessionId ||
    entry.sessionId !== native.sessionId || entry.lifecycleRevision !== native.lifecycleRevision ||
    !selected?.explicitRuntime || selected.runtimeId !== binding.selection.runtimeId ||
    selected.modelRef !== binding.preparedModelRef ||
    entry.permissionMode !== permissionMode ||
    (entry.sessionRoot !== workspaceRoot && (
      typeof entry.sessionRoot !== 'string' || !isAbsolute(entry.sessionRoot) ||
      !areWorkspacePathsEquivalent(entry.sessionRoot, workspaceRoot)
    )))
    throw Object.assign(new Error('agentExecutionBindingConflict'), { requestSent: false });
}

/** Plugin preparation may expose product metadata before native policy enrollment finishes. */
export async function assertFixedSessionPolicyOwner(
  binding: SessionExecutionBindingMetadata,
  request: Request,
  assertCurrent: () => void,
): Promise<void> {
  if (!binding.requiredPolicyOwnerId) return;
  const reject = () => Object.assign(new Error('agentExecutionPolicyOwnerUnavailable'), { requestSent: false });
  try {
    assertCurrent();
    const native = binding.nativeBinding;
    if (!native) throw reject();
    const snapshot = parseSessionPolicyOwnerSnapshot(await request(SESSION_POLICY_OWNER_METHOD, {
      operation: 'inspect', waitForActive: true, sessionKey: binding.expectedSessionKey,
      sessionId: native.sessionId, lifecycleRevision: native.lifecycleRevision,
    }));
    assertCurrent();
    if (snapshot.state !== 'active' || snapshot.receipt.owner.pluginId !== binding.requiredPolicyOwnerId ||
        snapshot.receipt.sessionKey !== binding.expectedSessionKey || snapshot.receipt.sessionId !== native.sessionId ||
        snapshot.receipt.lifecycleRevision !== native.lifecycleRevision) throw reject();
  } catch {
    assertCurrent();
    throw reject();
  }
}

/** New choices are persisted before native creation; unknown creation is never replayed. */
export async function prepareSessionExecution(input: {
  store: CoworkStore;
  session: CoworkSession;
  sessionKey: string;
  permissionMode: 'ask' | 'auto' | 'full';
  modelRef?: string;
  requiredUseCase?: import('../../../plugins/sdk/app-plugin-sdk/agent-execution').AgentExecutionUseCase;
  request: Request;
  assertCurrent(): void;
  readExistingSession(): Promise<Record<string, unknown> | null>;
}): Promise<PreparedSessionExecution | null> {
  const { store, session, sessionKey, request } = input;
  // getSession already projects a fixed execution selection. Unbound routing uses native inspection.
  if (!session.executionSelection) return null;
  let binding = store.getSessionExecutionBinding(session.id);
  if (!binding) throw new Error('agentExecutionBindingConflict');
  const selections = store.executionSelections;
  const assistantEnabled = () => {
    const assistant = store.getAgent(session.agentId);
    return !!assistant?.enabled && !assistant.deletedAt;
  };
  if (!assistantEnabled()) throw new Error('agentUnavailable');
  const selection = binding.selection;
  if (selection.runtimeId === AgentExecutionRuntimeId.OpenClaw) throw new Error('agentExecutionBindingConflict');
  if (session.executionMode !== 'local' || session.external || session.historyBinding ||
    (session.nativeSessionKey && session.nativeSessionKey !== sessionKey))
    throw new Error('agentExecutionRuntimeNotVerified');
  if (binding.expectedSessionKey !== sessionKey || binding.agentId !== session.agentId) {
    throw new Error('agentExecutionBindingConflict');
  }
  let expectedRevision = binding.revision;
  const isCurrent = () => assistantEnabled() && selections.getSessionBinding(session.id)?.revision === expectedRevision;
  const assertCurrent = () => {
    input.assertCurrent();
    if (!isCurrent()) throw new Error('agentExecutionRevisionConflict');
  };
  input.assertCurrent();
  const existingEntry = await input.readExistingSession();
  assertCurrent();
  if (!existingEntry && (binding.state === SessionExecutionPreparationState.Unknown || binding.nativeBinding))
    throw new Error('agentExecutionBindingUnknown');

  const update = (state: typeof binding.state, nativeBinding?: ExecutionBindingConfirmation, preparedModelRef?: string) => {
    assertCurrent();
    binding = selections.updateSessionBinding({ sessionId: session.id, expectedRevision, state, nativeBinding, preparedModelRef });
    expectedRevision = binding.revision;
  };
  const markBlocked = () => {
    if (
      input.permissionMode === session.permissionMode &&
      binding.state === SessionExecutionPreparationState.Preparing
    ) {
      update(SessionExecutionPreparationState.Blocked);
    }
  };
  const { modelRef, freshlyResolved } = await prepareAcpSessionModel({ request, selection,
    preparedModelRef: binding.preparedModelRef, permissionMode: input.permissionMode,
    useCase: input.requiredUseCase ?? AgentExecutionUseCase.Conversation, assertCurrent, markBlocked });
  assertCurrent();
  // Freeze the adapter's model before creating a native subject.
  if (!binding.preparedModelRef) update(binding.state, undefined, modelRef);
  if (input.modelRef && input.modelRef !== modelRef) throw new Error('agentExecutionBindingConflict');
  if (!existingEntry || freshlyResolved) {
    // Publish for native creation or after restoring the adapter's cold catalog.
    const readModelPublication = async () => {
      const result = await request<{
        models?: Array<{ provider?: unknown; id?: unknown }>;
        pendingProviders?: string[];
      }>('models.list', {
        agentId: session.agentId, provider: selection.runtimeId, refresh: true,
      });
      assertCurrent();
      const published = Array.isArray(result?.models) && result.models.some(model =>
        model?.provider === selection.runtimeId && `${model.provider}/${model.id}` === modelRef);
      const pending = Array.isArray(result?.pendingProviders) && result.pendingProviders.includes(selection.runtimeId);
      return { published, pending };
    };
    // The first refresh can still return the preceding catalog snapshot.
    const publication = await readModelPublication();
    if (!publication.published &&
      (!(freshlyResolved || publication.pending) || !(await readModelPublication()).published))
      throw new Error('agentExecutionModelUnresolved');
  }

  const confirmation = (key: unknown, entry: Record<string, unknown> | null | undefined): ExecutionBindingConfirmation => {
    const selected = readSessionExecutionEvidence(entry);
    const expectedNative = binding!.nativeBinding;
    if (key !== sessionKey || !entry || typeof entry.sessionId !== 'string' || !entry.sessionId ||
      !(entry.lifecycleRevision === null || (typeof entry.lifecycleRevision === 'string' && !!entry.lifecycleRevision)) ||
      !selected?.explicitRuntime || selected.runtimeId !== selection.runtimeId || selected.modelRef !== modelRef ||
      (expectedNative && (entry.sessionId !== expectedNative.sessionId ||
        entry.lifecycleRevision !== expectedNative.lifecycleRevision))) throw new Error('agentExecutionBindingConflict');
    return { sessionKey, sessionId: entry.sessionId,
      lifecycleRevision: entry.lifecycleRevision as string | null, runtimeId: selection.runtimeId, modelRef };
  };
  if (existingEntry) {
    const native = confirmation(existingEntry.key, existingEntry);
    if (binding.state !== SessionExecutionPreparationState.Confirmed)
      update(SessionExecutionPreparationState.Confirmed, native);
  } else if (binding.state === SessionExecutionPreparationState.Blocked) {
    update(SessionExecutionPreparationState.Preparing);
  }
  return {
    runtimeId: selection.runtimeId, modelRef,
    ...(existingEntry ? { existingEntry } : {}),
    isCurrent,
    confirm: result => update(SessionExecutionPreparationState.Confirmed, confirmation(result.key, result.entry)),
    // Reserve uncertainty before the request so a crash cannot replay creation.
    markCreationUnknown: () => update(SessionExecutionPreparationState.Unknown),
  };
}
