import { isNativeToolDispatcherName } from '@shared/plugins/nativeIds';

import type { ToolItem } from '../chat-transcript-state';
import { boundDiffViews, type EditDiffView, type FullDiffHunk } from './edit-tool-diff';
import { asToolRecord } from './tool-message-adapter';

export function fileToolIdentity(tool: ToolItem): { name: string; args: Record<string, unknown> } {
  const args = asToolRecord(tool.input) ?? {};
  const name = tool.name.toLowerCase();
  if (isNativeToolDispatcherName(name) && typeof args.id === 'string') {
    const target = args.id.replace(/^openclaw:core:/, '');
    if (['read', 'write', 'apply_patch'].includes(target))
      return { name: target, args: asToolRecord(args.args) ?? {} };
  }
  return { name, args };
}

export function fileToolCode(
  tool: ToolItem,
  result: boolean,
): { path: string; text: string } | null {
  const { name, args } = fileToolIdentity(tool);
  if (typeof args.path !== 'string') return null;
  if (!result && name === 'write' && typeof args.content === 'string')
    return { path: args.path, text: args.content };
  if (
    !result ||
    name !== 'read' ||
    tool.status !== 'completed' ||
    tool.error ||
    tool.output === undefined
  )
    return null;
  const read = tool.presentation?.fileRead;
  if (read && !['text', 'truncated'].includes(read.kind)) return null;
  return { path: args.path, text: tool.output };
}

export type PatchFile = {
  path: string;
  operation: 'Add' | 'Update' | 'Delete';
  moveTo?: string;
  diff: EditDiffView;
};

type UnboundedPatchFile = Omit<PatchFile, 'diff'> & { hunks: FullDiffHunk[] };
const patchFilesByTool = new WeakMap<ToolItem, { input: string; files: readonly PatchFile[] | null }>();

function readPatchUpdate(file: UnboundedPatchFile, lines: string[], start: number): number | null {
  let index = start;
  const move = /^\*\*\* Move to: (.+)$/.exec(lines[index]?.trim() ?? '');
  if (move) {
    file.moveTo = move[1];
    index++;
  }

  while (index < lines.length) {
    const line = lines[index];
    if (line.startsWith('***')) break;
    if (!line.trim()) {
      index++;
      continue;
    }
    const label = line === '@@' || line.startsWith('@@ ') ? line : undefined;
    if (label) index++;
    else if (file.hunks.length) return null;

    const hunk: FullDiffHunk = { lines: [], label, addedCount: 0, removedCount: 0 };
    while (index < lines.length) {
      const content = lines[index];
      if (content === '*** End of File') {
        hunk.endOfFile = true;
        index++;
        break;
      }
      const marker = content[0] ?? ' ';
      const kind = marker === '+' ? 'added' : marker === '-' ? 'removed' : marker === ' ' ? 'context' : null;
      if (!kind) break;
      hunk.lines.push({ kind, text: content.slice(1) });
      if (kind === 'added') hunk.addedCount++;
      if (kind === 'removed') hunk.removedCount++;
      index++;
    }
    if (!hunk.lines.length) return null;
    file.hunks.push(hunk);
  }
  return file.hunks.length ? index : null;
}

/** Project only the submitted patch lines. A delete header carries no file contents. */
function parsePatchFiles(input: string): PatchFile[] {
  let lines = input.trim().split(/\r?\n/);
  if (/^<<(['"]?)EOF\1$/.test(lines[0]) && lines[lines.length - 1]?.endsWith('EOF')) {
    lines = lines.slice(1, -1);
  }
  if (lines[0]?.trim() !== '*** Begin Patch' || lines[lines.length - 1]?.trim() !== '*** End Patch') return [];
  lines = lines.slice(1, -1);

  const files: UnboundedPatchFile[] = [];
  let index = 0;
  while (index < lines.length) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(lines[index++].trim());
    if (!header || files.length >= 100) return [];
    const file: UnboundedPatchFile = { operation: header[1] as PatchFile['operation'], path: header[2], hunks: [] };
    if (file.operation === 'Update') {
      const next = readPatchUpdate(file, lines, index);
      if (next === null) return [];
      index = next;
    } else if (file.operation === 'Add') {
      const hunk: FullDiffHunk = { lines: [], addedCount: 0, removedCount: 0 };
      while (lines[index]?.startsWith('+')) {
        hunk.lines.push({ kind: 'added', text: lines[index++].slice(1) });
      }
      hunk.addedCount = hunk.lines.length;
      if (hunk.addedCount) file.hunks.push(hunk);
    }
    files.push(file);
  }
  const views = boundDiffViews(files.map(file => file.hunks), hunk => hunk);
  return files.map(({ hunks: _hunks, ...file }, index) => ({ ...file, diff: views[index] }));
}

export function fileToolPatch(tool: ToolItem): readonly PatchFile[] | null {
  const { name, args } = fileToolIdentity(tool);
  const input = typeof tool.input === 'string' ? tool.input : args.input;
  if (name !== 'apply_patch' || typeof input !== 'string' || input.length > 120_000) return null;
  const cached = patchFilesByTool.get(tool);
  if (cached?.input === input) return cached.files;
  const parsed = parsePatchFiles(input);
  const files = parsed.length ? parsed : null;
  patchFilesByTool.set(tool, { input, files });
  return files;
}
