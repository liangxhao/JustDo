import type { FileHandle } from 'node:fs/promises';

import type { Agent } from '@deepseek-ai/dsh-agent';
import { HarnessError } from '@deepseek-ai/dsh-llm';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';

import { openLocalFile } from '../../node/attachments/local-file.js';
import type { LocalFileUpload } from '../../shared/protocol.js';

export const ATTACHMENT_READER = 'read_attachment';

const defaultReadBytes = 8 * 1024;
const maxReadBytes = 32 * 1024;
const maxSearchBytes = 64 * 1024 * 1024;
const searchChunkBytes = 64 * 1024;
const maxSearchTermBytes = 1024;
const continuationByte = (byte: number) => (byte & 0xc0) === 0x80;

async function findText(handle: FileHandle, query: Buffer, offset: number, size: number, signal: AbortSignal) {
  const limit = offset + Math.min(maxSearchBytes, size - offset);
  const buffer = Buffer.alloc(searchChunkBytes + query.length - 1);
  let position = offset;
  let carry = 0;
  while (position < limit) {
    signal.throwIfAborted();
    const { bytesRead } = await handle.read(buffer, carry, Math.min(searchChunkBytes, limit - position), position);
    if (!bytesRead) throw new Error('The file changed while reading');
    const window = buffer.subarray(0, carry + bytesRead);
    const match = window.indexOf(query);
    if (match >= 0) {
      const matchOffset = position - carry + match;
      const nextOffset = matchOffset + query.length;
      return { match_byte_offset: matchOffset, next_byte_offset: nextOffset, eof: nextOffset === size };
    }
    // Keep the suffix that could start a match spanning the next chunk.
    carry = Math.min(query.length - 1, window.length);
    window.copy(buffer, 0, window.length - carry);
    position += bytesRead;
  }
  return { match_byte_offset: null, next_byte_offset: position === size ? size : position - carry, eof: position === size };
}

async function readAttachment(file: LocalFileUpload, offset: number, length: number, query: Buffer | undefined,
  signal: AbortSignal) {
  signal.throwIfAborted();
  const handle = await openLocalFile(file);
  try {
    const { size } = await handle.stat();
    if (!Number.isSafeInteger(size) || offset > size)
      throw new ToolArgsError(['byte_offset must be within the selected file.']);
    const metadata = { name: file.name, size_bytes: size };
    if (query) return { ...metadata, ...await findText(handle, query, offset, size, signal) };

    // Read up to three extra bytes so a page may finish its last UTF-8 code point.
    const bytes = Buffer.alloc(Math.min(length + 3, size - offset));
    for (let position = 0; position < bytes.length;) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, position, bytes.length - position, offset + position);
      if (!bytesRead) throw new Error('The file changed while reading');
      position += bytesRead;
    }

    let start = 0;
    let end = Math.min(length, bytes.length);
    while (end < bytes.length && continuationByte(bytes[end])) end++;
    if (offset > 0) {
      while (start < end && start < 3 && continuationByte(bytes[start])) start++;
    }
    const selected = bytes.subarray(start, end);
    let data: string;
    try {
      if (selected.includes(0)) throw new Error('Binary file');
      data = new TextDecoder('utf-8', { fatal: true }).decode(selected);
    } catch {
      return { ...metadata, status: 'not_utf8_text' };
    }
    return { ...metadata, byte_offset: offset + start, next_byte_offset: offset + end, eof: offset + end === size, text: data };
  } finally {
    await handle.close();
  }
}

export function mountAttachmentReader(agent: Agent, lookup: (id: string) => LocalFileUpload | undefined): void {
  agent.ctx.tools.register(defineTool({
    name: ATTACHMENT_READER,
    description: 'Read a bounded UTF-8 passage from an original local file attached by the user. Use only its attachment_id. ' +
      'For long files, find_text locates a literal string and returns its byte offset. ' +
      'Use next_byte_offset to continue reading or searching. Binary files return metadata in read mode.',
    parameters: {
      attachment_id: { type: 'string', required: true, description: 'Attachment identifier in the user message.' },
      byte_offset: { type: 'number', description: 'Zero-based byte offset, default 0.' },
      byte_length: { type: 'number', description: 'Maximum requested bytes, from 1 to 32768.' },
      find_text: { type: 'string', description: 'Optional case-sensitive literal string to search for. Searches up to 64 MiB.' },
    },
    output: { schema: { type: 'string' }, render: (_args, text: string) => [{ type: 'text', text }] },
    async execute(args, exec) {
      if (Object.keys(args).some(key =>
        key !== 'attachment_id' && key !== 'byte_offset' && key !== 'byte_length' && key !== 'find_text'))
        throw new ToolArgsError(['Use the attachment_id and optional read or search options. Do not provide a path.']);
      const offset = args.byte_offset ?? 0;
      const length = args.byte_length ?? defaultReadBytes;
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > maxReadBytes)
        throw new ToolArgsError(['Use an integer byte_offset of 0 or greater and a byte_length from 1 to 32768.']);
      if (args.find_text !== undefined &&
          (!args.find_text || Buffer.byteLength(args.find_text) > maxSearchTermBytes || args.byte_length !== undefined))
        throw new ToolArgsError(['Use 1 to 1024 bytes of literal find_text. Omit byte_length when searching.']);
      const file = exec.agent === agent && lookup(args.attachment_id);
      if (!file) throw new HarnessError('The attachment is unavailable in this conversation.', 'ATTACHMENT_UNAVAILABLE');
      try {
        const query = args.find_text === undefined ? undefined : Buffer.from(args.find_text);
        return JSON.stringify(await readAttachment(file, offset, length, query, exec.signal));
      } catch (error) {
        exec.signal.throwIfAborted();
        if (error instanceof ToolArgsError) throw error;
        throw new HarnessError('The selected file is unavailable or has been replaced.', 'ATTACHMENT_UNAVAILABLE');
      }
    },
  }));
}
