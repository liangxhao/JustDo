import type { VerifiedOwner } from '../sdk/owner-contract';
import type { SessionPolicyOwnerReceipt } from '../sdk/session-policy-owner';

const READERS_KEY = Symbol.for('runtime-services.session-policy-owner.readers.v1');
type ReadOwner = (receipt: SessionPolicyOwnerReceipt) => VerifiedOwner | undefined;
const readerKey = (stateDir: string, scope: string) => JSON.stringify([stateDir, scope]);

function readers(): Map<string, ReadOwner> {
  const existing: unknown = Reflect.get(globalThis, READERS_KEY);
  if (existing instanceof Map) return existing;
  if (existing !== undefined) throw new Error('Session policy owner reader protocol is incompatible.');
  const registered = new Map<string, ReadOwner>();
  Object.defineProperty(globalThis, READERS_KEY, { value: registered });
  return registered;
}

/** Execution hooks can resolve an enrolled proof without inheriting its writer lease. */
export function registerSessionPolicyOwnerReader(
  stateDir: string,
  scope: string,
  read: ReadOwner,
): () => void {
  const registered = readers();
  const key = readerKey(stateDir, scope);
  if (registered.has(key)) throw new Error('Session policy owner reader scope is already registered.');
  registered.set(key, read);
  return () => {
    if (registered.get(key) === read) registered.delete(key);
  };
}

export function readSessionPolicyOwner(
  stateDir: string,
  receipt: SessionPolicyOwnerReceipt,
): VerifiedOwner | undefined {
  return readers().get(readerKey(stateDir, receipt.owner.providerScope))?.(receipt);
}
