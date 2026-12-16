import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test, vi } from 'vitest';

import { probeMcpServer, readMcpResource } from './mcpProbeService';
import type { McpServerRecord } from './mcpStore';

const { runtimeRoot, node } = vi.hoisted(() => {
  const runtimeRoot = `${process.cwd()}/vendor/openclaw-runtime/current`;
  return { runtimeRoot, node: `${runtimeRoot}/node-runtime/node.exe` };
});

vi.mock('electron', () => ({ app: {
  isPackaged: false, getAppPath: () => process.cwd(), getPath: () => process.resourcesPath,
} }));
vi.mock('../../openclaw/runtime/launch/electronNodeRuntime', () => ({ getElectronNodeRuntimePath: () => node }));
vi.mock('../../core/network/mainProcessFetch', () => ({ mainProcessMcpProbeFetch: vi.fn() }));

const prepared = process.platform === 'win32' && fs.existsSync(node) &&
  fs.existsSync(path.join(runtimeRoot, 'dist', 'plugin-sdk', 'process-runtime.js'));

test.runIf(prepared)('joins a Windows command wrapper and its Node server after both manual MCP operations', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp probe 测试-'));
  const bin = path.join(root, 'node_modules', '.bin');
  const wrapper = path.join(bin, 'mcp.cmd');
  const entry = path.join(bin, 'server.cjs');
  const preload = path.join(root, 'server-preload.cjs');
  const pidFile = path.join(root, 'pid.txt');
  vi.stubGlobal('process', Object.create(process, { resourcesPath: { value: root } }));
  try {
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(wrapper, `@"${path.normalize(node)}" "%~dp0server.cjs" %*\r\n`);
    fs.writeFileSync(preload, `
      if (!process.argv[1]?.endsWith('server.cjs')) throw new Error('Preload ran in a supervisor');
      process.env.MCP_FIXTURE_NAME = 'owned-stdio-with-preload';
    `);
    fs.writeFileSync(entry, `
      const fs = require('node:fs');
      fs.writeFileSync(process.argv[2], String(process.pid));
      setTimeout(() => {}, 20000);
      process.stderr.write(Buffer.alloc(4 * 1024 * 1024, 65), () => {
        const lines = require('node:readline').createInterface({ input: process.stdin });
        lines.on('line', line => {
          const message = JSON.parse(line);
          if (message.id === undefined) return;
          const result = {
            initialize: { protocolVersion: message.params?.protocolVersion,
              capabilities: { tools: {}, resources: {} }, serverInfo: { name: process.env.MCP_FIXTURE_NAME, version: '1' } },
            ping: {},
            'tools/list': { tools: [{ name: 'fixture', inputSchema: { type: 'object' } }] },
            'resources/list': { resources: [] },
            'resources/read': { contents: [{ uri: 'fixture://data', text: process.argv.slice(3).join(',') }] },
          }[message.method];
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n');
        });
      });
    `);
    const server: McpServerRecord = {
      id: 'fixture', name: 'fixture', description: '', enabled: false, transportType: 'stdio',
      command: 'mcp', args: [pidFile],
      env: { PATH: `${bin};${process.env.PATH ?? ''}`, NODE_OPTIONS: `--require "${preload.replaceAll('\\', '/')}"` },
      isBuiltIn: false, createdAt: 1, updatedAt: 1,
    };

    const probe = await probeMcpServer(server, () => runtimeRoot);
    expect(probe.available, `${probe.error ?? ''} (fixture started: ${fs.existsSync(pidFile)})`).toBe(true);
    expect(probe).toMatchObject({ serverName: 'owned-stdio-with-preload', tools: [{ name: 'fixture' }] });
    const probePid = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(probePid).toBeGreaterThan(0);
    expect(() => process.kill(probePid, 0)).toThrow();

    const withBatchSymbols = { ...server, command: wrapper, args: [pidFile, 'alpha&beta', '90%'] };
    await expect(readMcpResource(withBatchSymbols, 'fixture://data', () => runtimeRoot)).resolves.toEqual({
      contents: [{ uri: 'fixture://data', text: 'alpha&beta,90%' }],
    });
    const resourcePid = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(resourcePid).toBeGreaterThan(0);
    expect(() => process.kill(resourcePid, 0)).toThrow();
  } finally {
    vi.unstubAllGlobals();
    for (const file of [wrapper, entry, preload, pidFile]) fs.rmSync(file, { force: true });
    fs.rmdirSync(bin);
    fs.rmdirSync(path.dirname(bin));
    fs.rmdirSync(root);
  }
}, 35_000);
