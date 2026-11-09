import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { type DiscussionSubject, DiscussionSubjects } from '../../discussion/discussion-subjects';

const roots: string[] = [];
const fixture = () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discussion-subject-test-'));
  roots.push(directory);
  return { directory, subjects: new DiscussionSubjects(directory),
    file: path.join(directory, `${createHash('sha256').update(subject.sessionKey).digest('hex')}.json`) };
};
afterEach(() => {
  for (const directory of roots.splice(0)) {
    if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) ||
        !path.basename(directory).startsWith('discussion-subject-test-')) throw new Error('Unexpected cleanup target');
    rmSync(directory, { recursive: true, force: true });
  }
});
const subject: DiscussionSubject = { version: 1, roomId: 'room', sessionKey: 'agent:peer:agent-team:group:room',
  sessionId: 'native-member', lifecycleRevision: 'revision', sessionRoot: 'C:/工程 目录',
  runtimeId: 'acp-claude', modelRef: 'acp-claude/sonnet', reservationId: 'precreate-reservation',
  source: { agentId: 'main', sessionKey: 'agent:main:justdo:source', sessionId: 'native-source',
    lifecycleRevision: 'source-revision', sourceSessionId: 'source' } };

it('retains immutable exact policy anchors across restart without run or transcript authority', () => {
  const { directory, subjects } = fixture();
  expect(subjects.reserve(subject)).toBe(true);
  expect(subjects.reserve(structuredClone(subject))).toBe(false);
  const restarted = new DiscussionSubjects(directory);
  expect(restarted.read(subject.sessionKey)).toEqual(subject);
  expect(restarted.list()).toEqual([subject]);
  expect(readdirSync(directory)).toHaveLength(1);
  expect(JSON.stringify(restarted.list())).not.toMatch(/runId|prompt|token|message/iu);
});

it('rejects SID, runtime, model, reservation and source changes instead of retargeting an existing member', () => {
  const { subjects } = fixture();
  subjects.reserve(subject);
  for (const change of [{ sessionId: 'replacement' }, { modelRef: 'acp-claude/other' },
    { runtimeId: 'acp-codex', modelRef: 'acp-codex/gpt-5.4' }, { reservationId: 'new' },
    { source: { ...subject.source!, sessionId: 'replacement-source' } }]) {
    expect(() => subjects.reserve({ ...subject, ...change })).toThrow('teamDiscussionSessionChanged');
  }
  expect(subjects.read(subject.sessionKey)).toEqual(subject);
});

it('distinguishes first absence from corrupt data and disappearance after observation', () => {
  const { directory, subjects, file } = fixture();
  expect(subjects.read(subject.sessionKey)).toBeUndefined();
  subjects.reserve(subject);
  writeFileSync(file, '{broken');
  expect(() => new DiscussionSubjects(directory).read(subject.sessionKey)).toThrow();
  expect(() => subjects.list()).toThrow();
  unlinkSync(file);
  expect(() => subjects.read(subject.sessionKey)).toThrow();
  expect(() => subjects.list()).toThrow();
});

it('does not accept borrowed source keys, foreign rows or unbounded/secret-bearing metadata', () => {
  const { subjects } = fixture();
  for (const change of [{ sessionKey: subject.source!.sessionKey }, { roomId: 'other' },
    { modelRef: 'public/model' }, { source: { ...subject.source!, agentId: 'other' } },
    { sessionRoot: 'a'.repeat(4097) }, { credential: 'forbidden' }]) {
    expect(() => subjects.reserve({ ...subject, ...change } as DiscussionSubject)).toThrow();
  }
  expect(subjects.list()).toEqual([]);
});

it('keeps builtin provider models separate from runtime and supports rooms without a source', () => {
  const { subjects } = fixture();
  const { source: _source, ...builtin } = { ...subject, runtimeId: 'openclaw', modelRef: 'internal/model' };
  expect(subjects.reserve(builtin)).toBe(true);
  expect(subjects.read(subject.sessionKey)).toEqual(builtin);
});
