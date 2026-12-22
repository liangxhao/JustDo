import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RepairFindingCode } from '../../shared/app/repairMode';
import { validatesStandaloneRecoveryConfig } from './repairConfiguration';
import { applyRepairConfiguration, recoverInterruptedConfiguration } from './repairConfigurationTransaction';
import { hasInterruptedRepair, REPAIR_CONFIGURATION_RECORD } from './repairModePaths';
import { withRepairGatewayConfigOwner } from './repairRuntimeConfigLock';

vi.mock('./repairRuntimeConfigLock', () => ({
  loadRepairConfigLock: async () => (_file: string, _options: unknown, operation: () => Promise<unknown>) => operation(),
  withRepairGatewayConfigOwner: vi.fn((_root, _filename, operation) => operation(() => {})),
}));
vi.mock('./repairConfiguration', async importOriginal => ({
  ...await importOriginal<typeof import('./repairConfiguration')>(),
  validatesStandaloneRecoveryConfig: vi.fn(),
}));

let sandbox: string;
let dataRoot: string;
let controlRoot: string;
let runtimeRoot: string;
let filename: string;
const source = Buffer.from('{"gateway":{"bind":"localhost"}}');
const replacement = Buffer.from('{"gateway":{"bind":"loopback"}}');
const newer = Buffer.from('{"gateway":{"port":17777}}');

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
    vi.mocked(validatesStandaloneRecoveryConfig).mockReset().mockResolvedValue(false);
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
    const published = await applyRepairConfiguration(context, candidate, vi.fn(), () => {
      fs.writeFileSync(filename, newer);
    });

    expect(published).toEqual({ applied: false, finding: RepairFindingCode.RepairFailed });
    expect(hasInterruptedRepair(controlRoot)).toBe(true);
    expect(await recoverInterruptedConfiguration(context)).toEqual({
      recovered: false, finding: RepairFindingCode.ConfigurationChangedSinceRepair,
    });
    expect(fs.readFileSync(filename)).toEqual(newer);

    fs.writeFileSync(filename, replacement);
    expect(await recoverInterruptedConfiguration(context)).toEqual({ recovered: true });
    expect(fs.readFileSync(filename)).toEqual(source);
    expect(hasInterruptedRepair(controlRoot)).toBe(false);
  });

  it('never leaves an interruption for a candidate that was not published', async () => {
    const { context, candidate } = fixture();

    const result = await applyRepairConfiguration(context, candidate, () => {
      fs.writeFileSync(filename, newer);
    }, vi.fn());

    expect(result).toEqual({ applied: false, finding: RepairFindingCode.PlanChanged });
    expect(fs.readFileSync(filename)).toEqual(newer);
    expect(hasInterruptedRepair(controlRoot)).toBe(false);
  });

  it('waits for exclusive native ownership before recovering an interrupted Gateway repair', async () => {
    const { context, candidate } = fixture();
    const published = await applyRepairConfiguration(context, { ...candidate, code: RepairFindingCode.ConfigMcpIsolation },
      vi.fn(), () => { fs.writeFileSync(filename, newer); });
    expect(published.applied).toBe(false);
    fs.writeFileSync(filename, replacement);
    vi.mocked(withRepairGatewayConfigOwner).mockRejectedValueOnce(new Error('A different Gateway owns the profile.'));

    expect(await recoverInterruptedConfiguration(context)).toEqual({
      recovered: false, finding: RepairFindingCode.RepairInterrupted,
    });
    expect(fs.readFileSync(filename)).toEqual(replacement);
    expect(hasInterruptedRepair(controlRoot)).toBe(true);

    expect(await recoverInterruptedConfiguration(context)).toEqual({ recovered: true });
    expect(fs.readFileSync(filename)).toEqual(source);
    expect(hasInterruptedRepair(controlRoot)).toBe(false);
  });

  it('archives the record and preserves the backup when a newer exact configuration validates', async () => {
    const { context, candidate } = fixture();
    await applyRepairConfiguration(context, candidate, vi.fn(), () => { fs.writeFileSync(filename, newer); });
    const marker = fs.readFileSync(path.join(controlRoot, REPAIR_CONFIGURATION_RECORD));
    vi.mocked(validatesStandaloneRecoveryConfig).mockResolvedValueOnce(true);

    expect(await recoverInterruptedConfiguration(context)).toEqual({ recovered: true });

    expect(validatesStandaloneRecoveryConfig).toHaveBeenCalledExactlyOnceWith(runtimeRoot, newer);
    expect(hasInterruptedRepair(controlRoot)).toBe(false);
    expect(fs.readFileSync(filename)).toEqual(newer);
    const files = fs.readdirSync(controlRoot);
    const archived = files.find(name => name.startsWith('configuration-repair-superseded-'));
    const backup = files.find(name => name.startsWith('configuration-backup-'));
    expect(fs.readFileSync(path.join(controlRoot, archived!))).toEqual(marker);
    expect(fs.readFileSync(path.join(controlRoot, backup!))).toEqual(source);
  });

  it('keeps the recovery fence when the newer configuration changes during validation', async () => {
    const { context, candidate } = fixture();
    await applyRepairConfiguration(context, candidate, vi.fn(), () => { fs.writeFileSync(filename, newer); });
    const modified = Buffer.from('{"gateway":{"port":17778}}');
    vi.mocked(validatesStandaloneRecoveryConfig).mockImplementationOnce(async () => {
      fs.writeFileSync(filename, modified);
      return true;
    });

    expect(await recoverInterruptedConfiguration(context)).toEqual({
      recovered: false, finding: RepairFindingCode.ConfigurationChangedSinceRepair,
    });

    expect(hasInterruptedRepair(controlRoot)).toBe(true);
    expect(fs.readFileSync(filename)).toEqual(modified);
  });

  it.each([
    { issue: 'invalid record', finding: RepairFindingCode.RecoveryRecordUnavailable },
    { issue: 'different profile', finding: RepairFindingCode.ProfileChanged },
    { issue: 'unverified backup', finding: RepairFindingCode.RecoveryRecordUnavailable },
  ])('preserves the active repair record when recovery evidence has an $issue', async ({ issue, finding }) => {
    const { context, candidate } = fixture();
    await applyRepairConfiguration(context, candidate, vi.fn(), () => { fs.writeFileSync(filename, newer); });
    const marker = path.join(controlRoot, REPAIR_CONFIGURATION_RECORD);
    vi.mocked(validatesStandaloneRecoveryConfig).mockResolvedValueOnce(true);
    switch (issue) {
      case 'invalid record':
        fs.writeFileSync(marker, '{');
        break;
      case 'different profile': {
        const record = JSON.parse(fs.readFileSync(marker, 'utf8'));
        fs.writeFileSync(marker, JSON.stringify({ ...record, profile: '1:2:3' }));
        break;
      }
      case 'unverified backup': {
        const backup = fs.readdirSync(controlRoot).find(name => name.startsWith('configuration-backup-'));
        fs.writeFileSync(path.join(controlRoot, backup!), newer);
        break;
      }
    }

    expect(await recoverInterruptedConfiguration(context)).toEqual({ recovered: false, finding });

    expect(hasInterruptedRepair(controlRoot)).toBe(true);
    expect(fs.readFileSync(filename)).toEqual(newer);
  });
});
