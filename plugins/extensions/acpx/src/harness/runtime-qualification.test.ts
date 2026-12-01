import { expect, it } from 'vitest';

import { verifiedDiscussionModels } from './managed-targets.js';

it('keeps discussion qualification exact to the model, CLI, adapter and enforced policy tuple', () => {
  const codex = { target: 'codex' as const, cliVersion: 'codex-cli 0.166.0-alpha.6',
    adapterVersion: '2.1.1', policyVersion: 1 };
  expect(verifiedDiscussionModels('codex', codex)).toEqual(['gpt-5.4']);
  expect(verifiedDiscussionModels('codex', { ...codex, cliVersion: 'codex-cli 0.167.0-alpha.3.2' })).toEqual(['gpt-5.4']);
  const latestCodex = { ...codex, cliVersion: 'codex-cli 0.167.0-alpha.4.1' };
  expect(verifiedDiscussionModels('codex', latestCodex)).toEqual(['gpt-5.4']);
  for (const changed of [undefined, { ...codex, cliVersion: 'codex-cli 0.166.0-alpha.5.1' },
    { ...codex, cliVersion: 'codex-cli 0.166.0-alpha.7' }, { ...codex, adapterVersion: 'future' },
    { ...codex, policyVersion: 2 }, { ...latestCodex, cliVersion: 'codex-cli 0.167.0-alpha.3.3' },
    { ...latestCodex, cliVersion: 'codex-cli 0.167.0-alpha.4.2' },
    { ...latestCodex, adapterVersion: 'future' }, { ...latestCodex, policyVersion: 2 }])
    expect(verifiedDiscussionModels('codex', changed)).toEqual([]);
  expect(verifiedDiscussionModels('claude', { target: 'claude', cliVersion: '2.1.259 (Claude Code)',
    adapterVersion: '0.85.1', policyVersion: 1 })).toEqual(['sonnet']);
  expect(verifiedDiscussionModels('claude', { target: 'claude', cliVersion: 'future',
    adapterVersion: '0.85.1', policyVersion: 1 })).toEqual([]);
  const native = { target: 'opencode' as const, cliVersion: '2.2.7',
    adapterVersion: 'native-acp', policyVersion: 1, modelId: 'fixture/model' };
  expect(verifiedDiscussionModels('opencode', native)).toEqual(['fixture/model']);
  expect(verifiedDiscussionModels('hermes', native)).toEqual([]);
});
