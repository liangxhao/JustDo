const WORLD_NAME = 'Shared browser page';
const DOCUMENT_KEY = 'shared-browser-document';

export function createDesktopBrowserDocumentTransport({ chromeApi = chrome, getRelayOwner }) {
  return {
    async reserve(tabId, epoch, assertCurrent) {
      const owner = getRelayOwner();
      if (!owner) throw new Error('The Chrome connection is unavailable.');
      // Use the existing relay owner so a separate attachment cannot take over a shared tab.
      const attachment = await owner.attach(tabId, assertCurrent, epoch);
      const target = { targetId: attachment.targetId };
      const send = async (
        method, params, assertOperationCurrent, assertResultCurrent = assertOperationCurrent, onDispatch,
      ) => {
        assertOperationCurrent();
        attachment.assertCurrent();
        onDispatch?.();
        const result = await chromeApi.debugger.sendCommand(target, method, params);
        assertResultCurrent();
        attachment.assertCurrent();
        return result;
      };
      const readFrame = async assertOperationCurrent => {
        const result = await send('Page.getFrameTree', {}, assertOperationCurrent);
        const frame = result?.frameTree?.frame;
        if (typeof frame?.id !== 'string' || typeof frame.loaderId !== 'string' || !frame.loaderId)
          throw new Error('The Chrome document identity is unavailable.');
        return frame;
      };
      const frame = await readFrame(assertCurrent);
      const world = await send('Page.createIsolatedWorld', {
        frameId: frame.id, worldName: WORLD_NAME,
      }, assertCurrent);
      if (!Number.isSafeInteger(world?.executionContextId))
        throw new Error('The Chrome document could not be prepared.');
      const evaluate = async (expression, assertOperationCurrent, assertResultCurrent, onDispatch) => {
        const result = await send('Runtime.evaluate', {
          contextId: world.executionContextId, expression, returnByValue: true,
        }, assertOperationCurrent, assertResultCurrent, onDispatch);
        if (result?.exceptionDetails)
          throw new Error('The Chrome action could not complete in the shared document.');
        return result?.result?.value;
      };
      const key = `Symbol.for(${JSON.stringify(DOCUMENT_KEY)})`;
      const identity = await evaluate(`({
        url: location.href,
        token: globalThis[${key}] ??= ${JSON.stringify(crypto.randomUUID())}
      })`, assertCurrent);
      if (typeof identity?.url !== 'string' || typeof identity.token !== 'string')
        throw new Error('The Chrome document identity is unavailable.');
      const assertDocument = async assertOperationCurrent => {
        const current = await readFrame(assertOperationCurrent);
        if (current.id !== frame.id || current.loaderId !== frame.loaderId)
          throw new Error('The Chrome document changed.');
      };
      await assertDocument(assertCurrent);
      return {
        url: identity.url,
        async execute(pageAction, grantId, command, {
          assertOperationCurrent, assertResultCurrent, beforeDispatch, onDispatch,
        }) {
          await assertDocument(assertOperationCurrent);
          if (beforeDispatch) await beforeDispatch();
          // A recycled numeric context must still match the old isolated document
          // before the fixed page action can run. Tool arguments are data only.
          return evaluate(`(() => {
            if (globalThis[${key}] !== ${JSON.stringify(identity.token)})
              return { error: 'The Chrome document changed.' };
            return (${pageAction})(${JSON.stringify(grantId)}, ${JSON.stringify(command)});
          })()`, assertOperationCurrent, assertResultCurrent, onDispatch);
        },
      };
    },
  };
}
