export const AppUpdateIpc = {
  GetState: 'appUpdate:getState',
  Check: 'appUpdate:check',
  Download: 'appUpdate:download',
  Install: 'appUpdate:install',
  GetPreferences: 'appUpdate:getPreferences',
  SetCheckFrequency: 'appUpdate:setCheckFrequency',
  GetReleaseHistory: 'appUpdate:getReleaseHistory',
  StateChanged: 'appUpdate:stateChanged',
} as const;

export const AppUpdateCheckFrequency = { Never: 'never', Daily: 'daily', Weekly: 'weekly' } as const;
export type AppUpdateCheckFrequency = (typeof AppUpdateCheckFrequency)[keyof typeof AppUpdateCheckFrequency];
export const DEFAULT_APP_UPDATE_CHECK_FREQUENCY = AppUpdateCheckFrequency.Daily;

export type AppUpdatePhase =
  | 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'installing'
  | 'up-to-date' | 'error' | 'unsupported';
export type AppUpdateErrorCode = 'CHECK_FAILED' | 'DOWNLOAD_FAILED' | 'INSTALL_FAILED';

export interface AppUpdateState {
  revision: number;
  phase: AppUpdatePhase;
  currentVersion: string;
  availableVersion?: string;
  downloadPercent?: number;
  releaseNotes?: string;
  errorCode?: AppUpdateErrorCode;
}

export interface AppUpdateActionResult {
  success: boolean;
  state: AppUpdateState;
  errorCode?: AppUpdateErrorCode;
}

export interface AppUpdatePreferences {
  supported: boolean;
  checkFrequency: AppUpdateCheckFrequency;
  nextCheckAt?: number;
  unavailableReason?: 'development' | 'unconfigured' | 'unsupported';
}

export interface AppReleaseHistoryEntry {
  version: string;
  releaseDate: string;
  releaseNotes: string;
}

export interface AppReleaseHistory {
  schemaVersion: 1;
  latestVersion: string;
  releases: AppReleaseHistoryEntry[];
}

export interface AppUpdateBridge {
  state(): Promise<AppUpdateState>;
  check(): Promise<AppUpdateState>;
  download(): Promise<AppUpdateActionResult>;
  install(): Promise<AppUpdateActionResult>;
  preferences(): Promise<AppUpdatePreferences>;
  setCheckFrequency(frequency: AppUpdateCheckFrequency): Promise<AppUpdatePreferences>;
  releaseHistory(): Promise<AppReleaseHistory | null>;
  subscribe(listener: (state: AppUpdateState) => void): () => void;
}
