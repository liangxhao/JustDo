import { execFile } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

import { type BrowserWindow, dialog } from 'electron';

import type { ModelInfo } from '../../../shared/protocol.js';
import { withJsonFile } from '../../storage/replace-file.js';
import type { DataPaths } from '../../storage/data-paths.js';
import { type Worktree, type WorktreeAction, WorktreeChannel, type WorktreeState, validTreeName } from '../../../shared/cowork/worktrees.js';

type Listen = (channel: string, handler: (input: unknown) => unknown) => void;
interface Services {
  workspace(): string | undefined;
  language(): string;
  select(folder: string): boolean;
  reconfigure(change: () => Promise<boolean>): Promise<ModelInfo>;
}

const execute = promisify(execFile);

async function git(cwd: string, ...args: string[]) {
  const env: NodeJS.ProcessEnv = {
    GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_LFS_SKIP_SMUDGE: '1',
    GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1',
  };
  for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  // Resolve Git outside the repository. A project may itself contain a git.exe.
  const { stdout } = await execute('git', [
    '--no-pager', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'submodule.recurse=false', '-c', 'worktree.guessRemote=false',
    '-C', cwd, ...args,
  ], { env, encoding: 'utf8', windowsHide: true, maxBuffer: 2 ** 20, timeout: args[1] === 'add' ? 120000 : 12000 });
  return stdout;
}

function local(path: string) {
  return isAbsolute(path) && !/^[\\/]{2}|[\p{Cc}\p{Cf}]/u.test(path);
}

function checkDirectory(path: string) {
  if (!local(path) || !lstatSync(path).isDirectory() || relative(path, realpathSync.native(path)))
    throw new Error('Directory changed');
}

function inside(parent: string, path: string) {
  const diff = relative(parent, path);
  return !isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + sep);
}

function separate(root: string, rows: Worktree[]) {
  if (rows.some(row => inside(row.path, root))) throw new Error('Choose a folder outside the repository');
}

async function list(folder: string): Promise<Worktree[]> {
  checkDirectory(folder);
  const source = await git(folder, 'worktree', 'list', '--porcelain', '-z');
  const rows: Worktree[] = [];
  for (const block of source.split('\0\0')) {
    if (!block) continue;
    const fields = block.split('\0');
    const get = (name: string) => fields.find(field => field.startsWith(name + ' '))?.slice(name.length + 1);
    const raw = get('worktree');
    if (!raw || !local(raw)) throw new Error('Unsupported worktree path');
    const path = relative(folder, raw) ? resolve(raw) : folder;
    let unavailable = fields.includes('bare') || !!get('prunable');
    try { checkDirectory(path); } catch { unavailable = true; }
    const branch = get('branch')?.replace(/^refs\/heads\//, '');
    const hash = get('HEAD') ?? '';
    const commit = /^[a-f0-9]{40,64}$/.test(hash) && !/^0+$/.test(hash) ? hash : '';
    rows.push({ path, branch, commit, unavailable });
  }
  if (!rows.some(row => !relative(folder, row.path) && !row.unavailable)) throw new Error('Not a worktree root');
  return rows;
}

async function repository(folder: string) {
  checkDirectory(folder);
  const output = await git(folder, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir');
  const [top, common] = output.trimEnd().split(/\r?\n/);
  if (!top || !common || !local(top) || !local(common) || relative(folder, top)) throw new Error('Repository changed');
  return realpathSync.native(common);
}

export function connectWorktrees(win: BrowserWindow, listen: Listen, layout: DataPaths, testing: boolean, services: Services) {
  const file = resolve(layout.settings, 'worktree-location.json');
  const standard = layout.worktrees;
  let root = standard;
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')).root;
    if (typeof saved === 'string' && local(saved)) root = resolve(saved);
  } catch { /* Optional setting. Read access to Git is deferred until opening the page. */ }

  async function inspect(): Promise<WorktreeState> {
    const workspace = services.workspace();
    const state = { workspace, root, custom: root !== standard, rows: [] };
    if (!workspace) return { ...state, problem: 'noFolder' };
    const marker = lstatSync(resolve(workspace, '.git'), { throwIfNoEntry: false });
    if (!marker || !(marker.isDirectory() || marker.isFile())) return { ...state, problem: 'noRepository' };
    try {
      const rows = await list(workspace);
      return { ...state, rows };
    } catch (error) {
      return { ...state, problem: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'noGit' : 'unavailable' };
    }
  }
  listen(WorktreeChannel.Inspect, inspect);

  listen(WorktreeChannel.Root, async custom => {
    if (typeof custom !== 'boolean') throw new Error('Invalid root setting');
    const selected = !custom ? standard : testing ? resolve(layout.root, 'worktree tests') :
      (await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })).filePaths[0];
    if (!selected) return inspect();
    const next = custom ? realpathSync.native(selected) : standard;
    if (custom) checkDirectory(next);
    return withJsonFile(file, async save => {
      const state = await inspect();
      separate(next, state.rows);
      if (next !== root) {
        await save({ root: next });
        root = next;
      }
      return { ...state, root, custom: root !== standard };
    });
  });

  async function plan(request: WorktreeAction) {
    const { rows, workspace } = await inspect();
    if (!workspace || workspace !== request.workspace || !rows.length || !request.commit)
      throw new Error('Workspace changed');
    const common = await repository(workspace);
    if (request.type === 'switch') {
      const other = rows.find(row => row.path === request.path && !row.unavailable && row.commit === request.commit);
      if (!other || !relative(workspace, other.path) || await repository(other.path) !== common)
        throw new Error('Worktree changed');
      return { workspace, common, path: other.path, branch: other.branch };
    }
    if (request.type !== 'create' || !validTreeName(request.name) || request.root !== root ||
        rows.find(row => !relative(workspace, row.path))?.commit !== request.commit)
      throw new Error('Invalid worktree request');
    separate(root, rows);
    if (root !== standard || lstatSync(root, { throwIfNoEntry: false })) checkDirectory(root);
    const branch = 'worktree/' + request.name;
    const path = resolve(root, request.name);
    if (rows.some(row => row.branch === branch || !relative(row.path, path)) ||
        lstatSync(path, { throwIfNoEntry: false })) throw new Error('Target exists');
    return { workspace, common, path, branch };
  }

  listen(WorktreeChannel.Apply, input => services.reconfigure(async () => {
    if (!input || typeof input !== 'object') throw new Error('Invalid worktree request');
    const request = input as WorktreeAction;
    const { workspace, common, path, branch } = await plan(request);
    const create = request.type === 'create';
    if (!testing) {
      const zh = services.language() === 'zh';
      const action = create ? (zh ? '创建并切换' : 'Create and switch') : (zh ? '切换工作目录' : 'Switch folder');
      const detail = [
        workspace, '→ ' + path, [branch, request.commit].filter(Boolean).join(' · '),
        ...(create ? [zh ? '仅检出本地提交，不复制未提交的修改。Git 可能执行仓库设置的过滤器，请仅操作可信仓库。' :
          'Only the local commit is checked out. Uncommitted changes stay behind. Git may run configured filters. Use trusted repositories only.'] : []),
        zh ? '当前终端和侧聊将关闭。文件工具将使用新目录，对话按目录隔离。' :
          'The terminal and side chat will close. File tools will use the selected folder with its own chat history.',
      ].join('\n\n');
      const answer = await dialog.showMessageBox(win, { type: 'warning', message: action + (zh ? '？' : '?'), detail,
        buttons: [zh ? '取消' : 'Cancel', action], defaultId: 0, cancelId: 0 });
      if (answer.response !== 1 || win.isDestroyed()) return false;
      const checked = await plan(request);
      if (common !== checked.common || path !== checked.path || branch !== checked.branch) throw new Error('Worktree changed');
    }
    if (create) {
      if (root === standard && !lstatSync(root, { throwIfNoEntry: false })) mkdirSync(root);
      checkDirectory(root);
      try {
        await git(workspace, 'worktree', 'add', '--no-track', '-b', branch!, '--', path, request.commit);
      } catch {
        // Git may have created a branch or checkout already. Never retry, reset or remove either.
        throw new Error('Worktree creation did not complete');
      }
    }
    const checkedOut = (await list(path)).find(row => row.path === path && !row.unavailable);
    if (win.isDestroyed() || services.workspace() !== workspace || checkedOut?.commit !== request.commit ||
        checkedOut.branch !== branch || await repository(path) !== common)
      throw new Error('Worktree unavailable');
    return services.select(path);
  }));
}
