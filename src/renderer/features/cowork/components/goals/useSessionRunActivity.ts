import { useCallback, useState } from 'react';

const RETAINED_SESSION_COMPACTION_LIMIT = 8;

/** Native-key reports can precede selection; another key cannot erase their activity. */
export const useSessionRunActivity = (sessionKey: string | null) => {
  const [compactingSessions, setCompactingSessions] = useState(() => new Set<string>());
  const [foregroundRun, setForegroundRun] = useState<{ sessionKey: string; runId: string } | null>(null);
  const onActivityChange = useCallback(
    (isCompacting: boolean, sourceSessionKey: string, nativeForegroundRunId: string | null) => {
      setForegroundRun(current => {
        if (!nativeForegroundRunId) return null;
        if (current?.sessionKey === sourceSessionKey && current.runId === nativeForegroundRunId) return current;
        return { sessionKey: sourceSessionKey, runId: nativeForegroundRunId };
      });
      setCompactingSessions(previous => {
        if (previous.has(sourceSessionKey) === isCompacting) return previous;
        const next = new Set(previous);
        if (isCompacting) next.add(sourceSessionKey);
        else next.delete(sourceSessionKey);
        if (next.size > RETAINED_SESSION_COMPACTION_LIMIT) {
          next.delete(next.values().next().value!);
        }
        return next;
      });
    },
    [],
  );

  return {
    isCompacting: sessionKey !== null && compactingSessions.has(sessionKey),
    nativeForegroundRunId: foregroundRun?.sessionKey === sessionKey ? foregroundRun.runId : null,
    onActivityChange,
  };
};
