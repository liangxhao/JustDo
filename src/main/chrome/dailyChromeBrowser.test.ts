import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DailyChromeBrowser } from './dailyChromeBrowser';

const mcp = vi.hoisted(() => ({ connect: vi.fn(), callTool: vi.fn(), close: vi.fn(), transport: vi.fn() }));

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    connect = mcp.connect;
    callTool = mcp.callTool;
    close = mcp.close;
  },
}));

vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: class {
    constructor(options: unknown) {
      mcp.transport(options);
    }
  },
}));

const runId = 'authorized-run';
const otherRunId = 'another-run';
const privateTab = { id: 99, url: 'https://example.test/private', title: 'Unrelated tab', selected: true };
const taskTab = { id: 4, url: 'https://example.test/task', title: 'Task tab' };
const pages = (...items: Array<typeof taskTab>) => ({ content: [], structuredContent: { pages: items } });

function fixture() {
  const resolveRuntime = vi.fn(async () => ({ nodePath: '/runtime/node', entryPath: '/runtime/chrome-mcp.js' }));
  const browser = new DailyChromeBrowser({ resolveRuntime });
  const signal = new AbortController().signal;
  const command = (input: Record<string, unknown>, owner = runId) => browser.runCommand(input, { runId: owner }, signal);
  return { browser, command, resolveRuntime };
}

describe('DailyChromeBrowser', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('probes the existing Chrome connection without returning tab metadata and disconnects after each result', async () => {
    const { browser } = fixture();
    mcp.callTool.mockResolvedValueOnce(pages(privateTab)).mockResolvedValueOnce({
      isError: true,
      content: [{ type: 'text', text: 'Could not read DevToolsActivePort' }],
    });

    await expect(browser.testConnection()).resolves.toBeUndefined();
    await expect(browser.testConnection()).rejects.toThrow('enable remote debugging');
    expect(mcp.callTool.mock.calls.map(([request]) => request)).toEqual([
      { name: 'list_pages', arguments: {} }, { name: 'list_pages', arguments: {} },
    ]);
    expect(mcp.close).toHaveBeenCalledTimes(2);
  });

  it('attaches lazily and only exposes and controls the task’s tab', async () => {
    const { browser, command, resolveRuntime } = fixture();
    mcp.callTool.mockImplementation(async ({ name, arguments: args }) => {
      if (name === 'new_page') return pages(privateTab, { ...taskTab, url: args.url });
      if (name === 'navigate_page') return {
        ...pages(privateTab, taskTab),
        content: [{ type: 'text', text: `Successfully navigated to ${taskTab.url}.` }],
      };
      if (name === 'list_pages') return pages(privateTab, taskTab);
      if (name === 'click' || name === 'fill') return { content: [] };
      throw new Error(`Unexpected test tool ${name}`);
    });

    await expect(command({ action: 'tabs' })).resolves.toEqual({ ok: true, tabs: [], tabCount: 0 });
    await expect(command({ action: 'open', url: 'file:///private' })).rejects.toThrow('HTTP(S)');
    expect(resolveRuntime).not.toHaveBeenCalled();
    const opened = await command({ action: 'open', url: taskTab.url }) as { targetId: string };
    expect(mcp.transport).toHaveBeenCalledWith(expect.objectContaining({
      command: '/runtime/node',
      args: expect.arrayContaining(['/runtime/chrome-mcp.js', '--autoConnect', '--no-usage-statistics', '--no-javascript-evaluation']),
      env: { CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1' },
    }));
    await expect(command({ action: 'tabs' })).resolves.toMatchObject({
      tabCount: 1, tabs: [{ url: taskTab.url, targetId: opened.targetId }],
    });
    await expect(command({ action: 'snapshot', targetId: opened.targetId }, otherRunId)).rejects.toThrow('Open a tab for this task');
    await command({
      action: 'act',
      request: { kind: 'click', ref: '5_2', targetId: opened.targetId, button: 'left', modifiers: [] },
    });
    expect(mcp.callTool).toHaveBeenLastCalledWith({ name: 'click', arguments: { uid: '5_2', pageId: taskTab.id } }, expect.anything(), expect.anything());
    await command({
      action: 'act',
      request: { kind: 'type', ref: '5_2', targetId: opened.targetId, text: 'hello', submit: false, slowly: false, delayMs: 0 },
    });
    expect(mcp.callTool).toHaveBeenLastCalledWith({
      name: 'fill', arguments: { uid: '5_2', value: 'hello', pageId: taskTab.id },
    }, expect.anything(), expect.anything());
    mcp.callTool.mockClear();
    await expect(command({
      action: 'act', request: { kind: 'click', ref: '5_2', targetId: opened.targetId, button: 'right' },
    })).rejects.toThrow('requested input options');
    await expect(command({
      action: 'act', request: { kind: 'type', ref: '5_2', targetId: opened.targetId, text: 'hello', submit: true },
    })).rejects.toThrow('requested input options');
    expect(mcp.callTool).not.toHaveBeenCalled();
    expect(resolveRuntime).toHaveBeenCalledTimes(1);
    await browser.closeRun(runId);
    await expect(command({ action: 'snapshot', targetId: opened.targetId })).rejects.toThrow('Open a tab for this task');
    expect(mcp.close).toHaveBeenCalledTimes(1);
  });

  it('reports a connected Chrome without exposing existing tabs in browser status', async () => {
    const { browser, command } = fixture();
    mcp.connect.mockRejectedValueOnce(new Error('Connection unavailable'));
    mcp.callTool.mockResolvedValueOnce(pages(privateTab));

    await expect(command({ action: 'status' })).rejects.toThrow('could not start');
    await expect(command({ action: 'status' })).resolves.toEqual({
      enabled: true, running: true, browser: 'chrome',
    });
    expect(mcp.callTool).toHaveBeenCalledOnce();
    await browser.dispose();
  });

  it('never adopts the selected personal tab when Chrome cannot identify the new tab', async () => {
    const { browser, command } = fixture();
    mcp.callTool.mockResolvedValueOnce(pages({ ...privateTab, url: taskTab.url }));

    await expect(command({ action: 'open', url: taskTab.url })).rejects.toThrow('identify the newly opened task tab');
    expect(mcp.callTool).toHaveBeenCalledTimes(1);
    await expect(command({ action: 'tabs' })).resolves.toEqual({ ok: true, tabs: [], tabCount: 0 });
    await browser.dispose();
  });

  it('cancels queued work when closing a run with an unfinished request', async () => {
    const { browser, command } = fixture();
    let announced!: () => void;
    const called = new Promise<void>(resolve => { announced = resolve; });
    mcp.callTool.mockImplementation((_request, _schema, options: { signal: AbortSignal }) => new Promise((_, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
      announced();
    }));

    const first = expect(command({ action: 'open', url: taskTab.url })).rejects.toMatchObject({ name: 'AbortError' });
    const second = expect(command({ action: 'open', url: 'https://example.test/another' })).rejects.toMatchObject({ name: 'AbortError' });
    await called;
    await browser.closeRun(runId);
    await Promise.all([first, second]);
    expect(mcp.callTool).toHaveBeenCalledTimes(1);
    expect(mcp.close).toHaveBeenCalledTimes(1);
  });
});
