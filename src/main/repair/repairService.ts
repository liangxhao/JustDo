import { randomUUID } from 'node:crypto';
import path from 'node:path';

import {
  type RepairFinding,
  RepairFindingCode,
  RepairMode,
  RepairPhase,
  RepairScanStep,
  type RepairStatus,
} from '../../shared/app/repairMode';
import { resolvePreparedWindowsGatewayLauncher } from '../openclaw/runtime/launch/preparedGatewayRuntime';
import { type GatewayConfigRecoveryCode, readApprovedGatewayConfig } from './gatewayConfigRecovery';
import { type ConfigurationRepairCandidate, inspectRepairConfiguration } from './repairConfiguration';
import {
  applyRepairConfiguration,
  recoverInterruptedConfiguration,
} from './repairConfigurationTransaction';
import { repairFileStat } from './repairFiles';
import { hasInterruptedRepair } from './repairModePaths';
import { runRepairProductIndexes, scanRepairProductDatabase } from './repairProductWorkerClient';
import { canLockRepairConfiguration, withRepairGatewayConfigOwner } from './repairRuntimeConfigLock';

type RepairTarget = {
  kind: 'configuration' | 'productIndexes';
  fingerprint: string;
};

export type RepairHandoffPlan = {
  id: string;
  targets: readonly RepairTarget[];
  gatewayConfigCode?: GatewayConfigRecoveryCode;
};

type PreparedPlan = {
  receipt: RepairHandoffPlan;
  configuration?: ConfigurationRepairCandidate;
  productFingerprint?: string;
};

type RepairServiceOptions = {
  mode: RepairMode;
  language: RepairStatus['language'];
  dataRoot?: string;
  controlRoot?: string;
  runtimeRoot?: string;
  developmentRuntime?: boolean;
  getWriteBlocker?: () => RepairFindingCode | undefined;
  canStartRepair?: () => boolean;
  canStartApplication?: () => boolean;
  canRecoverGatewayConfig?: () => boolean;
  getGatewayFailed?: () => boolean;
  onEnterMaintenance?: (plan: RepairHandoffPlan) => boolean | Promise<boolean>;
};

const finding = (code: RepairFindingCode, automatic = false): RepairFinding => ({ code, automatic });

function runtimePresent(root: string | undefined, development: boolean | undefined): boolean {
  if (!root) return false;
  try {
    if (process.platform === 'win32') {
      if (development) {
        if (!repairFileStat(path.join(root, 'openclaw.mjs'))?.size) return false;
      } else {
        resolvePreparedWindowsGatewayLauncher(root);
      }
      return !!repairFileStat(path.join(root, 'node-runtime', 'node.exe'))?.size;
    }
    return !!repairFileStat(path.join(root, 'node-runtime', 'bin', 'node'))?.size;
  } catch {
    return false;
  }
}

function sameTargets(current: RepairHandoffPlan, approved: RepairHandoffPlan): boolean {
  return current.targets.length === approved.targets.length &&
    current.targets.every(target => approved.targets.some(selected =>
      selected.kind === target.kind && selected.fingerprint === target.fingerprint));
}

export class RepairService {
  private status: RepairStatus;
  private plan?: PreparedPlan;
  private active?: Promise<RepairStatus>;
  private readonly listeners = new Set<(status: RepairStatus) => void>();

  constructor(private readonly options: RepairServiceOptions) {
    this.status = { language: options.language, phase: RepairPhase.Idle, findings: [] };
  }

  getStatus(): RepairStatus {
    return this.status;
  }

  showHome(): RepairStatus {
    return this.publish(RepairPhase.Idle, [], {
      canStartApplication: this.options.canStartApplication?.() === true,
    });
  }

  subscribe(listener: (status: RepairStatus) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  getReport(): string {
    const { phase, language, findings, repaired } = this.status;
    return [
      language === 'zh' ? '故障诊断报告' : 'Troubleshooting report',
      'State: ' + phase,
      ...findings.map(({ code, automatic }) => 'Finding: ' + code + (automatic ? ' (automatic repair available)' : '')),
      ...(repaired ?? []).map(code => 'Repaired: ' + code),
    ].join('\n');
  }

  scan(): Promise<RepairStatus> {
    if (this.status.phase === RepairPhase.WaitingForExit) return Promise.resolve(this.status);
    return this.run(() => this.performScan());
  }

  apply(planId: string): Promise<RepairStatus> {
    if (this.status.phase !== RepairPhase.Findings || !this.plan || this.plan.receipt.id !== planId) {
      return Promise.resolve(this.status);
    }
    const plan = this.plan;
    const { findings } = this.status;
    return this.run(async () => {
      if (this.options.mode === RepairMode.Maintenance) return this.applyPreparedPlan(plan, findings);
      const blocker = this.options.getWriteBlocker?.();
      if (blocker) return this.block(blocker, findings);
      this.publish(RepairPhase.WaitingForExit, findings);
      if (await this.options.onEnterMaintenance?.(plan.receipt)) return this.status;
      return this.block(RepairFindingCode.CheckUnavailable, findings);
    });
  }

  resume(approved: RepairHandoffPlan): Promise<RepairStatus> {
    if (this.options.mode !== RepairMode.Maintenance) return Promise.resolve(this.status);
    return this.run(async () => {
      const blocker = this.writeBlocker();
      if (blocker) return this.block(blocker);
      return approved.gatewayConfigCode ? this.resumeGatewayConfig(approved) : this.performScan(approved);
    });
  }

  private async resumeGatewayConfig(approved: RepairHandoffPlan): Promise<RepairStatus> {
    const context = this.configurationContext();
    if (!context) return this.block(RepairFindingCode.ProfileUnavailable);
    if (hasInterruptedRepair(context.controlRoot)) return this.block(RepairFindingCode.RepairInterrupted);
    this.publish(RepairPhase.Scanning, [], { step: RepairScanStep.Configuration });
    const configuration = await readApprovedGatewayConfig(
      context.dataRoot, context.controlRoot, context.runtimeRoot, approved,
    );
    if (!configuration) return this.block(RepairFindingCode.PlanChanged);
    return this.applyPreparedPlan({ receipt: approved, configuration }, [finding(configuration.code, true)]);
  }

  private run(operation: () => Promise<RepairStatus>): Promise<RepairStatus> {
    if (this.active) return this.active;
    // Reserve the operation before invoking a subscriber or crossing a process boundary.
    this.active = Promise.resolve().then(operation).catch(() => {
      const interrupted = this.options.controlRoot && hasInterruptedRepair(this.options.controlRoot);
      return this.block(interrupted ? RepairFindingCode.RepairInterrupted : RepairFindingCode.CheckUnavailable);
    }).finally(() => { this.active = undefined; });
    return this.active;
  }

  private publish(
    phase: RepairPhase,
    findings: readonly RepairFinding[],
    details: Pick<RepairStatus, 'step' | 'planId' | 'repaired' | 'canStartApplication'> = {},
  ): RepairStatus {
    const distinct = [...new Map(findings.map(item => [item.code, item])).values()];
    const showResults = phase === RepairPhase.Findings || phase === RepairPhase.Blocked ||
      phase === RepairPhase.Complete || phase === RepairPhase.Failed;
    this.status = {
      language: this.options.language,
      phase,
      findings: distinct,
      ...details,
      ...(showResults && this.options.canStartApplication &&
        { canStartApplication: this.options.canStartApplication() }),
      ...(showResults && this.options.canRecoverGatewayConfig &&
        { canRecoverGatewayConfig: this.options.canRecoverGatewayConfig() }),
    };
    for (const listener of this.listeners) {
      try { listener(this.status); } catch { /* A closed window cannot interrupt maintenance. */ }
    }
    return this.status;
  }

  private block(code: RepairFindingCode, findings: readonly RepairFinding[] = []): RepairStatus {
    this.plan = undefined;
    return this.publish(RepairPhase.Blocked, [finding(code), ...findings.map(item => finding(item.code))]);
  }

  private writeBlocker(): RepairFindingCode | undefined {
    const { mode, getWriteBlocker } = this.options;
    if (mode !== RepairMode.Maintenance || !getWriteBlocker) return RepairFindingCode.RetirementUnconfirmed;
    return getWriteBlocker();
  }

  private configurationContext() {
    const { dataRoot, controlRoot, runtimeRoot } = this.options;
    if (!dataRoot || !controlRoot || !runtimeRoot) return undefined;
    return { dataRoot, controlRoot, runtimeRoot, canWrite: () => !this.writeBlocker() };
  }

  private async performScan(approved?: RepairHandoffPlan): Promise<RepairStatus> {
    this.plan = undefined;
    const { dataRoot, controlRoot, runtimeRoot, getGatewayFailed } = this.options;
    const findings: RepairFinding[] = [];
    const targets: RepairTarget[] = [];
    this.publish(RepairPhase.Scanning, [], { step: RepairScanStep.Configuration });
    if (!dataRoot) return this.block(RepairFindingCode.ProfileUnavailable);

    if (controlRoot && hasInterruptedRepair(controlRoot)) {
      if (this.options.mode !== RepairMode.Maintenance) return this.block(RepairFindingCode.RepairInterrupted);
      const context = this.configurationContext();
      const blocker = this.writeBlocker();
      if (!context || blocker || this.options.canStartRepair?.() === false)
        return this.block(RepairFindingCode.RepairInterrupted, blocker ? [finding(blocker)] : []);
      this.publish(RepairPhase.Rechecking, [finding(RepairFindingCode.RepairInterrupted)]);
      const recovery = await recoverInterruptedConfiguration(context);
      if (recovery.recovered === false) return this.block(recovery.finding);
      this.publish(RepairPhase.Scanning, [], { step: RepairScanStep.Configuration });
    }

    const config = await inspectRepairConfiguration(dataRoot, runtimeRoot);
    const configuration = config.candidate && runtimeRoot && await canLockRepairConfiguration(runtimeRoot)
      ? config.candidate : undefined;
    if (configuration) targets.push({ kind: 'configuration', fingerprint: configuration.fingerprint });
    if (config.finding) findings.push(finding(config.finding, !!configuration));

    this.publish(RepairPhase.Scanning, [], { step: RepairScanStep.ProductDatabase });
    const product = await scanRepairProductDatabase(dataRoot);
    const productFingerprint = product.finding === RepairFindingCode.ProductIndexes ? product.fingerprint : undefined;
    if (productFingerprint) targets.push({ kind: 'productIndexes', fingerprint: productFingerprint });
    if (product.finding) findings.push(finding(product.finding, !!productFingerprint));

    this.publish(RepairPhase.Scanning, [], { step: RepairScanStep.Runtime });
    if (!runtimePresent(runtimeRoot, this.options.developmentRuntime))
      findings.push(finding(RepairFindingCode.RuntimeUnavailable));
    if (getGatewayFailed?.()) findings.push(finding(RepairFindingCode.GatewayFailed));

    const blocker = this.options.mode === RepairMode.Maintenance
      ? this.writeBlocker()
      : targets.length ? this.options.getWriteBlocker?.() : undefined;
    if (blocker) return this.block(blocker, findings);
    if (targets.length) {
      this.plan = { receipt: { id: randomUUID(), targets }, configuration, productFingerprint };
    }
    if (approved) {
      if (this.plan && sameTargets(this.plan.receipt, approved)) return this.applyPreparedPlan(this.plan, findings);
      findings.unshift(finding(RepairFindingCode.PlanChanged));
    }
    return this.publish(RepairPhase.Findings, findings, this.plan ? { planId: this.plan.receipt.id } : {});
  }

  private async applyPreparedPlan(plan: PreparedPlan, findings: readonly RepairFinding[]): Promise<RepairStatus> {
    const { dataRoot, controlRoot } = this.options;
    if (!dataRoot || !controlRoot) return this.block(RepairFindingCode.ProfileUnavailable);
    const blocker = this.writeBlocker();
    if (blocker) return this.block(blocker, findings);
    if (hasInterruptedRepair(controlRoot)) return this.block(RepairFindingCode.RepairInterrupted);
    if (this.options.canStartRepair?.() === false) return this.block(RepairFindingCode.CheckUnavailable);
    const { configuration, productFingerprint } = plan;
    this.plan = undefined;
    const unresolved = findings.filter(({ automatic }) => !automatic);
    const repaired: RepairFindingCode[] = [];
    const onRepairing = () => { this.publish(RepairPhase.Repairing, findings); };
    const onRechecking = () => { this.publish(RepairPhase.Rechecking, findings); };
    this.publish(RepairPhase.BackingUp, findings);
    if (configuration) {
      const context = this.configurationContext();
      if (!context) return this.block(RepairFindingCode.ProfileUnavailable);
      const result = plan.receipt.gatewayConfigCode
        ? await withRepairGatewayConfigOwner(context.runtimeRoot, configuration.filename, assertCurrent =>
            applyRepairConfiguration({ ...context, canWrite: () => {
              assertCurrent();
              return context.canWrite();
            } }, configuration, onRepairing, onRechecking),
          ).catch(() => ({ applied: false as const, finding: RepairFindingCode.RetirementUnconfirmed }))
        : await applyRepairConfiguration(context, configuration, onRepairing, onRechecking);
      if (result.applied === true) {
        repaired.push(configuration.code);
      } else {
        unresolved.push(finding(configuration.code), finding(result.finding));
      }
    }

    if (configuration && hasInterruptedRepair(controlRoot)) return this.block(RepairFindingCode.RepairInterrupted);
    if (productFingerprint) {
      if (configuration && this.options.canStartRepair?.() === false) {
        unresolved.push(finding(RepairFindingCode.ProductIndexes));
      } else {
        if (configuration) {
          const blocker = this.writeBlocker();
          if (blocker) return this.block(blocker, unresolved);
          this.publish(RepairPhase.BackingUp, findings);
        }
        const result = await runRepairProductIndexes(dataRoot, controlRoot, productFingerprint, phase => {
          if (phase === 'repairing') onRepairing();
          else onRechecking();
        });
        if (result.applied === true) repaired.push(RepairFindingCode.ProductIndexes);
        else unresolved.push(finding(result.finding));
      }
    }

    return this.publish(repaired.length ? RepairPhase.Complete : RepairPhase.Failed, unresolved, { repaired });
  }
}
