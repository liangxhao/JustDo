import { AsyncLocalStorage } from 'node:async_hooks';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { FsError, type FsInfo, type FsTarget, type FsVersion } from '@deepseek-ai/dsh-fs';
import { parsePatch } from '@deepseek-ai/dsh-fs-patch';
import SandboxedFileSystem from '@deepseek-ai/dsh-fs-sandbox';
import { HarnessError } from '@deepseek-ai/dsh-llm';
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy';
import type { ShellExecutor, ShellExecSpec } from '@deepseek-ai/dsh-shell';
import * as ShellEnv from '@deepseek-ai/dsh-shell-env';
import { deadline } from '@deepseek-ai/dsh-timeout';
import * as FileTools from '@deepseek-ai/dsh-tool-fs';
import * as SearchTools from '@deepseek-ai/dsh-tool-fs-search';
import type { ToolDefinition, ToolDispatchExecution, ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools';
import WorkingDirectory from '@deepseek-ai/dsh-working-directory';

import { commandFingerprint } from './command-approval.js';
import { mountWorkspaceShell, workspaceCommandTool } from './workspace-shell.js';
import { privateWorkspacePath, workspaceSearch } from './workspace-paths.js';

const maxPreviewBytes = 64 * 1024;
const maxEditBytes = 2 * 1024 * 1024;
const write = 'write';
const edit = 'edit';
const patch = 'apply_patch';
const searchTools = ['glob', 'grep'];
const workspaceDirectory = new AsyncLocalStorage<{ directory: string | null; native: boolean }>();

export type ApproveWorkspace = (path: string, content: string, signal: AbortSignal,
  kind: 'create' | 'edit' | 'command' | 'patch', before?: string, replaceAll?: boolean, background?: boolean,
  fingerprint?: string) => Promise<boolean>;

// The official provider fences mutations. Resolve every file target inside the
// user-selected directory so reads and multi-file patches share that boundary.
class WorkspaceFileSystem extends SandboxedFileSystem {
  override async resolve(path: string, options?: Parameters<SandboxedFileSystem['resolve']>[1]) {
    const access = workspaceDirectory.getStore();
    const scoped = access?.directory;
    const root = scoped ?? this.config.cwd;
    if (access?.native) return super.resolve(path, { ...options, cwd: options?.cwd ?? root });
    const requested = resolve(options?.cwd ?? root, path);
    // Native tools such as Skill still validate their agent's private fallback directory.
    if (scoped === null && relative(root, requested))
      throw new HarnessError('Choose a working directory for this conversation.', 'WORKSPACE_REQUIRED');
    const target = await super.resolve(path, { ...options, cwd: options?.cwd ?? root });
    const physical = this.processPath(target);
    const fromRoot = relative(root, physical);
    if (fromRoot === '..' || fromRoot.startsWith('..' + sep) || isAbsolute(fromRoot)) {
      throw new HarnessError('Choose a path inside the working directory.', 'WORKSPACE_PATH_DENIED');
    }
    if (relative(requested, physical) || privateWorkspacePath(fromRoot)) {
      throw new HarnessError('Choose a visible workspace path without links or credential files.', 'WORKSPACE_PATH_DENIED');
    }
    return target;
  }
}

function limitEdit(info: FsInfo | undefined) {
  if (info?.type === 'file' && (info.size ?? 0) > maxEditBytes) {
    throw new HarnessError('File exceeds the workspace text editing limit.', 'WORKSPACE_EDIT_LIMIT');
  }
}

async function directoryIdentity(path: string) {
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory()) throw new HarnessError('Choose an existing workspace directory.', 'WORKSPACE_PATH_DENIED');
  return `${info.dev}:${info.ino}`;
}

type PatchTarget = { version: FsVersion } | { parent: string; identity: string };

async function patchParent(path: string, root: string): Promise<PatchTarget> {
  let parent = dirname(path);
  for (;;) {
    try {
      return { parent, identity: await directoryIdentity(parent) };
    } catch (error) {
      if (parent === root || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      parent = dirname(parent);
    }
  }
}

function previewText(value: unknown) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > maxPreviewBytes || value.includes('\0')) {
    throw new HarnessError('The action is too large to review as text.', 'WORKSPACE_PREVIEW_LIMIT');
  }
  return value;
}

export async function mountWorkspace(ctx: Context, folder: string, access: 'read' | 'edit' | 'command',
  sandbox: boolean, approve: ApproveWorkspace, jobs = false, commandTimeoutMs?: number, commandOutputBytes?: number,
  canOfferSessionApproval?: () => boolean, explicitOnly = false, nativePermissions = false) {
  const root = await realpath(folder);
  const canWrite = access !== 'read';
  const canCommand = access === 'command' && (nativePermissions || !sandbox || process.platform === 'win32');
  await ctx.plugin(SandboxPolicy, { mode: canWrite ? 'workspace-write' : 'read-only', workspaceRoot: root });
  const fs = (await ctx.plugin(WorkspaceFileSystem, { cwd: root, diffBasisMaxBytes: maxPreviewBytes })).ctx.fs;
  const directory = (await ctx.plugin(WorkingDirectory, { defaultDirectory: root })).ctx.workingDirectory;
  await ctx.plugin(FileTools, { write: canWrite, edit: canWrite, applyPatch: canWrite });
  await ctx.plugin(SearchTools, { sampleOverCapGlobResults: false });
  const commandAuthorizer = new AsyncLocalStorage<(spec: ShellExecSpec) => Promise<void>>();
  let processShellTool: ToolDefinition | undefined;
  let commandShell: ShellExecutor | undefined;
  if (nativePermissions || canCommand) {
    const shell = commandShell = await mountWorkspaceShell(ctx, root, nativePermissions || sandbox, commandTimeoutMs, commandOutputBytes);
    if (canOfferSessionApproval) {
      const original = shell.execute.bind(shell);
      shell.execute = async spec => {
        const authorize = commandAuthorizer.getStore();
        if (authorize) await authorize(spec);
        return original(spec);
      };
    }
  }
  if (canCommand) {
    await ctx.plugin(ShellEnv);
    const shellTool = workspaceCommandTool === 'pwsh'
      ? await import('@deepseek-ai/dsh-tool-pwsh') : await import('@deepseek-ai/dsh-tool-bash');
    await ctx.plugin(shellTool, { enableRunInBackground: jobs, promoteOnTimeout: false });
    processShellTool = ctx.tools.get(workspaceCommandTool);
  }

  const mutations: string[] = canWrite ? [write, edit, patch, ...(canCommand ? [workspaceCommandTool] : [])] : [];
  const names = new Set(['read', 'read_image', ...searchTools, ...mutations]);
  const activeRoot = () => workspaceDirectory.getStore()?.directory ?? root;
  const displayPath = (target: FsTarget) => relative(activeRoot(), fs.processPath(target)) || '.';
  const patchTargets = new AsyncLocalStorage<Map<string, PatchTarget>>();
  const key = (target: FsTarget) => process.platform === 'win32' ? target.targetKey.toUpperCase() : target.targetKey;
  function patchTarget(target: FsTarget) {
    const saved = patchTargets.getStore()?.get(key(target));
    if (!saved) throw new FsError('The patch target changed during approval.', 'FS_STALE_VERSION');
    return saved;
  }
  function patchSource(target: FsTarget) {
    const saved = patchTarget(target);
    if (!('version' in saved)) throw new FsError('The patch source was absent before approval.', 'FS_STALE_VERSION');
    return { version: saved.version };
  }
  async function decision(path: string, content: string, signal: AbortSignal,
    kind: Parameters<ApproveWorkspace>[3], before?: string, replaceAll?: boolean, background?: boolean, fingerprint?: string) {
    const allowed = await approve(path, content, signal, kind, before, replaceAll, background, fingerprint);
    signal.throwIfAborted();
    if (!allowed) throw new HarnessError('Action declined. Wait for a new user request.', 'WORKSPACE_APPROVAL_DECLINED');
  }

  ctx.on('fs/write-intent', async (target, actor, next) => {
    if (workspaceDirectory.getStore()?.native) return next();
    const exec = actor as ToolExecution | undefined;
    if (exec?.name === patch) {
      const saved = patchTarget(target);
      if ('version' in saved) return { kind: 'replaceIfVersion', version: saved.version };
      if (await directoryIdentity(saved.parent) !== saved.identity) {
        throw new FsError('The patch destination directory changed.', 'FS_STALE_VERSION');
      }
      return { kind: 'createIfAbsent' };
    }
    if (exec?.name !== write) return next();
    const content = previewText((exec.arguments as { content: string }).content);
    const info = await fs.stat(target, exec.signal);
    if (!info) {
      const parent = dirname(fs.processPath(target));
      const id = await directoryIdentity(parent);
      await decision(displayPath(target), content, exec.signal, 'create');
      if (await directoryIdentity(parent) !== id) throw new FsError('The destination directory changed.', 'FS_STALE_VERSION');
      return { kind: 'createIfAbsent' };
    }
    const bytes = await fs.readBytes(target, exec.signal, maxPreviewBytes);
    const before = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if ((await fs.stat(target, exec.signal))?.version !== info.version) {
      throw new HarnessError('The file changed before approval. Read it again.', 'FS_STALE_VERSION');
    }
    await decision(displayPath(target), content, exec.signal, 'edit', before);
    return { kind: 'replaceIfVersion', version: info.version };
  }, { global: true });
  ctx.on('fs/edit-intent', async (target, actor, next) => {
    if (workspaceDirectory.getStore()?.native) return next();
    const exec = actor as ToolExecution | undefined;
    if (exec?.name === patch) return patchSource(target);
    if (exec?.name !== edit) return next();
    const { old_string, new_string, replace_all } = exec.arguments as { old_string: string; new_string: string; replace_all?: boolean };
    const info = await fs.stat(target, exec.signal);
    if (info?.type !== 'file') throw new HarnessError('Choose an existing text file to edit.', 'FILE_NOT_FOUND');
    limitEdit(info);
    await decision(displayPath(target), previewText(new_string), exec.signal, 'edit', previewText(old_string), replace_all);
    return { version: info.version };
  }, { global: true });
  ctx.on('fs/delete-intent', async (target, actor, next) => !workspaceDirectory.getStore()?.native && (actor as ToolExecution | undefined)?.name === patch
    ? patchSource(target) : next(), { global: true });

  async function execute(exec: ToolDispatchExecution, next: () => Promise<ToolExecutionResult>) {
    if (workspaceDirectory.getStore()?.native) return next();
    const root = activeRoot();
    const args = exec.arguments as Record<string, unknown> | null;
    if (args?.sandbox_permissions !== undefined || args?.justification !== undefined) {
      throw new HarnessError('The desktop controls sandbox settings.', 'WORKSPACE_ESCALATION_DENIED');
    }
    const { signal, name } = exec;
    if (name === patch && typeof args?.input === 'string') {
      const input = previewText(args.input);
      const targets = new Map<string, PatchTarget>();
      for (const operation of parsePatch(input)) {
        const paths = operation.kind === 'update' && operation.moveTo !== undefined
          ? [operation.path, operation.moveTo] : [operation.path];
        for (const path of paths) {
          const target = await fs.resolve(path, { cwd: root, signal });
          if (targets.has(key(target))) throw new HarnessError('Group edits to each file in one patch operation.', 'WORKSPACE_PATCH_TARGET');
          const info = await fs.stat(target, signal);
          limitEdit(info);
          targets.set(key(target), info ? { version: info.version } : await patchParent(fs.processPath(target), root));
        }
      }
      await decision('.', input, signal, 'patch');
      return patchTargets.run(targets, next);
    } else if (name === workspaceCommandTool && typeof args?.command === 'string') {
      const workdir = typeof args.workdir === 'string' ? args.workdir : '.';
      const target = await fs.resolve(workdir, { cwd: root, signal });
      const path = fs.processPath(target);
      const id = await directoryIdentity(path);
      const content = previewText(args.command);
      const verifyDirectory = async () => {
        const after = await fs.resolve(workdir, { cwd: root, signal });
        if (after.targetKey !== target.targetKey || await directoryIdentity(fs.processPath(after)) !== id)
          throw new HarnessError('The working directory changed during approval.', 'WORKSPACE_PATH_CHANGED');
      };
      const background = args.run_in_background === true;
      // The persistent preset exposes the same tool name but sends commands
      // through a PTY. It must receive the one-shot decision before dispatch.
      const shell = commandShell;
      if (shell && processShellTool && exec.definition === processShellTool && !background && !sandbox && canOfferSessionApproval?.()) {
        let authorized = false;
        return commandAuthorizer.run(async spec => {
          if (authorized || spec.command !== content || relative(path, spec.workdir))
            throw new HarnessError('The command plan changed before approval.', 'WORKSPACE_APPROVAL_PLAN_CHANGED');
          authorized = true;
          const fingerprint = await commandFingerprint(shell, spec, root, id);
          await decision(displayPath(target), content, signal, 'command', undefined, undefined, undefined, fingerprint);
          await verifyDirectory();
          if (fingerprint && fingerprint !== await commandFingerprint(shell, spec, root, id))
            throw new HarnessError('The command plan changed during approval.', 'WORKSPACE_APPROVAL_PLAN_CHANGED');
        }, next);
      }
      await decision(displayPath(target), content, signal, 'command', undefined, undefined, background);
      await verifyDirectory();
    } else if (searchTools.includes(name)) {
      const path = typeof args?.path === 'string' ? args.path : undefined;
      const target = await fs.resolve(path ?? '.', { cwd: root, signal });
      using budget = deadline(signal, 15_000, 'WORKSPACE_SEARCH_TIMEOUT');
      exec.signal = budget.signal;
      try {
        return await workspaceSearch.run({ root, target: path === undefined ? undefined : fs.processPath(target) }, next);
      } finally {
        exec.signal = signal;
      }
    }
    return next();
  }

  function visibleDirectory(cwd?: string) {
    return cwd && !(explicitOnly && !relative(root, cwd)) ? cwd : undefined;
  }

  const current = (agent: Agent) => visibleDirectory(directory.get(agent.session));

  return {
    mutations, names, execute, current, visibleDirectory,
    run<T>(agent: Agent | undefined, callback: () => T, native = false): T {
      return workspaceDirectory.run({ directory: agent ? current(agent) ?? null : explicitOnly ? null : root, native }, callback);
    },
    async change(agent: Agent, requested: string, signal: AbortSignal) {
      const canonical = await realpath(requested);
      if (relative(requested, canonical) || (explicitOnly && !relative(root, canonical)))
        throw new HarnessError('The selected directory is unavailable.', 'WORKSPACE_PATH_CHANGED');
      return workspaceDirectory.run({ directory: canonical, native: false }, () => directory.set(agent, canonical, signal));
    },
  };
}
