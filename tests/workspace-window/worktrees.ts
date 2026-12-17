import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

import { PermissionMode } from '../../src/shared/protocol.js';

interface Controls {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
  directory: string;
}

export async function verifyWorktrees({ run, click, check, capture, directory }: Controls) {
  const state = () => run<Snapshot>('window.harness.state()');
  const original = await state();
  const defaultRoot = resolve(directory, 'worktrees');
  const folder = realpathSync.native(resolve(directory, 'workspace'));
  assert.equal(folder, resolve(realpathSync.native(directory), 'workspace'));
  assert.equal(await run('window.harness.modelInfo().then(m => m.workspace)'), folder);
  assert.ok(!existsSync(resolve(folder, '.git')));
  await click('#new-session');
  const originalRow = '[data-session-id=' + JSON.stringify(original.sessionId) + ']';
  await check('the new conversation hides the Worktree option by default', `
    q('#prompt:enabled') && !q('#home-new-worktree') &&
      !(await window.harness.preferences()).showWorktreeCheckbox
  `);
  const file = 'worktree-test.txt';
  const committed = 'worktree committed file marker';
  const localEdit = 'source-only working directory marker';
  const env: NodeJS.ProcessEnv = { GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP']) if (process.env[key]) env[key] = process.env[key];
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null',
    '-c', 'commit.gpgSign=false', '-c', 'user.name=Desktop Test', '-c', 'user.email=desktop@example.invalid', ...args],
  { encoding: 'utf8', env, timeout: 15000, windowsHide: true }).trim();
  const open = async () => {
    await click('#nav-settings');
    await check('worktrees in settings', "q('#settings-worktrees')");
    await click('#settings-worktrees');
    await check('Git worktrees loaded', "q('#refresh-worktrees:enabled') && q('[data-worktree]')");
  };
  async function setCheckboxVisibility(visible: boolean) {
    await open();
    await check('worktree visibility preference is ready', "q('#show-worktree-checkbox:enabled')");
    await click('#show-worktree-checkbox');
    await check('worktree visibility preference is applied', `
      q('#show-worktree-checkbox:enabled')?.checked === ${visible} && q('#close-settings:enabled')
    `);
    const preferences = JSON.parse(readFileSync(resolve(directory, 'settings', 'preferences.json'), 'utf8'));
    assert.equal(preferences.showWorktreeCheckbox, visible);
    await click('#close-settings');
    await check('composer is ready after changing worktree visibility', "q('#prompt:enabled')");
  }
  async function sendFirst(text: string) {
    await run("q('.app-toast-close')?.click()");
    await run(`input('#prompt', ${JSON.stringify(text)})`);
    await check('first message is ready to send', "q('#send button:enabled')");
    await click('#send button');
  }
  async function waitForFirstReply(text: string) {
    await check('first message reaches the model in the selected checkout', `await (async () => {
      const notice = q('.app-toast [role=alert]')?.textContent;
      if (notice) throw new Error(notice);
      if (!q('#prompt:enabled')) return false;
      const current = await window.harness.state();
      return !current.runId && current.outcome === 'completed' &&
        current.messages.filter(row => row.role === 'user').length === 1 &&
        current.messages[0]?.text === ${JSON.stringify(text)} && current.messages.at(-1)?.role === 'assistant';
    })()`, 100_000);
    assert.equal(await run("Boolean(q('#session-list [role=alert]'))"), false);
  }
  async function toSource() {
    const recent = '#workspace-picker [data-recent-workspace][title=' + JSON.stringify(folder) + ']';
    await check('current working directory can be changed', "q('#chat-workspace:enabled')");
    await click('#chat-workspace');
    await check('source workspace is retained in recent folders', `q(${JSON.stringify(recent)})`);
    await click(recent);
    await check('source working directory restored', `
      q('#prompt:enabled') && (await window.harness.modelInfo()).workspace === ${JSON.stringify(folder)}
    `, 20_000);
  }
  async function openOriginal() {
    await check('source conversation can be opened', `q(${JSON.stringify(originalRow + ':enabled')})`);
    await click(originalRow);
    await check('source conversation is active before configuring worktree storage', `q('#prompt:enabled') &&
      (await window.harness.state()).sessionId === ${JSON.stringify(original.sessionId)}`);
  }
  const ordinaryPrompt = 'ordinary chat in a folder without Git';
  await sendFirst(ordinaryPrompt);
  await waitForFirstReply(ordinaryPrompt);
  assert.ok(!existsSync(resolve(folder, '.git')));
  await openOriginal();
  await click('#nav-settings');
  await check('worktree category', "q('#settings-worktrees')");
  await click('#settings-worktrees');
  await check('worktree settings shows storage and inventory with an empty state', `
    q('#settings-title')?.textContent === '工作树' &&
    q('#show-worktree-checkbox[type=checkbox]:enabled:not(:checked)') &&
    q('.worktree-policy #worktree-root')?.textContent === ${JSON.stringify(defaultRoot)} && q('#reset-worktree-root:disabled') &&
    q('.worktree-inventory #refresh-worktrees:enabled') && q('.worktree-empty svg') &&
    q('#worktree-current')?.textContent === ${JSON.stringify(folder)} && !q('#create-worktree')
  `);
  await capture('desktop-settings-worktrees-empty.png');
  await click('#show-worktree-checkbox');
  await check('the visibility setting can be enabled from its default off state',
    "q('#show-worktree-checkbox:enabled:checked') && q('#close-settings:enabled')");
  await click('#close-settings');
  await click('#new-session');
  await check('once enabled, Worktree is visible and disabled without a Git repository', `
    q('#prompt:enabled') && q('#home-new-worktree[type=checkbox]:disabled')?.checkVisibility() &&
      q('label[for=home-new-worktree]')?.title.includes('不是 Git 仓库根目录')
  `);
  git(folder, 'init', '--quiet', '-b', 'main');
  await open();
  await check('worktree settings guide an unborn repository', `
    q('.worktree-empty-title')?.textContent.includes('还没有提交') && !q('#worktree-failed')
  `);
  await click('#close-settings');
  await check('a repository without commits shows a disabled Worktree option', `
    q('#prompt:enabled') && q('#home-new-worktree:disabled') &&
      q('label[for=home-new-worktree]')?.title.includes('还没有提交')
  `);
  const unbornPrompt = 'ordinary chat before the first commit';
  await click('label[for=home-new-worktree]');
  await sendFirst(unbornPrompt);
  await waitForFirstReply(unbornPrompt);
  assert.match(git(folder, 'worktree', 'list', '--porcelain'), /^HEAD 0+$/mu);
  assert.ok(!existsSync(defaultRoot));
  await openOriginal();
  writeFileSync(resolve(folder, file), committed, { flag: 'wx' });
  git(folder, 'add', '--', file);
  git(folder, 'commit', '-qm', 'fixture');
  const base = git(folder, 'rev-parse', 'HEAD');
  writeFileSync(resolve(folder, file), localEdit);
  const root = resolve(directory, 'worktree tests');
  mkdirSync(root);
  await open();
  await check('settings shows a read-only inventory with the source checkout', `
    q('#refresh-worktrees:enabled') && q('.worktree-record-icon svg') && q('.worktree-status[data-tone=current]') &&
    q('.worktree-branch')?.textContent === 'main' && q('.worktree-record-details dd')?.textContent === ${JSON.stringify(folder)} &&
    !q('#create-worktree') && !q('.tree-switch')
  `);
  await click('#choose-worktree-root');
  await check('custom worktree root', "q('#reset-worktree-root:enabled') && q('#worktree-root').textContent === " + JSON.stringify(root));
  await click('#close-settings');
  await click('#new-session');
  await check('the new conversation shows the native Worktree checkbox on the right', `(() => {
    const toggle = q('label[for=home-new-worktree]');
    const row = q('.composer-context');
    const project = q('#home-project');
    if (!q('#prompt:enabled') || !q('#home-new-worktree[type=checkbox]:enabled:not(:checked)') ||
        toggle?.textContent.trim() !== 'Worktree' || !row || !project) return false;
    const checkbox = toggle.getBoundingClientRect();
    return checkbox.left >= project.getBoundingClientRect().right &&
      Math.abs(checkbox.right - row.getBoundingClientRect().right) < 1;
  })()`);
  const firstDraft = (await state()).sessionId;
  const visibilityDraft = 'worktree visibility keeps the draft';
  await run(`input('#prompt', ${JSON.stringify(visibilityDraft)})`);
  await click('label[for=home-new-worktree]');
  await check('new worktree choice can be checked before hiding it', "q('#home-new-worktree:checked')");
  await setCheckboxVisibility(false);
  await check('hiding the chooser preserves the draft', `!q('#home-new-worktree') &&
    q('#prompt').value === ${JSON.stringify(visibilityDraft)} &&
    (await window.harness.state()).sessionId === ${JSON.stringify(firstDraft)}`);
  await setCheckboxVisibility(true);
  await check('the chooser returns with the previous selection cleared', `
    q('#home-new-worktree:enabled:not(:checked)') && q('#prompt').value === ${JSON.stringify(visibilityDraft)}
  `);
  assert.deepEqual(readdirSync(root), []);
  await run(`window.harness.permissionMode(${JSON.stringify(firstDraft)}, ${JSON.stringify(PermissionMode.ReadOnly)})`);
  await check('the source draft uses read-only permissions', `(await window.harness.state()).permissionMode === '${PermissionMode.ReadOnly}'`);
  for (const workspace of [folder, root]) {
    const refused = await run<boolean>(`window.harness.worktrees.start(${JSON.stringify({
      sessionId: firstDraft, action: { type: 'switch', workspace, path: root, commit: base },
      text: 'This request must stay unsent', tokens: [],
    })}).then(receipt => receipt.status === 'notSent' && receipt.problem === 'changed')`);
    assert.equal(refused, true, 'A stale source or unregistered checkout must receive a known not-sent receipt');
  }
  assert.equal((await state()).sessionId, firstDraft);
  await click('label[for=home-new-worktree]');
  await check('new worktree is selected without creating a checkout', "q('#home-new-worktree:checked')");
  const firstPrompt = 'browser-test ' + JSON.stringify({ name: 'read', args: { file_path: file } });
  await run(`input('#prompt', ${JSON.stringify(firstPrompt)})`);
  assert.deepEqual(readdirSync(root), []);
  assert.equal((await state()).sessionId, firstDraft);
  assert.equal(await run('window.harness.modelInfo().then(m => m.workspace)'), folder);
  assert.ok(!(await state()).sessions?.some(row => row.id === firstDraft));
  rmdirSync(root);
  try {
    await sendFirst(firstPrompt);
    await check('an unavailable worktree root keeps the message in the original draft', `
      q('#prompt:enabled')?.value === ${JSON.stringify(firstPrompt)} &&
      q('.app-toast [role=alert]')?.textContent.includes('工作树存放位置不可用') &&
      (await window.harness.state()).sessionId === ${JSON.stringify(firstDraft)} &&
      !(await window.harness.state()).messages.length
    `);
  } finally {
    mkdirSync(root);
  }
  await sendFirst(firstPrompt);
  await waitForFirstReply(firstPrompt);
  const first = await state();
  const target = await run<string>('window.harness.modelInfo().then(m => m.workspace)');
  assert.equal(dirname(target), root);
  assert.match(basename(target), /^session-[0-9a-f-]{36}$/u);
  assert.notEqual(first.sessionId, firstDraft);
  assert.equal(first.permissionMode, PermissionMode.ReadOnly);
  assert.equal(git(target, 'branch', '--show-current'), 'worktree/' + basename(target));
  assert.equal(git(target, 'rev-parse', 'HEAD'), base);
  assert.equal(readFileSync(resolve(target, file), 'utf8'), committed);
  assert.equal(readFileSync(resolve(folder, file), 'utf8'), localEdit);
  const read = first.messages.find(message => message.role === 'tool' && message.toolName === 'read');
  assert.ok(read && !read.isError && read.text.includes(committed), read?.text);
  assert.ok(!read.text.includes(localEdit));
  await open();
  await check('inventory distinguishes the active worktree from the available checkout', `
    document.querySelectorAll('li[data-worktree]').length === 2 &&
    q('[data-worktree]:has(.worktree-status[data-tone=current])')?.dataset.worktree === ${JSON.stringify(target)} &&
    [...document.querySelectorAll('li[data-worktree]')].some(row => row.dataset.worktree === ${JSON.stringify(folder)}) &&
    !q('.tree-switch')
  `);
  await check('worktree paths and buttons fit a narrow settings panel', `(() => {
    const page = q('.worktree-settings');
    try {
      page.style.maxWidth = '380px';
      return [...page.querySelectorAll('.worktree-panel, .worktree-record')].every(card => card.scrollWidth <= card.clientWidth + 1);
    } finally { page.style.maxWidth = ''; }
  })()`);
  await capture('desktop-settings-worktrees.png');
  await click('#reset-worktree-root');
  await check('restore default root for future worktrees', `q('#reset-worktree-root:disabled') &&
    q('#worktree-root').textContent === ${JSON.stringify(defaultRoot)} && q('[data-worktree]')`);
  await click('#close-settings');
  await toSource();
  await click('#new-session');
  await check('another blank conversation is ready', "q('#prompt:enabled') && q('#home-project:enabled')");
  const secondDraft = (await state()).sessionId;
  git(folder, 'symbolic-ref', 'HEAD', 'refs/heads/worktree-unborn-fixture');
  await setCheckboxVisibility(false);
  const option = '#workspace-picker [data-worktree-choice=' + JSON.stringify(target) + ']';
  async function pickExisting() {
    await click('#home-project');
    await check('picker lists sibling worktree', `q(${JSON.stringify(option)})`);
    await click(option);
    await check('sibling project remains a pending worktree selection with the checkbox hidden', `
      q('#home-worktree-selection') && !q('#home-new-worktree') &&
      (await window.harness.modelInfo()).workspace === ${JSON.stringify(folder)}`);
  }
  await pickExisting();
  git(target, 'commit', '--allow-empty', '-qm', 'worktree moved after selection');
  const advanced = git(target, 'rev-parse', 'HEAD');
  assert.notEqual(advanced, base);
  const secondPrompt = '核对已有工作树及随附资料';
  const noteName = 'worktree-note.txt';
  const noteText = 'attachment selected before changing worktree';
  await run(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(noteText)}], ${JSON.stringify(noteName)}, { type: 'text/plain' }));
    q('#prompt').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
  })()`);
  await check('attachment belongs to the source draft before first send', `
    q('[data-attachments=draft]')?.textContent.includes(${JSON.stringify(noteName)})`);
  await sendFirst(secondPrompt);
  await check('a moved worktree keeps the original draft and attachment without sending', `
    q('#prompt:enabled')?.value === ${JSON.stringify(secondPrompt)} &&
    q('[data-attachments=draft]')?.textContent.includes(${JSON.stringify(noteName)}) &&
    q('.app-toast [role=alert]')?.textContent.includes('首条消息未发送') && (await window.harness.modelInfo()).workspace === ${JSON.stringify(folder)} &&
    (await window.harness.state()).sessionId === ${JSON.stringify(secondDraft)} && !(await window.harness.state()).messages.length`);
  await pickExisting();
  await sendFirst(secondPrompt);
  await waitForFirstReply(secondPrompt);
  const second = await state();
  assert.equal(await run('window.harness.modelInfo().then(m => m.workspace)'), target);
  assert.notEqual(second.sessionId, secondDraft);
  assert.notEqual(second.sessionId, first.sessionId, 'Selecting an existing worktree must not append to the previous conversation');
  assert.ok(second.sessions?.some(row => row.id === first.sessionId));
  const message = second.messages[0];
  assert.equal(message.attachments?.[0]?.name, noteName);
  assert.equal(await run(`window.harness.preview(${JSON.stringify(second.sessionId)}, ${JSON.stringify(message.id)}, 0).then(file => file.data)`), noteText);
  assert.equal(git(target, 'rev-parse', 'HEAD'), advanced);
  assert.deepEqual(readdirSync(root), [basename(target)]);
  await toSource();
  git(folder, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  if ((await state()).sessionId !== original.sessionId) {
    await check('original source conversation remains listed', `q(${JSON.stringify(originalRow)})`);
    await click(originalRow);
    await check('original source conversation restored', `q('#prompt:enabled') &&
      (await window.harness.state()).sessionId === ${JSON.stringify(original.sessionId)}`);
  }
  const restored = await state();
  assert.equal(restored.sessionId, original.sessionId);
  assert.deepEqual(restored.messages, original.messages);
  assert.ok(existsSync(resolve(target, file)), 'Switching back must preserve the checkout');
}
