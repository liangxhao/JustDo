export const RepairMode = {
  Application: 'application',
  Maintenance: 'maintenance',
} as const;
export type RepairMode = (typeof RepairMode)[keyof typeof RepairMode];

export const RepairPhase = {
  Idle: 'idle',
  Scanning: 'scanning',
  Findings: 'findings',
  WaitingForExit: 'waitingForExit',
  BackingUp: 'backingUp',
  Repairing: 'repairing',
  Rechecking: 'rechecking',
  Complete: 'complete',
  Failed: 'failed',
  Blocked: 'blocked',
} as const;
export type RepairPhase = (typeof RepairPhase)[keyof typeof RepairPhase];

export const RepairScanStep = {
  Configuration: 'configuration',
  ProductDatabase: 'productDatabase',
  Runtime: 'runtime',
} as const;
export type RepairScanStep = (typeof RepairScanStep)[keyof typeof RepairScanStep];

export const RepairFindingCode = {
  ConfigLegacyBinding: 'configLegacyBinding',
  ConfigRecoverablePrefix: 'configRecoverablePrefix',
  ConfigMcpIsolation: 'configMcpIsolation',
  ConfigRestoreBackup: 'configRestoreBackup',
  ConfigReplaceFromFile: 'configReplaceFromFile',
  ConfigCandidateInvalid: 'configCandidateInvalid',
  ConfigInvalid: 'configInvalid',
  ConfigUnreadable: 'configUnreadable',
  ProductIndexes: 'productIndexes',
  ProductDatabaseMissing: 'productDatabaseMissing',
  ProductDatabaseCorrupt: 'productDatabaseCorrupt',
  ProductDatabaseBusy: 'productDatabaseBusy',
  ProductDatabaseUnreadable: 'productDatabaseUnreadable',
  RuntimeUnavailable: 'runtimeUnavailable',
  GatewayFailed: 'gatewayFailed',
  ProfileUnavailable: 'profileUnavailable',
  ProfileChanged: 'profileChanged',
  StartupStatePending: 'startupStatePending',
  RetirementUnconfirmed: 'retirementUnconfirmed',
  PlanChanged: 'planChanged',
  RepairInterrupted: 'repairInterrupted',
  RecoveryRecordUnavailable: 'recoveryRecordUnavailable',
  ConfigurationChangedSinceRepair: 'configurationChangedSinceRepair',
  RepairFailed: 'repairFailed',
  CheckUnavailable: 'checkUnavailable',
} as const;
export type RepairFindingCode = (typeof RepairFindingCode)[keyof typeof RepairFindingCode];

export const GatewayConfigRecoveryKind = {
  IsolateMcp: 'isolateMcp',
  RestoreBackup: 'restoreBackup',
  ReplaceFromFile: 'replaceFromFile',
} as const;
export type GatewayConfigRecoveryKind = (typeof GatewayConfigRecoveryKind)[keyof typeof GatewayConfigRecoveryKind];

export type GatewayConfigRecoveryInspection = {
  finding?: RepairFindingCode;
  canOpenConfig: boolean;
  option?: {
    planId: string;
    kind: GatewayConfigRecoveryKind;
    serverName?: string;
    field?: string;
    backupAt?: number;
  };
};

export type RepairFinding = {
  code: RepairFindingCode;
  automatic: boolean;
};

export type RepairStatus = {
  language: 'zh' | 'en';
  phase: RepairPhase;
  step?: RepairScanStep;
  findings: readonly RepairFinding[];
  planId?: string;
  repaired?: readonly RepairFindingCode[];
  canStartApplication?: boolean;
  canRecoverGatewayConfig?: boolean;
};

export const RepairStartupVerificationOutcome = {
  Passed: 'passed',
  Failed: 'failed',
  Unconfirmed: 'unconfirmed',
} as const;
export type RepairStartupVerificationOutcome =
  (typeof RepairStartupVerificationOutcome)[keyof typeof RepairStartupVerificationOutcome];

export const RepairModeIpc = {
  Status: 'repair-mode:status',
  Scan: 'repair-mode:scan',
  Apply: 'repair-mode:apply',
  Changed: 'repair-mode:changed',
  CopyReport: 'repair-mode:copy-report',
  StartApplication: 'repair-mode:start-application',
  OpenDiagnostics: 'repair-mode:open-diagnostics',
  ReadStartupVerification: 'repair-mode:read-startup-verification',
  StartupVerificationReady: 'repair-mode:startup-verification-ready',
  InspectGatewayConfig: 'repair-mode:inspect-gateway-config',
  SelectGatewayConfig: 'repair-mode:select-gateway-config',
  ApplyGatewayConfig: 'repair-mode:apply-gateway-config',
  OpenGatewayConfig: 'repair-mode:open-gateway-config',
} as const;

export interface RepairModeApi {
  scan(): Promise<RepairStatus>;
  apply(planId: string): Promise<RepairStatus>;
  copyReport(): Promise<boolean>;
  onStatus(listener: (status: RepairStatus) => void): () => void;
}

export interface ApplicationRepairModeApi extends RepairModeApi {
  inspectGatewayConfig(): Promise<GatewayConfigRecoveryInspection>;
  selectGatewayConfig(): Promise<GatewayConfigRecoveryInspection | null>;
  applyGatewayConfig(planId: string): Promise<boolean>;
  openGatewayConfig(): Promise<boolean>;
  onOpenDiagnostics(listener: () => void): () => void;
  onStartupVerification(listener: (outcome: RepairStartupVerificationOutcome) => void): () => void;
}

export interface MaintenanceRepairModeApi extends RepairModeApi {
  getStatus(): Promise<RepairStatus>;
  startApplication(): Promise<boolean>;
}
