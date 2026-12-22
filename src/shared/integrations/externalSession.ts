export const ExternalSessionSource = {
  /** Historical persisted namespace; new protocol clients all use Cli. */
  HistoricalAppServer: 'multica',
  Cli: 'cli',
} as const;

export type ExternalSessionSource =
  (typeof ExternalSessionSource)[keyof typeof ExternalSessionSource];

/** Creation entry point for display, independent of the session namespace. */
export const ExternalSessionClientKind = {
  Cli: 'cli',
  AppServer: 'app-server',
} as const;

export type ExternalSessionClientKind =
  (typeof ExternalSessionClientKind)[keyof typeof ExternalSessionClientKind];

export const ExternalSessionStatus = {
  Running: 'running',
  Completed: 'completed',
  Error: 'error',
  Cancelled: 'cancelled',
} as const;

export type ExternalSessionStatus =
  (typeof ExternalSessionStatus)[keyof typeof ExternalSessionStatus];

export interface ExternalSessionMetadata {
  origin: ExternalSessionSource;
  clientKind?: ExternalSessionClientKind;
  readOnly: true;
  status: ExternalSessionStatus;
  sessionKey: string;
}
