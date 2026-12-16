import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RepairFindingCode } from '../../shared/app/repairMode';
import { applyRepairConfiguration, recoverInterruptedConfiguration } from './repairConfigurationTransaction';
import { hasInterruptedRepair } from './repairModePaths';
import { withRepairGatewayConfigOwner } from './repairRuntimeConfigLock';

vi.mock('./repairRuntimeConfigLock', () => ({
  loadRepairConfigLock: async () => (_file: string, _options: unknown, operation: () => Promise<unknown>) => operation(),
  withRepairGatewayConfigOwner: vi.fn((_root, _filename, operation) => operation(() => {})),
}));

let sandbox: string;
let dataRoot: string;
let controlRoot: string;
let runtimeRoot: string;
let filename: string;
const source = Buffer.from('{"gateway":{"bind":"localhost"}}');
const replacement = Buffer.from('{"gateway":{"bind":"loopback"}}');

function fixture() {
  return {
    context: { dataRoot, controlRoot, runtimeRoot, canWrite: () => true },
    candidate: {
      filename, source, replacement, code: RepairFindingCode.ConfigLegacyBinding, fingerprint: 'f'.repeat(64),
    },
  };
}

describe('configuration backup and exact recovery', () => {
  beforeEach(() => {
    sandbox = fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()), 'config-transaction-test-'));
    dataRoot = path.join(sandbox, 'profile');
    controlRoot = path.join(sandbox, 'control');
    runtimeRoot = path.join(sandbox, 'runtime');
    filename = path.join(dataRoot, 'openclaw', 'state', 'openclaw.json');
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.mkdirSync(controlRoot);
    fs.writeFileSync(filename, source);
  });

  afterEach(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  it('rolls back an exact publication when the final verification fails', async () => {
    const { context, candidate } = fixture();
    const verifying = vi.fn(() => { throw new Error('Verification failed in this fixture.'); });

    const published = await applyRepairConfiguration(context, candidate, vi.fn(), verifying);

    const backup = fs.readdirSync(controlRoot).find(name => name.startsWith('configuration-backup-'));
    expect(fs.readFileSync(path.join(controlRoot, backup!))).toEqual(source);
    expect(verifying).toHaveBeenCalledOnce();
    expect(published).toEqual({ applied: false, finding: RepairFindingCode.RepairFailed });
    expect(fs.readFileSync(filename)).toEqual(source);
    expect(hasInterruptedRepair(controlRoot)).toBe(false);
  });

  it('keeps an unexpected modification and resumes recovery only for the recorded candidate', async () => {
    const { context, candidate } = fixture();
    const unexpected = Buffer.from('{"gateway":{"port":17777}}');

    const published = await applyRepairConfiguration(context, candidate, vi.fn(), () => {
      fs.writeFileSync(filename, unexpected);
    });

    expect(published).toEqual({ applied: false, finding: RepairFindingCode.RepairFailed });
    expect(hasInterruptedRepair(controlRoot)).toBe(true);
    expect(await recoverInterruptedConfiguration(context)).toBe(false);
    expect(fs.readFileSync(filename)).toEqual(unexpected);

    fs.writeFileSync(filename, replacement);
    expect(await recoverInterruptedConfiguration(context)).toBe(true);
    expect(fs.readFileSync(filename)).toEqual(source);
    expect(hasInterruptedRepair(controlRoot)).toBe(false);
  });

  it('never leaves an interruption for a candidate that was not published', async () => {
    const { context, candidate } = fixture();
    const newer = Buffer.from('{"gateway":{"port":17777}}');

    const result = await applyRepairConfiguration(context, candidate, () => {
      fs.writeFileSync(filename, newer);
    }, vi.fn());

    expect(result).toEqual({ applied: false, finding: RepairFindingCode.PlanChanged });
    expect(fs.readFileSync(filename)).toEqual(newer);
    expect(hasInterruptedRepair(controlRoot)).toBe(false);
  });

  it('waits for exclusive native ownership before recovering an interrupted Gateway repair', async () => {
    const { context, candidate } = fixture();
    const newer = Buffer.from('{"gateway":{"port":17777}}');
    const published = await applyRepairConfiguration(context, { ...candidate, code: RepairFindingCode.ConfigMcpIsolation },
      vi.fn(), () => { fs.writeFileSync(filename, newer); });
    expect(published.applied).toBe(false);
    fs.writeFileSync(filename, replacement);
    vi.mocked(withRepairGatewayConfigOwner).mockRejectedValueOnce(new Error('A different Gateway owns the profile.'));

    expect(await recoverInterruptedConfiguration(context)).toBe(false);
    expect(fs.readFileSync(filename)).toEqual(replacement);
    expect(hasInterruptedRepair(controlRoot)).toBe(true);

    expect(await recoverInterruptedConfiguration(context)).toBe(true);
    expect(fs.readFileSync(filename)).toEqual(source);
    expect(hasInterruptedRepair(controlRoot)).toBe(false);
  });
});
