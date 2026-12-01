import { isAbsolute } from 'node:path';

import {
  parseSessionPolicyOwnerSnapshot,
  SESSION_POLICY_OWNER_METHOD,
} from '../../../plugins/extensions/runtime-services/sdk/session-policy-owner';
import {
  AgentExecutionAvailabilityReason,
  AgentExecutionUseCase,
  projectAgentExecutionAvailability,
} from '../../shared/agents/agentExecutionAvailability';
import {
  AgentExecutionRuntimeId,
  type ExecutionBindingConfirmation,
  readSessionExecutionEvidence,
  RuntimeModelKind,
  type SessionExecutionBindingMetadata,
  SessionExecutionPreparationState,
} from '../../shared/agents/agentExecutionSelection';
import type { CoworkSession,CoworkStore } from '../data/coworkStore';
import { areWorkspacePathsEquivalent } from '../engine/openclaw/runtimeAdapterSupport';

// Native model discovery may start the CLI and wait for its catalog.
const MODEL_RESOLVE_TIMEOUT_MS = 60_000;
type Request = <T>(method: string, params: Record<string, unknown>, options?: { timeoutMs: number }) => Promise<T>;
export interface PreparedSessionExecution {
  runtimeId: string;
  modelRef: string;
  existingEntry?: Record<string, unknown>;
  isCurrent(): boolean;
  confirm(result: { key?: unknown; entry?: Record<string, unknown> }): void;
  markCreationUnknown(): void;
}

/** Imported/branched metadata does not grant an external execution binding. */
export function assertUnboundSessionExecution(entry: Record<string, unknown> | null | undefined): void {
  if (!entry) return;
  const runtime = entry.agentRuntimeOverride;
  const projected = entry.agentRuntime && typeof entry.agentRuntime === 'object'
    ? (entry.agentRuntime as { id?: unknown }).id : undefined;
  if ([runtime, projected].some(id => typeof id === 'string' && id !== '' &&
    ![AgentExecutionRuntimeId.OpenClaw, 'auto', 'default'].includes(id)))
    throw new Error('agentExecutionBindingConflict');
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
  beforeInspect(): Promise<void>;
}): Promise<PreparedSessionExecution | null> {
  const { store, session, sessionKey, request } = input;
  // Legacy OpenClaw sessions retain their existing preparation/model behavior.
  const legacySelections = store.getSessionExecutionBinding ? null : store.executionSelections;
  if (!store.getSessionExecutionBinding && !legacySelections) return null;
  let binding = store.getSessionExecutionBinding
    ? store.getSessionExecutionBinding(session.id) : legacySelections!.getSessionBinding(session.id);
  // New-session defaults are frozen by the creation owner, never by continuation.
  if (!binding) {
    // The adapter's existing native inspection owns unbound routing. Do not
    // add another discovery/readiness cycle or allocate optional tables here.
    return null;
  }
  const selections = legacySelections ?? store.executionSelections;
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
  input.assertCurrent();
  await input.beforeInspect();
  input.assertCurrent();
  const described = await request<{ session?: Record<string, unknown> | null }>('sessions.describe', {
    key: sessionKey, agentId: session.agentId,
  });
  input.assertCurrent();
  if (!Object.hasOwn(described, 'session') || described.session === undefined) {
    throw new Error('agentExecutionBindingUnknown');
  }
  if (binding.expectedSessionKey !== sessionKey || binding.agentId !== session.agentId) {
    throw new Error('agentExecutionBindingConflict');
  }
  let expectedRevision = binding.revision;
  const isCurrent = () => assistantEnabled() && selections.getSessionBinding(session.id)?.revision === expectedRevision;
  const assertCurrent = () => {
    input.assertCurrent();
    if (!isCurrent()) throw new Error('agentExecutionRevisionConflict');
  };
  const update = (state: typeof binding.state, nativeBinding?: ExecutionBindingConfirmation, preparedModelRef?: string) => {
    assertCurrent();
    binding = selections.updateSessionBinding({ sessionId: session.id, expectedRevision, state, nativeBinding, preparedModelRef });
    expectedRevision = binding.revision;
  };
  const markBlocked = () => {
    if (
      input.permissionMode === session.permissionMode &&
      binding.state !== SessionExecutionPreparationState.Unknown
    ) {
      update(SessionExecutionPreparationState.Blocked);
    }
  };
  let modelRef: string;
  let freshlyResolvedModel = false;
  let availability;
  try {
    availability = projectAgentExecutionAvailability(await request('acpx.agentRuntimes.list', {}));
  } catch {
    markBlocked();
    throw new Error('agentExecutionRuntimeNotVerified');
  }
  assertCurrent();
  let runtime = availability.find(item => item.runtimeId === selection.runtimeId);
  const ready = () => runtime?.registered &&
    runtime.verifiedUseCases.includes(input.requiredUseCase ?? AgentExecutionUseCase.Conversation) &&
    runtime.permissionModes.includes(input.permissionMode);
  if (!runtime?.registered || (!ready() && runtime.reason !== AgentExecutionAvailabilityReason.PolicyCheckRequired)) {
    markBlocked();
    throw new Error('agentExecutionRuntimeNotVerified');
  }
  if (selection.authProfileRef) throw new Error('agentExecutionRuntimeNotVerified');
  if (!described.session && (binding.state === SessionExecutionPreparationState.Unknown || binding.nativeBinding))
    throw new Error('agentExecutionBindingUnknown');
  if (binding.preparedModelRef && ready()) modelRef = binding.preparedModelRef;
  else {
    const resolved = await request<{ runtimeId?: unknown; modelRef?: unknown }>('acpx.agentRuntimes.resolve', {
      runtimeId: selection.runtimeId, model: binding.preparedModelRef
        ? { kind: RuntimeModelKind.Native, id: binding.preparedModelRef.slice(selection.runtimeId.length + 1) }
        : selection.model,
    }, { timeoutMs: MODEL_RESOLVE_TIMEOUT_MS });
    assertCurrent();
    if (resolved?.runtimeId !== selection.runtimeId || typeof resolved.modelRef !== 'string' ||
      (binding.preparedModelRef && resolved.modelRef !== binding.preparedModelRef) ||
      (selection.model.kind === RuntimeModelKind.Native && resolved.modelRef !== `${selection.runtimeId}/${selection.model.id}`))
      throw new Error('agentExecutionModelUnresolved');
    runtime = projectAgentExecutionAvailability({ runtimes: [resolved] }).find(item => item.runtimeId === selection.runtimeId);
    if (!ready()) {
      markBlocked();
      throw new Error('agentExecutionRuntimeNotVerified');
    }
    // Store validation also checks exact runtime prefix and bounded model syntax.
    // Persist before creating a native subject so a changed runtime default cannot
    // retarget a retry or a later continuation.
    update(binding.state, undefined, resolved.modelRef);
    modelRef = resolved.modelRef;
    freshlyResolvedModel = true;
  }
  if (input.modelRef && input.modelRef !== modelRef) throw new Error('agentExecutionBindingConflict');
  // Native model publication belongs to this assistant, independently of the
  // adapter's policy/catalog discovery. A private adapter cache cannot admit
  // sessions.create or stand in for the Gateway's published model owner.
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
  // A cold catalog refresh may return its prior snapshot while publication is still in flight.
  const publication = await readModelPublication();
  if (!publication.published &&
    (!(freshlyResolvedModel || publication.pending) || !(await readModelPublication()).published))
    throw new Error('agentExecutionModelUnresolved');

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
  if (described.session) {
    const native = confirmation(described.session.key, described.session);
    update(SessionExecutionPreparationState.Confirmed, native);
  } else if (binding.state === SessionExecutionPreparationState.Unknown || binding.nativeBinding) {
    throw new Error('agentExecutionBindingUnknown');
  } else if (binding.state === SessionExecutionPreparationState.Blocked) {
    update(SessionExecutionPreparationState.Preparing);
  }
  return {
    runtimeId: selection.runtimeId, modelRef,
    ...(described.session ? { existingEntry: described.session } : {}),
    isCurrent,
    confirm: result => update(SessionExecutionPreparationState.Confirmed, confirmation(result.key, result.entry)),
    // Reserve uncertainty before the request so a crash cannot replay creation.
    markCreationUnknown: () => update(SessionExecutionPreparationState.Unknown),
  };
}
