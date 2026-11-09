import { expect, it, vi } from 'vitest';

vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({ getSessionEntry: vi.fn() }));

import {
  assertDiscussionRuntime,
  discussionMemberPolicyLayers,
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
  inheritedToolDeny: ['exec'], modelOverride: 'source-model', authProfileOverride: 'source-account',
  agentRuntimeOverride: 'openclaw', nativeRuntimeConsent: true,
};
const member = {
  sessionId: 'member', permissionMode: 'read-only', inheritedToolAllow: ['read'],
  modelOverride: 'member-model', authProfileOverride: 'member-account',
  agentRuntimeOverride: 'acp-claude', nativeRuntimeConsent: false,
};

it('keeps independent safety layers and member execution preferences without granting execution', () => {
  const plan = discussionMemberPolicyLayers(config as never, 'organizer', source as never,
    'developer', member as never);

  expect(plan.sourceUpperBound).toMatchObject({
    permissionMode: 'guarded', inheritedToolAllow: ['group:fs'], inheritedToolDeny: ['exec'],
  });
  expect(plan.memberRestrictions).toMatchObject({ permissionMode: 'read-only', inheritedToolAllow: ['read'] });
  expect(plan.memberSessionPreferences).toMatchObject({
    modelOverride: 'member-model', authProfileOverride: 'member-account',
    agentRuntimeOverride: 'acp-claude', nativeRuntimeConsent: false,
  });
  expect(plan.sourceUpperBound).not.toHaveProperty('authProfileOverride');
  expect(plan.sourceUpperBound).not.toHaveProperty('agentRuntimeOverride');
  expect(plan.sourceUpperBound).not.toHaveProperty('nativeRuntimeConsent');
  expect(plan.memberAgentConfig).toEqual(config.agents.entries.developer);
  expect(() => assertDiscussionRuntime(config, 'developer', member))
    .toThrow('teamDiscussionSourcePolicyUnsupported');
});

it('fingerprints security independently of source model and credential rotation', () => {
  const read = (current: object) => discussionMemberPolicyLayers(config as never, 'organizer', current as never,
    'developer', member as never);
  const original = read(source);
  expect(read({ ...source, modelOverride: 'fallback', authProfileOverride: 'rotated' }).securityFingerprint)
    .toBe(original.securityFingerprint);
  expect(read({ ...source, inheritedToolDeny: ['read', 'exec'] }).securityFingerprint)
    .not.toBe(original.securityFingerprint);
  expect(source.inheritedToolDeny).toEqual(['exec']);
});

it('rejects borrowed-source substitution and creation-owned isolation', () => {
  expect(() => discussionMemberPolicyLayers(config as never, 'organizer', source as never,
    'organizer', source as never)).toThrow('teamDiscussionSourcePolicyUnsupported');
  expect(() => discussionMemberPolicyLayers(config as never, 'organizer', { ...source, sandbox: 'required' } as never,
    'developer', member as never)).toThrow('teamDiscussionSourcePolicyUnsupported');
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
