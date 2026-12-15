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

export const usageDayOptions = [7, 14, 30] as const;
export type UsageDays = typeof usageDayOptions[number];
export function isUsageDays(value: unknown): value is UsageDays {
  return usageDayOptions.some(days => days === value);
}

export interface UsageDay extends ReportedUsage {
  date: string;
  prompts: number;
  toolCalls: number;
  errors: number;
  attachments: number;
}

export interface UsageSummary {
  days: UsageDay[];
  activeSessions: number;
  models: { name: string; value: number }[];
  tools: { name: string; value: number }[];
  partial: boolean;
}

export interface StorageSummary {
  total: number;
  harness: number;
  desktop: number;
  browser: number;
  sessions?: number;
  attachments?: number;
  partial: boolean;
  scannedAt: number;
}

export const ApplicationChannel = {
  Info: 'application:info',
  Storage: 'application:storage',
  Usage: 'application:usage',
  OpenDirectory: 'application:open-directory',
} as const;

export interface ApplicationBridge {
  info(): Promise<ApplicationInfo>;
  usage(sessionId: string, days: UsageDays): Promise<UsageSummary>;
  storage(): Promise<StorageSummary | null>;
  openDirectory(): Promise<boolean>;
}
