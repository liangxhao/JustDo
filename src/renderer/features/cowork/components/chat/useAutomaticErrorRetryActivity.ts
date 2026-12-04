import {
  type AutomaticErrorRetryPresentation,
  isAutomaticErrorRetryActive,
} from '@shared/cowork/automaticErrorRetry';
import type { SessionRunTiming } from '@shared/cowork/sessionRun';
import { useEffect, useState } from 'react';

import { hasExactFinalRetryTiming } from '@/libs/openclaw-chat/pipeline/automatic-error-retry-display';

/** Product activity only: this never changes native execution or Goal state. */
export function useAutomaticErrorRetryActivity(sessionId?: string, timings: readonly SessionRunTiming[] = []): boolean {
  const [value, setValue] = useState<AutomaticErrorRetryPresentation | null>(null);
  useEffect(() => {
    const api = window.electron?.cowork;
    if (!sessionId || !api?.getAutomaticErrorRetry || !api.onAutomaticErrorRetryChanged) return;
    let active = true;
    let revision = -1;
    setValue(null);
    const accept = (next: AutomaticErrorRetryPresentation | null | undefined) => {
      if (!active || !next || next.sessionId !== sessionId || next.revision <= revision) return;
      revision = next.revision;
      setValue(next);
    };
    const remove = api.onAutomaticErrorRetryChanged(accept);
    void api.getAutomaticErrorRetry(sessionId).then(result => {
      if (result.success) accept(result.presentation);
    }).catch(() => {});
    return () => { active = false; remove(); };
  }, [sessionId]);
  if (!value || value.sessionId !== sessionId || !isAutomaticErrorRetryActive(value.phase)) return false;
  const latest = value.runs[value.runs.length - 1];
  return !latest || !hasExactFinalRetryTiming(value.sessionId, latest, timings);
}
