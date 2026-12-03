import {
  ArrowPathIcon,
  ChartBarIcon,
  ClipboardDocumentIcon,
  KeyIcon,
  ServerStackIcon,
  WrenchScrewdriverIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  ServiceDiagnosticAction,
  type ServiceDiagnosticResult,
  ServiceDiagnosticStatus,
} from '@shared/app/serviceDiagnostics';
import { type RefObject, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '@/services/i18n';
import Modal from '@/shared/components/ui/Modal';
import { useOwnerDocument } from '@/shared/dom/ownerDocument';
import { useDialogFocusTrap } from '@/shared/hooks/useDialogFocusTrap';

const rows = [
  {
    action: ServiceDiagnosticAction.Jwt,
    Icon: KeyIcon,
    title: 'serviceDiagnosticsJwt',
    description: 'serviceDiagnosticsJwtDescription',
    runLabel: 'serviceDiagnosticsTestJwt',
    successLabel: 'serviceDiagnosticsJwtPassed',
  },
  {
    action: ServiceDiagnosticAction.LiteLlm,
    Icon: ServerStackIcon,
    title: 'serviceDiagnosticsLiteLlm',
    description: 'serviceDiagnosticsLiteLlmDescription',
    runLabel: 'serviceDiagnosticsTestLiteLlm',
    successLabel: 'serviceDiagnosticsDirectoryReadable',
  },
  {
    action: ServiceDiagnosticAction.Activity,
    Icon: ChartBarIcon,
    title: 'serviceDiagnosticsActivity',
    description: 'serviceDiagnosticsActivityDescription',
    runLabel: 'serviceDiagnosticsReportNow',
    successLabel: 'serviceDiagnosticsReportConfirmed',
  },
] as const;

const statusStyles = {
  [ServiceDiagnosticStatus.Success]: 'text-success',
  [ServiceDiagnosticStatus.Failed]: 'text-danger',
  [ServiceDiagnosticStatus.Skipped]: 'text-secondary',
  [ServiceDiagnosticStatus.Unconfirmed]: 'text-warning',
  [ServiceDiagnosticStatus.Reachable]: 'text-primary',
} as const;

const statusLabels = {
  [ServiceDiagnosticStatus.Failed]: 'serviceDiagnosticsFailed',
  [ServiceDiagnosticStatus.Skipped]: 'serviceDiagnosticsSkipped',
  [ServiceDiagnosticStatus.Unconfirmed]: 'serviceDiagnosticsUnconfirmed',
  [ServiceDiagnosticStatus.Reachable]: 'serviceDiagnosticsReachable',
} as const;

const reasonLabels = new Map([
  ['active-sessions', 'serviceDiagnosticsActiveSessions'],
  ['api-key-mode', 'serviceDiagnosticsApiKeyMode'],
  ['bridge-unavailable', 'serviceDiagnosticsBridgeUnavailable'],
  ['busy', 'serviceDiagnosticsBusy'],
  ['cancelled', 'serviceDiagnosticsInterrupted'],
  ['collection-cancelled', 'serviceDiagnosticsStatsUnavailable'],
  ['config-invalid', 'serviceDiagnosticsInvalidConfiguration'],
  ['credential-changed', 'serviceDiagnosticsCredentialChanged'],
  ['credential-invalid', 'serviceDiagnosticsCredentialInvalid'],
  ['daily-limit', 'serviceDiagnosticsDailyLimit'],
  ['day-changed', 'serviceDiagnosticsDayChanged'],
  ['device-unavailable', 'serviceDiagnosticsDeviceUnavailable'],
  ['endpoint-cooldown', 'serviceDiagnosticsEndpointCooldown'],
  ['endpoint-missing', 'serviceDiagnosticsEndpointMissing'],
  ['gateway-unavailable', 'serviceDiagnosticsEngineUnavailable'],
  ['http-rejected', 'serviceDiagnosticsHttpRejected'],
  ['identity-changed', 'serviceDiagnosticsIdentityChanged'],
  ['identity-unavailable', 'serviceDiagnosticsIdentityChanged'],
  ['interrupted', 'serviceDiagnosticsInterrupted'],
  ['invalid-configuration', 'serviceDiagnosticsInvalidConfiguration'],
  ['invalid-endpoint', 'serviceDiagnosticsEndpointMissing'],
  ['jwt-unavailable', 'serviceDiagnosticsJwtUnavailable'],
  ['login-invalid-fields', 'serviceDiagnosticsLoginUnavailable'],
  ['login-invalid-json', 'serviceDiagnosticsLoginUnavailable'],
  ['login-missing', 'serviceDiagnosticsLoginUnavailable'],
  ['login-read-failed', 'serviceDiagnosticsLoginUnavailable'],
  ['login-suspended', 'serviceDiagnosticsLoginUnavailable'],
  ['login-too-large', 'serviceDiagnosticsLoginUnavailable'],
  ['login-unavailable', 'serviceDiagnosticsLoginUnavailable'],
  ['minimum-interval', 'serviceDiagnosticsMinimumInterval'],
  ['network-error', 'serviceDiagnosticsNetworkFailure'],
  ['network-failure', 'serviceDiagnosticsNetworkFailure'],
  ['not-ready', 'serviceDiagnosticsNotReady'],
  ['payload-invalid', 'serviceDiagnosticsPayloadInvalid'],
  ['provider-disabled', 'serviceDiagnosticsProviderDisabled'],
  ['reporting-disabled', 'serviceDiagnosticsReportingDisabled'],
  ['request-timeout', 'serviceDiagnosticsTimeout'],
  ['response-empty', 'serviceDiagnosticsResponseInvalid'],
  ['response-invalid-json', 'serviceDiagnosticsResponseInvalid'],
  ['response-invalid-shape', 'serviceDiagnosticsResponseInvalid'],
  ['response-not-acknowledged', 'serviceDiagnosticsResponseNotAcknowledged'],
  ['response-too-large', 'serviceDiagnosticsResponseInvalid'],
  ['response-unreadable', 'serviceDiagnosticsResponseInvalid'],
  ['schedule-date-ahead', 'serviceDiagnosticsScheduleDateAhead'],
  ['state-read-failed', 'serviceDiagnosticsScheduleReadFailed'],
  ['state-write-failed', 'serviceDiagnosticsScheduleWriteFailed'],
  ['statistics-unavailable', 'serviceDiagnosticsStatsUnavailable'],
  ['timeout', 'serviceDiagnosticsTimeout'],
  ['unavailable', 'serviceDiagnosticsUnavailable'],
  ['unchanged', 'serviceDiagnosticsUnchanged'],
  ['url-invalid', 'serviceDiagnosticsInvalidConfiguration'],
]);

const buttonClass = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors hover:border-primary/40 hover:bg-primary-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50';
const secondaryButtonClass = `${buttonClass} border-border bg-surface text-foreground`;
const reportButtonClass = `${buttonClass} border-primary/30 bg-primary-muted text-primary`;

type CompletedCheck = { result: ServiceDiagnosticResult; checkedAt: number };
type Check = { pending: boolean; completed?: CompletedCheck };
type Checks = Partial<Record<ServiceDiagnosticAction, Check>>;
type DiagnosticRow = (typeof rows)[number];

function diagnosticEvidence(action: ServiceDiagnosticAction, { result, checkedAt }: CompletedCheck) {
  const code = (value?: string) => value && /^[a-z0-9_-]{1,64}$/i.test(value) ? value : undefined;
  return {
    action,
    status: result.status,
    checkedAt: new Date(checkedAt).toISOString(),
    phase: code(result.phase),
    reason: code(result.reason),
    credentialCode: code(result.credentialCode),
    errorCode: code(result.errorCode),
    networkCode: code(result.networkCode),
    httpStatus: result.httpStatus,
    elapsedMs: result.elapsedMs,
    issuedAheadSeconds: result.issuedAheadSeconds,
    clockSkewLimitSeconds: result.clockSkewLimitSeconds,
    modelCount: result.modelCount,
    nextCheckAt: result.nextCheckAt,
    attempts: result.attempts,
    dailyLimit: result.dailyLimit,
  };
}

function resultExplanation({ status, reason, phase, credentialCode, httpStatus, issuedAheadSeconds,
  clockSkewLimitSeconds, modelCount }: ServiceDiagnosticResult): string | undefined {
  if (credentialCode === 'issued-in-future' && issuedAheadSeconds !== undefined && clockSkewLimitSeconds !== undefined) {
    return i18nService.t('serviceDiagnosticsIssuedInFuture')
      .replace('{seconds}', String(issuedAheadSeconds))
      .replace('{limit}', String(clockSkewLimitSeconds));
  }
  if (status === ServiceDiagnosticStatus.Reachable) {
    return i18nService.t('serviceDiagnosticsAuthorizationUntested');
  }
  if (status === ServiceDiagnosticStatus.Success) {
    if (phase === 'success-persistence' && reason === 'state-write-failed') {
      return i18nService.t('serviceDiagnosticsReportScheduleWarning');
    }
    if (modelCount !== undefined) {
      return i18nService.t('serviceDiagnosticsModelCount').replace('{count}', String(modelCount));
    }
  }
  if (reason === 'http-rejected' && (httpStatus === 401 || httpStatus === 403)) {
    return i18nService.t('serviceDiagnosticsAuthorizationRejected');
  }
  const key = reason === undefined ? undefined : reasonLabels.get(reason);
  return key === undefined ? undefined : i18nService.t(key);
}

function CheckResult({ row, check }: { row: DiagnosticRow; check: Check | undefined }) {
  if (check?.pending) return i18nService.t('serviceDiagnosticsRunning');
  if (!check?.completed) return i18nService.t('serviceDiagnosticsNotRun');

  const { result } = check.completed;
  const label = result.status === ServiceDiagnosticStatus.Success ? row.successLabel : statusLabels[result.status];
  const explanation = resultExplanation(result);
  const { attempts, dailyLimit, nextCheckAt } = result;
  const nextCheck = nextCheckAt === undefined ? undefined : new Date(nextCheckAt);
  const hasNextCheck = nextCheck !== undefined && Number.isFinite(nextCheck.getTime());
  const hasQuota = attempts !== undefined && dailyLimit !== undefined;

  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className={`inline-flex items-center gap-1.5 font-medium ${statusStyles[result.status]}`}>
          <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
          {i18nService.t(label)}
        </span>
        {explanation && <span>{explanation}</span>}
        {result.httpStatus !== undefined && <span className="tabular-nums">HTTP {result.httpStatus}</span>}
      </div>
      {(hasNextCheck || hasQuota) && (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
          {hasQuota && (
            <span>{i18nService.t('serviceDiagnosticsAttempts')
              .replace('{used}', String(attempts)).replace('{limit}', String(dailyLimit))}</span>
          )}
          {hasNextCheck && (
            <span>{i18nService.t('serviceDiagnosticsNextCheck').replace('{time}', new Intl.DateTimeFormat(
              i18nService.getLanguage() === 'zh' ? 'zh-CN' : 'en-US',
              { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' },
            ).format(nextCheck))}</span>
          )}
        </div>
      )}
    </>
  );
}

function ServiceDiagnosticsDialog({
  checks, launcherRef, onRun, onClose,
}: {
  checks: Checks;
  launcherRef: RefObject<HTMLButtonElement>;
  onRun: (action: ServiceDiagnosticAction) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const bodyId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [copyStatus, setCopyStatus] = useState<'copied' | 'failed'>();
  useDialogFocusTrap(dialogRef, closeRef, titleId, true, true, launcherRef);

  const report = rows.flatMap(({ action }) => {
    const completed = checks[action]?.completed;
    return completed ? [JSON.stringify(diagnosticEvidence(action, completed))] : [];
  }).join('\n');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('failed');
    }
  };

  return (
    <Modal
      onClose={onClose}
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      className="w-full min-w-0 max-w-2xl overflow-hidden rounded-2xl border border-border bg-surface shadow-modal"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="flex max-h-[calc(100dvh-2rem)] flex-col outline-none"
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3 sm:px-5">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary-muted text-primary">
            <WrenchScrewdriverIcon className="size-5" aria-hidden="true" />
          </span>
          <h3 id={titleId} className="min-w-0 flex-1 text-base font-semibold text-foreground">
            {i18nService.t('serviceDiagnosticsTitle')}
          </h3>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={i18nService.t('close')}
            className="grid size-8 shrink-0 place-items-center rounded-lg text-secondary hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <XMarkIcon className="size-5" aria-hidden="true" />
          </button>
        </header>

        <div className="min-h-0 divide-y divide-border-subtle overflow-y-auto overscroll-contain px-4 sm:px-5">
          {rows.map(row => {
            const { action, Icon, title, description, runLabel } = row;
            const check = checks[action];
            const pending = check?.pending === true;
            const descriptionId = `${bodyId}-${action}`;
            const completed = check?.completed;
            return (
              <section key={action} className="flex items-start gap-3 py-4">
                <Icon className="mt-0.5 hidden size-5 shrink-0 text-secondary sm:block" aria-hidden="true" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-[1_1_13rem]">
                      <h4 className="text-sm font-medium text-foreground">{i18nService.t(title)}</h4>
                      <p id={descriptionId} className="mt-0.5 text-xs leading-5 text-secondary">
                        {i18nService.t(description)}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-disabled={pending}
                      aria-describedby={descriptionId}
                      className={`${action === ServiceDiagnosticAction.Activity ? reportButtonClass : secondaryButtonClass} aria-disabled:cursor-progress aria-disabled:opacity-60`}
                      onClick={() => {
                        if (pending) return;
                        setCopyStatus(undefined);
                        onRun(action);
                      }}
                    >
                      {pending && <ArrowPathIcon className="size-4 animate-spin" aria-hidden="true" />}
                      {i18nService.t(runLabel)}
                    </button>
                  </div>
                  <div role="status" className="text-xs leading-5 text-secondary">
                    <CheckResult row={row} check={check} />
                  </div>
                  {!pending && completed && (
                    <details className="text-xs text-secondary">
                      <summary tabIndex={0} className="w-fit rounded text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                        {i18nService.t('serviceDiagnosticsDetails')}
                      </summary>
                      <pre className="mt-1 whitespace-pre-wrap break-all rounded-md bg-surface-raised p-2 font-mono leading-5 select-text">
                        {JSON.stringify(diagnosticEvidence(action, completed), null, 2)}
                      </pre>
                    </details>
                  )}
                </div>
              </section>
            );
          })}
          {copyStatus === 'failed' && (
            <textarea
              readOnly
              rows={4}
              aria-label={i18nService.t('serviceDiagnosticsCopy')}
              className="my-3 w-full rounded-lg border border-border bg-surface-inset p-2 font-mono text-xs text-foreground"
              value={report}
              onFocus={event => event.currentTarget.select()}
            />
          )}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3 sm:px-5">
          <span role="status" className="mr-auto text-xs text-secondary">
            {copyStatus === 'copied' && i18nService.t('copied')}
            {copyStatus === 'failed' && i18nService.t('serviceDiagnosticsCopyFailed')}
          </span>
          <button type="button" disabled={!report} className={secondaryButtonClass} onClick={() => void copy()}>
            <ClipboardDocumentIcon className="size-4" aria-hidden="true" />
            {i18nService.t('serviceDiagnosticsCopy')}
          </button>
        </footer>
      </div>
    </Modal>
  );
}

export function ServiceDiagnosticsSetting() {
  const ownerDocument = useOwnerDocument();
  const launcherRef = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(new Set<ServiceDiagnosticAction>());
  const [open, setOpen] = useState(false);
  const [checks, setChecks] = useState<Checks>({});

  const run = async (action: ServiceDiagnosticAction) => {
    if (inFlight.current.has(action)) return;
    inFlight.current.add(action);
    setChecks(previous => ({ ...previous, [action]: { pending: true } }));
    let result: ServiceDiagnosticResult;
    try {
      result = await window.electron.serviceDiagnostics.run(action);
    } catch {
      result = {
        status: action === ServiceDiagnosticAction.Activity ? ServiceDiagnosticStatus.Unconfirmed : ServiceDiagnosticStatus.Failed,
        reason: 'bridge-unavailable',
      };
    }
    inFlight.current.delete(action);
    const completed = { result, checkedAt: Date.now() };
    setChecks(previous => ({ ...previous, [action]: { pending: false, completed } }));
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-5">
      <div>
        <h4 className="text-sm font-medium text-foreground">{i18nService.t('serviceDiagnosticsTitle')}</h4>
        <p className="mt-0.5 text-xs leading-5 text-secondary">{i18nService.t('serviceDiagnosticsDescription')}</p>
      </div>
      <button
        ref={launcherRef}
        type="button"
        aria-haspopup="dialog"
        className={secondaryButtonClass}
        onClick={() => setOpen(true)}
      >
        {i18nService.t('serviceDiagnosticsOpen')}
      </button>
      {open && createPortal(
        <ServiceDiagnosticsDialog checks={checks} launcherRef={launcherRef} onRun={action => void run(action)} onClose={() => setOpen(false)} />,
        ownerDocument.body,
      )}
    </div>
  );
}
