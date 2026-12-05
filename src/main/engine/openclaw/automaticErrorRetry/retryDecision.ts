import { setTimeout as delay } from 'node:timers/promises';

import retryPolicy from '../../../../../plugins/extensions/runtime-services/contracts/automatic-error-retry-policy.json';
import { AUTOMATIC_ERROR_RETRY_RULES } from './rules';

/** The transport owner supplies exact failure evidence and checks that it still owns the request. */
export async function waitForAutomaticErrorRetry({
  readFailureCode, isCurrent, attempt, signal, retryDelayMs, onBackoff,
}: {
  readFailureCode: () => Promise<string | null>;
  isCurrent: () => boolean;
  attempt: number;
  signal: AbortSignal;
  retryDelayMs?: number;
  onBackoff?: (retryAt: number) => void;
}) {
  if (signal.aborted || !isCurrent()) return;
  const code = await readFailureCode();
  if (signal.aborted || !isCurrent() || !code) return;
  const rule = AUTOMATIC_ERROR_RETRY_RULES.get(code);
  if (!rule) return;
  const { delayScheduleMs } = retryPolicy;
  const waitMs = retryDelayMs ?? delayScheduleMs[Math.min(attempt, delayScheduleMs.length - 1)];
  if (waitMs > 0) {
    try { onBackoff?.(Date.now() + waitMs); } catch { /* Progress delivery is best effort. */ }
    await delay(waitMs, undefined, { signal });
  }
  if (!signal.aborted && isCurrent()) return rule;
}
