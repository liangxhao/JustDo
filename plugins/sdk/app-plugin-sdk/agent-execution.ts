/** Pure execution-selection contracts. Parsing is not runtime or tool authorization. */
export const AgentExecutionRuntimeId = { OpenClaw: 'openclaw' } as const;
export const RuntimeModelKind = {
  Provider: 'provider',
  Native: 'native',
  RuntimeDefault: 'runtime-default',
} as const;
export const SessionExecutionPreparationState = {
  Preparing: 'preparing',
  Confirmed: 'confirmed',
  Unknown: 'unknown',
  Blocked: 'blocked',
} as const;
export type SessionExecutionPreparationState =
  (typeof SessionExecutionPreparationState)[keyof typeof SessionExecutionPreparationState];
export const AgentExecutionSelectionOrigin = {
  AssistantDefault: 'assistant-default',
  MemberOverride: 'member-override',
  Legacy: 'legacy',
} as const;
export type AgentExecutionSelectionOrigin =
  (typeof AgentExecutionSelectionOrigin)[keyof typeof AgentExecutionSelectionOrigin];
export const AgentExecutionUseCase = {
  Conversation: 'conversation',
  Collaboration: 'collaboration',
  Discussion: 'discussion',
  Organizer: 'organizer',
} as const;
export type AgentExecutionUseCase = (typeof AgentExecutionUseCase)[keyof typeof AgentExecutionUseCase];

export type RuntimeModelSelection =
  | { kind: 'provider'; ref: string }
  | { kind: 'native'; id: string }
  | { kind: 'runtime-default' };

export interface AgentExecutionSelection {
  runtimeId: string;
  model: RuntimeModelSelection;
  authProfileRef?: string;
}
export interface AgentExecutionIntent {
  selection: AgentExecutionSelection;
  sourceRevision: number | null;
  origin: AgentExecutionSelectionOrigin;
  /** Exact model resolved by the native runtime before a policy-owned session is created. */
  preparedModelRef?: string;
}

/** Read-back metadata only; the native owner must still prove the current binding. */
export interface ExecutionBindingConfirmation {
  sessionKey: string;
  sessionId: string;
  lifecycleRevision: string | null;
  runtimeId: string;
  modelRef: string;
}

/** Fixed product metadata. Native reads and current-run proof remain authoritative. */
export interface SessionExecutionBindingMetadata extends Omit<AgentExecutionIntent, 'preparedModelRef'> {
  sessionId: string;
  agentId: string;
  expectedSessionKey: string;
  state: SessionExecutionPreparationState;
  nativeBinding: ExecutionBindingConfirmation | null;
  preparedModelRef: string | null;
  /** Negative dispatch fence only; the native policy owner remains authoritative. */
  requiredPolicyOwnerId?: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

/** Selected identity only. This does not prove an active run or authorize execution. */
export interface SessionExecutionEvidence {
  runtimeId: string;
  modelRef: string;
  explicitRuntime: boolean;
}

/**
 * Native mutation entries and public describe rows are different wire contracts.
 * Public agentRuntime.source=session-key projects the explicit session override;
 * a historical harness or a model/default runtime is never that proof.
 */
export function readSessionExecutionEvidence(value: unknown): SessionExecutionEvidence | null {
  try {
    const row = record(value);
    const identity = (provider: unknown, model: unknown) => {
      const id = bounded(provider, 255);
      if (id.includes('/')) return invalid();
      return modelRef(`${id}/${bounded(model, 768)}`);
    };
    const projected = row.agentRuntime === undefined ? null : record(row.agentRuntime);
    const rawRuntime = row.agentRuntimeOverride;
    if (rawRuntime !== undefined) {
      const id = runtimeId(rawRuntime);
      if (projected && projected.id !== id) return null;
      return { runtimeId: id, modelRef: identity(row.providerOverride, row.modelOverride),
        explicitRuntime: true };
    }
    if (!projected) return null;
    return { runtimeId: runtimeId(projected.id),
      modelRef: identity(row.modelProvider, row.model),
      explicitRuntime: projected.source === 'session-key' };
  } catch {
    return null;
  }
}

const runtimePattern = /^[a-z][a-z0-9-]{0,63}$/u;
const modelRefPattern = /^[^\s/\0]+\/[^\s\0]+$/u;
const invalid = (): never => { throw new Error('agentExecutionSelectionInvalid'); };
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return invalid();
  return value as Record<string, unknown>;
};
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]): void => {
  if (Object.keys(value).some(key => !keys.includes(key))) invalid();
};
const bounded = (value: unknown, limit: number): string => {
  if (typeof value !== 'string' || !value || value.length > limit || /[\s\u0000-\u001f\u007f]/u.test(value)) return invalid();
  return value;
};
const runtimeId = (value: unknown): string => {
  const id = bounded(value, 64);
  if (!runtimePattern.test(id)) return invalid();
  return id;
};
const modelRef = (value: unknown): string => {
  const ref = bounded(value, 1024);
  if (!modelRefPattern.test(ref)) return invalid();
  return ref;
};

/** Owning adapters additionally validate catalog membership, model and account policy. */
export function parseAgentExecutionSelectionShape(value: unknown): AgentExecutionSelection {
  const input = record(value);
  exactKeys(input, ['runtimeId', 'model', 'authProfileRef']);
  const model = record(input.model);
  let selection: RuntimeModelSelection;
  switch (model.kind) {
    case RuntimeModelKind.Provider:
      exactKeys(model, ['kind', 'ref']);
      selection = { kind: RuntimeModelKind.Provider, ref: modelRef(model.ref) };
      break;
    case RuntimeModelKind.Native:
      exactKeys(model, ['kind', 'id']);
      selection = { kind: RuntimeModelKind.Native, id: bounded(model.id, 768) };
      break;
    case RuntimeModelKind.RuntimeDefault:
      exactKeys(model, ['kind']);
      selection = { kind: RuntimeModelKind.RuntimeDefault };
      break;
    default:
      return invalid();
  }
  const result: AgentExecutionSelection = { runtimeId: runtimeId(input.runtimeId), model: selection };
  if (input.authProfileRef !== undefined) {
    const ref = bounded(input.authProfileRef, 128);
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(ref)) return invalid();
    result.authProfileRef = ref;
  }
  return result;
}

export function parseExecutionBindingConfirmationShape(value: unknown): ExecutionBindingConfirmation {
  const input = record(value);
  exactKeys(input, ['sessionKey', 'sessionId', 'lifecycleRevision', 'runtimeId', 'modelRef']);
  const revision = input.lifecycleRevision;
  if (revision !== null) bounded(revision, 256);
  return {
    sessionKey: bounded(input.sessionKey, 1024),
    sessionId: bounded(input.sessionId, 256),
    lifecycleRevision: revision as string | null,
    runtimeId: runtimeId(input.runtimeId),
    modelRef: modelRef(input.modelRef),
  };
}
