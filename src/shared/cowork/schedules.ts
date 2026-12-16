export const ScheduleChannel = 'harness:schedules';
export const ScheduleResultChannel = 'harness:schedule-result';

export type ScheduleRule =
  | { kind: 'once' | 'daily' | 'weekdays' | 'weekly' | 'monthly' }
  | { kind: 'interval'; minutes: number }
  | { kind: 'cron'; expression: string; timeZone: string }
  | { kind: 'rrule'; expression: string };

export type ScheduleTarget = 'session' | 'new_once' | 'new';

export interface ScheduleDraft {
  id?: string;
  revision?: string;
  sessionId?: string;
  sessionTitle?: string;
  target?: ScheduleTarget;
  name: string;
  text: string;
  at: number;
  rule: ScheduleRule;
  enabled?: boolean;
}

export interface Schedule extends ScheduleDraft {
  id: string;
  sessionId: string;
  sessionTitle: string;
  enabled: boolean;
  running?: true;
}

export const Delivery = { Sent: 'sent', Skipped: 'skipped', Unknown: 'unknown' } as const;
export type Delivery = typeof Delivery[keyof typeof Delivery];

export interface ScheduleResult {
  id: string;
  taskId: string;
  sessionId: string;
  sessionTitle: string;
  name: string;
  at: number;
  status: Delivery;
  unread: boolean;
  trigger: 'schedule' | 'manual';
}

export interface ScheduleDocument {
  autoEnabled: boolean;
  confirmationRequired?: boolean;
  tasks: Schedule[];
  results: ScheduleResult[];
}

export interface ScheduleResultReply {
  requestId: number;
  accepted: boolean;
  scheduleResult: string | undefined;
}

export interface ScheduleResultRequest {
  taskId: string;
  resultId: string;
}

export type ScheduleAction =
  | { type: 'read' }
  | { type: 'save'; draft: ScheduleDraft }
  | { type: 'enable'; id: string; enabled: boolean }
  | { type: 'run' | 'remove'; id: string }
  | { type: 'auto'; enabled: boolean };

export const maxScheduleName = 120;
export const maxScheduleText = 16_384;
export const maxScheduleInterval = 525_600;
