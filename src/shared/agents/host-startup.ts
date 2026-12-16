import type { RunStatus } from '../protocol.js';

export const HostStartupPhase = {
  Modules: 'modules',
  Proxy: 'proxy',
  Runtime: 'runtime',
  Session: 'session',
  Schedules: 'schedules',
  Complete: 'complete',
} as const;

export const HostStartupStep = {
  ConfigureProxy: 'configure-proxy',
  CreateRuntime: 'create-runtime',
  ReadSessionDirectory: 'read-session-directory',
  CreateSession: 'create-session',
  RestoreSession: 'restore-session',
  InitializeSchedules: 'initialize-schedules',
} as const;
export type HostStartupStep = typeof HostStartupStep[keyof typeof HostStartupStep];

export const HostStartupReason = {
  InvalidSessionDirectory: 'invalid-session-directory',
  SessionNotFound: 'session-not-found',
  SessionCorrupt: 'session-corrupt',
  SessionFormatUnsupported: 'session-format-unsupported',
  PresetUnavailable: 'session-preset-unavailable',
  PersistenceUnavailable: 'session-persistence-unavailable',
  AccessDenied: 'access-denied',
  StorageFull: 'storage-full',
  StorageBusy: 'storage-busy',
  Unexpected: 'unexpected',
} as const;
export type HostStartupReason = typeof HostStartupReason[keyof typeof HostStartupReason];

export interface HostStartupFailure {
  step: HostStartupStep;
  reason: HostStartupReason;
}

type Phase = typeof HostStartupPhase[keyof typeof HostStartupPhase];
type Progress = Exclude<Phase, typeof HostStartupPhase.Modules | typeof HostStartupPhase.Complete>;

export type HostStartupMessage = { startupPhase: Progress } |
  { startupPhase: typeof HostStartupPhase.Complete; initialStatus: RunStatus; failure?: HostStartupFailure };
