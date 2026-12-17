import { randomUUID } from 'node:crypto';

import type { AttachmentStore } from '@deepseek-ai/dsh-attachment';
import { createUserMessage, type ContentBlock, type ImageBlock, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { SessionEvent } from '@deepseek-ai/dsh-session';

import { browserToolName } from '../../../plugins/extensions/browser-control/browserToolContract.js';

import { type Attachment, type InlineAttachment, LOCAL_FILE_ATTACHMENT, type LocalFileUpload, type Upload } from '../../shared/protocol.js';
import { ATTACHMENT_READER } from '../execution/attachment-reader.js';

// Byte-only UTF-8 attachments retain their independent user text block.
const textHeader = '\n\nAttached UTF-8 file: ';

export type AttachmentReference = { id: string; block: number; file: LocalFileUpload };
export type PreparedInput = { content: readonly ContentBlock[]; references?: readonly AttachmentReference[] };
const noReferences: readonly AttachmentReference[] = [];
const validId = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export function encodedTextAttachment(name: string, data = '') {
  return textHeader + name + '\n' + data;
}

export function messageWithAttachments({ content, references }: PreparedInput) {
  return createUserMessage({
    content,
    source: { kind: 'user', ...(references?.length ? { attachmentReferences: references } : {}) },
  });
}

export function attachmentReferences(source: UserMessage['source'], content?: readonly ContentBlock[]): readonly AttachmentReference[] {
  if (source.kind !== 'user' || !('attachmentReferences' in source) || !Array.isArray(source.attachmentReferences))
    return noReferences;
  return (source.attachmentReferences as AttachmentReference[]).filter(item => {
    if (!item || typeof item.id !== 'string' || !validId.test(item.id) || !Number.isSafeInteger(item.block) ||
        item.block < 1 || item.file?.mediaType !== LOCAL_FILE_ATTACHMENT ||
        typeof item.file.name !== 'string' || typeof item.file.path !== 'string' ||
        typeof item.file.identity?.device !== 'string' || typeof item.file.identity.inode !== 'string' ||
        typeof item.file.identity.birth !== 'string') return false;
    const block = content?.[item.block];
    return !content || (block?.type === 'text' && block.text === referenceText(item));
  });
}

function referenceText({ id, file }: AttachmentReference) {
  return 'Attached local file ' + JSON.stringify(file.name) + ' at ' + JSON.stringify(file.path) +
    '. Use ' + ATTACHMENT_READER + ' with attachment_id ' + JSON.stringify(id) + ' to read it on demand.';
}

export async function admit(store: AttachmentStore, text: string, uploads: Upload[]): Promise<PreparedInput> {
  const content: ContentBlock[] = [{ type: 'text', text }];
  const references: AttachmentReference[] = [];
  const { maxImagesPerMessage, maxMessageImageBytes, maxImageBytes, mediaTypes } = store.imageLimits;
  let images = 0;
  let imageBytes = 0;
  function addReference(file: LocalFileUpload) {
    const reference = { id: randomUUID(), block: content.length, file };
    references.push(reference);
    content.push({ type: 'text', text: referenceText(reference) });
  }
  for (const file of uploads) {
    if (file.mediaType === LOCAL_FILE_ATTACHMENT) {
      addReference(file);
    } else if (file.mediaType === 'text/plain') {
      content.push({ type: 'text', text: encodedTextAttachment(file.name, file.data) });
    } else {
      const size = Buffer.byteLength(file.data, 'base64');
      try {
        if (images >= maxImagesPerMessage || size > maxImageBytes || imageBytes + size > maxMessageImageBytes ||
            !mediaTypes.includes(file.mediaType)) {
          if (!file.fallback) throw new Error('Image exceeds inline limits');
          addReference(file.fallback);
          continue;
        }
        const [image] = await store.admitPromptContent([{ type: 'image', name: file.name, mediaType: file.mediaType, data: file.data }]);
        if (image.type !== 'image') throw new Error('Invalid stored image');
        content.push(image);
        images++;
        imageBytes += size;
      } catch (error) {
        if (!file.fallback) throw error;
        addReference(file.fallback);
      }
    }
  }
  return references.length ? { content, references } : { content };
}

function describe(block: ContentBlock): Omit<InlineAttachment, 'data'> | undefined {
  if (block.type === 'image')
    return { name: block.attachment.name ?? 'image', mediaType: block.attachment.mediaType };
  if (block.type === 'text' && block.text.startsWith(textHeader)) {
    const end = block.text.indexOf('\n', textHeader.length);
    if (end > textHeader.length) return { name: block.text.slice(textHeader.length, end), mediaType: 'text/plain' };
  }
}

function referenceAt(block: ContentBlock, index: number, references: ReadonlyMap<number, AttachmentReference>) {
  const item = references.get(index);
  if (item && block.type === 'text' && block.text === referenceText(item)) return item.file;
}

function attachedBlocks(content: readonly ContentBlock[], references: readonly AttachmentReference[]) {
  const byBlock = new Map(references.map(item => [item.block, item]));
  return content.flatMap((block, index) => {
    const file = (index > 0 || block.type === 'image') && (referenceAt(block, index, byBlock) ?? describe(block));
    return file ? [{ block, file }] : [];
  });
}

export function attachmentCount(content: readonly ContentBlock[], references = noReferences) {
  return attachedBlocks(content, references).length;
}

export function userContent(content: readonly ContentBlock[], references = noReferences, includeLocalFiles = true) {
  const attachments: Attachment[] = [];
  const byBlock = new Map(references.map(item => [item.block, item]));
  let text = '';
  content.forEach((block, index) => {
    const reference = index > 0 && referenceAt(block, index, byBlock);
    const attachment = (index > 0 || block.type === 'image') && describe(block);
    if (reference) {
      if (includeLocalFiles) attachments.push({ name: reference.name, mediaType: reference.mediaType, path: reference.path });
    }
    else if (attachment) attachments.push(attachment);
    else if (block.type === 'text') text += block.text;
  });
  return attachments.length ? { text, attachments } : { text };
}

type ImageReader = Pick<AttachmentStore, 'readImage'>;

export async function preview(store: ImageReader, content: readonly ContentBlock[], index: number,
  references = noReferences): Promise<{ preview: InlineAttachment } | { attachmentFile: LocalFileUpload }> {
  const entry = attachedBlocks(content, references)[index];
  if (!entry) throw new Error('Missing attachment');
  const { block, file } = entry;
  if (file.mediaType === LOCAL_FILE_ATTACHMENT) return { attachmentFile: file };
  if (block.type === 'image') return { preview: await previewImage(store, block, file) };
  if (block.type === 'text') return { preview: { ...file, data: block.text.slice(textHeader.length + file.name.length + 1) } };
  throw new Error('Missing attachment');
}

export async function previewImage(store: ImageReader, block: ImageBlock, file: Omit<InlineAttachment, 'data'>): Promise<InlineAttachment> {
  const image = await store.readImage(block.attachment);
  return { ...file, data: Buffer.from(image.data).toString('base64') };
}

export function browserScreenshot(result: SessionEvent<'tool/result'>, call: SessionEvent<'tool/call'> | undefined) {
  const message = result.data.message;
  if (!call || call.data.name !== browserToolName || call.data.callId !== message.toolCallId || message.isError ||
      !result.sourceEventSeqs?.includes(call.seq) || call.data.arguments.length > 4000) return;
  try {
    const input = JSON.parse(call.data.arguments) as { action?: unknown; deliver?: unknown } | null;
    if (input?.action !== 'screenshot' || input.deliver !== true) return;
  } catch { return; }
  const block = message.content.find(block => block.type === 'image');
  const file = block && describe(block);
  if (block && file) return { block, file };
}

export async function previewMessageAttachment(store: ImageReader, events: readonly SessionEvent[], messageId: string | number, index: number,
  external = false) {
  if (typeof messageId === 'number') {
    const result = events.find(row => row.type === 'tool/result' && row.seq === messageId);
    if (result?.type !== 'tool/result' || index !== 0) return;
    const call = events.find(row => row.type === 'tool/call' && result.sourceEventSeqs?.includes(row.seq));
    const screenshot = browserScreenshot(result, call?.type === 'tool/call' ? call : undefined);
    return screenshot && { preview: await previewImage(store, screenshot.block, screenshot.file) };
  }
  const event = events.find(row => row.type === 'user/message' && row.data.id === messageId);
  if (event?.type === 'user/message') {
    const references = attachmentReferences(event.data.source, event.data.content);
    return preview(store, event.data.content, index, external ? noReferences : references);
  }
}

export async function previewExternalAttachment(store: ImageReader, events: readonly SessionEvent[], messageId: string | number, index: number) {
  const result = await previewMessageAttachment(store, events, messageId, index, true);
  return result && 'preview' in result ? result.preview : undefined;
}
