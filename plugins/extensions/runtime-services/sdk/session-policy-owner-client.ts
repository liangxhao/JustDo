import { createOwnerClient } from './owner-client.js';
import type { OwnerNativeApi } from './owner-contract.js';
import {
  parseSessionPolicyKey,
  parseSessionPolicyOwnerReceipt,
  parseSessionPolicyOwnerReservation,
  parseSessionPolicyOwnerSnapshot,
  parseSessionPolicySubject,
  SESSION_POLICY_OWNER_METHOD,
  type SessionPolicyOwnerEnrollment,
  type SessionPolicySubject,
} from './session-policy-owner.js';

/** Construct during registration; all writes retain the caller's proven native scope. */
export function createSessionPolicyOwnerClient(api: OwnerNativeApi) {
  const owner = createOwnerClient(api);
  const request = async (input: object) => {
    const lease = owner.captureLease();
    if (!lease || !api.lifecycle.runInBackgroundContext)
      throw new Error('Session policy owner lease is unavailable.');
    lease.assertCurrent();
    const result = await api.lifecycle.runInBackgroundContext(() =>
      api.runtime.gateway.request(
        SESSION_POLICY_OWNER_METHOD,
        { ...input, ownerToken: lease.token, providerScope: lease.providerScope },
        { scopes: ['operator.admin'] },
      ),
    );
    lease.assertCurrent();
    return result;
  };
  return Object.freeze({
    bind: () => owner.ensureBound(),
    isCurrent: () => owner.captureLease()?.isCurrent() === true,
    reserve: async (input: { sessionKey: string }) =>
      parseSessionPolicyOwnerReservation(await request({ ...parseSessionPolicyKey(input), operation: 'reserve' })),
    inspect: async (subject: SessionPolicySubject) =>
      parseSessionPolicyOwnerSnapshot(await request({ ...parseSessionPolicySubject(subject), operation: 'inspect' })),
    enroll: async (input: SessionPolicyOwnerEnrollment) =>
      parseSessionPolicyOwnerReceipt(await request({ ...parseSessionPolicySubject(input),
        expectedGeneration: input.expectedGeneration, operation: 'enroll',
        ...(input.reservationId === undefined ? {} : { reservationId: input.reservationId }) })),
  });
}
