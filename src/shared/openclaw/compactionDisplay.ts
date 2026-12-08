export const CompactionMarkerKind = {
  Native: 'compaction',
  Status: 'compaction-status',
  Skipped: 'compaction-skipped',
} as const;

export type CompactionMarkerKind = (typeof CompactionMarkerKind)[keyof typeof CompactionMarkerKind];
type CompactionMarker = Record<string, unknown> & { kind: CompactionMarkerKind };

export type CompactionDisplayLabel =
  | 'coworkCompacted'
  | 'coworkCompactionInProgress'
  | 'coworkCompactFailure'
  | 'coworkCompactAborted'
  | 'coworkCompactSkipped'
  | 'coworkCompactNotNeeded';

export type CompactionDisplay = {
  kind: CompactionMarkerKind;
  labelKey: CompactionDisplayLabel;
  inProgress: boolean;
  tokens?: { before: number; after: number };
  description?: string;
  summary?: string;
};

export function readCompactionMarker(value: unknown): CompactionMarker | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const marker = value as Record<string, unknown>;
  if (
    marker.kind === CompactionMarkerKind.Native ||
    marker.kind === CompactionMarkerKind.Status ||
    marker.kind === CompactionMarkerKind.Skipped
  ) return marker as CompactionMarker;
}

export function isSettledCompactionMarker(marker: CompactionMarker): boolean {
  return marker.kind !== CompactionMarkerKind.Status || marker.phase === 'completed' ||
    marker.phase === 'failed' || marker.phase === 'aborted' || marker.phase === 'skipped';
}

function isEmptyCompactionSummary(summary: string | undefined): boolean {
  if (!summary) return false;
  const normalized = summary.replace(/\r\n/g, '\n').trim().toLowerCase();
  return normalized.includes('no conversation provided') &&
    normalized.includes('unable to determine user goal') &&
    normalized.includes('no conversation to summarize');
}

function compactionStatusLabel(phase: unknown): CompactionDisplayLabel {
  switch (phase) {
    case 'completed': return 'coworkCompacted';
    case 'failed': return 'coworkCompactFailure';
    case 'aborted': return 'coworkCompactAborted';
    case 'skipped': return 'coworkCompactSkipped';
    default: return 'coworkCompactionInProgress';
  }
}

/** Project native and local compaction markers for transcript display. */
export function readCompactionDisplay(value: unknown): CompactionDisplay | undefined {
  const marker = readCompactionMarker(value);
  if (!marker) return;
  const { kind, phase, tokensBefore, tokensAfter } = marker;
  const summary = typeof marker.summary === 'string' ? marker.summary : undefined;
  const description = typeof marker.reason === 'string' ? marker.reason : undefined;
  const tokens = typeof tokensBefore === 'number' && typeof tokensAfter === 'number'
    ? { before: tokensBefore, after: tokensAfter } : undefined;

  if (kind === CompactionMarkerKind.Skipped) {
    return { kind, labelKey: 'coworkCompactNotNeeded', inProgress: false, description };
  }
  if (kind === CompactionMarkerKind.Status) {
    const inProgress = phase === 'in-progress';
    const completed = phase === 'completed';
    return {
      kind,
      labelKey: compactionStatusLabel(phase),
      inProgress,
      description,
      ...(completed && tokens ? { tokens } : {}),
      summary: completed || inProgress ? summary?.trim() || undefined : undefined,
    };
  }
  const empty = isEmptyCompactionSummary(summary);
  return {
    kind,
    labelKey: empty ? 'coworkCompactNotNeeded' : 'coworkCompacted',
    inProgress: false,
    ...(!empty && tokens ? { tokens } : {}),
    summary: !empty && summary?.trim() ? summary : undefined,
  };
}

export function formatCompactionLabel(
  display: CompactionDisplay,
  translate: (key: CompactionDisplayLabel) => string,
  locale?: string,
): string {
  const { tokens } = display;
  return tokens
    ? `${tokens.before.toLocaleString(locale)} → ${tokens.after.toLocaleString(locale)} tokens`
    : translate(display.labelKey);
}
