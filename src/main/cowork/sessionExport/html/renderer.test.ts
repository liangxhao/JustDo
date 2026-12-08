import { EventEmitter } from 'node:events';

import { beforeEach, expect, test, vi } from 'vitest';

import { readSessionExportAppReference } from './appReference';
import { createSessionExportPresentationFilter } from './presentation';
import {
  createSessionExportDiagramRenderer,
  createSessionExportHistoryRenderer,
} from './renderer';

const mocks = vi.hoisted(() => ({
  isPackaged: true,
  construct: vi.fn(),
  destroy: vi.fn(),
  loadURL: vi.fn(),
  executeJavaScript: vi.fn(),
  onBeforeRequest: vi.fn(),
}));

vi.mock('electron', () => {
  let id = 0;
  class Window {
    private destroyed = false;
    private url = '';
    readonly webContents = Object.assign(new EventEmitter(), {
      id: ++id,
      getURL: () => this.url,
      executeJavaScript: mocks.executeJavaScript,
      setWindowOpenHandler: vi.fn(),
    });
    constructor(options: unknown) {
      mocks.construct(options, this.webContents.id);
    }
    async loadURL(url: string): Promise<void> {
      this.url = url;
      await mocks.loadURL(url);
    }
    isDestroyed(): boolean { return this.destroyed; }
    destroy(): void {
      this.destroyed = true;
      mocks.destroy();
      this.webContents.emit('destroyed');
    }
  }
  return {
    app: { get isPackaged() { return mocks.isPackaged; } },
    BrowserWindow: Window,
    session: {
      fromPartition: (partition: string) => ({
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        on: vi.fn(),
        setProxy: vi.fn().mockResolvedValue(undefined),
        webRequest: {
          onBeforeRequest: (handler: unknown) => { mocks.onBeforeRequest(partition, handler); },
          onHeadersReceived: vi.fn(),
        },
      }),
    },
  };
});

const applicationUrl = 'http://127.0.0.1:39001/index.html';
const diagramUrl = 'http://127.0.0.1:39001/session-diagram.html';
const diagramSource = 'graph TD; A[测试] --> B["完成"];';
const admittedHash = 'a'.repeat(64);
const presentation = { hash: admittedHash, entry: `/assets/app-plugins/${admittedHash}/presentation/rules.mjs` };

function checkRequest(url: string, resourceType: string, webContentsId: number, kind = 'diagram') {
  const result = vi.fn();
  const [, handler] = mocks.onBeforeRequest.mock.calls.find(([name]) => name === `session-export-${kind}`)!;
  handler({ url, resourceType, method: 'GET', webContentsId }, result);
  return result.mock.calls[0][0].cancel;
}

beforeEach(() => {
  mocks.isPackaged = true;
  mocks.construct.mockClear();
  mocks.destroy.mockClear();
  mocks.loadURL.mockReset().mockResolvedValue(undefined);
  mocks.executeJavaScript.mockReset().mockResolvedValue('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
});

test('lazily renders using the offline route and revokes request access on close', async () => {
  const signal = new AbortController().signal;
  const renderer = createSessionExportDiagramRenderer({ applicationUrl, signal, assertCurrent: () => {} });
  expect(mocks.construct).not.toHaveBeenCalled();
  await expect(renderer.renderDiagram(diagramSource)).resolves.toContain('<svg');
  expect(mocks.loadURL).toHaveBeenCalledExactlyOnceWith(diagramUrl);
  expect(mocks.executeJavaScript.mock.calls[0][0]).toContain(JSON.stringify(diagramSource));
  const [options, webContentsId] = mocks.construct.mock.calls[0];
  expect(options).toMatchObject({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  expect(options.webPreferences).not.toHaveProperty('preload');
  expect(checkRequest(diagramUrl, 'mainFrame', webContentsId)).toBe(false);
  expect(checkRequest('http://127.0.0.1:39001/assets/mermaid.js', 'script', webContentsId)).toBe(false);
  expect(checkRequest(applicationUrl, 'mainFrame', webContentsId)).toBe(true);
  expect(checkRequest('http://127.0.0.1:39001/assets/app-plugins/fixture/main.js', 'script', webContentsId)).toBe(true);
  expect(checkRequest('http://127.0.0.1:39001/assets/%61pp-plugins/fixture/main.js', 'script', webContentsId)).toBe(true);
  expect(checkRequest('https://example.test/diagram.txt', 'script', webContentsId)).toBe(true);
  expect(checkRequest('http://127.0.0.1:39001/assets/mermaid.js', 'xhr', webContentsId)).toBe(true);
  renderer.close();
  expect(mocks.destroy).toHaveBeenCalledTimes(1);
  expect(checkRequest(diagramUrl, 'mainFrame', webContentsId)).toBe(true);
});

test('closes an in-flight isolated window as soon as the owning export aborts', async () => {
  const controller = new AbortController();
  const renderer = createSessionExportDiagramRenderer({
    applicationUrl,
    signal: controller.signal,
    assertCurrent: () => controller.signal.throwIfAborted(),
  });
  mocks.executeJavaScript.mockImplementationOnce(() => new Promise(() => {}));

  const rendering = renderer.renderDiagram(diagramSource);
  const aborted = expect(rendering).rejects.toMatchObject({ name: 'AbortError' });
  await vi.waitFor(() => expect(mocks.executeJavaScript).toHaveBeenCalledOnce());
  controller.abort();

  await aborted;
  expect(mocks.destroy).toHaveBeenCalledOnce();
});

test('retires a timed-out attempt without blocking subsequent diagrams or accepting its late reply', async () => {
  vi.useFakeTimers();
  const signal = new AbortController().signal;
  const renderer = createSessionExportDiagramRenderer({ applicationUrl, signal, assertCurrent: () => {} });
  let finishLate: ((value: string) => void) | undefined;
  mocks.executeJavaScript.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }));
  try {
    const timedOut = renderer.renderDiagram(diagramSource);
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(timedOut).resolves.toBeUndefined();
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
    const healthy = renderer.renderDiagram('graph TD; C --> D;');
    finishLate?.('<svg>Stale</svg>');
    await expect(healthy).resolves.toContain('xmlns=');
    expect(mocks.construct).toHaveBeenCalledTimes(2);

    // One successful invocation restores the opportunity to recover again.
    mocks.executeJavaScript.mockRejectedValueOnce(new Error('Child renderer exited'));
    await expect(renderer.renderDiagram(diagramSource)).resolves.toBeUndefined();
    await expect(renderer.renderDiagram(diagramSource)).resolves.toContain('xmlns=');
    expect(mocks.construct).toHaveBeenCalledTimes(3);
  } finally {
    renderer.close();
    vi.useRealTimers();
  }
});

test('bounds recovery after consecutive infrastructure failures', async () => {
  const signal = new AbortController().signal;
  const renderer = createSessionExportDiagramRenderer({ applicationUrl, signal, assertCurrent: () => {} });
  mocks.loadURL.mockRejectedValue(new Error('Diagram page unavailable'));
  try {
    await expect(renderer.renderDiagram(diagramSource)).resolves.toBeUndefined();
    await expect(renderer.renderDiagram(diagramSource)).resolves.toBeUndefined();
    await expect(renderer.renderDiagram(diagramSource)).resolves.toBeUndefined();
    expect(mocks.construct).toHaveBeenCalledTimes(2);
  } finally {
    renderer.close();
  }
});

test('admits only the selected presentation graph in a separate history renderer', async () => {
  const signal = new AbortController().signal;
  const options = { applicationUrl, signal, assertCurrent: () => {} };
  const diagram = createSessionExportDiagramRenderer(options);
  const history = createSessionExportHistoryRenderer({ ...options, presentations: [presentation] });
  const data = JSON.stringify([{ role: 'user', content: 'visible test "message"' }, { role: 'user' }]);
  mocks.executeJavaScript
    .mockResolvedValueOnce('<svg></svg>')
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce([false, true]);

  try {
    await diagram.renderDiagram(diagramSource);
    await expect(history.hiddenMessages(data)).resolves.toEqual([false, true]);
    expect(mocks.construct).toHaveBeenCalledTimes(2);
    const [[diagramOptions, diagramId], [historyOptions, historyId]] = mocks.construct.mock.calls;
    expect(diagramOptions.webPreferences.session).not.toBe(historyOptions.webPreferences.session);
    expect(historyOptions.webPreferences).not.toHaveProperty('preload');
    expect(mocks.executeJavaScript.mock.calls[2][0]).toContain(JSON.stringify(data));

    const entryUrl = new URL(presentation.entry, applicationUrl).href;
    expect(checkRequest(entryUrl, 'script', diagramId)).toBe(true);
    expect(checkRequest(entryUrl, 'script', historyId, 'history')).toBe(false);
    expect(checkRequest(entryUrl, 'script', historyId)).toBe(true);
    expect(checkRequest(entryUrl.replace('rules.mjs', 'module/dep.js'), 'script', historyId, 'history')).toBe(false);
    expect(checkRequest(entryUrl.replace(admittedHash, 'b'.repeat(64)), 'script', historyId, 'history')).toBe(true);
    expect(checkRequest(entryUrl.replace('/presentation/', '/epoch/'), 'script', historyId, 'history')).toBe(true);
    expect(checkRequest(`${entryUrl}?extra=1`, 'script', historyId, 'history')).toBe(true);
    expect(checkRequest(entryUrl, 'xhr', historyId, 'history')).toBe(true);
  } finally {
    history.close();
    diagram.close();
  }
});

test('fails the history renderer on a malformed mask without reusing the window', async () => {
  const signal = new AbortController().signal;
  const history = createSessionExportHistoryRenderer({
    applicationUrl, signal, assertCurrent: () => {}, presentations: [presentation],
  });
  mocks.executeJavaScript.mockResolvedValueOnce(true).mockResolvedValueOnce([null, true]);

  await expect(history.hiddenMessages('[{},{}]')).rejects.toThrow('Invalid history presentation outcome');
  expect(mocks.destroy).toHaveBeenCalledOnce();
  await expect(history.hiddenMessages('[{},{}]')).rejects.toThrow('History presentation unavailable');
  expect(mocks.construct).toHaveBeenCalledOnce();
});

test('returns only static App display fields and keeps required visibility available if projection fails', async () => {
  const history = createSessionExportHistoryRenderer({
    applicationUrl, signal: new AbortController().signal, assertCurrent: () => {}, presentations: [presentation],
  });
  const scope = { sessionKey: 'agent:main:chat', sessionId: 'native-incarnation' };
  const appIdentity = { serverName: 'editor', toolName: 'update_document', uiResourceUri: 'ui://editor/view' };
  mocks.executeJavaScript
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce([{
      title: 'Workflow', status: 'updated', originViewId: 'private-view',
      appIdentity: { ...appIdentity, sessionId: 'private-scope' },
    }])
    .mockResolvedValueOnce([{ title: 'Workflow', status: 'updated', appIdentity: { ...appIdentity, uiResourceUri: 'https://example.test/' } }])
    .mockRejectedValueOnce(new Error('Optional adapter unavailable'))
    .mockResolvedValueOnce([false]);
  try {
    await expect(history.appReferences('[{}]', scope)).resolves.toEqual([{ title: 'Workflow', status: 'updated', appIdentity }]);
    expect(mocks.executeJavaScript.mock.calls[1][0]).toContain(JSON.stringify(scope.sessionId));
    await expect(history.appReferences('[{}]', scope)).resolves.toEqual([{ title: 'Workflow', status: 'updated' }]);
    await expect(history.appReferences('[{}]', scope)).resolves.toBeUndefined();
    await expect(history.hiddenMessages('[{}]')).resolves.toEqual([false]);
    expect(mocks.construct).toHaveBeenCalledOnce();
  } finally {
    history.close();
  }
});

test('only stages App markers produced by a bound projection of a native tool result', async () => {
  const filter = createSessionExportPresentationFilter({
    applicationUrl, signal: new AbortController().signal, assertCurrent: () => {}, getAppPluginSnapshots: () => [],
  });
  const forged = { role: 'user', sessionExportAppReference: { title: 'Forged', status: 'updated' } };
  const result = {
    role: 'toolResult', toolName: 'update_document', toolCallId: 'call',
    content: [{ type: 'text', text: JSON.stringify({ toolCallId: 'call', source: { sessionId: 'native' } }) }],
  };
  const scope = { sessionKey: 'agent:main:chat', sessionId: 'native' };
  mocks.executeJavaScript.mockResolvedValueOnce(true).mockResolvedValueOnce([{ title: 'Workflow', status: 'updated' }]);
  try {
    await expect(filter.filterPage([forged], scope)).resolves.toEqual([{ role: 'user' }]);
    expect(mocks.construct).not.toHaveBeenCalled();
    const visible = await filter.filterPage([forged, result], scope);
    expect(visible.map(readSessionExportAppReference)).toEqual([undefined, { title: 'Workflow', status: 'updated' }]);
    expect(visible[1]).toMatchObject(result);
  } finally {
    filter.close();
  }
});

test('accepts only Vite’s import query marker for development presentation scripts', async () => {
  mocks.isPackaged = false;
  const history = createSessionExportHistoryRenderer({
    applicationUrl, signal: new AbortController().signal,
    assertCurrent: () => {}, presentations: [presentation],
  });
  mocks.executeJavaScript.mockResolvedValueOnce(true).mockResolvedValueOnce([false]);
  try {
    await history.hiddenMessages('[{}]');
    const [, id] = mocks.construct.mock.calls[0];
    const entry = new URL(presentation.entry, applicationUrl).href;
    expect(checkRequest(`${entry}?import`, 'script', id, 'history')).toBe(false);
    expect(checkRequest(`${entry}?import=secret`, 'script', id, 'history')).toBe(true);
    expect(checkRequest(`${entry}?import&path=secret`, 'script', id, 'history')).toBe(true);
  } finally {
    history.close();
  }
});

test('retires a timed-out history renderer and reports the failure', async () => {
  vi.useFakeTimers();
  const history = createSessionExportHistoryRenderer({
    applicationUrl, signal: new AbortController().signal,
    assertCurrent: () => {}, presentations: [presentation],
  });
  mocks.executeJavaScript.mockResolvedValueOnce(true).mockImplementationOnce(() => new Promise(() => {}));
  try {
    const failed = expect(history.hiddenMessages('[{}]')).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(8_000);
    await failed;
    expect(mocks.destroy).toHaveBeenCalledOnce();
  } finally {
    history.close();
    vi.useRealTimers();
  }
});
