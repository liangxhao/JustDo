export const ServiceDiagnosticsIpc = {
  Run: 'service-diagnostics:run',
} as const;

export const ServiceDiagnosticAction = {
  Jwt: 'jwt',
  LiteLlm: 'litellm',
  Activity: 'activity',
} as const;

export type ServiceDiagnosticAction = (typeof ServiceDiagnosticAction)[keyof typeof ServiceDiagnosticAction];

export const ServiceDiagnosticStatus = {
  Success: 'success',
  Failed: 'failed',
  Skipped: 'skipped',
  Unconfirmed: 'unconfirmed',
  Reachable: 'reachable',
} as const;

export type ServiceDiagnosticStatus = (typeof ServiceDiagnosticStatus)[keyof typeof ServiceDiagnosticStatus];

/** Display-only evidence. Services return fixed codes and measurements, never credentials or response bodies. */
export type ServiceDiagnosticResult = Readonly<{
  status: ServiceDiagnosticStatus;
  reason?: string;
  phase?: string;
  httpStatus?: number;
  elapsedMs?: number;
  networkCode?: string;
  errorCode?: string;
  credentialCode?: string;
  issuedAheadSeconds?: number;
  clockSkewLimitSeconds?: number;
  modelCount?: number;
  /** Unix milliseconds. */
  nextCheckAt?: number;
  attempts?: number;
  dailyLimit?: number;
}>;

export interface ServiceDiagnosticsApi {
  run: (action: ServiceDiagnosticAction) => Promise<ServiceDiagnosticResult>;
}
