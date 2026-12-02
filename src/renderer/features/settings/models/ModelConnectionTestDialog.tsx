import {
  ArrowPathIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClipboardDocumentIcon,
  XCircleIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { type KeyboardEvent, type RefObject, useId, useLayoutEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import Modal from '@/shared/components/ui/Modal';
import { useDialogFocusTrap } from '@/shared/hooks/useDialogFocusTrap';

import { MODEL_CONNECTION_TEST_TIMEOUT_MS } from './modelConnectionTest';
import type { ModelConnectionTestResult, ProviderConnectionTestResult } from './providerSettingsConfig';

export type ModelConnectionTestDialogResult = Pick<
  ProviderConnectionTestResult,
  'message' | 'providerName' | 'baseUrl' | 'requestUrl' | 'modelLabel' | 'modelId' | 'log' | 'modelResults'
>;

export interface ModelConnectionTestDialogHost {
  containerRef: RefObject<HTMLElement | null>;
  visible: boolean;
  blocked: boolean;
}

interface ModelConnectionTestDialogProps {
  result: ModelConnectionTestDialogResult;
  active: boolean;
  launcherRef: RefObject<HTMLElement | null>;
  streaming?: {
    tested: boolean;
    selected: boolean;
    onChange: (stream: boolean) => void;
  };
  canRetest: boolean;
  onRetest: () => void;
  onClose: () => void;
}

type ConnectionTestFailure = Pick<Extract<ModelConnectionTestResult, { status: 'failed' }>, 'detail' | 'httpStatus' | 'log'> &
  Partial<Pick<ModelConnectionTestResult, 'modelLabel' | 'modelId'>>;

const closeButtonClass = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-surface-raised hover:text-foreground';
const detailButtonClass = 'flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs text-secondary hover:bg-surface-raised hover:text-foreground';

function ConnectionTestErrorDialog({
  failure,
  requestUrl,
  parameters,
  active,
  dialogRef,
  closeRef,
  onClose,
  onKeyDown,
}: {
  failure: ConnectionTestFailure;
  requestUrl?: string;
  parameters: string;
  active: boolean;
  dialogRef: RefObject<HTMLDivElement>;
  closeRef: RefObject<HTMLButtonElement>;
  onClose: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const headingId = useId();
  const logId = useId();
  const [showLog, setShowLog] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState('');
  const { detail, httpStatus, log, modelLabel, modelId } = failure;

  const copyLog = async () => {
    try {
      await navigator.clipboard.writeText(log);
      setCopyFeedback(i18nService.t('copied'));
    } catch {
      setShowLog(true);
      setCopyFeedback(i18nService.t('connectionTestCopyLogFailed'));
    }
  };

  return (
    <Modal
      onClose={onClose}
      closeOnBackdrop={active}
      overlayClassName="absolute inset-0 z-40 flex items-center justify-center rounded-2xl bg-black/25 p-4"
      className="flex max-h-full w-full min-w-0 max-w-sm flex-col overflow-hidden rounded-xl border border-border bg-background shadow-modal"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal={active || undefined}
        aria-hidden={!active || undefined}
        aria-labelledby={headingId}
        {...(!active ? { inert: '' } : {})}
        className="flex min-h-0 flex-col"
        onKeyDown={onKeyDown}
      >
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <h4 id={headingId} className="text-sm font-semibold text-foreground">
            {i18nService.t('connectionTestErrorDetails')}
          </h4>
          <div className="ml-auto flex items-center gap-1.5">
            <button type="button" onClick={() => void copyLog()} className="flex h-8 items-center gap-1.5 rounded-lg border border-border px-2 text-xs text-foreground hover:bg-surface-raised">
              <ClipboardDocumentIcon className="h-4 w-4" aria-hidden="true" />
              {i18nService.t('connectionTestCopyLog')}
            </button>
            <button ref={closeRef} type="button" onClick={onClose} aria-label={i18nService.t('close')} className={closeButtonClass}>
              <XMarkIcon className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>
        <div tabIndex={0} className="min-h-0 overflow-y-auto px-4 py-3 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
          {(modelLabel || modelId) && (
            <p className="break-words font-semibold text-foreground">
              {modelLabel || modelId}
              {modelLabel && modelId && modelLabel !== modelId && <span className="ml-2 font-normal text-secondary">{modelId}</span>}
            </p>
          )}
          <p className="mt-1 whitespace-pre-wrap break-words text-red-600 dark:text-red-300">{detail}</p>
          <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-t border-border pt-2.5">
            {httpStatus !== undefined && (
              <>
                <dt className="text-secondary">{i18nService.t('testStatus')}</dt>
                <dd className="tabular-nums text-foreground">{httpStatus}</dd>
              </>
            )}
            <dt className="text-secondary">{i18nService.t('connectionTestRequestParameters')}</dt>
            <dd className="break-words text-foreground">{parameters}</dd>
            {requestUrl && (
              <>
                <dt className="text-secondary">{i18nService.t('testRequestUrl')}</dt>
                <dd className="break-all text-foreground">{requestUrl}</dd>
              </>
            )}
          </dl>
          <div className="mt-2.5">
            <button type="button" className={detailButtonClass} aria-expanded={showLog}
              aria-controls={showLog ? logId : undefined} onClick={() => setShowLog(value => !value)}>
              {i18nService.t(showLog ? 'connectionTestHideLog' : 'connectionTestShowLog')}
              <ChevronRightIcon className={`h-3 w-3 ${showLog ? 'rotate-90' : ''}`} aria-hidden="true" />
            </button>
            {showLog && (
              <pre id={logId} tabIndex={0} className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-surface px-2.5 py-2 text-[11px] leading-5 text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
                {log}
              </pre>
            )}
          </div>
          {copyFeedback && <p role="status" className="mt-2 text-secondary">{copyFeedback}</p>}
        </div>
      </div>
    </Modal>
  );
}

export default function ModelConnectionTestDialog({
  result,
  active,
  launcherRef,
  streaming,
  canRetest,
  onRetest,
  onClose,
}: ModelConnectionTestDialogProps) {
  const headingId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const detailLauncherRef = useRef<HTMLButtonElement | null>(null);
  const [failure, setFailure] = useState<ConnectionTestFailure | null>(null);
  const resultsActive = active && failure === null;
  const rows = result.modelResults ?? [];
  const summaryLog = result.log;
  const passedCount = rows.filter(row => row.status === 'success').length;
  const failedCount = rows.filter(row => row.status === 'failed').length;
  const timeout = `timeout=${MODEL_CONNECTION_TEST_TIMEOUT_MS / 1000}s`;
  const parameters = streaming ? `stream=${String(streaming.tested)} · ${timeout}` : timeout;

  useDialogFocusTrap(dialogRef, closeRef, headingId, true, active, launcherRef);
  useLayoutEffect(() => {
    if (!active || !detailLauncherRef.current) return;
    if (failure) {
      closeRef.current?.focus();
    } else {
      const trigger = detailLauncherRef.current;
      detailLauncherRef.current = null;
      (trigger.isConnected ? trigger : closeRef.current)?.focus();
    }
  }, [active, failure]);

  const openDetails = (failureDetails: ConnectionTestFailure, trigger: HTMLButtonElement) => {
    detailLauncherRef.current = trigger;
    setFailure(failureDetails);
  };
  const closeDetails = () => setFailure(null);
  const handleEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!active || event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    if (failure) closeDetails();
    else onClose();
  };

  return (
    <>
      <Modal onClose={onClose} closeOnBackdrop={resultsActive}
        overlayClassName="absolute inset-0 z-30 flex items-center justify-center rounded-2xl bg-black/35 p-4"
        className="flex max-h-full w-full min-w-0 max-w-lg flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-modal">
        <div ref={failure ? undefined : dialogRef} role="dialog" aria-modal={resultsActive || undefined}
          aria-hidden={!resultsActive || undefined} aria-labelledby={headingId}
          {...(!resultsActive ? { inert: '' } : {})} className="flex min-h-0 flex-col" onKeyDown={handleEscape}>
          <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-4 py-3">
            <h4 id={headingId} className="text-sm font-semibold text-foreground">
              {i18nService.t('connectionTestResult')}
            </h4>
            <div className="ml-auto flex items-center gap-1.5">
              {streaming && (
                <div className="relative flex shrink-0 items-center">
                  <select aria-label={i18nService.t('connectionTestMode')} value={String(streaming.selected)}
                    onChange={event => streaming.onChange(event.target.value === 'true')}
                    className="peer h-[26px] cursor-pointer appearance-none rounded-md border border-border bg-surface pl-2 pr-5 text-[11px] font-medium text-foreground transition-colors hover:border-primary/30 hover:bg-surface-raised focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
                    <option value="false">{i18nService.t('connectionTestNonStreaming')}</option>
                    <option value="true">{i18nService.t('connectionTestStreaming')}</option>
                  </select>
                  <ChevronDownIcon aria-hidden="true"
                    className="pointer-events-none absolute right-1.5 h-2.5 w-2.5 text-secondary transition-colors peer-hover:text-foreground peer-focus-visible:text-primary" />
                </div>
              )}
              <button type="button" disabled={!canRetest} onClick={onRetest}
                className="inline-flex h-[26px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-primary/20 bg-primary-muted px-2 text-[11px] font-medium text-foreground transition-colors enabled:hover:border-primary/30 enabled:hover:bg-primary/15 enabled:active:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-50">
                <ArrowPathIcon className="h-3 w-3 shrink-0 text-primary" aria-hidden="true" />
                {i18nService.t('connectionTestRetest')}
              </button>
              <button ref={failure ? undefined : closeRef} type="button" onClick={onClose}
                aria-label={i18nService.t('close')} className={closeButtonClass}>
                <XMarkIcon className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </header>

          <div tabIndex={0} className="min-h-0 overflow-y-auto px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
            <div className="flex min-w-0 items-baseline gap-2 text-xs">
              <span title={result.providerName}
                className={`min-w-0 truncate font-semibold text-foreground ${result.baseUrl ? 'max-w-[45%] shrink-0' : ''}`}>
                {result.providerName}
              </span>
              {result.baseUrl && <span title={result.baseUrl} className="min-w-0 truncate text-secondary">{result.baseUrl}</span>}
            </div>
            <div role="status" className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums">
              <p className={summaryLog ? 'min-w-0 flex-1 truncate text-red-600 dark:text-red-300' : 'min-w-0 break-words text-foreground'}>
                {result.message}
              </p>
              {passedCount + failedCount > 0 && (
                <>
                  <span className="whitespace-nowrap text-green-700 dark:text-green-300">
                    {i18nService.t('connectionTestPassedCount').replace('{count}', String(passedCount))}
                  </span>
                  <span className="whitespace-nowrap text-red-600 dark:text-red-300">
                    {i18nService.t('connectionTestFailedCount').replace('{count}', String(failedCount))}
                  </span>
                </>
              )}
              <span className="ml-auto shrink-0 whitespace-nowrap font-mono text-[11px] text-secondary">{parameters}</span>
              {summaryLog && (
                <button type="button" className={detailButtonClass} onClick={event => openDetails({
                  modelLabel: result.modelLabel, modelId: result.modelId, detail: result.message, log: summaryLog,
                }, event.currentTarget)}>
                  {i18nService.t('connectionTestDetails')}
                  <ChevronRightIcon className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>

            {rows.length > 0 && (
              <ul className="mt-2 divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
                {rows.map(row => {
                  const { status } = row;
                  const failed = row.status === 'failed';
                  const modelName = row.modelLabel === row.modelId ? row.modelLabel : `${row.modelLabel} (${row.modelId})`;
                  return (
                    <li key={row.modelId} className="flex min-h-10 items-center gap-2.5 px-3 py-2">
                      {status === 'testing' ? <ArrowPathIcon className="h-4 w-4 shrink-0 animate-spin text-secondary" aria-hidden="true" />
                        : status === 'success' ? <CheckCircleIcon className="h-4 w-4 shrink-0 text-green-600 dark:text-green-300" aria-hidden="true" />
                          : failed ? <XCircleIcon className="h-4 w-4 shrink-0 text-red-600 dark:text-red-300" aria-hidden="true" />
                            : <span className="h-4 w-4 shrink-0 rounded-full border border-border" aria-hidden="true" />}
                      <div className="min-w-0 flex-1 text-xs leading-5">
                        <p className="truncate" title={modelName}>
                          <span className="font-medium text-foreground">{row.modelLabel}</span>
                          {row.modelId !== row.modelLabel && <span className="ml-2 text-[11px] text-secondary">{row.modelId}</span>}
                        </p>
                        {failed && (
                          <p className="truncate text-[11px] leading-4 text-secondary">
                            {row.httpStatus !== undefined && row.httpStatus >= 300 && (
                              <><span className="tabular-nums text-red-600 dark:text-red-300">HTTP {row.httpStatus}</span>{' · '}</>
                            )}
                            <span>{row.detail}</span>
                          </p>
                        )}
                      </div>
                      {failed ? (
                        <button type="button" className={detailButtonClass}
                          aria-label={i18nService.t('connectionTestModelErrorDetails').replace('{model}', modelName)}
                          onClick={event => openDetails(row, event.currentTarget)}>
                          {i18nService.t('connectionTestDetails')}
                          <ChevronRightIcon className="h-3 w-3" aria-hidden="true" />
                        </button>
                      ) : (
                        <span className={`shrink-0 whitespace-nowrap text-xs ${status === 'success' ? 'text-green-700 dark:text-green-300' : 'text-secondary'}`}>
                          {i18nService.t(status === 'success' ? 'connectionSuccess'
                            : status === 'testing' ? 'connectionTestRunning' : 'connectionTestPending')}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </Modal>
      {failure && (
        <ConnectionTestErrorDialog
          failure={failure} requestUrl={result.requestUrl} parameters={parameters} active={active}
          dialogRef={dialogRef} closeRef={closeRef} onClose={closeDetails} onKeyDown={handleEscape}
        />
      )}
    </>
  );
}
