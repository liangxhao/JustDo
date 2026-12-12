import { expect, it } from 'vitest';

import { DiscussionMemberIngress } from '../../discussion/discussion-member-ingress';

const identity = { sessionKey: 'agent:member:agent-team:group:room', sessionId: 'native-member',
  lifecycleRevision: 'revision', runId: 'native-run' };

it.each(['prompt-first', 'execution-first'] as const)('joins exact native facts in %s order', order => {
  const ingress = new DiscussionMemberIngress();
  ingress.open(identity, 'participant');
  const first = order === 'prompt-first' ? ingress.capture.bind(ingress) : ingress.start.bind(ingress);
  const last = order === 'prompt-first' ? ingress.start.bind(ingress) : ingress.capture.bind(ingress);
  first(identity, 'participant');
  expect(ingress.allows(identity, 'participant')).toBe(false);
  last(identity, 'participant');
  expect(ingress.allows(identity, 'participant')).toBe(true);
  expect(ingress.allows({ ...identity, sessionId: 'replacement' }, 'participant')).toBe(false);
  expect(ingress.allows({ ...identity, lifecycleRevision: 'replacement' }, 'participant')).toBe(false);
  expect(ingress.allows({ ...identity, runId: 'another-run' }, 'participant')).toBe(false);
  expect(ingress.allows(identity, 'another-participant')).toBe(false);
});

it('does not let an old or conflicting participant resume the same native run', () => {
  const ingress = new DiscussionMemberIngress();
  ingress.open(identity, 'first');
  expect(() => ingress.open(identity, 'second')).toThrow('teamDiscussionBusy');
  ingress.capture(identity, 'first');
  ingress.start(identity, 'second');
  ingress.capture(identity, 'second');
  expect(ingress.allows(identity, 'second')).toBe(false);
});

it.each(['terminal-before-prompt', 'terminal-before-start', 'terminal-after-start'] as const)(
  'keeps a tombstone for %s and late callbacks', order => {
    const ingress = new DiscussionMemberIngress();
    ingress.open(identity, 'participant');
    if (order !== 'terminal-before-prompt') ingress.capture(identity, 'participant');
    if (order === 'terminal-after-start') ingress.start(identity, 'participant');
    ingress.retireRun(identity.sessionKey, identity.sessionId, identity.runId);
    ingress.capture(identity, 'participant'); ingress.start(identity, 'participant');
    expect(ingress.allows(identity, 'participant')).toBe(false);
  },
);

it('discards closed participant records and ignores unrelated terminals without exhausting later runs', () => {
  const ingress = new DiscussionMemberIngress(1);
  ingress.open(identity, 'participant');
  ingress.retireRun('agent:other:room', 'other-session', 'unrelated');
  ingress.retireRun(identity.sessionKey, 'retired-session', 'unrelated');
  ingress.capture(identity, 'participant'); ingress.start(identity, 'participant');
  expect(ingress.allows(identity, 'participant')).toBe(true);
  ingress.retireRun(identity.sessionKey, identity.sessionId, 'extra');
  expect(ingress.allows(identity, 'participant')).toBe(false);
  ingress.close(identity.sessionKey, 'participant');
  ingress.open(identity, 'successor');
  ingress.retireRun(identity.sessionKey, identity.sessionId, identity.runId);
  ingress.capture(identity, 'participant'); ingress.start(identity, 'participant');
  expect(ingress.allows(identity, 'participant')).toBe(false);
  // A terminal applies only to its exact native run and cannot authorize a new turn.
  ingress.close(identity.sessionKey, 'successor');
  ingress.open(identity, 'next');
  const next = { ...identity, runId: 'later-native-run' };
  ingress.capture(next, 'next'); ingress.start(next, 'next');
  expect(ingress.allows(next, 'next')).toBe(true);
});

it('retires all native facts on service stop', () => {
  const ingress = new DiscussionMemberIngress();
  ingress.open(identity, 'participant');
  ingress.capture(identity, 'participant'); ingress.start(identity, 'participant');
  ingress.stop();
  ingress.capture(identity, 'participant'); ingress.start(identity, 'participant');
  expect(ingress.allows(identity, 'participant')).toBe(false);
});
