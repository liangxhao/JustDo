import { expect, test, vi } from 'vitest';

import {
  coordinateBrowserDebugger,
  createDesktopBrowserDocumentTransport,
} from '../conversation-overlay/modules/desktop-browser-document.js';

import { createRelayDebugger } from '../openclaw/modules/relay-debugger.js';

const url = 'https://example.test/current';

const fixture = () => {
  let loaderId = 'original-loader';
  let evaluated = false;
  const capture = vi.fn(async () => ({ data: '/9j/2Q==' }));
  const sendInput = vi.fn(async (_params?: object) => ({}));
  const debuggerApi = {
    attach: vi.fn(),
    detach: vi.fn(),
    onDetach: { addListener: vi.fn(), removeListener: vi.fn() },
  };
  const point = { x: 35, y: 120 };
  const sendCommand = vi.fn(async (_target: object, method: string, params?: { expression?: string }) => {
    switch (method) {
      case 'Target.getTargetInfo':
        return { targetInfo: { targetId: 'shared-debugger-target' } };
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'main-frame', loaderId, url } } };
      case 'Page.createIsolatedWorld':
        return { executionContextId: 42 };
      case 'Runtime.evaluate':
        if (evaluated) return { result: { value: params?.expression?.includes('"preparePointer":true')
          ? { pointerToken: 'pinned-control' } : { point } } };
        evaluated = true;
        return { result: { value: { url, token: 'original-document' } } };
      case 'Input.dispatchMouseEvent':
        return sendInput(params);
      case 'Page.getLayoutMetrics':
        return { cssVisualViewport: { pageX: 0, pageY: 550, clientWidth: 1920, clientHeight: 1080 } };
      case 'Page.captureScreenshot':
        return capture();
      default:
        throw new Error(`Unexpected debugger operation: ${method}`);
    }
  });
  const attach = vi.fn(async () => ({ targetId: 'shared-debugger-target', assertCurrent: () => {} }));
  const captureRelayAttachment = vi.fn<() => () => void>(() => { throw new Error('No relay debugger.'); });
  const relayDebugger = coordinateBrowserDebugger(
    { attachments: new Map(), detach: vi.fn() },
    { capture: vi.fn() },
  );
  const transport = createDesktopBrowserDocumentTransport({
    relayDebugger,
    chromeApi: { debugger: { ...debuggerApi, sendCommand } },
    getRelayOwner: () => ({ attach, capture: captureRelayAttachment }),
  });
  return {
    transport, sendCommand, attach, capture, debuggerApi, captureRelayAttachment, relayDebugger, point, sendInput,
    changeDocument: () => { loaderId = 'next-loader'; },
  };
};

test('temporarily attaches for an active-document side-panel screenshot and only detaches its own target', async () => {
  const { transport, debuggerApi, sendCommand } = fixture();
  const options = { tabId: 34, format: 'jpeg', assertCurrent() {}, assertGrantedDocument: async () => url };

  await expect(transport.screenshotSidePanel(options)).resolves.toMatchObject({ mimeType: 'image/jpeg' });
  expect(debuggerApi.attach).toHaveBeenCalledExactlyOnceWith({ tabId: 34 }, '1.3');
  expect(debuggerApi.detach).toHaveBeenCalledExactlyOnceWith({ targetId: 'shared-debugger-target' });
  expect(sendCommand).toHaveBeenNthCalledWith(1, { tabId: 34 }, 'Target.getTargetInfo', {});
  expect(sendCommand.mock.calls.slice(1).every(([target]) =>
    Reflect.get(target, 'targetId') === 'shared-debugger-target')).toBe(true);

  debuggerApi.detach.mockClear();
  debuggerApi.attach.mockRejectedValueOnce(new Error('Debugger already attached.'));
  await expect(transport.screenshotSidePanel(options)).rejects.toThrow('Debugger already attached');
  expect(debuggerApi.detach).not.toHaveBeenCalled();
});

test('dispatches a trusted press and release to the exact side-panel document', async () => {
  const { transport, debuggerApi, sendCommand, point } = fixture();
  const assertGrantedDocument = vi.fn(async () => url);
  const prepare = vi.fn(async () => ({ pointerToken: 'pinned-control' }));
  const confirm = vi.fn(async () => ({ point }));
  const onDispatch = vi.fn();

  await expect(transport.clickSidePanel({ tabId: 34, assertCurrent() {}, assertResultCurrent() {}, assertGrantedDocument, onDispatch }, prepare, confirm))
    .resolves.toEqual({ clicked: true, trustedInput: true });

  const presses = sendCommand.mock.calls.filter(([, method]) => method === 'Input.dispatchMouseEvent');
  expect(presses).toEqual([
    [{ targetId: 'shared-debugger-target' }, 'Input.dispatchMouseEvent', { ...point, button: 'left', clickCount: 1, type: 'mousePressed', buttons: 1 }],
    [{ targetId: 'shared-debugger-target' }, 'Input.dispatchMouseEvent', { ...point, button: 'left', clickCount: 1, type: 'mouseReleased', buttons: 0 }],
  ]);
  const verifyOrder = assertGrantedDocument.mock.invocationCallOrder.at(-1)!;
  expect(prepare.mock.invocationCallOrder[0]).toBeGreaterThan(verifyOrder);
  expect(confirm).toHaveBeenCalledExactlyOnceWith('pinned-control');
  expect(onDispatch.mock.invocationCallOrder[0]).toBeGreaterThan(confirm.mock.invocationCallOrder[0]);
  expect(debuggerApi.detach).toHaveBeenCalledExactlyOnceWith({ targetId: 'shared-debugger-target' });
});

test('does not click a debugger page that differs from the side-panel document', async () => {
  const { transport, sendCommand } = fixture();
  const prepare = vi.fn();
  const onDispatch = vi.fn();

  await expect(transport.clickSidePanel({
    tabId: 34, assertCurrent() {}, assertResultCurrent() {}, onDispatch,
    assertGrantedDocument: async () => 'https://example.test/different',
  }, prepare, vi.fn())).rejects.toThrow('The Chrome debugger is connected to a different page.');

  expect(sendCommand.mock.calls.map(([, method]) => method)).not.toContain('Input.dispatchMouseEvent');
  expect(prepare).not.toHaveBeenCalled();
  expect(onDispatch).not.toHaveBeenCalled();
});

test.each(['locating the control', 'sending the press'])(
  'keeps trusted input in the original side-panel document when it changes after %s',
  async phase => {
    const { transport, point, sendInput, changeDocument } = fixture();
    const onDispatch = vi.fn();
    if (phase === 'sending the press') {
      sendInput.mockImplementationOnce(async () => { changeDocument(); return {}; });
    }
    const prepare = async () => {
      if (phase === 'locating the control') changeDocument();
      return { pointerToken: 'pinned-control' };
    };

    await expect(transport.clickSidePanel({
      tabId: 34, assertCurrent() {}, assertResultCurrent() {}, assertGrantedDocument: async () => url, onDispatch,
    }, prepare, async () => ({ point }))).rejects.toThrow('The Chrome document changed.');
    expect(onDispatch).toHaveBeenCalledTimes(phase === 'sending the press' ? 1 : 0);
    expect(sendInput.mock.calls).toEqual(phase === 'sending the press'
      ? [[expect.objectContaining({ type: 'mousePressed' })]]
      : []);
  },
);

test('lets a desktop connection attach after a concurrent side-panel screenshot', async () => {
  const { debuggerApi, sendCommand, capture } = fixture();
  const capturing = Promise.withResolvers<void>();
  const screenshotData = Promise.withResolvers<{ data: string }>();
  capture.mockImplementationOnce(() => {
    capturing.resolve();
    return screenshotData.promise;
  });
  const nativeActions: string[] = [];
  let attached = false;
  debuggerApi.attach.mockImplementation(async () => {
    nativeActions.push('attach');
    if (attached) throw new Error('Debugger already attached');
    attached = true;
  });
  debuggerApi.detach.mockImplementation(async () => {
    nativeActions.push('detach');
    attached = false;
  });
  const chromeApi = { debugger: { ...debuggerApi, sendCommand } };
  vi.stubGlobal('chrome', chromeApi);
  try {
    let documentRevision = 0;
    const policy = {
      capture: () => ({ documentRevision }),
      epochIsCurrent: (_tabId: number, epoch: { documentRevision: number }) =>
        epoch.documentRevision === documentRevision,
      retireTabDocument: () => documentRevision++,
      requireTab: async () => {},
    };
    const relayDebugger = coordinateBrowserDebugger(
      createRelayDebugger({ policy, requireAutomationAllowed: async () => {} }),
      policy,
    );
    const owner = relayDebugger.createOwner(() => true);
    const transport = createDesktopBrowserDocumentTransport({ chromeApi, getRelayOwner: () => owner, relayDebugger });
    const initialEpoch = policy.capture();
    const screenshot = transport.screenshotSidePanel({
      tabId: 34,
      format: 'jpeg',
      assertGrantedDocument: async () => url,
      assertCurrent: () => {
        if (!policy.epochIsCurrent(34, initialEpoch)) throw new Error('The Chrome document changed.');
      },
    });
    await capturing.promise;
    const desktop = Promise.allSettled([owner.attach(34, () => {})]);
    await new Promise<void>(resolve => setImmediate(resolve));
    screenshotData.resolve({ data: '/9j/2Q==' });

    await expect(screenshot).resolves.toMatchObject({ mimeType: 'image/jpeg' });
    await expect(desktop).resolves.toMatchObject([
      { status: 'fulfilled', value: { targetId: 'shared-debugger-target' } },
    ]);
    expect(nativeActions).toEqual(['attach', 'detach', 'attach']);
    expect(documentRevision).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('refuses to capture when the native debugger page differs from the side-panel document', async () => {
  const { transport, capture, debuggerApi } = fixture();
  await expect(transport.screenshotSidePanel({
    tabId: 34, format: 'jpeg', assertCurrent() {},
    assertGrantedDocument: async () => 'https://example.test/different',
  })).rejects.toThrow('The Chrome debugger is connected to a different page.');
  expect(capture).not.toHaveBeenCalled();
  expect(debuggerApi.detach).toHaveBeenCalledExactlyOnceWith({ targetId: 'shared-debugger-target' });
});

test('reuses an owned relay debugger for a side-panel screenshot without detaching it', async () => {
  const { transport, debuggerApi, captureRelayAttachment, relayDebugger, sendCommand } = fixture();
  relayDebugger.attachments.set(34, { targetId: 'shared-debugger-target' });
  captureRelayAttachment.mockReturnValueOnce(() => {});
  await expect(transport.screenshotSidePanel({
    tabId: 34, format: 'jpeg', assertCurrent() {}, assertGrantedDocument: async () => url,
  })).resolves.toMatchObject({ mimeType: 'image/jpeg' });
  expect(captureRelayAttachment).toHaveBeenCalledExactlyOnceWith(34);
  expect(sendCommand).toHaveBeenNthCalledWith(1, { targetId: 'shared-debugger-target' }, 'Page.getFrameTree', {});
  expect(debuggerApi.attach).not.toHaveBeenCalled();
  expect(debuggerApi.detach).not.toHaveBeenCalled();
});

test('does not detach a target after the temporary screenshot debugger has already been closed', async () => {
  const { transport, debuggerApi, sendCommand } = fixture();
  debuggerApi.attach.mockImplementationOnce(async target => {
    debuggerApi.onDetach.addListener.mock.calls[0][0](target);
  });
  await expect(transport.screenshotSidePanel({
    tabId: 34, format: 'jpeg', assertCurrent() {}, assertGrantedDocument: async () => url,
  })).rejects.toThrow('The temporary Chrome debugger connection was closed.');
  expect(sendCommand).not.toHaveBeenCalled();
  expect(debuggerApi.detach).not.toHaveBeenCalled();
});

test('settles temporary debugger cleanup on the next request before acquiring the tab again', async () => {
  const { transport, debuggerApi } = fixture();
  const options = { tabId: 34, format: 'jpeg', assertCurrent() {}, assertGrantedDocument: async () => url };
  debuggerApi.detach
    .mockRejectedValueOnce(new Error('Native debugger cleanup temporarily unavailable.'))
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('No target with given id shared-debugger-target.'));

  await expect(transport.screenshotSidePanel(options)).rejects.toThrow('Native debugger cleanup temporarily unavailable.');
  expect(debuggerApi.detach).toHaveBeenCalledTimes(1);
  expect(debuggerApi.onDetach.removeListener).not.toHaveBeenCalled();

  await expect(transport.screenshotSidePanel(options)).resolves.toMatchObject({ mimeType: 'image/jpeg' });
  expect(debuggerApi.attach).toHaveBeenCalledTimes(2);
  expect(debuggerApi.detach.mock.calls).toEqual([
    [{ targetId: 'shared-debugger-target' }],
    [{ targetId: 'shared-debugger-target' }],
    [{ targetId: 'shared-debugger-target' }],
  ]);
  expect(debuggerApi.detach.mock.invocationCallOrder[1]).toBeLessThan(
    debuggerApi.attach.mock.invocationCallOrder[1],
  );
  expect(debuggerApi.onDetach.removeListener).toHaveBeenCalledTimes(2);
});

test('captures the shared tab viewport and discards a result from a replaced document', async () => {
  const { transport, sendCommand, capture, changeDocument } = fixture();
  const assertCurrent = () => {};
  const document = await transport.reserve(34, {}, assertCurrent);

  await expect(document.screenshot('jpeg', assertCurrent)).resolves.toEqual({
    type: 'image', mimeType: 'image/jpeg', data: '/9j/2Q==',
  });
  expect(sendCommand).toHaveBeenCalledWith(
    { targetId: 'shared-debugger-target' }, 'Page.captureScreenshot',
    {
      format: 'jpeg', quality: 75, captureBeyondViewport: false,
      clip: { x: 0, y: 550, width: 1920, height: 1080, scale: 0.75 },
    },
  );

  capture.mockImplementationOnce(async () => {
    changeDocument();
    return { data: 'image-after-navigation' };
  });
  await expect(document.screenshot('jpeg', assertCurrent)).rejects.toThrow('The Chrome document changed.');
});

test('returns a detailed viewport PNG within the product screenshot budget', async () => {
  const { transport, capture } = fixture();
  const data = 'AQID'.repeat(1024 * 1024);
  capture.mockResolvedValueOnce({ data });
  await expect(transport.screenshotSidePanel({
    tabId: 34, format: 'png', assertCurrent() {}, assertGrantedDocument: async () => url,
  })).resolves.toEqual({ type: 'image', data, mimeType: 'image/png' });
});

test('operates on the shared relay target in its isolated document', async () => {
  const { transport, sendCommand, attach } = fixture();
  const assertCurrent = () => {};
  const dispatch = vi.fn();
  const epoch = { tabRevision: 1, documentRevision: 2 };
  const document = await transport.reserve(34, epoch, assertCurrent);
  expect(document.url).toBe(url);
  expect(attach).toHaveBeenCalledExactlyOnceWith(34, assertCurrent, epoch);

  await expect(document.execute(
    () => ({ clicked: true }), 'required-grant', { action: 'act', kind: 'click' },
    { assertOperationCurrent: assertCurrent, assertResultCurrent: assertCurrent, onDispatch: dispatch },
  )).resolves.toEqual({ clicked: true, trustedInput: true });
  expect(dispatch).toHaveBeenCalledOnce();
  expect(sendCommand).toHaveBeenCalledWith(
    { targetId: 'shared-debugger-target' }, 'Runtime.evaluate',
    expect.objectContaining({ contextId: 42, expression: expect.stringContaining('original-document') }),
  );
  expect(sendCommand).toHaveBeenCalledWith(
    { targetId: 'shared-debugger-target' }, 'Input.dispatchMouseEvent',
    expect.objectContaining({ type: 'mouseReleased' }),
  );
});

test('refuses to evaluate a page action after the selected document changes', async () => {
  const { transport, sendCommand, changeDocument } = fixture();
  const assertCurrent = () => {};
  const dispatch = vi.fn();
  const document = await transport.reserve(34, {}, assertCurrent);
  sendCommand.mockClear();
  changeDocument();

  await expect(document.execute(
    () => ({ clicked: true }), 'required-grant', { action: 'act', kind: 'click' },
    { assertOperationCurrent: assertCurrent, assertResultCurrent: assertCurrent, onDispatch: dispatch },
  )).rejects.toThrow('The Chrome document changed.');
  expect(dispatch).not.toHaveBeenCalled();
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith(
    { targetId: 'shared-debugger-target' }, 'Page.getFrameTree', {},
  );
});

test('does not dispatch a relay action when the page is no longer eligible after the frame check', async () => {
  const { transport, sendCommand } = fixture();
  const assertCurrent = () => {};
  const dispatch = vi.fn();
  const document = await transport.reserve(34, {}, assertCurrent);
  sendCommand.mockClear();
  const beforeDispatch = vi.fn(async () => {
    throw new Error('The shared Chrome page is no longer available.');
  });

  await expect(document.execute(
    () => ({ clicked: true }), 'required-grant', { action: 'act', kind: 'click' },
    { assertOperationCurrent: assertCurrent, assertResultCurrent: assertCurrent, beforeDispatch, onDispatch: dispatch },
  )).rejects.toThrow('The shared Chrome page is no longer available.');
  expect(beforeDispatch).toHaveBeenCalledOnce();
  expect(dispatch).not.toHaveBeenCalled();
  expect(sendCommand.mock.calls.map(([, method]) => method)).not.toContain('Input.dispatchMouseEvent');
});
