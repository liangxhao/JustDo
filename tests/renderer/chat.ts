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
  await check('user message Markdown retains formatting without displaying the markers',
    "chat('.chat-group--user .chat-message-text strong')?.textContent === '询问报告类型' && " +
    "chat('.chat-group--user .chat-message-text')?.textContent.trim() === '询问报告类型'");
  await check('short user bubble fits its own text and stays aligned to the right', `(() => {
    const bubble = chat('.chat-group--user .chat-plain');
    const rect = bubble.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(bubble.querySelector('.chat-message-text'));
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
}

export async function verifyRichChat({ run, click, check, capture }: Harness) {
  const details = '.chat-answer details[data-markdown-detail]';
  await check('Markdown details start folded with a summary',
    `chat('${details}:not([open]) > summary')?.textContent.trim() === '验收详情'`);
  await click(details + ' > summary');
  await check('opening Markdown details shows the formatted body',
    `chat('${details}[open] > p')?.textContent.trim() === '折叠正文。'`);
  await click(details + ' > summary');
  await click('#chat-find');
  await run("input('.chat-find-bar input','折叠正文')");
  await check('find reveals a matching Markdown disclosure',
    `chat('${details}[open]') && CSS.highlights.get('chat-current')?.values().next().value.toString() === '折叠正文'`);
  await click('#chat-find');
  await check('closing find restores the Markdown disclosure', `chat('${details}:not([open])')`);

  const code = '.chat-answer .markdown-code-reader:has(code.language-json)';
  const table = '.chat-answer .markdown-table-reader';
  await check('document code shares the composer width without overlapping the reply copy button', `(() => {
    const code = chat('${code}').getBoundingClientRect();
    const copy = chat('.chat-answer:has(.markdown-code-reader) .chat-message-copy').getBoundingClientRect();
    const composer = q('.thread > .composer').getBoundingClientRect();
    return Math.abs(code.left - composer.left) < 1 && Math.abs(code.right - composer.right) < 1 && copy.left >= code.right - 1;
  })()`);
  const action = (scope: string, zh: string, en: string) =>
    `${scope} button:is([aria-label="${zh}"], [aria-label="${en}"])`;
  await click(action(code, 'JSON 树', 'JSON tree'));
  await check('JSON switches from source to an expandable tree',
    `chat('${code} pre')?.hidden && chat('${code} .markdown-json-tree:not([hidden]) summary')`);
  await click(code + ' .markdown-json-tree summary');
  await check('JSON tree retains duplicate keys and exact integers', `(() => {
    const entries = [...root.querySelectorAll('${code} .markdown-json-children > div')].map(node => node.textContent);
    return entries.join('|') === '"amount": 9007199254740993|"amount": 2';
  })()`);
  await click('#chat-find');
  await run("input('.chat-find-bar input','9007199254740993')");
  await check('find does not navigate to hidden JSON source',
    "chat('.chat-find-bar output').textContent && !CSS.highlights.has('chat-current')");
  await click(action(code, '源码', 'Source'));
  await check('switching to visible JSON source updates the active search',
    `CSS.highlights.get('chat-current')?.values().next().value.startContainer.parentElement.closest('${code} pre:not([hidden])')`);
  await click('#chat-find');
  await click(action(code, '展开', 'Expand'));
  await check('large code can be expanded to full height',
    `getComputedStyle(chat('${code} pre')).maxHeight === 'none'`);
  await click(action(code, '收起', 'Collapse'));

  const copyTable = action(table, '复制表格（TSV）', 'Copy table (TSV)');
  assert.equal(await run(`(() => {
    const write = navigator.clipboard.writeText;
    let text;
    navigator.clipboard.writeText = async value => { text = value; };
    try { chat(${JSON.stringify(copyTable)}).click(); return text; }
    finally { navigator.clipboard.writeText = write; }
  })()`), '项目\t数量\n样本\t2');
  const expandTable = action(table, '放大表格', 'Enlarge table');
  await run(`(() => { const button = chat(${JSON.stringify(expandTable)}); button.focus(); button.click(); })()`);
  await check('table opens in its reading dialog',
    "q('.markdown-reader-dialog[open] table tbody td:last-child')?.textContent.trim() === '2'");
  await capture('desktop-markdown-table-reader.png');
  await click(action('.markdown-reader-dialog[open]', '关闭', 'Close'));
  await check('closing the table reader restores the opening button focus',
    `!q('.markdown-reader-dialog') && document.activeElement === chat(${JSON.stringify(expandTable)})`);
}
