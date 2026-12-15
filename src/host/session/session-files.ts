import { lstat, realpath, rm } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';

import { replaceFile } from '../../node/storage/replacement.js';

export const sessionStorageRoot = resolve('sessions');
const validSessionId = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export async function ownedSubtaskIds(ctx: Context, parentId: string) {
  if (!validSessionId.test(parentId) || !ctx.get('subagents')) return [];
  const parent = await ctx.sessionPersistence.stat(SessionId(parentId));
  if (!parent || parent.header.id !== parentId || parent.header.origin === 'subagent') return [];

  // A child can have a durable header before the parent catalog entry is flushed.
  // Match native ownership so a fork or a catalog reference cannot claim a child.
  const stored = await ctx.sessionPersistence.list();
  return stored.flatMap(({ header }) =>
    header.origin === 'subagent' && header.parentSession === parentId && validSessionId.test(header.id) ? [header.id] : []);
}

export async function removeSessionFiles(ctx: Context, id: string) {
  if (!validSessionId.test(id))
    throw new Error('Invalid stored session identity');
  const profile = await realpath('.');
  const removalPath = resolve(profile, '.session-removal-' + id);
  const staged = await lstat(removalPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (staged) {
    if (!staged.isDirectory() || relative(removalPath, await realpath(removalPath)))
      throw new Error('Invalid session cleanup directory');
  } else {
    const artifact = await sessionArtifact(ctx, id, profile);
    if (!artifact) return;
    // Remove the directory from the Harness namespace in one operation. A
    // crash during recursive removal can then resume without a readable log.
    await replaceFile(dirname(artifact), removalPath);
  }
  await rm(removalPath, { recursive: true, force: true, maxRetries: 3 });
}

async function sessionArtifact(ctx: Context, id: string, profile: string) {
  const stored = await ctx.sessionPersistence.stat(SessionId(id));
  if (!stored) return;
  const location = stored.location;
  if (stored.header.id !== id || location?.kind !== 'jsonl' || !isAbsolute(location.path))
    throw new Error('Unrecognized session storage');

  // The configured JSONL backend stores generations under <project>/<session>/.
  // Use its resolved artifact and verify the exact directory before removing it.
  const name = relative(sessionStorageRoot, location.path);
  const parts = name.split(sep);
  if (isAbsolute(name) || parts.length !== 3 || parts[0] === '..' || parts[1] !== id)
    throw new Error('Session files are outside the expected directory');
  const root = await realpath(sessionStorageRoot);
  const artifact = await realpath(location.path);
  if (relative(resolve(profile, 'sessions'), root) || relative(resolve(root, name), artifact) ||
      !(await lstat(location.path)).isFile())
    throw new Error('Session files changed');
  return artifact;
}
