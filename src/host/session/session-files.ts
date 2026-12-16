import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

import { Context } from '@deepseek-ai/cordis';
import { applyGoalProjection, goalProjectionDefinition } from '@deepseek-ai/dsh-goal';
import { checkSessionLog, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session';
import type { SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence';
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';

import { replaceFile } from '../../node/storage/replacement.js';
import type { MessageHistoryAction } from '../../shared/protocol.js';
import { attachmentCount, attachmentReferences, type PreparedInput } from './attachments.js';
import { historyPoints } from './history-points.js';

export const sessionStorageRoot = resolve('sessions');
const validSessionId = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export async function prepareMessageRewind(ctx: Context, id: SessionId, action: Exclude<MessageHistoryAction, { type: 'fork' }>) {
  const profile = await realpath('.');
  const before = await ctx.sessionPersistence.stat(id);
  if (before?.formatStatus !== 'current') throw new Error('Conversation storage unavailable');
  const destination = await sessionArtifact(before, id, profile);

  await using reader = await ctx.sessionPersistence.open(id, 'read');
  const { events } = await reader.read();
  const point = historyPoints(events)?.edit;
  if (point?.messageId !== action.messageId)
    throw new Error('Only the last settled user message can be changed');
  const lastUser = point.input;
  let replacement: PreparedInput | undefined;
  if (action.type === 'edit') {
    const [first, ...files] = lastUser.data.content;
    const references = attachmentReferences(lastUser.data.source);
    if (first?.type !== 'text' || (!action.text.trim() && !attachmentCount(lastUser.data.content, references)))
      throw new Error('Invalid edited message');
    replacement = { content: [{ ...first, text: action.text.trim() }, ...files], references };
  }
  const prefix = events.slice(0, point.at === undefined ? 0 : point.at + 1);
  const title = events.findLast(event => event.type === 'session/title');
  const keepTitle = title && title.seq >= prefix.length && title.data.messageSeqs.every(seq => seq < prefix.length);
  const goal = prefix.reduce(applyGoalProjection, goalProjectionDefinition.init());
  if (goal.current || goal.failure) throw new Error('Rewind would restore an earlier goal');
  let inherited = reader.inheritedEventCount;
  if (reader.header.isSeeded && prefix.length <= inherited) {
    // A shortened branch still needs its native marker at the end of the inherited prefix.
    inherited = SessionLogOffset(prefix.length);
    prefix.push({ type: 'session/end-seed', seq: SessionSeq(prefix.length), time: lastUser.time, data: { inherited: true } });
    checkSessionLog(id, reader.header, prefix, inherited, 'snapshot');
  }
  if (keepTitle) prefix.push({ ...title, seq: SessionSeq(prefix.length) });

  const directory = await mkdtemp(resolve(profile, '.message-rewind-'));
  const discard = () => rm(directory, { recursive: true, force: true, maxRetries: 3 });
  try {
    // Stage a complete native artifact before taking the active writer offline.
    const staging = new Context();
    let staged: string;
    try {
      await staging.plugin(Jsonl, { root: directory, compression: 'none' });
      await using writer = await staging.sessionPersistence.create(reader.header, { inheritedEventCount: inherited });
      if (prefix.length) await writer.append(prefix);
      await writer.flush();
      const artifact = (await staging.sessionPersistence.stat(id))?.location;
      if (artifact?.kind !== 'jsonl') throw new Error('Could not stage conversation rewind');
      staged = artifact.path;
    } finally {
      await staging.fiber.dispose();
    }
    return {
      replacement, discard,
      async commit(current: () => boolean) {
        // Hold the native writer lease through the revision check and atomic swap.
        const owner = await ctx.sessionPersistence.open(id, 'write');
        let committed = false;
        try {
          const latest = await ctx.sessionPersistence.stat(id);
          if (latest?.revision !== before.revision || latest.location?.path !== destination)
            throw new Error('Conversation changed during rewind');
          await replaceFile(staged, destination, current);
          committed = true;
        } finally {
          await owner.close().catch(error => {
            if (!committed) throw error;
            console.warn('[SessionStore] Could not release the history writer');
          });
        }
      },
    };
  } catch (error) {
    await discard().catch(() => {});
    throw error;
  }
}

export async function ownedSubtaskIds(ctx: Context, parentId: string, protectedIds: ReadonlySet<string>) {
  if (!validSessionId.test(parentId) || !ctx.get('subagents')) return [];
  const parent = await ctx.sessionPersistence.stat(SessionId(parentId));
  if (!parent || parent.header.id !== parentId || parent.header.origin === 'subagent') return [];

  // Use durable direct-parent ownership even before the parent catalog is flushed.
  const children = new Map<string, string[]>();
  for (const { header } of await ctx.sessionPersistence.list()) {
    if (header.origin !== 'subagent' || !header.parentSession || !validSessionId.test(header.id) || protectedIds.has(header.id)) continue;
    const siblings = children.get(header.parentSession) ?? [];
    siblings.push(header.id);
    children.set(header.parentSession, siblings);
  }
  const ancestorsFirst = [parentId];
  const seen = new Set(ancestorsFirst);
  for (const id of ancestorsFirst) {
    for (const child of children.get(id) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      ancestorsFirst.push(child);
    }
  }
  return ancestorsFirst.slice(1).reverse();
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
    const stored = await ctx.sessionPersistence.stat(SessionId(id));
    if (!stored) return;
    const artifact = await sessionArtifact(stored, id, profile);
    // Remove the directory from the Harness namespace in one operation. A
    // crash during recursive removal can then resume without a readable log.
    await replaceFile(dirname(artifact), removalPath);
  }
  await rm(removalPath, { recursive: true, force: true, maxRetries: 3 });
}

async function sessionArtifact(stored: SessionPersistenceSnapshot, id: string, profile: string) {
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
  return location.path;
}
