// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';

import { createDesktopBrowserAuthority } from '../conversation-overlay/modules/desktop-browser-authority.js';
import {
  createBrowserActionBroker,
  registerSidePanelBrowser,
} from '../conversation-overlay/modules/sidepanel-browser-background.js';
import {
  BROWSER_ACTION_REQUEST,
  BROWSER_CLAIM_REQUEST,
  BROWSER_RELEASE_REQUEST,
  createSidePanelBrowserClient,
} from '../conversation-overlay/modules/sidepanel-browser-client.js';

const listenerSet = <T extends (...args: never[]) => unknown>() => {
  const listeners: T[] = [];
  return {
    addListener: (listener: T) => listeners.push(listener),
    emit: (...args: Parameters<T>) => listeners.forEach(listener => listener(...args)),
  };
};

const scriptHostDenied = () => new Error(
  'Cannot access contents of the page. Extension manifest must request permission to access this host.',
);

const setup = (senderTab?: { id: number }, globalPanel = false) => {
  const url = 'https://example.test/current';
  const sender = {
    id: 'extension',
    url: `chrome-extension://extension/sidepanel.html${globalPanel ? '' : '?tabId=42'}`,
    ...(senderTab ? { tab: senderTab } : {}),
  };
  const onConnect = listenerSet<(port: unknown) => void>();
  const executeScript = vi.fn()
    .mockResolvedValueOnce([{ documentId: 'page-document', result: url }])
    .mockResolvedValue([{ documentId: 'page-document', result: { url, clicked: true } }]);
  const query = vi.fn(async (): Promise<{ id: number }[]> => []);
  const tab = { id: 42, windowId: 5, url, active: true };
  const getTab = vi.fn(async () => tab);
  const panel = { contextType: 'SIDE_PANEL', documentId: 'panel-document', windowId: 5 };
  const getContexts = vi.fn(async () => [panel]);
  const chromeApi = {
    runtime: {
      id: sender.id,
      getURL: (path: string) => `chrome-extension://extension/${path}`,
      getContexts,
      onConnect,
      connect: ({ name }: { name: string }) => {
        const makePort = () => ({
          onMessage: listenerSet<(message: unknown) => void>(),
          onDisconnect: listenerSet<() => void>(),
        });
        const client = makePort();
        const worker = makePort();
        let disconnected = false;
        const disconnect = () => {
          if (disconnected) return;
          disconnected = true;
          queueMicrotask(() => {
            client.onDisconnect.emit();
            worker.onDisconnect.emit();
          });
        };
        onConnect.emit({
          ...worker, name, sender, disconnect,
          postMessage: (message: unknown) => queueMicrotask(() => client.onMessage.emit(message)),
        });
        return {
          ...client, disconnect,
          postMessage: (message: unknown) => queueMicrotask(() => worker.onMessage.emit(message)),
        };
      },
    },
    scripting: { executeScript },
    tabs: { query, get: getTab },
  } as unknown as typeof chrome;
  const policy = {
    capture: vi.fn(() => ({ tabRevision: 1, documentRevision: 1 })),
    isDenied: vi.fn(() => false),
    requireTab: vi.fn(async () => tab),
    epochIsCurrent: vi.fn(() => true),
    discoveryRevision: 1,
    listAccessibleTabs: vi.fn(async () => [tab]),
  };
  const executeDesktop = vi.fn(async (
    _pageAction: unknown, _grantId: string, _command: unknown,
    { beforeDispatch, onDispatch }: { beforeDispatch?: () => Promise<void>; onDispatch: () => void },
  ) => {
    await beforeDispatch?.();
    onDispatch();
    return { text: 'Shared desktop page' };
  });
  const desktopDocuments = { reserve: vi.fn(async () => ({ url, execute: executeDesktop })) };
  const broker = createBrowserActionBroker({ chromeApi, accessReady: Promise.resolve(), policy, desktopDocuments });
  registerSidePanelBrowser({ chromeApi, broker });
  const client = createSidePanelBrowserClient(chromeApi);
  const getRelayGeneration = vi.fn((): object | null => null);
  const desktop = createDesktopBrowserAuthority({ chromeApi, broker, policy, getRelayGeneration });
  return {
    client, desktop, getRelayGeneration, policy, tab, getTab, getContexts, panel,
    executeScript, query, desktopDocuments, executeDesktop,
  };
};

test('uses only the granted side-panel document without relay consent and hides the grant from results', async () => {
  const { client, executeScript, policy } = setup();
  policy.epochIsCurrent.mockReturnValue(false);
  policy.requireTab.mockRejectedValue(new Error('Relay is disabled.'));
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  expect(grant).toEqual(expect.any(String));

  const result = await client.request({
    threadId: 'thread', grant,
    command: { action: 'act', request: { kind: 'click', ref: 'e1' } },
  });

  expect(result).toMatchObject({ ok: true, result: { targetId: 'chrome-page', clicked: true } });
  expect(executeScript).toHaveBeenLastCalledWith(expect.objectContaining({
    target: { tabId: 42, documentIds: ['page-document'] },
  }));
  expect(policy.requireTab).not.toHaveBeenCalled();
  client.releaseTurn('thread', 'turn');
});

test('limits Chrome reads and snapshot references to the requested page section and character budget', async () => {
  const { client, executeScript } = setup();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  executeScript.mockImplementation(async ({ func, args }) => [
    { documentId: 'page-document', result: func(...args) },
  ]);
  document.body.innerHTML = '<button>Other</button><main><button aria-label="Submit"></button></main>';
  document.querySelector('main')!.innerText = 'Order details';
  const button = document.querySelector('main button')!;
  Object.defineProperty(button, 'getClientRects', { value: () => [{}] });
  const read = (command: object) => client.request({ grant, command });
  await expect(read({ action: 'text', selector: 'main', maxChars: 5 }))
    .resolves.toMatchObject({ ok: true, result: { text: 'Order', truncated: true } });
  await expect(read({ action: 'text', selector: '#absent' })).resolves.toMatchObject({ ok: false });
  await expect(read({ action: 'snapshot', selector: 'main button' })).resolves.toMatchObject({
    ok: true, result: { snapshot: '[ref=e1] button Submit' },
  });
  await expect(read({ action: 'snapshot', selector: 'main', maxChars: 4 })).resolves.toMatchObject({
    ok: true, result: { snapshot: '', truncated: true },
  });
  await expect(read({ action: 'act', request: { kind: 'click', ref: 'e1' } })).resolves.toMatchObject({ ok: false });
  client.releaseAll();
  document.body.replaceChildren();
});

test('uses the existing relay grant on the same side-panel tab when the script probe lacks host access', async () => {
  const { client, executeScript, executeDesktop, desktopDocuments, policy } = setup();
  executeScript.mockReset().mockRejectedValue(scriptHostDenied());
  const grant = await client.reserve(42, 5, 'thread', 'turn');

  expect(grant).toEqual(expect.any(String));
  expect(desktopDocuments.reserve).not.toHaveBeenCalled();
  await expect(client.request({ grant, command: { action: 'status' } }))
    .resolves.toMatchObject({ ok: true, result: { running: true } });
  expect(desktopDocuments.reserve).not.toHaveBeenCalled();
  await expect(client.request({ grant, command: { action: 'text' } }))
    .resolves.toEqual({ ok: true, result: { text: 'Shared desktop page', targetId: 'chrome-page' } });
  expect(desktopDocuments.reserve).toHaveBeenCalledExactlyOnceWith(42, policy.capture(42), expect.any(Function));
  expect(policy.requireTab).toHaveBeenCalledWith(42, policy.capture(42));
  expect(executeScript).toHaveBeenCalledOnce();

  policy.requireTab.mockRejectedValue(new Error('Chrome tab sharing was revoked.'));
  await expect(client.request({ grant, command: { action: 'act', request: { kind: 'click', ref: 'e1' } } }))
    .resolves.toEqual({ ok: false, error: 'Chrome tab sharing was revoked.' });
  expect(executeDesktop).toHaveBeenCalledOnce();
  client.releaseAll();
});

test('refuses script fallback for a restricted page, an expired relay grant or an unshared tab', async () => {
  const { client, executeScript, desktopDocuments, policy } = setup();
  executeScript.mockReset().mockRejectedValueOnce(new Error('The extensions gallery cannot be scripted.'));
  await expect(client.reserve(42, 5, 'thread', 'turn')).resolves.toBeUndefined();

  executeScript.mockRejectedValueOnce(scriptHostDenied());
  policy.epochIsCurrent.mockReturnValue(false);
  await expect(client.reserve(42, 5, 'thread', 'turn')).resolves.toBeUndefined();

  executeScript.mockRejectedValueOnce(scriptHostDenied());
  policy.epochIsCurrent.mockReturnValue(true);
  policy.requireTab.mockRejectedValue(new Error('The tab is not shared.'));
  await expect(client.reserve(42, 5, 'thread', 'turn')).resolves.toBeUndefined();
  expect(desktopDocuments.reserve).not.toHaveBeenCalled();
});

test('rejects a relay document that changed while the side panel was reserving it', async () => {
  const { client, executeScript, executeDesktop, desktopDocuments, policy, tab } = setup();
  executeScript.mockReset().mockRejectedValue(scriptHostDenied());
  desktopDocuments.reserve.mockImplementationOnce(async () => {
    policy.capture.mockReturnValue({ tabRevision: 1, documentRevision: 2 });
    return { url: tab.url, execute: executeDesktop };
  });

  const grant = await client.reserve(42, 5, 'thread', 'turn');
  expect(grant).toEqual(expect.any(String));
  await expect(client.request({ grant, command: { action: 'text' } })).resolves.toMatchObject({ ok: false });
  expect(executeDesktop).not.toHaveBeenCalled();
  client.releaseAll();
});

test('does not attach the debugger if the tab URL changed before the first action', async () => {
  const { client, executeScript, desktopDocuments, tab } = setup();
  executeScript.mockReset().mockRejectedValue(scriptHostDenied());
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  expect(grant).toEqual(expect.any(String));
  tab.url = 'https://example.test/replaced';

  await expect(client.request({ grant, command: { action: 'text' } })).resolves.toMatchObject({ ok: false });
  expect(desktopDocuments.reserve).not.toHaveBeenCalled();
  client.releaseAll();
});

test('does not act on a tab that becomes inactive while preparing a global side-panel relay action', async () => {
  const { client, executeScript, executeDesktop, desktopDocuments, getTab, tab } = setup(undefined, true);
  executeScript.mockReset().mockRejectedValue(scriptHostDenied());
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  expect(grant).toEqual(expect.any(String));
  desktopDocuments.reserve.mockImplementationOnce(async () => {
    getTab.mockResolvedValue({ ...tab, active: false });
    return { url: tab.url, execute: executeDesktop };
  });

  await expect(client.request({ grant, command: { action: 'act', request: { kind: 'click', ref: 'e1' } } }))
    .resolves.toEqual({ ok: false, error: 'The shared Chrome page is no longer available.' });
  expect(desktopDocuments.reserve).toHaveBeenCalledExactlyOnceWith(42, expect.any(Object), expect.any(Function));
  expect(executeScript).toHaveBeenCalledOnce();
  client.releaseAll();
});

test('refuses content scripts, a different tab or thread, and a revoked grant', async () => {
  const untrusted = setup({ id: 42 });
  expect(await untrusted.client.reserve(42, 5, 'thread', 'turn')).toBeUndefined();
  expect(untrusted.executeScript).not.toHaveBeenCalled();

  const { client, executeScript, policy } = setup();
  expect(await client.reserve(41, 5, 'thread', 'turn')).toBeUndefined();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  expect(await client.request({ threadId: 'other', grant, command: { action: 'text' } })).toMatchObject({ ok: false });
  expect(await client.request({ grant, command: { action: 'navigate', url: 'https://other.test/' } })).toMatchObject({ ok: false });
  expect(await client.request({ grant, command: { action: 'open', url: 'https://other.test/' } })).toMatchObject({ ok: false });
  expect(await client.request({ grant, command: { action: 'text', headless: true } })).toMatchObject({ ok: false });
  expect(await client.request({ grant, command: { action: 'text', browser: 'embedded' } })).toMatchObject({ ok: false });
  policy.isDenied.mockReturnValue(true);
  expect(await client.request({ grant, command: { action: 'text' } })).toMatchObject({ ok: false });
  expect(await client.reserve(42, 5, 'thread', 'turn')).toBeUndefined();
  policy.isDenied.mockReturnValue(false);
  policy.capture.mockReturnValue({ tabRevision: 2, documentRevision: 2 });
  expect(await client.request({ grant, command: { action: 'text' } })).toMatchObject({ ok: false });
  expect(executeScript).toHaveBeenCalledTimes(1);
  client.releaseAll();
});

test.each(['url', 'targetUrl'])('opens a same-origin %s on the exact shared document and reports only the navigation request', async urlField => {
  const { client, executeScript } = setup();
  const url = 'https://example.test/next';
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  executeScript.mockResolvedValueOnce([{
    documentId: 'page-document',
    result: { requestedUrl: url, navigationRequested: true },
  }]);

  expect(await client.request({ grant, command: { action: 'open', [urlField]: url } })).toEqual({
    ok: true,
    result: { requestedUrl: url, navigationRequested: true, targetId: 'chrome-page' },
  });
  expect(executeScript).toHaveBeenLastCalledWith(expect.objectContaining({
    target: { tabId: 42, documentIds: ['page-document'] },
    args: [grant, { action: 'navigate', url }],
  }));
  client.releaseAll();
});

test('reports unsupported act modifiers before issuing a page operation', async () => {
  const { client, executeScript } = setup();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  for (const request of [
    { kind: 'click', ref: 'e1', button: 'right' },
    { kind: 'click', ref: 'e1', doubleClick: true },
    { kind: 'click', ref: 'e1', modifiers: ['Control'] },
    { kind: 'type', ref: 'e1', text: 'a', submit: true },
  ]) {
    expect(await client.request({ grant, command: { action: 'act', request } }))
      .toMatchObject({ ok: false });
  }
  expect(executeScript).toHaveBeenCalledTimes(1);
  client.releaseAll();
});

test('acknowledges a dispatched click that replaces the document and refuses to reuse the old page grant', async () => {
  const { client, executeScript, policy } = setup();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  executeScript.mockImplementationOnce(async () => {
    policy.capture.mockReturnValue({ tabRevision: 1, documentRevision: 2 });
    return [{ documentId: 'page-document', result: { clicked: true } }];
  });
  expect(await client.request({ grant, command: { action: 'act', request: { kind: 'click', ref: 'e1' } } }))
    .toMatchObject({ ok: true, result: { clicked: true } });
  expect(await client.request({ grant, command: { action: 'snapshot' } }))
    .toMatchObject({ ok: false });
  expect(executeScript).toHaveBeenCalledTimes(2);
  client.releaseAll();
});

test('reports that the result is unknown when a dispatched mutation loses its reply', async () => {
  const { client, executeScript, desktopDocuments } = setup();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  executeScript.mockRejectedValueOnce(scriptHostDenied());
  expect(await client.request({ grant, command: { action: 'act', request: { kind: 'click', ref: 'e1' } } }))
    .toMatchObject({ ok: false, error: 'Chrome may have applied the action. Check the page before trying again.' });
  expect(desktopDocuments.reserve).not.toHaveBeenCalled();
  client.releaseAll();
});

test('reports an uncertain click if the worker cannot return its result before the port deadline', async () => {
  vi.useFakeTimers();
  try {
    const { client, executeScript } = setup();
    const grant = await client.reserve(42, 5, 'thread', 'turn');
    const response = Promise.withResolvers<unknown>();
    executeScript.mockReturnValueOnce(response.promise);
    const pending = client.request({ grant, command: { action: 'act', request: { kind: 'click', ref: 'e1' } } });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(executeScript).toHaveBeenCalledTimes(2);
    await expect(pending).resolves.toEqual({
      ok: false, error: 'Chrome may have applied the action. Check the page before trying again.',
    });
    response.resolve([{ documentId: 'page-document', result: { clicked: true } }]);
    client.releaseAll();
  } finally {
    vi.useRealTimers();
  }
});

test('cancels a pending worker action before it dispatches a document operation', async () => {
  const { client, executeScript, getTab, tab } = setup();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  const waiting = Promise.withResolvers<typeof tab>();
  getTab.mockReturnValueOnce(waiting.promise);
  const controller = new AbortController();
  const result = client.request({ grant, command: { action: 'text' } }, controller.signal);
  await vi.waitFor(() => expect(getTab).toHaveBeenCalledTimes(2));

  controller.abort();
  expect(await result).toMatchObject({ ok: false });
  waiting.resolve(tab);
  await Promise.resolve();
  expect(executeScript).toHaveBeenCalledTimes(1);
  client.releaseAll();
});

test('a global panel authorizes the active tab of its own window', async () => {
  const { client, tab, executeScript } = setup(undefined, true);
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  expect(grant).toEqual(expect.any(String));
  tab.active = false;
  expect(await client.request({ grant, command: { action: 'snapshot' } })).toMatchObject({ ok: false });
  expect(executeScript).toHaveBeenCalledTimes(1);
  client.releaseAll();
});

test('a port with no sender document must match exactly one live panel context', async () => {
  const { client, getContexts, panel, executeScript } = setup();
  getContexts.mockResolvedValueOnce([panel, { ...panel, documentId: 'other-context' }]);
  expect(await client.reserve(42, 5, 'thread', 'turn')).toBeUndefined();
  expect(executeScript).not.toHaveBeenCalled();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  expect(grant).toEqual(expect.any(String));
  getContexts.mockResolvedValueOnce([{ ...panel, documentId: 'replacement-document' }]);
  expect(await client.request({ grant, command: { action: 'text' } })).toMatchObject({ ok: false });
  expect(executeScript).toHaveBeenCalledTimes(1);
  client.releaseAll();
});

test('claims the active shared tab for a desktop conversation without requiring site scripting permission', async () => {
  const { desktop, getRelayGeneration, policy, executeScript, desktopDocuments, executeDesktop, tab, query } = setup();
  const signal = new AbortController().signal;
  const request = (method: string, params = {}) => desktop.request({
    method, params: { threadId: 'thread', ...params },
  }, signal);

  expect(await request(BROWSER_CLAIM_REQUEST)).toMatchObject({ ok: false, code: 'connection-unavailable' });
  getRelayGeneration.mockReturnValue({});
  policy.listAccessibleTabs.mockResolvedValueOnce([]);
  const empty = await request(BROWSER_CLAIM_REQUEST);
  expect(await request(BROWSER_ACTION_REQUEST, { grant: empty.grant, command: { action: 'text' } }))
    .toMatchObject({ ok: false, error: expect.stringContaining('Share an eligible Chrome tab') });
  policy.listAccessibleTabs.mockResolvedValueOnce([tab, { ...tab, id: 43 }]);
  const unclear = await request(BROWSER_CLAIM_REQUEST);
  expect(await request(BROWSER_ACTION_REQUEST, { grant: unclear.grant, command: { action: 'text' } }))
    .toMatchObject({ ok: false, error: expect.stringContaining('Select the shared Chrome tab') });
  expect(executeScript).not.toHaveBeenCalled();

  policy.listAccessibleTabs.mockResolvedValueOnce([tab, { ...tab, id: 43 }]);
  query.mockResolvedValueOnce([{ id: tab.id }]);
  const claimed = await request(BROWSER_CLAIM_REQUEST);
  expect(claimed).toMatchObject({ ok: true, grant: expect.any(String) });
  expect(desktopDocuments.reserve).not.toHaveBeenCalled();
  const grant = claimed.grant;
  expect(await request(BROWSER_ACTION_REQUEST, { grant, threadId: 'other', command: { action: 'text' } }))
    .toMatchObject({ ok: false });
  expect(await request(BROWSER_ACTION_REQUEST, { grant, command: { action: 'text' } }))
    .toMatchObject({ ok: true, result: { text: 'Shared desktop page' } });
  expect(desktopDocuments.reserve).toHaveBeenCalledWith(42, policy.capture(42), expect.any(Function));
  expect(executeScript).not.toHaveBeenCalled();
  expect(executeDesktop).toHaveBeenCalledOnce();
  getRelayGeneration.mockReturnValue({});
  expect(await request(BROWSER_ACTION_REQUEST, { grant, command: { action: 'text' } }))
    .toMatchObject({ ok: false });
  expect(await request(BROWSER_RELEASE_REQUEST, { grant })).toMatchObject({ ok: false });
});
