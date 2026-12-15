import type { AttachmentStore, PromptContentPart } from '@deepseek-ai/dsh-attachment';
import type { ContentBlock, ImageBlock } from '@deepseek-ai/dsh-llm';
import type { SessionEvent } from '@deepseek-ai/dsh-session';

import { browserToolName } from '../../../plugins/extensions/browser-control/browserToolContract.js';

import type { Attachment, Upload } from '../../shared/protocol.js';

// Chat Completions cannot resolve local DSH file handles. Each UTF-8 file
// therefore gets a separate, model-visible text block after the user's input.
const textHeader = '\n\nAttached UTF-8 file: ';

export function admit(store: AttachmentStore, text: string, uploads: Upload[]) {
  const parts: PromptContentPart[] = [{ type: 'text', text }];
  for (const { name, mediaType, data } of uploads) {
    if (mediaType === 'text/plain') parts.push({ type: 'text', text: textHeader + name + '\n' + data });
    else parts.push({ type: 'image', name, mediaType, data });
  }
  return store.admitPromptContent(parts);
}

function describe(block: ContentBlock): Attachment | undefined {
  if (block.type === 'image' && block.attachment.mediaType !== 'image/gif')
    return { name: block.attachment.name ?? 'image', mediaType: block.attachment.mediaType };
  if (block.type === 'text' && block.text.startsWith(textHeader)) {
    const end = block.text.indexOf('\n', textHeader.length);
    if (end > textHeader.length) return { name: block.text.slice(textHeader.length, end), mediaType: 'text/plain' };
  }
}

export function attachmentCount(content: readonly ContentBlock[]) {
  return content.slice(1).filter(describe).length;
}

export function userContent(content: readonly ContentBlock[]) {
  const attachments: Attachment[] = [];
  let text = '';
  content.forEach((block, index) => {
    const attachment = index > 0 && describe(block);
    if (attachment) attachments.push(attachment);
    else if (block.type === 'text') text += block.text;
  });
  return attachments.length ? { text, attachments } : { text };
}

export async function preview(store: AttachmentStore, content: readonly ContentBlock[], index: number): Promise<Upload> {
  const block = content.slice(1).filter(describe)[index];
  const file = block && describe(block);
  if (file && block.type === 'image') {
    return previewImage(store, block, file);
  }
  if (file && block.type === 'text') return { ...file, data: block.text.slice(textHeader.length + file.name.length + 1) };
  throw new Error('Missing attachment');
}

export async function previewImage(store: AttachmentStore, block: ImageBlock, file: Attachment): Promise<Upload> {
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
