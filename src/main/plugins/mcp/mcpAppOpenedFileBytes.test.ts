import { EventEmitter,once } from 'node:events';
import { createServer, type RequestListener, type Server } from 'node:http';

import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MCP_APP_OPENED_FILE_CHUNK_BYTES } from '../../../shared/plugins/mcpApps';
import { McpAppOpenedFileBytes } from './mcpAppOpenedFileBytes';

const ticketPath = '/api/artifacts/download/7e603823-aafd-4d66-924e-3fa1e33d6caf/' + 'A'.repeat(43);
const servers = new Set<Server>();

async function setup(listener: RequestListener) {
  const http = vi.fn(listener);
  const server = createServer(http);
  servers.add(server);
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  const frame = {};
  const sender = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: () => false });
  const event = { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent;
  const isCurrent = vi.fn(() => true);
  const transport = new McpAppOpenedFileBytes(() => ({ port: address.port, isCurrent }));
  const request = (input: Record<string, unknown>) => transport.request(event, {
    gatewayUrl: `ws://127.0.0.1:${address.port}`,
    ticketPath,
    ...input,
  });
  return { http, sender, isCurrent, request };
}

afterEach(async () => {
  await Promise.all([...servers].map(server => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
  servers.clear();
});

describe('opened App file bytes', () => {
  it('reads original binary from the native ticket in bounded ranges beyond the MCP message budget', async () => {
    const chunk = MCP_APP_OPENED_FILE_CHUNK_BYTES;
    const source = Buffer.concat([Buffer.alloc(chunk, 0x12), Buffer.alloc(chunk, 0x45), Buffer.alloc(chunk, 0xff)]);
    const { http, request } = await setup((incoming, outgoing) => {
      const [start, end] = incoming.headers.range?.slice('bytes='.length).split('-').map(Number) ?? [];
      if (incoming.method === 'HEAD') {
        outgoing.writeHead(200, { 'Content-Length': source.length }).end();
      } else {
        outgoing.writeHead(206, {
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${source.length}`,
        }).end(source.subarray(start, end + 1));
      }
    });

    const { byteLength } = await request({ operation: 'stat' });
    expect(byteLength).toBe(source.length);
    for (const offset of [0, chunk, 2 * chunk]) {
      const result = await request({ operation: 'read', offset, length: chunk, byteLength });
      expect(result.byteLength).toBe(byteLength);
      expect(Buffer.compare(Buffer.from(result.bytes ?? []), source.subarray(offset, offset + chunk))).toBe(0);
    }
    expect(http.mock.calls.map(([incoming]) => [incoming.method, incoming.url, incoming.headers.authorization]))
      .toEqual(['HEAD', 'GET', 'GET', 'GET'].map(method => [method, ticketPath, undefined]));
  });

  it('keeps arbitrary destinations, ticket variants, and invalid read ranges away from the Gateway', async () => {
    const { http, request } = await setup((_incoming, outgoing) => outgoing.end());
    for (const input of [
      { operation: 'stat', gatewayUrl: 'ws://192.0.2.10:18789' },
      { operation: 'stat', ticketPath: `${ticketPath}?variant=thumbnail` },
      { operation: 'stat', ticketPath: '/__openclaw__/assistant-media' },
      { operation: 'read', offset: 0, length: MCP_APP_OPENED_FILE_CHUNK_BYTES + 1, byteLength: 20_000_000 },
      { operation: 'read', offset: 5, length: 2, byteLength: 6 },
    ]) await expect(request(input)).rejects.toThrow();
    expect(http).not.toHaveBeenCalled();
  });

  it('rejects a response for a different byte range and refuses to follow redirects', async () => {
    const { http, request } = await setup((incoming, outgoing) => {
      if (incoming.method === 'HEAD') {
        outgoing.writeHead(302, { Location: '/other' }).end();
      } else {
        outgoing.writeHead(206, { 'Content-Length': 3, 'Content-Range': 'bytes 1-3/4' }).end('def');
      }
    });
    await expect(request({ operation: 'stat' })).rejects.toThrow('App file is unavailable');
    await expect(request({ operation: 'read', offset: 0, length: 3, byteLength: 4 }))
      .rejects.toThrow('App file is unavailable');
    expect(http.mock.calls.map(([incoming]) => incoming.url)).toEqual([ticketPath, ticketPath]);
  });

  it('does not deliver a response when its Gateway generation or its document changes', async () => {
    let finish: (() => void) | undefined;
    const gotRequest = new EventEmitter();
    const { sender, isCurrent, request } = await setup((_incoming, outgoing) => {
      finish = () => outgoing.writeHead(200, { 'Content-Length': 0 }).end();
      gotRequest.emit('ready');
    });

    for (const invalidate of [() => isCurrent.mockReturnValue(false), () => sender.emit('did-navigate')]) {
      isCurrent.mockReturnValue(true);
      const pending = once(gotRequest, 'ready');
      const result = expect(request({ operation: 'stat' })).rejects.toThrow('App file is unavailable');
      await pending;
      invalidate();
      finish?.();
      await result;
    }
  });
});
