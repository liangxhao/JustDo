import assert from 'node:assert/strict';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string): Promise<void>;
  capture(name: string): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  resume(): void;
  resumeBad(): void;
}

export async function verifyChatNavigation({ run, click, check, capture, send, reply, resume, resumeBad }: Harness) {
  const state = () => run<Snapshot>('window.harness.state()');
  const drop = (name: string, data: string | number[], mediaType: string) => run(`(() => {
    const transfer = new DataTransfer();
    const content = ${typeof data === 'string' ? JSON.stringify(data) : 'Uint8Array.from(' + JSON.stringify(data) + ')'};
    transfer.items.add(new File([content], ${JSON.stringify(name)}, {type:${JSON.stringify(mediaType)}}));
    q('#prompt').dispatchEvent(new DragEvent('drop', { bubbles:true, cancelable:true, dataTransfer:transfer }));
  })()`);
  const { sessionId, messages } = await state();
  const turn = messages.filter(message => message.role === 'user').length;
  await send('排队测试');
  await check('streaming draft', "q('#queue-next') && root?.textContent.includes('排队响应中')");
  const { runId } = await state();
  assert.ok(runId);
  await run("input('#prompt', '验证后续轮')");
  await drop('queue.txt', '排队附件正文', 'text/plain');
  await check('pending turn can attach', "q('[data-attachments=draft]')?.textContent.includes('queue.txt') && q('#queue-next:enabled')");
  await click('#queue-next');
  await check('queued once', "q('#queued-input')?.textContent.includes('queue.txt') && !q('#queue-next') && !q('#prompt').value && !q('[data-attachments=draft]')");
  await click('#queued-input button');
  await check('withdraw to draft', "q('#queue-next:enabled') && q('#prompt').value === '验证后续轮' && q('[data-attachments=draft]')?.textContent.includes('queue.txt')");
  await click('#queue-next');
  await run("input('#prompt', '保留新草稿')");
  await capture('desktop-queue.png');
  resume();
  assert.match(await reply(turn + 2), /定位的专属文本/);
  assert.ok((await state()).messages.some(message => message.role === 'user' &&
    message.attachments?.some(attachment => attachment.name === 'queue.txt')));
  assert.equal(await run("q('#prompt').value"), '保留新草稿');
  assert.notEqual((await state()).settledRunId, runId);
  await run("input('#prompt', '')");
  await click('#new-session');
  await check('new chat before finding', "q('#prompt:enabled') && !root");
  await click('#open-search');
  await run("input('#session-search', '定位的专属文本')");
  await check('full text hit', "q('.search-hit:enabled small')?.textContent.includes('定位的专属文本')");
  await click('.search-hit');
  await check('jump to message', "q('.chat-find-bar input')?.value === '定位的专属文本' && CSS.highlights.get('chat-current')?.size === 1");
  assert.equal((await state()).sessionId, sessionId);
  await click('#chat-find');
  await check('workspace link', "chat('.chat-markdown [data-file-path=\"项目记录.txt\"]') && !chat('[data-file-path*=outside]')");
  await click('.chat-markdown [data-file-path="项目记录.txt"]');
  await check('preview linked file', "q('#file-text')?.textContent.includes('四件') && q('#file-text').checkVisibility()");
  await click('#panel-close');
  await check('back to launcher', "q('#tool-terminal')?.checkVisibility()");
  await send('排队测试中断');
  await check('can queue while streaming', "q('#queue-next') && q('#stop button:enabled')");
  await run("input('#prompt', '退回草稿')");
  await drop('restore-first.txt', 'first', 'text/plain');
  await check('first queued attachment', "q('[data-attachments=draft]')?.textContent.includes('restore-first.txt') && q('#queue-next:enabled')");
  await click('#queue-next');
  await check('queued before stop', "q('#queued-input')");
  await drop('restore-later.txt', 'later', 'text/plain');
  await check('separate draft attachment before stop', "q('[data-attachments=draft]')?.textContent.includes('restore-later.txt') && q('#stop button:enabled')");
  await click('#stop button');
  await check('stopping preserves draft', "q('#prompt')?.value === '退回草稿' && !q('#queued-input') && (await window.harness.state()).outcome === 'aborted'");
  assert.deepEqual(await run("Array.from(document.querySelectorAll('[data-attachments=draft] [data-preview] span'), element => element.textContent)"),
    ['restore-first.txt', 'restore-later.txt']);
  for (const index of [1, 0]) {
    await click('[data-attachments=draft] [data-remove="' + index + '"]');
    await check('remove restored file', "!q('[data-attachments=draft] [data-remove=\"" + index + "\"]')");
  }
  await run("input('#prompt', '')");
  const beforeRejected = (await state()).messages.filter(message => message.role === 'user').length;
  await send('拒绝排队附件测试');
  await check('running before broken attachment', "q('#queue-next') && root?.textContent.includes('等待附件排队')");
  await drop('broken.png', [137, 80, 78, 71, 13, 10, 26, 10], 'image/png');
  await run("input('#prompt', '附件待修复')");
  await check('broken image has entered the draft', "q('[data-attachments=draft]')?.textContent.includes('broken.png') && q('#queue-next:enabled')");
  await click('#queue-next');
  await check('broken attachment queued', "q('#queued-input')?.textContent.includes('broken.png')");
  await run("input('#prompt', '后写的草稿')");
  resumeBad();
  await check('definite attachment rejection restores both drafts',
    `q('#prompt:enabled')?.value === ${JSON.stringify('附件待修复\n\n后写的草稿')} &&
      q('[data-attachments=draft]')?.textContent.includes('broken.png') && q('.notice')`);
  assert.equal((await state()).messages.filter(message => message.role === 'user').length, beforeRejected + 1);
  await click('[data-attachments=draft] [data-remove="0"]');
  await check('remove invalid attachment', "!q('[data-attachments=draft]')");
  await run("input('#prompt', '')");
}
