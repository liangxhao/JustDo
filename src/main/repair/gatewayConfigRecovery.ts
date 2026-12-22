import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  type GatewayConfigRecoveryInspection,
  GatewayConfigRecoveryKind,
  RepairFindingCode,
} from '../../shared/app/repairMode';
import { assertCanonicalDirectory } from '../storage/relocationState';
import {
  type ConfigurationRepairCandidate,
  inspectGatewayConfigRecovery,
  MAX_CONFIG_BYTES,
  resolveNativeConfigBackupPath,
  resolveRepairConfigPath,
} from './repairConfiguration';
import { publishRepairFile, readRepairFile, repairDigest, repairFileStat } from './repairFiles';
import { hasInterruptedRepair } from './repairModePaths';
import type { RepairHandoffPlan } from './repairService';

function candidatePath(controlRoot: string, planId: string): string {
  return path.join(controlRoot, `gateway-config-candidate-${planId}.json`);
}

const recoveryKinds = {
  [RepairFindingCode.ConfigMcpIsolation]: GatewayConfigRecoveryKind.IsolateMcp,
  [RepairFindingCode.ConfigRestoreBackup]: GatewayConfigRecoveryKind.RestoreBackup,
  [RepairFindingCode.ConfigReplaceFromFile]: GatewayConfigRecoveryKind.ReplaceFromFile,
} as const;

export type GatewayConfigRecoveryCode = keyof typeof recoveryKinds;

export function isGatewayConfigRecoveryCode(code: unknown): code is GatewayConfigRecoveryCode {
  return typeof code === 'string' && Object.hasOwn(recoveryKinds, code);
}

export function discardStagedGatewayConfig(controlRoot: string, planId: string): void {
  fs.rmSync(candidatePath(assertCanonicalDirectory(controlRoot), planId), { force: true });
}

export async function readApprovedGatewayConfig(
  dataRoot: string,
  controlRoot: string,
  runtimeRoot: string,
  approved: RepairHandoffPlan,
): Promise<ConfigurationRepairCandidate | undefined> {
  if (!approved.gatewayConfigCode) return undefined;
  const code = approved.gatewayConfigCode;
  const inspection = code === RepairFindingCode.ConfigMcpIsolation
    ? await inspectGatewayConfigRecovery(dataRoot, runtimeRoot, { isolateOnly: true })
    : await inspectGatewayConfigRecovery(dataRoot, runtimeRoot, {
        replacementFile: candidatePath(controlRoot, approved.id),
        replacementCode: code === RepairFindingCode.ConfigRestoreBackup ? code : undefined,
      });
  const candidate = inspection.candidate;
  const [target] = approved.targets;
  return target?.kind === 'configuration' && candidate?.fingerprint === target.fingerprint ? candidate : undefined;
}

export function createGatewayConfigRecovery(deps: {
  dataRoot: string;
  controlRoot: string;
  runtimeRoot: string;
  available: () => boolean;
  getWriteBlocker: () => RepairFindingCode | undefined;
  selectFile: () => Promise<string | undefined>;
  openFile: (filename: string) => Promise<boolean>;
  enterMaintenance: (plan: RepairHandoffPlan, stage?: (directory: string) => void) => Promise<boolean>;
}) {
  const { dataRoot, controlRoot, runtimeRoot } = deps;
  const filename = resolveRepairConfigPath(dataRoot);
  let pending: {
    id: string;
    sourceDigest: string;
    fingerprint: string;
    code: GatewayConfigRecoveryCode;
    replacement?: { filename: string; digest: string };
  } | undefined;
  let busy = false;
  const openableConfig = () => {
    try {
      assertCanonicalDirectory(path.dirname(filename));
      return repairFileStat(filename) ? filename : undefined;
    } catch {
      return undefined;
    }
  };
  const unavailable = (): GatewayConfigRecoveryInspection => ({
    finding: RepairFindingCode.CheckUnavailable,
    canOpenConfig: !!openableConfig(),
  });
  const inspect = async (replacementFile?: string): Promise<GatewayConfigRecoveryInspection> => {
    pending = undefined;
    if (!deps.available() || hasInterruptedRepair(controlRoot)) return unavailable();
    const inspection = await inspectGatewayConfigRecovery(dataRoot, runtimeRoot, { replacementFile });
    const result: GatewayConfigRecoveryInspection = { finding: inspection.finding, canOpenConfig: !!openableConfig() };
    const { candidate } = inspection;
    if (!candidate || !isGatewayConfigRecoveryCode(candidate.code) || !deps.available()) return result;
    const blocker = deps.getWriteBlocker();
    if (blocker) return { ...result, finding: blocker };
    const id = randomUUID();
    const selected = candidate.code === RepairFindingCode.ConfigRestoreBackup
      ? resolveNativeConfigBackupPath(dataRoot) : replacementFile;
    pending = {
      id,
      code: candidate.code,
      sourceDigest: repairDigest(candidate.source),
      fingerprint: candidate.fingerprint,
      replacement: selected ? { filename: selected, digest: repairDigest(candidate.replacement) } : undefined,
    };
    return {
      ...result,
      option: {
        planId: id,
        kind: recoveryKinds[candidate.code],
        serverName: inspection.mcpServerName,
        field: inspection.mcpField,
        backupAt: inspection.backupAt,
      },
    };
  };
  const run = async <T>(operation: () => Promise<T>, fallback: () => T): Promise<T> => {
    if (busy) return fallback();
    busy = true;
    try { return await operation(); }
    catch { return fallback(); }
    finally { busy = false; }
  };
  return {
    inspectGatewayConfig: () => run(() => inspect(), unavailable),
    selectGatewayConfig: () => run(async () => {
      if (!deps.available()) return unavailable();
      const selected = await deps.selectFile();
      return selected ? inspect(selected) : null;
    }, unavailable),
    applyGatewayConfig: (id: string) => run(async () => {
      if (!pending || pending.id !== id) return false;
      const { code, sourceDigest, fingerprint, replacement } = pending;
      pending = undefined;
      if (!deps.available() || deps.getWriteBlocker() || hasInterruptedRepair(controlRoot) ||
          repairDigest(readRepairFile(filename, MAX_CONFIG_BYTES)) !== sourceDigest) return false;
      let stage: ((directory: string) => void) | undefined;
      if (replacement) {
        const selected = readRepairFile(replacement.filename, MAX_CONFIG_BYTES);
        if (repairDigest(selected) !== replacement.digest) return false;
        stage = directory => publishRepairFile(candidatePath(directory, id), selected);
      }
      return deps.enterMaintenance({
        id,
        gatewayConfigCode: code,
        targets: [{ kind: 'configuration', fingerprint }],
      }, stage);
    }, () => false),
    openGatewayConfig: () => run(async () => {
      const filename = openableConfig();
      return !!filename && deps.openFile(filename);
    }, () => false),
  };
}
