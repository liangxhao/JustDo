import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { GatewayConfigRecoveryKind, RepairFindingCode } from '../../shared/app/repairMode';
import {
  createGatewayConfigRecovery,
  readApprovedGatewayConfig,
} from './gatewayConfigRecovery';
import { inspectGatewayConfigRecovery, resolveRepairConfigPath } from './repairConfiguration';
import { repairDigest } from './repairFiles';
import { ensureRepairControlRoot } from './repairHandoff';
import type { RepairHandoffPlan } from './repairService';

vi.mock('../openclaw/config/models/providerSecretFile', () => ({
  restrictCredentialDirectory: vi.fn(), restrictCredentialFile: vi.fn(),
}));
vi.mock('./repairConfiguration', async importOriginal => ({
  ...await importOriginal<typeof import('./repairConfiguration')>(),
  inspectGatewayConfigRecovery: vi.fn(),
}));

let dataRoot: string;
let controlRoot: string;
let filename: string;

beforeEach(() => {
  vi.resetAllMocks();
  dataRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'gateway-config-recovery-'));
  controlRoot = ensureRepairControlRoot(dataRoot);
  filename = resolveRepairConfigPath(dataRoot);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, '{ broken');
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

test('rechecks the selected file on confirmation and the original source after handoff', async () => {
  const selected = path.join(dataRoot, 'proposed.json');
  fs.writeFileSync(selected, '{ "mcp": {} }');
  const enterMaintenance = vi.fn(async (_plan: RepairHandoffPlan, stage?: (directory: string) => void) => {
    stage?.(controlRoot);
    return true;
  });
  vi.mocked(inspectGatewayConfigRecovery).mockImplementation(async (_root, _runtime, options) => {
    const source = fs.readFileSync(filename);
    const replacement = fs.readFileSync(options!.replacementFile!);
    const code = RepairFindingCode.ConfigReplaceFromFile;
    return { candidate: { filename, source, replacement, code, fingerprint: repairDigest(Buffer.concat([source, replacement])) } };
  });
  const recovery = createGatewayConfigRecovery({
    dataRoot, controlRoot, runtimeRoot: 'runtime', available: () => true,
    getWriteBlocker: () => undefined,
    selectFile: async () => selected, openFile: async () => true, enterMaintenance,
  });
  const inspected = await recovery.selectGatewayConfig();
  expect(inspected?.option?.kind).toBe(GatewayConfigRecoveryKind.ReplaceFromFile);
  expect(fs.readdirSync(controlRoot)).toEqual([]);

  fs.writeFileSync(selected, '{ edited after selection');
  expect(await recovery.applyGatewayConfig(inspected!.option!.planId)).toBe(false);
  expect(enterMaintenance).not.toHaveBeenCalled();

  fs.writeFileSync(selected, '{ "mcp": {} }');
  const confirmed = await recovery.selectGatewayConfig();
  expect(await recovery.applyGatewayConfig(confirmed!.option!.planId)).toBe(true);
  const [approved] = enterMaintenance.mock.calls[0];
  expect((await readApprovedGatewayConfig(dataRoot, controlRoot, 'runtime', approved))?.replacement.toString()).toBe('{ "mcp": {} }');
  expect(await recovery.applyGatewayConfig(confirmed!.option!.planId)).toBe(false);

  fs.writeFileSync(filename, '{ edited by another writer');
  expect(await readApprovedGatewayConfig(dataRoot, controlRoot, 'runtime', approved)).toBeUndefined();
});

test('rejects a native backup changed after preview', async () => {
  const backupFile = `${filename}.last-good`;
  const replacement = Buffer.from('{ "gateway": { "mode": "local" } }');
  fs.writeFileSync(backupFile, replacement);
  const enterMaintenance = vi.fn(async () => true);
  const recovery = createGatewayConfigRecovery({
    dataRoot, controlRoot, runtimeRoot: 'runtime', available: () => true,
    getWriteBlocker: () => undefined,
    selectFile: async () => undefined, openFile: async () => true, enterMaintenance,
  });
  vi.mocked(inspectGatewayConfigRecovery).mockResolvedValue({
    candidate: {
      filename, source: fs.readFileSync(filename), replacement,
      code: RepairFindingCode.ConfigRestoreBackup, fingerprint: 'f'.repeat(64),
    },
  });
  const { option } = await recovery.inspectGatewayConfig();
  expect(option?.kind).toBe(GatewayConfigRecoveryKind.RestoreBackup);
  fs.writeFileSync(backupFile, '{ "mcp": {} }');

  expect(await recovery.applyGatewayConfig(option!.planId)).toBe(false);
  expect(enterMaintenance).not.toHaveBeenCalled();
});

test('shows the startup blocker instead of offering recovery that cannot be applied', async () => {
  vi.mocked(inspectGatewayConfigRecovery).mockResolvedValue({
    candidate: {
      filename, source: fs.readFileSync(filename), replacement: Buffer.from('{}'),
      code: RepairFindingCode.ConfigRestoreBackup, fingerprint: 'f'.repeat(64),
    },
  });
  const recovery = createGatewayConfigRecovery({
    dataRoot, controlRoot, runtimeRoot: 'runtime', available: () => true,
    getWriteBlocker: () => RepairFindingCode.StartupStatePending,
    selectFile: async () => undefined, openFile: async () => true, enterMaintenance: vi.fn(),
  });

  expect(await recovery.inspectGatewayConfig()).toEqual({
    finding: RepairFindingCode.StartupStatePending,
    canOpenConfig: true,
  });
});
