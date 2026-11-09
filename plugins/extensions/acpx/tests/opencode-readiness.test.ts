import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

import { expect, it } from 'vitest';

const wrapper = path.resolve(import.meta.dirname, '../scripts/opencode-acp-readiness.mjs');

// The wrapper invokes its executable with a single "acp" argument. A local
// Node entry with that name exercises real pipes and process closure.
const peer = String.raw`
import fs from 'node:fs';
import { createInterface } from 'node:readline';
const mode = process.env.OPENCODE_READINESS_TEST_CASE;
let creates = 0;
let lists = 0;
const send = packet => console.log(JSON.stringify({ jsonrpc: '2.0', ...packet }));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentInfo: { name: 'OpenCode', version: '2.2.7' },
      agentCapabilities: { sessionCapabilities: { list: {} } } } });
  } else if (method === 'session/list') {
    const reconciling = ++lists === 2;
    if (reconciling && mode === 'cancelled') {
      send({ method: 'fixture/checking' });
      setTimeout(() => send({ id, result: { sessions: [] } }), 80);
    } else {
      send({ id, result: {
        sessions: reconciling && mode === 'inventory-changed'
          ? [{ sessionId: 'other-session', cwd: params.cwd }]
          : [],
      } });
    }
  } else if (method === 'session/new') {
    fs.writeFileSync('creation-count', String(++creates));
    if (creates > 1) send({ id, result: { sessionId: 'recovered-session' } });
    else send({ id, error: { code: -32603, message: 'Internal error: Internal service failure',
      data: { errorName: 'ServiceUnavailableError' } } });
  }
}
`;

it.each(['unchanged', 'inventory-changed', 'cancelled'])(
  'recovers only a fresh session with unchanged inventory and active authority (%s)',
  async mode => {
    const directory = await fs.realpath(os.tmpdir());
    const cwd = await fs.mkdtemp(path.join(directory, 'opencode-readiness-'));
    await fs.writeFile(path.join(cwd, 'acp'), peer);
    const child = spawn(process.execPath, [wrapper, process.execPath], {
      cwd,
      env: { ...process.env, OPENCODE_READINESS_TEST_CASE: mode },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = once(child, 'exit');
    const timeout = setTimeout(() => child.kill(), 4_000);
    child.stderr.resume();
    const send = (packet: object) =>
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n');

    try {
      send({ id: 1, method: 'initialize', params: {} });
      let response: unknown;
      for await (const line of createInterface({ input: child.stdout })) {
        const packet = JSON.parse(line);
        if (packet.id === 1) {
          send({ id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
        } else if (packet.method === 'fixture/checking') {
          send({ method: 'session/cancel', params: {} });
        } else if (packet.id === 2) {
          response = packet;
          if (mode === 'cancelled') await delay(180);
          child.stdin.end();
        }
      }

      expect((await exited)[0]).toBe(0);
      if (mode === 'unchanged') {
        expect(response).toMatchObject({ result: { sessionId: 'recovered-session' } });
        expect(await fs.readFile(path.join(cwd, 'creation-count'), 'utf8')).toBe('2');
      } else {
        expect(response).toMatchObject({ error: { code: -32603 } });
        expect(await fs.readFile(path.join(cwd, 'creation-count'), 'utf8')).toBe('1');
      }
    } finally {
      clearTimeout(timeout);
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited.catch(() => undefined);
      if (path.dirname(cwd) === directory) await fs.rm(cwd, { recursive: true, force: true });
    }
  },
);
