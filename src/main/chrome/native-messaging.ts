import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

import { writeDocument } from '../storage/replace-file.js';

const exec = promisify(execFile);
const names = { production: 'com.browser_control.harness', development: 'com.browser_control.harness_dev' } as const;
const manifestSchemaVersion = 2;
const nativeHostProtocolVersion = 2;
const appServerProtocolVersion = 4;
const discoveryLimit = 4096;
const registryRoot = 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\';

export function chromeNativeMessaging(options: {
  directory: string;
  executable: string;
  origin: string;
  packaged: boolean;
  permitted: boolean;
  issuePairing(): Promise<{ endpoint: string; code: string }>;
  discoverAppServer?(): string | undefined;
}) {
  const supported = process.platform === 'win32' && options.permitted;
  const name = options.packaged ? names.production : names.development;
  const registryKey = registryRoot + name;
  const directory = resolve(options.directory, name);
  const host = resolve(directory, 'BrowserControlHost.exe');
  const manifest = resolve(directory, 'host.json');
  const discovery = resolve(directory, 'rendezvous.txt');
  const peers = new Set<Socket>();
  let server: ReturnType<typeof createServer> | undefined;
  let registering: Promise<void> | undefined;

  async function respond(line: string) {
    if (line === 'pair') {
      try {
        const { endpoint, code } = await options.issuePairing();
        return { pairing: endpoint + '/' + code };
      } catch {
        return { error: 'unavailable' };
      }
    }
    let value: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
    try { value = JSON.parse(line); } catch { return { error: 'unavailable' }; }
    if (!value || value.jsonrpc !== '2.0' || (typeof value.id !== 'string' && typeof value.id !== 'number'))
      return { error: 'unavailable' };
    const { id, method, params } = value;
    const reply = { jsonrpc: '2.0', id };
    const failure = (code: number, reason: string) => ({ ...reply, error: { code, message: reason, data: { code: reason } } });
    if (method !== 'codexRuntime/hello' && method !== 'codexRuntime/ensure') return failure(-32601, 'METHOD_NOT_FOUND');
    if (!params || typeof params !== 'object' || !('constraints' in params) ||
        !params.constraints || typeof params.constraints !== 'object') return failure(-32602, 'INVALID_PARAMS');
    const constraints = params.constraints as Record<string, unknown>;
    if (constraints.nativeHostName !== name || constraints.manifestSchemaVersion !== manifestSchemaVersion ||
        constraints.requiredNativeHostProtocolVersion !== nativeHostProtocolVersion ||
        constraints.requiredAppServerProtocolVersion !== appServerProtocolVersion)
      return failure(-32602, 'UNSUPPORTED_PROTOCOL');
    if (method === 'codexRuntime/hello') return { ...reply, result: {
      manifestSchemaVersion, nativeHostProtocolVersion, supportedProtocolVersions: [appServerProtocolVersion],
    } };
    const localAppServerUrl = options.discoverAppServer?.();
    return localAppServerUrl ? { ...reply, result: { localAppServerUrl, runtimeConfig: { protocolVersion: appServerProtocolVersion } } }
      : failure(-32603, 'APP_NOT_RUNNING');
  }

  async function enable() {
    if (!supported) throw new Error('Automatic Chrome pairing is unavailable on this build.');
    if (registering) return registering;
    if (server) return;
    registering = (async () => {
      const pipeName = 'browser-control-' + randomBytes(32).toString('hex');
      const pipePath = '\\\\.\\pipe\\' + pipeName;
      const listener = createServer({ allowHalfOpen: true }, socket => {
        if (peers.size >= 4) { socket.destroy(); return; }
        peers.add(socket);
        socket.setTimeout(5000, () => socket.destroy());
        socket.once('error', () => socket.destroy());
        socket.once('close', () => peers.delete(socket));
        let request = Buffer.alloc(0);
        const read = (chunk: Buffer) => {
          if (request.length + chunk.length > discoveryLimit) { socket.destroy(); return; }
          request = Buffer.concat([request, chunk]);
          const boundary = request.indexOf(10);
          if (boundary === -1) return;
          socket.off('data', read);
          if (boundary !== request.length - 1) { socket.destroy(); return; }
          void respond(request.subarray(0, boundary).toString('utf8')).then(
            reply => socket.end(JSON.stringify(reply) + '\n'),
            () => socket.end('{"error":"unavailable"}\n'),
          );
        };
        socket.on('data', read);
      });
      await new Promise<void>((ok, fail) => {
        listener.once('error', fail);
        listener.listen(pipePath, () => { listener.off('error', fail); ok(); });
      });
      server = listener;
      try {
        await mkdir(directory, { recursive: true });
        await cp(options.executable, host);
        await writeDocument(manifest, JSON.stringify({
          name, description: 'Browser Control', path: host, type: 'stdio', allowed_origins: [options.origin + '/'],
        }));
        await writeDocument(discovery, options.origin + '/\n' + pipeName + '\n');
        await exec('reg.exe', ['add', registryKey, '/ve', '/t', 'REG_SZ', '/d', manifest, '/f', '/reg:32'], { windowsHide: true });
      } catch (error) {
        await close();
        throw error;
      }
    })().finally(() => { registering = undefined; });
    return registering;
  }

  async function close() {
    const previous = server;
    if (!previous) return;
    server = undefined;
    for (const socket of peers) socket.destroy();
    await new Promise<void>(done => previous.close(() => done()));
    await rm(discovery, { force: true });
  }

  return {
    supported, enable,
    async disable() {
      await registering?.catch(() => {});
      await close();
    },
  };
}
