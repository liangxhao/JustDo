import { expect, test, vi } from 'vitest';

import { createDesktopBrowserDocumentTransport } from '../conversation-overlay/modules/desktop-browser-document.js';

const url = 'https://example.test/current';

const fixture = () => {
  let loaderId = 'original-loader';
  let evaluated = false;
  const sendCommand = vi.fn(async (_target: object, method: string) => {
    switch (method) {
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'main-frame', loaderId } } };
      case 'Page.createIsolatedWorld':
        return { executionContextId: 42 };
      case 'Runtime.evaluate':
        if (evaluated) return { result: { value: { clicked: true } } };
        evaluated = true;
        return { result: { value: { url, token: 'original-document' } } };
      default:
        throw new Error(`Unexpected debugger operation: ${method}`);
    }
  });
  const attach = vi.fn(async () => ({ targetId: 'shared-debugger-target', assertCurrent: () => {} }));
  const transport = createDesktopBrowserDocumentTransport({
    chromeApi: { debugger: { sendCommand } },
    getRelayOwner: () => ({ attach }),
  });
  return {
    transport, sendCommand, attach,
    changeDocument: () => { loaderId = 'next-loader'; },
  };
};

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
  )).resolves.toEqual({ clicked: true });
  expect(dispatch).toHaveBeenCalledOnce();
  expect(sendCommand).toHaveBeenLastCalledWith(
    { targetId: 'shared-debugger-target' },
    'Runtime.evaluate',
    expect.objectContaining({ contextId: 42, expression: expect.stringContaining('original-document') }),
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
    expect(sendCommand).toHaveBeenCalledExactlyOnceWith(
      { targetId: 'shared-debugger-target' }, 'Page.getFrameTree', {},
    );
    throw new Error('The shared Chrome page is no longer available.');
  });

  await expect(document.execute(
    () => ({ clicked: true }), 'required-grant', { action: 'act', kind: 'click' },
    { assertOperationCurrent: assertCurrent, assertResultCurrent: assertCurrent, beforeDispatch, onDispatch: dispatch },
  )).rejects.toThrow('The shared Chrome page is no longer available.');
  expect(beforeDispatch).toHaveBeenCalledOnce();
  expect(dispatch).not.toHaveBeenCalled();
  expect(sendCommand).toHaveBeenCalledOnce();
});
