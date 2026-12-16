import {
  type GatewayConfigRecoveryInspection,
  GatewayConfigRecoveryKind,
} from '@shared/app/repairMode';
import { useEffect, useId, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

type Action = 'inspect' | 'select' | 'apply' | 'open';

const button = 'rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-surface-raised disabled:opacity-50';

export default function GatewayConfigRecovery({ onHandoffChange }: {
  onHandoffChange?: (pending: boolean) => void;
}) {
  const api = window.electron?.repairMode;
  const [inspection, setInspection] = useState<GatewayConfigRecoveryInspection>();
  const [pending, setPending] = useState<Action>();
  const [error, setError] = useState<string>();
  const [handoff, setHandoff] = useState(false);
  const active = useRef(false);
  const inFlight = useRef(false);
  const titleId = useId();

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      onHandoffChange?.(false);
    };
  }, [onHandoffChange]);

  if (!api?.inspectGatewayConfig) return null;

  const option = inspection?.option;
  const busy = Boolean(pending) || handoff;
  const t = (key: string) => i18nService.t(key);
  const run = async (action: Action) => {
    if (inFlight.current || handoff) return;
    inFlight.current = true;
    setPending(action);
    setError(undefined);
    if (action === 'apply') onHandoffChange?.(true);
    let accepted = false;
    try {
      switch (action) {
        case 'inspect': {
          const result = await api.inspectGatewayConfig();
          if (active.current) setInspection(result);
          break;
        }
        case 'select': {
          const result = await api.selectGatewayConfig();
          if (active.current && result) setInspection(result);
          break;
        }
        case 'apply':
          if (option) accepted = await api.applyGatewayConfig(option.planId);
          if (active.current) {
            setHandoff(accepted);
            setInspection(current => current && { ...current, option: undefined });
            if (!accepted) setError('engineConfigRecoveryApplyFailed');
          }
          break;
        case 'open':
          if (!(await api.openGatewayConfig()) && active.current)
            setError('engineConfigRecoveryOpenFailed');
          break;
      }
    } catch {
      if (active.current) {
        if (action !== 'open') setInspection(undefined);
        setError(action === 'apply' ? 'engineConfigRecoveryApplyFailed' :
          action === 'open' ? 'engineConfigRecoveryOpenFailed' : 'engineConfigRecoveryCheckFailed');
      }
    } finally {
      inFlight.current = false;
      if (active.current) {
        setPending(undefined);
        if (action === 'apply' && !accepted) onHandoffChange?.(false);
      }
    }
  };

  const preview = option?.kind === GatewayConfigRecoveryKind.IsolateMcp
    ? t('engineConfigRecoveryMcpPreview').replace('{name}', () => option.serverName ?? '')
    : option?.kind === GatewayConfigRecoveryKind.RestoreBackup
      ? option.backupAt !== undefined
        ? t('engineConfigRecoveryDatedBackupPreview').replace('{time}', new Date(option.backupAt).toLocaleString())
        : t('engineConfigRecoveryBackupPreview')
      : t('engineConfigRecoverySelectedPreview');

  return (
    <section aria-labelledby={titleId} className="my-3 space-y-2 rounded-lg border border-border p-3 text-sm">
      <h3 id={titleId} className="font-medium">{t('engineConfigRecoveryTitle')}</h3>
      {!handoff && option && (
        <div className="space-y-1 text-secondary">
          <p>{preview}</p>
          {option.field && <p className="break-all"><code>{option.field}</code></p>}
          <p>{t('engineConfigRecoveryApplyImpact')}</p>
        </div>
      )}
      {!handoff && inspection && !option && !error && (
        <p className="text-secondary">
          {t(inspection.finding ? `repairFinding_${inspection.finding}_title` : 'engineConfigRecoveryNoOption')}
        </p>
      )}
      {error && <p role="alert" className="text-red-600 dark:text-red-300">{t(error)}</p>}
      {(pending || handoff) && (
        <p role="status" className="text-secondary">
          {t(handoff ? 'engineConfigRecoveryHandoff' :
            pending === 'apply' ? 'repairModePreparingRepair' : 'engineConfigRecoveryChecking')}
        </p>
      )}
      {!handoff && (
        <div className="flex flex-wrap gap-2">
          {option && (
            <button
              type="button"
              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-hover disabled:opacity-50"
              disabled={busy}
              onClick={() => void run('apply')}
            >
              {t('engineConfigRecoveryConfirm')}
            </button>
          )}
          <button type="button" className={button} disabled={busy} onClick={() => void run('inspect')}>
            {t(inspection ? 'repairModeRescan' : 'engineConfigRecoveryCheck')}
          </button>
          <button type="button" className={button} disabled={busy} onClick={() => void run('select')}>
            {t('engineConfigRecoverySelect')}
          </button>
          {inspection?.canOpenConfig && (
            <button type="button" className={button} disabled={busy} onClick={() => void run('open')}>
              {t('engineConfigRecoveryOpen')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
