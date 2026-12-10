/** The native history API accepts only physical sessions dedicated to one cron run. */
export function resolveScheduledTaskRunSessionId(
  sessionKey?: string | null,
  sessionId?: string | null,
): string | null {
  const match = /^agent:[^:]+:cron:[^:]+:run:([^:]+)$/.exec(sessionKey?.trim() ?? '');
  const physicalId = sessionId?.trim();
  return match && (!physicalId || physicalId === match[1]) ? match[1] : null;
}
