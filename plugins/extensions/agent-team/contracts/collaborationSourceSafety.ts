export interface CollaborationSourceSafety {
  sessionKey: string;
  sessionId: string;
  lifecycleRevision: string | null;
  policyFingerprint: string;
}

export function parseCollaborationSourceSafety(value: unknown): CollaborationSourceSafety {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('teamCollaborationSourcePolicyUnsupported');
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== 4 || typeof row.sessionKey !== 'string' || row.sessionKey.length > 512 ||
      !/^agent:[^:]+:justdo:[^:]+$/u.test(row.sessionKey) ||
      typeof row.sessionId !== 'string' || !row.sessionId || row.sessionId.length > 256 ||
      !(row.lifecycleRevision === null || (typeof row.lifecycleRevision === 'string' &&
        row.lifecycleRevision.length > 0 && row.lifecycleRevision.length <= 256)) ||
      typeof row.policyFingerprint !== 'string' || !/^[a-f0-9]{64}$/u.test(row.policyFingerprint))
    throw new Error('teamCollaborationSourcePolicyUnsupported');
  return { sessionKey: row.sessionKey, sessionId: row.sessionId,
    lifecycleRevision: row.lifecycleRevision, policyFingerprint: row.policyFingerprint } as CollaborationSourceSafety;
}
