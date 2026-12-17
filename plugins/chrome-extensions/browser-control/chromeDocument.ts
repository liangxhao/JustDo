import { pageTask, type PageTask } from '../../extensions/browser-control/browserPage.js';
import { chromeApi, type DebugTarget } from './chromeApi.js';
import { chromeAddress, chromeImageLimit, type ChromeDocument, type ChromeImage } from './contract.js';
import { observeTabOpenings } from './chromeTabObservation.js';

type Frame = { id: string; loaderId: string; url: string; urlFragment?: string };
const pageFunction = '(' + pageTask.toString() + ')';
const worldName = 'Shared browser page';
const debuggerTails = new Map<number, Promise<void>>();

function frameUrl(frame: Frame) {
  return chromeAddress(frame.url + (frame.urlFragment ?? ''));
}

async function withAttachedChromeDocument<T>(tabId: number, page: ChromeDocument, assertCurrent: () => Promise<unknown>,
  revoke: () => void, operate: (document: ReturnType<typeof createDocument>) => Promise<T>) {
  const api = chromeApi.debugger;
  const tabTarget = { tabId };
  let target: DebugTarget = tabTarget;
  let attached = false;
  let detached = false;
  const onDetach = (source: DebugTarget, reason: 'target_closed' | 'canceled_by_user') => {
    if (('tabId' in source && source.tabId === tabId) ||
        ('targetId' in source && 'targetId' in target && source.targetId === target.targetId)) {
      detached = true;
      if (reason === 'canceled_by_user') revoke();
    }
  };
  api.onDetach.addListener(onDetach);
  try {
    await assertCurrent();
    await api.attach(tabTarget, '1.3');
    attached = true;
    const response = await api.sendCommand(tabTarget, 'Target.getTargetInfo', {}) as { targetInfo?: { targetId?: string } };
    if (!response.targetInfo?.targetId || detached) throw new Error('Chrome target unavailable');
    target = { targetId: response.targetInfo.targetId };
    const send = <Result>(method: string, params: Record<string, unknown>): Promise<Result> => {
      if (detached) throw new Error('Chrome debugger disconnected');
      return api.sendCommand(target, method, params) as Promise<Result>;
    };
    const frame = await readFrame(send);
    if (frameUrl(frame) !== page.url) throw new Error('Chrome debugger attached to a replacement document');
    await assertCurrent();
    return await operate(createDocument(send, frame, assertCurrent, tabId));
  } finally {
    if (attached && !detached) await api.detach(target).catch(() => {});
    api.onDetach.removeListener(onDetach);
  }
}

export async function withChromeDocument<T>(tabId: number, page: ChromeDocument, assertCurrent: () => Promise<unknown>,
  revoke: () => void, operate: (document: ReturnType<typeof createDocument>) => Promise<T>) {
  const previous = debuggerTails.get(tabId) ?? Promise.resolve();
  const next = previous.then(() => withAttachedChromeDocument(tabId, page, assertCurrent, revoke, operate));
  const tail = next.then(() => {}, () => {});
  debuggerTails.set(tabId, tail);
  try {
    return await next;
  } finally {
    if (debuggerTails.get(tabId) === tail) debuggerTails.delete(tabId);
  }
}

type Send = <Result>(method: string, params: Record<string, unknown>) => Promise<Result>;

async function readFrame(send: Send) {
  const { frameTree } = await send<{ frameTree?: { frame?: Frame } }>('Page.getFrameTree', {});
  const frame = frameTree?.frame;
  if (!frame?.id || !frame.loaderId || typeof frame.url !== 'string') throw new Error('Chrome document unavailable');
  return frame;
}

function createDocument(send: Send, frame: Frame, assertCurrent: () => Promise<unknown>, tabId: number) {
  async function verify() {
    const current = await readFrame(send);
    if (current.loaderId !== frame.loaderId || current.id !== frame.id || frameUrl(current) !== frameUrl(frame)) {
      throw new Error('Chrome document changed');
    }
    await assertCurrent();
  }

  async function evaluate(task: PageTask, markDispatch?: () => void) {
    const { executionContextId } = await send<{ executionContextId?: number }>('Page.createIsolatedWorld', {
      frameId: frame.id, worldName,
    });
    if (!Number.isSafeInteger(executionContextId)) throw new Error('Chrome isolated world unavailable');
    await verify();
    const params = { contextId: executionContextId, returnByValue: true, awaitPromise: true };
    const evaluateInWorld = (expression: string) =>
      send<{ exceptionDetails?: unknown; result?: { value?: unknown } }>('Runtime.evaluate', { ...params, expression });
    const identityKey = 'Symbol.for("browser-control-document")';
    const identity = await evaluateInWorld('globalThis[' + identityKey + '] ??= ' + JSON.stringify(crypto.randomUUID()));
    if (identity.exceptionDetails || typeof identity.result?.value !== 'string') throw new Error('Chrome document identity unavailable');
    await verify();
    const expression = 'globalThis[' + identityKey + '] === ' + JSON.stringify(identity.result.value) +
      ' ? ' + pageFunction + '(' + JSON.stringify({ ...task, background: true, chromeFormValues: true }) + ') : null';
    markDispatch?.();
    const result = await evaluateInWorld(expression);
    if (result.exceptionDetails || typeof result.result?.value !== 'string') return null;
    return result.result.value;
  }

  async function click(task: PageTask, markDispatch: () => void, signal: AbortSignal) {
    const pointResult = await evaluate({ ...task, pointer: true });
    if (!pointResult) return null;
    const { x, y } = JSON.parse(pointResult) as Record<string, unknown>;
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) return null;
    const pointer = { x, y, button: 'left', clickCount: 1 };
    if (Date.now() > task.expires) return null;
    signal.throwIfAborted();
    const tabs = observeTabOpenings(tabId, signal);
    try {
      markDispatch();
      await send('Input.dispatchMouseEvent', { ...pointer, type: 'mousePressed', buttons: 1 });
      // Pointerdown can replace the document. Never release into its replacement.
      await verify();
      await send('Input.dispatchMouseEvent', { ...pointer, type: 'mouseReleased', buttons: 0 });
      const openedTabs = await tabs.read();
      return JSON.stringify({ clicked: true, trustedInput: true, ...(openedTabs.length && { openedTabs }) });
    } finally {
      tabs.dispose();
    }
  }

  async function screenshot(format: 'png' | 'jpeg'): Promise<ChromeImage> {
    const metrics = await send<{
      cssVisualViewport?: { pageX: number; pageY: number; clientWidth: number; clientHeight: number };
    }>('Page.getLayoutMetrics', {});
    const viewport = metrics.cssVisualViewport;
    if (!viewport || !Object.values(viewport).every(Number.isFinite) || viewport.clientWidth <= 0 || viewport.clientHeight <= 0) {
      throw new Error('Chrome viewport unavailable');
    }
    await verify();
    const { pageX, pageY, clientWidth, clientHeight } = viewport;
    const captured = await send<{ data?: string }>('Page.captureScreenshot', {
      format, ...(format === 'jpeg' && { quality: 75 }), captureBeyondViewport: false,
      clip: { x: pageX, y: pageY, width: clientWidth, height: clientHeight, scale: Math.min(1, 1440 / clientWidth, 1080 / clientHeight) },
    });
    await verify();
    if (!captured.data || captured.data.length > chromeImageLimit) throw new Error('Chrome screenshot is too large');
    return { data: captured.data, mimeType: format === 'png' ? 'image/png' : 'image/jpeg' };
  }

  async function fixedExpression(expression: string, markDispatch?: () => void) {
    const { executionContextId } = await send<{ executionContextId?: number }>('Page.createIsolatedWorld', {
      frameId: frame.id, worldName,
    });
    if (!Number.isSafeInteger(executionContextId)) throw new Error('Chrome isolated world unavailable');
    await verify();
    markDispatch?.();
    const result = await send<{ exceptionDetails?: unknown; result?: { value?: unknown } }>('Runtime.evaluate', {
      contextId: executionContextId, expression, returnByValue: true, awaitPromise: true,
    });
    if (result.exceptionDetails) throw new Error('Chrome action failed in the shared document');
    await verify();
    return result.result?.value;
  }

  async function pointerClick(x: number, y: number, onDispatch: () => void) {
    const pointer = { x, y, button: 'left', clickCount: 1 };
    await verify();
    onDispatch();
    await send('Input.dispatchMouseEvent', { ...pointer, type: 'mousePressed', buttons: 1 });
    await verify();
    await send('Input.dispatchMouseEvent', { ...pointer, type: 'mouseReleased', buttons: 0 });
  }

  return { evaluate, click, screenshot, fixedExpression, pointerClick };
}
