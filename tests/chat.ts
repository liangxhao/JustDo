import assert from 'node:assert/strict';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string): Promise<void>;
  capture(name: string): Promise<void>;
}

// Called immediately after the first completed two-step question.
export async function verifyChat({ run, click, check, capture }: Harness) {
  await check('chat authors use You and the recorded model',
    "chat('.chat-group--user .chat-author')?.textContent === 'You' && " +
    "chat('.chat-group--assistant .chat-author')?.textContent === 'controlled'");
  await check('short user bubble fits its own text and stays aligned to the right', `(() => {
    const bubble = chat('.chat-group--user .chat-plain');
    const rect = bubble.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(bubble);
    const { paddingLeft, paddingRight } = getComputedStyle(bubble);
    return Math.abs(rect.width - range.getBoundingClientRect().width - parseFloat(paddingLeft) - parseFloat(paddingRight)) < 1 &&
      rect.right === bubble.parentElement.getBoundingClientRect().right &&
      rect.width < bubble.parentElement.getBoundingClientRect().width;
  })()`);
  const hit = "CSS.highlights.get('chat-current')?.values().next().value";
  const press = (key: string, options = '') => run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown'," +
    "{bubbles:true, cancelable:true, key:'" + key + "'" + options + "}))");
  await check('chat actions', "q('#chat-find') && q('#chat-expand') && chat('.completed-process:not([open])')");
  await click('.completed-process > summary');
  await check('manual process state', "chat('.completed-process[open] details:not([open])')");
  const layout = `[chat('.chat-scroll'), q('.thread > .composer')].map(el => {
    const { top, height } = el.getBoundingClientRect();
    return { top, height };
  })`;
  const beforeFind = await run(layout);
  await press('f', ',ctrlKey:true');
  await check('find in chat', "document.activeElement === chat('.chat-find-bar input')");
  assert.deepEqual(await run(layout), beforeFind);
  await check('find floats over the upper-right of the message viewport', `(() => {
    const bar = chat('.chat-find-bar').getBoundingClientRect();
    const view = chat('.chat-scroll').getBoundingClientRect();
    return bar.top > view.top && bar.top - view.top <= 12 && bar.bottom < view.bottom &&
      bar.left >= view.left && view.right - bar.right >= 0 && view.right - bar.right <= 12;
  })()`);
  const findBounds = "chat('.chat-find-bar').getBoundingClientRect().toJSON()";
  const floatingBounds = await run(findBounds);
  await run("input('.chat-find-bar input','核对条目 14')");
  await check('find hidden thinking once', "CSS.highlights.get('chat-matches')?.size === 1 && " +
    hit + "?.startContainer.parentElement.closest('[data-thinking-body][data-expanded=true]')");
  await run("input('.chat-find-bar input','QUESTIONS')");
  await check('find tool input regardless of case', hit + "?.startContainer.parentElement.closest('.process-summary__tool-args')");
  await click('.chat-find-bar button[aria-pressed]');
  await check('case sensitive search', "chat('.chat-find-bar button[aria-pressed=true]') && !CSS.highlights.has('chat-current')");
  await run("input('.chat-find-bar input','摘要')");
  await check('matches in tool and answer', "CSS.highlights.get('chat-matches')?.size >= 2 && " + hit + "?.toString() === '摘要'");
  await press('Enter', ',shiftKey:true');
  await check('wrap to last match', hit + "?.startContainer.parentElement.closest('.chat-answer')");
  await press('Enter');
  await check('wrap to visible answer receipt', hit + "?.startContainer.parentElement.closest('.chat-question-receipt')");
  assert.deepEqual(await run(findBounds), floatingBounds);
  await check('visible highlighted receipt', "[...root.querySelectorAll('.process-disclosure-content, .process-summary-group')]" +
    ".every(el => !el.getAnimations().length && getComputedStyle(el).opacity === '1')");
  await capture('desktop-chat-find.png');
  await press('Escape');
  await check('restore manual disclosure state',
    "!q('.chat-find-bar') && !CSS.highlights.has('chat-current') && chat('.completed-process[open]') && !chat('.process-summary-group[open]')");
  await click('#chat-expand');
  await check('expand nested processes', "root.querySelectorAll('.process-thinking .chat-copy').length === 2 && chat('.chat-tool[open] pre')");
  await check('question receipt', "chat('.chat-question-receipt dd')?.textContent === '摘要' && chat('.chat-question-receipt em')");
  await click('#chat-expand');
  await check('collapse process', "!chat('details[open]')");
  await run("input('#prompt','原有草稿')");
  await click('.chat-group--assistant .chat-quote');
  await check('quote in draft', "q('#prompt').value.includes('原有草稿') && q('#prompt').value.includes('> 已选择摘要')");
  assert.equal((await run<Snapshot>('window.harness.state()')).messages.filter(row => row.role === 'user').length, 1);
  await run("input('#prompt','')");
}
