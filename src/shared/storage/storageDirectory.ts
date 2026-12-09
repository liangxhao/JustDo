export const UPGRADE_BACKUP_DIRECTORY = 'backups';
export const STORAGE_MEDIA_PATH = ['openclaw', 'state', 'media'] as const;

export const StorageDirectoryIpc = {
  Info: 'storage:directory:info',
  Scan: 'storage:directory:scan',
  ScanStatus: 'storage:directory:scanStatus',
  Open: 'storage:directory:open',
  OpenConfig: 'storage:directory:openConfig',
  ClearBrowserCache: 'storage:directory:clearBrowserCache',
  UpgradeBackupStatus: 'storage:directory:upgradeBackupStatus',
  DeleteUpgradeBackup: 'storage:directory:deleteUpgradeBackup',
  CleanupStatus: 'storage:directory:cleanupStatus',
} as const;

export const StorageDirectoryCategory = {
  Native: 'native',
  Media: 'media',
  Backups: 'backups',
  Cache: 'cache',
  Plugins: 'plugins',
  SpeechModels: 'speech-models',
  Other: 'other',
} as const;

export type StorageDirectoryCategoryId =
  (typeof StorageDirectoryCategory)[keyof typeof StorageDirectoryCategory];

export const StorageDirectoryError = {
  Unavailable: 'unavailable',
  Forbidden: 'forbidden',
  Busy: 'busy',
  NotReady: 'not-ready',
  Cancelled: 'cancelled',
  AccessDenied: 'access-denied',
  Locked: 'locked',
} as const;
export type StorageDirectoryError = (typeof StorageDirectoryError)[keyof typeof StorageDirectoryError];

export const StorageCleanupKind = { Backup: 'backup', Cache: 'cache' } as const;
export type StorageCleanupKind = (typeof StorageCleanupKind)[keyof typeof StorageCleanupKind];
export const StorageCleanupPhase = {
  Preparing: 'preparing',
  Confirming: 'confirming',
  Checking: 'checking',
  Removing: 'removing',
  Clearing: 'clearing',
  Completed: 'completed',
  Cancelled: 'cancelled',
  Failed: 'failed',
} as const;
export type StorageCleanupPhase = (typeof StorageCleanupPhase)[keyof typeof StorageCleanupPhase];
type StorageCleanupCounts = {
  sessionsCompleted?: number;
  sessionsTotal?: number;
};
/** Per-call owner observations. Only the final Main result establishes a terminal phase. */
export type StorageCleanupProgressUpdate = StorageCleanupCounts & {
  phase: Exclude<StorageCleanupPhase, 'completed' | 'cancelled' | 'failed'>;
};
export type StorageCleanupProgress = StorageCleanupCounts & {
  operationId: string;
  kind: StorageCleanupKind;
  phase: StorageCleanupPhase;
  errorCode?: StorageDirectoryError;
};

export type StorageDirectoryResult<T> =
  | { success: true; value: T }
  | { success: false; code: StorageDirectoryError };

export type StorageDirectoryInfo = { path: string; bootstrapPath?: string };
export type UpgradeBackupStatus = { exists: boolean; canDelete: boolean };

export type StorageDirectoryScanProgress = { fileCount: number; totalBytes: number };

/** Logical file lengths sampled during the scan. */
export type StorageDirectoryUsage = StorageDirectoryScanProgress & {
  scannedAt: number;
  complete: boolean;
  categories: Array<{ id: StorageDirectoryCategoryId; bytes: number }>;
  skippedEntries: number;
};

export type StorageDirectoryScanResult = StorageDirectoryResult<StorageDirectoryUsage> & {
  previousUsage?: StorageDirectoryUsage;
};

export type StorageDirectoryScanStatus =
  | { progress: StorageDirectoryScanProgress; previousUsage?: StorageDirectoryUsage }
  | { result: StorageDirectoryScanResult };

export type StorageDirectoryApi = {
  info: () => Promise<StorageDirectoryResult<StorageDirectoryInfo>>;
  scan: () => Promise<StorageDirectoryScanResult>;
  scanStatus: () => Promise<StorageDirectoryResult<StorageDirectoryScanStatus | null>>;
  open: () => Promise<StorageDirectoryResult<null>>;
  openConfig: () => Promise<StorageDirectoryResult<null>>;
  clearBrowserCache: () => Promise<StorageDirectoryResult<null>>;
  upgradeBackupStatus: () => Promise<StorageDirectoryResult<UpgradeBackupStatus>>;
  deleteUpgradeBackup: () => Promise<StorageDirectoryResult<null>>;
  cleanupStatus: () => Promise<StorageDirectoryResult<StorageCleanupProgress | null>>;
};
