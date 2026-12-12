import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  parseSessionPolicyOwnerReceipt,
  parseSessionPolicyOwnerReservation,
  parseSessionPolicySubject,
  type SessionPolicyOwnerReceipt,
  type SessionPolicyOwnerReservation,
} from '../sdk/session-policy-owner';

/** A reservation survives creator retirement and is never released or overwritten. */
export class SessionPolicyReservationStore {
  readonly directory: string;
  private readonly known = new Set<string>();
  private readonly uncertain = new Set<string>();
  constructor(stateDir: string) {
    this.directory = path.join(stateDir, 'runtime-services', 'session-policy-owner-reservations');
  }
  file(sessionKey: string): string {
    return path.join(this.directory, createHash('sha256').update(sessionKey).digest('hex') + '.json');
  }
  read(sessionKey: string): { present: boolean; reservation?: SessionPolicyOwnerReservation } {
    if (this.uncertain.has(sessionKey)) return { present: true };
    let present = false;
    try {
      const target = this.file(sessionKey);
      const info = lstatSync(target);
      present = true;
      this.known.add(sessionKey);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024) return { present: true };
      const reservation = parseSessionPolicyOwnerReservation(JSON.parse(readFileSync(target, 'utf8')));
      return { present: true, ...(reservation.sessionKey === sessionKey ? { reservation } : {}) };
    } catch (error) {
      return !present && !this.known.has(sessionKey) && (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? { present: false } : { present: true };
    }
  }
  create(value: SessionPolicyOwnerReservation): void {
    const reservation = parseSessionPolicyOwnerReservation(value);
    if (this.read(reservation.sessionKey).present) throw new Error('Session policy key is already reserved.');
    this.known.add(reservation.sessionKey);
    this.uncertain.add(reservation.sessionKey);
    mkdirSync(this.directory, { recursive: true });
    const target = this.file(reservation.sessionKey);
    const temporary = `${target}.${randomUUID()}.tmp`;
    let descriptor: number | undefined;
    try {
      descriptor = openSync(temporary, 'wx', 0o600);
      writeFileSync(descriptor, JSON.stringify(reservation));
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      // Publish complete data once; another writer cannot replace a reservation.
      linkSync(temporary, target);
      this.uncertain.delete(reservation.sessionKey);
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
      try { unlinkSync(temporary); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.uncertain.add(reservation.sessionKey);
      }
    }
  }
}

/** A missing file is legacy; every other read uncertainty is a negative fence. */
export class SessionPolicyOwnerStore {
  readonly directory: string;
  private readonly uncertain = new Set<string>();
  private readonly knownManaged = new Set<string>();
  constructor(stateDir: string) {
    this.directory = path.join(stateDir, 'runtime-services', 'session-policy-owners');
  }
  file(sessionKey: string): string {
    return path.join(
      this.directory,
      createHash('sha256').update(sessionKey).digest('hex') + '.json',
    );
  }
  read(sessionKey: string): { present: boolean; receipt?: SessionPolicyOwnerReceipt } {
    if (this.uncertain.has(sessionKey)) return { present: true };
    let present = false;
    try {
      const target = this.file(sessionKey);
      const info = lstatSync(target);
      present = true;
      this.knownManaged.add(sessionKey);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024)
        return { present: true };
      const receipt = parseSessionPolicyOwnerReceipt(JSON.parse(readFileSync(target, 'utf8')));
      return { present: true, ...(receipt.sessionKey === sessionKey ? { receipt } : {}) };
    } catch (error) {
      return !present &&
        !this.knownManaged.has(sessionKey) &&
        (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? { present: false }
        : { present: true };
    }
  }
  write(value: SessionPolicyOwnerReceipt): void {
    const receipt = parseSessionPolicyOwnerReceipt(value);
    this.knownManaged.add(receipt.sessionKey);
    this.uncertain.add(receipt.sessionKey);
    mkdirSync(this.directory, { recursive: true });
    const target = this.file(receipt.sessionKey);
    const temporary = `${target}.${randomUUID()}.tmp`;
    let descriptor: number | undefined;
    try {
      descriptor = openSync(temporary, 'wx', 0o600);
      writeFileSync(descriptor, JSON.stringify(receipt));
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      renameSync(temporary, target);
      this.uncertain.delete(receipt.sessionKey);
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
      try {
        unlinkSync(temporary);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          this.uncertain.add(receipt.sessionKey);
      }
    }
  }
}

export interface SessionPolicyRunIdentity {
  sessionKey: string;
  sessionId: string;
  runId: string;
}
export interface SessionPolicyRunCapture extends SessionPolicyRunIdentity {
  version: 1;
  lifecycleRevision: string | null;
  generation: number;
  owner: SessionPolicyOwnerReceipt['owner'] | null;
  retired: boolean;
}
const runIdentity = (value: unknown): SessionPolicyRunIdentity => {
  const record = value as Record<string, unknown> | null;
  if (
    !record ||
    typeof record !== 'object' ||
    Array.isArray(record) ||
    typeof record.runId !== 'string' ||
    !record.runId.length ||
    record.runId.length > 256 ||
    /[\s\0]/u.test(record.runId)
  )
    throw new Error('Invalid session policy run identity.');
  const subject = parseSessionPolicySubject({ ...record, lifecycleRevision: null });
  return { sessionKey: subject.sessionKey, sessionId: subject.sessionId, runId: record.runId };
};
const sameRun = (a: SessionPolicyRunIdentity, b: SessionPolicyRunIdentity) =>
  a.sessionKey === b.sessionKey && a.sessionId === b.sessionId && a.runId === b.runId;
const exactKeys = (value: object, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
const parseCapture = (value: unknown): SessionPolicyRunCapture => {
  const identity = runIdentity(value);
  const record = value as SessionPolicyRunCapture;
  const subject = parseSessionPolicySubject(record);
  if (
    !exactKeys(record, [
      'version',
      'sessionKey',
      'sessionId',
      'runId',
      'lifecycleRevision',
      'generation',
      'owner',
      'retired',
    ]) ||
    record.version !== 1 ||
    typeof record.retired !== 'boolean' ||
    !Number.isSafeInteger(record.generation) ||
    record.generation < 0
  )
    throw new Error('Invalid session policy run capture.');
  if (record.owner === null) {
    if (record.generation !== 0 || !record.retired)
      throw new Error('Invalid empty session policy run capture.');
  } else {
    parseSessionPolicyOwnerReceipt({
      ...subject,
      version: 1,
      id: 'run-capture',
      generation: record.generation,
      owner: record.owner,
    });
  }
  return {
    ...identity,
    ...subject,
    version: 1,
    generation: record.generation,
    owner: record.owner,
    retired: record.retired,
  };
};

/** Immutable first observation and append-only retirement; no directory scan or transcript data. */
export class SessionPolicyRunStore {
  readonly directory: string;
  private readonly known = new Set<string>();
  private readonly uncertain = new Set<string>();
  private readonly retired = new Set<string>();
  constructor(stateDir: string) {
    this.directory = path.join(stateDir, 'runtime-services', 'session-policy-owner-runs');
  }
  private key(identity: SessionPolicyRunIdentity): string {
    return createHash('sha256').update(JSON.stringify([identity.sessionKey, identity.sessionId, identity.runId])).digest('hex');
  }
  private file(key: string, retired = false): string {
    return path.join(this.directory, key + (retired ? '.retired.json' : '.json'));
  }
  private rememberRetired(key: string) {
    // The deny-only digest survives loss of both files in this registration.
    // A retired run needs neither a live observation nor two cached paths.
    this.retired.add(key);
    for (const file of [this.file(key), this.file(key, true)]) {
      this.known.delete(file);
      this.uncertain.delete(file);
    }
    return { present: true, retired: true, durablyRetired: true } as const;
  }
  private matchesRetirement(value: unknown, identity: SessionPolicyRunIdentity): boolean {
    const record = value as Record<string, unknown> | undefined;
    return !!record && exactKeys(record, ['version', 'sessionKey', 'sessionId', 'runId', 'retired']) &&
      record.version === 1 && record.retired === true && record.sessionKey === identity.sessionKey &&
      record.sessionId === identity.sessionId && record.runId === identity.runId;
  }
  private readFile(target: string): { present: boolean; value?: unknown } {
    if (this.uncertain.has(target)) return { present: true };
    let present = false;
    try {
      const info = lstatSync(target);
      present = true;
      this.known.add(target);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024)
        return { present: true };
      return { present: true, value: JSON.parse(readFileSync(target, 'utf8')) };
    } catch (error) {
      return !present &&
        !this.known.has(target) &&
        (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? { present: false }
        : { present: true };
    }
  }
  read(identity: SessionPolicyRunIdentity): {
    present: boolean;
    capture?: SessionPolicyRunCapture;
    retired: boolean;
    durablyRetired?: true;
  } {
    try {
      const key = this.key(runIdentity(identity));
      if (this.retired.has(key)) return { present: true, retired: true, durablyRetired: true };
      const terminal = this.readFile(this.file(key, true));
      if (terminal.present) {
        return this.matchesRetirement(terminal.value, identity)
          ? this.rememberRetired(key)
          : { present: true, retired: true };
      }
      const first = this.readFile(this.file(key));
      if (!first.present) return { present: false, retired: false };
      const capture = parseCapture(first.value);
      if (!sameRun(capture, identity)) return { present: true, retired: true };
      if (capture.retired) return this.rememberRetired(key);
      return { present: true, capture, retired: false };
    } catch {
      return { present: true, retired: true };
    }
  }
  private create(target: string, value: object): boolean {
    const temporary = `${target}.${randomUUID()}.tmp`;
    let descriptor: number | undefined;
    let created = false;
    try {
      mkdirSync(this.directory, { recursive: true });
      descriptor = openSync(temporary, 'wx', 0o600);
      writeFileSync(descriptor, JSON.stringify(value));
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      // Publish only the complete fsynced record. A competing first observer
      // keeps its original capture; linking never overwrites that target.
      try {
        linkSync(temporary, target);
        created = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      this.known.add(target);
    } catch (error) {
      this.uncertain.add(target);
      throw error;
    } finally {
      try {
        if (descriptor !== undefined) closeSync(descriptor);
      } catch {
        this.uncertain.add(target);
      }
      try {
        unlinkSync(temporary);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          this.uncertain.add(target);
      }
    }
    return created;
  }
  capture(value: SessionPolicyRunCapture) {
    const capture = parseCapture(value);
    const previous = this.read(capture);
    if (previous.present) return { ...previous, recorded: false };
    const recorded = this.create(this.file(this.key(capture)), capture);
    return { ...this.read(capture), recorded };
  }
  retire(identity: SessionPolicyRunIdentity): boolean {
    const value = runIdentity(identity);
    const key = this.key(value);
    if (this.retired.has(key)) return true;
    const target = this.file(key, true);
    const previous = this.readFile(target);
    if (previous.present) {
      // Uncertain and corrupt records remain fences. Release a live slot only
      // when the exact retirement has been persisted.
      if (!this.matchesRetirement(previous.value, value)) {
        this.uncertain.add(target);
        return false;
      }
    } else if (!this.create(target, { version: 1, ...value, retired: true })) {
      if (!this.matchesRetirement(this.readFile(target).value, value)) return false;
    }
    if (this.uncertain.has(target)) return false;
    this.rememberRetired(key);
    return true;
  }
}
