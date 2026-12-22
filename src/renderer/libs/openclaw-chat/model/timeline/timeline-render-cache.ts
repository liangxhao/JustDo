import type { RunProcessSummary } from '@shared/cowork/runProcessSummary';

import { readTranscriptIdentity } from '../history/transcript-identity';
import {
  type ChatMinimapEntry,
  projectChatMinimapEntries,
  projectChatMinimapTailEntry,
} from './chat-minimap';
import { coalesceAdjacentProcessSummaries } from './coalesce-process-summaries';
import { attachProcessExecutions, foldCompletedProcessRows, type ProcessFoldOptions } from './completed-process';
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
  activeHistoryKeys?: ReadonlySet<string>;
  minimapPrefix: readonly ChatMinimapEntry[];
  minimapTail: ChatMinimapEntry | null;
}

const steeringHistory = new WeakMap<readonly VisibleTimelineRow[], {
  messageIndices: ReadonlyMap<string, number>;
  prefix?: {
    end: number;
    rows: readonly VisibleTimelineRow[];
    assistantTurnOpen: boolean;
  };
}>();

function projectSteeringTimeline(
  persistedRows: readonly VisibleTimelineRow[],
  activeTimeline: readonly ActiveTurnTimelineItem[],
  options: ProcessFoldOptions,
) {
  const { showProcessTurnStatus, liveRunExecution, ...foldOptions } = options;
  let history = steeringHistory.get(persistedRows);
  if (!history) {
    const messageIndices = new Map<string, number>();
    for (const [index, { item }] of persistedRows.entries()) {
      if (item.kind === 'history-message') messageIndices.set(item.key, index);
    }
    history = { messageIndices };
    steeringHistory.set(persistedRows, history);
  }
  const placements = new Map<number, number>();
  let historyEnd = persistedRows.length;
  for (let index = activeTimeline.length - 1; index >= 0; index -= 1) {
    const marker = activeTimeline[index];
    if (marker.kind !== 'history-message') continue;
    const position = history.messageIndices.get(marker.key);
    if (position === undefined || position >= historyEnd) continue;
    placements.set(index, position);
    historyEnd = position;
  }
  if (!placements.size) return null;

  let prefix = history.prefix;
  if (!prefix || prefix.end !== historyEnd) {
    const rows = persistedRows.slice(0, historyEnd);
    prefix = { end: historyEnd, rows, assistantTurnOpen: endsWithOpenAssistantTurn(rows) };
    history.prefix = prefix;
  }

  // Keep the native rows in their original order and interleave only the
  // pending live items. A later guide can have committed process rows before it.
  const activeRows: VisibleTimelineRow[] = [];
  const activeHistoryKeys = new Set<string>();
  let historyStart = historyEnd;
  let nextActive = 0;
  const appendHistory = (end: number) => {
    for (; historyStart < end; historyStart += 1) {
      const row = persistedRows[historyStart];
      activeRows.push(row);
      activeHistoryKeys.add(row.item.key);
    }
  };
  const appendLive = (end: number, position: number) => {
    const segment = activeTimeline.slice(nextActive, end).filter(item => item.kind !== 'history-message');
    const initialAssistantTurnOpen = position === historyEnd
      ? prefix.assistantTurnOpen : endsWithOpenAssistantTurn(persistedRows, position);
    activeRows.push(...foldCompletedProcessRows(prepareVisibleTimelineRows(segment, { initialAssistantTurnOpen }), foldOptions));
    nextActive = end + 1;
  };
  for (const [activeIndex, historyIndex] of [...placements].reverse()) {
    appendHistory(historyIndex);
    appendLive(activeIndex, historyIndex);
    appendHistory(historyIndex + 1);
  }
  appendHistory(persistedRows.length);
  appendLive(activeTimeline.length, persistedRows.length);
  if (showProcessTurnStatus && liveRunExecution) attachProcessExecutions(activeRows, liveRunExecution);
  return { persistedRows: prefix.rows, activeRows, activeHistoryKeys };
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

function endsWithOpenAssistantTurn(rows: readonly (VisibleTimelineItem | VisibleTimelineRow)[], end = rows.length): boolean {
  for (let index = end - 1; index >= 0; index -= 1) {
    const row = rows[index];
    const item = 'showAvatar' in row ? row.item : row;
    if (item.kind === 'phase-boundary') return false;
    if (item.kind !== 'history-message') return true;
    const role = historyMessageRole(item);
    if (role === 'user') return false;
    if (role === 'assistant') return true;
  }
  return false;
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
  private showProcessTurnStatus = false;
  private activeRunId: string | null = null;
  private activeBeforeMessageId: string | null = null;
  private cached: PersistedTimelineView | null = null;

  get(
    timeline: readonly PersistedTimelineItem[],
    options: ProcessFoldOptions = {},
    activeBeforeMessageId: string | null = null,
  ): PersistedTimelineView {
    const protectTrailingTurn = options.protectTrailingTurn ?? false;
    const foldUnresolvedTools = options.foldUnresolvedTools ?? false;
    const activeRunId = options.activeRunId ?? null;
    const showProcessTurnStatus = options.showProcessTurnStatus ?? false;
    if (this.source === timeline && this.protectTrailingTurn === protectTrailingTurn &&
      this.foldUnresolvedTools === foldUnresolvedTools && this.activeRunId === activeRunId &&
      this.showProcessTurnStatus === showProcessTurnStatus &&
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
    this.showProcessTurnStatus = showProcessTurnStatus;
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
      assistantTurnOpen: endsWithOpenAssistantTurn(coalesced),
      assistantTurnOpenBeforeLast: endsWithOpenAssistantTurn(coalesced, coalesced.length - 1),
      activeRunId,
      activeInsertion: precedingRows && {
        precedingRows,
        followingRows: rows.slice(followingIndex),
        assistantTurnOpen: endsWithOpenAssistantTurn(precedingRows),
      },
    };
    return this.cached;
  }

  clear(): void {
    this.source = null;
    this.protectTrailingTurn = false;
    this.foldUnresolvedTools = false;
    this.showProcessTurnStatus = false;
    this.activeRunId = null;
    this.activeBeforeMessageId = null;
    this.cached = null;
  }
}

export function projectIncrementalTimelineView(params: {
  persisted: PersistedTimelineView;
  activeTimeline: readonly ActiveTurnTimelineItem[];
  suppressTrailingAssistantFooter: boolean;
  foldSettledTurn?: boolean;
  foldUnresolvedTools?: boolean;
  showProcessTurnStatus?: boolean;
  liveRunExecution?: RunProcessSummary;
}): IncrementalTimelineView {
  const { persisted, suppressTrailingAssistantFooter } = params;
  let activeTimeline = coalesceAdjacentProcessSummaries(params.activeTimeline);
  const persistedRows = suppressTrailingAssistantFooter
    ? persisted.rowsWithSuppressedFooter
    : persisted.rows;
  if (activeTimeline.some(item => item.kind === 'history-message')) {
    const followingRows = persisted.activeInsertion?.followingRows;
    const steering = projectSteeringTimeline(persisted.activeInsertion?.precedingRows ?? persistedRows, activeTimeline, {
      activeRunId: persisted.activeRunId,
      protectTrailingTurn: !params.foldSettledTurn,
      foldUnresolvedTools: params.foldSettledTurn ? params.foldUnresolvedTools : undefined,
      showProcessTurnStatus: params.showProcessTurnStatus,
      liveRunExecution: params.liveRunExecution,
    });
    if (steering) {
      return {
        ...steering,
        seamRow: null,
        followingRows,
        minimapPrefix: persisted.minimapPrefix,
        minimapTail: followingRows ? persisted.minimapTail : projectChatMinimapTailEntry(persisted.minimapTail, activeTimeline),
      };
    }
    activeTimeline = activeTimeline.filter(item => item.kind !== 'history-message');
  }
  if (persisted.activeInsertion && activeTimeline.length > 0) {
    const { precedingRows, followingRows, assistantTurnOpen } = persisted.activeInsertion;
    const activeRows = prepareVisibleTimelineRows(activeTimeline, { initialAssistantTurnOpen: assistantTurnOpen });
    return {
      persistedRows: precedingRows,
      seamRow: null,
      activeRows: foldCompletedProcessRows(activeRows, {
        protectTrailingTurn: !params.foldSettledTurn,
        foldUnresolvedTools: params.foldSettledTurn ? params.foldUnresolvedTools : undefined,
        showProcessTurnStatus: params.showProcessTurnStatus,
        liveRunExecution: params.liveRunExecution,
      }),
      followingRows,
      minimapPrefix: persisted.minimapPrefix,
      minimapTail: persisted.minimapTail,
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
    ], {
      foldUnresolvedTools: params.foldUnresolvedTools,
      activeRunId: persisted.activeRunId,
      showProcessTurnStatus: params.showProcessTurnStatus,
      liveRunExecution: params.liveRunExecution,
    });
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
  };
}
