import { beforeEach, expect, it, vi } from 'vitest';

import { appendRunToolHistory } from './run-tool-history.js';
import { createRunToolProgress, MAX_TOOL_HISTORY_ENTRY_BYTES } from './run-tool-progress.js';

const { appendTranscript } = vi.hoisted(() => ({ appendTranscript: vi.fn() }));
vi.mock('openclaw/plugin-sdk/session-transcript-runtime', () => ({
  appendSessionTranscriptMessageByIdentityStrict: appendTranscript,
}));

const identity = { sessionKey: 'agent:main:acp:fixture', sessionId: 'physical', runId: 'admitted-run' };

beforeEach(() => {
  appendTranscript.mockReset().mockResolvedValue({ kind: 'result' });
});

it('keeps the reported title and exact Thinking anchor as sparse Tool updates deliver arguments', () => {
  const progress = createRunToolProgress(identity.runId);
  const toolCallId = 'external-private-call-id';
  const password = 'manual-fixture-password-to-mask';
  const rawInput = { path: 'workspace/fixture.md', options: { password, line: 1 } };
  const title = 'Read project notes';
  expect(progress.observe({ toolCallId, kind: 'read', tag: 'tool_call', title }, 'thinking-1')).toBe(true);
  const [initial] = progress.snapshot(identity).tools;
  expect(initial.toolCallId).toMatch(/^acp-tool:[0-9a-f-]{36}:1$/u);
  expect(initial).toMatchObject({ title, afterThinkingItemId: 'thinking-1' });
  expect(initial).not.toHaveProperty('input');
  expect(progress.observe({
    toolCallId, status: 'in_progress', title: `Read ${rawInput.path}`, rawInput,
  }, 'thinking-2')).toBe(false);
  const [updated] = progress.snapshot(identity).tools;
  expect(updated).toMatchObject({ toolCallId: initial.toolCallId, title, target: rawInput.path,
    afterThinkingItemId: 'thinking-1' });
  expect(updated.input).not.toContain(password);
  expect(JSON.parse(updated.input!)).toEqual({
    path: rawInput.path,
    options: { password: expect.any(String), line: 1 },
  });
  expect(progress.history()).toEqual([]);

  progress.observe({ toolCallId, status: 'completed' });
  expect(progress.snapshot(identity).tools).toEqual([{ ...updated, status: 'completed' }]);
  expect(progress.history()).toEqual([{
    toolCallId: initial.toolCallId, kind: 'read', status: 'completed', input: updated.input,
    timestamp: expect.any(Number), title, target: rawInput.path,
  }]);
  const retired = progress.retired(identity);
  expect(retired.tools[0]).not.toHaveProperty('input');
  expect(retired.tools[0].toolCallId).toBe(initial.toolCallId);
  expect(JSON.stringify(retired)).not.toContain(toolCallId);
});

it('decodes structured JSON before redacting credential fields and header tuples', () => {
  const progress = createRunToolProgress(identity.runId);
  const rawInput = JSON.stringify({
    path: 'fixture.md',
    headers: {
      authorization: ['opaque-header-value'],
      'Proxy-Authorization': ['opaque-proxy-value'],
      request: { 'proxy-authorization': 'opaque-scalar-proxy-value' },
    },
    fetch: {
      headers: [[' Authorization ', 'opaque-tuple-value'], ['Accept', 'application/json']],
    },
    password: { value: 'short-fixture-password' },
    ['pass\u202Eword']: 'hidden-under-bidi',
    ['pass\u001Fword']: 'hidden-under-control',
    ['sk-fixture0123456789']: 'hidden-under-secret',
  });
  progress.observe({
    toolCallId: 'adapter-call',
    kind: 'read',
    status: 'completed',
    rawInput,
  });
  const [tool] = progress.snapshot(identity).tools;
  expect(JSON.parse(tool.input!)).toEqual({
    path: 'fixture.md',
    headers: {
      authorization: '[redacted]',
      'Proxy-Authorization': '[redacted]',
      request: { 'proxy-authorization': '[redacted]' },
    },
    fetch: {
      headers: [[' Authorization ', '[redacted]'], ['Accept', 'application/json']],
    },
    password: '[redacted]',
  });
  expect(progress.history()[0]?.input).toBe(tool.input);
  progress.observe({ toolCallId: 'adapter-call', rawInput: '[ -e fixture.md ]' });
  expect(JSON.parse(progress.snapshot(identity).tools[0].input!)).toBe('[ -e fixture.md ]');
});

it('keeps a command in arguments when an unclassified Tool reports JSON-encoded input', () => {
  const progress = createRunToolProgress(identity.runId);
  const command = 'echo fixture';
  progress.observe({
    toolCallId: 'adapter-call', kind: 'other', status: 'completed',
    title: command, rawInput: JSON.stringify({ command }),
  });

  expect(progress.snapshot(identity).tools[0]).not.toHaveProperty('title');
  expect(progress.history()[0]).toMatchObject({ input: JSON.stringify({ command }) });
  expect(progress.history()[0]).not.toHaveProperty('title');
});

it.each([
  ['null', null],
  ['empty object', {}],
  ['empty array', []],
  ['oversized JSON', { context: '字'.repeat(4_100) }],
  ['deep JSON', '['.repeat(40) + '0' + ']'.repeat(40)],
])('clears previous parameters when the adapter replaces them with %s', (_label, rawInput) => {
  const progress = createRunToolProgress(identity.runId);
  const toolCallId = 'adapter-call';
  progress.observe({ toolCallId, kind: 'read', status: 'in_progress', rawInput: { path: 'prior.md' } });
  const [initial] = progress.snapshot(identity).tools;
  progress.observe({ toolCallId, status: 'completed', rawInput });

  const [finished] = progress.snapshot(identity).tools;
  expect(finished.toolCallId).toBe(initial.toolCallId);
  expect(finished).not.toHaveProperty('input');
  expect(progress.history()).toEqual([]);
});

it('releases the old argument reservation when a replacement cannot fit the turn budget', () => {
  const progress = createRunToolProgress(identity.runId);
  progress.observe({ toolCallId: 'replaced', kind: 'read', status: 'in_progress', rawInput: 'x'.repeat(400) });
  const [initial] = progress.snapshot(identity).tools;
  for (let index = 0; index < 12; index += 1) {
    progress.observe({
      toolCallId: `large-${index}`, kind: 'edit', status: 'completed', rawInput: { content: 'x'.repeat(7_700) },
    });
  }
  progress.observe({ toolCallId: 'replaced', status: 'completed', rawInput: 'y'.repeat(5_000) });
  progress.observe({ toolCallId: 'new-small', status: 'completed', rawInput: 'z'.repeat(700) });

  const tools = progress.snapshot(identity).tools;
  expect(tools[0].toolCallId).toBe(initial.toolCallId);
  expect(tools[0]).not.toHaveProperty('input');
  expect(tools.at(-1)?.input).toBe(JSON.stringify('z'.repeat(700)));
  expect(progress.history().map(tool => tool.toolCallId)).not.toContain(initial.toolCallId);
});

it('keeps live metadata and updated arguments when only display metadata exceeds the turn budget', () => {
  const progress = createRunToolProgress(identity.runId);
  for (let index = 0; index < 11; index += 1) {
    progress.observe({ toolCallId: `large-${index}`, status: 'completed', rawInput: { content: 'x'.repeat(8_000) } });
  }
  const toolCallId = 'updated';
  const title = 'Open the file';
  progress.observe({ toolCallId, kind: 'read', status: 'in_progress', title, rawInput: 'x'.repeat(5_300) });

  const input = 'y'.repeat(5_400);
  const target = '目标'.repeat(120);
  progress.observe({ toolCallId, status: 'completed', rawInput: input, locations: [{ path: target }] });

  expect(progress.snapshot(identity).tools.at(-1)).toMatchObject({ title, target, input: JSON.stringify(input) });
  expect(progress.history()).toHaveLength(12);
  expect(progress.history().at(-1)).toMatchObject({ input: JSON.stringify(input), title, target });
});

it('retains earlier Tool arguments for native history outside the recent progress window', () => {
  const progress = createRunToolProgress(identity.runId);
  const rawInput = { path: 'first.md' };
  progress.observe({ toolCallId: 'first', kind: 'read', status: 'in_progress', rawInput });
  const [first] = progress.snapshot(identity).tools;
  for (let index = 0; index < 40; index += 1) {
    const toolCallId = `read-${index}`;
    progress.observe({ toolCallId, kind: 'read', status: 'completed', rawInput: { path: `${toolCallId}.md` } });
  }
  progress.observe({ toolCallId: 'first', status: 'completed' });

  expect(progress.snapshot(identity).tools).toHaveLength(32);
  expect(progress.retired(identity).tools.map(tool => tool.toolCallId)).not.toContain(first.toolCallId);
  expect(progress.history()).toHaveLength(41);
  expect(progress.history()[0]).toMatchObject({
    toolCallId: first.toolCallId, status: 'completed', input: JSON.stringify(rawInput),
  });
});

it('writes one context-excluded native row with exact ordered display pairs and observed arguments', async () => {
  const progress = createRunToolProgress(identity.runId);
  progress.observe({ toolCallId: 'adapter-failed', kind: 'execute', status: 'pending', title: 'Terminal' });
  progress.observe({ toolCallId: 'adapter-failed', status: 'failed', title: 'echo fixture', rawInput: { command: 'echo fixture' } });
  progress.observe({ toolCallId: 'adapter-pending', kind: 'read', status: 'pending', rawInput: { path: 'pending' } });
  progress.observe({ toolCallId: 'adapter-completed', kind: 'custom_lookup', status: 'in_progress', rawInput: { path: 'fixture.md' } });
  progress.observe({ toolCallId: 'adapter-completed', status: 'completed' });
  const tools = progress.history();
  const [failed, completed] = tools;
  const source = () => {};
  await appendRunToolHistory({ ...identity, agentId: 'main', storePath: 'unused-store', source, tools });

  expect(appendTranscript).toHaveBeenCalledExactlyOnceWith({
    ...identity, agentId: 'main', storePath: 'unused-store', updateMode: 'none', preparation: { source },
    message: {
      role: 'custom', customType: 'acp-tool-activity', display: true, excludeFromContext: true,
      timestamp: failed.timestamp, runId: identity.runId, idempotencyKey: `${failed.toolCallId}:history`,
      content: [
        { type: 'toolCall', id: failed.toolCallId, name: 'tool', kind: 'execute', title: 'Terminal',
          arguments: { command: 'echo fixture' }, runId: identity.runId },
        { type: 'toolResult', toolCallId: failed.toolCallId, toolName: 'tool', isError: true, runId: identity.runId },
        { type: 'toolCall', id: completed.toolCallId, name: 'tool', kind: 'custom_lookup', target: 'fixture.md',
          arguments: { path: 'fixture.md' }, runId: identity.runId },
        { type: 'toolResult', toolCallId: completed.toolCallId, toolName: 'tool', isError: false, runId: identity.runId },
      ],
    },
  });
});

it('persists every live Tool input within the native row budget', async () => {
  const scopedIdentity = { ...identity, runId: 'native-"运行"'.repeat(20) };
  const progress = createRunToolProgress(scopedIdentity.runId);
  for (let index = 0; index < 16; index += 1) {
    progress.observe({ toolCallId: `large-${index}`, kind: 'edit', status: 'completed',
      title: '标题'.repeat(120),
      rawInput: { content: 'x'.repeat(7_700) } });
  }
  progress.observe({ toolCallId: 'small-late', kind: 'read', status: 'completed', rawInput: { path: 'small-late.md' } });
  const accepted = progress.snapshot(scopedIdentity).tools.filter(tool => tool.input !== undefined);
  for (let index = 0; index < 16; index += 1) {
    progress.observe({ toolCallId: `large-${index}`, locations: [{ path: '目标'.repeat(120) }] });
  }
  const live = progress.snapshot(scopedIdentity).tools.filter(tool => tool.input !== undefined);
  await appendRunToolHistory({ ...scopedIdentity, agentId: 'main', source: () => {}, tools: progress.history() });

  expect(live.map(tool => tool.toolCallId)).toEqual(accepted.map(tool => tool.toolCallId));
  expect(appendTranscript).toHaveBeenCalledOnce();
  const message = appendTranscript.mock.calls[0][0].message;
  expect(Buffer.byteLength(JSON.stringify(message))).toBeLessThanOrEqual(MAX_TOOL_HISTORY_ENTRY_BYTES);
  expect(live.length).toBeLessThan(17);
  const calls = message.content.filter((block: { type: string }) => block.type === 'toolCall');
  expect(calls).toEqual(live.map(tool => expect.objectContaining({
    id: tool.toolCallId, arguments: JSON.parse(tool.input!),
  })));
  expect(calls[0]).toMatchObject({ title: live[0].title, target: live[0].target });
  expect(calls.some((call: { target?: string }, index: number) =>
    live[index].target !== undefined && call.target === undefined,
  )).toBe(true);
  expect(message.content.at(-2)).toMatchObject({ arguments: { path: 'small-late.md' } });
});

it('keeps rejected or unavailable native storage observational', async () => {
  const progress = createRunToolProgress(identity.runId);
  for (const toolCallId of ['read-one', 'read-two']) {
    progress.observe({ toolCallId, kind: 'read', status: 'completed', rawInput: { path: `${toolCallId}.md` } });
  }
  const params = { ...identity, agentId: 'main', source: () => {}, tools: progress.history() };
  appendTranscript.mockResolvedValueOnce({ kind: 'rejected', reason: 'session-rebound' });
  await appendRunToolHistory(params);
  expect(appendTranscript).toHaveBeenCalledOnce();

  appendTranscript.mockClear().mockRejectedValueOnce(new Error('Native storage unavailable'));
  await expect(appendRunToolHistory(params)).resolves.toBeUndefined();
  expect(appendTranscript).toHaveBeenCalledOnce();
});
