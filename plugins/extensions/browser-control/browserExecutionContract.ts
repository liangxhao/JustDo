// Pure transport contract shared with the desktop host. Execution identity is
// supplied by native hooks, never by the model's browser arguments.
import {
  type AppExecutionSourceBinding,
  readAppExecutionSourceBinding,
} from '@app-plugin/sdk/execution-source';

export const CHROME_BROWSER_INTENT = 'chrome';
export const BROWSER_TOOL_NAME = 'browser';
export const LAUNCH_BROWSER_ACTION = 'launch';

export const BROWSER_CONTROL_RESOLVE_METHOD = 'browserControl.resolve';
export const BROWSER_CONTROL_REQUESTED_EVENT = 'plugin.browser-control.requested';
export const BROWSER_CONTROL_CANCELLED_EVENT = 'plugin.browser-control.cancelled';
export const BROWSER_CONTROL_REVOKED_EVENT = 'plugin.browser-control.revoked';
export const BROWSER_CONTROL_RELEASED_EVENT = 'plugin.browser-control.released';
export const BROWSER_CONTROL_STOPPED_EVENT = 'plugin.browser-control.stopped';

export type BrowserExecutionRun = {
  sessionKey: string;
  sessionId: string;
  lifecycleRevision?: string | null;
  runId: string;
  trigger: 'user' | 'cron';
  workspaceDir: string;
  jobId?: string;
};

export type BrowserRequestedEvent = {
  requestId: string;
  sessionKey: string;
  run: BrowserExecutionRun;
  // Plugin-owned tool admission, independent of the native whole-run identity.
  admissionRevision: number;
  toolCallId: string;
  command: Record<string, unknown>;
  policy: { allowLocalFiles: boolean };
  executionSource?: AppExecutionSourceBinding;
  requesterDeviceId?: string;
};

export type BrowserCancelledEvent = Omit<
  BrowserRequestedEvent,
  'command' | 'policy' | 'requesterDeviceId'
>;

export type BrowserRevokedEvent = {
  run: BrowserExecutionRun;
  admissionRevision: number;
};

export type BrowserReleasedEvent = {
  run: BrowserExecutionRun;
  // Source-signal retirement has its own event and never establishes an outcome.
  // Only settled carries independently verified whole-run terminal evidence;
  // revoked here is final service/owner/identity retirement.
  reason: 'settled' | 'revoked';
  discardPages: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const readIdentifier = (value: unknown, maximum = 512): string | null =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= maximum &&
  value === value.trim() &&
  !/[\u0000-\u001f\u007f]/u.test(value)
    ? value
    : null;

const readAdmissionRevision = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;

export const readBrowserExecutionRun = (value: unknown): BrowserExecutionRun | null => {
  if (!isRecord(value)) return null;
  const sessionKey = readIdentifier(value.sessionKey);
  const sessionId = readIdentifier(value.sessionId);
  const runId = readIdentifier(value.runId);
  const workspaceDir = readIdentifier(value.workspaceDir, 32_768);
  const jobId = value.jobId === undefined ? undefined : readIdentifier(value.jobId);
  const lifecycleRevision: string | null | undefined =
    value.lifecycleRevision === null
      ? null
      : value.lifecycleRevision === undefined
        ? undefined
        : (readIdentifier(value.lifecycleRevision) ?? undefined);
  if (
    !sessionKey ||
    !sessionId ||
    !runId ||
    !workspaceDir ||
    (value.trigger !== 'user' && value.trigger !== 'cron') ||
    (value.jobId !== undefined && !jobId) ||
    (value.lifecycleRevision !== undefined &&
      value.lifecycleRevision !== null &&
      !lifecycleRevision) ||
    (value.trigger === 'cron' && !jobId) ||
    (value.trigger === 'user' && jobId !== undefined)
  )
    return null;
  return {
    sessionKey,
    sessionId,
    runId,
    trigger: value.trigger,
    workspaceDir,
    ...(lifecycleRevision !== undefined ? { lifecycleRevision } : {}),
    ...(jobId ? { jobId } : {}),
  };
};

export const readBrowserCancelledEvent = (value: unknown): BrowserCancelledEvent | null => {
  if (!isRecord(value)) return null;
  const run = readBrowserExecutionRun(value.run);
  const requestId = readIdentifier(value.requestId);
  const toolCallId = readIdentifier(value.toolCallId);
  const admissionRevision = readAdmissionRevision(value.admissionRevision);
  if (
    !run ||
    !requestId ||
    !toolCallId ||
    !admissionRevision ||
    value.sessionKey !== run.sessionKey
  )
    return null;
  return { requestId, sessionKey: run.sessionKey, run, admissionRevision, toolCallId };
};

export const readBrowserRequestedEvent = (value: unknown): BrowserRequestedEvent | null => {
  const identity = readBrowserCancelledEvent(value);
  if (
    !identity ||
    !isRecord(value) ||
    !isRecord(value.command) ||
    !isRecord(value.policy) ||
    typeof value.policy.allowLocalFiles !== 'boolean'
  ) {
    return null;
  }
  const executionSource =
    value.executionSource !== undefined
      ? readAppExecutionSourceBinding(
          { executionSource: value.executionSource },
          {
            sessionKey: identity.run.sessionKey,
            nativeSessionId: identity.run.sessionId,
            ...(identity.run.lifecycleRevision !== undefined
              ? { lifecycleRevision: identity.run.lifecycleRevision }
              : {}),
          },
        )
      : null;
  if (value.executionSource !== undefined && !executionSource) return null;
  const requesterDeviceId = readIdentifier(value.requesterDeviceId, 64);
  return {
    ...identity,
    command: value.command,
    policy: { allowLocalFiles: value.policy.allowLocalFiles },
    ...(executionSource ? { executionSource } : {}),
    ...(requesterDeviceId ? { requesterDeviceId } : {}),
  };
};

export const readBrowserReleasedEvent = (value: unknown): BrowserReleasedEvent | null => {
  if (!isRecord(value)) return null;
  const run = readBrowserExecutionRun(value.run);
  return run &&
    (value.reason === 'settled' || value.reason === 'revoked') &&
    typeof value.discardPages === 'boolean'
    ? { run, reason: value.reason, discardPages: value.discardPages }
    : null;
};

export const readBrowserRevokedEvent = (value: unknown): BrowserRevokedEvent | null => {
  if (!isRecord(value)) return null;
  const run = readBrowserExecutionRun(value.run);
  const admissionRevision = readAdmissionRevision(value.admissionRevision);
  return run && admissionRevision ? { run, admissionRevision } : null;
};
