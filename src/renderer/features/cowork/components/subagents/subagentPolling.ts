export const ACTIVE_SUBAGENT_POLL_INTERVAL_MS = 5_000;
export const IDLE_SUBAGENT_POLL_INTERVAL_MS = 30_000;

export const isActiveSubagentStatus = (status?: string): boolean =>
  status === 'pending' || status === 'running';

export const resolveSubagentPollInterval = (
  parentRunning: boolean,
  statuses: readonly string[],
): number =>
  parentRunning || statuses.some(isActiveSubagentStatus)
    ? ACTIVE_SUBAGENT_POLL_INTERVAL_MS
    : IDLE_SUBAGENT_POLL_INTERVAL_MS;

/** Pause passive reads while minimized. Explicit actions and native notifications stay live. */
export function pollVisibleSubagents(
  ownerDocument: Document,
  refresh: (resumed: boolean) => void,
  interval = ACTIVE_SUBAGENT_POLL_INTERVAL_MS,
) {
  const ownerWindow = ownerDocument.defaultView ?? window;
  let timer: number | undefined;
  const stop = () => {
    if (timer !== undefined) ownerWindow.clearInterval(timer);
    timer = undefined;
  };
  const start = () => {
    timer = ownerWindow.setInterval(() => refresh(false), interval);
  };
  const onVisibilityChange = () => {
    if (ownerDocument.hidden) stop();
    else if (timer === undefined) {
      start();
      refresh(true);
    }
  };
  if (!ownerDocument.hidden) start();
  ownerDocument.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
    stop();
    ownerDocument.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
