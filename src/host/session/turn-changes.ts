import { isAbsolute, relative, resolve, sep } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session';
import * as WorkspaceChanges from '@deepseek-ai/dsh-workspace-changes';

import type { TurnChangedFile, TurnChangesResult } from '../../shared/cowork/turn-changes.js';
import { privateWorkspacePath } from '../execution/workspace-paths.js';
import { WorkspaceReviewSubprocess } from './review-git.js';

export async function mountWorkspaceReview(workspace: Context) {
  const recorder = workspace.isolate('subprocess');
  await recorder.plugin(WorkspaceReviewSubprocess);
  return (await recorder.plugin(WorkspaceChanges)).ctx.workspaceChanges;
}

function visibleFile(scope: string, cwd: string, file: WorkspaceChanges.WorkspaceChangedFile, index: number): TurnChangedFile | undefined {
  const name = relative(scope, resolve(cwd, file.path));
  if (!name || name === '..' || name.startsWith('..' + sep) || isAbsolute(name) || privateWorkspacePath(name)) return;
  return { index, path: name.split(sep).join('/'), added: file.added, deleted: file.deleted,
    binary: file.binary, oversized: file.oversized };
}

export async function reviewTurn(changes: WorkspaceChanges.WorkspaceChanges, scope: string, sessionId: SessionId,
  seq: number, index?: number): Promise<TurnChangesResult | undefined> {
  const summary = changes.summary(sessionId, seq);
  if (!summary) return;
  if (index !== undefined) {
    const file = summary.files[index];
    if (!file || !visibleFile(scope, summary.cwd, file, index)) return;
    const diff = await changes.diff(sessionId, seq, index, AbortSignal.timeout(15_000));
    if (!diff) return;
    if (diff.kind !== 'text') return { diff: { kind: diff.kind } };
    const { kind, before, after, coarse, hunks } = diff;
    return { diff: { kind, before, after, coarse, hunks } };
  }
  const files = summary.files.flatMap((file, ordinal) => visibleFile(scope, summary.cwd, file, ordinal) ?? []);
  if (files.length) return { summary: { turn: summary.turn, files } };
}
