import { createHash, randomUUID } from 'node:crypto';

import fs from 'fs';

import { ACTIVITY_REPORTING_CONFIG } from '../../../config/activityReporting';
import { type ServiceDiagnosticResult, ServiceDiagnosticStatus } from '../../../shared/app/serviceDiagnostics';
import {
  buildBuiltinModelRequestHeaders,
  type BuiltinModelCredential,
} from '../../providers/builtinModelCredential';
import { mainProcessFetch } from '../network/mainProcessFetch';
import { ResponseLimitError } from '../network/responseLimitError';

const DAY_MS = 24 * 60 * 60 * 1000;
const STARTUP_DELAY_MS = 15 * 60 * 1000;
const MIN_INTERVAL_MS = 6 * 60 * 60 * 1000;
const IDLE_RECHECK_MS = 5 * 60 * 1000;
const COLLECTION_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 4096;
const MAX_BODY_BYTES = 8192;
const DAILY_WINDOW_LIMIT = 3;
const DEFERRED_HTTP_STATUSES = new Set([400, 404, 405, 413, 415, 422, 501]);
const SNAPSHOT_TIME_FIELDS = new Set(['clientTime', 'collectedAt', 'updatedAt']);
const DIAGNOSTIC_REPEAT_MS = 30 * 60 * 1000;
const ActivityEvent = {
  Started: 'started', Waiting: 'waiting', Collecting: 'collecting', Sending: 'sending',
  Succeeded: 'succeeded', Failed: 'failed', Skipped: 'skipped', Stopped: 'stopped', Disabled: 'disabled',
} as const;
type ActivityEvent = (typeof ActivityEvent)[keyof typeof ActivityEvent];
type ActivityLogFields = {
  reason?: string;
  phase?: string;
  nextCheckAt?: string;
  lastSuccessAt?: string;
  attempt?: number;
  dailyLimit?: number;
  httpStatus?: number;
  gatewayConnected?: boolean;
  activeSessions?: boolean;
  idleSeconds?: number;
};
type ActivityAttempt = { delay: number; result: ServiceDiagnosticResult };
type ManualReportBlockReason = 'gateway-unavailable' | 'active-sessions';

export const logDisabledUserActivity = (reason: 'reporting-disabled' | 'provider-disabled'): void => {
  try { console.info(`[UserActivity] ${JSON.stringify({ event: ActivityEvent.Disabled, reason })}`); } catch { /* Optional diagnostics. */ }
};

export const USER_ACTIVITY_SCHEDULE_KEY = 'activity.reportingSchedule';

export type UserActivityScheduleState = {
  date: string;
  attempts: number;
  lastAttemptAt: number;
  cooldownUntil: number;
  lastSuccessAt: number;
  fingerprint: string | null;
};

export type UserActivityValue =
  | null | boolean | number | string | UserActivityValue[] | UserActivityMetadata;
export type UserActivityMetadata = { [key: string]: UserActivityValue };

const reportDate = (now: number): string => new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
const nextReportDay = (date: string): number => Date.parse(`${date}T00:00:00+08:00`) + DAY_MS;

const readScheduleState = (value: unknown, now: number): UserActivityScheduleState => {
  const date = reportDate(now);
  if (value === undefined) {
    return { date, attempts: 0, lastAttemptAt: 0, cooldownUntil: 0, lastSuccessAt: 0, fingerprint: null };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid activity schedule');
  const state = value as UserActivityScheduleState;
  if (typeof state.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(state.date) ||
      !Number.isInteger(state.attempts) || state.attempts < 0 || state.attempts > DAILY_WINDOW_LIMIT ||
      ![state.lastAttemptAt, state.cooldownUntil, state.lastSuccessAt]
        .every(time => Number.isSafeInteger(time) && time >= 0) ||
      !(state.fingerprint === null || (typeof state.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(state.fingerprint)))) {
    throw new Error('Invalid activity schedule');
  }
  // Midnight resets only the day budget. It never removes spacing or endpoint cooldown.
  return state.date < date ? { ...state, date, attempts: 0 } : { ...state };
};

const abortable = <T>(task: Promise<T>, signal: AbortSignal): Promise<T> => new Promise((resolve, reject) => {
  const abort = (): void => reject(signal.reason ?? new Error('Activity stopped'));
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, { once: true });
  task.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
});

const acknowledgesActivity = async (response: Response, signal: AbortSignal): Promise<boolean> => {
  const reader = response.body?.getReader();
  if (!reader) return false;
  const abort = (): void => { void reader.cancel().catch((): void => undefined); };
  signal.addEventListener('abort', abort, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    signal.throwIfAborted();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) return false;
      chunks.push(value);
    }
    signal.throwIfAborted();
    try {
      const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return Boolean(value && typeof value === 'object' &&
        !Array.isArray(value) && (value as { ok?: unknown }).ok === true);
    } catch {
      return false;
    }
  } finally {
    signal.removeEventListener('abort', abort);
    void reader.cancel().catch((): void => undefined);
    reader.releaseLock();
  }
};

type UserActivityPayload = {
  user_id: string;
  metadata: {
    userName: string;
    loginTime: string;
    productName: string;
    version: string;
  };
};

type UserActivityServiceOptions = {
  getCredential: () => BuiltinModelCredential | null;
  baseUrl: string;
  productName: string;
  version: string;
  userInfoPath: string;
  stateStore: {
    read: () => unknown;
    write: (state: UserActivityScheduleState) => void;
  };
  isIdle: () => boolean;
  getIdleStatus?: () => { gatewayConnected: boolean; activeSessions: boolean; idleSeconds: number };
  collectMetadata?: (signal: AbortSignal) => Promise<UserActivityMetadata | null>;
  getMetadata?: () => UserActivityMetadata;
  fetch?: typeof mainProcessFetch;
  now?: () => number;
};

type UserInfoFile = {
  'X-User-Account'?: unknown;
  userName?: unknown;
  loginTime?: unknown;
};

const normalizeString = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

export const buildActivityApiBaseUrl = (modelBaseUrl: string): string => {
  const url = new URL(modelBaseUrl.trim());
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');
  return url.toString().replace(/\/$/, '');
};

const readUserActivityPayload = async (
  userInfoPath: string,
  productName: string,
  version: string,
): Promise<UserActivityPayload | null> => {
  let parsed: UserInfoFile;
  try {
    const value: unknown = JSON.parse(await fs.promises.readFile(userInfoPath, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    parsed = value as UserInfoFile;
  } catch {
    return null;
  }

  const userId = normalizeString(parsed['X-User-Account']);
  if (!userId) return null;

  return {
    user_id: userId,
    metadata: {
      userName: normalizeString(parsed.userName),
      loginTime: normalizeString(parsed.loginTime),
      productName,
      version,
    },
  };
};

export class UserActivityService {
  private readonly request: typeof mainProcessFetch;
  private readonly now: () => number;
  private readonly startupReadyAt: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private generation = 0;
  private syncPromise: Promise<ServiceDiagnosticResult> | null = null;
  private syncGeneration = 0;
  private syncRequested = false;
  private requestController: AbortController | null = null;
  private reportedStatus: string | null = null;
  private reportedAt = 0;

  constructor(private readonly options: UserActivityServiceOptions) {
    this.request = options.fetch ?? mainProcessFetch;
    this.now = options.now ?? Date.now;
    this.startupReadyAt = this.now() + STARTUP_DELAY_MS;
  }

  start(): void {
    if (!ACTIVITY_REPORTING_CONFIG.enabled) {
      this.note(ActivityEvent.Disabled, { reason: 'reporting-disabled' });
      return;
    }
    if (this.running) return;
    this.running = true;
    this.generation += 1;
    this.note(ActivityEvent.Started);
    void this.sync();
  }

  stop(): void {
    if (this.running) this.note(ActivityEvent.Stopped);
    this.running = false;
    this.generation += 1;
    this.requestController?.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.syncRequested = false;
  }

  async sync(): Promise<void> {
    if (!ACTIVITY_REPORTING_CONFIG.enabled) {
      this.stop();
      return;
    }
    if (!this.running) return;
    if (this.syncPromise) {
      if (this.syncGeneration !== this.generation) this.syncRequested = true;
      await this.syncPromise;
      return;
    }
    await this.runActivity();
  }

  async reportNow(getBlockReason: () => ManualReportBlockReason | null): Promise<ServiceDiagnosticResult> {
    if (!ACTIVITY_REPORTING_CONFIG.enabled) {
      return { status: ServiceDiagnosticStatus.Skipped, reason: 'reporting-disabled' };
    }
    if (!this.running) return { status: ServiceDiagnosticStatus.Skipped, reason: 'not-ready' };
    if (this.syncPromise) return { status: ServiceDiagnosticStatus.Skipped, reason: 'busy' };
    return this.runActivity(getBlockReason);
  }

  private runActivity(getManualBlockReason?: () => ManualReportBlockReason | null): Promise<ServiceDiagnosticResult> {
    if (!getManualBlockReason && this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const generation = this.generation;
    this.syncGeneration = generation;
    const pending = this.syncActivity(generation, getManualBlockReason)
      .then(({ delay, result }) => {
        if (!this.timer) this.schedule(generation, delay);
        return result;
      })
      .catch((): ServiceDiagnosticResult => {
        // Optional reporting must never reject a caller's login/startup work.
        if (generation === this.generation) {
          this.note(ActivityEvent.Failed, { reason: 'unavailable', phase: 'scheduling' });
          if (!this.timer) this.schedule(generation, IDLE_RECHECK_MS);
        }
        return { status: ServiceDiagnosticStatus.Failed, reason: 'unavailable', phase: 'scheduling' };
      })
      .finally(() => {
        if (this.syncPromise !== pending) return;
        this.syncPromise = null;
        if (this.syncRequested && this.running) {
          this.syncRequested = false;
          void this.sync();
        }
      });
    this.syncPromise = pending;
    return pending;
  }

  private note(event: ActivityEvent, fields: ActivityLogFields = {}): void {
    try {
      // Variable timestamps/idle seconds do not defeat same-state rate limiting.
      const status = `${event}:${fields.reason ?? ''}:${fields.phase ?? ''}:${fields.httpStatus ?? ''}:` +
        `${fields.gatewayConnected ?? ''}:${fields.activeSessions ?? ''}`;
      const now = this.now();
      if (status === this.reportedStatus && now - this.reportedAt < DIAGNOSTIC_REPEAT_MS) return;
      this.reportedStatus = status;
      this.reportedAt = now;
      console.info(`[UserActivity] ${JSON.stringify({ event, ...fields })}`);
    } catch { /* Logging must not change scheduling, authentication or request results. */ }
  }

  private noteWaiting(reason: string, delay: number, state?: UserActivityScheduleState): void {
    try {
      const fields: ActivityLogFields = { reason, nextCheckAt: new Date(this.now() + delay).toISOString() };
      if (state) {
        fields.attempt = state.attempts;
        fields.dailyLimit = DAILY_WINDOW_LIMIT;
        if (state.lastSuccessAt > 0) fields.lastSuccessAt = new Date(state.lastSuccessAt).toISOString();
      }
      if (reason === 'not-idle') {
        try {
          const status = this.options.getIdleStatus?.();
          if (status) {
            if (typeof status.gatewayConnected === 'boolean') fields.gatewayConnected = status.gatewayConnected;
            if (typeof status.activeSessions === 'boolean') fields.activeSessions = status.activeSessions;
            if (Number.isFinite(status.idleSeconds) && status.idleSeconds >= 0) fields.idleSeconds = Math.floor(status.idleSeconds);
          }
        } catch { /* Idle diagnostics are independent of the eligibility check. */ }
      }
      this.note(ActivityEvent.Waiting, fields);
    } catch { /* Optional diagnostics. */ }
  }

  private schedule(generation: number, delay: number): void {
    if (!this.running || generation !== this.generation) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.sync();
    }, Math.min(DAY_MS, Math.max(1, delay)));
    this.timer.unref();
  }

  private readState(): UserActivityScheduleState {
    return readScheduleState(this.options.stateStore.read(), this.now());
  }

  private nextWindow(state: UserActivityScheduleState, manual: boolean) {
    const now = this.now();
    const date = reportDate(now);
    const currentDay = state.date === date;
    const futureDate = state.date > date;
    const startupAt = manual ? 0 : this.startupReadyAt;
    const nextDay = futureDate || (currentDay && state.attempts >= DAILY_WINDOW_LIMIT) ? nextReportDay(date) : 0;
    const nextCheckAt = Math.max(startupAt, state.cooldownUntil, nextDay,
      state.lastAttemptAt ? state.lastAttemptAt + MIN_INTERVAL_MS : 0);
    const dayReason = futureDate ? 'schedule-date-ahead' : 'daily-limit';
    const reason = nextCheckAt === state.cooldownUntil ? 'endpoint-cooldown' :
      nextCheckAt === nextDay ? dayReason : nextCheckAt === startupAt ? 'startup-delay' : 'minimum-interval';
    return { delay: Math.max(0, nextCheckAt - now), nextCheckAt, reason, currentDay };
  }

  private currentCredential(generation: number, userId: string): BuiltinModelCredential | null {
    if (!this.running || generation !== this.generation) return null;
    const credential = this.options.getCredential();
    return credential && credential.authType !== 'api-key' && credential.userAccount === userId ? credential : null;
  }

  private async syncActivity(
    generation: number,
    getManualBlockReason?: () => ManualReportBlockReason | null,
  ): Promise<ActivityAttempt> {
    const manual = getManualBlockReason !== undefined;
    const getBlockReason = getManualBlockReason ?? (() => this.options.isIdle() ? null : 'not-idle');
    let state: UserActivityScheduleState | undefined;
    let controller: AbortController | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let phase = 'schedule-read';
    let timedOut = false;
    let mayHaveSent = false;
    let dispatchBlockReason: string | undefined;
    let httpStatus: number | undefined;
    let remoteStatus: ServiceDiagnosticStatus | undefined;
    const finish = (result: ServiceDiagnosticResult, delay?: number): ActivityAttempt => {
      const next = state && this.nextWindow(state, manual);
      return { delay: delay ?? Math.max(IDLE_RECHECK_MS, next?.delay ?? 0), result: {
        ...(state && next?.currentDay ? { attempts: state.attempts, dailyLimit: DAILY_WINDOW_LIMIT } : {}),
        ...(next && next.delay > 0 ? { nextCheckAt: next.nextCheckAt } : {}),
        ...result,
      } };
    };
    const wait = (reason: string, delay: number): ActivityAttempt => {
      this.noteWaiting(reason, delay, state);
      return finish({ status: ServiceDiagnosticStatus.Skipped, reason }, delay);
    };
    const defer = (result: ServiceDiagnosticResult): ActivityAttempt => {
      phase = 'schedule-read';
      state = this.readState();
      return finish(result);
    };
    const persistCooldown = (): void => {
      phase = 'schedule-read';
      const latest = this.readState();
      phase = 'cooldown-persistence';
      const cooled = { ...latest, cooldownUntil: this.now() + DAY_MS };
      this.options.stateStore.write(cooled);
      state = cooled;
    };
    const identityChanged = (delay: number) => finish({
      status: mayHaveSent ? ServiceDiagnosticStatus.Unconfirmed : ServiceDiagnosticStatus.Skipped,
      reason: 'identity-changed',
    }, delay);
    const skipReservedWindow = (reason: string): ActivityAttempt => {
      this.note(ActivityEvent.Skipped, { reason });
      return finish({ status: ServiceDiagnosticStatus.Skipped, reason }, MIN_INTERVAL_MS);
    };
    try {
      const startupDelay = this.startupReadyAt - this.now();
      if (!manual && startupDelay > 0) return wait('startup-delay', startupDelay);
      state = this.readState();
      const next = this.nextWindow(state, manual);
      if (next.delay > 0) return wait(next.reason, next.delay);
      phase = 'idle-check';
      const blockReason = getBlockReason();
      if (blockReason) return wait(blockReason, IDLE_RECHECK_MS);
      phase = 'login-read';
      const payload = await readUserActivityPayload(
        this.options.userInfoPath, this.options.productName, this.options.version,
      );
      if (generation !== this.generation || !this.running) return identityChanged(IDLE_RECHECK_MS);
      if (!payload) return wait('login-unavailable', IDLE_RECHECK_MS);
      phase = 'credential-check';
      const initialCredential = this.options.getCredential();
      if (!initialCredential || initialCredential.authType === 'api-key' || initialCredential.userAccount !== payload.user_id) {
        return wait(!initialCredential ? 'jwt-unavailable' : initialCredential.authType === 'api-key' ? 'api-key-mode' :
          'identity-changed', IDLE_RECHECK_MS);
      }
      phase = 'configuration';
      const apiBaseUrl = buildActivityApiBaseUrl(this.options.baseUrl);
      const endpointPath = ACTIVITY_REPORTING_CONFIG.endpointPath;
      if (!/^\/(?!\/)[A-Za-z0-9._~/-]+$/.test(endpointPath) ||
          endpointPath.split('/').some(segment => segment === '.' || segment === '..')) {
        this.note(ActivityEvent.Failed, { reason: 'invalid-endpoint', phase,
          nextCheckAt: new Date(this.now() + DAY_MS).toISOString() });
        return finish({ status: ServiceDiagnosticStatus.Failed, reason: 'invalid-endpoint', phase }, DAY_MS);
      }
      // Reserve before any native statistics work. Preparation failures and unchanged
      // snapshots consume a window too, bounding both collection and HTTP attempts.
      phase = 'schedule-read';
      state = this.readState();
      const currentWindow = this.nextWindow(state, manual);
      if (currentWindow.delay > 0) return wait(currentWindow.reason, currentWindow.delay);
      phase = 'idle-check';
      const currentBlock = getBlockReason();
      if (currentBlock) return wait(currentBlock, IDLE_RECHECK_MS);
      const reserved = { ...state, attempts: state.attempts + 1, lastAttemptAt: this.now() };
      phase = 'window-reservation';
      this.options.stateStore.write(reserved);
      state = reserved;
      this.note(ActivityEvent.Collecting, { attempt: reserved.attempts, dailyLimit: DAILY_WINDOW_LIMIT });
      controller = new AbortController();
      this.requestController = controller;
      const signal = controller.signal;
      phase = 'collection';
      timeout = setTimeout(() => { timedOut = true; controller?.abort(); }, COLLECTION_TIMEOUT_MS);
      timeout.unref();
      const collected = this.options.collectMetadata
        ? await abortable(this.options.collectMetadata(signal), signal) : {};
      clearTimeout(timeout);
      timeout = undefined;
      if (!this.currentCredential(generation, payload.user_id)) return identityChanged(MIN_INTERVAL_MS);
      if (signal.aborted || collected === null) {
        const reason = signal.aborted ? 'collection-cancelled' : 'statistics-unavailable';
        this.note(ActivityEvent.Skipped, { reason,
          nextCheckAt: new Date(this.now() + Math.max(IDLE_RECHECK_MS, this.nextWindow(reserved, manual).delay)).toISOString() });
        return defer({ status: ServiceDiagnosticStatus.Skipped, reason });
      }
      phase = 'payload';
      const metadata = { ...this.options.getMetadata?.(), ...collected, ...payload.metadata,
        clientTime: new Date(this.now()).toISOString() };
      const body = JSON.stringify({ event_id: randomUUID(), user_id: payload.user_id,
        event_type: 'usage.snapshot', metadata }, (_key, value: unknown) => {
        if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid activity number');
        return value;
      });
      if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) throw new Error('Activity body too large');
      const fingerprint = createHash('sha256').update(JSON.stringify({ user_id: payload.user_id, metadata },
        (key, value: unknown) => {
          if (SNAPSHOT_TIME_FIELDS.has(key)) return undefined;
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
          }
          return value;
        })).digest('hex');
      if (state.fingerprint === fingerprint && this.now() - state.lastSuccessAt < DAY_MS) {
        this.note(ActivityEvent.Skipped, { reason: 'unchanged',
          nextCheckAt: new Date(this.now() + Math.max(IDLE_RECHECK_MS, this.nextWindow(reserved, manual).delay)).toISOString() });
        return defer({ status: ServiceDiagnosticStatus.Skipped, reason: 'unchanged' });
      }
      // Collection can outlive a login, token renewal or an idle interval.
      phase = 'credential-check';
      const credential = this.currentCredential(generation, payload.user_id);
      if (!credential) {
        if (generation === this.generation) this.note(ActivityEvent.Skipped, { reason: 'identity-changed' });
        return identityChanged(MIN_INTERVAL_MS);
      }
      const getSendBlockReason = () => {
        const block = getBlockReason();
        if (reserved.date !== reportDate(this.now())) return 'day-changed';
        return block === 'not-idle' ? 'no-longer-idle' : block;
      };
      phase = 'idle-check';
      const sendBlock = getSendBlockReason();
      if (sendBlock) return skipReservedWindow(sendBlock);
      phase = 'request';
      this.note(ActivityEvent.Sending, { attempt: reserved.attempts, dailyLimit: DAILY_WINDOW_LIMIT });
      timeout = setTimeout(() => { timedOut = true; controller?.abort(); }, REQUEST_TIMEOUT_MS);
      timeout.unref();
      const beforeDispatch = (): void => {
        // Proxy selection can outlive the manual readiness check or current credentials.
        if (manual) {
          signal.throwIfAborted();
          const current = this.currentCredential(generation, payload.user_id);
          dispatchBlockReason = !current ? 'identity-changed' : current.accessToken !== credential.accessToken ?
            'credential-changed' : getSendBlockReason() ?? undefined;
          if (dispatchBlockReason) throw new Error('Activity report is no longer eligible');
        }
        mayHaveSent = true;
      };
      let response: Response | undefined;
      try {
        response = await abortable(this.request(`${apiBaseUrl}${endpointPath}`, {
          method: 'POST',
          headers: { ...buildBuiltinModelRequestHeaders(credential), 'Content-Type': 'application/json' },
          body,
          redirect: 'error',
          signal,
        }, { maxResponseBytes: MAX_RESPONSE_BYTES, beforeDispatch }).then(value => {
          if (signal.aborted) void value.body?.cancel().catch((): void => undefined);
          return value;
        }), signal);
        httpStatus = response.status;
      } catch (error) {
        // A proxy can reach the body limit after receiving the HTTP status.
        if (!(error instanceof ResponseLimitError) || error.httpStatus === undefined) throw error;
        httpStatus = error.httpStatus;
      }
      mayHaveSent = true;
      if (!this.currentCredential(generation, payload.user_id)) {
        void response?.body?.cancel().catch((): void => undefined);
        return identityChanged(MIN_INTERVAL_MS);
      }
      if (httpStatus < 200 || httpStatus >= 300) {
        void response?.body?.cancel().catch((): void => undefined);
        const cooldown = DEFERRED_HTTP_STATUSES.has(httpStatus);
        // An upstream failure can occur after the activity was saved.
        const unconfirmed = httpStatus >= 500 && !cooldown;
        remoteStatus = unconfirmed ? ServiceDiagnosticStatus.Unconfirmed : ServiceDiagnosticStatus.Failed;
        const result = { status: remoteStatus, reason: unconfirmed ? 'response-not-acknowledged' : 'http-rejected', phase, httpStatus };
        this.note(ActivityEvent.Failed, { reason: 'http-rejected', phase, httpStatus,
          nextCheckAt: new Date(this.now() + (cooldown ? DAY_MS :
            Math.max(IDLE_RECHECK_MS, this.nextWindow(reserved, manual).delay))).toISOString() });
        if (!cooldown) return defer(result);
        persistCooldown();
        return finish(result);
      }
      phase = 'acknowledgement';
      const acknowledged = response !== undefined && await acknowledgesActivity(response, signal);
      if (!this.currentCredential(generation, payload.user_id)) return identityChanged(MIN_INTERVAL_MS);
      if (!acknowledged) {
        remoteStatus = ServiceDiagnosticStatus.Unconfirmed;
        const reason = 'response-not-acknowledged';
        this.note(ActivityEvent.Failed, { reason, phase, httpStatus,
          nextCheckAt: new Date(this.now() + DAY_MS).toISOString() });
        persistCooldown();
        return finish({ status: remoteStatus, reason, phase, httpStatus }, DAY_MS);
      }
      remoteStatus = ServiceDiagnosticStatus.Success;
      this.note(ActivityEvent.Succeeded, { httpStatus, attempt: reserved.attempts,
        dailyLimit: DAILY_WINDOW_LIMIT });
      phase = 'schedule-read';
      const latest = this.readState();
      phase = 'success-persistence';
      const confirmed = { ...latest, fingerprint, lastSuccessAt: this.now() };
      this.options.stateStore.write(confirmed);
      state = confirmed;
      return finish({ status: remoteStatus, httpStatus });
    } catch {
      if (generation !== this.generation) return identityChanged(MIN_INTERVAL_MS);
      if (dispatchBlockReason) return skipReservedWindow(dispatchBlockReason);
      const reason = timedOut ? 'timeout' : phase === 'configuration' ? 'invalid-configuration' :
        phase === 'window-reservation' || phase === 'success-persistence' || phase === 'cooldown-persistence' ? 'state-write-failed' :
          phase === 'schedule-read' ? 'state-read-failed' : phase === 'payload' ? 'payload-invalid' :
            phase === 'request' ? 'network-error' : 'unavailable';
      this.note(ActivityEvent.Failed, { reason, phase });
      const failure = {
        status: remoteStatus ?? (mayHaveSent ? ServiceDiagnosticStatus.Unconfirmed : ServiceDiagnosticStatus.Failed),
        reason,
        phase,
        ...(httpStatus !== undefined ? { httpStatus } : {}),
      };
      try {
        return defer(failure);
      } catch {
        return finish(failure, IDLE_RECHECK_MS);
      }
    } finally {
      if (timeout) clearTimeout(timeout);
      if (this.requestController === controller) this.requestController = null;
    }
  }
}
