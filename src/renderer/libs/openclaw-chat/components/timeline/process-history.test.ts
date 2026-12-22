/** @vitest-environment jsdom */

import '../justdo-chat';

import { within } from '@testing-library/react';
import { html, render } from 'lit';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { ChatController } from '../../gateway/chat-controller';
import type { AssistantTurn } from '../../model/chat-transcript-state';
import type { GatewayMessage } from '../../types';
import type { JustDoChatElement } from '../justdo-chat';
import { renderCompletedProcess } from './completed-process';
import { materializeDisclosureContents } from './disclosure-content';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('keeps live process rows until visible Content arrives, even if native history arrives first', async () => {
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  const base = { runId: 'active-run', firstSeq: 1, lastSeq: 2, startedAt: 1_000, updatedAt: 2_000 };
  const thinking = { ...base, id: 'thought', type: 'thinking', status: 'completed', text: 'Checking.' } as const;
  const tool = { ...base, id: 'tool', type: 'tool', toolCallId: 'call', name: 'exec', status: 'running' } as const;
  const turn: AssistantTurn = {
    id: 'active-turn', runId: base.runId, sessionId: 'session', sessionKey: 'session',
    lifecycleGeneration: null, lastAgentSeq: 2, startedAt: 1_000,
    status: 'running', toolById: new Map([[tool.toolCallId, tool]]), items: [thinking, tool],
  };
  chat.messages = [
    { role: 'user', content: 'Run a check.' },
    { role: 'assistant', __openclaw: { id: 'native-call', runId: base.runId }, content: [
      { type: 'thinking', thinking: thinking.text },
      { type: 'toolCall', id: tool.toolCallId, name: tool.name },
    ] },
    { role: 'toolResult', __openclaw: { id: 'native-result', runId: base.runId },
      toolCallId: tool.toolCallId, toolName: tool.name, content: 'Done.' },
  ];
  chat.activeTurn = turn;
  document.body.append(chat);
  await chat.updateComplete;
  const root = chat.shadowRoot!;
  const summaries = () => [...root.querySelectorAll<HTMLDetailsElement>('.process-summary-group')];
  const liveIds = () => [...root.querySelectorAll<HTMLElement>('[data-live-process-id]')]
    .map(row => row.dataset.liveProcessId);
  const toolRow = root.querySelector('[data-live-process-id="tool"]');
  expect(liveIds()).toEqual(['thought', 'tool']);
  expect(summaries()).toHaveLength(0);
  expect(root.querySelector('[data-live-process-id="thought"] .chat-thinking--streaming')).toBeNull();

  const completed = { ...tool, status: 'completed', output: 'Done.' } as const;
  const completedTurn = { ...turn, toolById: new Map([[tool.toolCallId, completed]]) };
  chat.activeTurn = { ...completedTurn, items: [thinking, completed] };
  await chat.updateComplete;
  expect(root.querySelector('[data-live-process-id="tool"]')).toBe(toolRow);
  expect(liveIds()).toEqual(['thought', 'tool']);
  expect(summaries()).toHaveLength(0);

  const toolSummary = toolRow!.querySelector<HTMLElement>('summary')!;
  toolSummary.focus();
  expect(root.activeElement).toBe(toolSummary);

  const reply = { ...base, id: 'reply', type: 'content', status: 'streaming',
    sourceMode: 'snapshot', text: 'The check passed.' } as const;
  const nextThought = { ...thinking, id: 'next-thought', text: 'Verifying the result.' };
  chat.activeTurn = { ...completedTurn, items: [thinking, completed, reply, nextThought] };
  await chat.updateComplete;
  expect(root.textContent).toContain(reply.text);
  expect(liveIds()).toEqual(['next-thought']);
  expect(summaries()).toHaveLength(1);
  const firstSummary = summaries()[0];
  expect(firstSummary.open).toBe(false);
  expect(root.activeElement).toBe(
    within(firstSummary).getByRole('button', { name: 'Thinking 1 Tool 1', expanded: false }),
  );
  expect(root.querySelector('.completed-process')).toBeNull();

  chat.activeTurn = { ...completedTurn, items: [
    thinking, completed, reply, nextThought, { ...reply, id: 'follow-up', text: 'Verification complete.' },
  ] };
  await chat.updateComplete;
  expect(liveIds()).toEqual([]);
  expect(summaries()).toHaveLength(2);
  expect(summaries()[0]).toBe(firstSummary);
  expect(root.textContent).toContain('Verification complete.');
});

test('animates a newly settled live process without opening it or replacing the final answer', async () => {
  vi.stubGlobal('CSS', { supports: () => true });
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
    return DOMRect.fromRect({ x: 0, y: 10, width: 600,
      height: this.tagName === 'SUMMARY' || this.classList.contains('completed-process') ? 32 : 160 });
  });
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  const base = { runId: 'live-run', firstSeq: 1, lastSeq: 2, startedAt: 1_000, updatedAt: 2_000 };
  const turn: AssistantTurn = {
    id: 'live-turn', runId: 'live-run', sessionId: 'session', sessionKey: 'session',
    lifecycleGeneration: null, lastAgentSeq: 2, startedAt: 1_000,
    status: 'running', toolById: new Map(),
    items: [
      { ...base, id: 'reasoning', type: 'thinking', status: 'completed', text: 'Checking.' },
      { ...base, id: 'answer', type: 'content', status: 'completed', text: 'Final answer.', sourceMode: 'snapshot' },
    ],
  };
  chat.activeTurn = turn;
  document.body.append(chat);
  await chat.updateComplete;
  expect(chat.shadowRoot!.querySelector('.completed-process')).toBeNull();
  const answer = chat.shadowRoot!.querySelector('[data-message-disclosure-owner*="answer"]');
  expect(answer).not.toBeNull();

  chat.activeTurn = { ...turn, status: 'final', endedAt: 3_000 };
  await chat.updateComplete;
  const process = chat.shadowRoot!.querySelector<HTMLDetailsElement>('.completed-process')!;
  expect(process.open).toBe(false);
  expect(process.hasAttribute('data-process-auto-fold')).toBe(true);
  expect(chat.shadowRoot!.textContent).toContain('Final answer.');
  expect(process.querySelector('.process-summary')).toBeNull();
  expect(answer!.isConnected).toBe(true);

  chat.requestUpdate();
  await chat.updateComplete;
  expect(process.hasAttribute('data-process-auto-fold')).toBe(true);
  process.querySelector('summary')!.click();
  expect(process.open).toBe(true);
  expect(process.hasAttribute('data-process-auto-fold')).toBe(false);
  chat.requestUpdate();
  await chat.updateComplete;
  expect(process.open).toBe(true);
});

test.each([true, false])('retains a focused tool through history takeover of the same run (%s)', async sameRun => {
  const controller = new ChatController();
  const sessionKey = 'agent:main:process-takeover';
  const sessionId = 'physical-process-takeover';
  controller.state.sessionKey = controller.state.transcript.sessionKey = sessionKey;
  controller.state.currentSessionId = controller.state.transcript.sessionId = sessionId;
  controller.state.initialHistoryReady = true;

  const runId = 'active-run';
  const historyRunId = sameRun ? runId : 'other-run';
  const base = { runId, firstSeq: 1, lastSeq: 2, startedAt: 4_000, updatedAt: 5_000 };
  const tool = {
    ...base, id: 'live-check', type: 'tool', toolCallId: 'check-call', name: 'exec',
    status: 'completed', input: { command: 'echo ready' }, output: 'ready',
  } as const;
  const answer = { ...base, id: 'live-answer', type: 'content', status: 'completed',
    sourceMode: 'snapshot', text: 'The check passed.' } as const;
  const user: GatewayMessage = {
    role: 'user', content: 'Run a check.', __openclaw: { id: 'question', runId },
  };
  (controller as unknown as {
    setCurrentSessionMessages(messages: GatewayMessage[], options: { resetLoadedHistory: boolean }): void;
  }).setCurrentSessionMessages([user], { resetLoadedHistory: true });
  controller.state.transcript.activeTurn = {
    id: 'active-turn', runId, sessionKey, sessionId, lifecycleGeneration: null,
    lastAgentSeq: 2, startedAt: base.startedAt, endedAt: base.updatedAt, status: 'final',
    toolById: new Map([[tool.toolCallId, tool]]), items: [tool, answer],
  };

  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.controller = controller;
  document.body.append(chat);
  try {
    await chat.historyRenderComplete;
    const root = chat.shadowRoot!;
    const outerGroup = () => root.querySelector<HTMLDetailsElement>('.completed-process')!;
    const toolDetails = () => root.querySelector<HTMLDetailsElement>('details[data-tool-identity]');
    const liveGroup = outerGroup();
    liveGroup.querySelector('summary')!.click();
    liveGroup.querySelector<HTMLElement>('[data-process-summary-key]')!.click();
    const liveToolSummary = toolDetails()!.querySelector('summary')!;
    liveToolSummary.click();
    liveToolSummary.focus();
    expect(root.activeElement).toBe(liveToolSummary);
    expect(toolDetails()?.open).toBe(true);

    const authoritative: GatewayMessage[] = [
      user,
      { role: 'assistant', stopReason: 'toolUse', __openclaw: { id: 'history-call', runId: historyRunId },
        content: [{ type: 'toolCall', id: tool.toolCallId, name: tool.name, arguments: tool.input }] },
      { role: 'toolResult', toolCallId: tool.toolCallId, toolName: tool.name, content: tool.output,
        __openclaw: { id: 'history-result', runId: historyRunId } },
      { role: 'assistant', stopReason: 'stop', content: answer.text,
        __openclaw: { id: 'history-answer', runId: historyRunId } },
    ];
    controller.state.client = {
      request: vi.fn().mockResolvedValue({ messages: authoritative, sessionId }), stop: vi.fn(),
    } as never;
    controller.state.connected = true;
    const historyGeneration = controller.state.transcript.historyGeneration;
    expect(await controller.loadHistory(true)).toBe(true);
    await chat.historyRenderComplete;

    expect(controller.state.transcript.activeTurn).toBeNull();
    expect(controller.state.transcript.historyGeneration).toBe(historyGeneration);
    expect(outerGroup()).not.toBe(liveGroup);
    expect(outerGroup().open).toBe(sameRun);
    if (sameRun) {
      expect(toolDetails()?.open).toBe(true);
      expect(root.activeElement).toBe(toolDetails()?.querySelector('summary'));
    } else {
      expect(toolDetails()).toBeNull();
      expect(root.activeElement).toBeNull();
    }
  } finally {
    controller.disconnect();
  }
});

// These structural tests also inspect closed rows. Request their contents through
// the same explicit materialization path used by search; laziness has separate tests.
async function inspectProcessHistory(chat: JustDoChatElement): Promise<void> {
  await chat.updateComplete;
  materializeDisclosureContents(chat.shadowRoot!);
}

test('keeps each delivered native run answer outside the closed process disclosures after Goal continuation', async () => {
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.messages = [
    { role: 'user', content: 'Prepare a result' },
    { role: 'assistant', stopReason: 'stop', __openclaw: { id: 'delivered', runId: 'run-a' }, content: [
      { type: 'thinking', thinking: 'Preparing.' }, { type: 'text', text: 'Delivered result.\n\nSecond paragraph.' },
    ] },
    { role: 'assistant', stopReason: 'toolUse', __openclaw: { id: 'completion-tool', runId: 'run-b' }, content: [
      { type: 'thinking', thinking: 'Recording completion.' }, { type: 'toolCall', id: 'goal-complete', name: 'update_goal' },
    ] },
    { role: 'toolResult', toolCallId: 'goal-complete', toolName: 'update_goal', content: 'Recorded.', __openclaw: { id: 'completion-result', runId: 'run-b' } },
    { role: 'assistant', stopReason: 'stop', __openclaw: { id: 'confirmation', runId: 'run-b' }, content: [
      { type: 'thinking', thinking: 'Finished.' }, { type: 'text', text: 'Completion confirmation.' },
    ] },
  ];
  document.body.append(chat);
  await chat.updateComplete;
  const root = chat.shadowRoot!;
  const answer = root.querySelector('[data-entry-id="delivered"]');
  expect(answer).not.toBeNull();
  expect(answer!.closest('.completed-process')).toBeNull();
  expect(answer!.textContent).toContain('Second paragraph.');
  expect(root.querySelector('[data-entry-id="confirmation"]')!.closest('.completed-process')).toBeNull();
  const disclosures = root.querySelectorAll<HTMLDetailsElement>('.completed-process');
  expect(disclosures).toHaveLength(2);
  disclosures.forEach(disclosure => expect(disclosure.open).toBe(false));
  chat.processSummariesExpanded = true;
  await inspectProcessHistory(chat);
  expect(answer!.isConnected).toBe(true);
  expect(root.querySelectorAll('[data-entry-id="delivered"]')).toHaveLength(1);
});

test('archives historical Yield gaps in a single process disclosure with unknown, non-running indicators', async () => {
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.messages = [
    { role: 'user', content: 'Run the checks' },
    { role: 'assistant', content: [
      { type: 'thinking', thinking: 'Waiting for one check.' },
      { type: 'toolCall', id: 'yield-one', name: 'sessions_yield' },
    ] },
    { role: 'toolResult', toolCallId: 'yield-one', toolName: 'sessions_yield', content: [] },
    { role: 'assistant', content: [
      { type: 'thinking', thinking: 'Waiting for another check.' },
      { type: 'toolCall', id: 'yield-two', name: 'sessions_yield' },
    ] },
    { role: 'toolResult', toolCallId: 'yield-two', toolName: 'sessions_yield', content: [] },
    { role: 'assistant', content: 'Both checks are available.' },
  ];
  document.body.append(chat);
  await chat.updateComplete;
  const root = chat.shadowRoot!;
  expect(root.querySelectorAll('.completed-process')).toHaveLength(1);
  expect(root.textContent).toContain('Both checks are available.');
  chat.processSummariesExpanded = true;
  await inspectProcessHistory(chat);
  expect(root.querySelectorAll('.process-summary__tool-status--unknown')).toHaveLength(2);
  expect(root.querySelector('.process-summary__tool-status--running')).toBeNull();
  expect([...root.querySelectorAll('.process-summary__metric')].map(metric => metric.textContent?.trim().replace(/\s+/g, ' ')))
    .toEqual(['Thinking 2', 'Tool 2']);
});

function createChat(state: 'running' | 'completed' | 'failed' | 'aborted' = 'completed') {
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.messages = [
    {
      role: 'user',
      content: 'inspect',
      timestamp: 1_000,
      __openclaw: { id: 'user', runId: 'run-1' },
    },
    {
      role: 'assistant',
      timestamp: 1_100,
      __openclaw: { id: 'intermediate', runId: 'run-1' },
      content: [
        { type: 'thinking', thinking: 'Inspecting the configuration' },
        { type: 'text', text: 'Intermediate explanation' },
        { type: 'toolCall', id: 'read-1', name: 'read', arguments: { path: 'config.json' } },
      ],
    },
    {
      role: 'toolResult',
      timestamp: 1_200,
      toolCallId: 'read-1',
      toolName: 'read',
      content: [{ type: 'text', text: 'Read successfully' }],
      __openclaw: { id: 'result', runId: 'run-1' },
    },
    {
      role: 'assistant',
      content: 'Final answer\n\nSecond paragraph with **`variable`**.',
      timestamp: 2_000,
      __openclaw: { id: 'final', runId: 'run-1' },
    },
  ] satisfies GatewayMessage[];
  chat.runTimings = [
    {
      id: 'receipt-1',
      rootRunId: 'run-1',
      clientTurnId: 'turn-1',
      sessionId: 'session-1',
      startedAt: 1_000,
      ...(state !== 'running' ? { endedAt: 3_000 } : {}),
      state,
    },
  ];
  document.body.append(chat);
  return chat;
}

describe('completed chat process history', () => {
  test('moves verified elapsed time to the main chat disclosure without replacing its summary or answer', async () => {
    const chat = createChat();
    chat.showProcessTurnStatus = true;
    const timing = {
      ...chat.runTimings[0],
      executionTiming: { startedAt: 1_000, endedAt: 31_000 },
    };
    chat.runTimings = [timing];
    await inspectProcessHistory(chat);

    const root = chat.shadowRoot!;
    const details = root.querySelector<HTMLDetailsElement>('.completed-process')!;
    const trigger = details.querySelector<HTMLElement>('summary')!;
    const label = () => trigger.querySelector('.completed-process__trigger')!.textContent!.trim();
    const answer = root.querySelector('[data-entry-id="final"]')!;
    expect(label()).toBe('处理过程');
    expect(answer.closest('.completed-process')).toBeNull();

    chat.runTimings = [{ ...timing, executionOutcome: 'completed', executionTiming: undefined }];
    await inspectProcessHistory(chat);
    expect(label()).toBe('已完成');

    chat.runTimings = [{ ...timing, executionOutcome: 'completed' }];
    await inspectProcessHistory(chat);
    expect(details.open).toBe(false);
    expect(label()).toBe('已完成，用时 30 秒');
    expect(root.textContent).not.toContain('Worked for 30s');

    trigger.click();
    await inspectProcessHistory(chat);
    expect(details.open).toBe(true);
    expect(label()).toBe('已完成，用时 30 秒');
    expect(details.textContent).toContain('Intermediate explanation');
    expect(root.querySelector('[data-entry-id="final"]')).toBe(answer);
  });

  test('does not attach a reply outcome to a disclosure containing process from a different native run', async () => {
    const chat = createChat();
    chat.showProcessTurnStatus = true;
    chat.messages = [chat.messages[0], {
      role: 'assistant',
      __openclaw: { id: 'other-reasoning', runId: 'other-run' },
      content: [{ type: 'thinking', thinking: 'A different run.' }],
    }, ...chat.messages.slice(1)];
    chat.runTimings = [{ ...chat.runTimings[0], executionOutcome: 'completed' }];
    await inspectProcessHistory(chat);

    const root = chat.shadowRoot!;
    const headers = [...root.querySelectorAll('.completed-process__trigger')];
    expect(headers.map(header => header.textContent?.trim())).toEqual(['处理过程']);
    expect(root.querySelector('[data-entry-id="final"]')?.closest('.completed-process')).toBeNull();
  });

  test.each([false, true])(
    'shows the member reply once when expanding process history (controller: %s)',
    async withController => {
      const reply = 'There is no new information to add to my previous answer.';
      const messages: GatewayMessage[] = [
        {
          role: 'assistant',
          content: 'A public reply from the borrowed source assistant.',
          provider: 'openclaw',
          model: 'delivery-mirror',
          openclawDeliveryMirror: {
            kind: 'channel-final',
            sourceMessageId: 'agent-team:room:discussion:1',
          },
          openclawDelivery: { speakerAgentId: 'main', mediaUrls: [] },
          __openclaw: { id: 'source-public-mirror' },
          __fixturePublicMirror: true,
        },
        {
          role: 'user',
          content: 'Group thread round 2.',
          __fixtureInput: true,
          __openclaw: {
            id: 'group-input',
            transport: { channel: 'agent-team', messageId: 'group-thread:round2' },
          },
        },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Checking the previous answer.' },
            { type: 'text', text: reply },
          ],
          __openclaw: { id: 'member-reply' },
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: reply }],
          provider: 'openclaw',
          model: 'delivery-mirror',
          openclawDeliveryMirror: {
            kind: 'channel-final',
            sourceMessageId: 'agent-team:room:discussion:2',
          },
          openclawDelivery: { speakerAgentId: 'review', mediaUrls: [] },
          __openclaw: { id: 'public-mirror' },
          __fixturePublicMirror: true,
        },
      ];
      const chat = document.createElement('justdo-chat') as JustDoChatElement;
      chat.peerPerspective = true;
      chat.assistantId = 'review';
      chat.assistantName = 'Review assistant';
      if (withController) {
        const controller = new ChatController();
        (
          controller as unknown as {
            setCurrentSessionMessages(
              messages: unknown[],
              options: { resetLoadedHistory: boolean },
            ): void;
          }
        ).setCurrentSessionMessages(messages, { resetLoadedHistory: true });
        chat.controller = controller;
      } else chat.messages = messages;
      document.body.append(chat);
      await chat.updateComplete;

      const root = chat.shadowRoot!;
      const process = root.querySelector<HTMLDetailsElement>('.completed-process')!;
      expect(process).not.toBeNull();
      expect(process.open).toBe(false);
      expect(root.textContent!.split(reply)).toHaveLength(2);
      process.querySelector('summary')!.click();
      materializeDisclosureContents(root);
      expect(process.open).toBe(true);
      expect(process.textContent).not.toContain(reply);
      expect(root.textContent!.split(reply)).toHaveLength(2);
      expect(root.textContent).not.toContain('A public reply from the borrowed source assistant.');
      const final = root.querySelector('[data-entry-id="member-reply"]')!;
      expect(final.closest('.completed-process')).toBeNull();
      chat.processSummariesExpanded = true;
      await inspectProcessHistory(chat);
      expect(process.textContent).toContain('Checking the previous answer.');
      expect(root.textContent!.split(reply)).toHaveLength(2);
      expect(withController ? chat.controller!.getLoadedMessages() : chat.messages).toBe(
        messages,
      );
      expect(messages).toHaveLength(4);

      chat.peerPerspective = false;
      await inspectProcessHistory(chat);
      expect(root.querySelector('[data-entry-id="public-mirror"]')).not.toBeNull();
      expect(root.querySelector('[data-entry-id="source-public-mirror"]')).not.toBeNull();
      chat.peerPerspective = true;
      await inspectProcessHistory(chat);
      expect(root.querySelector('[data-entry-id="public-mirror"]')).toBeNull();
      expect(root.textContent!.split(reply)).toHaveLength(2);
    },
  );

  test('retains a native tool toggle when a render happens before the toggle event is dispatched', async () => {
    const chat = createChat();
    chat.processSummariesExpanded = true;
    await inspectProcessHistory(chat);
    const tool = chat.shadowRoot!.querySelector<HTMLDetailsElement>('details[data-tool-identity]')!;
    tool.open = true;
    chat.requestUpdate();
    await chat.updateComplete;
    expect(tool.open).toBe(true);
  });

  test.each(['running', 'sending', 'receipt', 'settled'] as const)(
    'folds a retained second live turn only after display activity ends: %s',
    async phase => {
      const chat = createChat();
      chat.messages = [
        ...chat.messages,
        {
          role: 'user',
          content: 'Second prompt',
          timestamp: 4_000,
          __openclaw: { id: 'user-two', runId: 'run-two' },
        },
      ];
      const base = {
        runId: 'run-two',
        firstSeq: 1,
        lastSeq: 2,
        startedAt: 4_000,
        updatedAt: 5_000,
      };
      const turn: AssistantTurn = {
        id: 'turn-two',
        runId: 'run-two',
        sessionId: 'session-1',
        sessionKey: 'session',
        lifecycleGeneration: null,
        lastAgentSeq: 3,
        startedAt: 4_000,
        endedAt: 5_000,
        status: phase === 'running' ? 'running' : 'final',
        toolById: new Map(),
        items: [
          {
            ...base,
            id: 'thinking-two',
            type: 'thinking',
            status: 'completed',
            text: 'Second reasoning',
          },
          {
            ...base,
            id: 'answer-two',
            type: 'content',
            status: 'completed',
            text: 'Second final answer',
            sourceMode: 'snapshot',
          },
        ],
      };
      chat.activeTurn = turn;
      chat.showProcessTurnStatus = true;
      chat.isStreaming = phase === 'sending';
      chat.runTimings = [
        ...chat.runTimings,
        {
          id: 'receipt-two',
          rootRunId: 'run-two',
          clientTurnId: 'turn-two',
          sessionId: 'session-1',
          startedAt: 4_000,
          state: phase === 'receipt' ? 'running' : 'completed',
          ...(phase === 'receipt' ? {} : { endedAt: 5_000 }),
          ...(phase === 'settled' ? {
            executionOutcome: 'completed',
            executionTiming: { startedAt: 4_000, endedAt: 5_000 },
          } : {}),
        },
      ];
      await inspectProcessHistory(chat);

      const disclosures = chat.shadowRoot!.querySelectorAll('.completed-process');
      expect(disclosures).toHaveLength(phase === 'settled' ? 2 : 1);
      if (phase === 'settled') {
        expect(disclosures[1].querySelector('.completed-process__trigger')?.textContent?.trim()).toBe('已完成，用时 1 秒');
        expect(chat.shadowRoot!.querySelector('.active-turn__footer')?.textContent).not.toContain('Worked for 1s');
        expect(disclosures[1].querySelector('.process-summary__metric')?.textContent).toMatch(/Thinking\s+1/u);
        expect(disclosures[1].textContent).not.toContain('Second final answer');
        expect((disclosures[1] as HTMLDetailsElement).open).toBe(false);
        chat.processSummariesExpanded = true;
        await inspectProcessHistory(chat);
        expect(chat.shadowRoot!.textContent).toContain('Second reasoning');
      }
      expect(chat.shadowRoot!.textContent).toContain('Second final answer');
      expect(chat.activeTurn).toBe(turn);

      // Native history takeover keeps the same presentation without duplication.
      if (phase === 'settled') {
        chat.messages = [
          ...chat.messages,
          {
            role: 'assistant',
            timestamp: 5_000,
            content: [
              { type: 'thinking', thinking: 'Second reasoning' },
              { type: 'text', text: 'Second final answer' },
            ],
            __openclaw: { id: 'final-two', runId: 'run-two' },
          },
        ];
        chat.activeTurn = null;
        await inspectProcessHistory(chat);
        const history = chat.shadowRoot!.querySelectorAll('.completed-process');
        expect(history).toHaveLength(2);
        expect(history[1].querySelector('.completed-process__trigger')?.textContent?.trim()).toBe('已完成，用时 1 秒');
        expect(chat.shadowRoot!.textContent!.match(/Second final answer/g)).toHaveLength(1);
      }
    },
  );

  test.each([
    { separateLeadingMessage: false, withReceipts: false },
    { separateLeadingMessage: false, withReceipts: true },
    { separateLeadingMessage: true, withReceipts: false },
    { separateLeadingMessage: true, withReceipts: true },
  ])(
    'folds leading Content in Content/Thinking/Content/Tool/Content order: %o',
    async ({ separateLeadingMessage, withReceipts }) => {
      const chat = createChat();
      const leadingText = 'Starting with a visible explanation';
      const intermediate = chat.messages[1];
      const content = Array.isArray(intermediate.content) ? intermediate.content : [];
      chat.messages = [
        chat.messages[0],
        ...(separateLeadingMessage
          ? [
              {
                role: 'assistant',
                content: leadingText,
                timestamp: 1_050,
                __openclaw: { id: 'leading-content', runId: 'run-1' },
              },
            ]
          : []),
        {
          ...intermediate,
          content: separateLeadingMessage
            ? content
            : [{ type: 'text', text: leadingText }, ...content],
        },
        ...chat.messages.slice(2),
      ];
      if (!withReceipts) chat.runTimings = [];
      await inspectProcessHistory(chat);

      const root = chat.shadowRoot!;
      const disclosures = root.querySelectorAll<HTMLDetailsElement>('.completed-process');
      expect(disclosures).toHaveLength(1);
      const disclosure = disclosures[0];
      expect(disclosure.open).toBe(false);
      const processText = disclosure.querySelector('.completed-process__items')!.textContent!;
      expect(processText).toContain(leadingText);
      expect(processText.indexOf(leadingText)).toBeLessThan(
        processText.indexOf('Intermediate explanation'),
      );
      expect(disclosure.querySelectorAll('.process-summary')).toHaveLength(2);
      expect(disclosure.textContent).not.toContain('Final answer');
      const final = root.querySelector('[data-entry-id="final"]')!;
      expect(final.closest('.completed-process')).toBeNull();
      expect(final.textContent).toContain('Second paragraph');
      disclosure.querySelector('summary')!.click();
      expect(disclosure.open).toBe(true);
      expect(disclosure.textContent).toContain(leadingText);
      chat.processSummariesExpanded = true;
      await inspectProcessHistory(chat);
      const expandedText = disclosure.querySelector('.completed-process__items')!.textContent!;
      expect(expandedText).toContain('Inspecting the configuration');
      expect(expandedText.indexOf(leadingText)).toBeLessThan(
        expandedText.indexOf('Inspecting the configuration'),
      );
      expect(expandedText.indexOf('Inspecting the configuration')).toBeLessThan(
        expandedText.indexOf('Intermediate explanation'),
      );
    },
  );

  test.each(['failed', 'aborted'] as const)(
    'collapses settled history with a %s receipt and keeps native errors and the last reply visible',
    async state => {
      const chat = createChat(state);
      const messages = [
        chat.messages[0],
        {
          role: 'assistant',
          timestamp: 1_050,
          content: [{ type: 'text', text: 'Earlier request failed' }],
          stopReason: 'error',
          __openclaw: { id: 'native-error', runId: 'run-1' },
        },
        ...chat.messages.slice(1),
      ];
      chat.messages = messages;
      chat.runTimings = [
        ...chat.runTimings,
        {
          id: 'recovery-receipt',
          rootRunId: 'recovery-run',
          clientTurnId: 'recovery-turn',
          sessionId: 'session-1',
          state: 'completed',
          startedAt: 4_000,
          endedAt: 5_000,
        },
      ];
      const receipts = structuredClone(chat.runTimings);
      await inspectProcessHistory(chat);

      const root = chat.shadowRoot!;
      const disclosures = root.querySelectorAll<HTMLDetailsElement>('.completed-process');
      expect(disclosures).toHaveLength(1);
      expect(disclosures[0].open).toBe(false);
      expect(disclosures[0].textContent).toContain('Intermediate explanation');
      expect(disclosures[0].querySelector('.process-summary')).not.toBeNull();
      for (const entryId of ['native-error', 'final']) {
        const message = root.querySelector(`[data-entry-id="${entryId}"]`)!;
        expect(message).not.toBeNull();
        expect(message.closest('.completed-process')).toBeNull();
      }
      expect(chat.messages).toBe(messages);
      expect(chat.runTimings).toEqual(receipts);
    },
  );

  test('includes saved progress updates in one collapsed process and retains the compact receipt when expanded', async () => {
    const chat = createChat();
    const messages: GatewayMessage[] = [
      ...chat.messages.slice(0, -1),
      {
        role: 'assistant',
        timestamp: 1_300,
        __openclaw: { id: 'progress-call', runId: 'run-1' },
        content: [
          {
            type: 'toolCall',
            id: 'progress-1',
            name: 'progress_card',
            arguments: {
              plan: [
                { step: 'Inspect configuration', status: 'completed' },
                { step: 'Verify results', status: 'in_progress' },
              ],
            },
          },
        ],
      },
      {
        role: 'toolResult',
        timestamp: 1_400,
        toolCallId: 'progress-1',
        toolName: 'progress_card',
        content: [{ type: 'text', text: 'Updated' }],
        __openclaw: { id: 'progress-result', runId: 'run-1' },
      },
      {
        role: 'assistant',
        timestamp: 1_500,
        __openclaw: { id: 'after-progress', runId: 'run-1' },
        content: [
          { type: 'thinking', thinking: 'Checking the updated progress' },
          { type: 'text', text: 'Continuing verification' },
          { type: 'toolCall', id: 'verify-1', name: 'read', arguments: { path: 'result.json' } },
        ],
      },
      {
        role: 'toolResult',
        timestamp: 1_600,
        toolCallId: 'verify-1',
        toolName: 'read',
        content: [{ type: 'text', text: 'Verified' }],
        __openclaw: { id: 'verify-result', runId: 'run-1' },
      },
      chat.messages[chat.messages.length - 1],
    ];
    chat.messages = messages;
    await inspectProcessHistory(chat);

    const root = chat.shadowRoot!;
    const disclosures = root.querySelectorAll<HTMLDetailsElement>('.completed-process');
    expect(disclosures).toHaveLength(1);
    const disclosure = disclosures[0];
    expect(disclosure.open).toBe(false);
    const receipt = root.querySelector('.progress-card-receipt')!;
    expect(receipt.closest('.completed-process')).toBe(disclosure);
    expect(root.querySelectorAll('.progress-card-receipt')).toHaveLength(1);
    expect(disclosure.textContent).toContain('Intermediate explanation');
    expect(disclosure.textContent).toContain('Continuing verification');
    expect(disclosure.textContent).not.toContain('Final answer');
    expect(root.querySelector('[data-entry-id="final"]')!.closest('.completed-process')).toBeNull();

    disclosure.open = true;
    chat.requestUpdate();
    await inspectProcessHistory(chat);
    expect(root.querySelector('.progress-card-receipt')).toBe(receipt);
    expect(receipt.textContent).toContain('Verify results');
    expect(chat.messages).toBe(messages);
  });

  test('includes context compaction in one process disclosure and retains its details when expanded', async () => {
    const chat = createChat();
    const summary = 'Preserved task decisions\n<untrusted>summary</untrusted>';
    const messages: GatewayMessage[] = [
      ...chat.messages.slice(0, -1),
      {
        role: 'system',
        timestamp: 1_300,
        __openclaw: {
          kind: 'compaction',
          id: 'compact-1',
          tokensBefore: 12_000,
          tokensAfter: 4_000,
          summary,
        },
      },
      {
        role: 'assistant',
        content: 'Continuing after compaction',
        timestamp: 1_400,
        __openclaw: { id: 'after-compaction', runId: 'run-1' },
      },
      chat.messages[chat.messages.length - 1],
    ];
    chat.messages = messages;
    await inspectProcessHistory(chat);

    const root = chat.shadowRoot!;
    const disclosures = root.querySelectorAll<HTMLDetailsElement>('.completed-process');
    expect(disclosures).toHaveLength(1);
    const disclosure = disclosures[0];
    expect(disclosure.open).toBe(false);
    const compaction = root.querySelector<HTMLDetailsElement>('.chat-divider__details')!;
    expect(compaction.closest('.completed-process')).toBe(disclosure);
    expect(compaction.querySelector('summary')!.textContent?.trim()).toBe('12,000 → 4,000 tokens');
    expect(disclosure.textContent).toContain('Intermediate explanation');
    expect(disclosure.textContent).toContain('Continuing after compaction');
    expect(root.querySelector('[data-entry-id="final"]')!.closest('.completed-process')).toBeNull();

    disclosure.querySelector('summary')!.click();
    expect(disclosure.open).toBe(true);
    compaction.querySelector('summary')!.click();
    expect(compaction.open).toBe(true);
    expect(compaction.querySelector('.chat-divider__content')!.textContent).toBe(summary);
    expect(compaction.querySelector('untrusted')).toBeNull();
    chat.requestUpdate();
    await inspectProcessHistory(chat);
    expect(root.querySelector('.chat-divider__details')).toBe(compaction);
    expect(compaction.open).toBe(true);
    expect(chat.messages).toBe(messages);
  });

  test('defaults to collapsed, keeps the final answer outside, and retains expansion on rerender', async () => {
    const chat = createChat();
    await inspectProcessHistory(chat);
    const details = chat.shadowRoot!.querySelector<HTMLDetailsElement>('.completed-process')!;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('Intermediate explanation');
    expect(details.querySelector('.completed-process__items')!.closest('.chat-group')).toBeNull();
    expect(
      details.querySelectorAll(
        '.completed-process__items > .history-viewport-row > .chat-group, .completed-process__items > .history-viewport-row > .chat-history-row',
      ),
    ).toHaveLength(3);
    expect(details.textContent).not.toContain('Final answer');
    const final = chat.shadowRoot!.querySelector('[data-entry-id="final"]')!;
    expect(final.closest('.completed-process')).toBeNull();
    expect(final.textContent).toContain('Second paragraph');

    details.open = true;
    chat.requestUpdate();
    await inspectProcessHistory(chat);
    expect(chat.shadowRoot!.querySelector('.completed-process')).toBe(details);
    expect(details.open).toBe(true);
    details.open = false;
    expect(details.open).toBe(false);
  });

  test('does not collapse the current run while Main still reports it running', async () => {
    const chat = createChat('running');
    await inspectProcessHistory(chat);
    expect(chat.shadowRoot!.querySelector('.completed-process')).toBeNull();
    expect(chat.shadowRoot!.textContent).toContain('Intermediate explanation');
  });

  test('bulk process controls expand and collapse the outer disclosure and nested summaries', async () => {
    const chat = createChat();
    await inspectProcessHistory(chat);
    const root = chat.shadowRoot!;
    const details = root.querySelector<HTMLDetailsElement>('.completed-process')!;
    expect(details.open).toBe(false);

    chat.processSummariesExpanded = true;
    await inspectProcessHistory(chat);

    expect(details.open).toBe(true);
    expect(root.querySelectorAll('.process-summary[aria-expanded="true"]')).toHaveLength(2);

    chat.processSummariesExpanded = false;
    await inspectProcessHistory(chat);

    expect(details.open).toBe(false);
    expect(root.querySelectorAll('.process-summary[aria-expanded="true"]')).toHaveLength(0);
  });

  test.each([0, 100])(
    'renders a revealed diagram without scrolling (host top: %i)',
    async hostTop => {
      const frames = new Map<number, FrameRequestCallback>();
      let nextFrameId = 1;
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        const id = nextFrameId++;
        frames.set(id, callback);
        return id;
      });
      vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
      const chat = createChat();
      chat.messages = [
        { role: 'user', content: 'Draw a diagram', __openclaw: { id: 'prompt' } },
        {
          role: 'assistant',
          content: '```mermaid\nflowchart LR\nA-->B\n```',
          __openclaw: { id: 'diagram' },
        },
        { role: 'assistant', content: 'Final answer', __openclaw: { id: 'final' } },
      ];
      chat.getBoundingClientRect = () => new DOMRect(0, hostTop, 800, 600);
      await inspectProcessHistory(chat);
      const block = chat.shadowRoot!.querySelector<HTMLElement>('.mermaid-block')!;
      const details = block.closest('details')!;
      block.getBoundingClientRect = () =>
        details.open ? new DOMRect(0, 200, 200, 100) : new DOMRect();
      const drainFrames = async () => {
        for (let count = 0; frames.size && count < 100; count += 1) {
          const [id, callback] = frames.entries().next().value!;
          frames.delete(id);
          callback(performance.now());
          await inspectProcessHistory(chat);
        }
        expect(frames.size).toBe(0);
      };
      await drainFrames();
      expect(block.dataset.mermaidRendered).toBeUndefined();

      details.open = true;
      details.dispatchEvent(new Event('toggle'));
      await drainFrames();

      expect(block.dataset.mermaidRendered).toBe('true');
    },
  );

  test('folds native history with no local receipts or per-message run IDs', async () => {
    const chat = createChat();
    chat.runTimings = [];
    chat.messages = chat.messages.map(message => ({
      ...message,
      __openclaw: { id: message.__openclaw?.id },
    }));
    await inspectProcessHistory(chat);

    const details = chat.shadowRoot!.querySelector<HTMLDetailsElement>('.completed-process')!;
    expect(details).not.toBeNull();
    expect(details.querySelector('.completed-process__label--collapsed')!.textContent).toBe(
      '展开处理过程',
    );
    expect(details.querySelectorAll('.process-summary-group')).toHaveLength(2);
    expect(details.textContent).toContain('Intermediate explanation');
    expect(details.textContent).not.toContain('Final answer');
  });

  test('folds both historical turns when an older local receipt retains the previous root run ID', async () => {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    const round = (id: string, start: number): GatewayMessage[] => [
      { role: 'user', content: `prompt-${id}`, timestamp: start, __openclaw: { id: `user-${id}` } },
      {
        role: 'assistant',
        timestamp: start + 1,
        __openclaw: { id: `process-${id}` },
        content: [
          { type: 'thinking', thinking: `inspect-${id}` },
          { type: 'text', text: `commentary-${id}` },
          { type: 'toolCall', id: `read-${id}`, name: 'read', arguments: {} },
        ],
      },
      {
        role: 'toolResult',
        timestamp: start + 2,
        toolCallId: `read-${id}`,
        toolName: 'read',
        content: [{ type: 'text', text: 'ok' }],
        __openclaw: { id: `result-${id}` },
      },
      {
        role: 'assistant',
        content: `answer-${id}`,
        timestamp: start + 3,
        __openclaw: { id: `final-${id}`, runId: `run-${id}` },
      },
    ];
    chat.messages = [...round('one', 1_000), ...round('two', 300_000)];
    chat.runTimings = [
      {
        id: 'receipt-one',
        rootRunId: 'run-one',
        clientTurnId: 'client-one',
        sessionId: 'session',
        startedAt: 1_000,
        endedAt: 2_000,
        state: 'completed',
      },
      {
        id: 'receipt-two',
        rootRunId: 'run-one',
        clientTurnId: 'client-two',
        sessionId: 'session',
        startedAt: 300_000,
        endedAt: 301_000,
        state: 'completed',
      },
    ];
    document.body.append(chat);
    await inspectProcessHistory(chat);

    const disclosures = chat.shadowRoot!.querySelectorAll<HTMLDetailsElement>('.completed-process');
    expect(disclosures).toHaveLength(2);
    for (const [index, id] of ['one', 'two'].entries()) {
      expect(disclosures[index].textContent).toContain(`commentary-${id}`);
      expect(
        disclosures[index].querySelector('.completed-process__label--collapsed')!.textContent,
      ).toBe('展开处理过程');
      expect(
        chat
          .shadowRoot!.querySelector(`[data-entry-id="final-${id}"]`)!
          .closest('.completed-process'),
      ).toBeNull();
    }
    expect(chat.runTimings[1].rootRunId).toBe('run-one');
  });

  test('protects a streamed tail even if its local receipt is stale or absent', async () => {
    const chat = createChat();
    chat.runTimings = [];
    chat.isStreaming = true;
    await inspectProcessHistory(chat);
    expect(chat.shadowRoot!.querySelector('.completed-process')).toBeNull();

    chat.isStreaming = false;
    await inspectProcessHistory(chat);
    expect(chat.shadowRoot!.querySelector('.completed-process')).not.toBeNull();
  });

  test('keeps failed tool attempts inside one disclosure across three interleaved process clusters', async () => {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    const messages: GatewayMessage[] = [
      { role: 'user', content: 'Call the tools', __openclaw: { id: 'prompt' } },
    ];
    for (const [phase, toolCount] of [1, 4, 4].entries()) {
      const thinkingCount = phase === 2 ? 2 : 1;
      messages.push({
        role: 'assistant',
        __openclaw: { id: `process-${phase}` },
        content: [
          ...Array.from({ length: thinkingCount }, (_, index) => ({
            type: 'thinking',
            thinking: `Thinking ${phase}-${index}`,
          })),
          ...Array.from({ length: toolCount }, (_, index) => ({
            type: 'toolCall',
            id: `call-${phase}-${index}`,
            name: 'echo',
            arguments: {},
          })),
        ],
      });
      for (let index = 0; index < toolCount; index += 1) {
        const failed = phase === 1 && index < 2;
        messages.push({
          role: 'toolResult',
          toolCallId: `call-${phase}-${index}`,
          toolName: 'echo',
          isError: failed,
          content: [{ type: 'text', text: failed ? `Invalid parameters ${index}` : 'ok' }],
          __openclaw: { id: `result-${phase}-${index}` },
        });
      }
      messages.push({
        role: 'assistant',
        content:
          phase < 2
            ? `Intermediate explanation ${phase}`
            : 'Final answer\n\nComplete final paragraph.',
        __openclaw: { id: phase < 2 ? `explanation-${phase}` : 'final' },
      });
    }
    chat.messages = messages;
    document.body.append(chat);
    await inspectProcessHistory(chat);

    const root = chat.shadowRoot!;
    const disclosures = root.querySelectorAll<HTMLDetailsElement>('.completed-process');
    expect(disclosures).toHaveLength(1);
    const disclosure = disclosures[0];
    expect(disclosure.open).toBe(false);
    expect(disclosure.querySelector('.completed-process__label--collapsed')!.textContent).toBe(
      '展开处理过程',
    );
    expect(disclosure.querySelectorAll('.process-summary-group')).toHaveLength(3);
    expect(
      [...root.querySelectorAll('.process-summary')].filter(
        node => !node.closest('.completed-process__items'),
      ),
    ).toHaveLength(0);
    expect(disclosure.textContent).toContain('Intermediate explanation 0');
    expect(disclosure.textContent).toContain('Intermediate explanation 1');
    expect(disclosure.textContent).not.toContain('Final answer');

    disclosure.open = true;
    chat.processSummariesExpanded = true;
    await inspectProcessHistory(chat);
    expect(root.querySelectorAll('.process-summary__tool-status--failed')).toHaveLength(2);
    expect(disclosure.textContent).toContain('Invalid parameters 0');
    expect(root.querySelector('[data-entry-id="final"]')!.closest('.completed-process')).toBeNull();
    expect(root.textContent).toContain('Complete final paragraph.');
    expect(chat.messages).toBe(messages);
  });

  test('reveals a completed steer in native tool order and keeps the queued followup outside', async () => {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    const runId = 'steered-run';
    const tool = (id: string, seq: number): GatewayMessage[] => [
      {
        role: 'assistant', stopReason: 'toolUse', __openclaw: { id: `${id}-call`, seq, runId },
        content: [{ type: 'toolCall', id, name: 'read', arguments: { path: `${id}.md` } }],
      },
      {
        role: 'toolResult', toolCallId: id, toolName: 'read', content: 'Read complete.',
        __openclaw: { id: `${id}-result`, seq: seq + 1, runId },
      },
    ];
    chat.messages = [
      { role: 'user', content: 'Read the files.', __openclaw: { id: 'original', seq: 1, runId } },
      ...tool('before-guide', 2),
      {
        role: 'user', content: 'Use **the new scope**.',
        __openclaw: { id: 'guide', seq: 4, idempotencyKey: 'justdo-queue-guide:user', steerTargetRunId: runId },
      },
      ...tool('after-guide', 5),
      { role: 'assistant', stopReason: 'stop', content: 'Result delivered.', __openclaw: { id: 'final', seq: 7, runId } },
      {
        role: 'user', content: 'Next queued task.',
        __openclaw: { id: 'queued', seq: 8, idempotencyKey: 'justdo-queue-next:user' },
      },
    ];
    document.body.append(chat);
    await chat.updateComplete;

    const root = chat.shadowRoot!;
    const disclosure = root.querySelector<HTMLDetailsElement>('.completed-process')!;
    expect(root.querySelectorAll('.completed-process')).toHaveLength(1);
    expect(disclosure.open).toBe(false);
    expect(root.querySelector('[data-entry-id="guide"]')).toBeNull();

    const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    try {
      expect(chat.revealMessage('guide')).toBe(true);
      expect(scrollIntoView).toHaveBeenCalledOnce();
    } finally {
      if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }

    expect(disclosure.open).toBe(true);
    const guidance = disclosure.querySelector('[data-entry-id="guide"]')!;
    expect(guidance.textContent).toContain('Use the new scope.');
    expect(guidance.querySelector('strong')?.textContent).toBe('the new scope');
    expect(root.querySelectorAll('[data-entry-id="guide"]')).toHaveLength(1);
    const children = [...disclosure.querySelectorAll('.completed-process__items > .history-viewport-row')];
    expect(children).toHaveLength(3);
    expect(children[0].querySelector('.process-summary-group')?.textContent).toContain('before-guide.md');
    expect(children[1].contains(guidance)).toBe(true);
    expect(children[2].querySelector('.process-summary-group')?.textContent).toContain('after-guide.md');
    const final = root.querySelector('[data-entry-id="final"]')!;
    const queued = root.querySelector('[data-entry-id="queued"]')!;
    expect(final.closest('.completed-process')).toBeNull();
    expect(queued.closest('.completed-process')).toBeNull();
    expect(queued.textContent).toContain('Next queued task.');
    expect(final.compareDocumentPosition(queued) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('message navigation opens the process disclosure before scrolling', async () => {
    const chat = createChat();
    await inspectProcessHistory(chat);
    const target = chat.shadowRoot!.querySelector<HTMLElement>('[data-entry-id="intermediate"]')!;
    target.scrollIntoView = vi.fn();
    const details = target.closest('details')!;
    expect(details.open).toBe(false);

    expect(chat.revealMessage('intermediate')).toBe(true);

    expect(details.open).toBe(true);
    expect(target.scrollIntoView).toHaveBeenCalled();
  });

  test('resets disclosure state when the native session or history generation changes', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const show = (sessionIdentity: string) =>
      render(
        renderCompletedProcess(
          {
            kind: 'completed-process',
            key: 'same-process-key',
            items: [],
          },
          { sessionIdentity, showAvatar: false, renderItem: () => html`` },
        ),
        container,
      );
    show('session-1:generation-1');
    const initial = container.querySelector('details')!;
    initial.open = true;
    show('session-1:generation-1');
    expect(container.querySelector('details')).toBe(initial);
    expect(initial.open).toBe(true);

    show('session-1:generation-2');
    expect(container.querySelector('details')).not.toBe(initial);
    expect(container.querySelector('details')!.open).toBe(false);
  });
});
