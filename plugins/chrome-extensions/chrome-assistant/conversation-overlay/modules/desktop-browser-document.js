const WORLD_NAME = 'Shared browser page';
const DOCUMENT_KEY = 'shared-browser-document';
const MAX_IMAGE_LENGTH = Math.ceil((5 * 1024 * 1024) / 3) * 4;

async function readFrame(send) {
  const frame = (await send('Page.getFrameTree', {}))?.frameTree?.frame;
  if (typeof frame?.id !== 'string' || typeof frame.loaderId !== 'string' || !frame.loaderId)
    throw new Error('The Chrome document identity is unavailable.');
  return frame;
}

async function assertFrame(send, frame) {
  const current = await readFrame(send);
  if (current.id !== frame.id || current.loaderId !== frame.loaderId)
    throw new Error('The Chrome document changed.');
  return current;
}

async function screenshotViewport(send, format, beforeCapture) {
  const { cssVisualViewport: viewport } = await send('Page.getLayoutMetrics', {});
  const { pageX, pageY, clientWidth, clientHeight } = viewport ?? {};
  if (![pageX, pageY, clientWidth, clientHeight].every(Number.isFinite) ||
      clientWidth <= 0 || clientHeight <= 0)
    throw new Error('The Chrome viewport is unavailable.');
  await beforeCapture?.();
  const scale = Math.min(1, 1440 / clientWidth, 1080 / clientHeight);
  const result = await send('Page.captureScreenshot', {
    format, ...(format === 'jpeg' ? { quality: 75 } : {}),
    captureBeyondViewport: false,
    clip: { x: pageX, y: pageY, width: clientWidth, height: clientHeight, scale },
  });
  if (typeof result?.data !== 'string' || !result.data || result.data.length > MAX_IMAGE_LENGTH)
    throw new Error('Chrome did not return a viewport image within the screenshot size limit.');
  return { type: 'image', data: result.data, mimeType: `image/${format}` };
}

function evaluationValue(result) {
  if (result?.exceptionDetails)
    throw new Error('The Chrome action could not complete in the shared document.');
  return result?.result?.value;
}

async function dispatchPointerClick(prepared, send, assertDocument, confirm, onDispatch) {
  if (prepared?.error) return prepared;
  if (typeof prepared?.pointerToken !== 'string')
    throw new Error('Chrome did not locate the control in the current document.');
  await assertDocument();
  const confirmed = await confirm(prepared.pointerToken);
  if (confirmed?.error) return confirmed;
  const { x, y } = confirmed?.point ?? {};
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new Error('Chrome did not locate the control in the current document.');
  const pointer = { x, y, button: 'left', clickCount: 1 };
  // Send immediately after validating the pinned node and its current hit point.
  await send('Input.dispatchMouseEvent', { ...pointer, type: 'mousePressed', buttons: 1 }, onDispatch);
  // A pointerdown handler can navigate. Do not release into its replacement document.
  await assertDocument();
  await send('Input.dispatchMouseEvent', { ...pointer, type: 'mouseReleased', buttons: 0 });
  return { clicked: true, trustedInput: true };
}

// Chrome admits one native debugger client per extension and tab. A temporary
// capture must release that client before a relay acquisition can take over.
export function coordinateBrowserDebugger(relayDebugger, policy) {
  const tails = new Map();
  const temporaryCleanups = new Map();
  const runWithTabDebugger = (tabId, run) => {
    const prior = tails.get(tabId) ?? Promise.resolve();
    const perform = async () => {
      const release = temporaryCleanups.get(tabId);
      if (release) await release();
      return run();
    };
    const pending = prior.then(perform, perform);
    tails.set(tabId, pending);
    const release = () => {
      if (tails.get(tabId) === pending) tails.delete(tabId);
    };
    void pending.then(release, release);
    return pending;
  };
  return {
    ...relayDebugger,
    runWithTabDebugger,
    trackTemporaryCleanup(tabId, detach) {
      const clear = () => {
        if (temporaryCleanups.get(tabId) === release) temporaryCleanups.delete(tabId);
      };
      const release = async () => {
        await detach();
        clear();
      };
      temporaryCleanups.set(tabId, release);
      return { clear, release };
    },
    createOwner(connectionIsCurrent) {
      const owner = relayDebugger.createOwner(connectionIsCurrent);
      return {
        ...owner,
        attach(tabId, assertCurrent, epoch = policy.capture(tabId)) {
          return runWithTabDebugger(tabId, () => owner.attach(tabId, assertCurrent, epoch));
        },
      };
    },
  };
}

export function createDesktopBrowserDocumentTransport({ chromeApi = chrome, getRelayOwner, relayDebugger }) {
  async function withSidePanelDebugger({ tabId, assertCurrent, assertGrantedDocument }, perform) {
    const debuggerApi = chromeApi.debugger;
    const tabTarget = { tabId };
    const targetForAttachment = async () => {
      // A tab can have multiple page targets during prerendering. Use the target Chrome actually attached.
      const { targetInfo } = await debuggerApi.sendCommand(tabTarget, 'Target.getTargetInfo', {});
      if (typeof targetInfo?.targetId !== 'string' || !targetInfo.targetId)
        throw new Error('The Chrome page target could not be identified.');
      return { targetId: targetInfo.targetId };
    };
    const operate = async (target, assertAttached) => {
      const send = async (method, params, assertOperationCurrent = assertCurrent, assertResultCurrent = assertOperationCurrent, onDispatch) => {
        assertOperationCurrent();
        assertAttached();
        onDispatch?.();
        const response = await debuggerApi.sendCommand(target, method, params);
        assertResultCurrent?.();
        assertAttached();
        return response;
      };
      const frame = await readFrame(send);
      const verify = async () => {
        const href = await assertGrantedDocument();
        const current = await assertFrame(send, frame);
        if (current.url?.split('#', 1)[0] !== href.split('#', 1)[0])
          throw new Error('The Chrome debugger is connected to a different page.');
      };
      return perform(send, frame, verify);
    };
    return relayDebugger.runWithTabDebugger(tabId, async () => {
      assertCurrent();
      const existing = relayDebugger.attachments.get(tabId);
      if (existing && !existing.retired) {
        const assertAttached = getRelayOwner()?.capture(tabId);
        if (!assertAttached) throw new Error('The Chrome connection is unavailable.');
        return operate({ targetId: existing.targetId }, assertAttached);
      }
      // A previous relay owner can retire without waiting for physical detach.
      if (existing) await relayDebugger.detach(tabId);
      let detached = false;
      let target = tabTarget;
      let cleanup;
      const onDetach = source => {
        if (source.tabId !== tabId && (!target.targetId || source.targetId !== target.targetId)) return;
        detached = true;
        cleanup?.clear();
        debuggerApi.onDetach.removeListener(onDetach);
      };
      const assertAttached = () => {
        if (detached) throw new Error('The temporary Chrome debugger connection was closed.');
      };
      debuggerApi.onDetach.addListener(onDetach);
      try {
        await assertGrantedDocument();
        assertCurrent();
        await debuggerApi.attach(tabTarget, '1.3');
        cleanup = relayDebugger.trackTemporaryCleanup(tabId, async () => {
          if (detached) return;
          try {
            await debuggerApi.detach(target);
          } catch (error) {
            // Only an exact target lookup can prove the Chrome client is gone.
            const { targetId } = target;
            if (!detached && !(targetId && (
              error?.message === 'No target with given id ' + targetId + '.' ||
              error?.message === 'Debugger is not attached to the target with id: ' + targetId + '.'
            ))) throw error;
          }
          if (!detached) debuggerApi.onDetach.removeListener(onDetach);
        });
        assertAttached();
        target = await targetForAttachment();
        return await operate(target, assertAttached);
      } finally {
        if (cleanup) await cleanup.release();
        else if (!detached) debuggerApi.onDetach.removeListener(onDetach);
      }
    });
  }

  return {
    isRelayConnected: () => getRelayOwner()?.isCurrent() === true,

    async screenshotSidePanel({ format, ...options }) {
      return withSidePanelDebugger(options, async (send, frame, verify) => {
        const image = await screenshotViewport(send, format, verify);
        await assertFrame(send, frame);
        return image;
      });
    },

    async clickSidePanel({ onDispatch, assertResultCurrent, ...options }, prepare, confirm) {
      return withSidePanelDebugger(options, async (send, frame, verify) => {
        await verify();
        const prepared = await prepare();
        return dispatchPointerClick(prepared,
          (method, params, markDispatch) => send(method, params, options.assertCurrent, assertResultCurrent, markDispatch),
          () => assertFrame(send, frame), confirm, onDispatch);
      });
    },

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
        assertResultCurrent?.();
        attachment.assertCurrent();
        return result;
      };
      const frame = await readFrame((method, params) => send(method, params, assertCurrent));
      const world = await send('Page.createIsolatedWorld', {
        frameId: frame.id, worldName: WORLD_NAME,
      }, assertCurrent);
      if (!Number.isSafeInteger(world?.executionContextId))
        throw new Error('The Chrome document could not be prepared.');
      const evaluate = async (expression, assertOperationCurrent, assertResultCurrent, onDispatch, awaitPromise) => {
        const result = await send('Runtime.evaluate', {
          contextId: world.executionContextId, expression, returnByValue: true,
          ...(awaitPromise ? { awaitPromise: true } : {}),
        }, assertOperationCurrent, assertResultCurrent, onDispatch);
        return evaluationValue(result);
      };
      const key = `Symbol.for(${JSON.stringify(DOCUMENT_KEY)})`;
      const identity = await evaluate(`({
        url: location.href,
        token: globalThis[${key}] ??= ${JSON.stringify(crypto.randomUUID())}
      })`, assertCurrent);
      if (typeof identity?.url !== 'string' || typeof identity.token !== 'string')
        throw new Error('The Chrome document identity is unavailable.');
      const assertDocument = assertOperationCurrent =>
        assertFrame((method, params) => send(method, params, assertOperationCurrent), frame);
      await assertDocument(assertCurrent);
      return {
        url: identity.url,
        async screenshot(format, assertOperationCurrent, beforeCapture) {
          await assertDocument(assertOperationCurrent);
          const image = await screenshotViewport(
            (method, params) => send(method, params, assertOperationCurrent), format, beforeCapture,
          );
          await assertDocument(assertOperationCurrent);
          return image;
        },
        async execute(pageAction, grantId, command, {
          assertOperationCurrent, assertResultCurrent, beforeDispatch, onDispatch,
        }) {
          await assertDocument(assertOperationCurrent);
          // A recycled numeric context must still match the old isolated document
          // before the fixed page action can run. Tool arguments are data only.
          const sameDocument = `globalThis[${key}] === ${JSON.stringify(identity.token)}`;
          const expression = pageCommand => `(${sameDocument})
            ? (${pageAction})(${JSON.stringify(grantId)}, ${JSON.stringify(pageCommand)})
            : { error: 'The Chrome document changed.' }`;
          if (command.kind === 'click') {
            const prepared = await evaluate(
              expression({ ...command, preparePointer: true }), assertOperationCurrent);
            const confirm = async pointerToken => {
              if (beforeDispatch) await beforeDispatch();
              return evaluate(expression({ action: 'act', kind: 'click', pointerToken }), assertOperationCurrent);
            };
            return dispatchPointerClick(prepared,
              (method, params, markDispatch) => send(method, params, assertOperationCurrent, assertResultCurrent, markDispatch),
              () => assertDocument(assertOperationCurrent), confirm, onDispatch);
          }
          if (beforeDispatch) await beforeDispatch();
          return evaluate(expression(command),
            assertOperationCurrent, assertResultCurrent, onDispatch, command.kind === 'wait');
        },
      };
    },
  };
}
