import { get, type IncomingMessage } from 'node:http';

import type { IpcMainInvokeEvent, WebContents } from 'electron';

import {
  isMcpAppArtifactTicketPath,
  MCP_APP_OPENED_FILE_CHUNK_BYTES,
  mcpAppRecord,
} from '../../../shared/plugins/mcpApps';
import { isLocalMcpGatewayUrl, type LocalMcpGateway } from './localMcpGateway';

const REQUEST_TIMEOUT_MS = 30_000;
const unavailable = 'App file is unavailable';
const invalid = 'Invalid App file read';

function isByteLength(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function contentLength(response: IncomingMessage): number | undefined {
  const raw = response.headers['content-length'];
  if (raw === undefined || !/^(?:0|[1-9]\d*)$/u.test(raw)) return;
  const size = Number(raw);
  return isByteLength(size) ? size : undefined;
}

async function readExactBytes(response: IncomingMessage, length: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(length);
  let copied = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    if (chunk.length > length - copied) throw new Error(unavailable);
    bytes.set(chunk, copied);
    copied += chunk.length;
  }
  if (copied !== length) throw new Error(unavailable);
  return bytes;
}

/** Keep the native HTTP ticket inside the trusted renderer/Main path. */
export class McpAppOpenedFileBytes {
  private readonly documents = new WeakMap<WebContents, { abort: AbortController }>();

  constructor(private readonly getGateway?: () => LocalMcpGateway | null) {}

  private documentSignal(sender: WebContents): AbortSignal {
    const existing = this.documents.get(sender);
    if (existing) return existing.abort.signal;
    const document = { abort: new AbortController() };
    const invalidate = () => {
      document.abort.abort();
      document.abort = new AbortController();
    };
    sender.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) invalidate();
    });
    sender.on('did-navigate', invalidate);
    sender.on('render-process-gone', invalidate);
    sender.once('destroyed', () => document.abort.abort());
    this.documents.set(sender, document);
    return document.abort.signal;
  }

  async request(event: IpcMainInvokeEvent, raw: unknown): Promise<{
    byteLength: number;
    bytes?: Uint8Array;
  }> {
    const input = mcpAppRecord(raw);
    const ticketPath = input?.ticketPath;
    if (!input || !isMcpAppArtifactTicketPath(ticketPath)) throw new Error(invalid);
    const { operation, offset, length, byteLength } = input;
    let read: { range: string; length: number; byteLength: number } | undefined;
    if (operation === 'read') {
      if (!isByteLength(offset) || !isByteLength(length) || !isByteLength(byteLength) ||
          length < 1 || length > MCP_APP_OPENED_FILE_CHUNK_BYTES || offset > byteLength - length)
        throw new Error(invalid);
      read = { range: `${offset}-${offset + length - 1}`, length, byteLength };
    } else if (operation !== 'stat') {
      throw new Error(invalid);
    }

    const gateway = this.getGateway?.();
    if (!gateway || !isLocalMcpGatewayUrl(input.gatewayUrl, gateway.port) || event.sender.isDestroyed())
      throw new Error(unavailable);
    const signal = AbortSignal.any([
      this.documentSignal(event.sender), AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ]);
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (!gateway.isCurrent() || event.sender.isDestroyed() || !event.senderFrame ||
          event.senderFrame !== event.sender.mainFrame)
        throw new Error(unavailable);
    };
    try {
      assertCurrent();
      // Send the native grant directly to the local Gateway. Do not inherit a
      // global proxy, forward credentials, or follow a redirect with the ticket.
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        get({
          hostname: '127.0.0.1',
          port: gateway.port,
          path: ticketPath,
          method: operation === 'stat' ? 'HEAD' : 'GET',
          headers: read ? { Range: `bytes=${read.range}` } : undefined,
          agent: false,
          signal,
        }, resolve).once('error', reject);
      });
      const size = contentLength(response);
      if (operation === 'stat' && response.statusCode === 200 && size !== undefined) {
        response.resume();
        assertCurrent();
        return { byteLength: size };
      }
      if (!read || response.statusCode !== 206 || size !== read.length ||
          response.headers['content-range'] !== `bytes ${read.range}/${read.byteLength}`) {
        response.destroy();
        throw new Error(unavailable);
      }
      const bytes = await readExactBytes(response, size);
      assertCurrent();
      return { byteLength: read.byteLength, bytes };
    } catch {
      throw new Error(unavailable);
    }
  }
}
