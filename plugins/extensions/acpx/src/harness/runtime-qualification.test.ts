import { expect, it } from 'vitest';

import { verifiedDiscussionModels } from './managed-targets.js';

it('qualifies the Codex adapter policy for discussion without a CLI version', () => {
  const codex = { target: 'codex' as const, adapterVersion: '2.1.1', policyVersion: 1 };
  expect(verifiedDiscussionModels('codex', codex)).toEqual(['gpt-5.4']);
  for (const changed of [undefined, { ...codex, adapterVersion: 'future' }, { ...codex, policyVersion: 2 }])
    expect(verifiedDiscussionModels('codex', changed)).toEqual([]);
});

it('qualifies only the declared model and launch policy for other runtimes', () => {
  expect(verifiedDiscussionModels('claude', { target: 'claude', cliVersion: '2.1.259 (Claude Code)',
    adapterVersion: '0.85.1', policyVersion: 1 })).toEqual(['sonnet']);
  expect(verifiedDiscussionModels('claude', { target: 'claude', cliVersion: 'future',
    adapterVersion: '0.85.1', policyVersion: 1 })).toEqual([]);
  const native = { target: 'opencode' as const, cliVersion: '2.2.7',
    adapterVersion: 'native-acp', policyVersion: 1, modelId: 'fixture/model' };
  expect(verifiedDiscussionModels('opencode', native)).toEqual(['fixture/model']);
  expect(verifiedDiscussionModels('hermes', native)).toEqual([]);
});
