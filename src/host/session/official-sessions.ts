import { lstat, realpath } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import { json } from 'node:stream/consumers';

import { Context } from '@deepseek-ai/cordis';
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment';
import { LocalAttachmentStore } from '@deepseek-ai/dsh-attachment-local';
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session';
import { SessionPersistenceNotFoundError, type SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence';
import { JsonlSessionPersistence } from '@deepseek-ai/dsh-session-persistence-jsonl';

import type {
  NativeSessionCursor, NativeSessionEncoding, NativeSessionPage, NativeSessionQuery, NativeSessionSnapshot, NativeSessionThread,
} from '../../shared/native-session-reader.js';
import { type InlineAttachment, Status, type SessionView } from '../../shared/protocol.js';
import { attachmentCount, encodedTextAttachment, previewExternalAttachment } from './attachments.js';
import { MessageProjection } from './projection.js';
import { ChromeActivityProjection } from '../chrome/chrome-activity.js';

const nativeId = /^[\p{L}\p{N}_-][\p{L}\p{N}._-]{0,191}$/u;
const imagePreviewLimit = 8 * 1024 * 1024;
const textPreviewLimit = 256 * 1024;
const textExtensions = new Set(['.txt', '.md', '.markdown', '.log', '.json', '.jsonl', '.csv', '.tsv', '.yaml', '.yml', '.xml']);

function within(root: string, name: string) {
  const path = relative(root, name);
  return path !== '' && !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

function notFound(error: unknown) {
  return error instanceof SessionPersistenceNotFoundError ||
    error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isNativeId(id: unknown): id is string {
  return typeof id === 'string' && nativeId.test(id) && !id.endsWith('.');
}

function isCursor(value: unknown): value is NativeSessionCursor {
  if (!value || typeof value !== 'object') return false;
  const { modifiedAt, id } = value as Record<string, unknown>;
  return typeof modifiedAt === 'number' && Number.isFinite(modifiedAt) && isNativeId(id);
}

function isAllowedQuery(value: unknown): value is NativeSessionQuery {
  if (!value || typeof value !== 'object') return false;
  const query = value as Record<string, unknown>;
  if (typeof query.home !== 'string' || !isAbsolute(query.home) || query.home.includes('\0') ||
      (query.encoding !== 'auto' && query.encoding !== 'zstd' && query.encoding !== 'none')) return false;
  if (query.kind === 'catalog') return typeof query.limit === 'number' && Number.isSafeInteger(query.limit) &&
    query.limit >= 1 && query.limit <= 80 && (query.cursor === undefined || isCursor(query.cursor));
  if (!isNativeId(query.id)) return false;
  return query.kind === 'read' || query.kind === 'preview' &&
    ((typeof query.messageId === 'string' && query.messageId.length > 0 && query.messageId.length <= 256) ||
      typeof query.messageId === 'number' && Number.isSafeInteger(query.messageId) && query.messageId >= 0) &&
    typeof query.index === 'number' && Number.isSafeInteger(query.index) && query.index >= 0;
}

function textFile(ref: FileAttachmentRef) {
  return ref.bytes <= textPreviewLimit && textExtensions.has(extname(ref.name).toLowerCase());
}

function project(history: readonly SessionEvent[], id: string, chromeActivity?: ChromeActivityProjection): SessionView['messages'] {
  const projection = new MessageProjection(id, '', [], [], undefined, chromeActivity, false);
  for (const event of history) {
    if (event.type !== 'user/message' || !event.data.content.some(block => block.type === 'file')) {
      projection.append(event);
      continue;
    }
    const content = event.data.content.map(block => block.type !== 'file' ? block : {
      type: 'text' as const,
      text: textFile(block.attachment) ? encodedTextAttachment(block.attachment.name) : '\n' + block.attachment.name,
    });
    if (event.data.content[0]?.type === 'file' && textFile(event.data.content[0].attachment)) {
      // The first text block is normally the original prompt, even when empty.
      content.unshift({ type: 'text', text: '' });
    }
    projection.append({ ...event, data: { ...event.data, content } });
  }
  return projection.finish();
}

function thread(snapshot: NativeArtifact, events: readonly SessionEvent[]): NativeSessionThread {
  const { id, createdAt, cwd } = snapshot.source.header;
  const titleEvent = events.findLast(event => event.type === 'session/title');
  const input = events.find(event => event.type === 'user/message' && event.data.source.kind === 'user');
  const firstText = input?.type === 'user/message' && input.data.content.find(block => block.type === 'text');
  const title = titleEvent?.data.title ?? (firstText && firstText.type === 'text' ? firstText.text : '');
  const workspace = events.findLast(event => event.type === 'workspace-root/change' && !event.data.host);
  const response = events.findLast(event => event.type === 'assistant/message');
  return {
    id, title: title.trim().replace(/\s+/gu, ' ').slice(0, 120) || id,
    createdAt, updatedAt: Math.max(createdAt, snapshot.cursor.modifiedAt, events.at(-1)?.time ?? 0),
    cwd: workspace?.type === 'workspace-root/change' ? workspace.data.cwd : cwd,
    model: response?.type === 'assistant/message' ? response.data.message.source.model : undefined,
    hasMessages: Boolean(input || response),
  };
}

type NativeArtifact = { source: SessionPersistenceSnapshot; cursor: NativeSessionCursor };

function compareArtifacts(a: NativeSessionCursor, b: NativeSessionCursor) {
  return b.modifiedAt - a.modifiedAt || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
}

async function asset(root: string, path: string) {
  if (!within(root, path) || !within(root, await realpath(path))) throw new Error('Session file escapes its profile.');
  const metadata = await lstat(path);
  if (!metadata.isFile()) throw new Error('Session file is unavailable.');
  return metadata;
}

async function artifact(root: string, source: SessionPersistenceSnapshot): Promise<NativeArtifact | undefined> {
  const file = source.location?.path;
  const { id, origin } = source.header;
  if (origin === 'side' || origin === 'subagent' || !file || !isNativeId(id)) return;
  try {
    const metadata = await asset(root, file);
    return { source, cursor: { id, modifiedAt: metadata.mtimeMs } };
  } catch (error) {
    if (!notFound(error)) throw error;
  }
}

async function read(storage: JsonlSessionPersistence, id: SessionId) {
  await using handle = await storage.open(id, 'read');
  return (await handle.read()).events;
}

async function catalog(storage: JsonlSessionPersistence, root: string, request: Extract<NativeSessionQuery, { kind: 'catalog' }>): Promise<NativeSessionPage> {
  const rows: NativeArtifact[] = [];
  const sources = await storage.list();
  // Read file metadata for ordering; the SDK opens only the requested page of
  // event streams below. As a writer updates a row it moves ahead of the cursor.
  for (let start = 0; start < sources.length; start += 24) {
    const group = await Promise.all(sources.slice(start, start + 24).map(row => artifact(root, row)));
    for (const row of group) {
      if (row && (!request.cursor || compareArtifacts(row.cursor, request.cursor) > 0)) rows.push(row);
    }
  }
  rows.sort((a, b) => compareArtifacts(a.cursor, b.cursor));
  const page = rows.slice(0, request.limit);
  const threads: NativeSessionThread[] = [];
  for (const snapshot of page) {
    try {
      threads.push(thread(snapshot, await read(storage, snapshot.source.header.id)));
    } catch (error) {
      if (!notFound(error)) throw error;
    }
  }
  return { threads, next: rows.length > page.length ? page.at(-1)?.cursor : undefined };
}

function textReferences(events: readonly SessionEvent[], messageId: string) {
  const message = events.find(event => event.type === 'user/message' && event.data.id === messageId);
  return message?.type === 'user/message' ? message.data.content : [];
}

async function preview(ctx: Context, home: string, events: readonly SessionEvent[], messageId: string | number, index: number): Promise<InlineAttachment | undefined> {
  const store = new LocalAttachmentStore(ctx, { dshHome: home });
  const images = {
    readImage: async (ref: Parameters<typeof store.readImage>[0]) => {
      if (ref.bytes > imagePreviewLimit ||
          (await asset(home, store.imageHostPath(ref))).size !== ref.bytes) throw new Error('Image unavailable.');
      return store.readImage(ref);
    },
  };
  if (typeof messageId === 'number') return previewExternalAttachment(images, events, messageId, index);
  const content = textReferences(events, messageId);
  // Interleave native references with the already supported image/text blocks
  // so the preview index always names the attachment shown in that row.
  let portable = 0;
  let slot = 0;
  for (const [ordinal, block] of content.entries()) {
    if (block.type === 'file' && textFile(block.attachment)) {
      if (slot++ !== index) continue;
      const ref = block.attachment;
      if ((await asset(home, store.fileHostPath(ref))).size !== ref.bytes) return;
      const bytes: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of store.readFileStream(ref)) {
        size += chunk.length;
        if (size > textPreviewLimit) return;
        bytes.push(chunk);
      }
      const data = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(bytes));
      return data.includes('\0') ? undefined : { mediaType: 'text/plain', name: ref.name, data };
    }
    if (!attachmentCount(ordinal === 0 ? [block] : [{ type: 'text', text: '' }, block])) continue;
    if (slot++ === index) return previewExternalAttachment(images, events, messageId, portable);
    portable++;
  }
}

async function readProfile(home: string, root: string, request: NativeSessionQuery, compression: Exclude<NativeSessionEncoding, 'auto'>) {
  const ctx = new Context();
  const storage = new JsonlSessionPersistence(ctx, { root, compression });
  if (request.kind === 'catalog') return catalog(storage, root, request);
  const id = SessionId(request.id);
  try {
    const source = await storage.stat(id);
    const snapshot = source && await artifact(root, source);
    if (!snapshot) return;
    const events = await read(storage, id);
    if (request.kind === 'preview') {
      const visible = project(events, id);
      if (!visible.some(row => typeof request.messageId === 'number'
        ? row.browserScreenshot?.seq === request.messageId : row.id === request.messageId && row.role === 'user')) return;
      return await preview(ctx, home, events, request.messageId, request.index);
    }
    const activity = request.chromeView ? new ChromeActivityProjection() : undefined;
    const record = thread(snapshot, events);
    const internalDirectory = request.encoding === 'none' && !snapshot.source.header.cwd && record.cwd &&
      relative(home, record.cwd) === 'empty-workspace';
    return { thread: internalDirectory ? { ...record, cwd: undefined } : record, view: {
      sessionId: id, status: Status.Ready, messages: project(events, id, activity), chromeActivity: activity?.snapshot(false),
    } } satisfies NativeSessionSnapshot;
  } catch (error) {
    if (!notFound(error)) throw error;
  }
}

async function query(request: NativeSessionQuery) {
  const home = await realpath(request.home);
  const root = join(home, 'sessions');
  try {
    // Reject a redirected storage root before handing it to the native reader.
    if (!(await lstat(root)).isDirectory()) throw new Error('Profile storage is unavailable.');
  } catch (error) {
    if (notFound(error)) return request.kind === 'catalog' ? { threads: [] } : undefined;
    throw error;
  }
  if (request.encoding !== 'auto') return readProfile(home, root, request, request.encoding);
  try {
    return await readProfile(home, root, request, 'zstd');
  } catch (error) {
    // The pinned backend signals an opposite encoding with a plain Error.
    // Only that diagnostic selects a different decoder.
    if (!(error instanceof Error) || !error.message.endsWith(
      ' uses .jsonl, but this backend is configured for compression "zstd"; use a separate root or select the matching compression mode'))
      throw error;
    return readProfile(home, root, request, 'none');
  }
}

try {
  const request: unknown = await json(process.stdin);
  if (!isAllowedQuery(request)) throw new Error('Invalid native session query.');
  process.stdout.write(JSON.stringify({ result: await query(request) }) + '\n');
} catch {
  // Only a success envelope reaches stdout. Do not print persistence errors
  // because their details may include paths or the contents of a native event.
  process.exitCode = 1;
}
