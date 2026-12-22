// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';

import type { SessionRunTiming } from '../../../../shared/cowork/sessionRun';
import { PRODUCT_NAME } from '../../../../shared/productMetadata';
import { allThemes } from '../../../../shared/theme/presets';
import type { SessionExportAttachmentResolver } from './attachments';
import { sessionExportDisclosureScript, sessionExportDisclosureScriptHash } from './disclosure';
import { renderSessionExportHtml } from './document';
import { enrichSessionExportFailures } from './historyFailures';

async function exportDocument(
  rows: readonly unknown[], resolveAttachment?: SessionExportAttachmentResolver, runTimings?: readonly SessionRunTiming[],
) {
  async function* messages() { yield* rows; }
  const output = await Array.fromAsync(renderSessionExportHtml({
    title: '分享 <会话>', createdAt: 1_736_218_400_000, language: 'zh', resolveAttachment, runTimings,
  }, messages()));
  return new DOMParser().parseFromString(output.join(''), 'text/html');
}

test('defaults to Classic Light and offers all desktop palettes without disclosure scripts', async () => {
  const doc = await exportDocument([]);

  const picker = doc.querySelector<HTMLSelectElement>('header #export-theme')!;
  expect(picker.value).toBe('classic-light');
  expect(new Map([...picker.options].map(option => [option.value, option.text])))
    .toEqual(new Map(allThemes.map(({ meta }) => [meta.id, meta.name])));
  expect(doc.querySelector('script')).toBeNull();
});

test('uses the desktop message footer labels for users and recorded assistant models', async () => {
  const timestamp = 1_736_218_400_000;
  const modelName = 'Custom <Model & Review>';
  const rows = [
    { role: 'user', content: '请帮我核对结果' },
    { role: 'assistant', content: '第一版', provider: 'catalog', model: 'vendor/model-v2' },
    { role: 'assistant', content: '第二版', metadata: { modelName } },
    { role: 'assistant', content: '没有记录模型的答复' },
    { role: 'assistant', content: '运行提示', model: 'gateway-injected' },
    {
      role: 'assistant', content: '转交的答复', provider: 'openclaw', model: 'delivery-mirror',
      openclawDeliveryMirror: { kind: 'channel-final', sourceMessageId: 'source-message' },
    },
  ];
  const doc = await exportDocument(rows.map(row => ({ ...row, timestamp })));

  const senders = [...doc.querySelectorAll('.message-meta .message-sender')];
  expect(senders.map(sender => sender.textContent))
    .toEqual(['You', 'catalog/vendor/model-v2', modelName, 'Assistant', 'Assistant', 'Assistant']);
  expect(senders[2].getAttribute('title')).toBe(modelName);
  expect(doc.querySelectorAll('.message-meta time')).toHaveLength(rows.length);
});

test('renders desktop-style history, tool activity, Markdown, and inert attachment labels', async () => {
  const doc = await exportDocument([
    { role: 'user', content: '请查看附件\nMEDIA: E:\\私有目录\\原始资料.pdf' },
    { role: 'user', content: '内部协作文本', provenance: { kind: 'inter_session', sourceTool: 'collaboration_send' } },
    { role: 'assistant', content: 'HEARTBEAT_OK' },
    { role: 'tool_use', id: 'call-a', name: 'read', toolInput: {}, metadata: { arguments: { offset: 1 } } },
    { role: 'function', tool_call_id: 'call-a', content: '部分读取', error: '权限不足' },
    { role: 'assistant', content: [{ type: 'functionCall', id: 'call-b', name: 'verify', arguments: { value: 2 } }] },
    { role: 'toolResult', toolCallId: 'call-b', content: '核对完成' },
    { role: 'assistant', content: [
      { type: 'text', text: '<think>历史思考</think>\n\n## 检查结果\n\n| 文件 | 状态 |\n| --- | --- |\n| 更新 | 完成 |' },
    ], openclawDelivery: { mediaUrls: ['https://files.example.test/report.pdf?ticket=hidden'] } },
  ]);

  expect(doc.title).toBe('分享 <会话>');
  expect(doc.querySelector('.message.user .bubble')?.textContent).toContain('原始资料.pdf');
  expect(doc.body.textContent).not.toContain('私有目录');
  expect(doc.body.textContent).not.toContain('内部协作文本');
  expect(doc.body.textContent).not.toContain('HEARTBEAT_OK');
  expect(doc.querySelector('.process-item-body')?.textContent).toContain('offset');
  expect(doc.querySelector('.process-item-body')?.textContent).toContain('部分读取');
  expect(doc.querySelector('.process-item-body .tool-error')?.textContent).toBe('权限不足');
  expect(doc.querySelector('.process-status.completed')?.closest('.process-item')?.textContent).toContain('核对完成');
  expect(doc.querySelector('.process')?.textContent).toContain('Verify');
  expect(doc.querySelector('.process')?.textContent).toContain('历史思考');
  expect(doc.querySelector('.process .thinking-heading')?.textContent).toBe('Thinking');
  expect(doc.querySelector('.process .thinking .text-preview-body')?.textContent).toContain('历史思考');
  expect(doc.querySelector('.assistant .bubble')?.textContent).not.toContain('历史思考');
  expect(doc.querySelector('.assistant h2')?.textContent).toBe('检查结果');
  expect(doc.querySelector('table td')?.textContent).toBe('更新');
  expect(doc.querySelector('table')?.parentElement?.getAttribute('tabindex')).toBe('0');
  expect(doc.querySelector('.assistant .attachment-card-name')?.textContent).toBe('report.pdf');
  expect(doc.body.textContent).not.toContain('ticket=hidden');
});

test('shares display-safe diagnostics and retained replies with the desktop error presentation', async () => {
  const logHint = 'For details, open Settings → Logs in the Control UI or run `openclaw logs --follow`.';
  const path = String.raw`C:\Models\.cache`;
  const literal = `<img src=x onerror=alert(1)> **detail**\n${path}\nLogs: keep the user diagnostic`;
  const rows = await enrichSessionExportFailures([
    {
      role: 'assistant', stopReason: 'error', content: `⚠️ OpenClaw could not finish.\n${logHint}`,
      __openclaw: { id: 'empty', runId: 'run-empty' }, error: 'RAW_ERROR_SENTINEL',
    },
    {
      role: 'assistant', stopReason: 'error',
      content: [{ type: 'text', text: 'LLM request rejected: PRIVATE_PROVIDER_PAYLOAD\n\n**部分回复**' }],
    },
    {
      role: 'custom', customType: 'run-failed-before-reply', content: `会话启动失败\n${logHint}`,
      details: { errorKind: 'state_contention', diagnostic: '请稍后重试', error: 'RAW_REPORT_SENTINEL' },
    },
    { role: 'user', content: `我的文档引用 OpenClaw\n\n${logHint}` },
  ], {
    sessionId: 'native-id',
    request: async () => ({
      sessionId: 'native-id',
      failureDetails: { empty: { errorMessage: literal, emptyContent: true } },
    }),
  });
  const doc = await exportDocument(rows);

  const errors = [...doc.querySelectorAll('.message-error')];
  expect(errors.map(row => row.querySelector('.text-preview-body')?.textContent)).toEqual([
    `${PRODUCT_NAME} could not finish: ${literal}`,
    '会话启动失败: 请稍后重试',
  ]);
  expect(errors[0].querySelector('.error-avatar svg')).not.toBeNull();
  expect(errors[0].querySelector('.text-preview-toggle')?.textContent).toBe('错误详情');
  expect(errors[0].querySelector('.text-preview-toggle')?.getAttribute('data-collapse-label')).toBe('收起详情');
  expect(doc.querySelector('.message-error img, .message-error strong, .message-error a')).toBeNull();
  expect(doc.querySelector('.assistant .bubble')?.textContent).toContain('LLM request rejected');
  expect(doc.querySelector('.assistant strong')?.textContent).toBe('部分回复');
  expect(doc.querySelector('.user .bubble')?.textContent).toContain('openclaw logs --follow');
  expect(doc.documentElement.outerHTML).not.toMatch(/RAW_(ERROR|REPORT)_SENTINEL|PRIVATE_PROVIDER_PAYLOAD/u);
  expect([...doc.scripts].map(script => script.textContent)).toEqual([sessionExportDisclosureScript]);
});

test('keeps a recovered partial reply intact without introducing new file deliveries', async () => {
  const partial = 'HTTP 401 is the documented authentication status.\n\nMEDIA: private.txt\n\n[Reference](./private.txt)';
  const rows = await enrichSessionExportFailures([
    { role: 'assistant', stopReason: 'error', content: 'Gateway summary', __openclaw: { id: 'partial', runId: 'run' } },
    { role: 'assistant', stopReason: 'error', text: 'HTTP 503: PRIVATE_TEXT_FIELD' },
    { role: 'assistant', stopReason: 'error', content: [{ type: 'output_text', text: 'HTTP 429: PRIVATE_TEXT_BLOCK' }] },
    { role: 'custom', customType: 'run-failed-before-reply', content: [], errorMessage: 'PRIVATE_RECEIPT_FIELD' },
    { role: 'user', content: 'User reply', message: {
      role: 'custom', customType: 'run-failed-before-reply', content: 'PRIVATE_NESTED_RECEIPT',
    } },
  ], {
    sessionId: 'native-id',
    request: async () => ({ sessionId: 'native-id', failureDetails: {
      partial: { errorMessage: 'HTTP 401', emptyContent: false, partialContent: {
        content: [{ type: 'text', text: partial }], truncated: false, runId: 'run',
      } },
    } }),
  });
  const resolve = vi.fn<SessionExportAttachmentResolver>();
  const doc = await exportDocument(rows, resolve);

  expect(resolve).not.toHaveBeenCalled();
  expect(doc.querySelector('.assistant .bubble')?.textContent).toContain('HTTP 401 is the documented authentication status.');
  expect(doc.querySelector('.assistant .bubble')?.textContent).toContain('MEDIA: private.txt');
  expect(doc.querySelector('.message-error .text-preview-body')?.textContent).toBe('HTTP 401');
  expect(doc.querySelector('.message.user')?.textContent).toContain('User reply');
  expect(doc.body.textContent).toContain('HTTP 503');
  expect(doc.body.textContent).toContain('HTTP 429');
  expect(doc.documentElement.outerHTML).not.toContain('PRIVATE_');
});

test('uses the matched exec call to display public terminal output for a dispatcher result', async () => {
  const doc = await exportDocument([
    { role: 'toolCall', id: 'do-work', name: 'tool_call', runId: 'run', arguments: {
      id: 'openclaw:core:exec', args: { command: 'check' },
    } },
    { role: 'toolResult', toolCallId: 'do-work', toolName: 'tool_call', runId: 'run', isError: true,
      result: {
        content: [{ type: 'text', text: 'Could not continue\n\u001b]8;;https://example.test/hidden-truncated' }],
        details: { aggregated: 'PRIVATE_EXEC_DETAIL' },
      },
    },
  ]);
  const result = doc.querySelector('.failed-tool-result');
  expect(result?.querySelector('pre')?.textContent).toBe('Could not continue\n');
  expect(doc.documentElement.outerHTML).not.toMatch(/PRIVATE_EXEC_DETAIL|hidden-truncated/u);
  expect(doc.querySelector('.process-status.error')?.getAttribute('aria-label')).toBe('错误');
});

test('uses desktop tool labels and summaries while keeping input and result independently folded', async () => {
  const doc = await exportDocument([
    { role: 'toolCall', id: 'report', name: 'read', arguments: { title: 'Read the report', path: '/work/report.pdf' } },
    { role: 'toolResult', toolCallId: 'report', toolName: 'read', content: 'Report contents' },
    { role: 'toolCall', id: 'search', name: 'web_search', arguments: { query: 'quarterly    sales' } },
    { role: 'toolResult', toolCallId: 'search', toolName: 'web_search', content: 'Search results' },
    { role: 'toolCall', id: 'state', name: 'session_status' },
    { role: 'toolResult', toolCallId: 'state', toolName: 'session_status' },
  ]);
  const process = doc.querySelector<HTMLDetailsElement>('.process')!;
  expect(process.open).toBe(false);
  expect(process.querySelector('.process-trigger')?.textContent).toBe('处理过程');
  const summary = process.querySelector<HTMLDetailsElement>('.process-summary-group')!;
  expect(summary.open).toBe(false);
  expect([...summary.querySelectorAll('.process-summary-metric')].map(metric => metric.textContent))
    .toEqual(['Tool 3']);
  const rows = [...process.querySelectorAll<HTMLDetailsElement>('.process-item')];
  expect(rows.map(row => row.querySelector('.process-item-title')?.textContent))
    .toEqual(['Read', 'Web Search', 'Session Status']);
  expect(rows.map(row => row.querySelector('.process-item-summary')?.textContent))
    .toEqual(['Read the report', 'quarterly sales', '']);
  expect(rows[0].querySelector('.process-status')?.getAttribute('aria-label')).toBe('已完成');
  expect(rows[0].querySelector('.process-item-body')?.textContent).toContain('工具参数');
  expect(rows[0].querySelector('.process-item-body')?.textContent).toContain('执行结果');
  expect(rows[2].querySelector('.process-item-body')?.textContent).toContain('无参数');
  expect(rows[2].querySelector('.process-item-body')?.textContent).toContain('无输出');
  process.open = true;
  expect(summary.open).toBe(false);
  summary.open = true;
  rows[0].open = true;
  expect(rows[1].open).toBe(false);
});

test('keeps the confirmed run and elapsed time on the process title and the answer outside it', async () => {
  const runId = 'run-1';
  const receipt = {
    id: 'receipt', sessionId: 'session', clientTurnId: 'input', rootRunId: runId,
    startedAt: 1_000, endedAt: 31_000, state: 'completed', executionOutcome: 'completed',
    executionTiming: { startedAt: 1_000, endedAt: 31_000 },
  } satisfies SessionRunTiming;
  const doc = await exportDocument([
    { role: 'user', content: '请求' },
    { role: 'assistant', __openclaw: { runId }, content: [
      { type: 'thinking', thinking: '核对内容' },
      { type: 'text', text: '先查看文件' },
      { type: 'toolCall', id: 'read-1', name: 'read' },
    ] },
    { role: 'toolResult', runId, toolCallId: 'read-1', content: '工具结果' },
    { role: 'assistant', runId, phase: 'final_answer', content: '核对完毕', timestamp: 31_000 },
    { role: 'assistant', runId, content: [{ type: 'thinking', thinking: '同一运行的后续记录' }] },
    { role: 'assistant', runId, content: '仍然是同一运行' },
  ], undefined, [receipt]);

  const processes = [...doc.querySelectorAll<HTMLDetailsElement>('.process')];
  const title = (row: HTMLDetailsElement) => row.querySelector('.process-trigger')?.textContent;
  expect(processes.map(title)).toEqual(['处理过程', '已完成，用时 30 秒', '处理过程']);
  expect(processes[0].nextElementSibling?.querySelector('.bubble')?.textContent?.trim()).toBe('先查看文件');
  const completedProcess = processes[1];
  expect(completedProcess.open).toBe(false);
  expect(completedProcess.nextElementSibling?.querySelector('.bubble')?.textContent?.trim()).toBe('核对完毕');
  expect(completedProcess.nextElementSibling?.querySelector('footer')?.textContent).not.toContain('用时');
  completedProcess.open = true;
  expect(title(completedProcess)).toBe('已完成，用时 30 秒');
  expect(completedProcess.textContent).toContain('工具结果');
});

test('exports ambiguous process groups and old timing-only receipts with the neutral title', async () => {
  const runId = 'run-1';
  const receipt = {
    id: 'receipt', sessionId: 'session', clientTurnId: 'input', rootRunId: runId,
    startedAt: 1_000, endedAt: 31_000, state: 'completed', executionOutcome: 'completed',
    executionTiming: { startedAt: 1_000, endedAt: 31_000 },
  } satisfies SessionRunTiming;
  const thought = { role: 'assistant', runId, content: [{ type: 'thinking', thinking: '核对内容' }] };
  const answer = { role: 'assistant', runId, content: '核对完毕' };
  const data: Array<[unknown, SessionRunTiming[]]> = [
    [{ ...thought, metadata: { runId: 'other-run' } }, [receipt]],
    [{ ...thought, runId: 'other-run' }, [receipt]],
    [thought, [{ ...receipt, executionOutcome: undefined }]],
    [thought, [receipt, { ...receipt, id: 'duplicate', executionOutcome: undefined }]],
  ];
  for (const [process, runTimings] of data) {
    const doc = await exportDocument([process, answer], undefined, runTimings);
    expect(doc.querySelector('.process-trigger')?.textContent).toBe('处理过程');
  }
});

test('uses the title bar to toggle process groups without changing their individual disclosures', async () => {
  const doc = await exportDocument([
    { role: 'user', content: '检查两个文件' },
    { role: 'toolCall', name: 'read', id: 'first' },
    { role: 'assistant', content: '<details><summary>正文详情</summary>\n\n正文补充\n\n</details>' },
    { role: 'toolCall', name: 'read', id: 'second' },
    { role: 'assistant', content: '已完成' },
  ]);
  const button = doc.querySelector<HTMLButtonElement>('header .titlebar-process-toggle')!;
  const groups = [...doc.querySelectorAll<HTMLDetailsElement>('details.process, details.process-summary-group')];
  const tool = doc.querySelector<HTMLDetailsElement>('details.process-item')!;
  const markdown = doc.querySelector<HTMLDetailsElement>('details.markdown-disclosure')!;
  const script = doc.scripts[0];
  expect(script.textContent).toBe(sessionExportDisclosureScript);
  new Function('document', 'window', script.textContent!)(doc, new EventTarget());

  expect(groups).toHaveLength(4);
  expect(groups.every(group => !group.open)).toBe(true);
  expect(button.disabled).toBe(false);
  expect(button.title).toBe('展开所有过程详情');
  button.click();
  expect(groups.every(group => group.open)).toBe(true);
  expect(button.getAttribute('aria-pressed')).toBe('true');
  expect(button.getAttribute('aria-label')).toBe('折叠所有过程详情');
  expect(tool.open).toBe(false);
  expect(markdown.open).toBe(false);
  tool.open = true;
  markdown.open = true;
  button.click();
  expect(groups.every(group => !group.open)).toBe(true);
  expect(button.getAttribute('aria-pressed')).toBe('false');
  expect(button.title).toBe('展开所有过程详情');
  expect(tool.open).toBe(true);
  expect(markdown.open).toBe(true);
});

test('displays native compaction counts, plain-text summary and distinct operation states', async () => {
  const marker = (__openclaw: Record<string, unknown>) => ({ role: 'system', content: [], __openclaw });
  const original = '摘要第一行\n<em>保留原文</em>';
  const doc = await exportDocument([
    marker({ kind: 'compaction', tokensBefore: 42_000, tokensAfter: 8_000, summary: `${original}\napiKey: SUMMARY_FIXTURE_KEY` }),
    marker({ kind: 'compaction', summary: 'No conversation provided. Unable to determine user goal. No conversation to summarize.' }),
    marker({ kind: 'compaction-skipped', reason: '已低于限制' }),
    marker({ kind: 'compaction-status', phase: 'completed' }),
    marker({ kind: 'compaction-status', phase: 'failed', reason: '原因第一行\n<reason>第二行</reason>\napiKey: REASON_FIXTURE_KEY' }),
    marker({ kind: 'compaction-status', phase: 'aborted', reason: '操作已取消' }),
    marker({ kind: 'compaction-status', phase: 'skipped', reason: '上下文为空' }),
    marker({ kind: 'compaction-status', phase: 'in-progress' }),
  ]);

  expect([...doc.querySelectorAll('.compaction-label')].map(node => node.textContent)).toEqual([
    '42,000 → 8,000 tokens', '无需压缩上下文', '无需压缩上下文', '上下文已压缩',
    '上下文压缩失败', '上下文压缩已取消', '上下文压缩已跳过', '正在压缩上下文…',
  ]);
  expect([...doc.querySelectorAll('.compaction-description')].map(node => node.textContent)).toEqual([
    '已低于限制', '原因第一行\n<reason>第二行</reason>\napiKey: [REDACTED]', '操作已取消', '上下文为空',
  ]);
  const details = doc.querySelector<HTMLDetailsElement>('details.compaction-details')!;
  expect(details.open).toBe(false);
  expect(details.querySelector('summary')?.title).toBe('查看压缩摘要');
  expect(details.querySelector('.compaction-summary')?.textContent).toBe(`${original}\napiKey: [REDACTED]`);
  expect(doc.querySelector('.compaction-divider em, .compaction-divider reason')).toBeNull();
  expect(doc.documentElement.outerHTML).not.toMatch(/SUMMARY_FIXTURE_KEY|REASON_FIXTURE_KEY/u);
  expect(doc.querySelectorAll('details.compaction-details')).toHaveLength(1);
  expect(doc.scripts).toHaveLength(0);
});

test('keeps ordered paired rows in closed summaries and splits at visible commentary', async () => {
  const doc = await exportDocument([
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'Before' }] },
    { role: 'toolCall', id: 'read', name: 'read', arguments: { path: 'report.txt' } },
    { role: 'assistant', phase: 'commentary', content: 'Interim report' },
    { role: 'toolResult', toolCallId: 'read', toolName: 'read', content: 'Result for the first call' },
    { role: 'toolCall', id: 'write', name: 'write', arguments: { path: 'second.txt' } },
    { role: 'toolResult', toolCallId: 'write', toolName: 'write', content: 'Result for the second call' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'After' }] },
  ]);
  const processItems = doc.querySelector('.process-items')!;
  expect([...processItems.children].map(item => item.className))
    .toEqual(['process-summary-group', 'process-commentary', 'process-summary-group']);
  expect(processItems.children[1].textContent).toContain('Interim report');
  const groups = [...processItems.querySelectorAll<HTMLDetailsElement>('.process-summary-group')];
  expect(groups.map(group => group.open)).toEqual([false, false]);
  expect(groups.map(group => [...group.querySelectorAll('.process-summary-metric')].map(metric => metric.textContent)))
    .toEqual([['Thinking 1', 'Tool 1'], ['Thinking 1', 'Tool 1']]);
  expect(groups[0].querySelectorAll('.process-summary-group-items > div')[0].textContent).toContain('Before');
  expect(groups[0].querySelectorAll('.process-summary-group-items > div')[1].textContent).toContain('Result for the first call');
  expect(groups[1].querySelectorAll('.process-summary-group-items > div')[0].textContent).toContain('Result for the second call');
  expect(groups[1].querySelectorAll('.process-summary-group-items > div')[1].textContent).toContain('After');
});

test('puts ordinary long tool text in the shared preview and keeps its attachments available outside', async () => {
  const output = [...Array.from({ length: 15 }, (_, index) => `Line ${index + 1}`), '<span>final line</span>'].join('\n');
  const doc = await exportDocument([
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'Reviewing the report.' }] },
    { role: 'toolCall', id: 'show', name: 'read', arguments: { path: '/work/report.pdf' } },
    {
      role: 'toolResult', toolCallId: 'show', toolName: 'read', error: '<b>detail</b>',
      content: [{ type: 'text', text: output }, { type: 'file', path: '/work/report.pdf' }],
    },
  ], async path => path === '/work/report.pdf'
    ? { href: 'conversation_files/report.pdf', filename: 'report.pdf', mimeType: 'application/pdf' }
    : undefined);
  const preview = doc.querySelector('.tool-result-preview')!;
  expect(preview.querySelector('.text-preview-body pre')?.textContent).toBe(output);
  expect(preview.querySelector('pre.tool-error')?.textContent).toBe('<b>detail</b>');
  expect(preview.querySelector('pre span, pre b')).toBeNull();
  expect(preview.querySelector('.text-preview-toggle')?.getAttribute('aria-label')).toBe('展开');
  expect(preview.querySelector('.text-preview-toggle')?.getAttribute('data-collapse-label')).toBe('收起');
  expect(preview.querySelector('a[download]')).toBeNull();
  expect(preview.nextElementSibling?.querySelector('a')?.getAttribute('href')).toBe('conversation_files/report.pdf');
  expect([...doc.scripts].map(script => script.textContent)).toEqual([sessionExportDisclosureScript]);
  expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'))
    .toContain(`script-src '${sessionExportDisclosureScriptHash}'`);
});

test('enables bulk controls for a static process card but omits the script for authored preview-like markup alone', async () => {
  const authored = { role: 'assistant', content: '<div class="tool-result-preview">Sample code</div>' };
  const doc = await exportDocument([
    { role: 'toolCall', id: 'widget', name: 'show_widget', arguments: { title: 'Card widget' } },
    { role: 'toolResult', toolCallId: 'widget', toolName: 'show_widget', content: 'Private Widget transport fallback' },
    authored,
  ]);
  expect(doc.querySelector('.surface-card')?.textContent).toContain('Card widget');
  expect(doc.querySelector('.tool-result-preview')).toBeNull();
  expect([...doc.scripts].map(script => script.textContent)).toEqual([sessionExportDisclosureScript]);

  const staticDoc = await exportDocument([authored]);
  expect(staticDoc.querySelector('header .titlebar-process-toggle[disabled]')).not.toBeNull();
  expect(staticDoc.scripts).toHaveLength(0);
});

test('turns authored markup and unsafe media into inert content while retaining intentional web links', async () => {
  const doc = await exportDocument([{ role: 'assistant', content: [
    '<script>window.shouldNeverRun = true</script>',
    '',
    '[网站](https://example.test/path) [本地](file:///private) [应用](http://127.0.0.1:19300/private)',
    '',
    '![远程图片](https://example.test/unwanted.png)',
    '',
    '![内嵌图片](data:image/png;base64,eA==)',
    '',
    '```javascript',
    'const sample = "<img onerror=example>";',
    '```',
  ].join('\n') }]);

  expect(doc.querySelector('script, iframe, object, embed, [onerror]')).toBeNull();
  expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toContain("default-src 'none'");
  expect([...doc.querySelectorAll('a')].map(link => link.getAttribute('href'))).toEqual(['https://example.test/path']);
  expect([...doc.querySelectorAll('img')].map(image => image.getAttribute('src'))).toEqual(['data:image/png;base64,eA==']);
  expect(doc.querySelector('.attachment')?.textContent).toBe('远程图片');
  expect(doc.querySelector('.code-block code .hljs-keyword')?.textContent).toBe('const');
});

test('reuses the visible Markdown link for a copied file and keeps the surrounding prose', async () => {
  const filename = 'weekly report.pdf';
  const href = 'conversation_files/weekly%20report.pdf';
  const alias = '/work/weekly report.pdf';
  const markdownPath = 'file:///work/weekly%20report.pdf';
  const resolve = vi.fn<SessionExportAttachmentResolver>(async source =>
    source === alias || source === markdownPath ? { href, filename, mimeType: 'application/pdf' } : undefined);
  const doc = await exportDocument([
    {
      role: 'assistant',
      content: `Compare the [weekly report](${markdownPath}) with last week.\nMEDIA:${alias}\n\n` +
        '```text\nMEDIA:/work/only-an-example.pdf\n```\n\n- ```text\n  MEDIA:/work/nested-example.pdf\n  ```' +
        '\n\n<!--\nMEDIA:/work/comment-example.pdf\n-->',
      __openclaw: { media: [{ path: alias, fileName: filename }] },
    },
    { role: 'assistant', content: 'MEDIA:/work/missing.pdf' },
  ], resolve);
  const links = doc.querySelectorAll('a[download]');
  expect(links).toHaveLength(1);
  expect(links[0].getAttribute('href')).toBe(href);
  expect(links[0].getAttribute('target')).toBe('_blank');
  expect(links[0].parentElement?.textContent).toBe('Compare the weekly report with last week.');
  expect(doc.querySelectorAll('.attachment')).toHaveLength(1);
  expect(doc.querySelector('.attachment-card-name')?.textContent).toBe('missing.pdf');
  expect(doc.querySelector('pre')?.textContent).toContain('MEDIA:/work/only-an-example.pdf');
  expect(doc.querySelector('li pre')?.textContent).toContain('MEDIA:/work/nested-example.pdf');
  expect(doc.body.textContent).toContain('MEDIA:/work/comment-example.pdf');
  expect(resolve.mock.calls.some(([source]) => /example\.pdf$/u.test(source))).toBe(false);
});

test('keeps the native image download when its Markdown preview links to a webpage', async () => {
  const source = 'chart.png';
  const href = 'conversation_files/chart.png';
  const webpage = 'https://reports.example/legend';
  const resolve: SessionExportAttachmentResolver = async reference => reference === source
    ? { href, filename: source, mimeType: 'image/png' } : undefined;
  const doc = await exportDocument([{
    role: 'assistant',
    content: [
      { type: 'text', text: `[![Chart legend](${source})](${webpage})` },
      { type: 'image', url: source, fileName: source },
    ],
  }], resolve);

  const previews = doc.querySelectorAll('.bubble img');
  expect(previews).toHaveLength(1);
  expect(previews[0].getAttribute('src')).toBe(href);
  expect(previews[0].closest('a')?.getAttribute('href')).toBe(webpage);
  const downloads = doc.querySelectorAll('.bubble a[download]');
  expect(downloads).toHaveLength(1);
  expect(downloads[0].getAttribute('href')).toBe(href);
  expect(downloads[0].querySelector('img')).toBeNull();
});

test.each([true, false])('keeps independent downloads that share a saved copy (Markdown first: %s)', async markdownFirst => {
  const first = '/api/chat/media/outgoing/agent%3Amain%3Aconversation/64e9a801-653b-406e-8905-0540175f10de/full';
  const second = first.replace('64e9a801', '64e9a802');
  const href = 'conversation_files/attachments/report.pdf';
  const resolve: SessionExportAttachmentResolver = async source => ({
    href, filename: 'report.pdf', mimeType: 'application/pdf', identity: JSON.stringify(['managed', source]),
  });
  const prose = { type: 'text', text: `Read the [weekly report](${first}).` };
  const separateFile = { type: 'file', url: second, label: 'Archived report' };
  const doc = await exportDocument([{
    role: 'assistant',
    content: [
      ...(markdownFirst ? [prose, separateFile] : [separateFile, prose]),
      { type: 'file', url: first },
    ],
  }], resolve);

  const downloads = [...doc.querySelectorAll('.bubble a[download]')];
  expect(downloads.map(link => link.getAttribute('href'))).toEqual([href, href]);
  expect(downloads.find(link => !link.classList.contains('attachment-card'))?.textContent).toBe('weekly report');
  expect(doc.querySelector('.attachment-card-name')?.textContent).toBe('Archived report');
});

test.each(['user', 'assistant'])('lays out ordered %s attachment images in rows of three', async role => {
  const resolve: SessionExportAttachmentResolver = async source => ({
    href: `conversation_files/${source.split('/').at(-1)}`,
    filename: source.split('/').at(-1)!,
    mimeType: 'image/png',
  });
  const doc = await exportDocument([{
    role,
    content: [
      { type: 'image', url: '/work/1.png' },
      { type: 'text', text: 'MEDIA:/work/2.png\nMEDIA:/work/3.png\nMEDIA:/work/4.png\nSeparator\nMEDIA:/work/5.png' },
      { type: 'image', url: '/work/6.png' },
    ],
  }], resolve);
  const bubble = doc.querySelector('.bubble')!;
  expect([...bubble.children].map(item => item.querySelectorAll('img').length)).toEqual([3, 1, 0, 2]);
  expect(bubble.children[2].textContent).toContain('Separator');
  expect([...bubble.querySelectorAll('img')].map(image => image.getAttribute('src')))
    .toEqual([1, 2, 3, 4, 5, 6].map(value => `conversation_files/${value}.png`));
  expect(bubble.querySelectorAll('a[download]')).toHaveLength(6);
  expect(bubble.querySelectorAll('a[download][target="_blank"][rel="noopener noreferrer"]')).toHaveLength(6);
});

test('preserves authored list positions and uses the same visible name for repeated file references', async () => {
  const source = '/work/manual.pdf';
  const resolve = vi.fn<SessionExportAttachmentResolver>(async () => ({
    href: 'history_files/manual.pdf', filename: 'manual.pdf', mimeType: 'application/pdf', identity: 'manual',
  }));
  const doc = await exportDocument([{
    role: 'assistant', content: [
      { type: 'attachment', attachment: { url: source, label: '用户指南.pdf' } },
      { type: 'text', text: `1. MEDIA: ${source}\n2. MEDIA: ${source}` },
    ],
  }], resolve);
  expect([...doc.querySelectorAll('.attachment-list-marker')].map(node => node.textContent)).toEqual(['1.', '2.']);
  expect([...doc.querySelectorAll('.attachment-card-name')].map(node => node.textContent)).toEqual(['用户指南.pdf', '用户指南.pdf']);
  expect(doc.querySelectorAll('.attachment-card-icon[data-file-icon-kind="pdf"]')).toHaveLength(2);
  expect(doc.querySelectorAll('a.attachment-card[download]')).toHaveLength(2);
});

test('leaves fenced MEDIA literal and retains both inline images with their own bytes', async () => {
  const doc = await exportDocument([{
    role: 'assistant', content: [
      { type: 'text', text: '```text' }, { type: 'citation' },
      { type: 'text', text: '1. MEDIA: manual.pdf\n```' },
      { type: 'file', url: 'manual.pdf' },
      { type: 'image', url: 'unavailable.png', data: 'YWJj', mimeType: 'image/png', alt: 'First image' },
      { type: 'image', url: 'unavailable.png', data: 'YWJk', mimeType: 'image/png', alt: 'Second image' },
    ],
  }], async source => source === 'manual.pdf' ? { href: 'history_files/manual.pdf', filename: 'manual.pdf' } : undefined);
  expect(doc.querySelector('pre')?.textContent).toContain('1. MEDIA: manual.pdf');
  expect(doc.querySelector('a.attachment-card')?.getAttribute('href')).toBe('history_files/manual.pdf');
  expect([...doc.querySelectorAll('.attachment-images img')].map(img => img.getAttribute('src')))
    .toEqual(['data:image/png;base64,YWJj', 'data:image/png;base64,YWJk']);
});

test('renders native players and keeps independent file cards that share a stored copy', async () => {
  const resolve: SessionExportAttachmentResolver = async source => source.endsWith('.wav')
    ? { href: 'history_files/clip.wav', filename: 'clip.wav', mimeType: 'audio/wav' }
    : source.endsWith('.webm') ? { href: 'history_files/film.webm', filename: 'film.webm', mimeType: 'video/webm' }
      : { href: 'history_files/report.pdf', filename: 'report.pdf', mimeType: 'application/pdf', identity: source };
  const doc = await exportDocument([{
    role: 'assistant', content: [
      { type: 'file', url: 'from-first/report.pdf' },
      { type: 'file', url: 'from-second/report.pdf' },
      { type: 'audio', url: 'clip.wav', label: '录音' },
      { type: 'video', url: 'film.webm', label: '视频预览' },
    ],
  }], resolve);
  expect(doc.querySelectorAll('a.attachment-card[href="history_files/report.pdf"]')).toHaveLength(2);
  expect(doc.querySelector('.attachment-player figcaption span')?.textContent).toBe('录音');
  expect(doc.querySelector('audio[controls][aria-label="录音"]')).not.toBeNull();
  expect(doc.querySelector('video[controls][playsinline][aria-label="视频预览"]')).not.toBeNull();
  expect(doc.querySelector('figcaption a[download]')?.getAttribute('href')).toBe('history_files/clip.wav');
});

test('keeps copyable native data outside the inline preview limit and downloads documents without embedding', async () => {
  const resolve = vi.fn<SessionExportAttachmentResolver>(async (_source, { filename, mimeType }) =>
    filename ? { href: `conversation_files/${filename}`, filename, mimeType } : undefined);
  const doc = await exportDocument([{
    role: 'user',
    content: [
      { type: 'input_file', input_file: { filename: 'manual.pdf', mime_type: 'application/pdf', file_data: 'JVBERg==' } },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA'.repeat(1_398_102) },
        fileName: 'large.png', alt: 'Large screenshot' },
      { type: 'file', path: '/work/active.svg', fileName: 'active.svg', mimeType: 'image/svg+xml' },
    ],
  }], resolve);
  expect(resolve).toHaveBeenCalledWith('data:application/pdf;base64,JVBERg==',
    { sourceType: 'attachment', mimeType: 'application/pdf', filename: 'manual.pdf' });
  expect(resolve.mock.calls.some(([source]) => source.startsWith('data:image/png;base64,') && source.length > 5_592_405))
    .toBe(true);
  expect([...doc.querySelectorAll('a[download]')].map(link => link.getAttribute('href')))
    .toEqual(['conversation_files/manual.pdf', 'conversation_files/large.png', 'conversation_files/active.svg']);
  expect(doc.querySelector('img')?.alt).toBe('Large screenshot');
  expect(doc.querySelector('img')?.getAttribute('src')).toBe('conversation_files/large.png');
  expect(doc.querySelectorAll('img')).toHaveLength(1);
  expect(doc.querySelector('object, iframe, embed')).toBeNull();
});

test('grants inbound reads only to canonical user media facts', async () => {
  const canonical = 'media://inbound/canonical.png';
  const canonicalUrl = 'media://inbound/canonical-url.png';
  const legacy = 'media://inbound/legacy.png';
  const text = 'media://inbound/text.png';
  const resolve = vi.fn<SessionExportAttachmentResolver>(async () => undefined);
  await exportDocument([
    {
      role: 'user', content: `MEDIA:${text}`,
      __openclaw: { media: [{ path: canonical }, { path: canonical, url: canonicalUrl }, { path: ' native path.pdf' }] },
      MediaUrls: [null, null, null, legacy],
    },
    { role: 'assistant', __openclaw: { media: [{ url: canonical }] } },
    { role: 'USER', content: [{ type: 'file', path: ' content path.pdf' }], __openclaw: { media: [{ url: canonical }] } },
  ], resolve);
  expect(resolve.mock.calls.map(([source, { sourceType }]) => [source, sourceType]))
    .toEqual([
      [text, 'attachment'], [canonical, 'inbound'], [canonicalUrl, 'inbound'], [' native path.pdf', 'attachment'],
      [legacy, 'attachment'], [canonical, 'attachment'], [' content path.pdf', 'attachment'], [canonical, 'attachment'],
    ]);
});

test('keeps the exact canonical inbound authorization on a listed reference', async () => {
  const source = 'media://inbound/1.png';
  const resolve = vi.fn<SessionExportAttachmentResolver>(async (_source, options) => options.sourceType === 'inbound'
    ? { href: 'history_files/1.png', filename: '1.png' } : undefined);
  const doc = await exportDocument([{ role: 'user', content: `- MEDIA: ${source}`, __openclaw: { media: [{ url: source }] } }], resolve);
  expect(resolve).toHaveBeenCalledExactlyOnceWith(source, { sourceType: 'inbound', filename: undefined, mimeType: undefined });
  expect(doc.querySelector('.attachment-list-marker')?.textContent).toBe('•');
  expect(doc.querySelector('img')?.getAttribute('src')).toBe('history_files/1.png');
});

test('resolves artifact-only tool images from a native result sequence and keeps primary media first', async () => {
  const artifactId = 'artifact_transcript_image_tool-preview';
  const resolve = vi.fn<SessionExportAttachmentResolver>(async (source, options) =>
    source === artifactId && options.sourceType === 'tool-image'
      ? { filename: 'preview.png', mimeType: 'image/png', href: 'conversation_files/preview.png' }
      : undefined);
  const doc = await exportDocument([
    {
      role: 'toolResult', toolCallId: 'tool-preview', toolName: 'read', __openclaw: { seq: 12 },
      content: [
        { type: 'image', artifactId, fileName: 'preview.png', mimeType: 'image/png' },
        { type: 'image', artifactId: 'artifact_transcript_image_with-bytes',
          data: 'YWJj', mimeType: 'image/png', alt: 'inline' },
        { type: 'image', artifactId: 'not_a_native_artifact' },
      ],
    },
    { role: 'toolResult', toolCallId: 'missing-seq', content: [{ type: 'image', artifactId }] },
    { role: 'assistant', content: [{ type: 'image', artifactId }], __openclaw: { seq: 13 } },
  ], resolve);
  expect(resolve.mock.calls.filter(([, options]) => options.sourceType === 'tool-image')).toEqual([
    [artifactId, { sourceType: 'tool-image', messageSeq: 12, mimeType: 'image/png', filename: 'preview.png' }],
  ]);
  expect([...doc.querySelectorAll('.process-item-body img')].map(image => image.getAttribute('src')))
    .toEqual(['conversation_files/preview.png', 'data:image/png;base64,YWJj']);
  expect(doc.querySelector('.process-item-body a[download]')?.getAttribute('target')).toBe('_blank');
  expect(doc.querySelector('.process .process-summary-group')).toBeNull();
});
