import { beforeEach, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ entry: {} as Record<string, unknown> }));
vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({ getSessionEntryAsync: () => native.entry }));

import { assertSimpleCollaborationSourceSafety } from '../../collaboration/source-safety';

const key = 'agent:main:justdo:source';
let config: Record<string, any>;
const api = () => ({ runtime: { config: { current: () => config } }, logger: { warn: vi.fn() } }) as never;
beforeEach(() => {
  native.entry = { sessionId: 'source-native', lifecycleRevision: 'source-revision',
    sessionRoot: '/workspace', permissionMode: 'full', agentRuntimeOverride: 'openclaw' };
  config = { agents: { entries: { main: {} } }, tools: { allow: ['read', 'web_search', 'sessions_send'] } };
});

it('returns only native identity and a digest for the shared full local source policy', async () => {
  const receipt = await assertSimpleCollaborationSourceSafety(api(), key);
  expect(receipt).toMatchObject({ sessionKey: key, sessionId: 'source-native', lifecycleRevision: 'source-revision' });
  expect(receipt.policyFingerprint).toMatch(/^[a-f0-9]{64}$/u);
  expect(JSON.stringify(receipt)).not.toContain('web_search');
  await expect(assertSimpleCollaborationSourceSafety(api(), key, receipt)).resolves.toEqual(receipt);
});

it.each([
  { inheritedToolDeny: ['read'] }, { toolOverrides: { webSearch: false } },
  { execHost: 'node', execNode: 'restricted-node' }, { elevatedLevel: 'on' }, { sandbox: 'required' }, { nativeRuntimeConsent: {} },
])('rejects an independent peer for unsupported source session restrictions: %j', async policy => {
  Object.assign(native.entry, policy);
  await expect(assertSimpleCollaborationSourceSafety(api(), key)).rejects.toThrow('teamCollaborationSourcePolicyUnsupported');
});

it.each([{ tools: { deny: ['web_search'] } }, { modelPolicy: { allowedProviders: ['internal'] } }])(
  'rejects source assistant ceilings rather than silently dropping them: %j', async policy => {
    Object.assign(config.agents.entries.main, policy);
    await expect(assertSimpleCollaborationSourceSafety(api(), key)).rejects.toThrow('teamCollaborationSourcePolicyUnsupported');
  });

it('rejects a stale cross-await receipt after native identity or shared policy changes', async () => {
  const receipt = await assertSimpleCollaborationSourceSafety(api(), key);
  native.entry.lifecycleRevision = 'replacement';
  await expect(assertSimpleCollaborationSourceSafety(api(), key, receipt)).rejects.toThrow('teamCollaborationSourcePolicyUnsupported');
  native.entry.lifecycleRevision = 'source-revision';
  config.tools.deny = ['read'];
  await expect(assertSimpleCollaborationSourceSafety(api(), key, receipt)).rejects.toThrow('teamCollaborationSourcePolicyUnsupported');
});

it('does not infer the selected source runtime from unrelated model aliases', async () => {
  config.agents.defaults = { models: { 'acp-claude/sonnet': { agentRuntime: { id: 'acp-claude' } } } };
  await expect(assertSimpleCollaborationSourceSafety(api(), key)).resolves.toMatchObject({ sessionKey: key });
  delete native.entry.agentRuntimeOverride;
  await expect(assertSimpleCollaborationSourceSafety(api(), key)).rejects.toThrow('teamCollaborationSourcePolicyUnsupported');
});

it('keeps the source policy stable when native finalization writes builtin historical harness metadata', async () => {
  const receipt = await assertSimpleCollaborationSourceSafety(api(), key);
  native.entry.agentHarnessId = 'openclaw';
  await expect(assertSimpleCollaborationSourceSafety(api(), key, receipt)).resolves.toEqual(receipt);
  native.entry.agentHarnessId = 'acp-claude';
  await expect(assertSimpleCollaborationSourceSafety(api(), key, receipt)).rejects.toThrow('teamCollaborationSourcePolicyUnsupported');
});
