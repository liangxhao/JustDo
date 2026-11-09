import { expect, it } from 'vitest';

import { CollaborationRunSources } from '../../collaboration/run-source-safety';

const identity = { sessionKey: 'agent:peer:justdo:member', sessionId: 'native-peer', runId: 'member-run',
  sourceSessionKey: 'agent:main:justdo:source' };
const sourceSafety = { sessionKey: identity.sourceSessionKey, sessionId: 'native-source',
  lifecycleRevision: 'source-revision', policyFingerprint: 'a'.repeat(64) };
const grant = () => ({ target: identity.sessionKey, expectedSessionId: identity.sessionId,
  expiresAt: Date.now() + 10000, sourceSafety, runId: 'source-run' });

it('requires the real native send grant before the delegated target has returned a send acknowledgement', () => {
  const sources = new CollaborationRunSources();
  sources.reserveSubject(identity.sessionKey, identity.sessionId);
  expect(sources.read(identity)).toEqual({ managed: true });
  sources.bind(identity, [[`${identity.sourceSessionKey}|real-tool-call`, grant()]]);
  expect(sources.read(identity)).toEqual({ managed: true, sourceSafety });
  const another = { ...identity, runId: 'other-member-run' };
  sources.bind(another, [[`${identity.sourceSessionKey}|real-tool-call`, grant()]]);
  expect(sources.read(another)).toEqual({ managed: true });
  sources.retire(identity);
  expect(sources.read(identity)).toEqual({ managed: true });
  sources.bind(identity, [[`${identity.sourceSessionKey}|new-tool-call`, grant()]]);
  expect(sources.read(identity)).toEqual({ managed: true });
});

it('does not infer a delegated source from an expired, ambiguous or different native identity', () => {
  for (const grants of [[], [[`${identity.sourceSessionKey}|expired`, { ...grant(), expiresAt: 0 }]],
    [[`${identity.sourceSessionKey}|wrong-sid`, { ...grant(), expectedSessionId: 'replacement' }]],
    [[`${identity.sourceSessionKey}|one`, grant()], [`${identity.sourceSessionKey}|two`, grant()]],
  ] as Array<Array<[string, ReturnType<typeof grant>]>>) {
    const sources = new CollaborationRunSources();
    sources.bind(identity, grants);
    expect(sources.read(identity)).toEqual({ managed: true });
  }
});

it('keeps ordinary human turns and legacy builtin collaboration separate from delegated authority', () => {
  const sources = new CollaborationRunSources();
  sources.bind(identity, [], false);
  expect(sources.read(identity)).toEqual({ managed: false });
  sources.reserveSubject(identity.sessionKey, identity.sessionId);
  sources.bindCeiling(identity, sourceSafety);
  expect(sources.read(identity)).toEqual({ managed: true, sourceSafety });
  sources.retire(identity);
  expect(sources.read(identity)).toEqual({ managed: true });
});

it('binds a queued recipient from its exact native acknowledgement after scoped send access is retired', () => {
  const sources = new CollaborationRunSources();
  sources.reserveSubject(identity.sessionKey, identity.sessionId);
  sources.bindAccepted(identity, sourceSafety);
  sources.bindCeiling(identity, { ...sourceSafety, policyFingerprint: 'b'.repeat(64) });
  sources.bind(identity, []);
  expect(sources.read(identity)).toEqual({ managed: true, sourceSafety });
  const unrelated = { ...identity, runId: 'another-run' };
  sources.bind(unrelated, []);
  expect(sources.read(unrelated)).toEqual({ managed: true });
  sources.stop();
  sources.bindAccepted(identity, sourceSafety);
  expect(sources.read(identity)).toEqual({ managed: true });
});

it('retains an exact terminal received before the native accepted receipt', () => {
  const sources = new CollaborationRunSources();
  sources.reserveSubject(identity.sessionKey, identity.sessionId);
  sources.retire(identity);
  sources.bindAccepted(identity, sourceSafety);
  sources.bind(identity, [[`${identity.sourceSessionKey}|late-call`, grant()]]);
  expect(sources.read(identity)).toEqual({ managed: true });
});

it('fences this generation at capacity without evicting a revoked exact run', () => {
  const sources = new CollaborationRunSources();
  sources.reserveSubject(identity.sessionKey, identity.sessionId);
  for (let index = 0; index < 1024; index++) sources.bindCeiling({ ...identity, runId: `run-${index}` }, sourceSafety);
  const revoked = { ...identity, runId: 'run-0' };
  sources.retire(revoked);
  sources.bindCeiling({ ...identity, runId: 'overflow' }, sourceSafety);
  sources.bindAccepted(revoked, sourceSafety);
  expect(sources.read(revoked)).toEqual({ managed: true });
  expect(sources.isRetired(revoked)).toBe(true);
});

it('does not replace a run ceiling with a different late native acknowledgement', () => {
  const sources = new CollaborationRunSources();
  sources.reserveSubject(identity.sessionKey, identity.sessionId);
  sources.bindCeiling(identity, sourceSafety);
  expect(sources.isDelegated(identity)).toBe(false);
  sources.bindAccepted(identity, { ...sourceSafety, policyFingerprint: 'b'.repeat(64) });
  expect(sources.isRetired(identity)).toBe(true);
  expect(sources.read(identity)).toEqual({ managed: true });
});
