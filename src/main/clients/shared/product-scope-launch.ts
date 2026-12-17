import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

import type { ModelScopeSelection } from '../../providers/profile.js';
import { withJsonFile } from '../../storage/replace-file.js';
import { productScopePattern } from './product-session-catalog.js';

type WorkspaceIdentity = [device: string, inode: string];
type ScopeDescriptor = { selection: ModelScopeSelection; workspace: WorkspaceIdentity | null; authorityConflict?: true };

function parseSelection(value: unknown): ModelScopeSelection | undefined {
  if (!value || typeof value !== 'object') return;
  const { kind, modelId, cwd, authorityHash } = value as Record<string, unknown>;
  if (cwd !== null && (typeof cwd !== 'string' || !isAbsolute(cwd) || cwd.includes('\0'))) return;
  if (kind === 'environment') return { kind, cwd };
  if (kind === 'model' && typeof modelId === 'string' && !!modelId && modelId.length <= 128 &&
      modelId.trim() === modelId && !/[\p{Cc}\p{Cf}]/u.test(modelId)) return { kind, modelId, cwd,
    ...(typeof authorityHash === 'string' && productScopePattern.test(authorityHash) && { authorityHash }) };
}

function parseDescriptor(value: unknown): ScopeDescriptor | undefined {
  if (!value || typeof value !== 'object') return;
  const { selection: rawSelection, workspace, authorityConflict } = value as Record<string, unknown>;
  const selection = parseSelection(rawSelection);
  if (!selection) return;
  const conflict = authorityConflict === true ? { authorityConflict: true as const } : {};
  if (selection.cwd === null) return workspace === null ? { selection, workspace, ...conflict } : undefined;
  if (Array.isArray(workspace) && workspace.length === 2 &&
      workspace.every((part: unknown) => typeof part === 'string' && /^-?\d{1,24}$/u.test(part)))
    return { selection, workspace: [workspace[0], workspace[1]], ...conflict };
}

async function workspaceAt(path: string | null): Promise<WorkspaceIdentity | null | undefined> {
  if (path === null) return null;
  try {
    const canonical = await realpath(path);
    if (relative(path, canonical)) return;
    const info = await lstat(canonical, { bigint: true });
    if (info.isDirectory() && info.ino !== 0n) return [String(info.dev), String(info.ino)];
  } catch { /* An unavailable workspace cannot be reauthorized implicitly. */ }
}

function sameWorkspace(original: WorkspaceIdentity | null, current: WorkspaceIdentity | null | undefined) {
  return original === null ? current === null : !!current && original[0] === current[0] && original[1] === current[1];
}

async function readDescriptor(file: string) {
  try {
    const info = await lstat(file);
    if (info.isFile() && info.size <= 256 * 1024) return parseDescriptor(JSON.parse(await readFile(file, 'utf8')));
  } catch { /* Missing or unreadable metadata leaves the profile available for read-only history. */ }
}

/**
 * Records the launch inputs omitted by a profile's opaque partition hash.
 * Main restores credentials from the current model catalog; this file carries
 * only the model locator, workspace identity and a hash of the launch's authority.
 */
export class ProductScopeLaunchStore {
  private readonly directory: string;

  constructor(settings: string) {
    this.directory = join(settings, 'scope-launches');
  }

  async remember(scope: string, selection: ModelScopeSelection, allowNewAuthority = true): Promise<boolean> {
    const current = parseSelection(selection);
    if (!productScopePattern.test(scope) || !current) return false;
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(this.directory)).isDirectory()) return false;
    const file = join(this.directory, scope + '.json');
    return withJsonFile(file, async save => {
      const workspace = await workspaceAt(current.cwd);
      if (workspace === undefined) return false;
      const previous = await readDescriptor(file);
      if (previous) {
        const original = previous.selection;
        if (original.cwd !== current.cwd || !sameWorkspace(previous.workspace, workspace)) return false;
        // A profile can keep the same partition when its role text or tools
        // change. Mixed histories cannot acquire a single fallback authority.
        if (!previous.authorityConflict && original.kind === 'model' && original.authorityHash &&
            (current.kind !== 'model' || current.authorityHash !== original.authorityHash))
          await save({ ...previous, authorityConflict: true } satisfies ScopeDescriptor);
        return original.kind === current.kind &&
          (original.kind !== 'model' || current.kind === 'model' && original.modelId === current.modelId);
      }
      const original = !allowNewAuthority && current.kind === 'model'
        ? { kind: current.kind, modelId: current.modelId, cwd: current.cwd } as const : current;
      await save({ selection: original, workspace } satisfies ScopeDescriptor);
      return true;
    });
  }

  async read(scope: string): Promise<ModelScopeSelection | undefined> {
    return (await this.readAuthority(scope))?.selection;
  }

  async readAuthority(scope: string): Promise<ScopeDescriptor | undefined> {
    if (!productScopePattern.test(scope) ||
        !await lstat(this.directory).then(info => info.isDirectory(), () => false)) return;
    const value = await readDescriptor(join(this.directory, scope + '.json'));
    if (!value || !sameWorkspace(value.workspace, await workspaceAt(value.selection.cwd))) return;
    const selection = value.selection;
    if (value.authorityConflict && selection.kind === 'model')
      return { ...value, selection: { kind: selection.kind, modelId: selection.modelId, cwd: selection.cwd } };
    return value;
  }
}
