import { setTimeout as delay } from 'node:timers/promises';

import retryPolicy from '../../../../shared/cowork/automaticErrorRetryPolicy.json';
import { type AutomaticErrorRetryRule, createAutomaticErrorRetryRuleIndex } from './rules';

const defaultRules = createAutomaticErrorRetryRuleIndex();

/** The transport owner supplies exact failure evidence and checks that it still owns the request. */
export async function waitForAutomaticErrorRetry({
  readFailureCode, isCurrent, attempt, signal, retryDelayMs, onBackoff, rules = defaultRules,
}: {
  readFailureCode: () => Promise<string | null>;
  isCurrent: () => boolean;
  attempt: number;
  signal: AbortSignal;
  retryDelayMs?: number;
  onBackoff?: (retryAt: number) => void;
  rules?: ReadonlyMap<string, AutomaticErrorRetryRule>;
}): Promise<AutomaticErrorRetryRule | undefined> {
  if (signal.aborted || !isCurrent()) return;
  const code = await readFailureCode();
  if (signal.aborted || !isCurrent() || !code) return;
  const rule = rules.get(code);
  if (!rule) return;
  const waitMs = retryDelayMs ?? Math.min((attempt + 1) * retryPolicy.delayStepMs, retryPolicy.maxDelayMs);
  if (waitMs > 0) {
    try { onBackoff?.(Date.now() + waitMs); } catch { /* Progress delivery is best effort. */ }
    await delay(waitMs, undefined, { signal });
  }
  if (!signal.aborted && isCurrent()) return rule;
}
