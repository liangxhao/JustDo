import {
  CheckCircleIcon,
  ChevronDownIcon,
  ClipboardDocumentIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { PluginOperationAction } from '@shared/plugins/pluginOperation';
import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '@/services/i18n';
import Modal from '@/shared/components/ui/Modal';
import { isDomHTMLElement, isDomNode, useOwnerDocument } from '@/shared/dom/ownerDocument';

import ExtensionFileLockActions from '../extensions/ExtensionFileLockActions';
import {
  pluginOperationFailurePresentation,
  pluginOperationHasPendingRecovery,
  pluginOperationNeedsConfirmation,
} from './pluginOperationPresentation';
import {
  isPluginOperationCompletedRefreshFailure,
  type PluginOperationFailure,
  type PluginOperationFailureItem,
  PluginOperationFailureState,
} from './pluginOperationService';
import { PluginOperationStatusContent } from './PluginOperationStatusSlot';

export type OperationResult = {
  type: 'success' | 'error';
  title: string;
  message?: string;
  persistent?: true;
};

const operationStageLabel = (operation: PluginOperationFailure) =>
  (operation.items?.length ?? 0) > 1
    ? i18nService.t(
        operation.items?.some(item => item.failedStage)
          ? 'pluginOperationFailureStagesInItems'
          : 'pluginOperationFailureStageUnavailable',
      )
    : operation.failedStage
      ? i18nService.t(`pluginOperationStageLabel.${operation.failedStage}`)
      : operation.items?.some(item => item.failedStage)
        ? i18nService.t('pluginOperationFailureStagesInItems')
        : i18nService.t('pluginOperationFailureStageUnavailable');

const operationItemNextStep = (
  action: PluginOperationAction,
  item: PluginOperationFailureItem,
  runtimeRecovered?: true,
) => {
  if (item.type === 'success' || runtimeRecovered) return;
  return pluginOperationFailurePresentation({
    action,
    state:
      item.mutationCompleted && item.runtimeRecoveryPending
        ? PluginOperationFailureState.REFRESH_FAILED
        : item.installationCommitted
          ? PluginOperationFailureState.COMMITTED
          : PluginOperationFailureState.FAILED,
    failedStage: item.failedStage,
    operationUnconfirmed: item.operationUnconfirmed,
    installSourceInUse: item.installSourceInUse,
    mutationCompleted: item.mutationCompleted,
    runtimeRecoveryPending: item.runtimeRecoveryPending,
  }).nextStep;
};

const operationItemStageDescription = (item: PluginOperationFailureItem, runtimeRecovered?: true) =>
  i18nService.t(
    runtimeRecovered || item.operationUnconfirmed || item.installSourceInUse
      ? 'pluginOperationFailureLastStage'
      : item.mutationCompleted && item.runtimeRecoveryPending
        ? 'pluginOperationPendingStage'
        : 'pluginOperationFailureStage',
  );

const operationDuration = (operation: PluginOperationFailure) =>
  i18nService
    .t('pluginOperationElapsed')
    .replace('{seconds}', String(Math.max(0, Math.floor(operation.elapsedMs / 1000))));

const operationReason = (operation: PluginOperationFailure) => {
  const message = operation.message.trim();
  if (message) return `${message.slice(0, 480)}${message.length > 480 ? '…' : ''}`;
  return i18nService.t(
    pluginOperationNeedsConfirmation(operation)
      ? 'pluginOperationCompletionResponseMissing'
      : 'pluginOperationFailureReasonUnavailable',
  );
};

const operationStageDescription = (operation: PluginOperationFailure, runtimeRecovered?: true) =>
  i18nService.t(
    runtimeRecovered || pluginOperationNeedsConfirmation(operation)
      ? 'pluginOperationFailureLastStage'
      : pluginOperationHasPendingRecovery(operation)
        ? 'pluginOperationPendingStage'
        : 'pluginOperationFailureStage',
  );

const operationItemReceipts = (item: PluginOperationFailureItem) => [
  ...(item.installationCommitted ? [i18nService.t('pluginOperationFailureItemCommitted')] : []),
  ...(!item.message.trim() && (item.operationUnconfirmed || item.installSourceInUse)
    ? [i18nService.t('pluginOperationCompletionResponseMissing')]
    : []),
];

const OperationFailureItems: React.FC<{
  operation: PluginOperationFailure;
  runtimeRecovered?: true;
}> = ({ operation, runtimeRecovered }) => {
  const { extensionFileLock, items } = operation;
  return (
    <>
      {extensionFileLock && !items?.some(item => item.extensionFileLock === extensionFileLock) && (
        <ExtensionFileLockActions offer={extensionFileLock} />
      )}
      {items?.map((item, index) => {
        const nextStep = operationItemNextStep(operation.action, item, runtimeRecovered);
        return (
          <div
            key={`${item.label}:${index}`}
            className="space-y-1 break-words border-t border-border pt-2 text-xs leading-5 [overflow-wrap:anywhere]"
          >
            <p className="font-medium text-foreground">{item.label}</p>
            {item.failedStage && (
              <p className="text-secondary">
                {operationItemStageDescription(item, runtimeRecovered)} ·{' '}
                {i18nService.t(`pluginOperationStageLabel.${item.failedStage}`)}
              </p>
            )}
            {operationItemReceipts(item).map(receipt => (
              <p key={receipt} className="text-amber-700 dark:text-amber-300">{receipt}</p>
            ))}
            {item.message && <p className="whitespace-pre-wrap text-secondary">{item.message}</p>}
            {item.extensionFileLock && <ExtensionFileLockActions offer={item.extensionFileLock} />}
            {nextStep && <p className="text-secondary">{nextStep}</p>}
          </div>
        );
      })}
    </>
  );
};

const OperationReportDetails: React.FC<{
  operation: PluginOperationFailure;
  visibleReason?: string;
  runtimeRecovered?: true;
  includeItems?: true;
}> = ({ operation, visibleReason, runtimeRecovered, includeItems }) => {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyGeneration = useRef(0);
  const errorDetails = [
    ...new Set([operation.message, operation.details?.trim()].filter(Boolean)),
  ].join('\n\n');
  const { title, nextStep } = pluginOperationFailurePresentation(operation);

  useEffect(() => {
    copyGeneration.current += 1;
    setCopyState('idle');
    return () => {
      copyGeneration.current += 1;
    };
  }, [operation.requestId]);

  const copyDetails = async () => {
    const generation = ++copyGeneration.current;
    const actionLabel = i18nService.t(`pluginOperationLabel.${operation.action}`);
    const text = [
      title,
      operation.label,
      title !== actionLabel && actionLabel,
      `${operationStageDescription(operation, runtimeRecovered)}: ${operationStageLabel(operation)}`,
      operationDuration(operation),
      errorDetails,
      !runtimeRecovered && nextStep,
      ...(operation.items ?? []).flatMap(item => [
        item.label,
        item.failedStage
          ? `${operationItemStageDescription(item, runtimeRecovered)}: ${i18nService.t(`pluginOperationStageLabel.${item.failedStage}`)}`
          : '',
        ...operationItemReceipts(item),
        item.message,
        operationItemNextStep(operation.action, item, runtimeRecovered),
      ]),
      `${i18nService.t('pluginOperationFailureReference')}: ${operation.requestId}`,
    ].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      if (generation === copyGeneration.current) setCopyState('copied');
    } catch {
      if (generation === copyGeneration.current) setCopyState('failed');
    }
  };

  return (
    <details className="group border-t border-border pt-3">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg text-xs font-medium text-secondary outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
        {i18nService.t(
          pluginOperationHasPendingRecovery(operation)
            ? 'pluginOperationReportDetails'
            : 'pluginOperationFailureDetails',
        )}
        <ChevronDownIcon
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="mt-3 space-y-3">
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 text-xs">
          <div className="min-w-0">
            <dt className="text-secondary">
              {operationStageDescription(operation, runtimeRecovered)}
            </dt>
            <dd className="mt-1 break-words font-medium text-foreground">
              {operationStageLabel(operation)}
            </dd>
          </div>
          <div>
            <dt className="text-secondary">{i18nService.t('pluginOperationFailureDuration')}</dt>
            <dd className="mt-1 tabular-nums text-foreground">{operationDuration(operation)}</dd>
          </div>
        </dl>
        {errorDetails && errorDetails !== visibleReason && (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface-raised px-3 py-2 font-mono text-[11px] leading-5 text-secondary [overflow-wrap:anywhere]">
            {errorDetails}
          </pre>
        )}
        {includeItems && (operation.items?.length || operation.extensionFileLock) ? (
          <div className="max-h-48 space-y-3 overflow-y-auto">
            <OperationFailureItems operation={operation} runtimeRecovered={runtimeRecovered} />
          </div>
        ) : null}
        <p className="break-all text-[11px] text-secondary">
          {i18nService.t('pluginOperationFailureReference')}: {operation.requestId}
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <button
            type="button"
            onClick={() => void copyDetails()}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-secondary transition-colors hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <ClipboardDocumentIcon className="h-4 w-4" aria-hidden="true" />
            {i18nService.t(
              pluginOperationHasPendingRecovery(operation)
                ? 'pluginOperationReportCopy'
                : 'pluginOperationFailureCopy',
            )}
          </button>
          <span role="status" className="text-xs text-secondary">
            {copyState === 'copied'
              ? i18nService.t('pluginOperationFailureCopied')
              : copyState === 'failed'
                ? i18nService.t('pluginOperationFailureCopyFailed')
                : ''}
          </span>
        </div>
      </div>
    </details>
  );
};

const OperationFailureContent: React.FC<{ operation: PluginOperationFailure }> = ({
  operation,
}) => {
  const reason = operationReason(operation);
  const { nextStep } = pluginOperationFailurePresentation(operation);
  return (
    <div className="space-y-3">
      <p className="break-words text-sm font-medium text-secondary [overflow-wrap:anywhere]">
        {operation.label}
      </p>
      <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-sm leading-6 text-foreground [overflow-wrap:anywhere]">
        {reason}
      </p>
      {nextStep && (
        <div className="text-xs leading-5 text-secondary">
          <h3 className="sr-only">{i18nService.t('pluginOperationFailureNextStep')}</h3>
          <p>{nextStep}</p>
        </div>
      )}
      <OperationReportDetails operation={operation} visibleReason={reason} />
    </div>
  );
};

export const OperationResultNotice: React.FC<{
  result: OperationResult;
  onClose: () => void;
  operation?: PluginOperationFailure;
  runtimeRecovered?: true;
  showRecoveryWait?: boolean;
}> = ({ result, onClose, operation, runtimeRecovered, showRecoveryWait = true }) => {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const isWarning = result.type === 'error';
  const NoticeIcon = isWarning ? ExclamationTriangleIcon : CheckCircleIcon;
  const recoveryPending =
    operation && pluginOperationHasPendingRecovery(operation) && !runtimeRecovered;
  const reason =
    operation &&
    !recoveryPending &&
    !runtimeRecovered &&
    !operation.removalConfirmed &&
    !isPluginOperationCompletedRefreshFailure(operation)
      ? operationReason(operation)
      : result.message;
  const nextStep = operation && !runtimeRecovered
    ? pluginOperationFailurePresentation(operation).nextStep
    : undefined;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (
      (operation && (!runtimeRecovered || operation.details?.trim())) ||
      result.persistent ||
      isWarning ||
      paused
    )
      return;
    const timer = window.setTimeout(() => onCloseRef.current(), 3000);
    return () => window.clearTimeout(timer);
  }, [operation, runtimeRecovered, paused, result.title, result.message, result.persistent, isWarning]);

  return (
    <PluginOperationStatusContent>
      <div
        className="rounded-xl border border-border bg-surface px-4 py-3 shadow-lg animate-fade-in-up"
        role="group"
        aria-label={result.title}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocusCapture={() => setFocused(true)}
        onBlurCapture={event => {
          if (!isDomNode(event.relatedTarget) || !event.currentTarget.contains(event.relatedTarget))
            setFocused(false);
        }}
      >
        <div className="flex items-start gap-2.5">
          <NoticeIcon
            aria-hidden="true"
            className={`mt-0.5 h-5 w-5 shrink-0 ${
              isWarning ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-600 dark:text-emerald-400'
            }`}
          />
          <div className="min-w-0 flex-1" role="status" aria-live="polite">
            <p className="break-words text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
              {result.title}
            </p>
            {operation && (
              <p className="mt-0.5 break-words text-xs text-secondary [overflow-wrap:anywhere]">
                {operation.label}
              </p>
            )}
            {reason && (
              <p className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-5 text-secondary [overflow-wrap:anywhere]">
                {reason}
              </p>
            )}
            {recoveryPending && showRecoveryWait && (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300">
                <ClockIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                {i18nService.t('pluginOperationRecoveryPending')}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={i18nService.t('pluginOperationNoticeDismiss')}
            className="-mr-1 -mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <XMarkIcon aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        {operation && (
          <div className="mt-3 space-y-3">
            {nextStep && (
              <div className="text-xs leading-5 text-secondary">
                <h3 className="sr-only">{i18nService.t('pluginOperationFailureNextStep')}</h3>
                <p>{nextStep}</p>
              </div>
            )}
            {runtimeRecovered && operation.details?.trim() && (
              <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-5 text-amber-700 dark:text-amber-300 [overflow-wrap:anywhere]">
                {operation.details}
              </p>
            )}
            <OperationReportDetails
              operation={operation}
              visibleReason={reason}
              runtimeRecovered={runtimeRecovered}
              includeItems
            />
          </div>
        )}
      </div>
    </PluginOperationStatusContent>
  );
};

const ExtensionFileLockModal: React.FC<{
  operation: PluginOperationFailure;
  onClose: () => void;
}> = ({ operation, onClose }) => {
  const ownerDocument = useOwnerDocument();
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const { title, nextStep } = pluginOperationFailurePresentation(operation);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousFocus = isDomHTMLElement(ownerDocument.activeElement)
      ? ownerDocument.activeElement
      : null;
    dialogRef.current?.querySelector<HTMLElement>('[data-primary-action]')?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      // The result sits over editable dialogs; only this top layer owns their keys.
      event.stopImmediatePropagation();
      const focusable = [
        ...dialogRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])',
        ),
      ].filter(element => {
        if (element.hasAttribute('disabled')) return false;
        const closedDetails = element.closest('details:not([open])');
        return !closedDetails || closedDetails.querySelector('summary')?.contains(element);
      });
      if (focusable.length === 0) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (
        event.shiftKey &&
        (ownerDocument.activeElement === first ||
          !dialogRef.current.contains(ownerDocument.activeElement))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (ownerDocument.activeElement === last ||
          !dialogRef.current.contains(ownerDocument.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    const keyTarget = ownerDocument.defaultView ?? ownerDocument;
    keyTarget.addEventListener('keydown', handleKeyDown as EventListener, true);
    return () => {
      keyTarget.removeEventListener('keydown', handleKeyDown as EventListener, true);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [ownerDocument]);

  return createPortal(
    <Modal
      onClose={onClose}
      closeOnBackdrop={false}
      overlayClassName="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 backdrop-blur-[2px]"
      className="mx-4 w-full max-w-md overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl animate-fade-in-up"
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
      >
        <div className="flex items-start gap-3 px-5 pb-3 pt-5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-500/10">
            <ExclamationTriangleIcon aria-hidden="true" className="h-5 w-5 text-amber-500" />
          </div>
          <div
            id={titleId}
            className="min-w-0 flex-1 pt-1 text-base font-semibold leading-6 text-foreground"
          >
            {title}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
            aria-label={i18nService.t('close')}
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>

        <p id={descriptionId} className="sr-only">
          {operation.label}. {nextStep}
        </p>

        <div className="max-h-[60vh] space-y-3 overflow-y-auto px-5 pb-4">
          <OperationFailureContent operation={operation} />
          <OperationFailureItems operation={operation} />
        </div>

        <div className="flex justify-end px-5 pb-5">
          <button
            type="button"
            onClick={onClose}
            data-primary-action
            className="min-w-20 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-all hover:brightness-105 active:scale-[0.98]"
          >
            {i18nService.t('pluginOperationFailureDismiss')}
          </button>
        </div>
      </div>
    </Modal>,
    ownerDocument.body,
  );
};

export default ExtensionFileLockModal;
