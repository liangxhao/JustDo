import { readTranscriptIdentity } from '../history/transcript-identity';
import {
  type ChatMinimapEntry,
  projectChatMinimapEntries,
  projectChatMinimapTailEntry,
} from './chat-minimap';
import { coalesceAdjacentProcessSummaries } from './coalesce-process-summaries';
import { foldCompletedProcessRows, type ProcessFoldOptions } from './completed-process';
import type { PersistedTimelineItem } from './project-history-timeline';
import type { ActiveTurnTimelineItem } from './project-turn-items';
import {
  prepareVisibleTimelineRows,
  type VisibleTimelineItem,
  type VisibleTimelineRow,
} from './timeline-avatar-state';

export interface PersistedTimelineView {
  timeline: readonly PersistedTimelineItem[];
  rows: readonly VisibleTimelineRow[];
  rowsWithSuppressedFooter: readonly VisibleTimelineRow[];
  rowsWithoutLast: readonly VisibleTimelineRow[];
  rowsWithSuppressedFooterWithoutLast: readonly VisibleTimelineRow[];
  minimapPrefix: readonly ChatMinimapEntry[];
  minimapTail: ChatMinimapEntry | null;
  minimapKeySignature: string;
  assistantTurnOpen: boolean;
  assistantTurnOpenBeforeLast: boolean;
  activeRunId: string | null;
  activeInsertion: {
    precedingRows: readonly VisibleTimelineRow[];
    followingRows: readonly VisibleTimelineRow[];
    assistantTurnOpen: boolean;
  } | null;
}

export interface IncrementalTimelineView {
  persistedRows: readonly VisibleTimelineRow[];
  seamRow: VisibleTimelineRow | null;
  activeRows: readonly VisibleTimelineRow[];
  followingRows?: readonly VisibleTimelineRow[];
  minimapPrefix: readonly ChatMinimapEntry[];
  minimapTail: ChatMinimapEntry | null;
  minimapKeySignature: string;
}

function historyMessageRole(
  item: Extract<PersistedTimelineItem, { kind: 'history-message' }>,
): string {
  const outer = item.message as Record<string, unknown>;
  const nested =
    outer.message && typeof outer.message === 'object' && !Array.isArray(outer.message)
      ? (outer.message as Record<string, unknown>)
      : outer;
  return String(nested.role ?? outer.role ?? '').toLowerCase();
}

function endsWithOpenAssistantTurn(items: readonly VisibleTimelineItem[]): boolean {
  let assistantTurnOpen = false;
  for (const item of items) {
    if (item.kind === 'phase-boundary') {
      assistantTurnOpen = false;
      continue;
    }
    if (item.kind !== 'history-message') {
      assistantTurnOpen = true;
      continue;
    }
    const role = historyMessageRole(item);
    if (role === 'user') assistantTurnOpen = false;
    else if (role === 'assistant') assistantTurnOpen = true;
  }
  return assistantTurnOpen;
}

function mergeProcessSummaries(
  persisted: PersistedTimelineItem,
  active: ActiveTurnTimelineItem,
): VisibleTimelineItem | null {
  if (persisted.kind !== 'process-summary' || active.kind !== 'process-summary') return null;
  const summaries = coalesceAdjacentProcessSummaries<VisibleTimelineItem>([persisted, active]);
  return summaries.length === 1 ? summaries[0] : null;
}

/**
 * Caches every history-sized derivation. Active stream revisions only inspect
 * the active tail plus the final persisted row/minimap entry.
 */
export class PersistedTimelineRenderCache {
  private source: readonly PersistedTimelineItem[] | null = null;
  private protectTrailingTurn = false;
  private foldUnresolvedTools = false;
  private activeRunId: string | null = null;
  private activeBeforeMessageId: string | null = null;
  private cached: PersistedTimelineView | null = null;
  private buildRevision = 0;

  get revision(): number {
    return this.buildRevision;
  }

  get(
    timeline: readonly PersistedTimelineItem[],
    options: ProcessFoldOptions = {},
    activeBeforeMessageId: string | null = null,
  ): PersistedTimelineView {
    const protectTrailingTurn = options.protectTrailingTurn ?? false;
    const foldUnresolvedTools = options.foldUnresolvedTools ?? false;
    const activeRunId = options.activeRunId ?? null;
    if (this.source === timeline && this.protectTrailingTurn === protectTrailingTurn &&
      this.foldUnresolvedTools === foldUnresolvedTools && this.activeRunId === activeRunId &&
      this.activeBeforeMessageId === activeBeforeMessageId && this.cached)
      return this.cached;

    const coalesced = coalesceAdjacentProcessSummaries(timeline);
    const rows = foldCompletedProcessRows(prepareVisibleTimelineRows(coalesced), options);
    const suppressedRows = foldCompletedProcessRows(
      prepareVisibleTimelineRows(coalesced, {
        suppressTrailingAssistantFooter: true,
      }),
      options,
    );
    const minimapEntries = projectChatMinimapEntries(coalesced);
    const minimapTail = minimapEntries[minimapEntries.length - 1] ?? null;
    const followingIndex = activeBeforeMessageId === null ? -1 : rows.findIndex(({ item }) =>
      item.kind === 'history-message' && readTranscriptIdentity(item.message)?.value === activeBeforeMessageId,
    );
    const precedingRows = followingIndex >= 0 ? rows.slice(0, followingIndex) : null;
    this.source = timeline;
    this.protectTrailingTurn = protectTrailingTurn;
    this.foldUnresolvedTools = foldUnresolvedTools;
    this.activeRunId = activeRunId;
    this.activeBeforeMessageId = activeBeforeMessageId;
    this.cached = {
      timeline: coalesced,
      rows,
      rowsWithSuppressedFooter: suppressedRows,
      rowsWithoutLast: rows.slice(0, -1),
      rowsWithSuppressedFooterWithoutLast: suppressedRows.slice(0, -1),
      minimapPrefix: minimapEntries.slice(0, -1),
      minimapTail,
      minimapKeySignature: minimapEntries.map(entry => entry.key).join('|'),
      assistantTurnOpen: endsWithOpenAssistantTurn(coalesced),
      assistantTurnOpenBeforeLast: endsWithOpenAssistantTurn(coalesced.slice(0, -1)),
      activeRunId,
      activeInsertion: precedingRows && {
        precedingRows,
        followingRows: rows.slice(followingIndex),
        assistantTurnOpen: endsWithOpenAssistantTurn(precedingRows.map(row => row.item)),
      },
    };
    this.buildRevision += 1;
    return this.cached;
  }

  clear(): void {
    this.source = null;
    this.protectTrailingTurn = false;
    this.foldUnresolvedTools = false;
    this.activeRunId = null;
    this.activeBeforeMessageId = null;
    this.cached = null;
    this.buildRevision += 1;
  }
}

export function projectIncrementalTimelineView(params: {
  persisted: PersistedTimelineView;
  activeTimeline: readonly ActiveTurnTimelineItem[];
  suppressTrailingAssistantFooter: boolean;
  foldSettledTurn?: boolean;
  foldUnresolvedTools?: boolean;
}): IncrementalTimelineView {
  const { persisted, suppressTrailingAssistantFooter } = params;
  const activeTimeline = coalesceAdjacentProcessSummaries(params.activeTimeline);
  const persistedRows = suppressTrailingAssistantFooter
    ? persisted.rowsWithSuppressedFooter
    : persisted.rows;
  if (persisted.activeInsertion && activeTimeline.length > 0) {
    const { precedingRows, followingRows, assistantTurnOpen } = persisted.activeInsertion;
    const activeRows = prepareVisibleTimelineRows(activeTimeline, { initialAssistantTurnOpen: assistantTurnOpen });
    return {
      persistedRows: precedingRows,
      seamRow: null,
      activeRows: foldCompletedProcessRows(activeRows, {
        protectTrailingTurn: !params.foldSettledTurn,
        foldUnresolvedTools: params.foldSettledTurn ? params.foldUnresolvedTools : undefined,
      }),
      followingRows,
      minimapPrefix: persisted.minimapPrefix,
      minimapTail: persisted.minimapTail,
      minimapKeySignature: persisted.minimapKeySignature,
    };
  }
  const lastPersisted = persisted.timeline[persisted.timeline.length - 1];
  const firstActive = activeTimeline[0];
  // A raw trailing summary may already belong to a question disclosure. Only
  // replace an exposed summary at the seam, never its containing disclosure.
  const mergedSeam =
    lastPersisted && firstActive && persistedRows[persistedRows.length - 1]?.item === lastPersisted
      ? mergeProcessSummaries(lastPersisted, firstActive)
      : null;
  const seamRow = mergedSeam
    ? (prepareVisibleTimelineRows([mergedSeam], {
        initialAssistantTurnOpen: persisted.assistantTurnOpenBeforeLast,
      })[0] ?? null)
    : null;
  const activeTail = mergedSeam ? activeTimeline.slice(1) : activeTimeline;
  const activeRows = prepareVisibleTimelineRows(activeTail, {
    initialAssistantTurnOpen: mergedSeam ? true : persisted.assistantTurnOpen,
  });
  const minimapTail = projectChatMinimapTailEntry(persisted.minimapTail, activeTimeline);

  // Keep live ownership until native history takes over, but give a finished
  // display turn the same process disclosure across the persisted/live seam.
  if (params.foldSettledTurn) {
    const prefix = mergedSeam
      ? suppressTrailingAssistantFooter
        ? persisted.rowsWithSuppressedFooterWithoutLast
        : persisted.rowsWithoutLast
      : persistedRows;
    const folded = foldCompletedProcessRows([
      ...prefix,
      ...(seamRow ? [seamRow] : []),
      ...activeRows,
    ], { foldUnresolvedTools: params.foldUnresolvedTools, activeRunId: persisted.activeRunId });
    // Unfolded live rows must stay in their existing keyed render lane (for
    // example, an expanded compaction divider awaiting native history).
    const prefixRows = new Set(prefix);
    const firstChanged = folded.findIndex(row => !prefixRows.has(row));
    const split = firstChanged < 0 ? folded.length : firstChanged;
    return {
      persistedRows: folded.slice(0, split),
      seamRow: null,
      activeRows: folded.slice(split),
      minimapPrefix: persisted.minimapPrefix,
      minimapTail,
      minimapKeySignature: persisted.minimapKeySignature,
    };
  }

  return {
    persistedRows: mergedSeam
      ? suppressTrailingAssistantFooter
        ? persisted.rowsWithSuppressedFooterWithoutLast
        : persisted.rowsWithoutLast
      : persistedRows,
    seamRow,
    activeRows: foldCompletedProcessRows(activeRows, { protectTrailingTurn: true }),
    minimapPrefix: persisted.minimapPrefix,
    minimapTail,
    minimapKeySignature: persisted.minimapKeySignature,
  };
}
