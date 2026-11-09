/** Persistent negative session fence. An active owner never grants tool permission. */
export const SESSION_POLICY_OWNER_METHOD = 'runtimeServices.sessionPolicyOwner';
export const SESSION_POLICY_OWNER_POLICY = 'session-policy-owner';
/** Consumer source reconciliation must finish in an earlier (higher-priority) hook. */
export const SESSION_POLICY_OWNER_CAPTURE_PRIORITY = -1000;
export const SESSION_POLICY_OWNER_READY_TIMEOUT_MS = 10_000;
export const SESSION_POLICY_OWNER_READY_WAIT_CAPACITY = 256;

export interface SessionPolicySubject {
  sessionKey: string;
  sessionId: string;
  lifecycleRevision: string | null;
}
export interface SessionPolicyOwnerReceipt extends SessionPolicySubject {
  version: 1;
  id: string;
  generation: number;
  owner: { pluginId: string; registrationId: string; providerScope: string };
}
/** Pre-creation negative fence. It never grants execution or permits another create. */
export interface SessionPolicyOwnerReservation {
  version: 1;
  id: string;
  /** Exact canonical agent key from native routing; reservation never retargets an alias. */
  sessionKey: string;
  owner: SessionPolicyOwnerReceipt['owner'];
}
export type SessionPolicyOwnerSnapshot =
  | { state: 'unmanaged'; generation: 0 }
  | { state: 'active' | 'retired'; generation: number; receipt: SessionPolicyOwnerReceipt }
  | { state: 'unknown' };
export interface SessionPolicyOwnerEnrollment extends SessionPolicySubject {
  expectedGeneration: number;
  reservationId?: string;
}
/** Authenticated backend read barrier only; the owner client never requests it. */
export interface SessionPolicyOwnerInspection extends SessionPolicySubject {
  waitForActive?: boolean;
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(value).length === allowed.length &&
  Object.keys(value).every(key => allowed.includes(key));
const id = (value: unknown, max = 256): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !/[\s\0]/u.test(value);
const fail = (): never => {
  throw new Error('Session policy owner metadata is unavailable.');
};

export function parseSessionPolicyKey(value: unknown): { sessionKey: string } {
  if (!record(value) || !id(value.sessionKey, 1024)) return fail();
  return { sessionKey: value.sessionKey };
}

export function parseSessionPolicyOwnerReservation(value: unknown): SessionPolicyOwnerReservation {
  if (!record(value) || !keys(value, ['version', 'id', 'sessionKey', 'owner']) ||
      value.version !== 1 || !id(value.id) || !record(value.owner) ||
      !keys(value.owner, ['pluginId', 'registrationId', 'providerScope']) ||
      !id(value.owner.pluginId) || !id(value.owner.registrationId) || !id(value.owner.providerScope))
    return fail();
  return { version: 1, id: value.id, ...parseSessionPolicyKey(value), owner: {
    pluginId: value.owner.pluginId, registrationId: value.owner.registrationId,
    providerScope: value.owner.providerScope,
  } };
}

export function parseSessionPolicySubject(value: unknown): SessionPolicySubject {
  if (
    !record(value) ||
    !id(value.sessionKey, 1024) ||
    !id(value.sessionId) ||
    !(value.lifecycleRevision === null || id(value.lifecycleRevision))
  )
    return fail();
  return {
    sessionKey: value.sessionKey,
    sessionId: value.sessionId,
    lifecycleRevision: value.lifecycleRevision as string | null,
  };
}

export function parseSessionPolicyOwnerReceipt(value: unknown): SessionPolicyOwnerReceipt {
  if (
    !record(value) ||
    !keys(value, [
      'version',
      'id',
      'generation',
      'sessionKey',
      'sessionId',
      'lifecycleRevision',
      'owner',
    ]) ||
    value.version !== 1 ||
    !id(value.id) ||
    !Number.isSafeInteger(value.generation) ||
    Number(value.generation) < 1 ||
    !record(value.owner) ||
    !keys(value.owner, ['pluginId', 'registrationId', 'providerScope']) ||
    !id(value.owner.pluginId) ||
    !id(value.owner.registrationId) ||
    !id(value.owner.providerScope)
  )
    return fail();
  return {
    ...parseSessionPolicySubject(value),
    version: 1,
    id: value.id,
    generation: Number(value.generation),
    owner: {
      pluginId: value.owner.pluginId,
      registrationId: value.owner.registrationId,
      providerScope: value.owner.providerScope,
    },
  };
}

export function parseSessionPolicyOwnerSnapshot(value: unknown): SessionPolicyOwnerSnapshot {
  if (!record(value)) return fail();
  if (value.state === 'unknown' && keys(value, ['state'])) return { state: 'unknown' };
  if (value.state === 'unmanaged' && value.generation === 0 && keys(value, ['state', 'generation']))
    return { state: 'unmanaged', generation: 0 };
  if (
    !['active', 'retired'].includes(String(value.state)) ||
    !keys(value, ['state', 'generation', 'receipt'])
  )
    return fail();
  const receipt = parseSessionPolicyOwnerReceipt(value.receipt);
  if (value.generation !== receipt.generation) return fail();
  return { state: value.state as 'active' | 'retired', generation: receipt.generation, receipt };
}
