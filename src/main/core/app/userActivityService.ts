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
const ActivityMode = { Manual: 'manual', Scheduled: 'scheduled' } as const;
type ActivityEvent = (typeof ActivityEvent)[keyof typeof ActivityEvent];
type ActivityLogFields = {
  source?: typeof ActivityMode.Manual;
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

type ActivityTarget = { url: string; payload: UserActivityPayload };
type ActivityMode = { kind: typeof ActivityMode.Manual; signal: AbortSignal } | {
  kind: typeof ActivityMode.Scheduled;
  previous: UserActivityScheduleState;
  reserved: UserActivityScheduleState;
};
type ActivityDelivery = { result: ServiceDiagnosticResult; fingerprint: string | null };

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

const skippedReport = (reason: string) => ({ status: ServiceDiagnosticStatus.Skipped, reason }) as const;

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
  private operation: { kind: ActivityMode['kind']; generation: number; done: Promise<void> } | null = null;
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

  sync(): Promise<void> {
    if (!ACTIVITY_REPORTING_CONFIG.enabled) {
      this.stop();
      return Promise.resolve();
    }
    if (!this.running) return Promise.resolve();
    if (this.operation) {
      if (this.operation.kind === ActivityMode.Manual || this.operation.generation !== this.generation) this.syncRequested = true;
      return this.operation.done;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const generation = this.generation;
    return this.runActivity(ActivityMode.Scheduled, generation, () => this.syncActivity(generation)
      .then(delay => this.schedule(generation, delay))
      .catch(() => {
        // Optional reporting must never reject a caller's login/startup work.
        if (generation === this.generation) {
          this.note(ActivityEvent.Failed, { reason: 'unavailable', phase: 'scheduling' });
          this.schedule(generation, IDLE_RECHECK_MS);
        }
      }));
  }

  reportNow(signal: AbortSignal): Promise<ServiceDiagnosticResult> {
    if (!ACTIVITY_REPORTING_CONFIG.enabled) return Promise.resolve(skippedReport('reporting-disabled'));
    if (signal.aborted) return Promise.resolve(skippedReport('interrupted'));
    if (!this.running) return Promise.resolve(skippedReport('not-ready'));
    if (this.operation) return Promise.resolve(skippedReport('busy'));
    const generation = this.generation;
    return this.runActivity(ActivityMode.Manual, generation, async () => {
      const prepared = await this.prepareActivity(generation, signal);
      if (generation !== this.generation) return skippedReport('interrupted');
      const result = 'blocked' in prepared ? prepared.blocked :
        (await this.deliverActivity(generation, prepared, { kind: ActivityMode.Manual, signal })).result;
      const { status, reason, phase, httpStatus } = result;
      const event = status === ServiceDiagnosticStatus.Success ? ActivityEvent.Succeeded :
        status === ServiceDiagnosticStatus.Skipped ? ActivityEvent.Skipped : ActivityEvent.Failed;
      this.note(event, { source: ActivityMode.Manual, reason, phase, httpStatus });
      return result;
    });
  }

  private runActivity<T>(kind: ActivityMode['kind'], generation: number, work: () => Promise<T>): Promise<T> {
    const pending = Promise.resolve().then(work).finally(() => {
      this.operation = null;
      if (this.syncRequested && this.running) {
        this.syncRequested = false;
        void this.sync();
      }
    });
    const done = pending.then((): void => undefined, (): void => undefined);
    this.operation = { kind, generation, done };
    return pending;
  }

  private note(event: ActivityEvent, fields: ActivityLogFields = {}): void {
    try {
      // Variable timestamps/idle seconds do not defeat same-state rate limiting.
      const status = `${event}:${fields.source ?? ''}:${fields.reason ?? ''}:${fields.phase ?? ''}:${fields.httpStatus ?? ''}:` +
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

  private nextWindow(state: UserActivityScheduleState) {
    const now = this.now();
    const date = reportDate(now);
    const currentDay = state.date === date;
    const futureDate = state.date > date;
    const nextDay = futureDate || (currentDay && state.attempts >= DAILY_WINDOW_LIMIT) ? nextReportDay(date) : 0;
    const nextCheckAt = Math.max(this.startupReadyAt, state.cooldownUntil, nextDay,
      state.lastAttemptAt ? state.lastAttemptAt + MIN_INTERVAL_MS : 0);
    const dayReason = futureDate ? 'schedule-date-ahead' : 'daily-limit';
    const reason = nextCheckAt === state.cooldownUntil ? 'endpoint-cooldown' :
      nextCheckAt === nextDay ? dayReason : nextCheckAt === this.startupReadyAt ? 'startup-delay' : 'minimum-interval';
    return { delay: Math.max(0, nextCheckAt - now), reason };
  }

  private currentCredential(generation: number, userId: string): BuiltinModelCredential | null {
    if (!this.running || generation !== this.generation) return null;
    const credential = this.options.getCredential();
    return credential && credential.authType !== 'api-key' && credential.userAccount === userId ? credential : null;
  }

  private async prepareActivity(
    generation: number, signal?: AbortSignal,
  ): Promise<ActivityTarget | { blocked: ServiceDiagnosticResult & { reason: string } }> {
    const payload = await readUserActivityPayload(
      this.options.userInfoPath, this.options.productName, this.options.version,
    );
    if (signal?.aborted || !this.running || generation !== this.generation) return { blocked: skippedReport('interrupted') };
    if (!payload) return { blocked: skippedReport('login-unavailable') };

    const credential = this.options.getCredential();
    if (!credential) return { blocked: skippedReport('jwt-unavailable') };
    if (credential.authType === 'api-key') return { blocked: skippedReport('api-key-mode') };
    if (credential.userAccount !== payload.user_id) return { blocked: skippedReport('identity-changed') };

    const endpointPath = ACTIVITY_REPORTING_CONFIG.endpointPath;
    if (!/^\/(?!\/)[A-Za-z0-9._~/-]+$/.test(endpointPath) ||
        endpointPath.split('/').some(segment => segment === '.' || segment === '..')) {
      return { blocked: { status: ServiceDiagnosticStatus.Failed, reason: 'invalid-endpoint', phase: 'configuration' } };
    }
    try {
      return { url: `${buildActivityApiBaseUrl(this.options.baseUrl)}${endpointPath}`, payload };
    } catch {
      return { blocked: { status: ServiceDiagnosticStatus.Failed, reason: 'invalid-configuration', phase: 'configuration' } };
    }
  }

  private async deliverActivity(generation: number, { url, payload }: ActivityTarget, mode: ActivityMode): Promise<ActivityDelivery> {
    const controller = new AbortController();
    this.requestController = controller;
    const manual = mode.kind === ActivityMode.Manual;
    const signal = manual ? AbortSignal.any([controller.signal, mode.signal]) : controller.signal;
    const logFields: ActivityLogFields = manual ? { source: ActivityMode.Manual } :
      { attempt: mode.reserved.attempts, dailyLimit: DAILY_WINDOW_LIMIT };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let phase = 'collection';
    let response: Response | undefined;
    let httpStatus: number | undefined;
    let dispatched = false;
    let dispatchBlock: string | undefined;
    const startDeadline = (milliseconds: number): void => {
      timeout = setTimeout(() => { timedOut = true; controller.abort(); }, milliseconds);
      timeout.unref();
    };
    const finish = (status: ServiceDiagnosticStatus, reason: string): ActivityDelivery => ({
      result: { status, reason, phase, ...(httpStatus !== undefined && { httpStatus }) },
      fingerprint: null,
    });
    try {
      signal.throwIfAborted();
      this.note(ActivityEvent.Collecting, logFields);
      startDeadline(COLLECTION_TIMEOUT_MS);
      const collected = this.options.collectMetadata
        ? await abortable(this.options.collectMetadata(signal), signal) : {};
      clearTimeout(timeout);
      timeout = undefined;
      signal.throwIfAborted();
      if (collected === null) return finish(ServiceDiagnosticStatus.Skipped, 'statistics-unavailable');

      phase = 'credential-check';
      const credential = this.currentCredential(generation, payload.user_id);
      if (!credential) return finish(ServiceDiagnosticStatus.Skipped, 'identity-changed');

      phase = 'payload';
      const metadata = { ...this.options.getMetadata?.(), ...collected, ...payload.metadata,
        clientTime: new Date(this.now()).toISOString() };
      const body = JSON.stringify({ event_id: randomUUID(), user_id: payload.user_id,
        event_type: 'usage.snapshot', metadata }, (_key, value: unknown) => {
        if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid activity number');
        return value;
      });
      if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) throw new Error('Activity body too large');
      let fingerprint: string | null = null;
      if (!manual) {
        fingerprint = createHash('sha256').update(JSON.stringify({ user_id: payload.user_id, metadata },
          (key, value: unknown) => {
            if (SNAPSHOT_TIME_FIELDS.has(key)) return undefined;
            if (value && typeof value === 'object' && !Array.isArray(value)) {
              return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
            }
            return value;
          })).digest('hex');
        if (mode.previous.fingerprint === fingerprint && this.now() - mode.previous.lastSuccessAt < DAY_MS) {
          return finish(ServiceDiagnosticStatus.Skipped, 'unchanged');
        }
        phase = 'idle-check';
        const idle = this.options.isIdle();
        if (mode.reserved.date !== reportDate(this.now())) return finish(ServiceDiagnosticStatus.Skipped, 'day-changed');
        if (!idle) return finish(ServiceDiagnosticStatus.Skipped, 'no-longer-idle');
      }

      phase = 'request';
      this.note(ActivityEvent.Sending, logFields);
      startDeadline(REQUEST_TIMEOUT_MS);
      const beforeDispatch = (): void => {
        // Proxy resolution can outlive the authenticated identity used to build the request.
        signal.throwIfAborted();
        const current = this.currentCredential(generation, payload.user_id);
        if (!current || current.accessToken !== credential.accessToken) {
          dispatchBlock = current ? 'credential-changed' : 'identity-changed';
          throw new Error('Activity credentials changed before dispatch');
        }
        dispatched = true;
      };
      try {
        response = await abortable(this.request(url, {
          method: 'POST',
          headers: { ...buildBuiltinModelRequestHeaders(credential), 'Content-Type': 'application/json' },
          body,
          redirect: 'error',
          signal,
        }, { maxResponseBytes: MAX_RESPONSE_BYTES, ...(manual && { beforeDispatch }) }).then(value => {
          if (signal.aborted) void value.body?.cancel().catch((): void => undefined);
          return value;
        }), signal);
        httpStatus = response.status;
      } catch (error) {
        // A proxy can reach the body limit after receiving the HTTP status.
        if (!(error instanceof ResponseLimitError) || error.httpStatus === undefined) throw error;
        httpStatus = error.httpStatus;
      }
      dispatched = true;
      signal.throwIfAborted();
      if (!this.currentCredential(generation, payload.user_id)) {
        return finish(ServiceDiagnosticStatus.Unconfirmed, 'identity-changed');
      }
      if (httpStatus < 200 || httpStatus >= 300) {
        if (httpStatus >= 500 && !DEFERRED_HTTP_STATUSES.has(httpStatus)) {
          return finish(ServiceDiagnosticStatus.Unconfirmed, 'response-not-acknowledged');
        }
        return finish(ServiceDiagnosticStatus.Failed, 'http-rejected');
      }
      phase = 'acknowledgement';
      const acknowledged = response !== undefined && await acknowledgesActivity(response, signal);
      if (!this.currentCredential(generation, payload.user_id)) return finish(ServiceDiagnosticStatus.Unconfirmed, 'identity-changed');
      if (!acknowledged) {
        return finish(ServiceDiagnosticStatus.Unconfirmed, 'response-not-acknowledged');
      }
      return { result: { status: ServiceDiagnosticStatus.Success, httpStatus }, fingerprint };
    } catch {
      if (dispatchBlock) return finish(ServiceDiagnosticStatus.Skipped, dispatchBlock);
      if (signal.aborted && !timedOut) {
        return finish(dispatched ? ServiceDiagnosticStatus.Unconfirmed : ServiceDiagnosticStatus.Skipped, 'interrupted');
      }
      const reason = timedOut ? 'timeout' : phase === 'payload' ? 'payload-invalid' :
        phase === 'request' ? 'network-error' :
          manual && phase === 'acknowledgement' ? 'response-not-acknowledged' : 'unavailable';
      return finish(dispatched ? ServiceDiagnosticStatus.Unconfirmed : ServiceDiagnosticStatus.Failed, reason);
    } finally {
      if (timeout) clearTimeout(timeout);
      if (phase === 'request') void response?.body?.cancel().catch((): void => undefined);
      if (this.requestController === controller) this.requestController = null;
    }
  }

  private async syncActivity(generation: number): Promise<number> {
    let phase = 'schedule-read';
    const wait = (reason: string, delay: number, state?: UserActivityScheduleState): number => {
      this.noteWaiting(reason, delay, state);
      return delay;
    };
    const nextCheck = (state: UserActivityScheduleState): number =>
      Math.max(IDLE_RECHECK_MS, this.nextWindow(state).delay);
    const defer = (): number => {
      phase = 'schedule-read';
      return nextCheck(this.readState());
    };
    const persistCooldown = (): UserActivityScheduleState => {
      phase = 'schedule-read';
      const latest = this.readState();
      phase = 'cooldown-persistence';
      const cooled = { ...latest, cooldownUntil: this.now() + DAY_MS };
      this.options.stateStore.write(cooled);
      return cooled;
    };
    try {
      if (generation !== this.generation) return IDLE_RECHECK_MS;
      const startupDelay = this.startupReadyAt - this.now();
      if (startupDelay > 0) return wait('startup-delay', startupDelay);
      const initialState = this.readState();
      const next = this.nextWindow(initialState);
      if (next.delay > 0) return wait(next.reason, next.delay, initialState);
      phase = 'idle-check';
      if (!this.options.isIdle()) return wait('not-idle', IDLE_RECHECK_MS, initialState);
      phase = 'credential-check';
      const prepared = await this.prepareActivity(generation);
      if (generation !== this.generation) return IDLE_RECHECK_MS;
      if ('blocked' in prepared) {
        const { status, reason, phase: blockedPhase } = prepared.blocked;
        if (status === ServiceDiagnosticStatus.Skipped) return wait(reason, IDLE_RECHECK_MS, initialState);
        if (reason === 'invalid-endpoint') {
          this.note(ActivityEvent.Failed, { reason, phase: blockedPhase, nextCheckAt: new Date(this.now() + DAY_MS).toISOString() });
          return DAY_MS;
        }
        this.note(ActivityEvent.Failed, { reason, phase: blockedPhase });
        return defer();
      }
      // Reserve before any native statistics work. Preparation failures and unchanged
      // snapshots consume a window too, bounding both collection and HTTP attempts.
      phase = 'schedule-read';
      const state = this.readState();
      const window = this.nextWindow(state);
      if (window.delay > 0) return wait(window.reason, window.delay, state);
      phase = 'idle-check';
      if (!this.options.isIdle()) return wait('not-idle', IDLE_RECHECK_MS, state);
      const reserved = { ...state, attempts: state.attempts + 1, lastAttemptAt: this.now() };
      phase = 'window-reservation';
      this.options.stateStore.write(reserved);
      const { result, fingerprint } = await this.deliverActivity(generation, prepared, {
        kind: ActivityMode.Scheduled, previous: state, reserved,
      });
      if (generation !== this.generation) return MIN_INTERVAL_MS;
      const { status, reason, phase: resultPhase, httpStatus } = result;
      if (httpStatus !== undefined && !this.currentCredential(generation, prepared.payload.user_id)) return MIN_INTERVAL_MS;
      if (status === ServiceDiagnosticStatus.Skipped) {
        if (reason === 'unchanged' || reason === 'statistics-unavailable') {
          this.note(ActivityEvent.Skipped, { reason, nextCheckAt: new Date(this.now() + nextCheck(reserved)).toISOString() });
          return defer();
        }
        this.note(ActivityEvent.Skipped, { reason });
        return MIN_INTERVAL_MS;
      }
      if (status !== ServiceDiagnosticStatus.Success) {
        if (reason === 'identity-changed' || reason === 'interrupted') return MIN_INTERVAL_MS;
        if (reason === 'http-rejected' || (resultPhase === 'request' && reason === 'response-not-acknowledged')) {
          const cooldown = httpStatus !== undefined && DEFERRED_HTTP_STATUSES.has(httpStatus);
          this.note(ActivityEvent.Failed, { reason: 'http-rejected', phase: resultPhase, httpStatus,
            nextCheckAt: new Date(this.now() + (cooldown ? DAY_MS : nextCheck(reserved))).toISOString() });
          return cooldown ? nextCheck(persistCooldown()) : defer();
        }
        if (reason === 'response-not-acknowledged') {
          this.note(ActivityEvent.Failed, { reason, phase: resultPhase, httpStatus,
            nextCheckAt: new Date(this.now() + DAY_MS).toISOString() });
          persistCooldown();
          return DAY_MS;
        }
        this.note(ActivityEvent.Failed, { reason, phase: resultPhase });
        return defer();
      }
      this.note(ActivityEvent.Succeeded, { httpStatus, attempt: reserved.attempts,
        dailyLimit: DAILY_WINDOW_LIMIT });
      phase = 'schedule-read';
      const latest = this.readState();
      phase = 'success-persistence';
      const confirmed = { ...latest, fingerprint, lastSuccessAt: this.now() };
      this.options.stateStore.write(confirmed);
      return nextCheck(confirmed);
    } catch {
      if (generation !== this.generation) return MIN_INTERVAL_MS;
      const reason = phase === 'window-reservation' || phase === 'success-persistence' || phase === 'cooldown-persistence' ? 'state-write-failed' :
        phase === 'schedule-read' ? 'state-read-failed' : 'unavailable';
      this.note(ActivityEvent.Failed, { reason, phase });
      try {
        return defer();
      } catch {
        return IDLE_RECHECK_MS;
      }
    }
  }
}
