import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js';
import { beforeEach, expect, test, vi } from 'vitest';

import type { McpServerRecord } from './mcpStore';

type ToolPage = { tools: Array<Record<string, unknown>>; nextCursor?: string };

const mocks = vi.hoisted(() => ({
  mcpProbeFetch: vi.fn(),
  stdioLaunch: vi.fn<(options: StdioServerParameters) => void>(),
  stdioClose: vi.fn<() => Promise<void>>(),
  connect: vi.fn<(transport: { close(): Promise<void> }) => Promise<void>>(),
  transportFetch: undefined as unknown,
  eventSourceFetch: undefined as unknown,
  toolsPage: vi.fn<(cursor: string | undefined, timeout: number) => Promise<ToolPage>>(),
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getAppPath: () => path.join(process.resourcesPath, 'app.asar'),
    getPath: () => path.join(process.resourcesPath, 'user-data'),
  },
}));

vi.mock('../../core/network/mainProcessFetch', () => ({
  mainProcessMcpProbeFetch: mocks.mcpProbeFetch,
}));

vi.mock('./mcpProbeStdioTransport', () => ({
  WindowsMcpProbeStdioTransport: class {
    close() { return mocks.stdioClose(); }
  },
}));

vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  getDefaultEnvironment: () => ({ PATH: 'C:\\Windows\\System32' }),
  StdioClientTransport: class {
    constructor(options: StdioServerParameters) {
      mocks.stdioLaunch(options);
    }

    close() { return mocks.stdioClose(); }
  },
}));

vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: class {
    constructor(_url: URL, options: { fetch?: unknown }) {
      mocks.transportFetch = options.fetch;
    }

    async close() {}
  },
}));

vi.mock('@modelcontextprotocol/sdk/client/sse.js', () => ({
  SSEClientTransport: class {
    constructor(_url: URL, options: { fetch?: unknown; eventSourceInit?: { fetch?: unknown } }) {
      mocks.transportFetch = options.fetch;
      mocks.eventSourceFetch = options.eventSourceInit?.fetch;
    }

    async close() {}
  },
}));

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    connect(transport: { close(): Promise<void> }) { return mocks.connect(transport); }
    async ping() {}
    request(request: { params?: { cursor: string } }, _schema: unknown, options: { timeout: number }) {
      return mocks.toolsPage(request.params?.cursor, options.timeout);
    }
    async listResources() {
      return { resources: [] };
    }
    async listPrompts() {
      return { prompts: [] };
    }
    async readResource() {
      return { contents: [] };
    }
    getServerVersion() {
      return undefined;
    }
    getInstructions() {
      return undefined;
    }
    getServerCapabilities() {
      return {};
    }
  },
}));

import { probeMcpServer, readMcpResource } from './mcpProbeService';

const buildServer = (transportType: McpServerRecord['transportType']): McpServerRecord => ({
  id: 'mcp-server',
  name: 'MCP server',
  description: '',
  enabled: true,
  transportType,
  ...(transportType === 'stdio'
    ? { command: 'python' }
    : { url: 'https://mcp.example/api', headers: { Authorization: 'Bearer server-token' } }),
  isBuiltIn: false,
  createdAt: 1,
  updatedAt: 1,
});

beforeEach(() => {
  mocks.stdioLaunch.mockClear();
  mocks.stdioClose.mockReset().mockResolvedValue(undefined);
  mocks.connect.mockReset().mockResolvedValue(undefined);
  mocks.transportFetch = undefined;
  mocks.eventSourceFetch = undefined;
  mocks.toolsPage.mockReset().mockResolvedValue({ tools: [] });
});

test('starts a user MCP test with bundled Python ahead of the system PATH', async () => {
  const resourcesPath = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-probe-resources-'));
  const pythonRoot = path.join(resourcesPath, 'python-win');
  try {
    fs.mkdirSync(pythonRoot);
    vi.stubGlobal(
      'process',
      Object.create(process, {
        platform: { value: 'win32' },
        resourcesPath: { value: resourcesPath },
      }),
    );

    const result = await probeMcpServer({ ...buildServer('stdio'), env: { MCP_MODE: 'custom' } });

    expect(result.available).toBe(true);
    const launch = mocks.stdioLaunch.mock.calls[0]?.[0];
    expect(launch?.command).toBe('python');
    expect(launch?.stderr).toBe('ignore');
    const pathEntries = launch?.env?.PATH?.split(';');
    expect(pathEntries?.[0]).toBe(pythonRoot);
    expect(pathEntries).toContain('C:\\Windows\\System32');
    expect(launch?.env?.MCP_MODE).toBe('custom');
  } finally {
    vi.unstubAllGlobals();
    fs.rmdirSync(pythonRoot);
    fs.rmdirSync(resourcesPath);
  }
});

test('projects interactive capability without copying unrelated tool metadata', async () => {
  mocks.toolsPage.mockResolvedValueOnce({ tools: [{
    name: 'diagram', _meta: { ui: { resourceUri: 'ui://diagram/view' }, unrelated: 'private' },
  }], nextCursor: 'next' }).mockResolvedValueOnce({ tools: [{ name: 'diagram-export' }] });
  const result = await probeMcpServer(buildServer('http'));
  expect(result.tools[0].uiResourceUri).toBe('ui://diagram/view');
  expect(result.tools[0]._meta).toBeUndefined();
  expect(result.tools[1].name).toBe('diagram-export');
});

test('stops requesting pages when the MCP server repeats a cursor', async () => {
  mocks.toolsPage.mockResolvedValue({ tools: [{ name: 'diagram' }], nextCursor: 'repeat' });

  const result = await probeMcpServer(buildServer('http'));

  expect(result).toMatchObject({ available: true, tools: [] });
  expect(mocks.toolsPage.mock.calls.map(([cursor]) => cursor)).toEqual([undefined, 'repeat']);
});

test('bounds a catalog of unique cursors with a shared time budget', async () => {
  let clock = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
  mocks.toolsPage.mockImplementation(async () => {
    clock += 2500;
    return { tools: [{ name: 'diagram' }], nextCursor: String(clock) };
  });

  try {
    const result = await probeMcpServer(buildServer('http'));

    expect(result).toMatchObject({ available: true, tools: [] });
    expect(mocks.toolsPage.mock.calls.map(([, timeout]) => timeout)).toEqual([3000, 3000, 3000, 3000, 2000]);
  } finally {
    now.mockRestore();
  }
});

test('discards a catalog whose metadata exceeds the byte budget', async () => {
  mocks.toolsPage.mockResolvedValueOnce({
    tools: [{ name: 'diagram', description: 'a'.repeat(10 * 1024 * 1024) }], nextCursor: 'next',
  });

  const result = await probeMcpServer(buildServer('http'));

  expect(result).toMatchObject({ available: true, tools: [] });
  expect(mocks.toolsPage).toHaveBeenCalledOnce();
});

test('waits for the stdio close already started by the SDK on initialization failure', async () => {
  let finishClose: (() => void) | undefined;
  mocks.stdioClose.mockImplementationOnce(() => new Promise<void>(resolve => { finishClose = resolve; }));
  mocks.connect.mockImplementationOnce(async transport => {
    void transport.close();
    throw new Error('Initialization failed');
  });
  const completed = vi.fn();

  vi.stubGlobal('process', Object.create(process, { resourcesPath: { value: os.tmpdir() } }));
  try {
    const result = probeMcpServer(buildServer('stdio')).then(completed);
    await new Promise(resolve => setImmediate(resolve));

    expect(mocks.stdioClose).toHaveBeenCalledOnce();
    expect(completed).not.toHaveBeenCalled();
    finishClose?.();
    await result;
    expect(completed).toHaveBeenCalledWith(expect.objectContaining({ available: false, error: 'Initialization failed' }));
  } finally {
    finishClose?.();
    vi.unstubAllGlobals();
  }
});

test('reports a failed probe when stdio retirement cannot be confirmed', async () => {
  mocks.stdioClose.mockRejectedValueOnce(new Error('MCP stdio process tree retirement could not be confirmed'));
  vi.stubGlobal('process', Object.create(process, {
    platform: { value: 'win32' }, resourcesPath: { value: os.tmpdir() },
  }));
  try {
    await expect(probeMcpServer(buildServer('stdio'), () => 'runtime-fixture')).resolves.toMatchObject({
      available: false,
      error: 'MCP stdio process tree retirement could not be confirmed',
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each(['http', 'sse'] as const)(
  'routes %s MCP probe transport requests through the outbound-header fetch',
  async transportType => {
    const result = await probeMcpServer(buildServer(transportType));

    expect(result.available).toBe(true);
    expect(mocks.transportFetch).toBe(mocks.mcpProbeFetch);
    if (transportType === 'sse') {
      expect(mocks.eventSourceFetch).toBe(mocks.mcpProbeFetch);
    }
  },
);

test('keeps ordinary MCP resource reads outside the probe-only outbound-header path', async () => {
  await readMcpResource(buildServer('http'), 'resource://example');

  expect(mocks.transportFetch).toBeUndefined();
});

test('tests a disabled user MCP without changing its saved definition', async () => {
  const server = { ...buildServer('http'), enabled: false };
  const before = structuredClone(server);
  const result = await probeMcpServer(server);

  expect(result.available).toBe(true);
  expect(server).toEqual(before);
});
