import { html, type TemplateResult } from 'lit';
import { describe, expect, test, vi } from 'vitest';

import { i18nService } from '@/services/i18n';

vi.mock('../markdown/markdown', () => ({
  toSanitizedMarkdownHtml: (text: string) => `<p>${text}</p>`,
  toStreamingMarkdownHtml: (text: string) => text,
  toStreamingMarkdownHtmlParts: (text: string) => ({ stable: text, tail: '' }),
}));

import { projectPersistedTimeline } from '../../model/timeline/project-history-timeline';
import type { ProcessSummaryTimelineItem } from '../../model/timeline/project-turn-items';
import { advanceRunActivity, createRunActivity } from '../../model/turn/run-activity';
import { renderTerminalTimelineMessage, renderTimelineItem } from './active-turn-timeline';

function flatten(value: unknown): string {
  if (value == null || value === false) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(flatten).join('');
  if (typeof value === 'object' && '_$litDirective$' in value && 'values' in value) {
    const args = (value as { values: unknown[] }).values;
    if (Array.isArray(args[0]) && typeof args[2] === 'function')
      return args[0]
        .map(args[2] as (item: unknown) => unknown)
        .map(flatten)
        .join('');
    if (typeof args[0] === 'string' && typeof args[1] === 'function') return flatten(args[1]());
  }
  if (typeof value === 'object' && 'strings' in value && 'values' in value) {
    const template = value as TemplateResult;
    return template.strings.reduce(
      (result, string, index) => `${result}${string}${flatten(template.values[index])}`,
      '',
    );
  }
  if (typeof value === 'object') {
    return Object.values(value as Record<string, unknown>)
      .map(flatten)
      .join('');
  }
  return '';
}

function summary(): ProcessSummaryTimelineItem {
  return {
    kind: 'process-summary',
    key: 'process:run-1:0:thinking-1',
    runId: 'run-1',
    thinkingCount: 1,
    toolCount: 1,
    errorCount: 0,
    interruptedCount: 0,
    items: [
      {
        id: 'thinking-1',
        runId: 'run-1',
        firstSeq: 1,
        lastSeq: 1,
        startedAt: 1,
        updatedAt: 1,
        type: 'thinking',
        status: 'completed',
        text: 'private reasoning',
      },
      {
        id: 'tool-1',
        runId: 'run-1',
        firstSeq: 2,
        lastSeq: 3,
        startedAt: 2,
        updatedAt: 3,
        type: 'tool',
        status: 'completed',
        toolCallId: 'call-1',
        name: 'request',
        input: { apiKey: 'secret-value', query: 'safe' },
        output: 'result',
      },
    ],
  };
}

describe('active turn timeline', () => {
  test('keeps the reported ACP title in the Tool heading while arguments arrive and after history takes over', () => {
    const fixture = summary();
    const tool = fixture.items[1];
    if (tool.type !== 'tool') throw new Error('Expected tool fixture');
    const title = 'Read project notes';
    const target = 'notes.md';
    const input = { path: target, limit: 20 };
    tool.name = 'read';
    tool.input = undefined;
    tool.presentation = { observedStatus: 'running', title };
    expect(flatten(renderTimelineItem(fixture, 100, true))).toContain(`>${title}</strong>`);

    tool.input = input;
    tool.presentation = { observedStatus: 'completed', title, observedTarget: target };
    const [history] = projectPersistedTimeline([{
      role: 'custom', customType: 'acp-tool-activity', display: true, excludeFromContext: true,
      __openclaw: { runId: tool.runId },
      content: [
        { type: 'toolCall', id: tool.toolCallId, name: tool.name, arguments: input, title, target },
        { type: 'toolResult', toolCallId: tool.toolCallId, toolName: tool.name, isError: false },
      ],
    }]);
    if (history.kind !== 'process-summary') throw new Error('Expected persisted Tool summary');

    for (const item of [fixture, history]) {
      const rendered = flatten(renderTimelineItem(item, 100, true));
      expect(rendered).toContain(`>${title}</strong>`);
      expect(rendered).toContain(`>${target}</span>`);
      expect(rendered).toContain('"limit": 20');
    }
  });

  test.each(['write', 'edit'])('%s shows its preview while the tool details are collapsed', name => {
    const fixture = summary();
    const tool = fixture.items[1];
    if (tool.type !== 'tool') throw new Error('Expected tool fixture');
    tool.name = name;
    tool.input = name === 'write'
      ? { path: 'example.ts', content: 'const value = 2;' }
      : { path: 'example.ts', oldText: 'const value = 1;', newText: 'const value = 2;' };
    tool.output = 'Successfully updated example.ts';
    tool.presentation = { fileDiff: '+ result-only-diff-marker' };

    const rendered = flatten(renderTimelineItem(fixture, 100, true));

    expect(rendered).not.toContain(tool.output);
    expect(rendered).not.toContain('result-only-diff-marker');
    expect(rendered).toContain('const value = 2;');
  });

  test('keeps ordinary tool details directly readable without duplicate status text', () => {
    const rendered = flatten(renderTimelineItem(summary(), 100, true));
    expect(rendered).toContain('justdo-tool-output');
    expect(rendered).toContain('secret-value');
    expect(rendered).toContain('result');
    expect(rendered).not.toContain('process-summary__raw-input');
    expect(rendered).not.toContain(`<span>${i18nService.t('coworkStatusCompleted')}</span>`);
    expect(rendered).toContain('aria-label=');
  });

  test.each([
    ['read', { path: 'src/main.ts' }, 'src/main.ts'],
    [
      'browser',
      { action: 'act', request: { kind: 'type', ref: 'e10', text: 'search terms' } },
      'search terms',
    ],
    [
      'tool_call',
      { tool: 'browser', arguments: { url: 'https://example.com' } },
      'https://example.com',
    ],
    ['custom_tool', { enabled: false, count: 0 }, 'false'],
    ['custom_tool', 'plain input', 'plain input'],
  ])(
    'previews %s arguments even when native title repeats the tool name',
    (name, input, preview) => {
      const fixture = summary();
      const tool = fixture.items[1];
      if (tool.type !== 'tool') throw new Error('Expected tool fixture');
      tool.name = name;
      tool.input = input;
      tool.presentation = { title: name };
      const rendered = flatten(renderTimelineItem(fixture, 100, true));
      const previews = [
        ...rendered.matchAll(/class="process-summary__tool-input"[^>]*>([\s\S]*?)<\/span\s*>/g),
      ];
      expect(previews).toHaveLength(1);
      expect(previews[0][1]).toContain(preview);
    },
  );

  test.each([
    [{ command: 'npm test' }, 'npm test'],
    [{ command: '', cmd: 'git status' }, 'git status'],
    [{ command: 'npm test', title: ' \n ' }, 'npm test'],
  ])('renders an untitled Exec command once in its terminal', (input, command) => {
    const fixture = summary();
    const tool = fixture.items[1];
    if (tool.type !== 'tool') throw new Error('Expected tool fixture');
    tool.name = 'exec';
    tool.input = input;
    tool.presentation = { title: 'exec' };

    const rendered = flatten(renderTimelineItem(fixture, 100, true));
    expect(rendered).toContain(`.terminalCommand=${command}`);
    expect(rendered).not.toContain('class="process-summary__tool-input"');
  });

  test('keeps command failure evidence in output without a duplicate exit-code line', () => {
    const fixture = summary();
    const tool = fixture.items[1];
    if (tool.type !== 'tool') throw new Error('Expected tool fixture');
    tool.presentation = { exitCode: 7 };
    tool.name = 'exec';
    tool.output = '(no output)\n(Command exited with code 7)';
    for (const presentation of [{ exitCode: 7 }, undefined]) {
      tool.presentation = presentation;
      const rendered = flatten(renderTimelineItem(fixture, 100, true));
      expect(rendered).toContain(tool.output);
      expect(rendered).not.toContain(
        i18nService.t('messageExitCode').replace('{code}', '7'),
      );
    }
  });
  test.each(['running', 'completed'] as const)(
    'labels absent %s arguments separately from output',
    status => {
      const fixture = summary();
      const tool = fixture.items[1];
      if (tool.type !== 'tool') throw new Error('Expected tool fixture');
      tool.status = status;
      tool.input = {};
      expect(flatten(renderTimelineItem(fixture, 100, true))).toContain(
        i18nService.t(status === 'running' ? 'messageInputPending' : 'messageNoParameters'),
      );
    },
  );

  test('renders one decorative spark while waiting for the first event', () => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'waiting',
        key: 'waiting:run-1',
      }),
    );

    expect(rendered).not.toContain('chat-avatar assistant');
    expect(rendered).toContain('chat-working-indicator__spark');
    expect(rendered).not.toContain('active-turn__footer');
  });

  test('renders a temporary waiting status as polite auxiliary text', () => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'waiting-status',
        key: 'waiting-status:run-1:slow-active',
        status: { kind: 'slow-active', tone: 'neutral', quietStartedAt: 1_000 },
      }),
    );

    expect(rendered).toContain('waiting-status--neutral');
    expect(rendered).toContain('role="status"');
    expect(rendered).toContain('aria-live="polite"');
    expect(rendered).toContain(i18nService.t('coworkWaitingSlowActive'));
    expect(rendered).not.toContain('chat-avatar assistant');
  });

  test.each([
    ['zh', '正在重试…', '第 3 次重试', '5s 后重试'],
    ['en', 'Retrying…', 'Retry 3', 'Retry in 5s'],
  ] as const)('renders one neutral retry row with an ordinal and countdown in %s', (language, label, count, delay) => {
    const previousLanguage = i18nService.getLanguage();
    i18nService.setLanguage(language, { persist: false });
    try {
      const activity = advanceRunActivity(createRunActivity('run-1', 1_000), 'retrying', {
        retryAttempt: 3,
        retryDelayMs: 5_000,
        at: 1_000,
      }, false);
      const waiting = flatten(
        renderTimelineItem({ kind: 'waiting', key: 'waiting:retry', stage: 'retrying', activity }, 1_000),
      );

      expect(waiting).toContain(label);
      expect(waiting).toContain(`${count} · ${delay}`);
      expect(waiting).not.toContain('3/20');
      expect(waiting).not.toMatch(/异常|失败|error|failed/i);
    } finally {
      i18nService.setLanguage(previousLanguage, { persist: false });
    }
  });

  test('renders retry progress without inventing missing counters', () => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'waiting',
        key: 'waiting:retry',
        stage: 'retrying',
      }),
    );

    expect(rendered).toContain(i18nService.t('coworkWorkingRetrying'));
    expect(rendered).not.toContain('undefined');
    expect(rendered).not.toContain('{attempt}');
    expect(rendered).not.toContain('1/2');
  });

  test('renders an interrupted run as the original terminal status row', () => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'terminal',
        key: 'terminal:aborted',
        item: {
          id: 'terminal:aborted',
          runId: 'run-1',
          firstSeq: 1,
          lastSeq: 1,
          startedAt: 1,
          updatedAt: 1,
          type: 'terminal',
          status: 'aborted',
          message: '运行已中断。',
        },
      }),
    );

    expect(rendered).toContain('chat-avatar assistant');
    expect(rendered).toContain('process-terminal process-terminal--aborted');
    expect(rendered).toContain('The run was interrupted.');
    expect(rendered).not.toContain('运行已中断。');
    expect(rendered).not.toContain('chat-bubble');
    expect(rendered).not.toContain('active-turn__status');
  });

  test('renders a failed run with an error avatar and optional diagnostic footer', () => {
    const rendered = flatten(
      renderTerminalTimelineMessage(
        'Provider request failed.',
        'error',
        true,
        html`<span>zcode/glm-5.3-flash</span>`,
      ),
    );

    expect(rendered).toContain('chat-avatar error');
    expect(rendered).not.toContain('chat-avatar assistant');
    expect(rendered).toContain('process-terminal--error');
    expect(rendered).toContain('process-terminal__footer');
    expect(rendered).toContain('zcode/glm-5.3-flash');
  });

  test('cleans the live terminal error without losing the failure reason', () => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'terminal',
        key: 'terminal:error',
        item: {
          id: 'terminal:error',
          runId: 'run-1',
          firstSeq: 1,
          lastSeq: 1,
          startedAt: 1,
          updatedAt: 1,
          type: 'terminal',
          status: 'error',
          message:
            'Provider request failed. For details, open Settings → Logs in the Control UI or run `openclaw logs --follow` in your terminal.',
        },
      }),
    );
    expect(rendered).toContain('Provider request failed.');
    expect(rendered).not.toContain('For details');
    expect(rendered).not.toContain('openclaw');
  });

  test('renders running Thinking as an independently streaming block', () => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'live-process',
        key: 'thinking-live',
        item: {
          id: 'thinking-live',
          runId: 'run-1',
          firstSeq: 1,
          lastSeq: 2,
          startedAt: 1,
          updatedAt: 2,
          type: 'thinking',
          status: 'running',
          text: 'streamed reasoning',
        },
      }),
    );

    expect(rendered).toContain('chat-group--streaming-thinking');
    expect(rendered).toContain('streamed reasoning');
    expect(rendered).not.toContain('data-process-summary-key');
  });

  test('renders a running Tool independently from the archived summary', () => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'live-process',
        key: 'tool-live',
        item: {
          id: 'tool-live',
          runId: 'run-1',
          firstSeq: 1,
          lastSeq: 1,
          startedAt: 1,
          updatedAt: 1,
          type: 'tool',
          status: 'running',
          toolCallId: 'call-live',
          name: 'exec',
          input: { command: 'npm test', title: 'Run tests' },
        },
      }),
    );

    expect(rendered).toContain('data-live-process-id');
    expect(rendered).toContain('process-summary__tool-status--running');
    expect(rendered).toContain('class="process-summary__tool-input" title=Run tests>Run tests</span>');
    expect(rendered).toContain('npm test');
    expect(rendered).not.toContain('process-live__status');
    expect(rendered).not.toContain('<div class="process-summary__detail-label">Result</div>');
    expect(rendered).not.toContain('data-process-summary-key');
  });

  test('renders Edit input as a diff for the live Tool card', () => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'live-process',
        key: 'edit-live',
        item: {
          id: 'edit-live',
          runId: 'run-1',
          firstSeq: 1,
          lastSeq: 1,
          startedAt: 1,
          updatedAt: 1,
          type: 'tool',
          status: 'running',
          toolCallId: 'call-edit',
          name: 'Edit',
          input: {
            path: 'src/app.ts',
            edits: [{ oldText: 'const value = 1;', newText: 'const value = 2;' }],
          },
        },
      }),
    );

    expect(rendered).toContain('class="edit-diff"');
    expect(rendered).toContain('data-tool-search-source="edit-path"');
    expect(rendered).toContain('src/app.ts');
    const header = rendered.match(/<header class="edit-diff__header">([\s\S]*?)<\/header>/)?.[1] ?? '';
    expect(header).not.toContain('src/app.ts');
    expect(header.match(/<svg /g)).toHaveLength(3);
    expect(rendered).toContain('edit-diff__line--removed');
    expect(rendered).toContain('const value = 1;');
    expect(rendered).toContain('edit-diff__line--added');
    expect(rendered).toContain('const value = 2;');
    for (const action of ['reviewOpenFile', 'coworkEditDiffUnifiedMode', 'coworkEditDiffSplitMode']) {
      const label = i18nService.t(action);
      expect(header).toContain(`title=${label}`);
      expect(header).toContain(`aria-label=${label}`);
    }
    expect(rendered).toContain('edit-diff__mode-button is-active');
    expect(rendered).toContain('data-edit-diff-monaco');
    expect(rendered).toContain('edit-diff__monaco-host--unified');
    expect(rendered).not.toContain('edit-diff__split-header');
    expect(rendered).toContain(i18nService.t('coworkEditDiffAddedLine'));
    expect(rendered).toContain(i18nService.t('coworkEditDiffRemovedLine'));
    expect(rendered).toContain(i18nService.t('coworkEditDiffAddedLines').replace('{count}', '1'));
    expect(rendered).toContain(i18nService.t('coworkEditDiffRemovedLines').replace('{count}', '1'));
    expect(rendered).not.toContain('process-summary__raw-input');
    expect(rendered).not.toContain('oldText');
    expect(rendered).not.toContain('newText');
  });

  test('renders Edit input in the selectable split view', () => {
    const rendered = flatten(
      renderTimelineItem(
        {
          kind: 'live-process',
          key: 'edit-live',
          item: {
            id: 'edit-live',
            runId: 'run-1',
            firstSeq: 1,
            lastSeq: 1,
            startedAt: 1,
            updatedAt: 1,
            type: 'tool',
            status: 'completed',
            toolCallId: 'call-edit',
            name: 'edit',
            input: {
              path: 'src/app.ts',
              edits: [{ oldText: 'shared\nold line', newText: 'shared\nnew line' }],
            },
            output: 'ok',
          },
        },
        Date.now(),
        false,
        true,
        new Map([['edit-live', 'split']]),
        vi.fn(),
      ),
    );

    expect(rendered).toContain('edit-diff__split-header');
    expect(rendered).toContain(i18nService.t('coworkEditDiffBefore'));
    expect(rendered).toContain(i18nService.t('coworkEditDiffAfter'));
    expect(rendered).toContain('edit-diff__split-cell--before');
    expect(rendered).toContain('edit-diff__split-cell--after');
    expect(rendered).toContain('edit-diff__monaco-host--split');
    expect(rendered).toContain('old line');
    expect(rendered).toContain('new line');
  });

  test('renders an outputless sessions_yield as a blue running Tool without a result row', () => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'live-process',
        key: 'yield-live',
        item: {
          id: 'yield-live',
          runId: 'run-1',
          firstSeq: 1,
          lastSeq: 1,
          startedAt: 1,
          updatedAt: 1,
          type: 'tool',
          status: 'running',
          toolCallId: 'call-yield-1',
          name: 'sessions_yield',
          input: { message: '等待 subagent' },
        },
      }),
    );

    expect(rendered).toContain('process-summary__tool-status--running');
    expect(rendered).toContain('Yield');
    expect(rendered).not.toContain(
      `<div class="process-summary__detail-label">${i18nService.t('coworkToolResult')}</div>`,
    );
  });

  test('renders the compact progress receipt beside the expandable Tool', () => {
    const receipt = {
      kind: 'progress-receipt' as const,
      key: 'progress:tool-progress',
      item: {
        id: 'tool-progress',
        runId: 'run-1',
        firstSeq: 1,
        lastSeq: 1,
        startedAt: 1,
        updatedAt: 1,
        type: 'tool' as const,
        status: 'completed' as const,
        toolCallId: 'call-progress',
        name: 'progress_card',
        output: 'Progress card updated',
        input: {
          markdown: 'Starting the implementation',
          plan: [
            { step: 'Inspect existing code', status: 'completed' },
            { step: 'Build the timeline card', status: 'in_progress' },
            { step: 'Run validation', status: 'pending' },
          ],
        },
      },
    };
    const rendered = flatten(renderTimelineItem(receipt));

    expect(rendered).toContain('data-progress-receipt-id');
    expect(rendered).toContain('chat-group--progress-receipt');
    expect(rendered).toContain('进度已更新 · 1/3 · Build the timeline card');
    expect(rendered).toContain('data-tool-identity');
  });

  test('does not claim a progress card was cleared when history omitted the Tool input', () => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'progress-receipt',
        key: 'history-progress:tool-progress-result-only',
        item: {
          id: 'tool-progress-result-only',
          runId: 'run-1',
          firstSeq: 2,
          lastSeq: 2,
          startedAt: 1,
          updatedAt: 2,
          type: 'tool',
          status: 'completed',
          toolCallId: 'call-progress-result-only',
          name: 'progress_card',
          output: 'Progress card updated.',
        },
      }),
    );

    expect(rendered).toContain('进度已更新');
    expect(rendered).not.toContain('进度卡已清除');
    expect(rendered).not.toContain('role="status"');
  });

  test('renders present_plan as a compact button without embedding the plan body', () => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'plan-presentation',
        key: 'plan:tool-plan',
        item: {
          id: 'tool-plan',
          runId: 'run-1',
          firstSeq: 1,
          lastSeq: 1,
          startedAt: 1,
          updatedAt: 1,
          type: 'tool',
          status: 'completed',
          toolCallId: 'call-plan',
          name: 'present_plan',
          input: { title: 'Ship it', plan: '# Secret plan body' },
        },
      }),
    );

    expect(rendered).toContain('data-plan-presentation-id');
    expect(rendered).toContain('plan-presentation-card');
    expect(rendered).toContain('Ship it');
    expect(rendered).not.toContain('查看计划');
    expect(rendered).not.toContain('View plan');
    expect(rendered).not.toContain('Secret plan body');
    expect(rendered).not.toContain('<details');
  });

  test('does not put archived details or Tool input into the main timeline DOM', () => {
    const rendered = flatten(renderTimelineItem(summary()));

    expect(rendered).toContain('data-process-summary-key');
    expect(rendered).not.toContain('private reasoning');
    expect(rendered).not.toContain('secret-value');
  });

  test.each([
    [0, 2, 'Tool', 'Thinking'],
    [3, 0, 'Thinking', 'Tool'],
  ] as const)(
    'omits zero-count process types from the summary',
    (thinkingCount, toolCount, visibleLabel, omittedLabel) => {
      const fixture = summary();
      fixture.thinkingCount = thinkingCount;
      fixture.toolCount = toolCount;
      const thought = fixture.items[0];
      const tool = fixture.items[1];
      fixture.items = [
        ...Array.from({ length: thinkingCount }, (_, index) => ({
          ...thought,
          id: `thinking-${index}`,
        })),
        ...Array.from({ length: toolCount }, (_, index) => ({
          ...tool,
          id: `tool-${index}`,
          toolCallId: `call-${index}`,
        })),
      ];

      const rendered = flatten(renderTimelineItem(fixture));

      expect(rendered).toContain(`<span>${visibleLabel}</span>`);
      expect(rendered).toContain(`class="process-summary__count">${thinkingCount + toolCount}</span>`);
      expect(rendered).not.toContain(`<span>${omittedLabel}</span>`);
    },
  );

  test.each([
    'For details, open Settings → Logs in the Control UI or run `openclaw logs --follow` in your terminal.',
    'For details, open Settings → Logs in the Control UI or run `openclaw logs --follow`.',
    'If it continues, open Settings → Logs in the Control UI or run `openclaw logs --follow`.',
    'Troubleshooting: run `openclaw logs --follow` in a terminal.',
  ])('removes the OpenClaw log hint from streaming active Content: %s', hint => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'content',
        key: 'content:redacted',
        item: {
          id: 'content:redacted',
          runId: 'run-1',
          firstSeq: 1,
          lastSeq: 1,
          startedAt: 1,
          updatedAt: 1,
          type: 'content',
          status: 'streaming',
          text: `Task failed\n${hint}`,
          sourceMode: 'delta',
        },
      }),
    );

    expect(rendered).toContain('Task failed');
    expect(rendered).not.toContain('openclaw logs --follow');
  });

  test('renders a command with many backtick groups without overflowing the call stack', () => {
    const fixture = summary();
    const tool = fixture.items[1];
    if (tool.type !== 'tool') throw new Error('Expected tool fixture');
    fixture.items[1] = { ...tool, input: { command: '`x '.repeat(150_000) } };
    expect(() => flatten(renderTimelineItem(fixture, 100, true))).not.toThrow();
  });

  test('labels native manual cancellation as interrupted instead of completed', () => {
    const fixture = summary();
    const tool = fixture.items[1];
    if (tool.type !== 'tool') throw new Error('Expected tool fixture');
    fixture.items[1] = { ...tool, status: 'completed', presentation: { outcome: 'cancelled' } };
    const rendered = flatten(renderTimelineItem(fixture, 100, true));
    expect(rendered).toContain('process-summary__tool-status--cancelled');
    expect(rendered).toContain(i18nService.t('coworkProcessInterrupted'));
    expect(rendered).not.toContain(i18nService.t('coworkStatusCompleted'));
  });

  test.each(['For details, open Settings', 'If it continues, open Settings', 'Troubleshooting: run'])(
    'hides the incomplete OpenClaw log hint while it is streaming: %s',
    text => {
      const rendered = flatten(
        renderTimelineItem({
          kind: 'content',
          key: 'content:partial',
          item: {
            id: `content:partial:${text}`,
            runId: 'run-1',
            firstSeq: 1,
            lastSeq: 1,
            startedAt: 1,
            updatedAt: 1,
            type: 'content',
            status: 'streaming',
            text,
            sourceMode: 'delta',
          },
        }),
      );

      expect(rendered).not.toContain(text);
      expect(rendered.toLowerCase()).not.toContain('openclaw');
    },
  );

  test('keeps an ordinary Logs heading in completed active Content', () => {
    const rendered = flatten(
      renderTimelineItem({
        kind: 'content',
        key: 'content:completed-logs',
        item: {
          id: 'content:completed-logs',
          runId: 'run-1',
          firstSeq: 1,
          lastSeq: 1,
          startedAt: 1,
          updatedAt: 1,
          type: 'content',
          status: 'completed',
          text: 'Logs:\nApplication started',
          sourceMode: 'delta',
        },
      }),
    );

    expect(rendered).toContain('Logs:');
    expect(rendered).toContain('Application started');
  });

  test('renders the floating speaker action for completed active Content', () => {
    const rendered = flatten(
      renderTimelineItem(
        {
          kind: 'content',
          key: 'content:speech',
          item: {
            id: 'content:speech',
            runId: 'run-1',
            firstSeq: 1,
            lastSeq: 1,
            startedAt: 1,
            updatedAt: 1,
            type: 'content',
            status: 'completed',
            text: 'Read this response',
            sourceMode: 'delta',
          },
        },
        Date.now(),
        false,
        true,
        new Map(),
        undefined,
        { state: 'idle', onSpeak: vi.fn() },
      ),
    );

    expect(rendered).toContain('message-speech');
    expect(rendered).toContain('message-speech__icon');
  });

  test('expands archived Thinking and Tool inline in chronological order', () => {
    const rendered = flatten(renderTimelineItem(summary(), 100, true));

    expect(rendered.indexOf('private reasoning')).toBeLessThan(rendered.indexOf('Request'));
    expect(rendered).toContain(
      'process-summary__thinking-marker process-summary__thinking-marker--completed',
    );
    expect(rendered.indexOf('process-summary__thinking-marker')).toBeLessThan(
      rendered.indexOf('<strong>Thinking</strong>'),
    );
    expect(rendered).toContain('class="process-summary__thinking markdown-content"');
    expect(rendered).toContain('private reasoning');
    expect(rendered).toContain('secret-value');
    expect(rendered).toContain('result');
    expect(rendered).not.toContain('process-summary__item-index');
    expect(rendered).not.toContain('1.0s');
    expect(rendered).not.toContain('process-drawer');
  });

  test('renders an archived Edit tool as a diff when process details are expanded', () => {
    const fixture = summary();
    const tool = fixture.items[1];
    if (tool.type !== 'tool') throw new Error('Expected Tool fixture');
    fixture.items[1] = {
      ...tool,
      name: 'edit',
      input: {
        file_path: 'src/history.ts',
        old_string: 'return false;',
        new_string: 'return true;',
      },
      output: 'Successfully replaced 1 block.',
    };

    const rendered = flatten(renderTimelineItem(fixture, 100, true));

    expect(rendered).toContain('class="edit-diff"');
    expect(rendered).toContain('src/history.ts');
    expect(rendered).toContain('return false;');
    expect(rendered).toContain('return true;');
    expect(rendered).not.toContain('Successfully replaced 1 block.');
    expect(rendered).not.toContain('process-summary__raw-input');
    expect(rendered).not.toContain('old_string');
  });

  test('keeps archived details out of the DOM while the summary is collapsed', () => {
    const rendered = flatten(renderTimelineItem(summary(), 100, false));

    expect(rendered).not.toContain('private reasoning');
    expect(rendered).not.toContain('secret-value');
    expect(rendered).not.toContain('result');
  });

  test('uses the process summary as the outer disclosure and each Tool as a detail disclosure', () => {
    const collapsed = flatten(renderTimelineItem(summary(), 100, false));
    const expanded = flatten(renderTimelineItem(summary(), 100, true));

    expect(collapsed).toContain('class="process-summary"');
    expect(collapsed).toContain('aria-expanded=');
    expect(collapsed).toContain('<details class="process-summary-group"');
    expect(collapsed).not.toContain('process-summary__items');
    expect(expanded).toContain('class=process-summary__tool');
    expect(expanded).toContain('<summary class="process-summary__tool-title">');
    expect(expanded).toContain('Request');
    expect(expanded).toContain('apiKey');
  });

  test('shows the assistant avatar only when requested by the turn-level renderer', () => {
    const first = flatten(renderTimelineItem(summary(), 100, false, true));
    const continuation = flatten(renderTimelineItem(summary(), 100, false, false));

    expect(first).toContain('chat-avatar assistant');
    expect(first).not.toContain('chat-group--continuation');
    expect(continuation).not.toContain('chat-avatar assistant');
    expect(continuation).toContain('chat-group--continuation');
  });

  test.each(['running', 'completed', 'failed', 'cancelled', 'interrupted'] as const)(
    'shows a %s status dot before the Tool title',
    status => {
      const fixture = summary();
      const tool = fixture.items[1];
      if (tool.type !== 'tool') throw new Error('Expected Tool fixture');
      fixture.items[1] = { ...tool, status };
      const rendered = flatten(renderTimelineItem(fixture, 100, true));

      expect(rendered).toContain(`process-summary__tool-status--${status}`);
      expect(rendered.indexOf('process-summary__tool-status')).toBeLessThan(
        rendered.indexOf('Request'),
      );
      expect(rendered).not.toContain('data-process-details-id');
      expect(rendered).not.toContain('data-dismiss-process-id');
    },
  );

  test.each([
    ['streaming', true],
    ['completed', false],
  ] as const)(
    'renders %s active Content with the persisted assistant bubble structure',
    (status, streaming) => {
      const rendered = flatten(
        renderTimelineItem({
          kind: 'content',
          key: `content:${status}`,
          item: {
            id: `content:${status}`,
            runId: 'run-1',
            firstSeq: 1,
            lastSeq: 1,
            startedAt: 1,
            updatedAt: 1,
            type: 'content',
            status,
            text: 'visible answer',
            sourceMode: 'delta',
          },
        }),
      );

      expect(rendered).toContain('chat-group--assistant');
      expect(rendered).toContain('chat-bubble--assistant');
      expect(rendered).toContain('visible answer');
      expect(rendered).not.toContain('timeline-content');
      expect(rendered.includes('chat-group--streaming')).toBe(streaming);
    },
  );
});


test('adds a compact details icon to successful spawn headers without changing the raw result', () => {
  const item = summary();
  const tool = item.items.find(item => item.type === 'tool');
  if (!tool || tool.type !== 'tool') throw new Error('Missing tool fixture');
  tool.name = 'sessions_spawn';
  tool.status = 'completed';
  tool.output = '{"status":"accepted","childSessionKey":"agent:main:subagent:child"}';
  const rendered = flatten(renderTimelineItem(item, 0, true));
  expect(rendered).toContain('tool-agent-link');
  expect(rendered).toContain(tool.output);
  expect(rendered).not.toContain('session-tool-fields');
  tool.name = 'sessions_yield';
  expect(flatten(renderTimelineItem(item, 0, true))).not.toContain('tool-agent-link');
});

test('labels a native skipped tool distinctly from failure and completion', () => {
  const fixture = summary();
  const tool = fixture.items[1];
  if (tool.type !== 'tool') throw new Error('Expected tool fixture');
  tool.status = 'failed';
  tool.presentation = { outcome: 'skipped' };
  const rendered = flatten(renderTimelineItem(fixture, 100, true));
  expect(rendered).toContain(i18nService.t('messageSkippedOutcome'));
  expect(rendered).not.toContain(i18nService.t('coworkStatusCompleted'));
});
