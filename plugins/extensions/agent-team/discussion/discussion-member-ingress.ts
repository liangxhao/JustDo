export interface DiscussionIngressIdentity {
  sessionKey: string;
  sessionId: string;
  lifecycleRevision: string;
  runId: string;
}

/** Prompt admission and native execution start are independent, ordered facts. */
export class DiscussionMemberIngress {
  private readonly records = new Map<string, {
    identity: DiscussionIngressIdentity;
    epoch?: string;
    captured: boolean;
    started: boolean;
    retired: boolean;
  }>();
  private exhausted = false;
  constructor(private readonly capacity = 4096) {}
  private key(identity: DiscussionIngressIdentity): string {
    return JSON.stringify([identity.sessionKey, identity.sessionId, identity.runId]);
  }
  private record(identity: DiscussionIngressIdentity) {
    const key = this.key(identity);
    let record = this.records.get(key);
    if (!record) {
      if (this.records.size >= this.capacity) { this.exhausted = true; return; }
      record = { identity: { ...identity }, captured: false, started: false, retired: false };
      this.records.set(key, record);
    }
    if (record.identity.lifecycleRevision !== identity.lifecycleRevision) record.retired = true;
    return record;
  }
  private bind(identity: DiscussionIngressIdentity, epoch: string, fact: 'captured' | 'started'): void {
    const record = this.record(identity);
    if (!record || record.retired || this.exhausted) return;
    if (record.epoch !== undefined && record.epoch !== epoch) { record.retired = true; return; }
    record.epoch = epoch;
    record[fact] = true;
  }
  capture(identity: DiscussionIngressIdentity, epoch: string): void { this.bind(identity, epoch, 'captured'); }
  start(identity: DiscussionIngressIdentity, epoch: string): void { this.bind(identity, epoch, 'started'); }
  admits(identity: DiscussionIngressIdentity, epoch: string): boolean {
    const record = this.records.get(this.key(identity));
    return !this.exhausted && !!record && !record.retired && record.captured &&
      record.epoch === epoch && record.identity.lifecycleRevision === identity.lifecycleRevision;
  }
  allows(identity: DiscussionIngressIdentity, epoch: string): boolean {
    return this.admits(identity, epoch) && this.records.get(this.key(identity))!.started;
  }
  retire(identity: DiscussionIngressIdentity): void {
    const record = this.record(identity);
    if (record) record.retired = true;
  }
  stop(): void { for (const record of this.records.values()) record.retired = true; }
}
