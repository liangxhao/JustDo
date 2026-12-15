export const BackgroundChannel = 'harness:background';

export interface JobSummary {
  id: string;
  sessionId: string;
  kind: string;
  label?: string;
  status: 'running' | 'stopping' | 'completed' | 'failed' | 'killed';
  exitCode?: number;
}

export type JobAction =
  | { type: 'read'; sessionId: string; id: string; offset: number }
  | { type: 'stop'; sessionId: string; id: string };

export interface JobOutput {
  text: string;
  offset: number;
  lossy: boolean;
}
