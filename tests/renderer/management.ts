import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, resolve, sep } from 'node:path';
import { type BaseWindow, BrowserWindow, clipboard, dialog, type SaveDialogOptions, shell } from 'electron';
import { createMcpFixture, verifyMcpFile, verifyMcpMessage, verifyMcpUi } from '../mcp-apps/mcp-ui.js';
import type { RuntimeSettings } from '../../src/shared/agents/runtime-settings.js';
import { type ChatGroup, SessionRuntimeEvent, Status } from '../../src/shared/protocol.js';
import { dataPaths } from '../../src/main/storage/data-paths.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  restart(): Promise<void>;
  capture(name: string): Promise<void>;
  directory: string;
}

const activeRow = '[data-session-id][aria-current=page]';

export function openSessionMenu(check: Harness['check'], selector = activeRow) {
  return check('open session menu for ' + selector, `(() => {
    const row = q(${JSON.stringify(selector)} + ':enabled');
    if (!row) return false;
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    return true;
  })()`);
}

export async function verifySidebarSwitch({ run, click, check }: Pick<Harness, 'run' | 'click' | 'check'>,
  groupedId: string, pinnedId: string) {
  await run(`(() => {
    const list = q('#session-list');
    const grouped = q('[data-session-id="${groupedId}"]');
    const pinned = q('[data-session-id="${pinnedId}"]');
    const group = grouped.closest('[data-session-group]');
    const pinSection = pinned.closest('.chat-section');
    const create = q('#new-session');
    const groupButton = q('#new-group');
    const opacity = getComputedStyle(create).opacity;
    const result = { sameNodes: true, sameOpacity: true, groupAvailable: true, sawOpening: false };
    const sample = () => {
      result.sameNodes &&= [list, grouped, pinned, group, pinSection, create, groupButton].every(node => node.isConnected) &&
        grouped.closest('[data-session-group]') === group && pinned.closest('.chat-section') === pinSection;
      result.sameOpacity &&= getComputedStyle(create).opacity === opacity;
      result.groupAvailable &&= !groupButton.disabled;
      result.sawOpening ||= create.disabled;
    };
    const observer = new MutationObserver(sample);
    observer.observe(list.parentElement, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['disabled', 'data-loading-conversation', 'aria-current'] });
    window.readSessionSidebar = () => {
      sample();
      observer.disconnect();
      delete window.readSessionSidebar;
      return result;
    };
  })()`);
  let observed: unknown;
  try {
    for (const id of [pinnedId, groupedId]) {
      const selector = `[data-session-id="${id}"]`;
      await click(selector);
      await check('switch conversation without rebuilding the sidebar', `q('#prompt:enabled') &&
        q('${selector}[aria-current=page]') && (await window.harness.state()).sessionId === '${id}'`);
    }
  } finally {
    observed = await run('window.readSessionSidebar()');
  }
  assert.deepEqual(observed, { sameNodes: true, sameOpacity: true, groupAvailable: true, sawOpening: true });
}

export async function verifyManagement({ run, click, check, send, reply, restart, capture, directory }: Harness) {
  const state = () => run<Snapshot>('window.harness.state()');
  const { harness, plugins } = dataPaths(directory);
  const profiles = resolve(harness, 'profiles');
  function cursorFor(id: string) {
    const cursor = readdirSync(profiles).map(name => resolve(profiles, name, 'active.json'))
      .find(file => existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).sessionId === id);
    assert.ok(cursor);
    return cursor;
  }
  function nativeDirectory(cursor: string, id: string) {
    const base = resolve(dirname(cursor), 'sessions');
    const found = readdirSync(base, { recursive: true, encoding: 'utf8' }).find(path => path.split(sep).at(-1) === id);
    assert.ok(found, 'session must have a materialized native directory before deletion');
    return resolve(base, found);
  }
  async function checkFilesRemoved(path: string) {
    for (let i = 0; i < 100 && existsSync(path); i++) await delay(50);
    assert.equal(existsSync(path), false, 'selected session files must be removed');
  }
  const previous = await state();
  const original = previous.sessionId;
  await click('#new-session');
  await check('blank for management', "q('#prompt:enabled') && !root");
  const selected = (await state()).sessionId;
  const attachmentText = '附件来自选中的原生会话。';
  await run(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(attachmentText)}], '管理验收.txt', { type: 'text/plain' }));
    q('#prompt').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  })()`);
  await check('native text attachment is staged', "q('[data-attachments=draft]')?.textContent.includes('管理验收.txt')");
  await send('会话管理测试');
  await reply(1);
  const output = resolve(directory, 'conversation.md');
  const priorExport = 'Previous Markdown export';
  writeFileSync(output, priorExport);
  const originalPicker = dialog.showSaveDialog;
  // The export must not replace a file if its target changed while the picker was open.
  let picked = false;
  dialog.showSaveDialog = async () => {
    await run("window.harness.manage('" + selected + "', '" + selected + "', {type:'rename', title:'临时标题'})");
    picked = true;
    return { canceled: false, filePath: output };
  };
  try {
    assert.equal(await run("window.harness.exportSession('" + selected + "', '" + selected + "').then(() => true, () => false)"), false);
    assert.ok(picked);
    assert.equal(readFileSync(output, 'utf8'), priorExport);
  } finally {
    dialog.showSaveDialog = originalPicker;
  }
  const manage = (selector?: string) => openSessionMenu(check, selector);
  const other = '[data-session-id="' + original + '"]';
  const press = (key: string) => run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
    key: '${key}', shiftKey: ${key === 'F10'}, bubbles: true, cancelable: true
  }))`);
  const actions = () => run<string[]>(`Array.from(document.querySelectorAll('.session-menu [role=menuitem]'), item => item.id)`);
  const order = ['batch-select', 'session-details', 'session-diagnostics', 'pin-chat', 'rename-chat',
    'copy-session-id', 'export-chat', 'duplicate-chat', 'mark-session-unread', 'archive-chat'];
  await check('rows have no additional action button', `
    q('${activeRow}') && [...document.querySelectorAll('.session-item > button')].every(button => button.hasAttribute('data-session-id'))
  `);
  // Exercise the actual platform context-menu gesture in the isolated, hidden test window.
  const point = await run<{ x: number; y: number }>(`(() => {
    const row = q('${other}');
    row.scrollIntoView({ block: 'nearest' });
    const rect = row.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  const mouse = BrowserWindow.getAllWindows()[0].webContents.debugger;
  mouse.attach('1.3');
  try {
    await mouse.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'right', buttons: 2, clickCount: 1, ...point });
    await mouse.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'right', buttons: 0, ...point });
  } finally { mouse.detach(); }
  await check('right click opens the session menu without selecting the row', `
    q('.session-menu[role=menu]')?.checkVisibility() && document.activeElement === q('#batch-select') &&
    q('[data-session-id="${selected}"][aria-current=page]')
  `);
  assert.deepEqual(await actions(), [...order, 'delete-chat']);
  await capture('desktop-session-menu.png');
  await press('End');
  await check('keyboard reaches delete', "document.activeElement === q('#delete-chat')");
  await press('Escape');
  await check('escape restores the target row', `!q('.session-menu') && document.activeElement === q('${other}')`);
  await press('F10');
  await click('#mark-session-unread');
  await check('unread shows before opening a conversation', `q('${other} .session-unread')`);
  await run(`q('${other}').focus()`);
  await press('F10');
  await click('#archive-chat');
  await check('archive hides the row and preserves selection', `!q('${other}') &&
    q('[data-session-id="${selected}"][aria-current=page]')`);
  const selectArchivedVisibility = async (show: boolean) => {
    await click('#nav-settings');
    await click('#settings-conversations');
    await check('archive visibility in conversation settings', "q('#show-archived-sessions:enabled')");
    await click('#show-archived-sessions');
    await check('save archive visibility', `q('#show-archived-sessions').checked === ${show}`);
    await click('#close-settings');
  };
  await selectArchivedVisibility(true);
  await check('show archived conversations alongside the active conversation', `
    q('${other}[aria-disabled=true] .session-archived')?.textContent === '已归档' &&
    q('[data-session-id="${selected}"][aria-current=page]')
  `);
  await run(`q('${other}').focus()`);
  await press('F10');
  await check('archived row menu offers restoration', "q('#archive-chat:enabled')?.textContent === '取消归档'");
  await press('Escape');
  await selectArchivedVisibility(false);
  await check('hide archived conversations again', `!q('${other}') && !q('#model-settings')`);
  await click('#open-search');
  await run(`input('#session-search', ${JSON.stringify(original)})`);
  await check('a hidden archived conversation can be restored from search',
    "q('.find-chats[open] .search-hit:enabled small')?.textContent === '已归档 · 取消归档'");
  await click('.find-chats[open] .search-hit:enabled');
  await check('restore keeps the current chat and brings back the archived conversation', `
    q('${other}:not([aria-disabled])') && !q('${other} .session-archived') &&
    q('[data-session-id="${selected}"][aria-current=page]') && q('.find-chats[open]')
  `);
  await click('.find-chats[open] form button[type=button]');


  const inspect = async (action: string, ready: string, verify?: () => Promise<void>) => {
    await run(`q('${other}').focus()`);
    await press('F10');
    await check('keyboard opens ' + action, `q('.session-menu #${action}:enabled')`);
    await click('#' + action);
    const selector = '#' + action + '-dialog[open]';
    await check('inspect the inactive conversation via ' + action, `q('${selector}')?.checkVisibility() && (${ready})`);
    await verify?.();
    await run(`q('${selector}').requestClose()`);
    await check('return without changing conversations', `!q('#${action}-dialog') && q('[data-session-id="${selected}"][aria-current=page]')`);
    assert.equal((await state()).sessionId, selected);
  };
  const userMessages = previous.messages.filter(row => row.role === 'user').length;
  assert.ok(previous.usage?.reported);
  const fact = (container: string, label: string) => `[...document.querySelectorAll('${container} dt')]
    .find(term => term.textContent === '${label}')?.nextElementSibling?.textContent`;
  await inspect('session-details', `
    q('#session-details-dialog').textContent.includes('${original}') &&
    ${fact('#session-detail-stats', '用户消息')} === '${userMessages}' &&
    Number(${fact('#session-detail-stats', '工具调用')}) > 0 &&
    ${fact('#session-detail-usage', '缓存读取')} === '${previous.usage?.cacheRead.toLocaleString('zh')}' &&
    ${fact('#session-detail-usage', 'Token 总数')} === '${((previous.usage?.input ?? 0) + (previous.usage?.output ?? 0)).toLocaleString('zh')}'
  `);
  const originalClipboardWrite = clipboard.writeText;
  let copiedText = '';
  clipboard.writeText = text => { copiedText = text; };
  try {
    await run(`q('${other}').focus()`);
    await press('F10');
    await click('#copy-session-id');
    const copiedNotice = "q('.app-toast:popover-open[data-tone=success] [role=status]')?.textContent === '主会话 ID 已复制'";
    await check('copy exact native ID on the inactive conversation', copiedNotice);
    assert.equal(copiedText, original);
    await check('decorative notification space passes clicks through', `(() => {
      const { left, top, height } = q('.app-toast').getBoundingClientRect();
      return !document.elementFromPoint(left + 5, top + height / 2)?.closest('.app-toast');
    })()`);
    await capture('desktop-session-id-notification.png');
    await click('.app-toast-close[aria-label="关闭提醒"]');
    await check('copy notification can be dismissed', "!q('.app-toast')");
    await run(`q('${other}').focus()`);
    await press('F10');
    await click('#copy-session-id');
    await check('repeated copy opens a fresh notification', copiedNotice);
    await check('copy notification expires automatically', "!q('.app-toast')");
    const idCopy = `window.harness.copySessionId('${selected}', 'missing-session')`;
    assert.equal(await run(idCopy + '.then(() => true, () => false)'), false);
    assert.equal(copiedText, original);

    await inspect('session-diagnostics', `
      q('#session-diagnostics-dialog').textContent.includes('${original}') &&
      ${fact('#session-diagnostics-summary', '状态')} === '未打开' &&
      ${fact('#session-diagnostics-summary', '最近记录的轮次')}?.includes('已完成')
    `, async () => {
      await click('#copy-session-inspection');
      await check('copy diagnostic summary', "q('#session-diagnostics-dialog .app-toast:popover-open [role=status]')?.textContent === '已复制'");
      await click('#session-diagnostics-dialog .app-toast-close');
      await check('dismissing a notification keeps the dialog open', "q('#session-diagnostics-dialog:modal') && !q('.app-toast')");
      const summary = JSON.parse(copiedText);
      assert.equal(summary.sessionId, original);
      assert.equal(summary.inputs, userMessages);
      assert.equal(summary.status, 'inactive');

      const destination = resolve(directory, 'session-diagnostics.json');
      dialog.showSaveDialog = async (_window: BaseWindow | SaveDialogOptions, options?: SaveDialogOptions) => {
        assert.deepEqual(options?.filters?.[0]?.extensions, ['json']);
        return { canceled: false, filePath: destination };
      };
      try {
        await click('#export-session-log');
        await check('save native runtime log', "q('#session-diagnostics-dialog .app-toast [role=status]')?.textContent === '诊断日志已导出'");
        const contents = readFileSync(destination, 'utf8');
        const { events, ...log } = JSON.parse(contents);
        assert.equal(log.sessionId, original);
        assert.equal(log.eventsOmitted, 0);
        assert.deepEqual(log.lastTurn, summary.lastTurn);
        const types = new Set(events.map((event: { type: string }) => event.type));
        for (const type of Object.values(SessionRuntimeEvent)) assert.ok(types.has(type));
        assert.ok(events.some((event: { type: string; call?: number }) =>
          event.type === SessionRuntimeEvent.ToolResult && event.call !== undefined));
        assert.doesNotMatch(contents, /"arguments"|"content"|"message"|"cwd"|断开工作目录后继续/);
      } finally {
        dialog.showSaveDialog = originalPicker;
      }
    });
    await check('closing session diagnostics keeps its latest notification visible',
      "q('body > .app-toast:popover-open [role=status]')?.textContent === '诊断日志已导出'");
    await click('.app-toast-close');
  } finally {
    clipboard.writeText = originalClipboardWrite;
  }
  await manage();
  await click('#session-details');
  await check('details count exactly one user message and one reply in a new conversation', `
    q('#session-details-dialog[open]') && ${fact('#session-detail-stats', '用户消息')} === '1' &&
    ${fact('#session-detail-stats', '模型回复')} === '1' && ${fact('#session-detail-stats', '消息总数')} === '2' &&
    ${fact('#session-detail-stats', '工具调用')} === '0' && ${fact('#session-detail-usage', 'Token 总数')} === '16'
  `);
  await run("q('#session-details-dialog').requestClose()");
  await check('close selected details', "!q('#session-details-dialog')");
  const abandoned = resolve(directory, 'abandoned-session-log.json');
  const exportLog = `window.harness.exportSessionDiagnostics('${selected}', '${original}')`;
  try {
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' });
    assert.equal(await run(exportLog), false);
    dialog.showSaveDialog = async () => {
      await run(`window.harness.select('${selected}', '${original}')`);
      await check('switched to another session while choosing a log destination',
        `q('[data-session-id="${original}"][aria-current=page]') && q('#prompt:enabled')`);
      return { canceled: false, filePath: abandoned };
    };
    await assert.rejects(run(exportLog), /Destination context changed/);
    assert.equal(existsSync(abandoned), false);
  } finally {
    dialog.showSaveDialog = originalPicker;
  }
  await run(`window.harness.select('${original}', '${selected}')`);
  await check('return to selected conversation', `q('[data-session-id="${selected}"][aria-current=page]') && q('#prompt:enabled')`);
  await manage();
  await check('export formats', "q('#export-chat:enabled')");
  await click('#export-chat');
  await check('choose an export format before saving',
    `q('#session-export-dialog[open] input[name=session-export-format]:checked')?.value === 'json'`);
  assert.deepEqual(await run(`Array.from(document.querySelectorAll('input[name=session-export-format]'), el => el.value)`),
    ['json', 'html', 'markdown']);
  await click('#session-export-dialog button[type=button]');
  await check('cancel the export chooser', "!q('#session-export-dialog')");
  assert.equal(readFileSync(output, 'utf8'), priorExport);

  for (const format of ['json', 'html']) {
    const destination = resolve(directory, 'conversation.' + format);
    let offeredExtension: string | undefined;
    dialog.showSaveDialog = async (_window: BaseWindow | SaveDialogOptions, options?: SaveDialogOptions) => {
      offeredExtension = options?.filters?.[0]?.extensions[0];
      return { canceled: false, filePath: destination };
    };
    try {
      await manage();
      await click('#export-chat');
      await click(`#session-export-dialog input[value=${format}]`);
      await click('#session-export-dialog button[type=submit]');
      for (let i = 0; i < 100 && !existsSync(destination); i++) await delay(50);
      assert.equal(offeredExtension, format);
      const contents = readFileSync(destination, 'utf8');
      if (format === 'json') assert.deepEqual(JSON.parse(contents).messages[0],
        { role: 'user', content: '会话管理测试\n[附件: 管理验收.txt]' });
      else {
        assert.match(contents, /<article class="user">.*会话管理测试/);
        assert.ok(contents.includes('data:text/plain;charset=utf-8;base64,' + Buffer.from(attachmentText).toString('base64')));
        assert.match(contents, /download="管理验收\.txt"/);
      }
    } finally {
      dialog.showSaveDialog = originalPicker;
    }
  }

  await manage();
  await click('#rename-chat');
  await check('rename in the selected row', "q('.session-item #chat-title')?.value === '临时标题' && document.activeElement === q('#chat-title')");
  await run("input('#chat-title', '不保存')");
  await press('Escape');
  await check('cancel inline rename', "!q('#chat-title') && q('.room header strong')?.textContent === '临时标题'");
  await manage();
  await click('#rename-chat');
  await check('restart inline rename', "q('#chat-title')?.value === '临时标题' && document.activeElement === q('#chat-title')");
  await run("input('#chat-title', '管理验收')");
  await press('Enter');
  await check('rename saved', "q('.room header strong')?.textContent === '管理验收' && q('#new-session:enabled')");
  await manage();
  await check('pin button', "q('#pin-chat:enabled')");
  await click('#pin-chat');
  const pinnedRow = `[data-session-id="${selected}"]`;
  const plainTitle = `q('${pinnedRow} > span')?.textContent === '管理验收'`;
  const inPinnedSection = `q('${pinnedRow}')?.closest('.chat-section')?.querySelector('.history-group-line span')?.textContent === '置顶'`;
  await check('pinned conversation shows its title without a star', `${plainTitle} && ${inPinnedSection}`);
  await check('group store ready', "q('#new-group:enabled')");
  await click('#new-group');
  await check('create group with preset colors', `q('#group-create-dialog[open]') && document.activeElement === q('#group-name') &&
    q('#group-name').placeholder === '输入分组名称' && q('#group-create-dialog input[type=radio]:checked')?.value === '#ef6a6a' &&
    document.querySelectorAll('#group-create-dialog input[type=radio]').length === 16`);
  await check('all group colors fit inside the dialog', `(() => {
    const dialog = q('#group-create-dialog');
    const bounds = dialog.getBoundingClientRect();
    return dialog.scrollWidth === dialog.clientWidth && [...dialog.querySelectorAll('input[type=radio]')].every(option => {
      const color = option.getBoundingClientRect();
      return color.left >= bounds.left && color.right <= bounds.right && color.width === color.height;
    });
  })()`);
  await run("input('#group-name', '取消草稿')");
  await click('#group-create-dialog footer button[type=button]');
  await check('cancel creation restores focus', "!q('#group-create-dialog') && document.activeElement === q('#new-group')");
  await click('#new-group');
  await check('new group name starts fresh', "q('#group-name')?.value === ''");
  await run("input('#group-name', '  项目草稿  ')");
  await capture('desktop-create-group.png');
  await click('.group-editor .primary-action');
  await check('group created with folder, count and disclosure', `q('#new-group:enabled') &&
    q('.session-group-header .group-name')?.textContent === '项目草稿' && q('.session-group-header .group-indicator svg') &&
    q('.session-group-header .group-count')?.textContent === '0' && q('.session-group-header .group-chevron')`);
  const groupMenu = async (index: number) => {
    await check('group management ready', "q('#new-group:enabled')");
    await run(`document.querySelectorAll('.session-group-header')[${index}].focus()`);
    await press('F10');
    await check('keyboard group menu', "q('.group-context-menu[role=menu] #rename-group:enabled')");
  };
  const restartGroups = async () => {
    const { sessionGroupScope } = await state();
    assert.ok(sessionGroupScope);
    await run("window.previousGroupHeader = q('.session-group-header')");
    await restart();
    await check('group catalog for the replacement host is ready',
      `q('.session-group-header') !== window.previousGroupHeader && q('#new-group:enabled') &&
       (await window.harness.state()).sessionGroupScope !== '${sessionGroupScope}'`, 65_000);
    await run('delete window.previousGroupHeader');
    return sessionGroupScope;
  };
  await groupMenu(0);
  await click('#rename-group');
  await check('group renames inline', "document.activeElement?.id === 'group-rename' && q('#group-rename').value === '项目草稿'");
  await run("input('#group-rename', '项目分组')");
  await press('Enter');
  await check('inline group name saved', "q('.session-group-header .group-name')?.textContent === '项目分组' && q('#new-group:enabled')");
  await click('#new-group');
  await check('new group defaults to an unused color', "q('#group-create-dialog input[type=radio]:checked')?.value === '#e9894a'");
  await click('#group-create-dialog input[data-group-color="#6f7ed8"]');
  await run("input('#group-name', '临时颜色分组')");
  await click('.group-editor .primary-action');
  await check('explicit group color appears on folder', `q('#new-group:enabled') &&
    [...document.querySelectorAll('.session-group-header .group-indicator')][1]?.style.getPropertyValue('--group-color') === '#6f7ed8'`);
  await run(`(() => {
    const [first, second] = document.querySelectorAll('.session-group-header');
    const dataTransfer = new DataTransfer();
    second.dispatchEvent(new DragEvent('dragstart', {bubbles:true, dataTransfer}));
    first.dispatchEvent(new DragEvent('dragover', {bubbles:true, cancelable:true, dataTransfer}));
    first.dispatchEvent(new DragEvent('drop', {bubbles:true, cancelable:true, dataTransfer}));
  })()`);
  await check('drag group to reorder', "q('.session-group-header .group-name')?.textContent === '临时颜色分组' && q('#new-group:enabled')");
  await restartGroups();
  await check('both groups reload in dragged order', `q('#new-group:enabled') &&
    [...document.querySelectorAll('.session-group-header .group-name')].map(item => item.textContent).join('/') === '临时颜色分组/项目分组'`);
  await groupMenu(0);
  await click('#move-group-down');
  await check('group order changes from menu', "q('.session-group-header .group-name')?.textContent === '项目分组' && q('#new-group:enabled')");
  await groupMenu(0);
  await click('#change-group-color');
  await click('.group-context-menu input[data-group-color="#4f8edc"]');
  await check('updated group color appears on folder', `q('#new-group:enabled') &&
    q('.session-group-header .group-indicator')?.style.getPropertyValue('--group-color') === '#4f8edc'`);
  await manage();
  await click('#move-group');
  await check('temporary group is a valid destination', "document.querySelectorAll('.session-group-option').length === 2");
  await click('.session-group-option:last-child');
  await check('temporary group contains the conversation', `q('#new-group:enabled') &&
    [...document.querySelectorAll('[data-session-group]')][1]?.querySelector('[data-session-id="${selected}"]')`);
  await groupMenu(1);
  await click('#delete-group');
  await check('group deletion explains what happens to its chats', "q('#group-delete-dialog[open]')?.textContent.includes('临时颜色分组')");
  await click('#group-delete-dialog footer button[type=button]');
  await check('cancel group deletion restores its header focus', "!q('#group-delete-dialog') && document.activeElement?.title === '临时颜色分组'");
  await groupMenu(1);
  await click('#delete-group');
  await click('#group-delete-dialog [data-delete-group]');
  await check('group deletion keeps the conversation', `q('#new-group:enabled') && document.querySelectorAll('[data-session-group]').length === 1 &&
    q('[data-session-id="${selected}"][aria-current=page]') && !q('[data-session-group] [data-session-id="${selected}"]')`);
  const move = async (grouped: boolean) => {
    await check('ready to move a chat', "q('#new-group:enabled')");
    await manage();
    await check('move action after creating a group', "q('#move-group:enabled')");
    assert.deepEqual(await actions(), [...order, 'move-group', 'delete-chat']);
    await click('#move-group');
    const option = grouped ? '.session-group-option:not([data-group-id=""])' : '.session-group-option[data-group-id=""]';
    await check('group destination', `q('${option}')?.checkVisibility()`);
    await click(option);
    await check('move chat while keeping its pin', `!q('.session-menu') && ${plainTitle} &&
      (await window.harness.state()).sessions?.find(row => row.id === '${selected}')?.pinned === true &&
      ${grouped ? `q('[data-session-group] ${pinnedRow}')` : inPinnedSection}`);
  };
  await move(true);
  await move(false);
  await move(true);
  const originalPinned = !!previous.sessions?.find(row => row.id === original)?.pinned;
  const setOriginalPin = (pinned: boolean) => run(
    `window.harness.manage('${selected}', '${original}', { type: 'pin', pinned: ${pinned} })`);
  if (!originalPinned) await setOriginalPin(true);
  await check('separate pinned conversation is visible', `q('${other}') && !q('[data-session-group] ${other}') &&
    (await window.harness.state()).sessions.some(row => row.id === '${original}' && row.pinned)`);
  await verifySidebarSwitch({ run, click, check }, selected, original);
  const savedName = '切换后分组';
  const savedGroups = await run<ChatGroup[]>(`(async () => {
    const { sessionGroupScope } = await window.harness.state();
    const groups = await window.harness.groups(sessionGroupScope);
    await window.harness.select('${selected}', '${original}');
    return window.harness.groups(sessionGroupScope, groups.map(group => ({ ...group, name: '${savedName}' })));
  })()`);
  assert.equal(savedGroups[0]?.name, savedName);
  assert.deepEqual(savedGroups[0]?.members, [selected]);
  await check('second conversation opens during group save',
    `q('${other}[aria-current=page]') && q('#prompt:enabled')`);
  await click(pinnedRow);
  await check('return to the grouped conversation', `q('${pinnedRow}[aria-current=page]') && q('#prompt:enabled')`);
  if (!originalPinned) await setOriginalPin(false);
  const scope = await restartGroups();
  await assert.rejects(run(`window.harness.groups('${scope}', [])`));
  assert.equal((await state()).sessions?.[0].id, selected);
  assert.equal((await state()).sessions?.[0].pinned, true);
  await check('resume pinned', `${plainTitle} && q('#new-session:enabled')`);
  await check('restore custom group', `q('.session-group-header .group-name')?.textContent === '${savedName}' &&
    q('.session-group-header .group-indicator')?.style.getPropertyValue('--group-color') === '#4f8edc' &&
    q('.session-group-header .group-count')?.textContent === '1' && q('[data-session-group] ${pinnedRow}')`);
  await capture('desktop-session-groups.png');
  await click('.session-group-header');
  await check('fold group', `!q('${pinnedRow}')`);
  await click('.session-group-header');
  await check('expand group', plainTitle);
  await click('#open-search');
  await run("input('#session-search', '断开工作目录后继续')");
  await check('history text search', "q('.search-hit small')?.textContent.includes('断开工作目录后继续')");
  await click('.find-chats form button');
  await check('search closed and cleared', "!q('.find-chats[open]') && !q('#session-search').value && !q('.search-hit')");
  await click('#new-session');
  await check('blank for permanent delete', "q('#prompt:enabled') && !root");
  const doomed = (await state()).sessionId;
  await send('验证永久删除');
  await reply(1);
  const cursor = cursorFor(doomed);
  const doomedFiles = nativeDirectory(cursor, doomed);
  const keptFiles = nativeDirectory(cursor, selected);
  const target = `[data-session-id="${doomed}"]`;
  await click(`[data-session-id="${selected}"]`);
  await check('select the conversation to keep', `q('#prompt:enabled') && (await window.harness.state()).sessionId === '${selected}'`);
  await manage(target);
  await check('delete button', "q('.session-menu #delete-chat:enabled')");
  await click('#delete-chat');
  await check('delete requires confirmation', "!q('.session-menu') && q('#session-delete-dialog[open] .chat-delete:enabled')");
  await capture('desktop-session-delete.png');
  await click('#session-delete-dialog button[type=button]');
  await check('cancel keeps the target visible', `!q('#session-delete-dialog[open]') && q('${target}')`);
  assert.ok(existsSync(doomedFiles));
  await manage(target);
  await click('#delete-chat');
  assert.equal((await state()).sessionId, selected);
  await click('#session-delete-dialog .chat-delete');
  await check('delete without switching the active conversation', `!q('${target}') && !q('.chat-trash') && q('#new-session:enabled') &&
    root?.textContent.includes('会话管理测试') && (await window.harness.state()).sessionId === '${selected}'`);
  await checkFilesRemoved(doomedFiles);
  assert.ok(existsSync(keptFiles));
  assert.equal(await run(`window.harness.select('${selected}', '${doomed}').then(() => true, () => false)`), false);

  // Recreate the disk state after the JSONL has been removed but a cleanup was interrupted.
  const staged = resolve(dirname(cursor), '.session-removal-' + doomed);
  mkdirSync(staged);
  writeFileSync(resolve(staged, 'auxiliary-file'), 'Interrupted cleanup');
  const savedDirectory = JSON.parse(readFileSync(cursor, 'utf8'));
  writeFileSync(cursor, JSON.stringify({ ...savedDirectory, removals: [doomed] }));
  await restart();
  await check('restart keeps only surviving conversations', `q('#new-session:enabled') && !q('${target}') &&
    (await window.harness.state()).sessionId === '${selected}'`);
  assert.ok(!existsSync(staged) && existsSync(keptFiles));
  assert.equal(JSON.parse(readFileSync(cursor, 'utf8')).removals, undefined);

  const token = process.platform === 'win32' ? randomUUID() : '';
  const fixture = await createMcpFixture(token);
  const { assets, icon, url: mcpURL } = fixture;
  try {
    const samplePlugin = resolve(plugins, 'sample.mjs');
    const plugin = (version: number) => writeFileSync(samplePlugin, [
      "import { defineTool } from '@deepseek-ai/dsh-tools';",
      "export const name = 'sample'; export const inject = ['tools'];",
      "export function apply(ctx) {let active = 0; ctx.tools.register(defineTool({ name: 'local_sample', description: 'Echo version',",
      "parameters: {parallel: {type: 'boolean'}}, output: {schema: {type: 'string'}, render: (_, text) => [{type:'text', text}]},",
      "isConcurrencySafe: args => args.parallel === true,",
      "async execute({parallel}) { if (!parallel) return 'version-" + version + "';",
      "const count = ++active; await new Promise(resolve => setTimeout(resolve, 100)); active--; return String(count); } }));}",
    ].join('\n'));
    plugin(1);
    writeFileSync(resolve(plugins, 'SKILL.md'), '---\nname: invoice\ndescription: Test skill\n---\nUse reference ABC963.');
    const registered = async (name: string, expected = true) =>
      check('tool ' + name, "q('#plugin-hub-search') && (await window.harness.state()).registeredTools?.includes('" + name + "') === " + expected, 25000);
    await click('#nav-plugins');
    await check('extension import is in the user group', "q('.plugin-hub-group-header #import-plugin:enabled')?.textContent.trim() === '导入扩展'");
    await click('#import-plugin');
    await check('extension import offers a folder and a file', "q('.extension-import[open] #import-plugin-dir:enabled') && q('#import-plugin-file:enabled')");
    await click('#import-plugin-file');
    await registered('local_sample');
    await check('the installed extension has a card without duplicating its runtime tool name', `
      q('[data-extension=plugin] .plugin-hub-card-title')?.textContent === 'sample' &&
      !q('.plugin-hub-content')?.textContent.includes('local_sample') && !q('[data-extension=plugin] .plugin-configure')`);
    await click('#plugin-tab-skill');
    await check('skill import on skill tab', "q('.plugin-hub-group-header #import-skill:enabled')?.textContent.trim() === '导入技能' && !q('#import-plugin')");
    await click('#import-skill');
    await click('#import-skill-file');
    await registered('skill');
    await click('#nav-home');
    await send('验证已装插件');
    await reply(2);
    assert.equal((await state()).messages.at(-2)?.text, 'version-1');
    await send('验证技能');
    await reply(3);
    assert.ok((await state()).messages.at(-2)?.text.includes('ABC963'));
    await click('#nav-plugins');
    await check('installed', "q('[data-extension=plugin] .plugin-hub-card-opener')");
    await click('[data-extension=plugin] .plugin-hub-card-opener');
    await check('installed single-file plugin details omit the fingerprint and offer removal', `
      q('.plugin-hub-detail[open] h2')?.textContent === 'sample' &&
      q('.plugin-hub-detail[open] .plugin-hub-detail-body').children.length === 0 &&
      q('.plugin-hub-detail[open] .remove-extension:enabled') &&
      document.querySelectorAll('.plugin-hub-detail[open] footer button').length === 1 &&
      !q('.plugin-hub-detail[open] .open-extension-folder') &&
      !q('.plugin-hub-detail[open] .update-extension')`);
    plugin(2);
    await click('.plugin-hub-detail[open] header .plugin-hub-icon-button');
    await check('plugin switch available', "q('[data-extension=plugin] [role=switch]:enabled')");
    await click('[data-extension=plugin] [role=switch]');
    await registered('local_sample', false);
    await click('[data-extension=plugin] [role=switch]');
    await registered('local_sample');
    await click('#plugin-tab-mcp');
    await check('MCP actions are ordered in the user group and built-ins can be tested', `
      [...document.querySelectorAll('.plugin-hub-group-header .extension-buttons button')].map(button => button.textContent.trim())
        .join('|') === '+ 自定义|导入 / 导出|全部测试' && q('#test-all-mcp:enabled') && !q('#import-plugin')`);
    const drawio = '[data-plugin-id=drawio]';
    await check('the MCP tab has Draw.io in the collapsed built-in group', `
      q('${drawio} [data-app-icon=drawio]')?.checkVisibility() === false &&
      !q('${drawio} [role=note]') &&
      q('${drawio}')?.closest('.plugin-hub-group')?.querySelector('h2 strong')?.textContent === '系统内置'`);
    await run("input('#plugin-hub-search','drawio')");
    await check('the built-in Draw.io app matches MCP search', `
      q('${drawio}')?.checkVisibility() && !q('.extension-manager .extension-empty')`);
    await click(drawio + ' .plugin-hub-card-opener');
    await check('built-in Draw.io opens its plugin information', `
      q('.plugin-hub-detail[open] h2')?.textContent === 'Draw.io' &&
      q('.plugin-hub-detail[open] .open-extension-folder') && !q('#mcp-connection-form')`);
    await click('.plugin-hub-detail[open] header .plugin-hub-icon-button');
    await run("input('#plugin-hub-search','')");
    await check('clearing MCP search restores the collapsed list', `q('${drawio}')?.checkVisibility() === false`);
    await click('#transfer-mcp');
    await check('transfer opens in import mode with a single close button', `
      q('.mcp-transfer[open] h2')?.textContent === 'MCP 导入 / 导出' &&
      q('.mcp-transfer[open] #mcp-import-input') &&
      !q('.mcp-transfer[open] footer') &&
      document.querySelectorAll('.mcp-transfer[open] button[aria-label="关闭"]').length === 1`);
    const imports = JSON.stringify({ mcpServers: {
      local: { type: 'http', url: mcpURL }, invalid: { url: 'https://user:password@model.example/mcp' },
      localProgram: { command: 'node', args: ['fixture.mjs'] },
    } });
    await run(`input('#mcp-import-input', ${JSON.stringify(imports)})`);
    await click('#preview-mcp-import');
    await check('validated MCP import preview', "document.querySelectorAll('.extension-transfer-entries li').length === 1");
    const beforeImport = await run<import('../../src/shared/protocol.js').ExtensionInfo[]>('window.harness.extensions()');
    assert.ok(!beforeImport.some(item => item.kind === 'mcp'));
    await click('.extension-transfer-entries button');
    await check('MCP import opens editable draft', "q('#mcp-name')?.value === 'local' && q('#mcp-url')?.value === " + JSON.stringify(mcpURL));
    await click('#connect-mcp');
    await registered('mcp_local_echo');
    const originalService = (await run<import('../../src/shared/protocol.js').ExtensionInfo[]>('window.harness.extensions()')).find(e => e.kind === 'mcp')!;
    await run("input('#plugin-hub-search','LOCAL')");
    await check('filtered MCP', `q('.edit-mcp') && !q('${drawio}')`);
    await run("input('#plugin-hub-search','unmatched-mcp')");
    await check('no irrelevant servers in search', "!q('.edit-mcp') && q('#transfer-mcp:enabled')");
    await run("input('#plugin-hub-search','')");
    await check('MCP probe is available', "q('.probe-mcp:enabled')");
    const beforeProbe = await state();
    await click('.probe-mcp');
    await check('MCP tool list connection test', "q('.probe-mcp[data-probe=ok]') && q('.mcp-probe-detail[open] .mcp-probe-tools li')");
    await click('.mcp-probe-detail header > button');
    const afterProbe = await state();
    assert.equal(fixture.calls, 0);
    assert.equal(afterProbe.sessionId, beforeProbe.sessionId);
    await click('#add-mcp');
    await run("input('#mcp-name','second')");
    await run(`input('#mcp-url', ${JSON.stringify(new URL('/batch', mcpURL).href)})`);
    await click('#connect-mcp');
    await registered('mcp_second_echo');
    const secondService = (await run<import('../../src/shared/protocol.js').ExtensionInfo[]>('window.harness.extensions()'))
      .find(item => item.name === 'second');
    assert.ok(secondService);
    const second = `[data-extension=mcp][data-extension-id="${secondService.id}"]`;
    fixture.rejectBatchProbe(true);
    await check('all connected MCP services can be tested together', "q('#test-all-mcp:enabled')");
    await click('#test-all-mcp');
    await check('bulk test reports user and built-in MCP results without running tools', `
      q('.mcp-bulk-probe[open] [role=status]')?.textContent.trim() === '已测试 3/3 个 MCP' &&
      [...document.querySelectorAll('.mcp-bulk-probe li .mcp-test-status[data-result=ok]')]
        .map(status => status.closest('li')?.querySelector('strong')?.textContent).sort().join('|') === 'Draw.io|local' &&
      q('.mcp-bulk-probe li .mcp-test-status[data-result=unavailable]')?.closest('li').querySelector('strong')?.textContent === 'second'`);
    assert.equal(fixture.calls, 0);
    assert.equal((await state()).sessionId, beforeProbe.sessionId);
    await click(`.mcp-bulk-probe li[data-probe-id="${secondService.id}"] .mcp-probe-row-detail`);
    await check('failed batch row opens its own connection result', `
      q('.mcp-probe-detail[open] h2')?.textContent.includes('second') &&
      q('.mcp-probe-detail [data-result=unavailable]') && q('.mcp-bulk-probe[open]')
    `);
    await click('.mcp-probe-detail header > button');
    await capture('desktop-mcp-test-all.png');
    await click('.mcp-bulk-probe header button');
    await check('batch results also appear on the MCP cards', `
      q('[data-extension-id="${originalService.id}"] .probe-mcp[data-probe=ok]') &&
      q('${second} .probe-mcp[data-probe=unavailable]')`);
    fixture.rejectBatchProbe(false);
    await click(second + ' .edit-mcp');
    await run("(() => {const confirm=window.confirm;window.confirm=()=>true;try{q('.remove-extension').click();}finally{window.confirm=confirm;}})()");
    await registered('mcp_second_echo', false);
    await click('[data-extension=mcp] [role=switch]');
    await registered('mcp_local_echo', false);
    await check('built-in MCP keeps bulk testing available when the user service is disabled', `
      q('#test-all-mcp:enabled') && q('[data-extension=mcp] .probe-mcp:disabled')`);
    await click('.edit-mcp');
    await check('MCP editor', "q('#mcp-name')?.value === 'local' && q('#mcp-url').value.endsWith('/mcp')");
    await check('disabled MCP has no active connection to probe', "q('#test-mcp:disabled')");
    await run(`input('#mcp-url', ${JSON.stringify(new URL('/updated', mcpURL).href)})`);
    if (token) {
      await run("(() => {const el=q('#mcp-auth');el.value='Bearer';el.dispatchEvent(new Event('change',{bubbles:true}));})()");
      await check('MCP credential entry', "q('#mcp-secret')");
      await run("input('#mcp-secret', '" + token + "')");
    }
    await click('#connect-mcp');
    await check('edited MCP stays disabled', "!q('#mcp-url') && q('[data-extension=mcp] [role=switch][aria-checked=false]:enabled')");
    const updated = (await run<import('../../src/shared/protocol.js').ExtensionInfo[]>('window.harness.extensions()')).filter(e => e.kind === 'mcp');
    assert.equal(updated.length, 1);
    assert.equal(updated[0].id, originalService.id);
    assert.ok(updated[0].description.endsWith('/updated'));
    if (token) {
      assert.ok(!JSON.stringify(updated).includes(token));
      assert.ok(!readFileSync(resolve(directory, 'harness', 'extension-profile', 'cordis.patch.yml'), 'utf8').includes(token));
    }
    await click('[data-extension=mcp] [role=switch]');
    await registered('mcp_local_echo');
    await capture('desktop-extensions.png');
    await click('#nav-home');
    await send('验证已装插件');
    await reply(4);
    assert.equal((await state()).messages.at(-2)?.text, 'version-1');
    const verifyAppIcon = (parent: string) => check('MCP icon in ' + parent, `
      [...document.querySelectorAll('${parent} [data-app-icon="${originalService.id}"] img')].some(image =>
        image.checkVisibility() && image.naturalWidth === 16 && image.getAttribute('src') === '${icon}')
    `);
    await verifyAppIcon('[data-panel-app=local]');
    await click('[data-panel-app=local]');
    await verifyAppIcon('[data-panel-tab=app][aria-selected=true]');
    await check('MCP action', "q('[data-app-tool=mcp_local_echo]:enabled')");
    await verifyMcpUi({ run, click, check, capture, assets });
    assert.equal(fixture.calls, 1);
    fixture.resetCalls();
    await check('MCP tools restored', "q('[data-app-tool=mcp_local_echo]:enabled')");
    await click('[data-app-tool=mcp_local_echo]');
    await check('MCP draft only', "q('#prompt').value.includes('mcp_local_echo')");
    assert.equal(fixture.calls, 0);
    await click('#panel-close');
    await send('调用外部服务');
    await reply(5);
    assert.equal(fixture.calls, 1);
    assert.ok((await state()).messages.at(-2)?.text.includes('echo-sample'));
    await verifyMcpMessage({ run, click, check });
    assert.ok(!(await state()).registeredTools?.includes('mcp_local_spreadsheet_file'));
    writeFileSync(resolve(directory, 'workspace', '文件应用.xlsx'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));
    writeFileSync(resolve(directory, 'workspace', '多个处理器.csv'), 'a,b\n1,2');
    await verifyMcpFile({ run, click, check }, verifyAppIcon);
    assert.equal(fixture.calls, 2);
    const defaults = await run<RuntimeSettings>('window.harness.runtimeSettings()');
    const selectRuntime = async (runtime: RuntimeSettings) => {
      await run(`window.harness.runtimeSettings(${JSON.stringify(runtime)})`);
      await check('runtime reconnect keeps the current conversation', `q('#prompt:enabled') &&
        (await window.harness.state()).sessionId === ${JSON.stringify(selected)}`);
    };
    await selectRuntime({ ...defaults, mcpAppsEnabled: false });
    await check('MCP Apps can be disabled without removing independent tools', `!q('[data-message-app]') &&
      (await window.harness.state()).registeredTools?.includes('mcp_local_echo') &&
      !(await window.harness.state()).registeredTools?.some(name => ['read_diagram', 'update_diagram'].includes(name))`);
    for (const [index, limit] of [1, 2].entries()) {
      await selectRuntime({ ...defaults, maxParallelToolCalls: limit, mcpToolTimeoutSeconds: 1 });
      const offset = (await state()).messages.length;
      await send('Parallel tool test');
      await reply(6 + index);
      const toolResults = (await state()).messages.slice(offset).filter(message => message.toolName === 'local_sample');
      assert.equal(toolResults.length, 3);
      assert.equal(Math.max(...toolResults.map(message => Number(message.text))), limit);
    }
    await send('MCP timeout test');
    await check('MCP turn running without an approval',
      `(await window.harness.state()).status === '${Status.Running}' && !q('#pending-approval')`);
    await assert.rejects(run(`window.harness.runtimeSettings(${JSON.stringify(defaults)})`));
    await reply(8);
    assert.equal(fixture.timedCalls, 1);
    assert.ok((await state()).messages.at(-2)?.isError);
    await selectRuntime(defaults);
    await click('#nav-plugins');
    const folder = resolve(plugins, 'plugin-package');
    mkdirSync(folder, { recursive: true });
    function bundleManifest(version: string) {
      writeFileSync(resolve(folder, 'package.json'), JSON.stringify({
        name: 'local-directory', version, description: '**Local reporting** tools <script>example</script>',
        dsh: { bundle: { patch: './cordis.patch.yml' } },
      }));
    }
    bundleManifest('1.0.0');
    writeFileSync(resolve(folder, 'cordis.patch.yml'), '- insert:\n    - id: reports\n      name: ./tool.mjs\n');
    writeFileSync(resolve(folder, 'tool.mjs'), readFileSync(samplePlugin, 'utf8')
      .replace('local_sample', 'local_bundle'));
    await check('plugin import ready after switching workspaces', "q('#import-plugin:enabled')");
    await click('#import-plugin');
    await click('#import-plugin-dir');
    await registered('local_bundle');
    const bundle = (await run<import('../../src/shared/protocol.js').ExtensionInfo[]>('window.harness.extensions()'))
      .find(item => item.name === 'local-directory');
    assert.ok(bundle);
    await click(`[data-extension-id="${bundle.id}"] .plugin-hub-card-opener`);
    await check('installed bundle details format its description and show the package version and components', `
      q('.plugin-hub-detail[open] h2')?.textContent === 'local-directory' &&
      q('.plugin-hub-detail[open] .plugin-hub-detail-description strong')?.textContent === 'Local reporting' &&
      !q('.plugin-hub-detail[open] .plugin-hub-detail-description script') &&
      q('.plugin-hub-detail[open] .extension-version code')?.textContent === '1.0.0' &&
      q('.plugin-hub-detail[open] .extension-bundle-components code')?.textContent === './tool.mjs'`);
    await check('folder icon is to the left of removal',
      "q('.plugin-hub-detail[open] .open-extension-folder:enabled')?.nextElementSibling?.matches('.remove-extension')");
    const openPath = shell.openPath;
    const openedFolders: string[] = [];
    shell.openPath = async path => {
      openedFolders.push(path);
      return openedFolders.length === 1 ? 'Folder could not be opened' : '';
    };
    try {
      const openFolder = '.plugin-hub-detail[open] .open-extension-folder';
      await click(openFolder);
      await check('system folder errors appear in extension details', "q('.plugin-hub-detail[open] .app-toast [role=alert]')");
      await click('.plugin-hub-detail[open] .app-toast-close');
      await click(openFolder);
      await check('successful folder retry finishes without an error',
        `q('${openFolder}:enabled') && !q('.plugin-hub-detail[open] .app-toast [role=alert]')`);
      const installedFolder = resolve(plugins, 'plugin-' + bundle.id);
      assert.deepEqual(openedFolders, [installedFolder, installedFolder]);
    } finally {
      shell.openPath = openPath;
    }
    await capture('desktop-plugins-extension-detail.png');
    bundleManifest('1.1.0');
    await click('.plugin-hub-detail[open] .update-extension');
    await check('bundle update is saved under the existing installation', `
      (await window.harness.extensions()).some(item => item.id === ${JSON.stringify(bundle.id)} && item.version === '1.1.0')
    `);
    await registered('local_bundle');
    const updatedBundle = (await run<import('../../src/shared/protocol.js').ExtensionInfo[]>('window.harness.extensions()'))
      .find(item => item.name === 'local-directory');
    assert.equal(updatedBundle?.id, bundle.id);
    assert.equal(updatedBundle?.version, '1.1.0');
    if (await run<boolean>("!!q('.plugin-hub-detail[open]')")) await click('.plugin-hub-detail[open] header button');
    const skill = resolve(plugins, 'skill-package');
    mkdirSync(skill, { recursive: true });
    writeFileSync(resolve(skill, 'SKILL.md'), '---\nname: with-files\ndescription: Reads a local example\n---\nRead example.txt');
    writeFileSync(resolve(skill, 'example.txt'), 'Bundled example');
    await click('#plugin-tab-skill');
    await check('skill package controls', "q('#import-skill:enabled')");
    await click('#import-skill');
    await click('#import-skill-dir');
    await check('skill directory installed', "q('#import-skill:enabled') && q('[data-plugin-id=imported-skill-with-files] .plugin-hub-card-title')?.textContent === 'with-files'");
    await click('#nav-home');
    await click('#nav-settings');
    await click('#settings-integrations');
    const skillCard = '#model-settings [data-plugin-id=imported-skill-with-files]';
    await check('tool integrations shows the imported skill', "q('" + skillCard + " .plugin-hub-card-title')?.textContent === 'with-files'");
    await click(skillCard + ' .plugin-hub-card-opener');
    await check('tool integrations can manage the imported skill', "q('.plugin-hub-detail[open] .open-extension-folder:enabled') && " +
      "document.querySelectorAll('.plugin-hub-detail[open] .update-extension:enabled').length === 2 && " +
      "q('.plugin-hub-detail[open] .remove-extension:enabled')");
    await run("(() => {const confirm=window.confirm;window.confirm=()=>true;try{q('.remove-extension').click();}finally{window.confirm=confirm;}})()");
    await check('removing an imported skill updates tool integrations', "q('#import-skill:enabled') && !q('" + skillCard + "')");
    await click('#close-settings');
    await click('#nav-plugins');
    await click('#plugin-tab-mcp');
    await check('remove MCP', "q('.edit-mcp')");
    await click('.edit-mcp');
    await run("(() => {const confirm=window.confirm;window.confirm=()=>true;try{q('.remove-extension').click();}finally{window.confirm=confirm;}})()");
    await check('remove MCP disconnects tools', "!q('[data-extension=mcp]') && (await window.harness.state()).status === 'ready'");
    for (const item of await run<Array<{id:string}>>('window.harness.extensions()')) {
      await run("window.harness.install({type:'remove',id:'" + item.id + "'})");
      await check('reconnect after removal', "q('#prompt:enabled') && (await window.harness.state()).status === 'ready'");
    }
    await check('native skills disappear after removal', "q('#prompt:enabled') && !(await window.harness.state()).discoveredSkills?.some(row => row.managedId)");
    assert.deepEqual((await state()).registeredTools?.toSorted(), [
      'create_diagram', 'create_goal', 'get_goal', 'read_diagram', 'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view',
      'update_diagram', 'update_goal', 'web_fetch',
    ]);
    await click('#nav-home');
    await manage();
    await check('export action', "q('#export-chat')");
    await run("root.dispatchEvent(new Event('scroll'))");
    await click('#export-chat');
    await check('Markdown format available', "q('#session-export-dialog[open] input[name=session-export-format][value=markdown]')");
    await click('#session-export-dialog input[value=markdown]');
    await click('#session-export-dialog button[type=submit]');
    const exported = resolve(directory, 'conversation.md');
    for (let i = 0; i < 100; i++) {
      if (existsSync(exported) && readFileSync(exported, 'utf8').includes('调用外部服务')) break;
      await delay(100);
    }
    assert.match(readFileSync(exported, 'utf8'), /调用外部服务/);
    assert.doesNotMatch(readFileSync(exported, 'utf8'), /询问报告类型/);
    await manage();
    await click('#duplicate-chat');
    await check('duplicate opens', "q('#prompt:enabled') && (await window.harness.state()).sessionId !== " + JSON.stringify(selected));
    const copy = await state();
    assert.equal(copy.messages.filter(m => m.role === 'user').length, 8);
    const report = await run<Pick<import('../../src/shared/protocol.js').SessionDiagnostics, 'inputs' | 'models' | 'usage' | 'lastTurn' | 'toolFailures'>>(
      `window.harness.sessionDiagnostics('${copy.sessionId}', '${copy.sessionId}')`);
    assert.equal(report.inputs, 8);
    assert.deepEqual(report.models, []);
    assert.equal(report.usage.reported, 0);
    assert.equal(report.lastTurn, undefined);
    assert.equal(report.toolFailures, 0);
    const copyCursor = cursorFor(copy.sessionId);
    const copyFiles = nativeDirectory(copyCursor, copy.sessionId);
    mkdirSync(copyCursor + '.tmp');
    try {
      const id = JSON.stringify(copy.sessionId);
      assert.equal(await run(`window.harness.manage(${id}, ${id}, {type:'delete'}).then(() => false, () => true)`), true);
      const retained = await state();
      assert.equal(retained.sessionId, copy.sessionId);
      assert.equal(retained.status, 'ready');
      assert.deepEqual(retained.sessions, copy.sessions);
      assert.ok(existsSync(copyFiles));
    } finally {
      rmdirSync(copyCursor + '.tmp');
    }
    await manage();
    await check('batch action', "q('#batch-select')");
    await click('#batch-select');
    await check('batch controls', "q('#batch-delete:enabled')");
    await click('#batch-delete');
    await check('batch deletion requires confirmation', "q('#session-batch-delete-dialog[open] .chat-delete:enabled')");
    await click('#session-batch-delete-dialog .chat-delete');
    await check('batch selects a remaining conversation', `q('#prompt:enabled') && !q('.chat-trash') &&
      (await window.harness.state()).sessionId === '${selected}'`);
    await checkFilesRemoved(copyFiles);
    assert.ok(!(await state()).sessions?.some(row => row.id === copy.sessionId));
    assert.equal(fixture.calls, 2);
    console.info('[DesktopVerify] Passed chat management, skill import, plugin toggling, direct MCP calls and MCP Apps presentation and approval');
  } finally {
    await fixture.close();
  }
}
