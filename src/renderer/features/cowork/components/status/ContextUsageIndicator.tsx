import React from 'react';

import { i18nService } from '@/services/i18n';
import Tooltip from '@/shared/components/ui/Tooltip';

interface ContextUsageIndicatorProps {
  usedTokens: number;
  contextTokens: number;
  percentage: number;
  approximate: boolean;
  overflowed: boolean;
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

const ContextUsageIndicator: React.FC<ContextUsageIndicatorProps> = ({
  usedTokens,
  contextTokens,
  percentage,
  approximate,
  overflowed,
}) => {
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
  const usageColor = approximate ? 'text-secondary' : 'text-primary';
  const accessibleLabel = `${title}: ${percentageText}, ${usedLabel} ${usedText}, ${limitLabel} ${limitText}`;

  return (
    <Tooltip
      content={
        <div className="w-[208px] max-w-full space-y-2 leading-4">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-semibold">{title}</span>
            <span className="text-lg font-semibold leading-none tabular-nums">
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
            <div className="flex flex-col justify-between">
              <dt className="text-[11px] text-secondary">{usedLabel}</dt>
              <dd className="text-sm font-medium tabular-nums">{usedText}</dd>
            </div>
            <div className="flex flex-col justify-between text-right">
              <dt className="text-[11px] text-secondary">{limitLabel}</dt>
              <dd className="text-sm font-medium tabular-nums">{limitText}</dd>
            </div>
          </dl>
        </div>
      }
      className="flex-shrink-0 leading-none"
      maxWidth="min(250px, calc(100vw - 16px))"
      position="top"
      renderInPortal
    >
      <span
        role="img"
        tabIndex={0}
        aria-label={accessibleLabel}
        className="inline-flex h-7 w-7 items-center justify-center text-secondary outline-none select-none focus-visible:ring-2 focus-visible:ring-primary/30 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
      >
        <svg aria-hidden="true" className="h-4 w-4 -rotate-90" viewBox="0 0 20 20">
          <circle
            cx="10"
            cy="10"
            r="7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            className="opacity-20"
          />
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
      </span>
    </Tooltip>
  );
};

export default ContextUsageIndicator;
