import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
  const file = 'worktree-test.txt';
  const env: NodeJS.ProcessEnv = { GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP']) if (process.env[key]) env[key] = process.env[key];
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null',
    '-c', 'commit.gpgSign=false', '-c', 'user.name=Desktop Test', '-c', 'user.email=desktop@example.invalid', ...args],
  { encoding: 'utf8', env, timeout: 15000, windowsHide: true }).trim();
  const open = async () => {
    await click('#nav-settings');
    await check('worktrees in settings', "q('#settings-worktrees')");
    await click('#settings-worktrees');
    await check('Git worktrees loaded', "q('#worktree-name:enabled') && q('[data-worktree]')");
  };
  await click('#nav-settings');
  await check('worktree category', "q('#settings-worktrees')");
  await click('#settings-worktrees');
  await check('worktree settings shows storage and inventory with an empty state', `
    q('#settings-title')?.textContent === '工作树' &&
    q('.worktree-policy #worktree-root')?.textContent === ${JSON.stringify(defaultRoot)} && q('#reset-worktree-root:disabled') &&
    q('.worktree-inventory #refresh-worktrees:enabled') && q('.worktree-empty svg') &&
    q('#worktree-current')?.textContent === ${JSON.stringify(folder)} && !q('#create-worktree')
  `);
  await capture('desktop-settings-worktrees-empty.png');
  git(folder, 'init', '--quiet', '-b', 'main');
  writeFileSync(resolve(folder, file), 'committed', { flag: 'wx' });
  git(folder, 'add', '--', file);
  git(folder, 'commit', '-qm', 'fixture');
  writeFileSync(resolve(folder, file), 'local edits');
  const root = resolve(directory, 'worktree tests');
  mkdirSync(root);
  await click('#refresh-worktrees');
  await check('worktree record shows branch, status, and actual checkout details', `
    q('#worktree-name:enabled') && q('.worktree-record-icon svg') && q('.worktree-status[data-tone=current]') &&
    q('.worktree-branch')?.textContent === 'main' && q('.worktree-record-details dd')?.textContent === ${JSON.stringify(folder)}
  `);
  await click('#choose-worktree-root');
  await check('custom worktree root', "q('#reset-worktree-root:enabled') && q('#worktree-root').textContent === " + JSON.stringify(root));
  await run("input('#worktree-name', '../escape')");
  await check('invalid branch disabled', "q('#create-worktree:disabled')");
  const outside = await run<boolean>(`(async () => {
    const s = await window.harness.worktrees.inspect();
    return window.harness.worktrees.apply({ type: 'switch', workspace: s.workspace, path: s.root,
      commit: s.rows[0].commit }).then(() => false, () => true);
  })()`);
  assert.ok(outside, 'Main must restrict switching to listed checkouts');
  mkdirSync(resolve(root, 'taken'));
  await run("input('#worktree-name', 'taken')");
  await click('#create-worktree');
  await check('existing directory preserved', "q('#worktree-failed') && q('#create-worktree:enabled')");
  assert.ok(existsSync(resolve(root, 'taken')));
  assert.equal((await state()).sessionId, original.sessionId);
  const name = '独立-1';
  await run("input('#worktree-name', '" + name + "')");
  await click('#create-worktree');
  const target = resolve(root, name);
  await check('checkout uses fresh conversation', "!q('#model-settings') && q('#prompt:enabled') && !root && " +
    "q('#workspace-badge')?.title === " + JSON.stringify(target));
  const next = await state();
  assert.notEqual(next.sessionId, original.sessionId);
  assert.deepEqual(next.messages, []);
  assert.equal(git(target, 'branch', '--show-current'), 'worktree/' + name);
  assert.equal(readFileSync(resolve(target, file), 'utf8'), 'committed');
  assert.equal(readFileSync(resolve(folder, file), 'utf8'), 'local edits');
  await open();
  await check('inventory distinguishes the active worktree from the available checkout', `
    document.querySelectorAll('li[data-worktree]').length === 2 &&
    q('[data-worktree]:has(.worktree-status[data-tone=current])')?.dataset.worktree === ${JSON.stringify(target)} &&
    q('li[data-worktree]:has(.tree-switch:enabled)')?.dataset.worktree === ${JSON.stringify(folder)}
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
  await check('restore default root', "q('#reset-worktree-root:disabled') && q('.tree-switch:enabled')");
  await click('.tree-switch');
  await check('original workspace and history', "!q('#model-settings') && q('#prompt:enabled') && " +
    "q('#workspace-badge')?.title === " + JSON.stringify(folder));
  const restored = await state();
  assert.equal(restored.sessionId, original.sessionId);
  assert.deepEqual(restored.messages, original.messages);
  assert.ok(existsSync(resolve(target, file)), 'Switching back must preserve the checkout');
}
