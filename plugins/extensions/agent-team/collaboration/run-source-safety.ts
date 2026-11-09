import type { CollaborationSourceSafety } from '../contracts/collaborationSourceSafety';

export interface DelegatedCollaborationRun {
  sessionKey: string;
  sessionId: string;
  runId: string;
  sourceSessionKey: string;
}

export interface CollaborationSendSourceGrant {
  target: string;
  expectedSessionId: string;
  expiresAt: number;
  runId: string;
  sourceSafety?: CollaborationSourceSafety;
}

/** Security facts for this Gateway generation, never a replacement for Team room metadata. */
export class CollaborationRunSources {
  private readonly runs = new Map<string, {
    identity: DelegatedCollaborationRun;
    sourceSafety?: CollaborationSourceSafety;
    retired: boolean;
    ceilingOnly?: boolean;
  }>();
  private readonly subjects = new Set<string>();
  private readonly claimedGrants = new Map<string, number>();
  private exhausted = false;
  private key(identity: Pick<DelegatedCollaborationRun, 'sessionKey' | 'sessionId' | 'runId'>): string {
    return JSON.stringify([identity.sessionKey, identity.sessionId, identity.runId]);
  }
  reserveSubject(sessionKey: string, sessionId: string): void {
    if (this.subjects.size >= 1024) { this.exhausted = true; return; }
    this.subjects.add(JSON.stringify([sessionKey, sessionId]));
  }
  bindCeiling(identity: Pick<DelegatedCollaborationRun, 'sessionKey' | 'sessionId' | 'runId'>,
    sourceSafety: CollaborationSourceSafety): void {
    const key = this.key(identity);
    const existing = this.runs.get(key);
    if (existing) {
      if (!existing.retired && !existing.sourceSafety) {
        existing.sourceSafety = structuredClone(sourceSafety); existing.ceilingOnly = true;
      }
      return;
    }
    if (this.runs.size >= 1024) { this.exhausted = true; return; }
    this.runs.set(key, { identity: { ...identity, sourceSessionKey: '' }, sourceSafety: structuredClone(sourceSafety),
      ceilingOnly: true, retired: false });
  }
  bindAccepted(identity: DelegatedCollaborationRun, sourceSafety: CollaborationSourceSafety): void {
    const key = this.key(identity);
    const existing = this.runs.get(key);
    if (existing) {
      if (existing.retired) return;
      if ((existing.identity.sourceSessionKey && existing.identity.sourceSessionKey !== identity.sourceSessionKey) ||
          (existing.sourceSafety && JSON.stringify(existing.sourceSafety) !== JSON.stringify(sourceSafety))) {
        existing.retired = true; return;
      }
      existing.identity = { ...identity };
      existing.sourceSafety = structuredClone(sourceSafety);
      existing.ceilingOnly = false;
      return;
    }
    if (this.runs.size >= 1024) { this.exhausted = true; return; }
    this.runs.set(key, { identity: { ...identity }, sourceSafety: structuredClone(sourceSafety), retired: false });
  }
  bind(identity: DelegatedCollaborationRun, grants: Iterable<[string, CollaborationSendSourceGrant]>, requireSourceSafety = true): void {
    if (!requireSourceSafety) return;
    const key = this.key(identity);
    const existing = this.runs.get(key);
    if (existing) {
      if (!existing.ceilingOnly && existing.identity.sourceSessionKey !== identity.sourceSessionKey) existing.retired = true;
      return;
    }
    for (const [claim, expiresAt] of this.claimedGrants) if (expiresAt <= Date.now()) this.claimedGrants.delete(claim);
    const claimKey = (callKey: string, grant: CollaborationSendSourceGrant) => JSON.stringify([callKey, grant.runId]);
    const matches = [...grants].filter(([callKey, grant]) => callKey.startsWith(`${identity.sourceSessionKey}|`) &&
      grant.target === identity.sessionKey && grant.expectedSessionId === identity.sessionId &&
      grant.expiresAt > Date.now() && grant.sourceSafety && !this.claimedGrants.has(claimKey(callKey, grant)));
    if (this.runs.size >= 1024) { this.exhausted = true; return; }
    this.runs.set(key, { identity: { ...identity },
      ...(matches.length === 1 ? { sourceSafety: structuredClone(matches[0][1].sourceSafety) } : {}), retired: false });
    if (matches.length === 1) this.claimedGrants.set(claimKey(...matches[0]), matches[0][1].expiresAt);
  }
  read(identity: Pick<DelegatedCollaborationRun, 'sessionKey' | 'sessionId' | 'runId'>):
    { managed: false } | { managed: true; sourceSafety?: CollaborationSourceSafety } {
    const record = this.runs.get(this.key(identity));
    if (this.exhausted) return { managed: true };
    if (!record) return this.exhausted || this.subjects.has(JSON.stringify([identity.sessionKey, identity.sessionId]))
      ? { managed: true } : { managed: false };
    return { managed: true, ...(!record.retired && record.sourceSafety ? { sourceSafety: structuredClone(record.sourceSafety) } : {}) };
  }
  has(identity: Pick<DelegatedCollaborationRun, 'sessionKey' | 'sessionId' | 'runId'>): boolean {
    return this.runs.has(this.key(identity));
  }
  isDelegated(identity: Pick<DelegatedCollaborationRun, 'sessionKey' | 'sessionId' | 'runId'>): boolean {
    const row = this.runs.get(this.key(identity));
    return !!row?.sourceSafety && !row.ceilingOnly && !row.retired && !!row.identity.sourceSessionKey;
  }
  isRetired(identity: Pick<DelegatedCollaborationRun, 'sessionKey' | 'sessionId' | 'runId'>): boolean {
    return this.exhausted || this.runs.get(this.key(identity))?.retired === true;
  }
  retire(event: { sessionKey?: string; sessionId?: string; runId?: string }): void {
    if (!event.sessionKey || !event.sessionId || !event.runId) return;
    const record = this.runs.get(this.key(event as DelegatedCollaborationRun));
    if (record) record.retired = true;
    else if (this.subjects.has(JSON.stringify([event.sessionKey, event.sessionId]))) {
      if (this.runs.size >= 1024) { this.exhausted = true; return; }
      this.runs.set(this.key(event as DelegatedCollaborationRun), {
        identity: { sessionKey: event.sessionKey, sessionId: event.sessionId, runId: event.runId, sourceSessionKey: '' }, retired: true,
      });
    }
  }
  stop(): void { for (const row of this.runs.values()) row.retired = true; }
}
