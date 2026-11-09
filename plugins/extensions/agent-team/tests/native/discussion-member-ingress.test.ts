import { expect, it } from 'vitest';

import { DiscussionMemberIngress } from '../../discussion/discussion-member-ingress';

const identity = { sessionKey: 'agent:member:agent-team:group:room', sessionId: 'native-member',
  lifecycleRevision: 'revision', runId: 'native-run' };

it.each(['prompt-first', 'execution-first'] as const)('joins exact native facts in %s order', order => {
  const ingress = new DiscussionMemberIngress();
  const first = order === 'prompt-first' ? ingress.capture.bind(ingress) : ingress.start.bind(ingress);
  const last = order === 'prompt-first' ? ingress.start.bind(ingress) : ingress.capture.bind(ingress);
  first(identity, 'participant');
  expect(ingress.admits(identity, 'participant')).toBe(order === 'prompt-first');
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
  ingress.capture(identity, 'first');
  ingress.start(identity, 'second');
  ingress.capture(identity, 'second');
  expect(ingress.allows(identity, 'second')).toBe(false);
});

it.each(['terminal-before-prompt', 'terminal-before-start', 'terminal-after-start'] as const)(
  'keeps a tombstone for %s and late callbacks', order => {
    const ingress = new DiscussionMemberIngress();
    if (order !== 'terminal-before-prompt') ingress.capture(identity, 'participant');
    if (order === 'terminal-after-start') ingress.start(identity, 'participant');
    ingress.retire(identity);
    ingress.capture(identity, 'participant'); ingress.start(identity, 'participant');
    expect(ingress.allows(identity, 'participant')).toBe(false);
  },
);

it('fails closed without evicting old tombstones at the generation capacity', () => {
  const ingress = new DiscussionMemberIngress(1);
  ingress.capture(identity, 'participant'); ingress.start(identity, 'participant');
  expect(ingress.allows(identity, 'participant')).toBe(true);
  ingress.retire({ ...identity, runId: 'extra' });
  expect(ingress.allows(identity, 'participant')).toBe(false);
  ingress.capture(identity, 'participant'); ingress.start(identity, 'participant');
  expect(ingress.allows(identity, 'participant')).toBe(false);
});

it('retires all native facts on service stop', () => {
  const ingress = new DiscussionMemberIngress();
  ingress.capture(identity, 'participant'); ingress.start(identity, 'participant');
  ingress.stop();
  ingress.capture(identity, 'participant'); ingress.start(identity, 'participant');
  expect(ingress.allows(identity, 'participant')).toBe(false);
});
