import assert from 'node:assert/strict';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { WebContents } from 'electron';

import { historyPoints } from '../../src/host/session/history-points.js';
import { openSessionMenu } from './management.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  restart(): Promise<void>;
  requestCount(): number;
  pointer: WebContents['debugger'];
  capture(name: string): Promise<void>;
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
  assert.equal(points?.edit?.messageId, 'latest');
  assert.equal(points?.edit?.at, 6);
  assert.deepEqual([...points?.replies ?? []], [['latest', 12]]);
  const running = historyPoints([...events,
    { type: 'turn/start', data: { turn: 3 }, seq: 13, time: 13 } as SessionEvent,
    { type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, inserted: [guide] }, seq: 14, time: 14 } as SessionEvent,
  ]);
  assert.deepEqual([...(running?.replies ?? [])], [['latest', 12]]);
  assert.equal(running?.edit, undefined);
}

export async function verifyMessageHistory({ run, click, check, send, reply, restart, requestCount, pointer, capture }: Harness) {
  verifyEditAfterCancelledGuide();
  const state = () => run<Snapshot>('window.harness.state()');
  const users = (view: Snapshot) => view.messages.filter(row => row.role === 'user');
  await click('#new-session');
  await check('empty history fixture', "q('#prompt:enabled') && !root");
  const blank = await state();
  await run("input('#prompt','还未发送的新对话')");
  await check('typing a new chat leaves it out of the conversation list',
    `!q('[data-session-id="${blank.sessionId}"]') && q('#prompt').value === '还未发送的新对话'`);
  await send('分支上下文');
  await reply(1);
  await check('desktop page permits clipboard writes without granting clipboard reads', `
    (await navigator.permissions.query({ name: 'clipboard-write', allowWithoutGesture: false })).state === 'granted' &&
    (await navigator.permissions.query({ name: 'clipboard-read' })).state === 'denied'`);
  const userCopy = '.chat-group--user .chat-message-bubble > .chat-message-copy';
  const assistantCopy = '.chat-group--assistant .chat-answer .chat-message-bubble > .chat-message-copy';
  await check('copy buttons are anchored to the upper-right corners of both bubbles', `[${JSON.stringify(userCopy)}, ${JSON.stringify(assistantCopy)}]
    .every(selector => {
      const button = chat(selector);
      if (!button || getComputedStyle(button).position !== 'absolute') return false;
      const rect = button.getBoundingClientRect(), bubble = button.parentElement.getBoundingClientRect();
      return rect.width === 24 && rect.height === 24 &&
        Math.abs(rect.top - bubble.top - 6) <= 1 && Math.abs(bubble.right - rect.right - 6) <= 1;
    }) && !chat('.chat-meta .chat-copy') && !chat('button[aria-label="引用到输入框"]')`);
  const target = JSON.stringify(userCopy);
  const point = await run<{ x: number; y: number }>(`(() => {
    const rect = chat(${target}).getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  pointer.attach('1.3');
  try {
    await pointer.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
    await check('bubble copy is hidden when the pointer is away',
      `!matchMedia('(hover: hover)').matches || getComputedStyle(chat(${target})).opacity === '0'`);
    await pointer.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await check('hover reveals a clickable floating copy button', `getComputedStyle(chat(${target})).opacity === '1' &&
      document.elementFromPoint(${point.x}, ${point.y})?.closest(${target}) === chat(${target})`);
    await check('the last user message has edit and delete beside the author', `(() => {
      const edit = chat('.chat-group--user .chat-meta .chat-edit');
      const remove = edit?.nextElementSibling;
      return remove?.matches('.chat-message-delete') && edit.parentElement.nextElementSibling?.matches('.chat-author') &&
        edit.getBoundingClientRect().width === 30 && remove.getBoundingClientRect().width === 30 &&
        getComputedStyle(edit.parentElement).opacity === '1';
    })()`);
    await capture('desktop-message-actions.png');
    const copied = await run<string>(`(() => {
      const write = navigator.clipboard.writeText;
      let text;
      navigator.clipboard.writeText = async value => { text = value; };
      try { chat(${target}).click(); return text; }
      finally { navigator.clipboard.writeText = write; }
    })()`);
    assert.equal(copied, '分支上下文');
    await check('copy button shows success feedback', `chat(${target}).dataset.copyState === 'copied'`);
  } finally {
    await pointer.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
    pointer.detach();
  }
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
  await check('only the latest user bubble has history actions', `(() => {
    const rows = [...root.querySelectorAll('.chat-group--user')];
    return rows.length === 2 && !rows[0].querySelector('.user-message-actions') &&
      rows[1].querySelector('.chat-edit[aria-label="编辑最后一条消息"]') && rows[1].querySelector('.chat-message-delete');
  })()`);
  const requests = requestCount();
  assert.equal(await run(`window.harness.manage(${JSON.stringify(source.sessionId)}, ${JSON.stringify(source.sessionId)},
    {type:'delete-message', messageId:${JSON.stringify(first.id)}}).then(() => true, () => false)`), false);
  await click('.chat-fork:enabled');
  await check('branch through the first reply only', "q('#prompt:enabled') && chat('.chat-group--user')?.textContent.includes('分支上下文') && !root.textContent.includes('原始末条消息')");
  const branch = await state();
  assert.notEqual(branch.sessionId, source.sessionId);
  assert.equal(branch.settledRunId, undefined);
  assert.equal(users(branch).length, 1);
  assert.equal(requestCount(), requests, 'Fork should not issue a model request');
  await click('[data-session-id="' + source.sessionId + '"]');
  await check('return to intact original', "q('#prompt:enabled') && root?.textContent.includes('原始末条消息')");
  const before = await state();
  assert.deepEqual(before.messages, source.messages);
  assert.deepEqual(before.sessions?.map(row => row.id).sort(), [...(source.sessions ?? []).map(row => row.id), branch.sessionId].sort());
  await run("input('#prompt','独立主输入框草稿')");
  await check('an existing conversation keeps its row without a draft badge',
    `q('[data-session-id="${source.sessionId}"][aria-current=page]') && !q('[data-session-id="${source.sessionId}"] small')`);
  await click('.chat-edit:enabled');
  await check('edit opens a focused inline editor with the original text',
    "q('.user-message-editor__input')?.value === '原始末条消息' && document.activeElement === q('.user-message-editor__input') && q('#prompt').value === '独立主输入框草稿'");
  await run("input('.user-message-editor__input','取消后的改动')");
  await click('.user-message-editor__actions button[type=button]');
  await check('cancel keeps the last message', "!q('.user-message-editor') && root.textContent.includes('原始末条消息')");
  assert.deepEqual((await state()).messages, source.messages);
  assert.equal(requestCount(), requests);
  await click('.chat-edit:enabled');
  await run("input('.user-message-editor__input','改过的末条消息')");
  await click('.user-message-editor__submit:enabled');
  await reply(2);
  const edited = await state();
  assert.equal(edited.sessionId, source.sessionId);
  assert.deepEqual(users(edited).map(row => row.text), ['分支上下文', '改过的末条消息']);
  assert.deepEqual(edited.sessions, before.sessions, 'Editing preserves the conversation rows and their order');
  const resent = users(edited).at(-1)!;
  const file = await run<{ data: string }>(`window.harness.preview(${JSON.stringify(source.sessionId)}, ${JSON.stringify(resent.id)}, 0)`);
  assert.equal(file.data, '历史附件正文');
  assert.equal(requestCount(), requests + 1);
  assert.equal(await run("q('#prompt').value"), '独立主输入框草稿');

  await click('.chat-message-delete');
  await check('delete asks for confirmation', "q('.user-message-delete-dialog[open]')");
  await click('.user-message-delete-dialog footer button[type=button]');
  assert.deepEqual((await state()).messages, edited.messages);
  await click('.chat-message-delete');
  await click('.user-message-delete-confirm');
  await check('delete keeps only the previous turn', "q('#prompt:enabled') && root?.textContent.includes('分支上下文') && !root.textContent.includes('改过的末条消息')");
  const withdrawn = await state();
  assert.equal(withdrawn.sessionId, source.sessionId);
  assert.deepEqual(withdrawn.sessions, before.sessions);
  assert.deepEqual(users(withdrawn).map(row => row.id), [first.id]);
  assert.equal(await run("q('#prompt').value"), '独立主输入框草稿');
  assert.equal(requestCount(), requests + 1);
  await restart();
  await check('deleted turn stays absent after restart', "q('#prompt:enabled') && root?.textContent.includes('分支上下文') && !root.textContent.includes('改过的末条消息')");
  assert.equal((await state()).sessionId, source.sessionId);
  await click('.chat-message-delete');
  await click('.user-message-delete-confirm');
  const emptySource = `q('#prompt:enabled') && !root && q('[data-session-id="${source.sessionId}"][aria-current=page]')`;
  await check('deleting the only turn keeps the same empty conversation listed', emptySource);
  assert.equal((await state()).sessionId, source.sessionId);
  const emptyDirectory = before.sessions?.map(row => row.id === source.sessionId ? { ...row, title: '' } : row);
  assert.deepEqual((await state()).sessions, emptyDirectory);
  await restart();
  const remainingTitles = JSON.stringify(emptyDirectory?.map(({ id, title }) => [id, title]));
  await check('the now-empty conversation stays listed and native titles restore after restart', `${emptySource} &&
    JSON.stringify((await window.harness.state()).sessions?.map(({ id, title }) => [id, title])) === ${JSON.stringify(remainingTitles)}`);
  assert.deepEqual((await state()).sessions, emptyDirectory);

  await click('[data-session-id="' + branch.sessionId + '"]');
  await check('the last inherited turn can be changed in the branch', "q('#prompt:enabled') && q('.chat-message-delete')");
  await click('.chat-message-delete');
  await click('.user-message-delete-confirm');
  await check('deleting inherited history leaves the same empty branch listed',
    `q('#prompt:enabled') && !root && q('[data-session-id="${branch.sessionId}"][aria-current=page]')`);
  assert.equal((await state()).sessionId, branch.sessionId);
  assert.equal(requestCount(), requests + 1);

  await send('运行中分支的已完成上下文');
  await reply(1);
  const earlier = await state();
  await send('再次询问后停止');
  await check('a running turn awaits a tool answer', "q('#pending-question')?.textContent.includes('需要哪些章节？')");
  const running = await state();
  const runningRequests = requestCount();
  assert.ok(running.runId && running.question?.id);
  await run("input('#prompt', '只留在原对话的排队消息')");
  await click('#queue-next');
  await check('the pending run owns a queued message', "q('#queued-input')?.textContent.includes('只留在原对话的排队消息')");
  await check('a prior reply remains forkable with the current turn running',
    "chat('.chat-fork:enabled') && !chat('.chat-edit') && !chat('.chat-message-delete')");
  await click('.chat-fork:enabled');
  await check('live fork adds a separate conversation', `(await window.harness.state()).sessions.length === ${running.sessions!.length + 1}`);
  const forked = (await state()).sessions!.find(row => !running.sessions!.some(old => old.id === row.id))!;
  await openSessionMenu(check);
  await click('#duplicate-chat:enabled:not([aria-disabled=true])');
  await check('live copy adds a separate conversation', `(await window.harness.state()).sessions.length === ${running.sessions!.length + 2}`);
  const duplicated = await state();
  const copy = duplicated.sessions!.find(row => row.id !== forked.id && !running.sessions!.some(old => old.id === row.id))!;
  assert.equal(duplicated.sessionId, running.sessionId);
  assert.equal(duplicated.runId, running.runId);
  assert.deepEqual(duplicated.question, running.question);
  await check('fork and copy leave the queued draft with the original run', "q('#queued-input')?.textContent.includes('只留在原对话的排队消息')");
  assert.equal(requestCount(), runningRequests);
  await click('.question-close');
  await check('the original tool can continue under the same run',
    `q('#pending-question')?.textContent.includes('还有其他需求吗？') &&
      (await window.harness.state()).runId === ${JSON.stringify(running.runId)}`);
  await click('#stop button');
  await check('the original turn can still be stopped', "(await window.harness.state()).status === 'ready' && !q('#pending-question')");
  const afterStop = requestCount();
  await click(`[data-session-id="${copy.id}"]`);
  await check('the copied context opens idle without the original interaction',
    `(await window.harness.state()).sessionId === ${JSON.stringify(copy.id)} && q('#prompt:enabled') && !q('#pending-question')`);
  const copied = await state();
  assert.equal(copied.sessionId, copy.id);
  assert.deepEqual(users(copied).map(row => row.id), users(running).map(row => row.id));
  await click(`[data-session-id="${forked.id}"]`);
  await check('the live fork opens at the chosen reply',
    `(await window.harness.state()).sessionId === ${JSON.stringify(forked.id)} && q('#prompt:enabled') && !q('#pending-question')`);
  const liveFork = await state();
  assert.equal(liveFork.sessionId, forked.id);
  assert.deepEqual(users(liveFork).map(row => row.id), users(earlier).map(row => row.id));
  assert.equal(requestCount(), afterStop);
}
