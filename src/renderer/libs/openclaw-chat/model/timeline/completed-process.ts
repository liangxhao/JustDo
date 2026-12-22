import type { RunProcessSummary } from '@shared/cowork/runProcessSummary';
import { isSettledCompactionMarker, readCompactionMarker } from '@shared/openclaw/compactionDisplay';
import { isGatewayInjectedModelRef } from '@shared/providers/modelRef';

import { getTranscriptMedia } from '../../attachments';
import { extractTextCached } from '../../pipeline/message-extract';
import { normalizeMessage } from '../../pipeline/message-normalizer';
import { readActiveTurnMessageRunId, readCommittedSteerTargetRunId } from '../history/optimistic-history-tail';
import { readTranscriptIdentity } from '../history/transcript-identity';
import { asToolRecord, unwrapToolMessage } from '../tools/tool-message-adapter';
import { projectProcessNesting, toolOutcome } from '../tools/tool-presentation';
import { isFailedRunMessage } from '../turn/failed-run-message';
import { coalesceAdjacentProcessSummaries } from './coalesce-process-summaries';
import type { ProcessSummaryTimelineItem } from './project-turn-items';
import type {
  SourceTimelineItem,
  VisibleTimelineItem,
  VisibleTimelineRow,
} from './timeline-avatar-state';

function compactionMarker(item: VisibleTimelineItem) {
  if (item.kind !== 'history-message') return null;
  const message = unwrapToolMessage(item.message);
  return readCompactionMarker(asToolRecord(message?.__openclaw) ?? asToolRecord(item.message.__openclaw));
}

function assistantMessage(item: VisibleTimelineItem) {
  if (item.kind !== 'history-message' || compactionMarker(item)) return null;
  const message = unwrapToolMessage(item.message);
  return message?.role === 'assistant' ? message : null;
}

function ordinaryAssistantText(item: VisibleTimelineItem): boolean {
  if (item.kind === 'content')
    return item.item.status === 'completed' && Boolean(item.item.text.trim());
  const message = assistantMessage(item);
  if (!message || item.kind !== 'history-message' || item.runState === 'running') return false;
  const records = [asToolRecord(item.message), message].flatMap(source =>
    source ? [source, asToolRecord(source.metadata), asToolRecord(source.__openclaw)] : [],
  );
  if (records.some(source => source && (
    [source.runId, source.run_id].some(value =>
      typeof value === 'string' && value.startsWith('announce:v1:'),
    ) ||
    [source.model, source.modelName].some(value =>
      isGatewayInjectedModelRef(value) ||
      (typeof value === 'string' && /(?:^|\/)delivery-mirror$/i.test(value.trim())),
    ) ||
    source.openclawDeliveryMirror !== undefined
  ))) return false;
  return normalizeMessage(message).content.some(block =>
    block.type === 'text' && Boolean(block.text?.trim()),
  );
}

/** Exact delivery ownership only; display keys never establish a native run. */
export function nativeAnswerSource(item: VisibleTimelineItem) {
  if (!ordinaryAssistantText(item)) return null;
  if (item.kind === 'content') {
    const runId = item.nativeRunId?.trim();
    if (!runId || item.item.preambleItemId) return null;
    const source = item.item.assistantTextScopeId ?? item.item.assistantItemId ?? item.key;
    return { runId, key: JSON.stringify([runId, source]), explicitFinal: false };
  }
  if (item.kind !== 'history-message' || isFailedRunMessage(item.message)) return null;
  const message = assistantMessage(item);
  if (!message) return null;
  const phase = message.phase ?? item.message.phase;
  const fallback = asToolRecord(message.openclawStreamFallback ?? item.message.openclawStreamFallback);
  const stopReason = message.stopReason ?? message.stop_reason;
  if (phase === 'commentary' || fallback?.source === 'segment' ||
    stopReason === 'toolUse' || stopReason === 'error' || stopReason === 'aborted') return null;
  const runId = readActiveTurnMessageRunId(item.message);
  if (!runId) return null;
  const source = readTranscriptIdentity(item.message) ?? readTranscriptIdentity(message);
  return {
    runId,
    key: JSON.stringify([runId, source ? [source.kind, source.value] : item.key]),
    explicitFinal: phase === 'final_answer',
  };
}

function hasUnresolvedTool(item: SourceTimelineItem): boolean {
  return item.kind === 'process-summary' && item.items.some(process =>
    process.type === 'tool' && process.status === 'running' && toolOutcome(process) !== 'running',
  );
}

function persistedLiveToolSummary(item: VisibleTimelineItem): ProcessSummaryTimelineItem | null {
  if (item.kind !== 'live-process' || item.origin !== 'persisted' || item.item.type !== 'tool')
    return null;
  const tool = item.item;
  if (tool.status !== 'running' && item.toolDepth === undefined) return null;
  const outcome = toolOutcome(tool);
  return {
    kind: 'process-summary',
    key: item.key,
    runId: tool.runId,
    items: [outcome === 'running'
      ? { ...tool, presentation: { ...tool.presentation, outcome: 'unknown' } }
      : tool],
    thinkingCount: 0,
    toolCount: 1,
    errorCount: outcome === 'failed' ? 1 : 0,
    interruptedCount: outcome === 'cancelled' || outcome === 'interrupted' ? 1 : 0,
  };
}

function canFold(item: VisibleTimelineItem, foldUnresolvedTools = false): item is SourceTimelineItem {
  if (item.kind === 'question-presentation') return true;
  if (item.kind === 'content') {
    return (
      item.item.status === 'completed' &&
      Boolean(item.item.text.trim()) &&
      getTranscriptMedia({ role: 'assistant', content: item.item.text }).length === 0 &&
      normalizeMessage({ role: 'assistant', content: item.item.text }).content.every(
        block => block.type === 'text',
      )
    );
  }
  if (item.kind === 'process-summary') {
    return item.items.every(process => process.status !== 'running' ||
      (foldUnresolvedTools && process.type === 'tool' && toolOutcome(process) !== 'running'),
    );
  }
  if (item.kind === 'progress-receipt') return item.item.status !== 'running';
  const compaction = compactionMarker(item);
  if (compaction) return isSettledCompactionMarker(compaction);
  const message = assistantMessage(item);
  if (item.kind !== 'history-message' || !message || isFailedRunMessage(item.message)) return false;
  // A settled run receipt can annotate ordinary commentary as well as its last reply.
  // Preserve explicit native failures below; do not treat the receipt as a content error.
  if (item.runState === 'running') return false;
  const stopReason = message.stopReason ?? message.stop_reason;
  if (stopReason === 'error' || stopReason === 'aborted') return false;
  // Interactive and media deliveries remain directly accessible.
  if (getTranscriptMedia(message).length > 0) return false;
  if (
    Array.isArray(message.content) &&
    message.content.some(block => {
      return !block || typeof block !== 'object' || (block as { type?: unknown }).type !== 'text';
    })
  )
    return false;
  if (normalizeMessage(message).content.some(block => block.type !== 'text')) return false;
  return Boolean(extractTextCached(message)?.trim());
}

function isSettledProcessSummary(item: VisibleTimelineItem): boolean {
  return item.kind === 'process-summary' && canFold(item);
}

export interface ProcessFoldOptions {
  /** The controller still owns the live tail; do not collapse its persisted prefix. */
  protectTrailingTurn?: boolean;
  /** A host may retain unsupported rich content as a visible presentation boundary. */
  keepVisibleKeys?: ReadonlySet<string>;
  /** A host may fold unresolved persisted tools without settling a Tool or run. */
  foldUnresolvedTools?: boolean;
  /** Retain live steering messages until the display turn hands off to native history. */
  activeRunId?: string | null;
  showProcessTurnStatus?: boolean;
  liveRunExecution?: RunProcessSummary;
}

function steerTarget(item: VisibleTimelineItem): string | null {
  return item.kind === 'history-message' ? readCommittedSteerTargetRunId(item.message) : null;
}

function processRunId(item: SourceTimelineItem, alreadyFolded = false): string | null {
  if (item.kind === 'live-process')
    return item.origin === 'persisted' && item.item.status !== 'running' ? item.item.runId : null;
  if (item.kind === 'history-message') {
    const target = steerTarget(item);
    if (target) return alreadyFolded ? target : null;
    if (!canFold(item) || item.runReceiptId || (!alreadyFolded && nativeAnswerSource(item))) return null;
    return readActiveTurnMessageRunId(item.message);
  }
  if (item.kind === 'process-summary' && canFold(item, alreadyFolded)) {
    const id = item.items[0]?.runId;
    return id && item.items.every(process => process.runId === id) ? id : null;
  }
  if ((item.kind === 'progress-receipt' || item.kind === 'question-presentation') &&
      item.item.status !== 'running') return item.item.runId;
  return null;
}

function adjacentProcessRunId(item: VisibleTimelineItem): string | null {
  if (item.kind !== 'completed-process') return processRunId(item);
  const id = item.items[0] && processRunId(item.items[0], true);
  return id && item.items.every(child => processRunId(child, true) === id) ? id : null;
}

function belongsToRun(item: SourceTimelineItem, runId: string): boolean {
  switch (item.kind) {
    case 'history-message':
      return (steerTarget(item) ?? item.nativeRunId) === runId;
    case 'content':
      return item.nativeRunId === runId;
    case 'process-summary':
      return item.items.length > 0 && item.items.every(process => process.nativeRunId === runId);
    case 'live-process':
    case 'progress-receipt':
    case 'question-presentation':
      return item.item.nativeRunId === runId;
    default:
      return false;
  }
}

export function attachProcessExecutions(rows: VisibleTimelineRow[], live?: RunProcessSummary): void {
  for (let index = rows.length - 1; index > 0; index -= 1) {
    const { item } = rows[index];
    const execution = item.kind === 'history-message' && item.runExecution && ordinaryAssistantText(item)
      ? item.runExecution
      : item.kind === 'content' && item.nativeRunId === live?.runId ? live : undefined;
    if (!execution) continue;
    const source = nativeAnswerSource(item);
    if (item.kind === 'content' && !source) continue;

    // One native answer can have several visible text segments. Only those
    // segments may sit between the process disclosure and the receipt owner.
    let preceding = index - 1;
    while (source && preceding >= 0) {
      const sibling = rows[preceding].item;
      if ((sibling.kind !== 'history-message' && sibling.kind !== 'content') ||
          sibling.nativeRunId !== execution.runId || nativeAnswerSource(sibling)?.key !== source.key) break;
      preceding -= 1;
    }
    const group = rows[preceding];
    if (group?.item.kind !== 'completed-process' || group.item.execution ||
        !group.item.items.every(child => belongsToRun(child, execution.runId))) continue;

    rows[preceding] = { ...group, item: { ...group.item, execution } };
    if (item.kind === 'content') live = undefined;
  }
}

/** Fold only within the persisted order. A foreign run or a delivered answer stays a boundary. */
function foldSettledSteering(rows: VisibleTimelineRow[], options: ProcessFoldOptions): VisibleTimelineRow[] {
  if (!rows.some(row => steerTarget(row.item))) return rows;
  const result: VisibleTimelineRow[] = [];
  let segment: VisibleTimelineRow[] = [];
  const flushSegment = (protectedTurn = false) => {
    if (!segment.some(row => steerTarget(row.item))) {
      result.push(...segment);
      segment = [];
      return;
    }
    const deliveredAt = new Map<string, number>();
    segment.forEach(({ item }, index) => {
      if (item.kind !== 'history-message') return;
      const answer = nativeAnswerSource(item);
      const message = assistantMessage(item);
      if (answer && (answer.explicitFinal || item.runState === 'completed' ||
          (message?.stopReason ?? message?.stop_reason) === 'stop')) {
        deliveredAt.set(answer.runId, index);
      }
    });
    const owners = segment.map(({ item }, index) => {
      if (options.keepVisibleKeys?.has(item.key)) return { runId: null, steer: false };
      const target = steerTarget(item);
      if (!target) return { runId: adjacentProcessRunId(item), steer: false };
      if (item.kind !== 'history-message' || target === options.activeRunId ||
          (protectedTurn && !options.activeRunId) ||
          (!item.steerTargetSettled && (deliveredAt.get(target) ?? -1) <= index)) {
        return { runId: null, steer: false };
      }
      return { runId: target, steer: true };
    });
    for (let start = 0; start < segment.length;) {
      const { runId, steer } = owners[start];
      let end = start + 1;
      let includesSteer = steer;
      while (runId && end < segment.length && owners[end].runId === runId) {
        includesSteer ||= owners[end].steer;
        end += 1;
      }
      const runRows = segment.slice(start, end);
      if (includesSteer) {
        const items = unfoldProcessItems(runRows.map(row => row.item));
        result.push({
          item: { kind: 'completed-process', key: `completed-process:${items[items.length - 1].key}`, items },
          showAvatar: runRows.some(row => row.showAvatar),
          showFooter: false,
        });
      } else {
        result.push(...runRows);
      }
      start = end;
    }
    segment = [];
  };
  for (const row of rows) {
    const { item } = row;
    if (item.kind === 'phase-boundary' || (item.kind === 'history-message' &&
        unwrapToolMessage(item.message)?.role === 'user' && !steerTarget(item))) {
      flushSegment();
      result.push(row);
    } else {
      segment.push(row);
    }
  }
  flushSegment(options.protectTrailingTurn);
  return result;
}

/** Presentation only: user/phase boundaries group rows without claiming a run outcome. */
export function foldCompletedProcessRows(
  rows: readonly VisibleTimelineRow[],
  options: ProcessFoldOptions = {},
): VisibleTimelineRow[] {
  const result: VisibleTimelineRow[] = [];
  const questionSummaryRows = new Set<VisibleTimelineRow>();
  const reopenedGroups = new Map<string, VisibleTimelineRow>();
  const processGroup = (
    items: readonly SourceTimelineItem[],
    showAvatar: boolean,
    anchor = items[items.length - 1].key,
  ): VisibleTimelineRow => {
    const key = `completed-process:${anchor}`;
    const previous = reopenedGroups.get(key);
    if (previous?.item.kind === 'completed-process' && previous.showAvatar === showAvatar) {
      const previousItems = previous.item.items;
      if (previousItems.length === items.length && items.every((item, index) => item === previousItems[index])) {
        return previous;
      }
    }
    return { item: { kind: 'completed-process', key, items }, showAvatar, showFooter: false };
  };
  let turn: VisibleTimelineRow[] = [];
  const flushTurn = (protectedTurn = false) => {
    let finalIndex = -1;
    for (let index = turn.length - 1; index >= 0; index -= 1) {
      const item = turn[index].item;
      const message = item.kind === 'content'
        ? { role: 'assistant', content: item.item.text }
        : assistantMessage(item);
      // Media and delivery directives do not count as the last visible reply.
      if (message && normalizeMessage(message).content.some(block =>
        block.type === 'text' && Boolean(block.text?.trim()),
      )) {
        finalIndex = index;
        break;
      }
    }
    const final = turn[finalIndex]?.item;
    if (
      !final ||
      protectedTurn ||
      (final.kind === 'history-message'
        ? final.runState === 'running'
        : final.kind !== 'content' || final.item.status !== 'completed')
    ) {
      for (const row of turn) {
        if (isSettledProcessSummary(row.item) && !options.keepVisibleKeys?.has(row.item.key)) {
          questionSummaryRows.add(row);
        }
        result.push(row);
      }
      turn = [];
      return;
    }
    // A human turn can contain several Goal runs. Later bookkeeping must not
    // turn an earlier run's delivered answer into intermediate process text.
    const answerSources = turn.map(row => nativeAnswerSource(row.item));
    const lastAnswerByRun = new Map<string, string>();
    const visibleAnswerSources = new Set<string>();
    for (const source of answerSources) {
      if (!source) continue;
      lastAnswerByRun.set(source.runId, source.key);
      if (source.explicitFinal) visibleAnswerSources.add(source.key);
    }
    for (const source of lastAnswerByRun.values()) visibleAnswerSources.add(source);
    let prefix: VisibleTimelineRow[] = [];
    let lastOrdinaryTextIndex = -1;
    if (options.foldUnresolvedTools) {
      for (let index = turn.length - 1; index >= 0; index -= 1) {
        if (ordinaryAssistantText(turn[index].item)) {
          lastOrdinaryTextIndex = index;
          break;
        }
      }
    }
    const flushPrefix = () => {
      if (prefix.length === 0) return;
      const sourceItems = prefix.map(row => row.item) as SourceTimelineItem[];
      const items = options.foldUnresolvedTools
        ? coalesceAdjacentProcessSummaries(sourceItems).map(item => {
            if (item.kind !== 'process-summary') return item;
            // Keep the same displayed tail when a restored family switches
            // from individual rows to a native-order summary after a result.
            const ordered = projectProcessNesting(item.items).items;
            const tail = ordered[ordered.length - 1];
            const key = tail?.id ? `history-folded-process:${tail.type}:${tail.id}` : item.key;
            return key === item.key ? item : { ...item, key };
          })
        : sourceItems;
      // Older pages can reveal more of the same process before its retained tail.
      result.push(processGroup(items, prefix.some(row => row.showAvatar && !compactionMarker(row.item))));
      prefix = [];
    };
    turn.forEach((row, index) => {
      if (
        options.foldUnresolvedTools &&
        index < lastOrdinaryTextIndex &&
        !protectedProcessKeys.has(row.item.key) &&
        !options.keepVisibleKeys?.has(row.item.key)
      ) {
        const summary = persistedLiveToolSummary(row.item);
        if (summary) row = { ...row, item: summary };
      }
      const answer = answerSources[index];
      if (index < finalIndex && !(answer && visibleAnswerSources.has(answer.key)) &&
        !(row.item.kind === 'history-message' && row.item.runReceiptId) &&
        !options.keepVisibleKeys?.has(row.item.key) &&
        canFold(row.item, options.foldUnresolvedTools)) {
        prefix.push(row);
      } else {
        flushPrefix();
        result.push(row);
      }
    });
    flushPrefix();
    turn = [];
  };
  // Cached question disclosures can rejoin the surrounding process when the
  // final answer arrives. Reuse unchanged rows to keep them in the history lane.
  const sourceRows = rows.flatMap(row => {
    const { item } = row;
    if (item.kind !== 'completed-process') return [row];
    const anchoredByQuestion = item.items.some(child =>
      child.kind === 'question-presentation' && item.key === `completed-process:${child.key}`,
    ) && item.items.every(child => child.kind === 'question-presentation' || isSettledProcessSummary(child));
    if (!anchoredByQuestion && !(options.foldUnresolvedTools && item.items.some(hasUnresolvedTool))) return [row];
    reopenedGroups.set(item.key, row);
    return item.items.map((child, index) => ({
      item: child,
      showAvatar: index === 0 && row.showAvatar,
      showFooter: false,
    }));
  });
  const protectedProcessKeys = new Set<string>();
  if (options.foldUnresolvedTools && options.protectTrailingTurn) {
    let start = 0;
    sourceRows.forEach((row, index) => {
      if (row.item.kind === 'phase-boundary' ||
        (row.item.kind === 'history-message' &&
          unwrapToolMessage(row.item.message)?.role === 'user')) start = index;
    });
    // System/error delivery can flush a rendering segment without ending the
    // active human turn. Only user/phase boundaries release that protection.
    for (const row of sourceRows.slice(start)) protectedProcessKeys.add(row.item.key);
  }
  for (const row of sourceRows) {
    if (
      row.item.kind === 'phase-boundary' ||
      (row.item.kind === 'history-message' &&
        !assistantMessage(row.item) &&
        !compactionMarker(row.item))
    ) {
      flushTurn();
      result.push(row);
    } else {
      turn.push(row);
    }
  }
  flushTurn(options.protectTrailingTurn);
  // Even without final text, an ended question can group adjacent archived
  // Thinking/Tool summaries. While waiting, a question can fold on its own.
  // Apply exact-run steering before broader question grouping.
  const questionRows = foldSettledSteering(result, options);
  const folded: VisibleTimelineRow[] = [];
  const appendQuestionGroup = (start: number, end: number, anchor: string) => {
    const group = questionRows.slice(start, end);
    folded.push(processGroup(
      group.map(row => row.item as SourceTimelineItem),
      group.some(row => row.showAvatar),
      anchor,
    ));
  };
  for (let start = 0; start < questionRows.length;) {
    let end = start;
    let lastQuestionKey: string | undefined;
    let hasSettledQuestion = false;
    for (; end < questionRows.length; end += 1) {
      const row = questionRows[end];
      const { item } = row;
      if (item.kind === 'question-presentation') {
        lastQuestionKey = item.key;
        hasSettledQuestion ||= item.item.status !== 'running';
      } else if (!questionSummaryRows.has(row)) break;
    }
    if (lastQuestionKey !== undefined && hasSettledQuestion) {
      appendQuestionGroup(start, end, lastQuestionKey);
      start = end;
      continue;
    }
    if (end === start) end += 1;
    while (start < end) {
      if (questionRows[start].item.kind !== 'question-presentation') {
        folded.push(questionRows[start]);
        start += 1;
        continue;
      }
      let next = start + 1;
      while (next < end && questionRows[next].item.kind === 'question-presentation') next += 1;
      appendQuestionGroup(start, next, questionRows[next - 1].item.key);
      start = next;
    }
  }
  if (options.showProcessTurnStatus) attachProcessExecutions(folded, options.liveRunExecution);
  return folded;
}

export function unfoldProcessItems(items: readonly VisibleTimelineItem[]): SourceTimelineItem[] {
  return items.flatMap(item => (item.kind === 'completed-process' ? [...item.items] : [item]));
}
