import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { isTeamDiscussionAgentId, parseTeamDiscussionSessionKey, type TeamDiscussionSource } from '../contracts/teamDiscussion';

export interface DiscussionSubject {
  version: 1;
  roomId: string;
  sessionKey: string;
  sessionId: string;
  lifecycleRevision: string;
  sessionRoot: string;
  runtimeId: string;
  modelRef: string;
  reservationId: string;
  source?: TeamDiscussionSource & { sourceSessionId: string };
}

const CAPACITY = 4096;
const fail = (): never => { throw new Error('teamDiscussionSessionChanged'); };
const text = (value: unknown, max = 256): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value: object, keys: string[]) =>
  Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));

function parse(value: unknown): DiscussionSubject {
  if (!record(value)) return fail();
  const subject = parseTeamDiscussionSessionKey(value.sessionKey);
  if (!subject || subject.roomId !== value.roomId || value.version !== 1 ||
      !exact(value, ['version', 'roomId', 'sessionKey', 'sessionId', 'lifecycleRevision',
        'sessionRoot', 'runtimeId', 'modelRef', 'reservationId', ...(value.source === undefined ? [] : ['source'])]) ||
      !text(value.sessionId) || !text(value.lifecycleRevision) || !text(value.sessionRoot, 4096) ||
      !text(value.runtimeId, 64) || !/^[a-z][a-z0-9-]*$/u.test(value.runtimeId) ||
      !text(value.modelRef, 1024) || !/^[^\s/]+\/[^\s]+$/u.test(value.modelRef) ||
      (value.runtimeId !== 'openclaw' && !value.modelRef.startsWith(`${value.runtimeId}/`)) ||
      !text(value.reservationId)) return fail();
  let source: DiscussionSubject['source'];
  if (value.source !== undefined) {
    const row = value.source;
    if (!record(row) || !exact(row, ['agentId', 'sessionKey', 'sessionId', 'lifecycleRevision', 'sourceSessionId']) ||
        !isTeamDiscussionAgentId(row.agentId) || !text(row.sourceSessionId) || /[:\s]/u.test(row.sourceSessionId) ||
        row.sessionKey !== `agent:${row.agentId}:justdo:${row.sourceSessionId}` ||
        !text(row.sessionId) || !text(row.lifecycleRevision)) return fail();
    source = { agentId: row.agentId, sessionKey: row.sessionKey, sessionId: row.sessionId,
      lifecycleRevision: row.lifecycleRevision, sourceSessionId: row.sourceSessionId };
  }
  return { version: 1, roomId: subject.roomId, sessionKey: value.sessionKey as string,
    sessionId: value.sessionId, lifecycleRevision: value.lifecycleRevision,
    sessionRoot: value.sessionRoot, runtimeId: value.runtimeId, modelRef: value.modelRef,
    reservationId: value.reservationId, ...(source ? { source } : {}) };
}

/** Immutable policy anchors only; native history, run permits and owner leases stay authoritative. */
export class DiscussionSubjects {
  private readonly seen = new Set<string>();
  private readonly uncertain = new Set<string>();
  constructor(private readonly directory: string) {}

  private file(sessionKey: string): string {
    if (!parseTeamDiscussionSessionKey(sessionKey)) return fail();
    return path.join(this.directory, `${createHash('sha256').update(sessionKey).digest('hex')}.json`);
  }

  read(sessionKey: string): DiscussionSubject | undefined {
    if (this.uncertain.has(sessionKey)) return fail();
    const file = this.file(sessionKey);
    try {
      const stat = lstatSync(file);
      this.seen.add(sessionKey);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024) return fail();
      const value = parse(JSON.parse(readFileSync(file, 'utf8')));
      if (value.sessionKey !== sessionKey) return fail();
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !this.seen.has(sessionKey)) return;
      throw error;
    }
  }

  list(): DiscussionSubject[] {
    let files: string[];
    try { files = readdirSync(this.directory).filter(file => file.endsWith('.json')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !this.seen.size && !this.uncertain.size) return [];
      throw error;
    }
    if (files.length > CAPACITY) return fail();
    const rows = files.sort().map(file => {
      if (!/^[a-f0-9]{64}\.json$/u.test(file)) return fail();
      const target = path.join(this.directory, file);
      const stat = lstatSync(target);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024) return fail();
      const row = parse(JSON.parse(readFileSync(target, 'utf8')));
      if (path.basename(this.file(row.sessionKey)) !== file) return fail();
      return this.read(row.sessionKey)!;
    });
    if ([...this.seen].some(key => !rows.some(row => row.sessionKey === key)) || this.uncertain.size) return fail();
    return rows;
  }

  /** Only the original publisher may enroll a previously unmanaged exact native subject. */
  reserve(input: DiscussionSubject): boolean {
    const value = parse(input);
    const previous = this.read(value.sessionKey);
    if (previous) {
      if (JSON.stringify(previous) !== JSON.stringify(value)) return fail();
      return false;
    }
    if (this.list().length >= CAPACITY) return fail();
    mkdirSync(this.directory, { recursive: true });
    const temporary = path.join(this.directory, `subject-${randomUUID()}.tmp`);
    let descriptor: number | undefined;
    let created = false;
    this.uncertain.add(value.sessionKey);
    try {
      descriptor = openSync(temporary, 'wx', 0o600);
      writeFileSync(descriptor, JSON.stringify(value));
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      try { linkSync(temporary, this.file(value.sessionKey)); created = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      this.uncertain.delete(value.sessionKey);
      if (JSON.stringify(this.read(value.sessionKey)) !== JSON.stringify(value)) return fail();
      return created;
    } catch (error) {
      this.uncertain.add(value.sessionKey);
      throw error;
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
      try { unlinkSync(temporary); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.uncertain.add(value.sessionKey); }
    }
  }
}
