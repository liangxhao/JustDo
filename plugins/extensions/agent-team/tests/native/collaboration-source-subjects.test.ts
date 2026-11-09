import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { CollaborationSourceSubjects, type CollaborationSourceSubject } from '../../collaboration/source-subjects';

const roots: string[] = [];
const fixture = () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agent-team-source-subjects-'));
  roots.push(root);
  return { root, subjects: new CollaborationSourceSubjects(root) };
};
afterEach(() => {
  for (const root of roots.splice(0)) {
    if (path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('agent-team-source-subjects-'))
      throw new Error('Unexpected subject test cleanup target');
    rmSync(root, { recursive: true, force: true });
  }
});
const subject: CollaborationSourceSubject = { version: 1, sessionKey: 'agent:peer:justdo:member', sessionId: 'member-native',
  lifecycleRevision: 'member-revision', runtimeId: 'acp-claude', modelRef: 'acp-claude/sonnet', sessionRoot: '/workspace',
  source: { sessionKey: 'agent:main:justdo:source', sessionId: 'source-native', lifecycleRevision: 'source-revision' } };

it('retains ceiling ownership across a new Gateway generation without creating a run grant', () => {
  const { root, subjects } = fixture();
  subjects.reserve(subject);
  const restarted = new CollaborationSourceSubjects(root);
  expect(restarted.read(subject.sessionKey)).toEqual(subject);
  expect(restarted.list()).toEqual([subject]);
  expect(JSON.stringify(restarted.list())).not.toContain('runId');
});

it('never retargets a managed key to a replacement SID or another source', () => {
  const { subjects } = fixture();
  subjects.reserve(subject);
  subjects.reserve(structuredClone(subject));
  expect(() => subjects.reserve({ ...subject, sessionId: 'replacement' })).toThrow('teamCollaborationSourcePolicyUnsupported');
  expect(() => subjects.reserve({ ...subject, source: { ...subject.source, sessionId: 'different-source' } }))
    .toThrow('teamCollaborationSourcePolicyUnsupported');
  expect(subjects.read(subject.sessionKey)).toEqual(subject);
});

it('distinguishes unmanaged keys from corrupt persistent classification', () => {
  const { root, subjects } = fixture();
  expect(subjects.read(subject.sessionKey)).toBeUndefined();
  subjects.reserve(subject);
  const file = path.join(root, 'agent-team', 'collaboration-subjects',
    `${createHash('sha256').update(subject.sessionKey).digest('hex')}.json`);
  writeFileSync(file, '{broken');
  expect(() => new CollaborationSourceSubjects(root).read(subject.sessionKey)).toThrow();
  expect(() => new CollaborationSourceSubjects(root).list()).toThrow();
});

it('does not reclassify a previously observed subject as legacy when its marker disappears', () => {
  const { root, subjects } = fixture();
  subjects.reserve(subject);
  unlinkSync(path.join(root, 'agent-team', 'collaboration-subjects',
    `${createHash('sha256').update(subject.sessionKey).digest('hex')}.json`));
  expect(() => subjects.read(subject.sessionKey)).toThrow();
});
