import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { RepairFindingCode } from '../../shared/app/repairMode';
import { StartupRoute } from '../../shared/app/startup/routing';
import { newStartupJournal, STARTUP_STATE_FILE } from '../startup/routing/startupState';
import { readStorageDirectoryIdentity } from '../storage/relocationState';
import {
  claimStartupVerification,
  confirmRepairShutdown,
  consumeRepairHandoffPlan,
  ensureRepairControlRoot,
  findRepairControlRoot,
  finishStartupVerification,
  getAuthorizedRepairPlan,
  getProfileRepairBlocker,
  prepareRepairHandoff,
  prepareStartupVerification,
  readRepairHandoff,
  retireRepairHandoff,
  takeStartupVerification,
} from './repairHandoff';

vi.mock('../openclaw/config/models/providerSecretFile', () => ({
  restrictCredentialDirectory: vi.fn(),
  restrictCredentialFile: vi.fn(),
}));

let profile: string;
let control: string;
beforeEach(() => {
  profile = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'repair-handoff-'));
  control = ensureRepairControlRoot(profile);
});
afterEach(() => {
  expect(path.basename(profile)).toMatch(/^repair-handoff-/u);
  fs.rmSync(profile, { recursive: true, force: true });
});

test('authorizes exactly one cleanup-confirmed repair plan for the same profile and application version', () => {
  const identity = readStorageDirectoryIdentity(profile);
  const plan = { id: randomUUID(), targets: [{ kind: 'configuration' as const, fingerprint: 'b'.repeat(64) }] };
  const id = prepareRepairHandoff(control, {
    dataRoot: profile, appVersion: '1.0.0', language: 'zh', plan,
    processes: [{ pid: 42, creationTime: 100 }],
  });
  expect(getAuthorizedRepairPlan(readRepairHandoff(control)!, '1.0.0', identity)).toBeUndefined();

  confirmRepairShutdown(control, id);
  const request = readRepairHandoff(control)!;
  expect(getAuthorizedRepairPlan(request, '1.0.0', identity)).toEqual(plan);
  expect(getAuthorizedRepairPlan(request, '1.0.1', identity)).toBeUndefined();
  expect(getAuthorizedRepairPlan(request, '1.0.0', 'new-root')).toBeUndefined();
  expect(getAuthorizedRepairPlan(request, '1.0.0', identity, request.startedAt + 20 * 60_000)).toBeUndefined();

  consumeRepairHandoffPlan(control, id);
  expect(getAuthorizedRepairPlan(readRepairHandoff(control)!, '1.0.0', identity)).toBeUndefined();
  expect(readRepairHandoff(control)?.processes).toEqual([{ pid: 42, creationTime: 100 }]);
  retireRepairHandoff(control, id);
  expect(readRepairHandoff(control)).toBeNull();
  expect(findRepairControlRoot(profile)).toBe(control);
  expect(fs.readdirSync(profile)).toEqual(['repair-mode']);
});

test('cannot claim the same startup verification on a second process or another profile', () => {
  const otherProfile = path.join(profile, 'other-profile');
  fs.mkdirSync(otherProfile);
  const id = prepareStartupVerification(control, { dataRoot: profile, appVersion: '1.0.0', verifyGateway: true });

  expect(claimStartupVerification(control, id, '1.0.0', otherProfile)).toBeNull();
  expect(claimStartupVerification(control, id, '1.0.0', profile)).toMatchObject({ id, verifyGateway: true });
  expect(claimStartupVerification(control, id, '1.0.0', profile)).toBeNull();
  finishStartupVerification(control, id, 'passed');
  finishStartupVerification(control, id, 'failed');
  expect(JSON.parse(fs.readFileSync(path.join(control, 'verification.json'), 'utf8'))).toMatchObject({ outcome: 'passed' });
  expect(takeStartupVerification(control, '1.0.1', profile)).toBeNull();
  expect(takeStartupVerification(control, '1.0.0', profile)).toBe('passed');
  expect(takeStartupVerification(control, '1.0.0', profile)).toBeNull();
});

test('an incomplete handoff grants no authority and can be replaced on the next explicit request', () => {
  fs.writeFileSync(path.join(control, 'handoff.json'), '{"cleanShutdown":true,');

  expect(readRepairHandoff(control)).toBeNull();
  const id = prepareRepairHandoff(control, {
    dataRoot: profile, appVersion: '1.0.0', language: 'zh',
    processes: [{ pid: 42, creationTime: 100 }],
  });
  expect(readRepairHandoff(control)).toMatchObject({ id, cleanShutdown: false });
});

test('a deferred verification is claimed on the next normal launch and an interrupted attempt is reported once', () => {
  const id = prepareStartupVerification(control, { dataRoot: profile, appVersion: '1.0.0', verifyGateway: true });
  const claim = claimStartupVerification(control, undefined, '1.0.0', profile);
  expect(claim).toMatchObject({ id, outcome: 'attempted' });
  fs.writeFileSync(path.join(control, 'verification.json'), JSON.stringify({ ...claim, bootId: randomUUID() }));

  expect(claimStartupVerification(control, undefined, '1.0.0', profile)).toBeNull();
  expect(takeStartupVerification(control, '1.0.0', profile)).toBe('unconfirmed');
  expect(takeStartupVerification(control, '1.0.0', profile)).toBeNull();
});

test('distinguishes incomplete startup from a damaged startup record', () => {
  const record = path.join(profile, STARTUP_STATE_FILE);
  expect(getProfileRepairBlocker(profile)).toBeUndefined();

  fs.writeFileSync(record, JSON.stringify(newStartupJournal(StartupRoute.Fresh)));
  expect(getProfileRepairBlocker(profile)).toBe(RepairFindingCode.StartupStatePending);

  fs.writeFileSync(record, '{broken');
  expect(getProfileRepairBlocker(profile)).toBe(RepairFindingCode.RecoveryRecordUnavailable);
});
