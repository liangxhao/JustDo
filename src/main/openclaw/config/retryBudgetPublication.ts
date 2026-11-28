import type { CoworkStore } from '../../data/coworkStore';

type SettingsStore = Pick<CoworkStore, 'getAgentRuntimeSettings'>;
const previousLimits = new WeakMap<SettingsStore, number>();

// Native config projection reads the staged setting. Retry admission follows
// the last applied value until the serialized publication or rollback finishes.
export function holdPublishedRetryBudget(store: SettingsStore, previousLimit: number): () => void {
  previousLimits.set(store, previousLimit);
  return () => { previousLimits.delete(store); };
}

export function readPublishedRetryBudget(store: SettingsStore): number {
  return previousLimits.get(store) ?? store.getAgentRuntimeSettings?.().automaticErrorRetry.maxContinuations ?? 0;
}
