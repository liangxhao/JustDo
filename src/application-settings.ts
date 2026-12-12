export interface ReportedUsage {
  steps: number;
  reported: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ApplicationInfo {
  directory: string;
  version: string;
  platform: string;
  electron: string;
}

export interface StorageSummary {
  total: number;
  profiles: number;
  sessions?: number;
  attachments?: number;
  partial: boolean;
}

export const ApplicationChannel = {
  Info: 'application:info',
  Storage: 'application:storage',
  OpenDirectory: 'application:open-directory',
} as const;

export interface ApplicationBridge {
  info(): Promise<ApplicationInfo>;
  storage(): Promise<StorageSummary | null>;
  openDirectory(): Promise<boolean>;
}
