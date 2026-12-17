import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { resolve } from 'node:path';

import { externalBridgeFile, externalBridgeMaxFrame, externalBridgeMaxPending, externalBridgeVersion,
  type ExternalBridgeDescriptor } from '../../node/external-access/bridge.js';
import { writeDocument } from '../storage/replace-file.js';
import type { AppServerConnection } from './appServer/protocol/appServerConnection.js';

export async function openAppServerPipe(directory: string,
  connect: (send: (message: unknown) => void) => AppServerConnection,
  onClientsChanged: (count: number, listenerCount: number) => void,
  listenWebSocket: (port: number) => Promise<{ url: string; headers: Record<string, string> }>) {
  const name = 'app-server-' + randomBytes(24).toString('hex');
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : resolve(directory, name);
  const token = randomBytes(32).toString('hex');
  const file = resolve(directory, externalBridgeFile);
  const descriptor: ExternalBridgeDescriptor = { version: externalBridgeVersion, address, token };
  const sockets = new Set<Socket>();
  const connections = new Set<AppServerConnection>();
  const drains = new Set<Promise<void>>();
  const listenerLeases = new Set<Socket>();
  const changed = () => onClientsChanged(connections.size + drains.size + listenerLeases.size, listenerLeases.size);
  let closing = false;

  const server = createServer({ allowHalfOpen: true }, (socket) => {
    if (closing || sockets.size >= 32) { socket.destroy(); return; }
    sockets.add(socket);
    let connection: AppServerConnection | undefined;
    let buffered = '';
    const authentication = setTimeout(() => socket.destroy(), 3000);
    let pendingFrames = 0;
    let pendingBytes = 0;
    socket.setEncoding('utf8');
    socket.on('error', () => socket.destroy());
    const retire = () => {
      clearTimeout(authentication);
      if (connection && connections.delete(connection)) {
        const done = connection.close().catch(() => {}).finally(() => {
          drains.delete(done);
          changed();
        });
        drains.add(done);
      }
      connection = undefined;
      if (listenerLeases.delete(socket)) changed();
    };
    socket.on('data', (data: string) => {
      buffered += data;
      let boundary: number;
      while ((boundary = buffered.indexOf('\n')) !== -1) {
        const frame = buffered.slice(0, boundary);
        buffered = buffered.slice(boundary + 1);
        if (listenerLeases.has(socket)) { socket.destroy(); return; }
        if (!connection) {
          const credential = /^([0-9a-f]{64})(?: listen:(\d{1,5}))?$/.exec(frame);
          if (!credential || !timingSafeEqual(Buffer.from(credential[1]!), Buffer.from(token))) { socket.destroy(); return; }
          clearTimeout(authentication);
          if (credential[2] !== undefined) {
            const port = Number(credential[2]);
            if (port > 65535 || buffered.length) { socket.destroy(); return; }
            listenerLeases.add(socket);
            changed();
            void listenWebSocket(port).then(
              config => {
                if (!socket.destroyed) socket.write(JSON.stringify({ ready: true, config }) + '\n');
                else changed();
              },
              () => { if (!socket.destroyed) socket.end('{"ready":false,"error":"WebSocket listener unavailable."}\n'); });
            return;
          }
          socket.write('{"ready":true}\n');
          connection = connect((message) => {
            const output = JSON.stringify(message) + '\n';
            if (socket.destroyed || Buffer.byteLength(output) > externalBridgeMaxFrame ||
                socket.writableLength + Buffer.byteLength(output) > externalBridgeMaxPending) {
              socket.destroy();
              throw new Error('App-server stdio output is unavailable.');
            }
            socket.write(output);
          });
          connections.add(connection);
          changed();
        } else {
          const bytes = Buffer.byteLength(frame);
          if (pendingFrames >= 64 || bytes > externalBridgeMaxFrame || pendingBytes + bytes > externalBridgeMaxFrame) {
            socket.destroy();
            return;
          }
          pendingFrames++;
          pendingBytes += bytes;
          void connection.receiveRaw(frame).catch(() => socket.destroy()).finally(() => {
            pendingFrames--;
            pendingBytes -= bytes;
          });
        }
      }
      if (buffered.length > (connection ? externalBridgeMaxFrame : token.length + 13))
        socket.destroy();
    });
    socket.once('end', () => { retire(); socket.end(); });
    socket.once('close', () => { sockets.delete(socket); retire(); });
  });

  async function close() {
    if (closing) return;
    closing = true;
    const stopped = new Promise<void>(done => server.close(() => done()));
    for (const peer of sockets) peer.destroy();
    await stopped;
    await Promise.allSettled([...drains]);
    try {
      const current = JSON.parse(await readFile(file, 'utf8')) as ExternalBridgeDescriptor;
      if (current.address === address && current.token === token) await rm(file, { force: true });
    } catch { /* The discovery record may not have been published. */ }
  }

  try {
    await new Promise<void>((done, fail) => {
      server.once('error', fail);
      server.listen(address, () => { server.off('error', fail); done(); });
    });
    await writeDocument(file, JSON.stringify(descriptor));
  } catch (error) {
    await close();
    throw error;
  }
  return { close };
}