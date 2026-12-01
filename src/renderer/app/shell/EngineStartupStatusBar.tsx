import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { AppInitializationTaskStatus } from '@shared/app/initialization';
import { EngineFailureReason, EnginePhase, type OpenClawEngineStatus } from '@shared/openclaw/engineStatus';
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';

import { selectIsOpenClawEngine } from '@/features/cowork/coworkSelectors';
import { coworkService } from '@/features/cowork/coworkService';
import { i18nService } from '@/services/i18n';

import EngineDiagnosticsModal from './EngineDiagnosticsModal';
import { engineStartupStageLabel } from './engineStartupPresentation';
import { refreshEngineReadiness, useEngineReadiness } from './startup/routing/useEngineReadiness';

const EngineStartupStatusBar: React.FC = () => {
  const isOpenClawEngine = useSelector(selectIsOpenClawEngine);
  const readiness = useEngineReadiness();
  const status = readiness.status;
  const [isStarting, setIsStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [diagnosis, setDiagnosis] = useState<{
    status: OpenClawEngineStatus;
    commandError: string | null;
  } | null>(null);
  const engineReady = readiness.ready && !startError;
  const isError = !isStarting && (readiness.failed || startError !== null);
  const isBusy = !engineReady && !isError && (isStarting || readiness.pending);
  const recovering = status?.phase === EnginePhase.Starting && status.restarting;
  const recoveringFailure = recovering && status.diagnosticId ? status : null;
  const canRetry = !engineReady && !isStarting && !recovering &&
    (status?.canRetry || Boolean(readiness.failure || startError) || status?.phase === EnginePhase.Ready);
  const steps = readiness.startupProgress?.steps;
  const lastStep = steps?.[steps.length - 1];
  const currentStage = lastStep?.finishedAt === undefined ? lastStep?.stage : undefined;

  useEffect(() => {
    setStartError(null);
  }, [status, readiness.ready]);

  const servicesFailed = readiness.integrationsStatus === AppInitializationTaskStatus.Failed;
  const servicesPending = readiness.integrationsStatus === AppInitializationTaskStatus.Running ||
    readiness.integrationsStatus === AppInitializationTaskStatus.Waiting;
  const servicesStatus = engineReady && (servicesFailed || servicesPending)
    ? i18nService.t(servicesFailed ? 'localServicesFailed' : 'localServicesStarting')
    : null;
  if (!isOpenClawEngine) return null;
  if (engineReady && !servicesStatus && !diagnosis) return null;

  const handleStart = async () => {
    if (isStarting) return;
    setIsStarting(true);
    setStartError(null);
    try {
      await coworkService.startOpenClawGateway();
      await refreshEngineReadiness();
    } catch (error) {
      setStartError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsStarting(false);
    }
  };

  const openReason = () => {
    const failureStatus = recoveringFailure ?? status;
    setDiagnosis({
      status: {
        phase: EnginePhase.Error,
        version: failureStatus?.version ?? null,
        canRetry: false,
        diagnosticId: failureStatus?.diagnosticId,
        message: recoveringFailure ? undefined : failureStatus?.message,
        failureReason: failureStatus?.failureReason,
      },
      commandError: recoveringFailure ? null : startError ?? readiness.failure?.error.message ?? null,
    });
  };

  const memoryFailure = status?.failureReason === EngineFailureReason.MemoryAllocation;
  const statusText = memoryFailure
    ? i18nService.t(status?.phase === EnginePhase.Starting
      ? 'engineMemoryAllocationRestarting'
      : 'engineMemoryAllocationFailed')
    : isError
    ? i18nService.t('engineStartFailed')
    : currentStage
      ? i18nService.t('engineStartupCurrentStage').replace('{stage}', engineStartupStageLabel(currentStage))
      : i18nService.t(status?.restarting ? 'engineRestarting' : 'engineStarting');

  return (
    <div className="non-draggable min-w-0 max-w-full text-xs">
      <div
        role="status"
        className={`flex h-6 min-w-0 items-center gap-1.5 ${isError ? 'text-red-600 dark:text-red-300' : 'text-secondary'}`}
      >
        {isBusy ? (
          <span
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-secondary/25 border-t-secondary will-change-transform"
          />
        ) : isError ? (
          <ExclamationTriangleIcon className="h-4 w-4 shrink-0" />
        ) : null}
        {(isBusy || isError || servicesStatus) && (
          <span className="min-w-0 truncate" title={servicesStatus || statusText}>
            {servicesStatus || statusText}
          </span>
        )}
        {isError || recoveringFailure ? (
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={openReason}
            className="shrink-0 whitespace-nowrap rounded px-1 py-0.5 font-medium underline underline-offset-2 hover:bg-surface-raised"
          >
            {i18nService.t('engineViewReason')}
          </button>
        ) : !isBusy && !engineReady ? (
          <button
            type="button"
            onClick={() => void handleStart()}
            className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 font-medium text-primary hover:bg-surface-raised"
          >
            {i18nService.t('engineStart')}
          </button>
        ) : null}
      </div>
      {diagnosis && createPortal(
          <EngineDiagnosticsModal
            status={{ ...diagnosis.status, canRetry }}
            commandError={diagnosis.commandError}
            onClose={() => setDiagnosis(null)}
            onStart={() => {
              setDiagnosis(null);
              void handleStart();
            }}
          />,
          document.body,
        )}
    </div>
  );
};

export default EngineStartupStatusBar;
