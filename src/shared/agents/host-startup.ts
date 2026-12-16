import type { RunStatus } from '../protocol.js';

export const HostStartupPhase = {
  Modules: 'modules',
  Proxy: 'proxy',
  Runtime: 'runtime',
  Session: 'session',
  Schedules: 'schedules',
  Complete: 'complete',
} as const;

type Phase = typeof HostStartupPhase[keyof typeof HostStartupPhase];
type Progress = Exclude<Phase, typeof HostStartupPhase.Modules | typeof HostStartupPhase.Complete>;

export type HostStartupMessage = { startupPhase: Progress } |
  { startupPhase: typeof HostStartupPhase.Complete; initialStatus: RunStatus };
