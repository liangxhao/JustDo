import {
  EngineStartupOutcome,
  type EngineStartupProgress,
  EngineStartupStage,
} from '@shared/openclaw/engineStartupProgress';
import { useEffect, useId, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import Modal from '@/shared/components/ui/Modal';
import { useDialogFocusTrap } from '@/shared/hooks/useDialogFocusTrap';

import { engineStartupStageLabel } from './engineStartupPresentation';

const secondsFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

function formatDuration(ms: number): string {
  const seconds = secondsFormatter.format(Math.max(0, ms) / 1000);
  return i18nService.t('engineStartupSeconds').replace('{seconds}', seconds);
}

type Props = {
  progress: EngineStartupProgress;
  onClose: () => void;
};

export default function EngineStartupDetailsModal({ progress, onClose }: Props) {
  const [now, setNow] = useState(Date.now);
  const active = progress.finishedAt === undefined;
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useDialogFocusTrap(dialog, close, titleId);

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(clock);
  }, [active]);

  const duration = formatDuration((progress.finishedAt ?? now) - progress.startedAt);
  const outcomeLabel = progress.outcome === EngineStartupOutcome.Ready &&
    !progress.steps.some(step => step.stage === EngineStartupStage.VerifyingPermissions)
    ? 'engineStartupGatewayReady'
    : progress.outcome ? `engineStartupOutcome_${progress.outcome}` : 'engineStarting';

  return (
    <Modal
      onClose={onClose}
      overlayClassName="non-draggable fixed inset-0 z-[70] flex items-center justify-center bg-black/50"
      className="mx-4 flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-surface text-foreground shadow-xl"
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex min-h-0 flex-col"
        onKeyDown={event => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
      >
        <header className="flex shrink-0 items-center justify-between border-b border-border px-5 py-4">
          <h2 id={titleId} className="text-base font-semibold">{i18nService.t('engineStartupDetails')}</h2>
          <button
            ref={close}
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-sm hover:bg-surface-raised"
          >
            {i18nService.t('windowClose')}
          </button>
        </header>
        <div
          role="region"
          aria-label={i18nService.t('engineStartupTimings')}
          tabIndex={0}
          className="min-h-0 overflow-auto px-5 py-4 text-sm"
        >
          <div className="flex items-baseline justify-between gap-3">
            <span role="status" className="font-medium">
              {i18nService.t(outcomeLabel)}
            </span>
            <span className="shrink-0 tabular-nums text-secondary">
              {i18nService.t('engineStartupTotal').replace('{duration}', duration)}
            </span>
          </div>
          <ol className="mt-3 divide-y divide-border border-t border-border">
            {progress.steps.map((step, index) => (
              <li
                key={`${progress.attemptId}:${step.stage}:${index}`}
                aria-current={step.finishedAt === undefined ? 'step' : undefined}
                className="flex items-baseline justify-between gap-3 py-2"
              >
                <span className={step.finishedAt === undefined ? 'font-medium text-primary' : 'text-secondary'}>
                  {engineStartupStageLabel(step.stage)}
                </span>
                <span className="shrink-0 tabular-nums">
                  {formatDuration((step.finishedAt ?? now) - step.startedAt)}
                </span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </Modal>
  );
}
