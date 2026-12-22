export const StorageRelocationIpc = {
  Status: 'storage:relocation:status',
  Prepare: 'storage:relocation:prepare',
  Commit: 'storage:relocation:commit',
  Discard: 'storage:relocation:discard',
  MaintenanceStatus: 'storage:maintenance:status',
  MaintenanceChanged: 'storage:maintenance:changed',
  MaintenanceRetry: 'storage:maintenance:retry',
  MaintenanceCancel: 'storage:maintenance:cancel',
} as const;

export const StorageRelocationError = {
  Unavailable: 'unavailable',
  Busy: 'busy',
  Unsupported: 'unsupported',
  Cancelled: 'cancelled',
  TargetInvalid: 'target-invalid',
  TargetOverlap: 'target-overlap',
  TargetUnavailable: 'target-unavailable',
  TargetNotEmpty: 'target-not-empty',
  TargetWriteFailed: 'target-write-failed',
  SourceChanged: 'source-changed',
  PlanExpired: 'plan-expired',
  ProcessCheckFailed: 'process-check-failed',
  RequestWriteFailed: 'request-write-failed',
  RestartRequired: 'restart-required',
} as const;
export type StorageRelocationError = typeof StorageRelocationError[keyof typeof StorageRelocationError];
export type StorageRelocationFailure = { success: false; code: StorageRelocationError; detail?: string };
export type StorageRelocationResult<T> =
  { success: true; value: T } | StorageRelocationFailure;
export const StorageRelocationPlanState = {
  Prepared: 'prepared',
  Accepted: 'accepted',
  Completed: 'completed',
  Cancelled: 'cancelled',
  Expired: 'expired',
} as const;
export type StorageRelocationPlanState = typeof StorageRelocationPlanState[keyof typeof StorageRelocationPlanState];
export type StorageRelocationStatus = {
  available: boolean;
  pending: boolean;
  restartRequired?: boolean;
  planState?: StorageRelocationPlanState;
  lastOutcome?: {
    state: typeof StorageRelocationPlanState.Completed | typeof StorageRelocationPlanState.Cancelled;
    sourcePath: string;
    targetPath: string;
    sourceCopyRetained?: true;
  };
};
export type StorageRelocationPlan = { planId: string; sourcePath: string; targetPath: string };
export type StorageRelocationBlockers = {
  kind: 'file' | 'retirement';
  checking?: boolean;
  processes: Array<{ pid: number; name: string; appOwned: boolean }>;
};
export const StorageMaintenancePhase = {
  RetiringProcesses: 'retiring-processes',
  PreparingData: 'preparing-data',
  CopyingData: 'copying-data',
  PreparingDestination: 'preparing-destination',
  SwitchingLocation: 'switching-location',
  CleaningSource: 'cleaning-source',
} as const;
export type StorageMaintenancePhase = typeof StorageMaintenancePhase[keyof typeof StorageMaintenancePhase];
export type StorageRelocationCopyProgress = {
  copiedBytes: number;
  totalBytes: number;
  copiedFiles: number;
  totalFiles: number;
};
export type StorageMaintenanceStatus = {
  dataPath?: string;
  sourcePath?: string;
  targetPath?: string;
  error?: 'unavailable' | 'failed' | 'cancelled' | 'target-not-empty' | 'shutdown-incomplete';
  errorDetail?: string;
  errorPath?: string;
  blocking?: StorageRelocationBlockers;
  phase?: StorageMaintenancePhase;
  copyProgress?: StorageRelocationCopyProgress;
  destinationActive?: boolean;
  canRetry: boolean;
  canCancel: boolean;
  language: 'zh' | 'en';
};
export type StorageRelocationApi = {
  status: (planId?: string) => Promise<StorageRelocationResult<StorageRelocationStatus>>;
  prepare: () => Promise<StorageRelocationResult<StorageRelocationPlan>>;
  commit: (planId: string) => Promise<StorageRelocationResult<null>>;
  discard: (planId: string) => Promise<StorageRelocationResult<null>>;
};
