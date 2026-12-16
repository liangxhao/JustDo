import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, type BigIntStats, constants, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

import { type BrowserWindow, dialog } from 'electron';

import { withJsonFile } from '../../storage/replace-file.js';
import type { DataPaths } from '../../storage/data-paths.js';
import { type Worktree, type WorktreeAction, WorktreeChannel, type WorktreeProblem, type WorktreeState } from '../../../shared/cowork/worktrees.js';

type Listen = (channel: string, handler: (input: unknown) => unknown) => void;
interface Services {
  workspace(): string | undefined;
}

export class WorktreeError extends Error {
  constructor(readonly problem: WorktreeProblem) { super(problem); }
}

export function worktreeProblem(error: unknown, fallback: WorktreeProblem = 'unavailable'): WorktreeProblem {
  return error instanceof WorktreeError ? error.problem : fallback;
}

const execute = promisify(execFile);
const commitId = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u;

let gitLocation: { searchPath: string; executable: string } | undefined;

function gitExecutable(searchPath: string) {
  if (gitLocation?.searchPath === searchPath) return gitLocation.executable;
  const filename = process.platform === 'win32' ? 'git.exe' : 'git';
  // Ignore the launch directory and relative PATH entries when locating Git.
  for (const entry of searchPath.split(delimiter)) {
    const directory = entry.trim().replace(/^"|"$/gu, '');
    if (!isAbsolute(directory)) continue;
    const executable = resolve(directory, filename);
    try {
      if (!statSync(executable).isFile()) continue;
      if (process.platform !== 'win32') accessSync(executable, constants.X_OK);
    } catch { continue; }
    gitLocation = { searchPath, executable };
    return executable;
  }
  throw new WorktreeError('noGit');
}

async function git(cwd: string, ...args: string[]) {
  const env: NodeJS.ProcessEnv = {
    GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_LFS_SKIP_SMUDGE: '1',
    GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1',
  };
  for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const executable = gitExecutable(env.PATH ?? '');
  try {
    const { stdout } = await execute(executable, [
      '--no-pager', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
      '-c', 'submodule.recurse=false', '-c', 'worktree.guessRemote=false',
      '-C', cwd, ...args,
    ], { env, encoding: 'utf8', windowsHide: true, maxBuffer: 2 ** 20, timeout: args[1] === 'add' ? 120000 : 12000 });
    return stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (gitLocation?.executable === executable) gitLocation = undefined;
      throw new WorktreeError('noGit');
    }
    throw error;
  }
}

function local(path: string) {
  return isAbsolute(path) && !/^[\\/]{2}|[\p{Cc}\p{Cf}]/u.test(path);
}

function checkDirectory(path: string) {
  if (!local(path)) throw new Error('Directory changed');
  const info = lstatSync(path, { bigint: true });
  if (!info.isDirectory() || relative(path, realpathSync.native(path))) throw new Error('Directory changed');
  return info;
}

function sameDirectory(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino;
}

function inside(parent: string, path: string) {
  const diff = relative(parent, path);
  return !isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + sep);
}

function separate(root: string, rows: Worktree[]) {
  if (rows.some(row => inside(row.path, root))) throw new WorktreeError('storage');
}

async function list(folder: string): Promise<Worktree[]> {
  checkDirectory(folder);
  const marker = lstatSync(resolve(folder, '.git'), { throwIfNoEntry: false });
  if (!marker || !(marker.isDirectory() || marker.isFile())) throw new WorktreeError('noRepository');
  const source = await git(folder, 'worktree', 'list', '--porcelain', '-z');
  const rows: Worktree[] = [];
  for (const block of source.split('\0\0')) {
    if (!block) continue;
    const fields = block.split('\0');
    const get = (name: string) => fields.find(field => field.startsWith(name + ' '))?.slice(name.length + 1);
    const raw = get('worktree');
    if (!raw || !local(raw)) throw new Error('Unsupported worktree path');
    const path = relative(folder, raw) ? resolve(raw) : folder;
    const branch = get('branch')?.replace(/^refs\/heads\//, '');
    const hash = get('HEAD') ?? '';
    const validHash = commitId.test(hash);
    let unavailable = fields.includes('bare') || !!get('prunable') || !validHash;
    if (!unavailable && path !== folder) {
      try { checkDirectory(path); } catch { unavailable = true; }
    }
    const commit = validHash && !/^0+$/.test(hash) ? hash : '';
    rows.push({ path, branch, commit, unavailable });
  }
  if (!rows.some(row => !relative(folder, row.path) && !row.unavailable)) throw new Error('Not a worktree root');
  return rows;
}

async function repository(folder: string, requireCommit = true) {
  const directory = checkDirectory(folder);
  const output = await git(folder, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir',
    ...(requireCommit ? ['--verify', 'HEAD^{commit}'] : []));
  const [top, common, commit] = output.trimEnd().split(/\r?\n/);
  if (!top || !common || !local(top) || !local(common) || relative(folder, top) || (requireCommit && !commitId.test(commit)) ||
      !sameDirectory(directory, checkDirectory(folder))) throw new Error('Repository changed');
  const commonPath = realpathSync.native(common);
  return { directory, commonPath, common: checkDirectory(commonPath), commit };
}

function sameRepository(a: Awaited<ReturnType<typeof repository>>, b: Awaited<ReturnType<typeof repository>>) {
  return !relative(a.commonPath, b.commonPath) && sameDirectory(a.common, b.common);
}

function actionFrom(input: unknown): WorktreeAction {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid worktree request');
  const { workspace, commit, type, root, path } = input as Record<string, unknown>;
  if (typeof workspace === 'string' && local(workspace) && typeof commit === 'string' && commitId.test(commit)) {
    if (type === 'create' && typeof root === 'string' && local(root)) return { type, workspace, commit, root };
    if (type === 'switch' && typeof path === 'string' && local(path)) return { type, workspace, commit, path };
  }
  throw new Error('Invalid worktree request');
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
    try {
      const rows = await list(workspace);
      const problem = rows.find(row => row.path === workspace)?.commit ? undefined : 'noCommit';
      return { ...state, rows, problem };
    } catch (error) {
      return { ...state, problem: worktreeProblem(error) };
    }
  }
  listen(WorktreeChannel.Inspect, inspect);

  listen(WorktreeChannel.Root, async custom => {
    if (typeof custom !== 'boolean') throw new Error('Invalid root setting');
    const selected = !custom ? standard : testing ? resolve(layout.root, 'worktree tests') :
      (await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })).filePaths[0];
    if (!selected) return inspect();
    try {
      const next = custom ? realpathSync.native(selected) : standard;
      if (custom) checkDirectory(next);
      return await withJsonFile(file, async save => {
        const state = await inspect();
        separate(next, state.rows);
        if (next !== root) {
          await save({ root: next });
          root = next;
        }
        return { ...state, root, custom: root !== standard };
      });
    } catch {
      throw new WorktreeError('storage');
    }
  });

  return async function materialize(input: unknown): Promise<{ path: string; verify(): Promise<void> }> {
    const request = actionFrom(input);
    const { workspace, commit } = request;
    const current = () => !win.isDestroyed() && services.workspace() === workspace &&
      (request.type !== 'create' || request.root === root);
    if (!current()) throw new WorktreeError('changed');
    const rows = await list(workspace);
    const creating = request.type === 'create';
    if (creating && !rows.find(row => row.path === workspace)?.commit) throw new WorktreeError('noCommit');
    const source = await repository(workspace, creating);
    if (!current()) throw new WorktreeError('changed');
    let path: string;
    let branch: string | undefined;
    let destinationRoot: BigIntStats | undefined;
    if (request.type === 'switch') {
      const target = rows.find(row => row.path === request.path && !row.unavailable && row.commit === commit);
      if (!target || !relative(workspace, target.path)) throw new WorktreeError('changed');
      path = target.path;
      branch = target.branch;
    } else {
      const selectedRoot = request.root;
      if (source.commit !== commit) throw new WorktreeError('changed');
      if (inside(source.commonPath, selectedRoot)) throw new WorktreeError('storage');
      separate(selectedRoot, rows);
      try {
        if (selectedRoot === standard && !lstatSync(selectedRoot, { throwIfNoEntry: false })) mkdirSync(selectedRoot);
        destinationRoot = checkDirectory(selectedRoot);
      } catch {
        throw new WorktreeError('storage');
      }
      const name = 'session-' + randomUUID();
      path = resolve(selectedRoot, name);
      branch = 'worktree/' + name;
      if (rows.some(row => row.branch === branch || !relative(row.path, path)) ||
          lstatSync(path, { throwIfNoEntry: false })) throw new Error('Target exists');
      try {
        await git(workspace, 'worktree', 'add', '--no-track', '-b', branch, '--', path, commit);
      } catch (error) {
        // Git may have created a branch or checkout already. Retain it for inspection.
        throw new WorktreeError(worktreeProblem(error, 'checkout'));
      }
    }
    const directory = checkDirectory(path);
    async function verify() {
      const checkedOut = (await list(path)).find(row => !relative(row.path, path) && !row.unavailable);
      const target = await repository(path);
      if (win.isDestroyed() || checkedOut?.commit !== commit || checkedOut.branch !== branch || target.commit !== commit ||
          !sameRepository(source, target) || !sameDirectory(directory, target.directory) ||
          !sameDirectory(directory, checkDirectory(path)) ||
          (request.type === 'create' && destinationRoot && !sameDirectory(destinationRoot, checkDirectory(request.root))))
        throw new WorktreeError('changed');
    }
    const latestSource = await repository(workspace, creating);
    if (!sameRepository(source, latestSource) || !sameDirectory(source.directory, latestSource.directory) ||
        (creating && latestSource.commit !== commit)) throw new WorktreeError('changed');
    await verify();
    if (!current()) throw new WorktreeError('changed');
    return { path, verify };
  };
}
