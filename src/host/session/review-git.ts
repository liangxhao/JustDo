import { copyFileSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { HostSubprocess } from '../execution/workspace-shell.js';

const windows = process.platform === 'win32';
const nullDevice = windows ? 'NUL' : '/dev/null';
const discovery = ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-path', 'objects'];
const snapshotCommands = new Set(['add', 'write-tree', 'diff-tree', 'ls-tree', 'cat-file', 'ls-files', 'check-ignore']);
const noRepositoryEffects = ['--no-pager', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false'];

interface Repository {
  objects: string;
  index: string;
  exclude: string;
  sharedIndex?: string;
  format: 'sha1' | 'sha256';
}

function repositoryKey(path: string) {
  const absolute = resolve(path);
  return windows ? absolute.toLowerCase() : absolute;
}

function reviewEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.keys(process.env)
    .filter(key => key.toUpperCase().startsWith('GIT_')).map(key => [key, undefined]));
  return { ...env, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: nullDevice, GIT_CONFIG_COUNT: '0',
    GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' };
}

function initializePrivateGit(directory: string, repository: Repository) {
  if (mkdirSync(join(directory, 'refs'), { recursive: true })) {
    writeFileSync(join(directory, 'HEAD'), 'ref: refs/heads/snapshot\n', { flag: 'wx' });
    const format = repository.format === 'sha256' ? '1\n[extensions]\n\tobjectFormat = sha256' : '0';
    writeFileSync(join(directory, 'config'), '[core]\n\trepositoryFormatVersion = ' + format + '\n', { flag: 'wx' });
    if (lstatSync(repository.exclude, { throwIfNoEntry: false })?.isFile()) {
      mkdirSync(join(directory, 'info'));
      copyFileSync(repository.exclude, join(directory, 'info', 'exclude'));
    }
    if (repository.sharedIndex) copyFileSync(repository.sharedIndex, join(directory, basename(repository.sharedIndex)));
  }
}

/** Git composition used only by the official workspace changes recorder. */
export class WorkspaceReviewSubprocess extends HostSubprocess {
  private git?: string;
  private readonly repositories = new Map<string, Repository>();

  override async resolveExecutable(command: string, _env?: Readonly<Record<string, string>>, signal?: AbortSignal) {
    if (command !== 'git') throw new Error('The workspace recorder only resolves Git.');
    const path = (process.env.PATH ?? '').split(delimiter).map(entry => entry.trim().replace(/^"|"$/gu, '')).filter(isAbsolute);
    if (!path.length) throw new Error('Git is unavailable to the workspace recorder.');
    return this.git = await super.resolveExecutable(windows ? 'git.exe' : 'git', { PATH: path.join(delimiter) }, signal);
  }

  override spawn(spec: Parameters<HostSubprocess['spawn']>[0]) {
    const [executable, command, ...args] = spec.argv;
    const env = reviewEnvironment();
    // Harness uses this immutable system probe before selecting Git on macOS.
    if (process.platform === 'darwin' && executable === '/usr/bin/xcode-select' && command === '-p' && args.length === 0)
      return super.spawn({ ...spec, env });
    if (executable !== this.git || !snapshotCommands.has(command) && command !== discovery[0])
      throw new Error('Unsupported workspace snapshot command.');
    if (command === discovery[0]) {
      if (args.length !== discovery.length - 1 || args.some((arg, index) => arg !== discovery[index + 1]))
        throw new Error('Unsupported workspace discovery command.');
      const handle = super.spawn({ ...spec, env, argv: [executable, ...noRepositoryEffects, ...discovery,
        '--show-object-format', '--git-path', 'index', '--git-path', 'info/exclude', '--shared-index-path'] });
      void handle.done.then(outcome => {
        const output = handle.collected.stdout?.readFrom(0);
        if (outcome.exitCode !== 0 || !output || output.lossy) return;
        const [root, , objects, format, index, exclude, sharedIndex] = output.text.split(/\r?\n/u);
        if (!root || !objects || !index || !exclude || format !== 'sha1' && format !== 'sha256') return;
        this.repositories.set(repositoryKey(resolve(spec.cwd, root)), { format, objects: resolve(spec.cwd, objects),
          index: resolve(spec.cwd, index), exclude: resolve(spec.cwd, exclude),
          ...(sharedIndex && { sharedIndex: resolve(spec.cwd, sharedIndex) }) });
      }, () => {});
      return handle;
    }
    const repository = this.repositories.get(repositoryKey(spec.cwd));
    const objects = spec.env?.GIT_OBJECT_DIRECTORY;
    if (!repository || !objects || relative(repository.objects, spec.env?.GIT_ALTERNATE_OBJECT_DIRECTORIES ?? ''))
      throw new Error('Workspace snapshot repository is unavailable.');
    const directory = dirname(objects);
    initializePrivateGit(directory, repository);
    // Keep the actual index available only to the recorder's metadata reads. Every
    // Git write uses the temporary index supplied by workspace-changes.
    const index = spec.env?.GIT_INDEX_FILE ?? repository.index;
    if ((command === 'add' || command === 'write-tree') && (!spec.env?.GIT_INDEX_FILE || relative(directory, dirname(dirname(index)))))
      throw new Error('Workspace snapshot index is outside the private Git directory.');
    return super.spawn({ ...spec, argv: [executable, ...noRepositoryEffects, command, ...args], env: {
      ...env, GIT_DIR: directory, GIT_WORK_TREE: spec.cwd, GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(repository.objects), GIT_INDEX_FILE: index,
      GIT_LITERAL_PATHSPECS: spec.env?.GIT_LITERAL_PATHSPECS,
    } });
  }
}
