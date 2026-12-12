import { expect, it, vi } from 'vitest';

vi.mock('openclaw/plugin-sdk/session-binding-runtime', async () =>
  (await import('./fixtures/sessionBinding')).sessionBindingFixture(() => undefined),
);
vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({ getSessionEntryAsync: vi.fn() }));

import {
  assertDiscussionRuntime,
  resolveDiscussionMemberSecurity,
} from '../../discussion/discussion-source-policy';

const config = {
  agents: { entries: {
    organizer: { model: 'internal/source', runtime: { type: 'embedded' },
      tools: { allow: ['group:fs'], deny: ['exec'] }, skills: ['source-only'] },
    developer: { workspace: '/roles/developer', model: 'acp-claude/native/model',
      runtime: { type: 'acp' }, tools: { allow: ['read'] }, skills: ['implementation'] },
  } },
};
const source = {
  sessionId: 'source', permissionMode: 'guarded', inheritedToolAllow: ['group:fs'],
  inheritedToolDeny: ['exec'], agentRuntimeOverride: 'openclaw',
};
const member = {
  sessionId: 'member', permissionMode: 'full', inheritedToolAllow: ['read'],
  agentRuntimeOverride: 'acp-claude',
};

it('rejects the external member as a discussion organizer', () => {
  expect(() => assertDiscussionRuntime(config, 'developer', member))
    .toThrow('teamDiscussionSourcePolicyUnsupported');
});

it('rejects borrowed-source substitution and creation-owned isolation', () => {
  const matcher = vi.fn(() => () => true);
  expect(() => resolveDiscussionMemberSecurity(config as never, 'organizer', source as never,
    'organizer', source as never, matcher)).toThrow('teamDiscussionSourcePolicyUnsupported');
  expect(() => resolveDiscussionMemberSecurity(config as never, 'organizer', { ...source, sandbox: 'required' } as never,
    'developer', member as never, matcher)).toThrow('teamDiscussionSourcePolicyUnsupported');
  expect(matcher).not.toHaveBeenCalled();
});

it('does not discard a source model/provider ceiling while retaining member execution preferences', () => {
  const cfg = { ...config, agents: { entries: { ...config.agents.entries,
    organizer: { ...config.agents.entries.organizer, modelPolicy: { allowedProviders: ['internal'] } },
  } } };
  const matcher = vi.fn(() => () => true);
  expect(() => resolveDiscussionMemberSecurity(cfg as never, 'organizer', source as never,
    'developer', member as never, matcher)).toThrow('teamDiscussionSourcePolicyUnsupported');
  expect(matcher).not.toHaveBeenCalled();
});
