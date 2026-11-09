import { createHash, randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CollaborationSourceSafety } from '../contracts/collaborationSourceSafety';

export interface CollaborationSourceSubject {
  version: 1;
  sessionKey: string;
  sessionId: string;
  lifecycleRevision: string | null;
  runtimeId: string;
  modelRef: string;
  sessionRoot: string;
  source: Pick<CollaborationSourceSafety, 'sessionKey' | 'sessionId' | 'lifecycleRevision'>;
}

const fail = (): never => { throw new Error('teamCollaborationSourcePolicyUnsupported'); };
const text = (value: unknown, limit = 1024): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\0\r\n]/u.test(value);
const key = (value: unknown): value is string => text(value, 512) && /^agent:[^:]+:justdo:[^:]+$/u.test(value);
const revision = (value: unknown): value is string | null => value === null || text(value, 256);
function parse(value: unknown): CollaborationSourceSubject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const row = value as Record<string, unknown>;
  const source = row.source as Record<string, unknown> | undefined;
  if (Object.keys(row).length !== 8 || row.version !== 1 || !key(row.sessionKey) || !text(row.sessionId, 256) ||
      !revision(row.lifecycleRevision) || !text(row.runtimeId, 64) || !/^[a-z][a-z0-9-]*$/u.test(row.runtimeId) ||
      !text(row.modelRef) || !row.modelRef.startsWith(`${row.runtimeId}/`) ||
      !/^[^\s/]+\/[^\s]+$/u.test(row.modelRef) || !text(row.sessionRoot, 4096) ||
      !source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).length !== 3 ||
      !key(source.sessionKey) || !text(source.sessionId, 256) || !revision(source.lifecycleRevision) ||
      source.sessionKey === row.sessionKey) return fail();
  return { version: 1, sessionKey: row.sessionKey, sessionId: row.sessionId, lifecycleRevision: row.lifecycleRevision,
    runtimeId: row.runtimeId, modelRef: row.modelRef, sessionRoot: row.sessionRoot,
    source: { sessionKey: source.sessionKey, sessionId: source.sessionId, lifecycleRevision: source.lifecycleRevision } };
}

/** Persistent classification and ceiling ownership, never run or messaging authority. */
export class CollaborationSourceSubjects {
  private readonly directory: string;
  private readonly seen = new Set<string>();
  constructor(stateDir: string) { this.directory = path.join(stateDir, 'agent-team', 'collaboration-subjects'); }
  private file(sessionKey: string): string {
    if (!key(sessionKey)) return fail();
    return path.join(this.directory, `${createHash('sha256').update(sessionKey).digest('hex')}.json`);
  }
  read(sessionKey: string): CollaborationSourceSubject | undefined {
    const file = this.file(sessionKey);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !this.seen.has(sessionKey)) return undefined;
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024) return fail();
    const row = parse(JSON.parse(readFileSync(file, 'utf8')));
    if (row.sessionKey !== sessionKey) return fail();
    this.seen.add(sessionKey);
    return row;
  }
  list(): CollaborationSourceSubject[] {
    let files: string[];
    try { files = readdirSync(this.directory).filter(file => file.endsWith('.json')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    if (files.length > 4096) return fail();
    return files.sort().map(file => {
      const stat = lstatSync(path.join(this.directory, file));
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024) return fail();
      const row = parse(JSON.parse(readFileSync(path.join(this.directory, file), 'utf8')));
      if (path.basename(this.file(row.sessionKey)) !== file) return fail();
      this.seen.add(row.sessionKey);
      return row;
    });
  }
  reserve(value: CollaborationSourceSubject): boolean {
    const row = parse(value);
    const current = this.read(row.sessionKey);
    if (current) { if (JSON.stringify(current) !== JSON.stringify(row)) fail(); return false; }
    mkdirSync(this.directory, { recursive: true });
    const temporary = path.join(this.directory, `claim-${randomUUID()}.tmp`);
    let created = false;
    try {
      writeFileSync(temporary, JSON.stringify(row), { flag: 'wx', mode: 0o600 });
      try { linkSync(temporary, this.file(row.sessionKey)); created = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      if (JSON.stringify(this.read(row.sessionKey)) !== JSON.stringify(row)) fail();
      return created;
    } finally {
      try { unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
  }
}
