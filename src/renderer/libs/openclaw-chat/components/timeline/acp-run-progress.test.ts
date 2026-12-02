import { expect, test } from 'vitest';

import type { AcpRunProgressSnapshot } from '@/libs/openclaw-chat/gateway/execution/acp-run-progress';
import { beginAssistantTurn, createChatTranscriptState } from '@/libs/openclaw-chat/model/chat-transcript-state';
import type {
  ContentTimelineItem,
  LiveProcessTimelineItem,
  TerminalTimelineItem,
} from '@/libs/openclaw-chat/model/timeline/project-turn-items';
import { projectTurnItems } from '@/libs/openclaw-chat/model/timeline/project-turn-items';

import {
  projectAcpRunProgress,
  suppressAlreadyPresentedAcpTools,
} from './acp-run-progress';

const reply: ContentTimelineItem = {
  kind: 'content', key: 'reply', nativeRunId: 'client-run',
  item: {
    type: 'content', id: 'reply', runId: 'client-run', text: 'Earlier visible reply',
    status: 'streaming', sourceMode: 'delta', firstSeq: 1, lastSeq: 1, startedAt: 1, updatedAt: 1,
  },
};

test('hands an observation over only to a matching displayed run and call', () => {
  const callId = 'acp-tool:39e96982-12f5-46ec-ae89-76597e68c36e:1';
  const first = { id: 1, toolCallId: callId, kind: 'read', status: 'completed' } as const;
  const second = {
    ...first, id: 2, toolCallId: 'acp-tool:39e96982-12f5-46ec-ae89-76597e68c36e:2',
  };
  const progress: AcpRunProgressSnapshot = {
    runId: 'native-run', clientRunId: 'client-run', tools: [first, second],
  };
  const nativeTool: LiveProcessTimelineItem = {
    kind: 'live-process', key: 'native-tool',
    item: {
      type: 'tool', id: 'tool', runId: 'native-run', toolCallId: callId, name: 'read',
      status: 'completed', firstSeq: 1, lastSeq: 1, startedAt: 1, updatedAt: 1,
    },
  };
  const wrongRun: LiveProcessTimelineItem = {
    ...nativeTool, item: { ...nativeTool.item, runId: 'other-run' },
  };
  expect(suppressAlreadyPresentedAcpTools(progress, [wrongRun], [])).toBe(progress);
  expect(suppressAlreadyPresentedAcpTools(progress, [nativeTool], [])?.tools).toEqual([second]);
  expect(suppressAlreadyPresentedAcpTools(progress, [], [{
    ...nativeTool, item: { ...nativeTool.item, runId: 'client-run' },
  }])?.tools).toEqual([second]);
});

test('keeps a tool row key for its call and replaces it when another attempt reuses the ordinal', () => {
  const first: AcpRunProgressSnapshot = {
    runId: 'native-run',
    tools: [{ id: 1, toolCallId: 'attempt-one/call-1', kind: 'read', status: 'in_progress' }],
  };
  const tool = first.tools[0];
  const ongoing = { ...first, tools: [{ ...tool, status: 'completed' as const }] };
  const successor = { ...first, tools: [{ ...tool, toolCallId: 'attempt-two/call-1' }] };
  const [row] = projectAcpRunProgress([], first, null);
  expect(projectAcpRunProgress([], ongoing, null)[0].key).toBe(row.key);
  expect(projectAcpRunProgress([], successor, null)[0].key).not.toBe(row.key);
});

test('places each managed ACP Tool after its own Thinking segment without changing the native turn', () => {
  const state = createChatTranscriptState();
  const turn = beginAssistantTurn(state, { runId: 'client-run', startedAt: 1 }, {
    now: () => 1, createId: prefix => `${prefix}-test`,
  });
  for (const index of [1, 2]) {
    turn.items.push({
      type: 'thinking', id: `thinking-${index}`, thinkingItemId: `native-thinking-${index}`,
      runId: turn.runId, text: `Step ${index}`, status: 'completed',
      firstSeq: index, lastSeq: index, startedAt: index, updatedAt: index,
    });
  }
  const progress: AcpRunProgressSnapshot = {
    runId: 'native-run', clientRunId: turn.runId,
    tools: [
      { id: 1, toolCallId: 'first-call', kind: 'read', status: 'completed', afterThinkingItemId: 'native-thinking-1' },
      { id: 2, toolCallId: 'second-call', kind: 'edit', status: 'in_progress', afterThinkingItemId: 'native-thinking-2' },
    ],
  };
  const nativeTimeline = projectTurnItems(turn);
  const displayed = projectAcpRunProgress(nativeTimeline, progress, turn);
  expect(displayed).toMatchObject([
    { kind: 'live-process', item: { type: 'thinking', text: 'Step 1' } },
    { kind: 'live-process', item: { type: 'tool', toolCallId: 'first-call' } },
    { kind: 'live-process', item: { type: 'thinking', text: 'Step 2' } },
    { kind: 'live-process', item: { type: 'tool', toolCallId: 'second-call' } },
  ]);
  expect(suppressAlreadyPresentedAcpTools(progress, [], displayed)?.tools).toEqual([]);
  expect(projectAcpRunProgress(nativeTimeline, { ...progress, clientRunId: 'another-run' }, turn))
    .toBe(nativeTimeline);
  expect(nativeTimeline.map(row => row.kind)).toEqual(['live-process', 'live-process']);
  expect(turn.items.map(item => item.type)).toEqual(['thinking', 'thinking']);
  expect(turn.toolById.size).toBe(0);

  turn.items.push(reply.item);
  const folded = projectTurnItems(turn);
  const updated: AcpRunProgressSnapshot = {
    ...progress,
    tools: [
      { ...progress.tools[0], status: 'in_progress' },
      { ...progress.tools[1], status: 'failed' },
    ],
  };
  expect(projectAcpRunProgress(folded, updated, turn)).toMatchObject([
    { kind: 'process-summary', key: folded[0].key, toolCount: 0,
      items: [{ type: 'thinking', text: 'Step 1' }] },
    { kind: 'live-process', item: { type: 'tool', toolCallId: 'first-call', status: 'running' } },
    { kind: 'process-summary', toolCount: 1, errorCount: 1, items: [
      { type: 'thinking', text: 'Step 2' },
      { type: 'tool', toolCallId: 'second-call', status: 'failed' },
    ] },
    reply,
  ]);
});

test.each([undefined, 'missing-thinking'])('keeps tool order when an earlier Thinking anchor is %s', earlierAnchor => {
  const turn = { runId: 'client-run', status: 'running' } as const;
  const thought: LiveProcessTimelineItem = {
    kind: 'live-process', key: 'thought',
    item: {
      type: 'thinking', id: 'thought', thinkingItemId: 'known-thinking',
      runId: turn.runId, status: 'completed', text: 'Consider the read result',
      firstSeq: 2, lastSeq: 2, startedAt: 2, updatedAt: 2,
    },
  };
  const progress: AcpRunProgressSnapshot = {
    runId: 'native-run', clientRunId: turn.runId,
    tools: [
      { id: 1, toolCallId: 'first-call', kind: 'read', status: 'completed', afterThinkingItemId: earlierAnchor },
      { id: 2, toolCallId: 'second-call', kind: 'read', status: 'in_progress', afterThinkingItemId: 'known-thinking' },
    ],
  };
  expect(projectAcpRunProgress([thought], progress, turn)).toMatchObject([
    thought,
    { kind: 'live-process', item: { type: 'tool', toolCallId: 'first-call' } },
    { kind: 'live-process', item: { type: 'tool', toolCallId: 'second-call' } },
  ]);
});

test('keeps later ACP thinking and tools after the reply until the adapter publishes more output', () => {
  const turn = { runId: 'client-run', status: 'running' } as const;
  const earlierThinking = { id: 1, text: 'Plan the read', active: false };
  const laterThinking = { id: 3, text: 'Considering the result', active: true };
  const earlierTool = { id: 2, kind: 'read', status: 'completed' } as const;
  const laterTool = { id: 4, kind: 'search', status: 'in_progress' } as const;
  const progress: AcpRunProgressSnapshot = {
    runId: 'native-run', clientRunId: 'client-run',
    thinking: [laterThinking, earlierThinking],
    tools: [earlierTool],
    outputThroughId: 2,
  };
  const beforeReply = [
    { type: 'thinking', text: earlierThinking.text, status: 'completed' },
    { type: 'tool', name: earlierTool.kind, status: 'completed' },
  ];
  expect(projectAcpRunProgress([reply], progress, turn)).toMatchObject([
    { kind: 'process-summary', runId: turn.runId, items: beforeReply },
    reply,
    { kind: 'live-process', item: { type: 'thinking', text: laterThinking.text, status: 'running' } },
  ]);

  const toolStarted: AcpRunProgressSnapshot = {
    ...progress,
    thinking: [earlierThinking, { ...laterThinking, active: false }],
    tools: [earlierTool, laterTool],
  };
  expect(projectAcpRunProgress([reply], toolStarted, turn)).toMatchObject([
    { kind: 'process-summary', runId: turn.runId, items: beforeReply },
    reply,
    { kind: 'live-process', item: { type: 'thinking', text: laterThinking.text, status: 'completed' } },
    { kind: 'live-process', item: { type: 'tool', name: laterTool.kind, status: 'running' } },
  ]);

  const outputContinued: AcpRunProgressSnapshot = {
    ...toolStarted,
    tools: [earlierTool, { ...laterTool, status: 'completed' }],
    outputThroughId: 4,
  };
  expect(projectAcpRunProgress([reply], outputContinued, turn)).toMatchObject([
    { kind: 'process-summary', runId: turn.runId, items: [
      ...beforeReply,
      { type: 'thinking', text: laterThinking.text, status: 'completed' },
      { type: 'tool', name: laterTool.kind, status: 'completed' },
    ] },
    reply,
  ]);
});

test('a retired ACP tool can join the exact final reply without claiming an unfinished outcome', () => {
  const progress: AcpRunProgressSnapshot = {
    runId: 'native-run', clientRunId: 'client-run', retired: true,
    tools: [
      { id: 1, kind: 'read', status: 'completed' },
      { id: 2, kind: 'execute', status: 'in_progress' },
    ],
  };
  const timeline = [reply];

  expect(projectAcpRunProgress(timeline, progress, { runId: 'another-run', status: 'final' })).toBe(timeline);
  expect(projectAcpRunProgress([], progress, { runId: 'client-run', status: 'final' })).toMatchObject([
    { kind: 'process-summary', runId: 'client-run', toolCount: 1,
      items: [{ type: 'tool', name: 'read', status: 'completed' }] },
  ]);
});

test('shows retired ACP tools before the exact terminal when the turn has no reply', () => {
  const terminal: TerminalTimelineItem = {
    kind: 'terminal', key: 'terminal',
    item: {
      ...reply.item,
      type: 'terminal', id: 'terminal', status: 'error', message: 'Connection interrupted',
    },
  };
  const earlierTerminal: TerminalTimelineItem = {
    ...terminal, key: 'earlier', item: { ...terminal.item, runId: 'earlier-run' },
  };
  const progress: AcpRunProgressSnapshot = {
    runId: 'native-run', clientRunId: 'client-run', retired: true,
    tools: [{ id: 1, kind: 'read', status: 'completed' }],
  };
  expect(projectAcpRunProgress([earlierTerminal, terminal], progress, {
    runId: 'client-run', status: 'error',
  })).toMatchObject([
    earlierTerminal,
    { kind: 'process-summary', runId: 'client-run', toolCount: 1 },
    terminal,
  ]);
});
