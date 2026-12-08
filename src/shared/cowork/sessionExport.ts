import type { SessionExportMcpAppBranding } from './sessionExportMcpAppBranding';

export const CoworkSessionExportIpc = {
  Export: 'cowork:session:export',
  Progress: 'cowork:session:export-progress',
} as const;

export const CoworkSessionExportFormat = { Html: 'html', Json: 'json' } as const;
export type CoworkSessionExportFormat =
  (typeof CoworkSessionExportFormat)[keyof typeof CoworkSessionExportFormat];

export type CoworkSessionExportOptions =
  | { format: typeof CoworkSessionExportFormat.Html }
  | { format?: typeof CoworkSessionExportFormat.Json; includeRawData: boolean };

export type CoworkSessionExportInput = { sessionId: string } & (
  | (Extract<CoworkSessionExportOptions, { format: 'html' }> & { mcpAppBranding?: SessionExportMcpAppBranding })
  | Extract<CoworkSessionExportOptions, { includeRawData: boolean }>
);

export const CoworkSessionExportStage = {
  ReadingHistory: 'reading-history',
  WritingFile: 'writing-file',
} as const;

export type CoworkSessionExportStage =
  (typeof CoworkSessionExportStage)[keyof typeof CoworkSessionExportStage];

export interface CoworkSessionExportProgress {
  stage: CoworkSessionExportStage;
  completed?: number;
  total?: number;
}

export type CoworkSessionExportProgressEvent = CoworkSessionExportProgress & { requestId: string };

export const CoworkSessionExportFailure = {
  Running: 'running',
  Unavailable: 'unavailable',
  Changed: 'changed',
  Failed: 'failed',
} as const;

export type CoworkSessionExportFailure =
  (typeof CoworkSessionExportFailure)[keyof typeof CoworkSessionExportFailure];

export type CoworkSessionExportResult =
  | { success: true; canceled: boolean }
  | { success: false; reason: CoworkSessionExportFailure };
