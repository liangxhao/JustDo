import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RepairFindingCode, RepairMode, RepairPhase, RepairScanStep } from '../../shared/app/repairMode';
import { readApprovedGatewayConfig } from './gatewayConfigRecovery';
import { inspectRepairConfiguration } from './repairConfiguration';
import { applyRepairConfiguration, recoverInterruptedConfiguration } from './repairConfigurationTransaction';
import { hasInterruptedRepair } from './repairModePaths';
import { runRepairProductIndexes, scanRepairProductDatabase } from './repairProductWorkerClient';
import { canLockRepairConfiguration } from './repairRuntimeConfigLock';
import { RepairService } from './repairService';

vi.mock('./gatewayConfigRecovery', () => ({ readApprovedGatewayConfig: vi.fn() }));
vi.mock('./repairConfiguration', () => ({ inspectRepairConfiguration: vi.fn() }));
vi.mock('./repairConfigurationTransaction', () => ({
  applyRepairConfiguration: vi.fn(),
  recoverInterruptedConfiguration: vi.fn(),
}));
vi.mock('./repairModePaths', () => ({ hasInterruptedRepair: vi.fn() }));
vi.mock('./repairRuntimeConfigLock', () => ({
  canLockRepairConfiguration: vi.fn(),
  withRepairGatewayConfigOwner: vi.fn((_root, _filename, operation) => operation(() => {})),
}));
vi.mock('./repairProductWorkerClient', () => ({
  runRepairProductIndexes: vi.fn(),
  scanRepairProductDatabase: vi.fn(),
}));
vi.mock('../openclaw/runtime/launch/preparedGatewayRuntime', () => ({
  resolvePreparedWindowsGatewayLauncher: vi.fn(),
}));
vi.mock('./repairFiles', () => ({ repairFileStat: () => ({ size: 100n }) }));

const candidate = {
  filename: 'configuration.json',
  source: Buffer.from('profile-secret'),
  replacement: Buffer.from('validated-candidate'),
  fingerprint: 'e'.repeat(64),
  code: RepairFindingCode.ConfigLegacyBinding,
};
const options = {
  language: 'zh' as const,
  dataRoot: 'profile',
  controlRoot: 'control',
  runtimeRoot: 'runtime',
};

describe('repair approval and verification', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(hasInterruptedRepair).mockReturnValue(false);
    vi.mocked(inspectRepairConfiguration).mockResolvedValue({ candidate, finding: candidate.code });
    vi.mocked(canLockRepairConfiguration).mockResolvedValue(true);
    vi.mocked(scanRepairProductDatabase).mockResolvedValue({});
  });

  it('scans first and only passes the displayed scope to the independent process', async () => {
    const onEnterMaintenance = vi.fn(() => true);
    const service = new RepairService({ ...options, mode: RepairMode.Application, onEnterMaintenance });
    const steps: RepairScanStep[] = [];
    service.subscribe(status => { if (status.step) steps.push(status.step); });

    const status = await service.scan();
    await service.apply('stale approval');

    expect(steps).toEqual(Object.values(RepairScanStep));
    expect(status.findings).toEqual([{ code: candidate.code, automatic: true }]);
    expect(onEnterMaintenance).not.toHaveBeenCalled();
    expect(service.getReport()).not.toContain('profile-secret');

    expect((await service.apply(status.planId!)).phase).toBe(RepairPhase.WaitingForExit);
    expect(onEnterMaintenance).toHaveBeenCalledWith({
      id: status.planId, targets: [{ kind: 'configuration', fingerprint: candidate.fingerprint }],
    });
    expect(applyRepairConfiguration).not.toHaveBeenCalled();
  });

  it('displays a changed plan without making any writes or adding new targets to old approval', async () => {
    const service = new RepairService({ ...options, mode: RepairMode.Maintenance, getWriteBlocker: () => undefined });
    const initial = await service.scan();
    vi.mocked(scanRepairProductDatabase).mockResolvedValue({
      finding: RepairFindingCode.ProductIndexes, fingerprint: '8'.repeat(64),
    });

    const changed = await service.resume({
      id: initial.planId!, targets: [{ kind: 'configuration', fingerprint: candidate.fingerprint }],
    });

    expect(changed.phase).toBe(RepairPhase.Findings);
    expect(changed.findings[0]).toEqual({ code: RepairFindingCode.PlanChanged, automatic: false });
    expect(changed.planId).not.toBe(initial.planId);
    expect(applyRepairConfiguration).not.toHaveBeenCalled();
    expect(runRepairProductIndexes).not.toHaveBeenCalled();
  });

  it('keeps failures visible after a verified partial repair', async () => {
    const service = new RepairService({ ...options, mode: RepairMode.Maintenance, getWriteBlocker: () => undefined });
    vi.mocked(scanRepairProductDatabase).mockResolvedValue({
      finding: RepairFindingCode.ProductIndexes, fingerprint: '5'.repeat(64),
    });
    vi.mocked(applyRepairConfiguration).mockImplementation(async (_context, _candidate, repairing, reviewing) => {
      repairing();
      reviewing();
      return { applied: true };
    });
    vi.mocked(runRepairProductIndexes).mockResolvedValue({ applied: false, finding: RepairFindingCode.ProductDatabaseBusy });
    const phases: RepairPhase[] = [];
    service.subscribe(status => { phases.push(status.phase); });
    const scanned = await service.scan();

    const result = await service.apply(scanned.planId!);

    expect(inspectRepairConfiguration).toHaveBeenCalledOnce();
    expect(scanRepairProductDatabase).toHaveBeenCalledOnce();
    expect(phases).toContain(RepairPhase.BackingUp);
    expect(phases).toContain(RepairPhase.Repairing);
    expect(phases).toContain(RepairPhase.Rechecking);
    expect(result).toMatchObject({
      phase: RepairPhase.Complete,
      repaired: [candidate.code],
      findings: [{ code: RepairFindingCode.ProductDatabaseBusy, automatic: false }],
    });
  });

  it('requires positive writer-retirement authority before executing a handed-off plan', async () => {
    const service = new RepairService({
      ...options, mode: RepairMode.Maintenance,
      getWriteBlocker: () => RepairFindingCode.RetirementUnconfirmed,
    });

    const status = await service.resume({
      id: '8eaf9f92-281c-4ff1-8b17-4c2b4305e639',
      targets: [{ kind: 'configuration', fingerprint: candidate.fingerprint }],
    });

    expect(status).toMatchObject({
      phase: RepairPhase.Blocked, findings: [{ code: RepairFindingCode.RetirementUnconfirmed, automatic: false }],
    });
    expect(applyRepairConfiguration).not.toHaveBeenCalled();
    expect(runRepairProductIndexes).not.toHaveBeenCalled();
  });

  it('applies an approved Gateway-only candidate without scanning the product database', async () => {
    const service = new RepairService({ ...options, mode: RepairMode.Maintenance, getWriteBlocker: () => undefined });
    const recovery = { ...candidate, code: RepairFindingCode.ConfigMcpIsolation };
    vi.mocked(readApprovedGatewayConfig).mockResolvedValue(recovery);
    vi.mocked(applyRepairConfiguration).mockResolvedValue({ applied: true });
    const approval = {
      id: '8eaf9f92-281c-4ff1-8b17-4c2b4305e639',
      gatewayConfigCode: recovery.code,
      targets: [{ kind: 'configuration' as const, fingerprint: recovery.fingerprint }],
    };

    const result = await service.resume(approval);

    expect(result).toMatchObject({ phase: RepairPhase.Complete, repaired: [recovery.code] });
    expect(readApprovedGatewayConfig).toHaveBeenCalledWith('profile', 'control', 'runtime', approval);
    expect(scanRepairProductDatabase).not.toHaveBeenCalled();
    expect(applyRepairConfiguration).toHaveBeenCalledWith(expect.anything(), recovery, expect.any(Function), expect.any(Function));
  });

  it('shows a single item when more than one diagnostic cannot complete', async () => {
    const service = new RepairService({ ...options, mode: RepairMode.Application });
    vi.mocked(inspectRepairConfiguration).mockResolvedValue({ finding: RepairFindingCode.CheckUnavailable });
    vi.mocked(scanRepairProductDatabase).mockResolvedValue({ finding: RepairFindingCode.CheckUnavailable });

    const status = await service.scan();

    expect(status.findings).toEqual([{ code: RepairFindingCode.CheckUnavailable, automatic: false }]);
  });

  it('shows the known engine failure and its recovery entry when a config check is unavailable', async () => {
    const service = new RepairService({
      ...options, mode: RepairMode.Application,
      getGatewayFailed: () => true,
      canRecoverGatewayConfig: () => true,
    });
    vi.mocked(inspectRepairConfiguration).mockResolvedValue({ finding: RepairFindingCode.CheckUnavailable });

    expect(await service.scan()).toMatchObject({
      findings: [
        { code: RepairFindingCode.CheckUnavailable, automatic: false },
        { code: RepairFindingCode.GatewayFailed, automatic: false },
      ],
      canRecoverGatewayConfig: true,
    });
  });

  it('lets an admitted repair finish and does not start another after installer shutdown arrives', async () => {
    let installing = false;
    const service = new RepairService({
      ...options, mode: RepairMode.Maintenance,
      getWriteBlocker: () => undefined, canStartRepair: () => !installing,
    });
    vi.mocked(scanRepairProductDatabase).mockResolvedValue({
      finding: RepairFindingCode.ProductIndexes, fingerprint: '5'.repeat(64),
    });
    vi.mocked(applyRepairConfiguration).mockImplementation(async context => {
      installing = true;
      expect(context.canWrite()).toBe(true);
      return { applied: true };
    });
    const scanned = await service.scan();

    const result = await service.apply(scanned.planId!);

    expect(result).toMatchObject({
      phase: RepairPhase.Complete,
      repaired: [candidate.code],
      findings: [{ code: RepairFindingCode.ProductIndexes, automatic: false }],
    });
    expect(runRepairProductIndexes).not.toHaveBeenCalled();
  });

  it('shows the startup blocker without withdrawing the option to return to the application', async () => {
    const service = new RepairService({
      ...options, mode: RepairMode.Maintenance,
      getWriteBlocker: () => RepairFindingCode.StartupStatePending,
      canStartApplication: () => true,
    });

    expect(await service.scan()).toEqual({
      language: 'zh',
      phase: RepairPhase.Blocked,
      findings: [
        { code: RepairFindingCode.StartupStatePending, automatic: false },
        { code: candidate.code, automatic: false },
      ],
      canStartApplication: true,
    });
  });

  it('keeps the application scan read-only when a configuration write was interrupted', async () => {
    const service = new RepairService({ ...options, mode: RepairMode.Application });
    vi.mocked(hasInterruptedRepair).mockReturnValue(true);

    expect(await service.scan()).toMatchObject({
      phase: RepairPhase.Blocked,
      findings: [{ code: RepairFindingCode.RepairInterrupted, automatic: false }],
    });
    expect(recoverInterruptedConfiguration).not.toHaveBeenCalled();
  });
});
