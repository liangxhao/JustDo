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
  CHROME_ACTION_UNCONFIRMED,
  createSidePanelBrowserClient,
} from '../conversation-overlay/modules/sidepanel-browser-client.js';

const listenerSet = <T extends (...args: never[]) => unknown>() => {
  const listeners: T[] = [];
  return {
    addListener: (listener: T) => listeners.push(listener),
    emit: (...args: Parameters<T>) => listeners.forEach(listener => listener(...args)),
  };
};

const refsFrom = (reply: { result?: { snapshot?: string } }) =>
  Array.from((reply.result?.snapshot ?? '').matchAll(/\[ref=([^\]]+)\]/gu), match => match[1]);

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
  const desktopDocuments = {
    isRelayConnected: vi.fn(() => true),
    reserve: vi.fn(async () => ({ url, execute: executeDesktop })),
  };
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

type SidePanelClick = (
  options: { tabId: number; assertGrantedDocument: () => Promise<string>; onDispatch: () => void },
  prepare: () => Promise<unknown>,
  confirm: (pointerToken: string) => Promise<unknown>,
) => Promise<unknown>;

test('uses only the granted side-panel document without relay consent and hides the grant from results', async () => {
  const { client, executeScript, policy, desktopDocuments, tab } = setup();
  const verifiedDocument = vi.fn();
  const clickSidePanel = vi.fn<SidePanelClick>(async ({ assertGrantedDocument, onDispatch }, prepare, confirm) => {
    verifiedDocument(await assertGrantedDocument());
    await prepare();
    await confirm('pinned-control');
    onDispatch();
    return { clicked: true, trustedInput: true };
  });
  Object.assign(desktopDocuments, { clickSidePanel });
  policy.epochIsCurrent.mockReturnValue(false);
  policy.requireTab.mockRejectedValue(new Error('Relay is disabled.'));
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  expect(grant).toEqual(expect.any(String));
  executeScript.mockResolvedValueOnce([{ documentId: 'page-document', result: tab.url }]);

  const result = await client.request({
    threadId: 'thread', grant,
    command: { action: 'act', request: { kind: 'click', ref: 'e1' } },
  });

  expect(result).toMatchObject({ ok: true, result: { targetId: 'chrome-page', clicked: true } });
  expect(clickSidePanel).toHaveBeenCalledWith(
    expect.objectContaining({ tabId: 42 }),
    expect.any(Function),
    expect.any(Function),
  );
  expect(verifiedDocument).toHaveBeenCalledWith(tab.url);
  expect(executeScript).toHaveBeenCalledWith(expect.objectContaining({
    target: { tabId: 42, documentIds: ['page-document'] },
    args: [expect.any(String), { action: 'act', kind: 'click', ref: 'e1', preparePointer: true }],
  }));
  expect(executeScript).toHaveBeenLastCalledWith(expect.objectContaining({
    target: { tabId: 42, documentIds: ['page-document'] },
    args: [expect.any(String), { action: 'act', kind: 'click', pointerToken: 'pinned-control' }],
  }));
  expect(policy.requireTab).not.toHaveBeenCalled();
  await expect(client.request({ grant, command: { action: 'screenshot' } })).resolves.toMatchObject({ ok: false });
  expect(desktopDocuments.reserve).not.toHaveBeenCalled();
  client.releaseTurn('thread', 'turn');
});

test.each(['before dispatch', 'after dispatch'])(
  'does not replay a trusted side-panel click when the debugger fails %s',
  async phase => {
    const { client, executeScript, desktopDocuments, tab } = setup();
    const clickSidePanel = vi.fn<SidePanelClick>(async ({ assertGrantedDocument, onDispatch }, prepare, confirm) => {
      await assertGrantedDocument();
      if (phase === 'after dispatch') {
        await prepare();
        await confirm('pinned-control');
        onDispatch();
      }
      throw new Error('Debugger connection closed.');
    });
    Object.assign(desktopDocuments, { clickSidePanel });
    const grant = await client.reserve(42, 5, 'thread', 'turn');
    executeScript.mockImplementation(async ({ args }) => [{
      documentId: 'page-document',
      result: args ? { clicked: true } : tab.url,
    }]);

    try {
      const result = await client.request({
        grant,
        command: { action: 'act', request: { kind: 'click', ref: 'e1' } },
      });

      expect(result).toMatchObject(phase === 'before dispatch'
        ? { ok: true, result: { clicked: true, userActivation: false, trustedInput: false } }
        : { ok: false, error: CHROME_ACTION_UNCONFIRMED });
      const dispatched = executeScript.mock.calls
        .map(([script]) => script)
        .filter(script => script.args?.[1]?.kind === 'click');
      expect(dispatched.map(script => script.args[1])).toEqual(phase === 'after dispatch'
        ? [
            { action: 'act', kind: 'click', ref: 'e1', preparePointer: true },
            { action: 'act', kind: 'click', pointerToken: 'pinned-control' },
          ]
        : [{ action: 'act', kind: 'click', ref: 'e1' }]);
    } finally {
      client.releaseAll();
    }
  },
);

test.each(['before verification', 'before locating the control', 'after locating the control'])(
  'does not click the old document when the global side panel switches tabs %s',
  async phase => {
    const { client, executeScript, desktopDocuments, tab } = setup(undefined, true);
    const clickSidePanel = vi.fn<SidePanelClick>(async ({ assertGrantedDocument, onDispatch }, prepare, confirm) => {
      if (phase === 'before verification') tab.active = false;
      await assertGrantedDocument();
      if (phase === 'before locating the control') tab.active = false;
      await prepare();
      await confirm('pinned-control');
      onDispatch();
      return { clicked: true, trustedInput: true };
    });
    Object.assign(desktopDocuments, { clickSidePanel });
    const grant = await client.reserve(42, 5, 'thread', 'turn');
    executeScript.mockResolvedValueOnce([{ documentId: 'page-document', result: tab.url }]);
    if (phase === 'after locating the control') {
      executeScript.mockImplementationOnce(async () => {
        tab.active = false;
        return [{ documentId: 'page-document', result: { pointerToken: 'pinned-control' } }];
      });
    }

    try {
      await expect(client.request({
        grant,
        command: { action: 'act', request: { kind: 'click', ref: 'e1' } },
      })).resolves.toMatchObject({ ok: false });
      expect(executeScript).not.toHaveBeenCalledWith(expect.objectContaining({
        args: [expect.any(String), { action: 'act', kind: 'click', ref: 'e1' }],
      }));
    } finally {
      client.releaseAll();
    }
  },
);

test('screenshots the current side-panel document and withholds the image after a document replacement', async () => {
  const { client, executeScript, desktopDocuments, tab } = setup();
  const image = { type: 'image', data: '/9j/2Q==', mimeType: 'image/jpeg' };
  const capture = vi.fn(async ({ assertGrantedDocument }: { assertGrantedDocument: () => Promise<void> }) => {
    await assertGrantedDocument();
    return image;
  });
  Object.assign(desktopDocuments, { screenshotSidePanel: capture });
  desktopDocuments.isRelayConnected.mockReturnValue(false);
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  executeScript.mockResolvedValue([{ documentId: 'page-document', result: tab.url }]);
  const screenshot = () => client.request({ grant, command: { action: 'screenshot' } });

  try {
    await expect(client.request({ grant, command: { action: 'status' } }))
      .resolves.toMatchObject({ ok: true, result: { viewportScreenshot: true } });
    expect(capture).not.toHaveBeenCalled();
    expect(desktopDocuments.isRelayConnected).not.toHaveBeenCalled();
    await expect(screenshot()).resolves.toMatchObject({
      ok: true, result: { content: [image], details: { targetId: 'chrome-page' } },
    });
    expect(capture).toHaveBeenCalledWith(expect.objectContaining({ tabId: 42, format: 'jpeg' }));
    expect(executeScript).toHaveBeenLastCalledWith(expect.objectContaining({
      target: { tabId: 42, documentIds: ['page-document'] },
    }));
    capture.mockImplementationOnce(async ({ assertGrantedDocument }) => {
      await assertGrantedDocument();
      executeScript.mockResolvedValueOnce([{ documentId: 'replacement', result: tab.url }]);
      return image;
    });
    await expect(screenshot()).resolves.toMatchObject({ ok: false, error: 'The Chrome document changed.' });
  } finally {
    client.releaseAll();
  }
});

test('scrolls the granted page up and down and reports when the page cannot move', async () => {
  const { client, executeScript, desktopDocuments } = setup();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  executeScript.mockImplementation(async ({ func, args }) => [
    { documentId: 'page-document', result: func(...args) },
  ]);
  vi.stubGlobal('innerHeight', 500);
  vi.stubGlobal('scrollY', 0);
  const scrollBy = vi.fn(({ top }: ScrollToOptions) => {
    vi.stubGlobal('scrollY', Math.max(0, window.scrollY + (top ?? 0)));
  });
  vi.stubGlobal('scrollBy', scrollBy);
  const press = (key: string) => client.request({
    grant, command: { action: 'act', request: { kind: 'press', key } },
  });

  try {
    await expect(press('PageDown')).resolves.toMatchObject({
      ok: true, result: { targetId: 'chrome-page', scrolled: true, deltaY: 400 },
    });
    await expect(press('PageUp')).resolves.toMatchObject({
      ok: true, result: { scrolled: true, deltaY: -400 },
    });
    await expect(press('PageUp')).resolves.toMatchObject({
      ok: true, result: { scrolled: false, deltaY: 0 },
    });
    await expect(press('Enter')).resolves.toMatchObject({ ok: false });
    expect(scrollBy).toHaveBeenCalledTimes(3);
    expect(executeScript).toHaveBeenLastCalledWith(expect.objectContaining({
      target: { tabId: 42, documentIds: ['page-document'] },
    }));
    expect(desktopDocuments.reserve).not.toHaveBeenCalled();
  } finally {
    client.releaseAll();
    vi.unstubAllGlobals();
  }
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
  const scrollIntoView = vi.fn();
  Object.defineProperty(button, 'scrollIntoView', { value: scrollIntoView });
  const rect = vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
    left: 40, top: 10, right: 140, bottom: 35,
  } as DOMRect);
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => button });
  const read = (command: object) => client.request({ grant, command });
  await expect(read({ action: 'text', selector: 'main', maxChars: 5 }))
    .resolves.toMatchObject({ ok: true, result: { text: 'Order', truncated: true } });
  await expect(read({ action: 'text', selector: '#absent' })).resolves.toMatchObject({ ok: false });
  const snapshot = await read({ action: 'snapshot', selector: 'main button' });
  expect(snapshot).toMatchObject({ ok: true, result: { snapshot: expect.stringContaining('] button Submit') } });
  const [ref] = refsFrom(snapshot);
  await expect(read({ action: 'act', request: { kind: 'scrollIntoView', ref } }))
    .resolves.toMatchObject({ ok: true, result: { scrolledIntoView: ref, inViewport: true } });
  rect.mockReturnValue({ left: -4000, right: -3900, top: 20, bottom: 45 } as DOMRect);
  await expect(read({ action: 'act', request: { kind: 'scrollIntoView', ref } }))
    .resolves.toMatchObject({ ok: true, result: { inViewport: false } });
  expect(scrollIntoView).toHaveBeenCalledTimes(2);
  await expect(read({ action: 'snapshot', selector: 'main', maxChars: 4 })).resolves.toMatchObject({
    ok: true, result: { snapshot: '', truncated: true },
  });
  await expect(read({ action: 'act', request: { kind: 'click', ref } })).resolves.toMatchObject({ ok: false });
  await expect(read({ action: 'act', request: { kind: 'scrollIntoView', ref } }))
    .resolves.toMatchObject({ ok: false });
  expect(scrollIntoView).toHaveBeenCalledTimes(2);
  client.releaseAll();
  document.body.replaceChildren();
  Reflect.deleteProperty(document, 'elementFromPoint');
});

test('selects a native option from the current Chrome snapshot without clearing the field on an invalid choice', async () => {
  const { client, executeScript } = setup();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  executeScript.mockImplementation(async ({ func, args }) => [
    { documentId: 'page-document', result: func(...args) },
  ]);
  document.body.innerHTML = '<select aria-label="Region"><option value="cn">China</option>' +
    '<option value="ca">Canada</option><option value="mx" disabled>Mexico</option></select>';
  const select = document.querySelector('select')!;
  Object.defineProperty(select, 'getClientRects', { value: () => [{}] });
  const change = vi.fn();
  select.addEventListener('change', change);
  try {
    const limited = await client.request({ grant, command: { action: 'snapshot', maxChars: 43 } });
    expect(limited).toMatchObject({
      ok: true, result: { snapshot: expect.stringContaining('] select Region'), truncated: true },
    });
    const snapshot = await client.request({ grant, command: { action: 'snapshot' } });
    expect(snapshot).toMatchObject({
      ok: true, result: { snapshot: expect.stringContaining('"label":"Canada","value":"ca"') },
    });
    const [ref] = refsFrom(snapshot);
    const choose = (value: string, reference = ref) => client.request({
      grant, command: { action: 'act', request: { kind: 'select', ref: reference, values: [value] } },
    });
    await expect(choose('ca', refsFrom(limited)[0])).resolves.toMatchObject({ ok: false });
    await expect(choose('ca')).resolves.toMatchObject({ ok: true, result: { selected: ['ca'] } });
    await expect(choose('mx')).resolves.toMatchObject({ ok: false });
    expect(select.value).toBe('ca');
    expect(change).toHaveBeenCalledOnce();

    select.addEventListener('change', () => { select.value = 'ca'; }, { once: true });
    await expect(choose('cn')).resolves.toMatchObject({
      ok: true, result: { selected: ['ca'], completed: false },
    });
  } finally {
    client.releaseAll();
    document.body.replaceChildren();
  }
});

test('reports the fields applied when an input event replaces the next snapshot reference', async () => {
  const { client, executeScript } = setup();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  executeScript.mockImplementation(async ({ func, args }) => [
    { documentId: 'page-document', result: await func(...args) },
  ]);
  document.body.innerHTML = '<input aria-label="Name"><input aria-label="City">';
  const [name, city] = Array.from(document.querySelectorAll('input'));
  for (const element of [name, city]) Object.defineProperty(element, 'getClientRects', { value: () => [{}] });
  name.addEventListener('input', () => city.replaceWith(city.cloneNode()));

  try {
    const snapshot = await client.request({ grant, command: { action: 'snapshot' } });
    const [nameRef, cityRef] = refsFrom(snapshot);
    await expect(client.request({
      grant, command: { action: 'act', request: { kind: 'fill', fields: [
        { ref: nameRef, value: 'Alice' }, { ref: cityRef, value: 'Toronto' },
      ] } },
    })).resolves.toMatchObject({ ok: true, result: { filled: [nameRef], completed: false, stoppedAt: cityRef } });
    expect(name.value).toBe('Alice');
    expect(document.querySelector<HTMLInputElement>('[aria-label="City"]')?.value).toBe('');
  } finally {
    client.releaseAll();
    document.body.replaceChildren();
  }
});

test('reports rejected and reverted Chrome input without clearing a rejected number', async () => {
  const { client, executeScript } = setup();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  executeScript.mockImplementation(async ({ func, args }) => [
    { documentId: 'page-document', result: await func(...args) },
  ]);
  document.body.innerHTML = '<input type="number" value="17" aria-label="Quantity"><input aria-label="Code">';
  const [quantity, code] = Array.from(document.querySelectorAll('input'));
  for (const element of [quantity, code]) Object.defineProperty(element, 'getClientRects', { value: () => [{}] });
  const onQuantityInput = vi.fn();
  quantity.addEventListener('input', onQuantityInput);
  code.addEventListener('input', () => { code.value = ''; });
  const type = (ref: string, text: string) =>
    client.request({ grant, command: { action: 'act', request: { kind: 'type', ref, text } } });

  try {
    const snapshot = await client.request({ grant, command: { action: 'snapshot' } });
    const [quantityRef, codeRef] = Array.from(
      String(snapshot.result.snapshot).matchAll(/\[ref=(\S+?)\]/gu), ([, ref]) => ref,
    );
    await expect(type(quantityRef, '23')).resolves.toMatchObject({ ok: true, result: { typed: true } });
    await expect(type(quantityRef, 'eleven')).resolves.toMatchObject({ ok: true, result: { typed: false } });
    expect(quantity.value).toBe('23');
    expect(onQuantityInput).toHaveBeenCalledOnce();
    await expect(type(codeRef, 'unsupported')).resolves.toMatchObject({ ok: true, result: { typed: false } });
    expect(code.value).toBe('');
  } finally {
    client.releaseAll();
    document.body.replaceChildren();
  }
});

test('reports only the radio selection retained after filling the same group', async () => {
  const { client, executeScript } = setup();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  executeScript.mockImplementation(async ({ func, args }) => [
    { documentId: 'page-document', result: await func(...args) },
  ]);
  document.body.innerHTML = '<input type="radio" name="region"><input type="radio" name="region">';
  const [first, second] = Array.from(document.querySelectorAll('input'));
  for (const [index, element] of [first, second].entries()) {
    Object.defineProperty(element, 'getClientRects', { value: () => [{}] });
    Object.defineProperty(element, 'getBoundingClientRect', {
      value: () => ({ left: index * 20, right: (index + 1) * 20, top: 0, bottom: 20 }),
    });
  }
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true, value: (x: number) => x < 20 ? first : second,
  });

  try {
    const snapshot = await client.request({ grant, command: { action: 'snapshot' } });
    const refs = Array.from(String(snapshot.result.snapshot).matchAll(/\[ref=(\S+?)\]/gu), ([, ref]) => ref);
    await expect(client.request({
      grant, command: { action: 'act', request: { kind: 'fill', fields: refs.map(ref => ({
        ref, type: 'radio', value: true,
      })) } },
    })).resolves.toMatchObject({ ok: true, result: { filled: [refs[1]], completed: false } });
    expect(first.checked).toBe(false);
    expect(second.checked).toBe(true);
  } finally {
    client.releaseAll();
    document.body.replaceChildren();
    Reflect.deleteProperty(document, 'elementFromPoint');
  }
});

test('waits for a current-document condition and reports a missed deadline without sending input', async () => {
  const { client, executeScript } = setup();
  const grant = await client.reserve(42, 5, 'thread', 'turn');
  const selectorCheck = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  executeScript.mockImplementation(async ({ func, args }) => [
    { documentId: 'page-document', result: await func(...args) },
  ]);
  const wait = (selector: string, timeoutMs: number) => client.request({
    grant, command: { action: 'act', request: { kind: 'wait', selector, timeoutMs } },
  });

  try {
    const pending = wait('#ready', 400);
    await vi.waitFor(() => expect(executeScript).toHaveBeenCalledTimes(2));
    document.body.innerHTML = '<main id="ready"></main>';
    await expect(pending).resolves.toMatchObject({ ok: true, result: { matched: true } });
    await expect(wait('#missing', 5)).resolves.toMatchObject({ ok: true, result: { matched: false } });
  } finally {
    selectorCheck.mockRestore();
    client.releaseAll();
    document.body.replaceChildren();
  }
});

test('uses the existing relay grant on the same side-panel tab when the script probe lacks host access', async () => {
  const { client, executeScript, executeDesktop, desktopDocuments, policy } = setup();
  executeScript.mockReset().mockRejectedValue(scriptHostDenied());
  const grant = await client.reserve(42, 5, 'thread', 'turn');

  expect(grant).toEqual(expect.any(String));
  expect(desktopDocuments.reserve).not.toHaveBeenCalled();
  const status = () => client.request({ grant, command: { action: 'status' } });
  await expect(status())
    .resolves.toMatchObject({ ok: true, result: { running: true, connection: 'extension' } });
  desktopDocuments.isRelayConnected.mockReturnValueOnce(false);
  await expect(status())
    .resolves.toEqual({ ok: false, error: 'The Chrome connection is unavailable.' });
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
    .toMatchObject({ ok: false, code: 'target-unavailable', error: expect.stringContaining('Share an eligible Chrome tab') });
  policy.listAccessibleTabs.mockResolvedValueOnce([tab, { ...tab, id: 43 }]);
  const unclear = await request(BROWSER_CLAIM_REQUEST);
  expect(await request(BROWSER_ACTION_REQUEST, { grant: unclear.grant, command: { action: 'text' } }))
    .toMatchObject({ ok: false, code: 'target-unavailable', error: expect.stringContaining('Select the shared Chrome tab') });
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
