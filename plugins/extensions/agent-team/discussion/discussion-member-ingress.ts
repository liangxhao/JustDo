export interface DiscussionIngressIdentity {
  sessionKey: string;
  sessionId: string;
  lifecycleRevision: string;
  runId: string;
}

/** Prompt admission and native execution start are independent, ordered facts. */
export class DiscussionMemberIngress {
  private readonly participants = new Map<string, {
    sessionId: string;
    lifecycleRevision: string;
    epoch: string;
    records: Map<string, { captured?: true; started?: true; retired?: true }>;
    exhausted: boolean;
  }>();
  private size = 0;
  constructor(private readonly capacity = 4096) {}

  open(identity: Omit<DiscussionIngressIdentity, 'runId'>, epoch: string): void {
    const { sessionKey, sessionId, lifecycleRevision } = identity;
    if (this.participants.has(sessionKey)) throw new Error('teamDiscussionBusy');
    this.participants.set(sessionKey, { sessionId, lifecycleRevision, epoch, records: new Map(), exhausted: false });
  }

  close(sessionKey: string, epoch: string): void {
    const participant = this.participants.get(sessionKey);
    if (participant?.epoch !== epoch) return;
    this.size -= participant.records.size;
    this.participants.delete(sessionKey);
  }

  private participant(identity: DiscussionIngressIdentity, epoch: string) {
    const participant = this.participants.get(identity.sessionKey);
    if (participant?.epoch === epoch && participant.sessionId === identity.sessionId &&
        participant.lifecycleRevision === identity.lifecycleRevision) return participant;
  }

  private record(identity: DiscussionIngressIdentity, epoch: string) {
    const participant = this.participant(identity, epoch);
    if (!participant || participant.exhausted) return;
    let record = participant.records.get(identity.runId);
    if (!record) {
      if (this.size >= this.capacity) { participant.exhausted = true; return; }
      record = {};
      participant.records.set(identity.runId, record);
      this.size++;
    }
    return record;
  }
  private bind(identity: DiscussionIngressIdentity, epoch: string, fact: 'captured' | 'started'): void {
    const record = this.record(identity, epoch);
    if (record && !record.retired) record[fact] = true;
  }
  capture(identity: DiscussionIngressIdentity, epoch: string): void { this.bind(identity, epoch, 'captured'); }
  start(identity: DiscussionIngressIdentity, epoch: string): void { this.bind(identity, epoch, 'started'); }
  allows(identity: DiscussionIngressIdentity, epoch: string): boolean {
    const participant = this.participant(identity, epoch);
    if (!participant || participant.exhausted) return false;
    const record = participant.records.get(identity.runId);
    return record?.captured === true && record.started === true && !record.retired;
  }
  retire(identity: DiscussionIngressIdentity, epoch: string): void {
    const record = this.record(identity, epoch);
    if (record) record.retired = true;
  }
  retireRun(sessionKey: string, sessionId: string, runId: string): void {
    const participant = this.participants.get(sessionKey);
    if (participant?.sessionId === sessionId) this.retire({ sessionKey, sessionId, runId,
      lifecycleRevision: participant.lifecycleRevision }, participant.epoch);
  }
  stop(): void {
    this.participants.clear();
    this.size = 0;
  }
}
