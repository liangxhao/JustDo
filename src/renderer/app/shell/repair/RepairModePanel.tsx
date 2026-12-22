import './repairMode.css';

import {
  AdjustmentsHorizontalIcon,
  ArrowPathIcon,
  ArrowRightIcon,
  CheckCircleIcon,
  CheckIcon,
  CircleStackIcon,
  ClipboardDocumentIcon,
  CommandLineIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  ShieldCheckIcon,
  WrenchScrewdriverIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  type MaintenanceRepairModeApi,
  RepairFindingCode,
  RepairMode,
  type RepairModeApi,
  RepairPhase,
  RepairScanStep,
  type RepairStatus,
} from '@shared/app/repairMode';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';

import { repairModeTranslations } from '@/services/i18n/repairModeTranslations';

import { isRepairWorking, useRepairMode } from './useRepairMode';

type Copy = typeof repairModeTranslations.en;
type CopyKey = keyof Copy;

type Props = { language: RepairStatus['language'] } & (
  | {
      mode: typeof RepairMode.Application;
      api: RepairModeApi;
      onClose: () => void;
      renderGatewayConfigRecovery: (onHandoffChange: (pending: boolean) => void) => ReactNode;
    }
  | { mode: typeof RepairMode.Maintenance; api: MaintenanceRepairModeApi }
);

const AUTO_REOPEN_DELAY_MS = 7_000;
const scanSteps = [
  { id: RepairScanStep.Configuration, label: 'repairModeConfiguration', Icon: AdjustmentsHorizontalIcon },
  { id: RepairScanStep.ProductDatabase, label: 'repairModeProductDatabase', Icon: CircleStackIcon },
  { id: RepairScanStep.Runtime, label: 'repairModeRuntime', Icon: CommandLineIcon },
] as const;

const phaseText = {
  [RepairPhase.Idle]: ['repairModePreparing'],
  [RepairPhase.Scanning]: ['repairModeScanning'],
  [RepairPhase.Findings]: ['repairModeFindings', 'repairModeFindingsDescription'],
  [RepairPhase.WaitingForExit]: ['repairModeWaitingForExit', 'repairModeWaitingForExitDescription'],
  [RepairPhase.BackingUp]: ['repairModeBackingUp', 'repairModeBackingUpDescription'],
  [RepairPhase.Repairing]: ['repairModeRepairing', 'repairModeRepairingDescription'],
  [RepairPhase.Rechecking]: ['repairModeRechecking', 'repairModeRecheckingDescription'],
  [RepairPhase.Complete]: ['repairModeComplete', 'repairModeCompleteDescription'],
  [RepairPhase.Failed]: ['repairModeFailed', 'repairModeFailedDescription'],
  [RepairPhase.Blocked]: ['repairModeBlocked', 'repairModeBlockedDescription'],
} satisfies Record<RepairPhase, readonly [CopyKey, CopyKey?]>;

const progressIcons: Partial<Record<RepairPhase, typeof ShieldCheckIcon>> = {
  [RepairPhase.WaitingForExit]: ArrowPathIcon,
  [RepairPhase.BackingUp]: ShieldCheckIcon,
  [RepairPhase.Repairing]: WrenchScrewdriverIcon,
};

function ScanProgress({ step, copy }: { step?: RepairScanStep; copy: Copy }) {
  const activeIndex = scanSteps.findIndex(item => item.id === step);
  return (
    <ol className="repair-scan-steps">
      {scanSteps.map(({ id, label, Icon }, index) => {
        const completed = activeIndex > index;
        const current = activeIndex === index;
        const StepIcon = completed ? CheckIcon : Icon;
        return (
          <li
            key={id}
            data-complete={completed}
            aria-current={current ? 'step' : undefined}
          >
            <StepIcon aria-hidden="true" />
            <span>{copy[label]}</span>
          </li>
        );
      })}
    </ol>
  );
}

export default function RepairModePanel(props: Props) {
  const { api, mode } = props;
  const maintenance = mode === RepairMode.Maintenance;
  const openApplication = props.mode === RepairMode.Maintenance ? props.api.startApplication : undefined;
  const getStatus = props.mode === RepairMode.Maintenance ? props.api.getStatus : undefined;
  const [postponed, setPostponed] = useState(false);
  const [configHandoff, setConfigHandoff] = useState(false);
  const { status, pending, notice, unavailable, run } = useRepairMode(api, getStatus);
  const language = (maintenance ? status?.language : undefined) ?? props.language;
  const copy = repairModeTranslations[language];
  const phase = status?.phase ?? RepairPhase.Idle;
  const findings = status?.findings ?? [];
  const repaired = status?.repaired ?? [];
  const working = isRepairWorking(phase);
  const scanning = phase === RepairPhase.Scanning || pending === 'scan';
  const complete = phase === RepairPhase.Complete;
  const clean = Boolean(status) && phase === RepairPhase.Findings && findings.length === 0;
  const localChecksPassed = complete && repaired.length > 0 && findings.length === 0;
  const home = maintenance && phase === RepairPhase.Idle && status?.canStartApplication === true;
  const restartIsPrimary = home || localChecksPassed || clean;
  const planId = phase === RepairPhase.Findings && !unavailable ? status?.planId : undefined;
  const inProgress =
    !unavailable && (scanning || working || pending === 'apply' || (phase === RepairPhase.Idle && !home));
  const showResults = !unavailable && !inProgress && !home;
  const canOpen = maintenance && !inProgress && !unavailable && status?.canStartApplication === true;
  const showGatewayConfigRecovery = !maintenance && showResults &&
    status?.canRecoverGatewayConfig === true && findings.some(({ code }) =>
      code === RepairFindingCode.ConfigInvalid ||
      code === RepairFindingCode.ConfigUnreadable ||
      code === RepairFindingCode.GatewayFailed,
    );
  const autoOpen = canOpen && localChecksPassed && !postponed;
  const relaunching = pending === 'restart' || notice === 'repairModeRestarting';
  const warning = !unavailable && (phase === RepairPhase.Blocked || phase === RepairPhase.Failed);
  const activeScanStep = scanSteps.find(({ id }) => id === status?.step);
  const reportIsPrimary = !showGatewayConfigRecovery && !planId &&
    !restartIsPrimary && (warning || findings.length > 0);
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const start = useCallback(() => {
    if (!openApplication) return;
    setPostponed(true);
    void run('restart', openApplication);
  }, [openApplication, run]);

  useEffect(() => {
    if (!autoOpen || pending) return;
    const timer = window.setTimeout(start, AUTO_REOPEN_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [autoOpen, pending, start]);

  useEffect(() => {
    if (maintenance) document.documentElement.lang = language;
  }, [maintenance, language]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const previous = document.activeElement;
    element.showModal?.();
    return () => {
      element.close?.();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  const [titleKey, descriptionKey]: readonly [CopyKey, CopyKey?] = unavailable
    ? ['repairModeConnectFailed', 'repairModeConnectFailedDescription']
    : pending === 'scan' && !isRepairWorking(phase) && phase !== RepairPhase.Scanning
      ? phaseText[RepairPhase.Idle]
      : pending === 'apply' && phase === RepairPhase.Findings
        ? ['repairModePreparingRepair']
        : home
          ? ['repairModeHomeTitle', 'repairModeHomeDescription']
          : clean
            ? ['repairModeNoFindings', maintenance ? 'repairModeOfflineScanScope' : 'repairModeScanScope']
            : complete && findings.length
              ? ['repairModePartial', 'repairModePartialDescription']
              : phaseText[phase];
  const tone = warning || unavailable || (showResults && findings.length)
    ? 'attention'
    : showResults && (complete || clean) ? 'success' : 'active';
  const description = descriptionKey === 'repairModeFindingsDescription'
    ? planId
      ? copy.repairModeFindingsDescription
        .replace('{total}', String(findings.length))
        .replace('{automatic}', String(findings.filter(finding => finding.automatic).length))
      : copy.repairModeReportAvailable
    : descriptionKey && copy[descriptionKey];
  const StatusIcon = tone === 'attention' ? ExclamationTriangleIcon
    : tone === 'success' ? CheckCircleIcon : progressIcons[phase] ?? MagnifyingGlassIcon;
  const actionsDisabled = Boolean(pending) || relaunching || configHandoff;
  const closable = !working && pending !== 'apply' && !relaunching && !configHandoff;
  const openButton = canOpen && (
    <button
      type="button"
      className={restartIsPrimary ? 'repair-button repair-button-primary' : 'repair-button'}
      disabled={actionsDisabled}
      onClick={start}
    >
      {copy[restartIsPrimary ? 'repairModeRestart' : 'repairModeRestartWithFindings']}
      <ArrowRightIcon aria-hidden="true" />
    </button>
  );

  const panel = (
    <section className="repair-panel" aria-labelledby={titleId} data-mode={mode}>
      <header className="repair-panel-header">
        <span className="repair-panel-mark" aria-hidden="true"><ShieldCheckIcon /></span>
        <h1 id={titleId}>{copy[maintenance ? 'repairModeMaintenanceTitle' : 'repairModeTitle']}</h1>
        {props.mode === RepairMode.Application && (
          <button
            type="button"
            className="repair-close"
            aria-label={copy.repairModeClose}
            disabled={!closable}
            onClick={props.onClose}
          >
            <XMarkIcon aria-hidden="true" />
          </button>
        )}
      </header>

      <div className="repair-panel-body">
        <div className="repair-overview" data-tone={tone} role="status" aria-atomic="true">
          <div className="repair-overview-icon" aria-hidden="true">
            <StatusIcon />
          </div>
          <div className="repair-overview-text">
            <h2>{copy[titleKey]}</h2>
            {description && <p>{description}</p>}
            {scanning && activeScanStep && (
              <span className="repair-visually-hidden">{copy[activeScanStep.label]}</span>
            )}
          </div>
        </div>

        {inProgress && (
          <>
            <div className="repair-progress-bar" aria-hidden="true"><span /></div>
            {scanning && <ScanProgress step={status?.step} copy={copy} />}
          </>
        )}

        {showResults && (findings.length > 0 || repaired.length > 0) && (
          <ul className="repair-findings">
            {repaired.map(code => (
              <li key={code}>
                <span className="repair-finding-icon" data-tone="success"><CheckIcon aria-hidden="true" /></span>
                <h3>{copy[`repairFinding_${code}_title`]}</h3>
                <span className="repair-finding-label" data-tone="success">{copy.repairModeRepaired}</span>
              </li>
            ))}
            {findings.map(({ code, automatic }) => (
              <li key={code}>
                <span className="repair-finding-icon" data-tone={automatic ? 'active' : 'attention'}>
                  {automatic ? <WrenchScrewdriverIcon aria-hidden="true" /> : <ExclamationTriangleIcon aria-hidden="true" />}
                </span>
                <div>
                  <h3>{copy[`repairFinding_${code}_title`]}</h3>
                  <p>{copy[`repairFinding_${code}_description`]}</p>
                </div>
                <span className="repair-finding-label" data-tone={automatic ? 'active' : 'attention'}>
                  {copy[automatic ? 'repairModeAutomatic' : 'repairModeNeedsAttention']}
                </span>
              </li>
            ))}
          </ul>
        )}

        {showResults && planId && mode === RepairMode.Application && (
          <p className="repair-action-guidance">{copy.repairModeApplyImpact}</p>
        )}
        {props.mode === RepairMode.Application && showGatewayConfigRecovery &&
          props.renderGatewayConfigRecovery(setConfigHandoff)}
      </div>

      {(!inProgress || notice) && (
        <footer className="repair-panel-footer">
          {(notice || autoOpen) && (
            <div className="repair-footer-notice" role="status">
              {notice && <div>{copy[notice]}</div>}
              {autoOpen && <div>{copy.repairModeAutoRestart}</div>}
            </div>
          )}
          <div className="repair-footer-actions">
            {!inProgress && (home || !(canOpen && restartIsPrimary) || notice === 'repairModeRestartFailed') && (
              <button
                type="button"
                className={unavailable ? 'repair-button repair-button-primary' : 'repair-button'}
                disabled={actionsDisabled}
                onClick={() => {
                  setPostponed(false);
                  void run('scan', () => api.scan());
                }}
              >
                <ArrowPathIcon aria-hidden="true" />
                {copy[home ? 'repairModeBegin' : 'repairModeRescan']}
              </button>
            )}
            {!restartIsPrimary && openButton}
            {showResults && (
              <button
                type="button"
                className={reportIsPrimary ? 'repair-button repair-button-primary' : 'repair-button'}
                disabled={actionsDisabled}
                onClick={() => void run('copy', () => api.copyReport())}
              >
                <ClipboardDocumentIcon aria-hidden="true" />
                {copy.repairModeCopyReport}
              </button>
            )}
            {showResults && planId && (
              <button
                type="button"
                className="repair-button repair-button-primary"
                disabled={actionsDisabled}
                onClick={() => void run('apply', () => api.apply(planId))}
              >
                <WrenchScrewdriverIcon aria-hidden="true" />
                {copy.repairModeApply}
              </button>
            )}
            {autoOpen && (
              <button
                type="button"
                className="repair-button"
                disabled={Boolean(pending)}
                onClick={() => setPostponed(true)}
              >
                {copy.repairModePostpone}
              </button>
            )}
            {restartIsPrimary && openButton}
          </div>
        </footer>
      )}
    </section>
  );

  if (props.mode === RepairMode.Maintenance) return panel;
  return (
    <dialog
      className="repair-dialog"
      ref={dialog}
      aria-labelledby={titleId}
      aria-modal="true"
      onCancel={event => {
        event.preventDefault();
        if (closable) props.onClose();
      }}
    >
      {panel}
    </dialog>
  );
}
