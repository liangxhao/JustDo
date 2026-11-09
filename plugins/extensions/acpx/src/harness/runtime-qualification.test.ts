import { expect, it } from 'vitest';

import { verifiedDiscussionModels } from './runtime-qualification.js';

it('keeps discussion qualification exact to the model, CLI, adapter and enforced policy tuple', () => {
  const codex = { target: 'codex' as const, cliVersion: 'codex-cli 0.166.0-alpha.6',
    adapterVersion: '2.1.1', policyVersion: 1 };
  expect(verifiedDiscussionModels(codex)).toEqual(['gpt-5.4']);
  expect(verifiedDiscussionModels({ ...codex, cliVersion: 'codex-cli 0.167.0-alpha.3.2' })).toEqual(['gpt-5.4']);
  const latestCodex = { ...codex, cliVersion: 'codex-cli 0.167.0-alpha.4.1' };
  expect(verifiedDiscussionModels(latestCodex)).toEqual(['gpt-5.4']);
  for (const changed of [undefined, { ...codex, cliVersion: 'codex-cli 0.166.0-alpha.5.1' },
    { ...codex, cliVersion: 'codex-cli 0.166.0-alpha.7' }, { ...codex, adapterVersion: 'future' },
    { ...codex, policyVersion: 2 }, { ...latestCodex, cliVersion: 'codex-cli 0.167.0-alpha.3.3' },
    { ...latestCodex, cliVersion: 'codex-cli 0.167.0-alpha.4.2' },
    { ...latestCodex, adapterVersion: 'future' }, { ...latestCodex, policyVersion: 2 }])
    expect(verifiedDiscussionModels(changed)).toEqual([]);
  expect(verifiedDiscussionModels({ target: 'claude', cliVersion: '2.1.259 (Claude Code)',
    adapterVersion: '0.85.1', policyVersion: 1 })).toEqual(['sonnet']);
  expect(verifiedDiscussionModels({ target: 'claude', cliVersion: 'future',
    adapterVersion: '0.85.1', policyVersion: 1 })).toEqual([]);
});
