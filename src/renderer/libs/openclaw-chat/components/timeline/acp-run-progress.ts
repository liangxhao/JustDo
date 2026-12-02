import type {
  AcpRunProgressSnapshot,
  AcpRunThinkingProgress,
  AcpRunToolProgress,
} from '@/libs/openclaw-chat/gateway/execution/acp-run-progress';
import type {
  AssistantTurn,
  ThinkingItem,
  ToolItem,
} from '@/libs/openclaw-chat/model/chat-transcript-state';
import { nativeAnswerSource } from '@/libs/openclaw-chat/model/timeline/completed-process';
import type { PersistedTimelineItem } from '@/libs/openclaw-chat/model/timeline/project-history-timeline';
import type { ActiveTurnTimelineItem, ProcessSummaryTimelineItem } from '@/libs/openclaw-chat/model/timeline/project-turn-items';

export function suppressAlreadyPresentedAcpTools(
  progress: AcpRunProgressSnapshot | null,
  history: readonly PersistedTimelineItem[],
  active: readonly ActiveTurnTimelineItem[],
): AcpRunProgressSnapshot | null {
  if (!progress?.tools.some(tool => tool.toolCallId)) return progress;
  const presented = new Set<string>();
  const remember = (item: ThinkingItem | ToolItem) => {
    if (item.type === 'tool' &&
      (item.runId === progress.runId || item.runId === progress.clientRunId))
      presented.add(item.toolCallId);
  };
  for (const timeline of [history, active]) {
    for (const item of timeline) {
      if (item.kind === 'process-summary') item.items.forEach(remember);
      else if (item.kind === 'live-process' || item.kind === 'progress-receipt' ||
        item.kind === 'plan-presentation' || item.kind === 'question-presentation') remember(item.item);
    }
  }
  const tools = progress.tools.filter(tool => !tool.toolCallId || !presented.has(tool.toolCallId));
  return tools.length === progress.tools.length ? progress : { ...progress, tools };
}

function toToolItem(nativeRunId: string, runId: string, tool: AcpRunToolProgress): ToolItem {
  const id = `acp-tool:${JSON.stringify([nativeRunId, tool.toolCallId ?? tool.id])}`;
  const observedStatus = tool.status === 'in_progress' ? 'running' : tool.status;
  return {
    type: 'tool',
    id,
    runId,
    toolCallId: tool.toolCallId ?? id,
    name: tool.kind === 'execute' ? 'exec' : tool.kind === 'other' ? 'tool' : tool.kind,
    status: observedStatus === 'pending' ? 'running' : observedStatus,
    presentation: {
      observedStatus, title: tool.title, observedTarget: tool.target,
      observedRunId: tool.toolCallId ? nativeRunId : undefined,
    },
    ...(tool.input !== undefined ? { input: tool.input } : {}),
    // Snapshots carry no native timing or sequence. These rows only enter the
    // display projection after the native turn and outcome have been composed.
    firstSeq: 0,
    lastSeq: 0,
    startedAt: 0,
    updatedAt: 0,
  };
}

function toThinkingItem(nativeRunId: string, runId: string, segment: AcpRunThinkingProgress): ThinkingItem {
  return {
    type: 'thinking',
    id: `acp-thinking:${JSON.stringify([nativeRunId, segment.id])}`,
    runId,
    status: segment.active ? 'running' : 'completed',
    text: segment.text,
    observed: true,
    firstSeq: 0,
    lastSeq: 0,
    startedAt: 0,
    updatedAt: 0,
  };
}

function summarizeProcess(
  items: Array<ThinkingItem | ToolItem>,
  key: string,
  runId: string,
): ProcessSummaryTimelineItem {
  return {
    kind: 'process-summary', key, runId, items,
    thinkingCount: items.filter(item => item.type === 'thinking').length,
    toolCount: items.filter(item => item.type === 'tool').length,
    errorCount: items.filter(item => item.status === 'failed').length,
    interruptedCount: items.filter(item => item.status === 'cancelled' || item.status === 'interrupted').length,
  };
}

/** Insert display-only tools after their exact Thinking items in the already-projected timeline. */
function attachToolsToThinking(
  timeline: ActiveTurnTimelineItem[],
  tools: readonly AcpRunToolProgress[],
  nativeRunId: string,
  displayRunId: string,
): ActiveTurnTimelineItem[] {
  const byAnchor = new Map<string, AcpRunToolProgress[]>();
  for (const tool of tools) {
    if (!tool.afterThinkingItemId || !tool.toolCallId) return timeline;
    const group = byAnchor.get(tool.afterThinkingItemId);
    if (group) group.push(tool);
    else byAnchor.set(tool.afterThinkingItemId, [tool]);
  }
  if (!byAnchor.size) return timeline;

  const toolsAfter = (item: ThinkingItem | ToolItem): ToolItem[] => {
    if (item.type !== 'thinking' || item.runId !== displayRunId || !item.thinkingItemId) return [];
    const group = byAnchor.get(item.thinkingItemId);
    if (!group) return [];
    byAnchor.delete(item.thinkingItemId);
    return group.sort((left, right) => left.id - right.id)
      .map(tool => toToolItem(nativeRunId, displayRunId, tool));
  };

  const rows = timeline.flatMap((row): ActiveTurnTimelineItem[] => {
    if (row.kind === 'live-process') {
      return [row, ...toolsAfter(row.item).map(item => ({ kind: 'live-process' as const, key: item.id, item }))];
    }
    if (row.kind !== 'process-summary' || row.runId !== displayRunId) return [row];
    const fragments: ActiveTurnTimelineItem[] = [];
    let items: Array<ThinkingItem | ToolItem> = [];
    const flush = () => {
      if (!items.length) return;
      const key = fragments.length ? `${row.key}:${items[0].id}` : row.key;
      fragments.push(summarizeProcess(items, key, row.runId));
      items = [];
    };
    for (const item of row.items) {
      items.push(item);
      for (const tool of toolsAfter(item)) {
        if (tool.status === 'running') {
          flush();
          fragments.push({ kind: 'live-process', key: tool.id, item: tool });
        } else items.push(tool);
      }
    }
    if (!fragments.length && items.length === row.items.length) return [row];
    flush();
    return fragments;
  });
  // The ordered fallback keeps calls in report order when an anchor is outside this projection.
  return byAnchor.size === 0 ? rows : timeline;
}

export function projectAcpRunProgress(
  nativeTimeline: ActiveTurnTimelineItem[],
  progress: AcpRunProgressSnapshot | null,
  activeTurn: Pick<AssistantTurn, 'runId' | 'status'> | null,
): ActiveTurnTimelineItem[] {
  if (!progress || (!progress.thinking?.length && !progress.tools.length)) return nativeTimeline;
  const matchingTurn =
    activeTurn &&
    (activeTurn.runId === progress.runId || activeTurn.runId === progress.clientRunId);
  if ((progress.retired || activeTurn?.status === 'running') && !matchingTurn) return nativeTimeline;
  const displayRunId = matchingTurn ? activeTurn.runId : progress.runId;
  const eligibleTools = progress.retired
    ? progress.tools.filter(tool => tool.status === 'completed' || tool.status === 'failed')
    : progress.tools;
  const timeline = matchingTurn
    ? attachToolsToThinking(nativeTimeline, eligibleTools, progress.runId, displayRunId)
    : nativeTimeline;
  const tools = timeline === nativeTimeline ? eligibleTools : [];

  let terminalIndex = -1;
  let replyIndex = timeline.length - 1;
  for (; replyIndex >= 0; replyIndex -= 1) {
    const item = timeline[replyIndex];
    if (
      terminalIndex < 0 && item.kind === 'terminal' && item.item.runId === displayRunId &&
      item.item.status === activeTurn?.status
    ) terminalIndex = replyIndex;
    if (item.kind === 'content' && item.nativeRunId === displayRunId && !item.item.preambleItemId)
      break;
  }

  const nativeThinkingVisible =
    progress.thinking?.length && timeline.some(item => {
      if (item.kind === 'live-process')
        return item.item.type === 'thinking' && item.item.runId === displayRunId;
      return (
        item.kind === 'process-summary' &&
        item.items.some(part => part.type === 'thinking' && part.runId === displayRunId)
      );
    });
  const ordered = [
    ...tools.map(tool => ({ order: tool.id, item: toToolItem(progress.runId, displayRunId, tool) })),
    ...(nativeThinkingVisible ? [] : (progress.thinking ?? [])).map(segment => ({
      order: segment.id,
      item: toThinkingItem(progress.runId, displayRunId, segment),
    })),
  ].sort((left, right) => left.order - right.order);
  if (!ordered.length) return timeline;

  const rows: ActiveTurnTimelineItem[] = [];
  const afterReply: ActiveTurnTimelineItem[] = [];
  const outputBoundary = replyIndex >= 0 ? progress.outputThroughId : undefined;
  let settled: Array<ThinkingItem | ToolItem> = [];
  const flushSummary = () => {
    if (!settled.length) return;
    rows.push(summarizeProcess(settled, `acp-process:${settled[0].id}`, displayRunId));
    settled = [];
  };
  for (const { order, item } of ordered) {
    if (outputBoundary !== undefined && order > outputBoundary) {
      afterReply.push({ kind: 'live-process', key: item.id, item });
    } else if ((replyIndex >= 0 || progress.retired) && item.status !== 'running') {
      settled.push(item);
    } else {
      flushSummary();
      rows.push({ kind: 'live-process', key: item.id, item });
    }
  }
  flushSummary();

  const waitingIndex = timeline.findIndex(item => item.kind === 'waiting' || item.kind === 'waiting-status');
  const boundaryIndex = terminalIndex >= 0 ? terminalIndex : waitingIndex;
  const insertionIndex = replyIndex >= 0 ? replyIndex : boundaryIndex;
  const index = insertionIndex < 0 ? timeline.length : insertionIndex;
  const afterReplyIndex = boundaryIndex > index ? boundaryIndex : timeline.length;
  return [
    ...timeline.slice(0, index), ...rows, ...timeline.slice(index, afterReplyIndex),
    ...afterReply, ...timeline.slice(afterReplyIndex),
  ];
}

export function attachRetiredAcpTools(
  timeline: readonly PersistedTimelineItem[],
  progress: AcpRunProgressSnapshot,
): readonly PersistedTimelineItem[] {
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const item = timeline[index];
    if (item.kind === 'phase-boundary') break;
    if (item.kind !== 'history-message') continue;
    const answer = nativeAnswerSource(item);
    if (!answer || (answer.runId !== progress.runId && answer.runId !== progress.clientRunId)) break;
    const summaries = projectAcpRunProgress([], progress, { runId: answer.runId, status: 'final' })
      .filter((row): row is ProcessSummaryTimelineItem => row.kind === 'process-summary');
    if (summaries.length) return [...timeline.slice(0, index), ...summaries, ...timeline.slice(index)];
    break;
  }
  return timeline;
}
