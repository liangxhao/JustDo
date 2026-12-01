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
import type { ActiveTurnTimelineItem } from '@/libs/openclaw-chat/model/timeline/project-turn-items';

function toToolItem(nativeRunId: string, runId: string, tool: AcpRunToolProgress): ToolItem {
  const id = `acp-tool:${JSON.stringify([nativeRunId, tool.id])}`;
  const observedStatus = tool.status === 'in_progress' ? 'running' : tool.status;
  return {
    type: 'tool',
    id,
    runId,
    toolCallId: id,
    name: tool.kind === 'execute' ? 'exec' : tool.kind === 'other' ? 'tool' : tool.kind,
    status: observedStatus === 'pending' ? 'running' : observedStatus,
    presentation: { observedStatus, title: tool.title, observedTarget: tool.target },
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

export function projectAcpRunProgress(
  timeline: ActiveTurnTimelineItem[],
  progress: AcpRunProgressSnapshot | null,
  activeTurn: Pick<AssistantTurn, 'runId' | 'status'> | null,
): ActiveTurnTimelineItem[] {
  if (!progress || (!progress.thinking?.length && !progress.tools.length)) return timeline;
  const matchingTurn =
    activeTurn &&
    (activeTurn.runId === progress.runId || activeTurn.runId === progress.clientRunId);
  if ((progress.retired || activeTurn?.status === 'running') && !matchingTurn) return timeline;
  const displayRunId = matchingTurn ? activeTurn.runId : progress.runId;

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
    ...progress.tools
      .filter(tool => !progress.retired || tool.status === 'completed' || tool.status === 'failed')
      .map(tool => ({ order: tool.id, item: toToolItem(progress.runId, displayRunId, tool) })),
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
    rows.push({
      kind: 'process-summary',
      key: `acp-process:${settled[0].id}`,
      runId: displayRunId,
      items: settled,
      thinkingCount: settled.filter(item => item.type === 'thinking').length,
      toolCount: settled.filter(item => item.type === 'tool').length,
      errorCount: settled.filter(tool => tool.status === 'failed').length,
      interruptedCount: 0,
    });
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
