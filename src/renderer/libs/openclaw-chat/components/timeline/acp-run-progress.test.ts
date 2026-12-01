import { expect, test } from 'vitest';

import type { AcpRunProgressSnapshot } from '@/libs/openclaw-chat/gateway/execution/acp-run-progress';
import type {
  ContentTimelineItem,
  TerminalTimelineItem,
} from '@/libs/openclaw-chat/model/timeline/project-turn-items';

import { projectAcpRunProgress } from './acp-run-progress';

const reply: ContentTimelineItem = {
  kind: 'content', key: 'reply', nativeRunId: 'client-run',
  item: {
    type: 'content', id: 'reply', runId: 'client-run', text: 'Earlier visible reply',
    status: 'streaming', sourceMode: 'delta', firstSeq: 1, lastSeq: 1, startedAt: 1, updatedAt: 1,
  },
};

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
