import {
  StorageRelocationError,
  type StorageRelocationFailure,
  type StorageRelocationPlan,
  StorageRelocationPlanState,
  type StorageRelocationStatus,
} from '@shared/storage/storageRelocation';
import { useEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

export default function StorageRelocationControls() {
  const t = (key: string) => i18nService.t(key);
  const errorText = (code: StorageRelocationError) => t(`storageRelocationError_${code}`);
  const [status, setStatus] = useState<StorageRelocationStatus>();
  const [plan, setPlan] = useState<StorageRelocationPlan>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<StorageRelocationFailure>();
  const operationError = error && [errorText(error.code), error.detail].filter(Boolean).join(' ');
  const [notice, setNotice] = useState<string>();
  const [planToCheck, setPlanToCheck] = useState<string>();
  const alive = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let cancelled = false;
    alive.current = true;
    if (window.electron.storageRelocation)
      void window.electron.storageRelocation
        .status()
        .then(result => {
          if (cancelled) return;
          if (result.success) setStatus(result.value);
          else setError(result);
        })
        .catch(() => {
          if (!cancelled) setError({ success: false, code: StorageRelocationError.Unavailable });
        });
    return () => {
      cancelled = true;
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (plan) dialog.current?.showModal();
  }, [plan]);
  const prepare = async () => {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await window.electron.storageRelocation.prepare();
      if (!alive.current) return;
      if (result.success) setPlan(result.value);
      else if (result.code !== StorageRelocationError.Cancelled) setError(result);
    } catch {
      if (alive.current) setError({ success: false, code: StorageRelocationError.Unavailable });
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const discard = async () => {
    if (!plan || busy) return;
    setBusy(true);
    try {
      const result = await window.electron.storageRelocation.discard(plan.planId);
      if (!alive.current) return;
      if (result.success || result.code === StorageRelocationError.PlanExpired) setPlan(undefined);
      if (!result.success) setError(result);
    } catch {
      if (alive.current) setError({ success: false, code: StorageRelocationError.Unavailable });
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const checkPlan = async (planId: string) => {
    setBusy(true);
    setPlan(undefined);
    setPlanToCheck(planId);
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await window.electron.storageRelocation.status(planId);
      if (!alive.current || !result.success || !result.value.planState) return;
      setStatus(result.value);
      setPlanToCheck(undefined);
      if (!result.value.pending) {
        switch (result.value.planState) {
          case StorageRelocationPlanState.Prepared:
            setNotice('storageRelocationNotStarted');
            break;
          case StorageRelocationPlanState.Completed:
            setNotice('storageRelocationCompleted');
            break;
          case StorageRelocationPlanState.Cancelled:
            setNotice('storageRelocationCancelled');
            break;
          case StorageRelocationPlanState.Expired:
            setError({ success: false, code: StorageRelocationError.PlanExpired });
            break;
        }
      }
    } catch {
      // Keep the exact request available for another read-only check.
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const commit = async () => {
    if (!plan || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await window.electron.storageRelocation.commit(plan.planId);
      if (!alive.current) return;
      setPlan(undefined);
      if (result.success || result.code === StorageRelocationError.RestartRequired) {
        setStatus(current => current && {
          ...current, pending: true, restartRequired: !result.success,
        });
      } else setError(result);
    } catch {
      if (alive.current) await checkPlan(plan.planId);
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  if (!status?.available) return error ? (
    <p role="alert" className="col-span-3 text-xs leading-6 text-secondary">{operationError}</p>
  ) : null;
  const lastOutcome = !busy && !plan && !planToCheck && !status.pending && !error && !notice
    ? status.lastOutcome : undefined;
  const lastMoveCompleted = lastOutcome?.state === StorageRelocationPlanState.Completed;
  return (
    <>
      <button
        type="button"
        disabled={busy || status.pending || !!planToCheck}
        onClick={() => void prepare()}
        className="shrink-0 rounded-lg bg-primary px-3.5 py-2.5 text-xs font-medium text-white shadow-sm hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50"
      >
        {t('storageRelocationChange')}
      </button>
      {status.pending && (
        <p role="status" className="col-span-3 text-xs leading-6 text-secondary">
          {status.restartRequired ? errorText(StorageRelocationError.RestartRequired) : t('storageRelocationPending')}
        </p>
      )}
      {planToCheck && (
        <div className="col-span-3 flex flex-wrap items-center gap-2 text-xs leading-6 text-secondary">
          <p role={busy ? 'status' : 'alert'}>
            {t(busy ? 'storageRelocationChecking' : 'storageRelocationCheckFailed')}
          </p>
          <button type="button" disabled={busy} onClick={() => void checkPlan(planToCheck)}
            className="rounded-lg border border-border px-3 py-1.5 font-medium text-foreground disabled:opacity-50">
            {t('storageRelocationCheck')}
          </button>
        </div>
      )}
      {notice && (
        <p role="status" className="col-span-3 text-xs leading-6 text-secondary">{t(notice)}</p>
      )}
      {lastOutcome && (
        <div role="status" className="col-span-3 text-xs leading-6 text-secondary break-all">
          <p>{t(lastMoveCompleted ? 'storageRelocationLastCompleted' : 'storageRelocationLastCancelled')
            .replace('{path}', () => lastMoveCompleted ? lastOutcome.targetPath : lastOutcome.sourcePath)}</p>
          {lastOutcome.sourceCopyRetained && (
            <p>{t('storageRelocationSourceCopyRetained').replace('{path}', () => lastOutcome.sourcePath)}</p>
          )}
        </div>
      )}
      {error && !plan && (
        <p role="alert" className="col-span-3 text-xs leading-6 text-secondary">
          {operationError}
        </p>
      )}
      {plan && (
        <dialog
          ref={dialog}
          aria-labelledby="storage-relocation-title"
          aria-describedby="storage-relocation-help"
          className="w-[min(560px,calc(100vw-32px))] space-y-5 rounded-xl border border-border bg-surface p-6 text-foreground backdrop:bg-black/40"
          onCancel={event => {
            event.preventDefault();
            void discard();
          }}
        >
          <h3 id="storage-relocation-title" className="text-base font-semibold">
            {t('storageRelocationConfirm')}
          </h3>
          <p id="storage-relocation-help" className="text-sm leading-6 text-secondary">
            {t('storageRelocationConfirmHelp')}
          </p>
          <dl className="space-y-3 rounded-lg bg-surface-raised p-4 text-xs">
            <div>
              <dt className="text-secondary">{t('storageRelocationSource')}</dt>
              <dd className="mt-1 break-all font-mono">{plan.sourcePath}</dd>
            </div>
            <div>
              <dt className="text-secondary">{t('storageRelocationTarget')}</dt>
              <dd className="mt-1 break-all font-mono">{plan.targetPath}</dd>
            </div>
          </dl>
          {error && (
            <p role="alert" className="text-sm text-secondary">
              {operationError}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void discard()}
              className="rounded-lg border border-border px-4 py-2 text-sm disabled:opacity-50"
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void commit()}
              className="rounded-lg bg-primary px-4 py-2 text-sm text-white disabled:opacity-50"
            >
              {t(busy ? 'storageRelocationPreparingRequest' : 'storageRelocationStart')}
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}
