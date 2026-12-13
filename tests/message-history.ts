import assert from 'node:assert/strict';
import type { SessionEvent } from '@deepseek-ai/dsh-session';

import { historyPoints } from '../src/host/history-points.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  requestCount(): number;
}

function verifyEditAfterCancelledGuide() {
  const guide = { id: 'guide', source: { kind: 'user' } };
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'user/message', data: { id: 'previous', source: { kind: 'user' } } },
    { type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, inserted: [guide] } },
    { type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } },
    { type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'step/start', data: { turn: 2, step: 1 } },
    { type: 'user/message', data: { id: 'latest', source: { kind: 'user' } } },
    { type: 'assistant/message', data: { turn: 2, step: 1, message: { content: [{ type: 'text', text: 'reply' }] } } },
    { type: 'step/end', data: { turn: 2, step: 1 } },
    { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
  ].map((event, seq) => ({ ...event, seq, time: seq })) as SessionEvent[];
  const points = historyPoints(events);
  assert.deepEqual(points?.edit, { messageId: 'latest', at: 6 });
  assert.deepEqual([...points?.replies ?? []], [['latest', 12]]);
}

export async function verifyMessageHistory({ run, click, check, send, reply, requestCount }: Harness) {
  verifyEditAfterCancelledGuide();
  const state = () => run<Snapshot>('window.harness.state()');
  const users = (view: Snapshot) => view.messages.filter(row => row.role === 'user');
  await click('#new-session');
  await check('empty history fixture', "q('#prompt:enabled') && !root");
  await send('分支上下文');
  await reply(1);
  await check('copy actions visible on both messages',
    "[...document.querySelectorAll('.chat-meta .chat-copy')].filter(el => getComputedStyle(el).opacity === '1').length === 2");
  await run(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['历史附件正文'], 'history.txt', {type:'text/plain'}));
    q('#prompt').dispatchEvent(new DragEvent('drop', {bubbles:true, cancelable:true, dataTransfer:transfer}));
  })()`);
  await check('original message has an attachment', "q('[data-attachments=draft]')?.textContent.includes('history.txt')");
  await send('原始末条消息');
  await reply(2);
  const source = await state();
  const [first, second] = users(source);
  assert.ok(first.canFork && second.canFork && second.canEdit && !first.canEdit);
  const requests = requestCount();
  await click('.chat-fork:enabled');
  await check('branch through the first reply only', "q('#prompt:enabled') && chat('.chat-group--user')?.textContent.includes('分支上下文') && !root.textContent.includes('原始末条消息')");
  const branch = await state();
  assert.notEqual(branch.sessionId, source.sessionId);
  assert.equal(users(branch).length, 1);
  assert.equal(requestCount(), requests, 'Fork should not issue a model request');
  await click('[data-session-id="' + source.sessionId + '"]');
  await check('return to intact original', "q('#prompt:enabled') && root?.textContent.includes('原始末条消息')");
  assert.deepEqual((await state()).messages, source.messages);
  await click('.chat-edit:enabled');
  await check('edit creates a new draft with the original attachment',
    "q('#prompt:enabled')?.value === '原始末条消息' && q('[data-attachments=draft]')?.textContent.includes('history.txt')");
  const edit = await state();
  assert.notEqual(edit.sessionId, source.sessionId);
  assert.deepEqual(users(edit).map(row => row.text), ['分支上下文']);
  assert.equal(requestCount(), requests, 'Edit should wait for an explicit send');
  await send('改过的末条消息');
  await reply(2);
  const resent = users(await state()).at(-1)!;
  const file = await run<{ data: string }>(`window.harness.preview(${JSON.stringify(edit.sessionId)}, ${JSON.stringify(resent.id)}, 0)`);
  assert.equal(file.data, '历史附件正文');
  assert.equal(requestCount(), requests + 1);
  await click('[data-session-id="' + source.sessionId + '"]');
  await check('source remains available after sending edited branch', "q('#prompt:enabled') && root?.textContent.includes('原始末条消息')");
  assert.deepEqual((await state()).messages, source.messages);
}
