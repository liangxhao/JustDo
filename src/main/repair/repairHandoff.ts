import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { RepairFindingCode, RepairStartupVerificationOutcome } from '../../shared/app/repairMode';
import { StartupStage } from '../../shared/app/startup/routing';
import { restrictCredentialDirectory } from '../openclaw/config/models/providerSecretFile';
import { readStartupJournal, STARTUP_STATE_FILE } from '../startup/routing/startupState';
import { assertCanonicalDirectory, readStorageDirectoryIdentity } from '../storage/relocationState';
import { discardStagedGatewayConfig, isGatewayConfigRecoveryCode } from './gatewayConfigRecovery';
import { REPAIR_CONTROL_DIRECTORY } from './repairModePaths';
import type { RepairHandoffPlan } from './repairService';

export const REPAIR_MODE_SWITCH = '--repair-mode';
export const REPAIR_VERIFICATION_SWITCH = '--verify-repair-mode';
const HANDOFF_FILE = 'handoff.json';
const VERIFICATION_FILE = 'verification.json';
const MAX_RECORD_BYTES = 32 * 1024;
// Expiration removes permission to replay an old plan; it never removes a retirement fence.
const AUTO_APPLY_WINDOW_MS = 10 * 60_000;
const FUTURE_CLOCK_TOLERANCE_MS = 60_000;
const verificationBootId = randomUUID();

export const isRepairRequestId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(value);

type ProcessIdentity = { pid: number; creationTime: number };
export type RepairHandoff = {
  version: 1;
  id: string;
  appVersion: string;
  profileIdentity: string;
  language: 'zh' | 'en';
  startedAt: number;
  cleanShutdown: boolean;
  processes: ProcessIdentity[];
  plan?: RepairHandoffPlan;
};

class InvalidRepairRecord extends Error {}

type StartupVerification = {
  version: 1;
  id: string;
  appVersion: string;
  profileIdentity: string;
  startedAt: number;
  verifyGateway: boolean;
  verifyProductDatabase?: boolean;
  outcome: 'pending' | 'attempted' | RepairStartupVerificationOutcome;
  reported?: boolean;
  bootId?: string;
};

function isOrdinaryFile(metadata: fs.Stats | undefined): metadata is fs.Stats {
  return !!metadata && metadata.isFile() && !metadata.isSymbolicLink() && metadata.nlink === 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIdentity(value: unknown): value is ProcessIdentity {
  return isRecord(value) && Number.isSafeInteger(value.pid) && Number(value.pid) > 0 &&
    Number.isSafeInteger(value.creationTime) && Number(value.creationTime) > 0;
}

function isPlan(value: unknown): value is RepairHandoffPlan {
  return isRecord(value) && isRepairRequestId(value.id) && Array.isArray(value.targets) &&
    value.targets.length > 0 && value.targets.length <= 2 &&
    value.targets.every(target => isRecord(target) &&
      (target.kind === 'configuration' || target.kind === 'productIndexes') &&
      typeof target.fingerprint === 'string' && /^[a-f0-9]{64}$/u.test(target.fingerprint)) &&
    new Set(value.targets.map(target => target.kind)).size === value.targets.length &&
    (value.gatewayConfigCode === undefined || (isGatewayConfigRecoveryCode(value.gatewayConfigCode) &&
      value.targets.length === 1 && value.targets[0].kind === 'configuration'));
}

function isBaseRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && value.version === 1 && isRepairRequestId(value.id) &&
    typeof value.appVersion === 'string' && value.appVersion.length > 0 && value.appVersion.length <= 100 &&
    typeof value.profileIdentity === 'string' && value.profileIdentity.length > 0 &&
    value.profileIdentity.length <= 1024 && Number.isSafeInteger(value.startedAt);
}

function isHandoff(value: unknown): value is RepairHandoff {
  return isBaseRecord(value) && (value.language === 'en' || value.language === 'zh') &&
    typeof value.cleanShutdown === 'boolean' && Array.isArray(value.processes) &&
    value.processes.length > 0 && value.processes.length <= 256 && value.processes.every(isIdentity) &&
    (value.plan === undefined || isPlan(value.plan));
}

function isStartupVerification(value: unknown): value is StartupVerification {
  return isBaseRecord(value) && typeof value.verifyGateway === 'boolean' &&
    (value.verifyProductDatabase === undefined || typeof value.verifyProductDatabase === 'boolean') &&
    (value.reported === undefined || typeof value.reported === 'boolean') &&
    (value.bootId === undefined || isRepairRequestId(value.bootId)) &&
    ['pending', 'attempted', ...Object.values(RepairStartupVerificationOutcome)].some(outcome => value.outcome === outcome);
}

export function findRepairControlRoot(bootstrapRoot: string): string {
  return path.join(bootstrapRoot, REPAIR_CONTROL_DIRECTORY);
}

export function ensureRepairControlRoot(bootstrapRoot: string): string {
  assertCanonicalDirectory(bootstrapRoot);
  const controlRoot = findRepairControlRoot(bootstrapRoot);
  if (!fs.lstatSync(controlRoot, { throwIfNoEntry: false })) {
    fs.mkdirSync(controlRoot, { mode: 0o700 });
  }
  assertCanonicalDirectory(controlRoot);
  restrictCredentialDirectory(controlRoot, { replaceWindowsAccess: true });
  return controlRoot;
}

function readRecord<T>(controlRoot: string, name: string, valid: (value: unknown) => value is T): T | null {
  if (!fs.lstatSync(controlRoot, { throwIfNoEntry: false })) return null;
  assertCanonicalDirectory(controlRoot);
  const file = path.join(controlRoot, name);
  const metadata = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!metadata) return null;
  if (!isOrdinaryFile(metadata) || metadata.size > MAX_RECORD_BYTES)
    throw new Error('Repair record is unavailable.');
  const fd = fs.openSync(file, 'r');
  try {
    const current = fs.fstatSync(fd);
    if (!isOrdinaryFile(current) || current.ino !== metadata.ino || current.dev !== metadata.dev ||
        current.size !== metadata.size || current.mtimeMs !== metadata.mtimeMs)
      throw new Error('Repair record changed.');
    const bytes = Buffer.alloc(current.size);
    if (fs.readSync(fd, bytes) !== bytes.length || fs.fstatSync(fd).size !== bytes.length)
      throw new Error('Repair record changed.');
    let value: unknown;
    try { value = JSON.parse(bytes.toString('utf8')); }
    catch { throw new InvalidRepairRecord('Repair record is invalid.'); }
    if (!valid(value)) throw new InvalidRepairRecord('Repair record is invalid.');
    return value;
  } finally {
    fs.closeSync(fd);
  }
}

function writeRecord(
  controlRoot: string, name: string, value: RepairHandoff | StartupVerification,
): void {
  assertCanonicalDirectory(controlRoot);
  const file = path.join(controlRoot, name);
  const temporary = path.join(controlRoot, `${name}.${randomUUID()}.tmp`);
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, `${JSON.stringify(value)}\n`, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    assertCanonicalDirectory(controlRoot);
    const current = fs.lstatSync(file, { throwIfNoEntry: false });
    if (current && !isOrdinaryFile(current)) throw new Error('Repair record is unavailable.');
    fs.renameSync(temporary, file);
  } finally {
    try { fs.unlinkSync(temporary); }
    catch { /* Preserve the publication result. */ }
  }
}

export function getProfileRepairBlocker(dataRoot: string): RepairFindingCode | undefined {
  try {
    assertCanonicalDirectory(dataRoot);
  } catch {
    return RepairFindingCode.ProfileUnavailable;
  }
  try {
    const metadata = fs.lstatSync(path.join(dataRoot, STARTUP_STATE_FILE), { throwIfNoEntry: false });
    if (metadata && !isOrdinaryFile(metadata)) return RepairFindingCode.RecoveryRecordUnavailable;
    const journal = readStartupJournal(dataRoot);
    if (journal && (journal.stage !== StartupStage.Complete ||
        journal.targetIdentity || journal.schemaPreparationPending)) return RepairFindingCode.StartupStatePending;
  } catch {
    return RepairFindingCode.RecoveryRecordUnavailable;
  }
}

export function readRepairHandoff(controlRoot: string): RepairHandoff | null {
  try {
    return readRecord(controlRoot, HANDOFF_FILE, isHandoff);
  } catch (error) {
    // Invalid intent grants no authority. A separate write record owns interrupted repair.
    if (error instanceof InvalidRepairRecord) return null;
    throw error;
  }
}

export function prepareRepairHandoff(
  controlRoot: string,
  options: Pick<RepairHandoff, 'appVersion' | 'language' | 'processes' | 'plan'> & { dataRoot: string },
): string {
  if (readRepairHandoff(controlRoot)) throw new Error('Repair handoff is already pending.');
  const { dataRoot, ...intent } = options;
  const request = {
    ...intent, version: 1, id: randomUUID(), cleanShutdown: false, startedAt: Date.now(),
    profileIdentity: readStorageDirectoryIdentity(dataRoot),
  } as const;
  if (!isHandoff(request)) throw new Error('Repair handoff is invalid.');
  writeRecord(controlRoot, HANDOFF_FILE, request);
  return request.id;
}

export function confirmRepairShutdown(controlRoot: string, id: string): void {
  const request = readRepairHandoff(controlRoot);
  if (!request || request.id !== id) throw new Error('Repair handoff changed.');
  writeRecord(controlRoot, HANDOFF_FILE, { ...request, cleanShutdown: true });
}

export function consumeRepairHandoffPlan(controlRoot: string, expected: string): void {
  const request = readRepairHandoff(controlRoot);
  if (!request || request.id !== expected) throw new Error('Repair handoff changed.');
  const { plan: _plan, ...consumed } = request;
  writeRecord(controlRoot, HANDOFF_FILE, consumed);
}

export function retireRepairHandoff(controlRoot: string, expected: string): void {
  const request = readRepairHandoff(controlRoot);
  if (!request || request.id !== expected) throw new Error('Repair handoff changed.');
  if (request.plan?.gatewayConfigCode) discardStagedGatewayConfig(controlRoot, request.plan.id);
  fs.unlinkSync(path.join(controlRoot, HANDOFF_FILE));
}

export function getAuthorizedRepairPlan(
  request: RepairHandoff, appVersion: string, profileIdentity: string, now = Date.now(),
): RepairHandoffPlan | undefined {
  const age = now - request.startedAt;
  if (request.cleanShutdown && request.appVersion === appVersion &&
      request.profileIdentity === profileIdentity && age >= -FUTURE_CLOCK_TOLERANCE_MS &&
      age <= AUTO_APPLY_WINDOW_MS)
    return request.plan;
}

export function prepareStartupVerification(
  controlRoot: string,
  options: { dataRoot: string; appVersion: string; verifyGateway: boolean; verifyProductDatabase?: boolean },
): string {
  const { dataRoot, ...intent } = options;
  const profileIdentity = readStorageDirectoryIdentity(dataRoot);
  const existing = readRecord(controlRoot, VERIFICATION_FILE, isStartupVerification);
  if (existing?.outcome === 'pending' && existing.profileIdentity === profileIdentity &&
      existing.appVersion === options.appVersion) {
    if ((options.verifyGateway && !existing.verifyGateway) ||
        (options.verifyProductDatabase && !existing.verifyProductDatabase)) {
      writeRecord(controlRoot, VERIFICATION_FILE, {
        ...existing,
        verifyGateway: existing.verifyGateway || options.verifyGateway,
        verifyProductDatabase: existing.verifyProductDatabase || options.verifyProductDatabase,
      });
    }
    return existing.id;
  }
  const id = randomUUID();
  writeRecord(controlRoot, VERIFICATION_FILE, {
    ...intent, version: 1, id, startedAt: Date.now(), outcome: 'pending',
    profileIdentity,
  });
  return id;
}

export function claimStartupVerification(
  controlRoot: string, id: string | undefined, appVersion: string, dataRoot: string,
): StartupVerification | null {
  const record = readRecord(controlRoot, VERIFICATION_FILE, isStartupVerification);
  if (!record || (id !== undefined && record.id !== id) || record.appVersion !== appVersion ||
      record.profileIdentity !== readStorageDirectoryIdentity(dataRoot))
    return null;
  if (record.outcome === 'attempted') {
    // The singleton has changed owners. The previous attempt never established a result.
    if (record.bootId !== verificationBootId)
      writeRecord(controlRoot, VERIFICATION_FILE, { ...record, outcome: RepairStartupVerificationOutcome.Unconfirmed });
    return null;
  }
  if (record.outcome !== 'pending') return null;
  const started = { ...record, outcome: 'attempted', bootId: verificationBootId } as const;
  writeRecord(controlRoot, VERIFICATION_FILE, started);
  return started;
}

export function finishStartupVerification(
  controlRoot: string, id: string, outcome: RepairStartupVerificationOutcome,
): void {
  const record = readRecord(controlRoot, VERIFICATION_FILE, isStartupVerification);
  if (record?.id === id && record.outcome === 'attempted' && record.bootId === verificationBootId)
    writeRecord(controlRoot, VERIFICATION_FILE, { ...record, outcome });
}

export function takeStartupVerification(
  controlRoot: string, appVersion: string, dataRoot: string,
): RepairStartupVerificationOutcome | null {
  const record = readRecord(controlRoot, VERIFICATION_FILE, isStartupVerification);
  if (!record || record.reported || record.outcome === 'pending' || record.outcome === 'attempted' ||
      record.appVersion !== appVersion || record.profileIdentity !== readStorageDirectoryIdentity(dataRoot))
    return null;
  writeRecord(controlRoot, VERIFICATION_FILE, { ...record, reported: true });
  return record.outcome;
}

let startupVerification: { controlRoot: string; record: StartupVerification } | undefined;

/** The fixed Windows singleton calls this before the regular application is loaded. */
export function beginRepairStartupVerification(
  bootstrapRoot: string, dataRoot: string, appVersion: () => string,
): void {
  const controlRoot = findRepairControlRoot(bootstrapRoot);
  const argument = process.argv.find(value => value.startsWith(`${REPAIR_VERIFICATION_SWITCH}=`));
  const id = argument?.slice(REPAIR_VERIFICATION_SWITCH.length + 1);
  if (id !== undefined && !isRepairRequestId(id)) return;
  try {
    if (!fs.lstatSync(controlRoot, { throwIfNoEntry: false })) return;
    const record = claimStartupVerification(controlRoot, id, appVersion(), dataRoot);
    if (record) startupVerification = { controlRoot, record };
  } catch {
    // Verification state cannot prevent normal startup.
  }
}

export function getRepairStartupVerification(): StartupVerification | undefined {
  return startupVerification?.record;
}

export function finishBootRepairVerification(outcome: RepairStartupVerificationOutcome): void {
  if (!startupVerification) return;
  try {
    finishStartupVerification(startupVerification.controlRoot, startupVerification.record.id, outcome);
  } finally {
    startupVerification = undefined;
  }
}
