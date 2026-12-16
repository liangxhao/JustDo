import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { RepairFindingCode } from '../../shared/app/repairMode';
import { assertCanonicalDirectory } from '../storage/relocationState';
import { isGatewayConfigRecoveryCode } from './gatewayConfigRecovery';
import { type ConfigurationRepairCandidate, MAX_CONFIG_BYTES, resolveRepairConfigPath } from './repairConfiguration';
import { publishRepairFile, readRepairFile, repairDigest, repairFileIdentity } from './repairFiles';
import { hasInterruptedRepair, REPAIR_CONFIGURATION_RECORD } from './repairModePaths';
import { loadRepairConfigLock, withRepairGatewayConfigOwner } from './repairRuntimeConfigLock';

const digestPattern = /^[a-f0-9]{64}$/u;
const backupIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;

class ConfigurationChanged extends Error {}

type ConfigurationRepairResult =
  | { applied: true }
  | { applied: false; finding: RepairFindingCode };

type ConfigurationRepairContext = {
  dataRoot: string;
  controlRoot: string;
  runtimeRoot: string;
  canWrite: () => boolean;
};

type ConfigurationRepairRecord = {
  version: 1;
  profile: string;
  original: string;
  replacement: string;
  backupId: string;
  requiresGatewayOwner?: true;
};

function rootIdentity(dataRoot: string): string {
  return repairFileIdentity(fs.lstatSync(assertCanonicalDirectory(dataRoot), { bigint: true }));
}

function assertAuthority(context: ConfigurationRepairContext, expectedProfile: string): void {
  if (!context.canWrite() || rootIdentity(context.dataRoot) !== expectedProfile) {
    throw new Error('Permission to repair this profile has changed.');
  }
}

function backupFile(controlRoot: string, backupId: string): string {
  return path.join(controlRoot, 'configuration-backup-' + backupId + '.json');
}

function readRecord(controlRoot: string): ConfigurationRepairRecord {
  const bytes = readRepairFile(path.join(controlRoot, REPAIR_CONFIGURATION_RECORD), 4096);
  const record = JSON.parse(bytes.toString('utf8')) as Partial<ConfigurationRepairRecord> | null;
  if (record?.version !== 1 || typeof record.profile !== 'string' ||
      typeof record.original !== 'string' || !digestPattern.test(record.original) ||
      typeof record.replacement !== 'string' || !digestPattern.test(record.replacement) ||
      record.original === record.replacement ||
      (record.requiresGatewayOwner !== undefined && record.requiresGatewayOwner !== true) ||
      typeof record.backupId !== 'string' || !backupIdPattern.test(record.backupId)) {
    throw new Error('The repair record is invalid.');
  }
  return record as ConfigurationRepairRecord;
}

/** Under the native configuration lock, restore only bytes this repair published. */
function rollBack(
  context: ConfigurationRepairContext,
  filename: string,
  record: ConfigurationRepairRecord,
): void {
  assertAuthority(context, record.profile);
  const current = repairDigest(readRepairFile(filename, MAX_CONFIG_BYTES));
  if (current !== record.original) {
    if (current !== record.replacement) throw new Error('Configuration changed after the repair.');
    const backup = readRepairFile(backupFile(context.controlRoot, record.backupId), MAX_CONFIG_BYTES);
    if (repairDigest(backup) !== record.original) throw new Error('The backup is invalid.');
    publishRepairFile(filename, backup, () => {
      assertAuthority(context, record.profile);
      if (repairDigest(readRepairFile(filename, MAX_CONFIG_BYTES)) !== record.replacement) {
        throw new Error('Configuration changed after the repair.');
      }
    });
    if (repairDigest(readRepairFile(filename, MAX_CONFIG_BYTES)) !== record.original) {
      throw new Error('The configuration rollback could not be verified.');
    }
  }
  fs.unlinkSync(path.join(context.controlRoot, REPAIR_CONFIGURATION_RECORD));
}

async function underConfigurationLock<T>(
  context: ConfigurationRepairContext,
  operation: (filename: string) => T,
): Promise<T> {
  const file = resolveRepairConfigPath(context.dataRoot);
  assertCanonicalDirectory(path.dirname(file));
  const lock = await loadRepairConfigLock(context.runtimeRoot);
  if (!context.canWrite()) throw new Error('Permission to repair this profile has changed.');
  return lock(file, {
    retries: { retries: 2, factor: 2, minTimeout: 80, maxTimeout: 300 },
    stale: 30_000,
    staleRecovery: 'remove-if-definitely-stale',
  }, async () => operation(file));
}

export async function recoverInterruptedConfiguration(context: ConfigurationRepairContext): Promise<boolean> {
  try {
    const record = readRecord(context.controlRoot);
    const restore = (authority: ConfigurationRepairContext) => underConfigurationLock(authority, filename => {
      const current = readRecord(context.controlRoot);
      if (current.backupId !== record.backupId || current.requiresGatewayOwner !== record.requiresGatewayOwner) {
        throw new ConfigurationChanged();
      }
      rollBack(authority, filename, current);
    });
    if (record.requiresGatewayOwner) {
      await withRepairGatewayConfigOwner(context.runtimeRoot, resolveRepairConfigPath(context.dataRoot), assertCurrent =>
        restore({ ...context, canWrite: () => {
          assertCurrent();
          return context.canWrite();
        } }));
    } else {
      await restore(context);
    }
    return true;
  } catch {
    return false;
  }
}

export async function applyRepairConfiguration(
  context: ConfigurationRepairContext,
  candidate: ConfigurationRepairCandidate,
  onRepairing: () => void,
  onRechecking: () => void,
): Promise<ConfigurationRepairResult> {
  let verified = false;
  try {
    await underConfigurationLock(context, filename => {
      if (candidate.filename !== filename || hasInterruptedRepair(context.controlRoot)) {
        throw new ConfigurationChanged();
      }
      const profile = rootIdentity(context.dataRoot);
      const original = repairDigest(candidate.source);
      const replacement = repairDigest(candidate.replacement);
      const assertOriginal = () => {
        assertAuthority(context, profile);
        if (repairDigest(readRepairFile(filename, MAX_CONFIG_BYTES)) !== original) {
          throw new ConfigurationChanged();
        }
      };
      assertOriginal();
      const record: ConfigurationRepairRecord = {
        version: 1, profile, original, replacement, backupId: randomUUID(),
        ...(isGatewayConfigRecoveryCode(candidate.code) && { requiresGatewayOwner: true as const }),
      };
      const backup = backupFile(context.controlRoot, record.backupId);
      publishRepairFile(backup, candidate.source);
      if (repairDigest(readRepairFile(backup, MAX_CONFIG_BYTES)) !== original) {
        throw new Error('The configuration backup could not be verified.');
      }
      const recordFile = path.join(context.controlRoot, REPAIR_CONFIGURATION_RECORD);
      publishRepairFile(recordFile, Buffer.from(JSON.stringify(record)), assertOriginal);
      let published = false;
      try {
        onRepairing();
        publishRepairFile(filename, candidate.replacement, assertOriginal);
        published = true;
        onRechecking();
        if (repairDigest(readRepairFile(filename, MAX_CONFIG_BYTES)) !== replacement) {
          throw new Error('The published configuration did not match the validated candidate.');
        }
        fs.unlinkSync(recordFile);
        verified = true;
      } catch (error) {
        if (published) rollBack(context, filename, record);
        else fs.unlinkSync(recordFile);
        throw error;
      }
    });
  } catch (error) {
    if (!verified) {
      return {
        applied: false,
        finding: error instanceof ConfigurationChanged ? RepairFindingCode.PlanChanged : RepairFindingCode.RepairFailed,
      };
    }
  }
  return { applied: true };
}
