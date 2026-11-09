import { beforeEach, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ entry: {} as Record<string, unknown> }));
vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({ getSessionEntry: () => native.entry }));

import { assertSimpleCollaborationSourceSafety } from '../../collaboration/source-safety';

const key = 'agent:main:justdo:source';
let config: Record<string, any>;
const api = () => ({ runtime: { config: { current: () => config } }, logger: { warn: vi.fn() } }) as never;
beforeEach(() => {
  native.entry = { sessionId: 'source-native', lifecycleRevision: 'source-revision',
    sessionRoot: '/workspace', permissionMode: 'full', agentRuntimeOverride: 'openclaw' };
  config = { agents: { entries: { main: {} } }, tools: { allow: ['read', 'web_search', 'sessions_send'] } };
});

it('returns only native identity and a digest for the shared full local source policy', () => {
  const receipt = assertSimpleCollaborationSourceSafety(api(), key);
  expect(receipt).toMatchObject({ sessionKey: key, sessionId: 'source-native', lifecycleRevision: 'source-revision' });
  expect(receipt.policyFingerprint).toMatch(/^[a-f0-9]{64}$/u);
  expect(JSON.stringify(receipt)).not.toContain('web_search');
  expect(assertSimpleCollaborationSourceSafety(api(), key, receipt)).toEqual(receipt);
});

it.each([
  { inheritedToolDeny: ['read'] }, { toolOverrides: { webSearch: false } },
  { execHost: 'node', execNode: 'restricted-node' }, { elevatedLevel: 'on' }, { sandbox: 'required' }, { nativeRuntimeConsent: {} },
])('rejects an independent peer for unsupported source session restrictions: %j', policy => {
  Object.assign(native.entry, policy);
  expect(() => assertSimpleCollaborationSourceSafety(api(), key)).toThrow('teamCollaborationSourcePolicyUnsupported');
});

it.each([{ tools: { deny: ['web_search'] } }, { modelPolicy: { allowedProviders: ['internal'] } }])(
  'rejects source assistant ceilings rather than silently dropping them: %j', policy => {
    Object.assign(config.agents.entries.main, policy);
    expect(() => assertSimpleCollaborationSourceSafety(api(), key)).toThrow('teamCollaborationSourcePolicyUnsupported');
  });

it('rejects a stale cross-await receipt after native identity or shared policy changes', () => {
  const receipt = assertSimpleCollaborationSourceSafety(api(), key);
  native.entry.lifecycleRevision = 'replacement';
  expect(() => assertSimpleCollaborationSourceSafety(api(), key, receipt)).toThrow('teamCollaborationSourcePolicyUnsupported');
  native.entry.lifecycleRevision = 'source-revision';
  config.tools.deny = ['read'];
  expect(() => assertSimpleCollaborationSourceSafety(api(), key, receipt)).toThrow('teamCollaborationSourcePolicyUnsupported');
});

it('does not infer the selected source runtime from unrelated model aliases', () => {
  config.agents.defaults = { models: { 'acp-claude/sonnet': { agentRuntime: { id: 'acp-claude' } } } };
  expect(assertSimpleCollaborationSourceSafety(api(), key)).toMatchObject({ sessionKey: key });
  delete native.entry.agentRuntimeOverride;
  expect(() => assertSimpleCollaborationSourceSafety(api(), key)).toThrow('teamCollaborationSourcePolicyUnsupported');
});

it('keeps the source policy stable when native finalization writes builtin historical harness metadata', () => {
  const receipt = assertSimpleCollaborationSourceSafety(api(), key);
  native.entry.agentHarnessId = 'openclaw';
  expect(assertSimpleCollaborationSourceSafety(api(), key, receipt)).toEqual(receipt);
  native.entry.agentHarnessId = 'acp-claude';
  expect(() => assertSimpleCollaborationSourceSafety(api(), key, receipt)).toThrow('teamCollaborationSourcePolicyUnsupported');
});
