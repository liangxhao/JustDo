import { ArrowPathIcon, ArrowsPointingInIcon } from '@heroicons/react/20/solid';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '@/services/i18n';
import Tooltip from '@/shared/components/ui/Tooltip';
import { isDomNode, useOwnerDocument } from '@/shared/dom/ownerDocument';
import { useViewportMenuPosition } from '@/shared/hooks/useViewportMenuPosition';

interface ContextUsageIndicatorProps {
  usedTokens: number;
  contextTokens: number;
  percentage: number;
  approximate: boolean;
  overflowed: boolean;
  onCompact?: () => void;
  compactDisabled?: boolean;
  compacting?: boolean;
}

const formatContextLength = (tokens: number): string => {
  if (tokens >= 1_000_000)
    return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${parseFloat(k.toFixed(1))}k`;
  }
  return `${tokens}`;
};

function ContextUsageIndicator({
  usedTokens,
  contextTokens,
  percentage,
  approximate,
  overflowed,
  onCompact,
  compactDisabled,
  compacting,
}: ContextUsageIndicatorProps) {
  const ownerDocument = useOwnerDocument();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const compactRef = useRef<HTMLButtonElement>(null);
  useViewportMenuPosition(open, triggerRef, panelRef, 'up', 'right');

  const contains = useCallback((target: EventTarget | null) =>
    isDomNode(target) &&
    (triggerRef.current?.contains(target) || panelRef.current?.contains(target)), []);

  useEffect(() => {
    if (!open) return;
    const action = compactRef.current;
    (action && !action.disabled ? action : panelRef.current)?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => {
      if (!contains(event.target)) setOpen(false);
    };
    ownerDocument.addEventListener('pointerdown', onPointerDown);
    return () => ownerDocument.removeEventListener('pointerdown', onPointerDown);
  }, [contains, open, ownerDocument]);

  const closePanel = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };
  const normalizedPercentage = Number.isFinite(percentage)
    ? Math.min(100, Math.max(0, percentage))
    : 0;
  const title = i18nService.t('coworkContextUsageTitle');
  const usedLabel = i18nService.t('coworkContextUsageUsedLabel');
  const limitLabel = i18nService.t('coworkContextUsageFullLabel');
  const estimatePrefix = approximate ? '~' : '';
  const usedText = `${estimatePrefix}${formatContextLength(usedTokens)}${overflowed ? '+' : ''}`;
  const limitText = formatContextLength(contextTokens);
  const percentageText = `${estimatePrefix}${normalizedPercentage}%`;
  const usageColor = overflowed ? 'text-warning' : approximate ? 'text-secondary' : 'text-primary';
  const accessibleLabel = `${title}: ${percentageText}, ${usedLabel} ${usedText}, ${limitLabel} ${limitText}`;
  const usageDetails = (
    <div className="space-y-2.5 leading-4">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-semibold">{title}</span>
        <span className={`text-xl font-semibold leading-none tabular-nums ${approximate ? 'text-secondary' : 'text-foreground'}`}>
          {percentageText}
        </span>
      </div>
      <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-surface-raised">
        <div
          className={`h-full rounded-full bg-current ${usageColor}`}
          style={{ width: `${normalizedPercentage}%` }}
        />
      </div>
      <dl className="grid grid-cols-2 gap-3">
        <div className="space-y-0.5">
          <dt className="text-[11px] text-secondary">{usedLabel}</dt>
          <dd className="text-sm font-medium tabular-nums">{usedText}</dd>
        </div>
        <div className="space-y-0.5 text-right">
          <dt className="text-[11px] text-secondary">{limitLabel}</dt>
          <dd className="text-sm font-medium tabular-nums">{limitText}</dd>
        </div>
      </dl>
    </div>
  );

  return (
    <div
      className="shrink-0 leading-none"
      onBlur={event => {
        if (open && event.relatedTarget && !contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          closePanel();
        }
      }}
    >
      <Tooltip
        content={open ? null : <div className="w-52 max-w-full">{usageDetails}</div>}
        disabled={open}
        maxWidth="min(250px, calc(100vw - 16px))"
        renderInPortal
        dismissOnClick
      >
        <button
          ref={triggerRef}
          type="button"
          aria-label={accessibleLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-secondary outline-none select-none hover:bg-surface-raised focus-visible:ring-2 focus-visible:ring-primary/40 aria-expanded:bg-primary-muted"
          onClick={() => open ? closePanel() : setOpen(true)}
        >
          <svg aria-hidden="true" className="h-4 w-4 -rotate-90" viewBox="0 0 20 20">
            <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" strokeWidth="2.5" className="opacity-20" />
            <circle
              cx="10"
              cy="10"
              r="7"
              fill="none"
              pathLength="100"
              stroke="currentColor"
              strokeDasharray={`${normalizedPercentage} 100`}
              strokeLinecap="round"
              strokeWidth="2.5"
              className={usageColor}
            />
          </svg>
        </button>
      </Tooltip>
      {open && createPortal(
        <div
          id={panelId}
          ref={panelRef}
          role="dialog"
          aria-label={title}
          tabIndex={-1}
          className="fixed z-[100] w-64 max-w-[calc(100vw-16px)] animate-fade-in-down overflow-auto rounded-2xl border border-border bg-surface p-3 text-foreground shadow-popover outline-none"
        >
          <div>
            {usageDetails}
            {onCompact && (
              <div className="mt-3 border-t border-border-subtle pt-3">
                <button
                  ref={compactRef}
                  type="button"
                  disabled={compactDisabled || compacting}
                  className="flex min-h-9 w-full items-center gap-2 rounded-xl border border-primary/15 bg-primary-muted px-2.5 py-1.5 text-left text-xs font-semibold leading-4 text-foreground outline-none transition-colors enabled:hover:border-primary/40 enabled:hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-60"
                  onClick={() => {
                    closePanel();
                    onCompact();
                  }}
                >
                  {compacting ? (
                    <ArrowPathIcon aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin text-primary" />
                  ) : (
                    <ArrowsPointingInIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />
                  )}
                  <span>{i18nService.t(compacting ? 'coworkCompactionInProgress' : 'coworkContextUsageCompact')}</span>
                  {!compacting && <code aria-hidden="true" className="ml-auto rounded-md bg-surface/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-secondary">/compact</code>}
                </button>
              </div>
            )}
          </div>
        </div>,
        ownerDocument.body,
      )}
    </div>
  );
}

export default ContextUsageIndicator;
