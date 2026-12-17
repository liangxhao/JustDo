import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { app, shell } from 'electron';

import { showLauncher } from '../workspace-window/panel.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string): Promise<void>;
  capture(name: string): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  resume(): void;
  resumeBad(): void;
  resumeGuide(): void;
  resumeGuided(): void;
  requestCount(): number;
  messageLink: string;
  messageLinkRequests(): number;
}

export async function verifyChatNavigation({ run, click, check, capture, send, reply, resume, resumeBad,
  resumeGuide, resumeGuided, requestCount, messageLink, messageLinkRequests }: Harness) {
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
  const followupText = '验证后续轮 @项目记录.txt @项目记录.txt `@not-a-source.txt`';
  await run("input('#prompt', " + JSON.stringify(followupText) + ")");
  await drop('queue.txt', '排队附件正文', 'text/plain');
  await check('pending turn can attach', "q('[data-attachments=draft]')?.textContent.includes('queue.txt') && q('#queue-next:enabled')");
  await drop('appendix.txt', '已发送的附录', 'text/plain');
  await check('second attachment appears in the draft', "q('[data-attachments=draft]')?.textContent.includes('appendix.txt')");
  await drop('notes.md', '发送的笔记', 'text/markdown');
  await check('third attachment appears in the draft', "q('[data-attachments=draft]')?.textContent.includes('notes.md')");
  await click('#queue-next');
  await check('queued once', "q('#queued-input')?.textContent.includes('queue.txt') && !q('#queue-next') && !q('#prompt').value && !q('[data-attachments=draft]')");
  await click('#chat-summary-toggle');
  await check('summary omits unsent inputs and prompt text', `
    q('#chat-summary-deliverables')?.textContent === '输出内容暂无' &&
    !q('#chat-summary-sources, #chat-outline') && !q('#chat-summary')?.textContent.includes('排队测试')
  `);
  await click('#chat-summary button[aria-label=关闭摘要]');
  await click('#withdraw-queued');
  await check('withdraw to draft', "q('#queue-next:enabled') && q('#prompt').value === " + JSON.stringify(followupText) +
    " && q('[data-attachments=draft]')?.textContent.includes('queue.txt')");
  await click('#queue-next');
  await run("input('#prompt', '保留新草稿')");
  await capture('desktop-queue.png');
  resume();
  assert.match(await reply(turn + 2), /定位的专属文本/);
  assert.ok((await state()).messages.some(message => message.role === 'user' &&
    message.attachments?.some(attachment => attachment.name === 'queue.txt')));
  assert.equal(await run("q('#prompt').value"), '保留新草稿');
  assert.notEqual((await state()).settledRunId, runId);
  await click('#chat-summary-toggle');
  const sourceSection = '#chat-summary [aria-labelledby=chat-summary-sources]';
  await check('summary shows three submitted inputs and no prompt outline', `
    q('#chat-summary-sources')?.textContent === '来源' &&
    Array.from(document.querySelectorAll('${sourceSection} li button'), item => item.title).join() === 'queue.txt,appendix.txt,notes.md' &&
    !q('#chat-summary-subtasks, #chat-summary-progress, #chat-outline') &&
    !q('#chat-summary').textContent.includes('验证后续轮')
  `);
  await capture('desktop-chat-summary.png');
  await click(sourceSection + ' button[title="queue.txt"]');
  await check('summary attachment opens the original submitted content',
    "q('.attachment-preview[open] pre')?.textContent === '排队附件正文'");
  await click('.attachment-preview[open] button');
  await click(sourceSection + ' > .session-summary-view-all');
  await check('full sources tab includes the deduplicated workspace reference', `
    !q('#chat-summary') && q('[data-panel-tab=sources][aria-selected=true]') &&
    Array.from(document.querySelectorAll('[data-tool=sources] li button'), item => item.title).join() ===
      'queue.txt,appendix.txt,notes.md,项目记录.txt'
  `);
  await click('[data-tool=sources] button[title="项目记录.txt"]');
  await check('a source file opens its workspace preview',
    "q('[data-file-tab=\"项目记录.txt\"][data-selected=true]') && q('.file-content:not([hidden]) #file-editor')");
  await click('#panel-close');
  await check('closing file preview restores the sources tab', "q('[data-panel-tab=sources][aria-selected=true]')");
  await click('#panel-close');
  await check('sources tab closes', "!q('[data-panel-tab=sources]')");
  if (await run<boolean>("!!q('[data-testid=right-workspace]')")) await click('#panel-hide');
  await check('workspace is hidden before minimap navigation', "!q('[data-testid=right-workspace]')");
  assert.equal((await state()).sessionId, sessionId);
  await run("new Promise(resolve => requestAnimationFrame(() => { chat('.chat-scroll-down')?.click(); resolve(); }))");
  const firstMarker = '.chat-minimap__item:first-child';
  await check('minimap highlights the last prompt at the bottom',
    "chat('.chat-minimap__item:last-child')?.getAttribute('aria-current') === 'true'");
  await run(`chat(${JSON.stringify(firstMarker)}).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`);
  await check('minimap previews the prompt and reply',
    "chat('.chat-minimap__preview-user')?.textContent && chat('.chat-minimap__preview-assistant')?.textContent");
  await click(firstMarker);
  await check('minimap jumps to the original user message', `(() => {
    const marker = chat('.chat-minimap__item:first-child[aria-current=true]');
    const scroll = chat('.chat-scroll');
    const anchor = marker && chat('.chat-group--user[data-message-id="' + CSS.escape(marker.dataset.minimapTarget) + '"]');
    if (!scroll || !anchor || !chat('.chat-scroll-down')) return false;
    const offset = anchor.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    return offset >= 0 && offset < 64;
  })()`);
  await capture('desktop-minimap.png');
  await click('.chat-scroll-down');
  await check('return to latest restores the last minimap marker',
    "chat('.chat-minimap__item:last-child')?.getAttribute('aria-current') === 'true'");
  await run("input('#prompt', '')");
  await click('#new-session');
  await check('new chat before finding', "q('#prompt:enabled') && !root");
  await click('#open-search');
  await run("input('#session-search', '定位的专属文本')");
  await check('full text hit', "q('.search-hit:enabled small')?.textContent.includes('定位的专属文本')");
  await click('.search-hit');
  await check('jump to message', "q('.chat-find-bar input')?.value === '定位的专属文本' && CSS.highlights.get('chat-current')?.size === 1");
  await check('conversation search controls the viewport', "!chat('.chat-minimap')");
  assert.equal((await state()).sessionId, sessionId);
  await click('#chat-find');
  await check('workspace link', "chat('.chat-group--assistant .chat-markdown [data-file-path=\"项目记录.txt\"]') && !chat('[data-file-path*=outside]')");
  await click('.chat-group--assistant .chat-markdown [data-file-path="项目记录.txt"]');
  await check('preview linked file', "q('#file-editor .view-lines')?.textContent.includes('四件') && q('#file-editor').checkVisibility()");
  await click('#panel-close');
  await run("(() => { q('#prompt').focus(); input('#prompt', '@项目'); })()");
  await check('file mention only lists workspace matches',
    "q('#composer-suggestions li')?.textContent.includes('项目记录.txt') && q('#prompt').value === '@项目'");
  await run("q('#prompt').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))");
  await check('accepting a mention changes the draft without sending',
    "q('#prompt').value === '@项目记录.txt ' && !q('#composer-suggestions')");
  await run("input('#prompt', '/')");
  await check('slash menu offers the native compact command', "q('#composer-suggestions')?.textContent.includes('/compact')");
  await run("q('#prompt').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  await check('closing command suggestions preserves the draft', "!q('#composer-suggestions') && q('#prompt').value === '/'");
  await run("input('#prompt', '')");
  await verifyMessageLinks({ run, click, check, messageLink, messageLinkRequests });
  await showLauncher({ run, click, check });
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
  const beforeFallback = (await state()).messages.filter(message => message.role === 'user').length;
  await send('拒绝排队附件测试');
  await check('running before broken attachment', "q('#queue-next') && root?.textContent.includes('等待附件排队')");
  await drop('broken.png', [137, 80, 78, 71, 13, 10, 26, 10], 'image/png');
  await run("input('#prompt', '附件待修复')");
  await check('broken image has entered the draft', "q('[data-attachments=draft]')?.textContent.includes('broken.png') && q('#queue-next:enabled')");
  await click('#queue-next');
  await check('broken attachment queued', "q('#queued-input')?.textContent.includes('broken.png')");
  await run("input('#prompt', '后写的草稿')");
  resumeBad();
  await check('invalid image bytes fall back to a file reference without losing the later draft',
    `q('#prompt:enabled')?.value === '后写的草稿' && !q('[data-attachments=draft]') &&
      (await window.harness.state()).messages.some(message => message.attachments?.some(file =>
        file.name === 'broken.png' && file.path))`);
  assert.equal((await state()).messages.filter(message => message.role === 'user').length, beforeFallback + 2);
  await run("input('#prompt', '')");

  const beforeGuidance = (await state()).messages.filter(message => message.role === 'user').length;
  const beforeRequests = requestCount();
  await send('测试进行中引导');
  await check('model still working before guidance',
    "q('#queue-next') && root?.textContent.includes('等待本轮引导') && (await window.harness.state()).steerAvailable");
  const guideRun = (await state()).runId;
  assert.ok(guideRun);
  assert.equal(await run("window.harness.steer('过期引导', (await window.harness.state()).sessionId, 'wrong-run')"), 'unavailable');
  await drop('guide.txt', '本机引导附件', 'text/plain');
  await run("input('#prompt', '改成只列三项')");
  await check('draft eligible for keyboard queue', "q('#queue-next:enabled')");
  await run("q('#prompt').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}))");
  await check('queued item can guide current step', "q('#steer-queued:enabled') && q('#queued-input').textContent.includes('guide.txt')");
  await click('#steer-queued');
  await check('native accepted steering without starting a second run',
    "q('.app-toast [role=status]')?.textContent.includes('引导已接纳') && !q('#queued-input') && " +
    "(await window.harness.state()).runId === " + JSON.stringify(guideRun));
  assert.equal(requestCount(), beforeRequests + 1);
  resumeGuide();
  await check('same run streams assistant response after the guide',
    "chat('.chat-group--assistant[aria-busy=true]')?.textContent.includes('已采纳同轮引导') && " +
    "(await window.harness.state()).runId === " + JSON.stringify(guideRun));
  const accepted = (await state()).messages.find(message => message.role === 'user' &&
    message.steering && message.text === '改成只列三项');
  assert.ok(accepted);
  assert.ok(accepted.attachments?.some(attachment => attachment.name === 'guide.txt'));
  resumeGuided();
  assert.equal(await reply(beforeGuidance + 2), '已采纳同轮引导及附件');
  await check('steering does not add a minimap marker',
    `chat('.chat-minimap') && !chat('.chat-minimap__item[data-minimap-target=' + CSS.escape(${JSON.stringify(accepted.id)}) + ']')`);
  assert.equal((await state()).settledRunId, guideRun);
  assert.equal(requestCount(), beforeRequests + 2);

  await send('测试进行中引导随后停止');
  await check('next active run before stop-while-steered', "root?.textContent.includes('等待本轮引导') && q('#queue-next')");
  await run("input('#prompt', '停止时不该送达的提示')");
  await click('#queue-next');
  await check('stop fixture can guide', "q('#steer-queued:enabled')");
  await click('#steer-queued');
  await check('stop fixture guide enters native inbox', "q('.app-toast [role=status]')?.textContent.includes('引导已接纳') && q('#stop button:enabled')");
  await click('#stop button');
  await check('cancelled native inbox guide did not become another turn',
    "q('#prompt:enabled') && (await window.harness.state()).outcome === 'aborted' && " +
    "!(await window.harness.state()).messages.some(message => message.text === '停止时不该送达的提示')");
  assert.equal(requestCount(), beforeRequests + 3);
}

async function verifyMessageLinks({ run, click, check, messageLink, messageLinkRequests }:
Pick<Harness, 'run' | 'click' | 'check' | 'messageLink' | 'messageLinkRequests'>) {
  const link = 'button[data-web-url="' + messageLink + '"]';
  const html = 'button[data-file-path="浏览.html"]';
  await check('message links expose only safe addresses',
    `chat(${JSON.stringify(link)}) && chat(${JSON.stringify(html)}) &&
      !chat('button[data-web-url*="example.invalid"]') && !!chat('.chat-link[title*="example.invalid"]')`);
  assert.equal(messageLinkRequests(), 0, 'rendering a link must not contact its server');
  await click(link);
  await check('message URL opens in the embedded browser by default',
    `q('#browser-url')?.title === ${JSON.stringify(messageLink)} && (await window.harness.browser.state()).title === 'Linked page from chat'`);
  assert.equal(messageLinkRequests(), 1);
  await click('#panel-close');
  await check('linked web tab closed',
    `!(await window.harness.browser.state()).tabs.some(tab => tab.url === ${JSON.stringify(messageLink)})`);
  await run(`window.harness.browser.history(${JSON.stringify(messageLink)}, 'delete')`);

  await click(html);
  const htmlUrl = 'file:';
  await check('local message HTML opens a native embedded tab by default', `
    q('#browser-url')?.title.startsWith('file:') &&
    (await window.harness.browser.state()).title === '本地网页'`);
  await click('#panel-close');
  await check('linked HTML tab closed',
    `!(await window.harness.browser.state()).tabs.some(tab => tab.url.startsWith(${JSON.stringify(htmlUrl)}))`);

  async function chooseTarget(target: 'embedded' | 'system' | 'chrome') {
    await click('#nav-settings');
    await click('#settings-browser');
    for (const id of ['browserWebLinkTarget', 'browserHtmlLinkTarget']) {
      await check('message link setting is available', `q('#${id}:enabled')`);
      await run(`(() => {
        const field = q('#${id}');
        field.value = '${target}';
        field.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await check('message link setting is saved', `q('#${id}:enabled')?.value === '${target}' &&
        (await window.harness.preferences()).${id} === '${target}'`);
    }
    await click('#close-settings');
    await check('return to message links', "!q('#model-settings[open]')");
  }

  await chooseTarget('chrome');
  assert.equal(await run("window.harness.openChromeBrowserLink('file:///C:/Windows/test.html')"), false);
  assert.equal(await run("window.harness.openChromeBrowserLink('https://name:secret@example.invalid/hello')"), false);
  assert.equal(await run("window.harness.files.open((await window.harness.modelInfo()).workspace, '../outside.html', 'chrome')"), false);
  if (process.platform === 'win32') {
    const scratch = mkdtempDisposableSync(resolve(app.getPath('userData'), 'chrome-link-'));
    const chrome = resolve(scratch.path, 'Google', 'Chrome', 'Application', 'chrome.exe');
    const originalSpawn = childProcess.spawn;
    const programFiles = process.env.PROGRAMFILES;
    const destinations: string[] = [];
    try {
      mkdirSync(dirname(chrome), { recursive: true });
      writeFileSync(chrome, 'launch fixture');
      process.env.PROGRAMFILES = scratch.path;
      childProcess.spawn = ((file: string, args: string[], options: Parameters<typeof childProcess.spawn>[2]) => {
        if (file !== chrome) return originalSpawn(file, args, options);
        destinations.push(...args);
        const child = Object.assign(new EventEmitter(), { unref() {} });
        queueMicrotask(() => child.emit('spawn'));
        return child;
      }) as typeof childProcess.spawn;
      await click(link);
      await click(html);
      for (let attempt = 0; attempt < 80 && destinations.length < 2; attempt++) await delay(25);
      assert.equal(destinations.length, 2);
      assert.ok(destinations.includes(messageLink));
      const localTarget = destinations.find(target => target.startsWith('file:'));
      assert.ok(localTarget);
      assert.equal(basename(fileURLToPath(localTarget)), '浏览.html');
      assert.equal(messageLinkRequests(), 1, 'the Chrome destination must not make an embedded request');
    } finally {
      childProcess.spawn = originalSpawn;
      if (programFiles === undefined) delete process.env.PROGRAMFILES;
      else process.env.PROGRAMFILES = programFiles;
      scratch.remove();
    }
  }
  await chooseTarget('system');
  const originalOpenExternal = shell.openExternal;
  const originalOpenPath = shell.openPath;
  const urls: string[] = [];
  const paths: string[] = [];
  try {
    shell.openExternal = async url => { urls.push(url); };
    shell.openPath = async path => { paths.push(path); return ''; };
    assert.equal(await run("window.harness.openSystemBrowserLink('file:///C:/Windows/test.html')"), false);
    assert.equal(await run("window.harness.openSystemBrowserLink('https://name:secret@example.invalid/hello')"), false);
    await click(link);
    await click(html);
    for (let attempt = 0; attempt < 80 && (!urls.length || !paths.length); attempt++) await delay(25);
    assert.deepEqual(urls, [messageLink]);
    assert.deepEqual(paths.map(path => basename(path)), ['浏览.html']);
    assert.equal(messageLinkRequests(), 1, 'the system destination must not make an embedded request');
  } finally {
    shell.openExternal = originalOpenExternal;
    shell.openPath = originalOpenPath;
  }
  await chooseTarget('embedded');
}
