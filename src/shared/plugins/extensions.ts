import type { PluginHubScope, PluginManagementCapabilities } from './management';

export const ExtensionState = {
  ENABLED: 'enabled',
  DISABLED: 'disabled',
  NEEDS_SETUP: 'needs-setup',
  ERROR: 'error',
} as const;

export type ExtensionState = (typeof ExtensionState)[keyof typeof ExtensionState];

export const ExtensionIpc = {
  List: 'extensions:list',
  Import: 'extensions:import',
  Delete: 'extensions:delete',
  TerminateLockingProcess: 'extensions:terminate-locking-process',
  DataInfo: 'extensions:data-info',
  SetEnabled: 'extensions:set-enabled',
  UpdateConfiguration: 'extensions:update-configuration',
  Changed: 'extensions:changed',
  RemovalConfirmed: 'extensions:removal-confirmed',
} as const;

export type ExtensionFileLockOffer = {
  processes: readonly {
    pid: number;
    name: string;
    path: string;
    token?: string;
  }[];
};

export type ExtensionLockProcessTerminationResult = { success: boolean; error?: string; retryable?: true };

export type ExtensionChangedEvent = {
  extensionId: string;
  /** Present when the mutation returned an authoritative enabled state. */
  enabled?: boolean;
};

/** Main confirmed the original removal against its captured native identity and path. */
export type ExtensionRemovalConfirmedEvent = {
  requestId: string;
  extensionId: string;
};

export type OpenClawExtensionConfigurationField = {
  path: string;
  label: string;
  help?: string;
  labelKey?: string;
  helpKey?: string;
  type?: 'integer' | 'number' | 'string';
  minimum?: number;
  maximum?: number;
  defaultValue?: number | string;
  value?: number | string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  enum?: string[];
  format?: string;
  requirement?: string;
  /** Native provider credential alternatives; saved to env.vars, never plugin config. */
  environmentVariables?: string[];
  configuredEnvironmentVariables?: string[];
  inheritedEnvironmentVariables?: string[];
  sensitive: boolean;
  configured: boolean;
};

export type InstalledOpenClawExtension = {
  id: string;
  name: string;
  description: string;
  version?: string;
  installPath?: string;
  enabled: boolean;
  state?: ExtensionState;
  origin?: string;
  category?: string;
  kinds?: string[];
  error?: string;
  removable?: boolean;
  canToggle?: boolean;
  managed?: boolean;
  missingRequirements: string[];
  configurationFields: OpenClawExtensionConfigurationField[];
  scope?: PluginHubScope;
  management?: PluginManagementCapabilities;
};

export type ExtensionUpdateConfigurationRequest = {
  extensionId: string;
  values: Record<string, string>;
};

export type ExtensionUpdateConfigurationResult =
  import('./pluginOperation').PluginOperationFeedback & {
    success: boolean;
    error?: string;
    pending?: boolean;
  };

export type ExtensionSetEnabledRequest = {
  extensionId: string;
  enabled: boolean;
};

export type ExtensionSetEnabledResult = import('./pluginOperation').PluginOperationFeedback & {
  success: boolean;
  /** The requested setting was saved before a subsequent step failed. */
  settingSaved?: true;
  error?: string;
  warnings?: string[];
};

export type ExtensionDeleteRequest = {
  extensionId: string;
  /** Explicitly remove only host-managed, package-owned data after confirmed uninstall. */
  deleteData?: boolean;
};

export type ExtensionDataInfoRequest = { extensionId: string };

export type ExtensionDataInfoResult = {
  success: boolean;
  exists?: boolean;
  /** Estimated bytes at the time of inspection. */
  bytes?: number;
  canDelete?: boolean;
  /** Execution recovery records are retained even after uninstall. */
  retained?: true;
  error?: string;
};

export type ExtensionDeleteResult = import('./pluginOperation').PluginOperationFeedback & {
  success: boolean;
  error?: string;
  warnings?: string[];
};

export type ExtensionImportStage =
  | 'preparing'
  | 'extracting'
  | 'validating'
  | 'preparing_runtime'
  | 'installing'
  | 'installing_dependencies'
  | 'restarting_gateway'
  | 'completed';

export type ExtensionImportRequest = {
  requestId: string;
  sourcePath: string;
};

export type ExtensionInstallProgress = {
  stage: ExtensionImportStage;
  percent: number;
};

export type ExtensionImportResult = {
  success: boolean;
  extensionId?: string;
  extensionFileLock?: ExtensionFileLockOffer;
  error?: string;
  failedStage?: import('./pluginOperation').PluginOperationStage | ExtensionImportStage;
  installationCommitted?: true;
  installSourceInUse?: true;
  operationUnconfirmed?: true;
  refreshWarning?: true;
  mutationCompleted?: true;
  runtimeRecoveryPending?: true;
};
