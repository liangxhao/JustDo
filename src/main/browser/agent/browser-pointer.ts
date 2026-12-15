import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents } from 'electron';

import { acquireBrowserDebugger } from './browser-debugger.js';

export interface BrowserPointerContext {
  page: WebContents;
  current(): boolean;
  signal?: AbortSignal;
}

export interface BrowserPoint { x: number; y: number }
export type BrowserPointerButton = 'left' | 'right' | 'middle';
export type BrowserPointerModifier = 'alt' | 'control' | 'meta' | 'shift';

interface BrowserCoordinateClick extends BrowserPoint {
  button?: BrowserPointerButton;
  modifiers?: readonly BrowserPointerModifier[];
  doubleClick?: boolean;
  delayMs?: number;
}

type MouseEvent = BrowserPoint & {
  type: 'mouseMoved' | 'mousePressed' | 'mouseReleased';
  button: BrowserPointerButton | 'none';
  buttons: number;
  modifiers?: number;
  clickCount?: number;
};

const buttonBits = { left: 1, right: 2, middle: 4 };
const modifierBits = { alt: 1, control: 2, meta: 4, shift: 8 };
const activePointers = new WeakSet<WebContents>();
const pointerTimeoutMs = 5000;

function notDispatched(message: string) {
  return Object.assign(new Error(message), { code: 'BROWSER_NOT_DISPATCHED' });
}

const stale = () => notDispatched('The approved browser page or pointer gesture is no longer available.');
const unknown = () => Object.assign(new Error('The browser did not confirm the pointer gesture. Check the page before retrying.'),
  { code: 'TOOL_OUTCOME_UNKNOWN' });

async function gesture<T>(
  { page, current, signal }: BrowserPointerContext,
  points: readonly BrowserPoint[],
  send: (dispatch: (event: MouseEvent) => Promise<void>) => Promise<T>,
) {
  if (signal?.aborted || page.isDestroyed() || !current() || activePointers.has(page)) throw stale();
  const url = page.getURL();
  const lease = acquireBrowserDebugger(page);
  const expires = performance.now() + pointerTimeoutMs;
  let dispatched = false;
  let cancel!: () => void;
  const interrupted = new Promise<never>((_, reject) => { cancel = () => reject(stale()); });
  const timer = setTimeout(cancel, pointerTimeoutMs);
  signal?.addEventListener('abort', cancel, { once: true });
  activePointers.add(page);

  function assertCurrent() {
    if (signal?.aborted || performance.now() >= expires || !lease.active() || !current() || page.getURL() !== url) throw stale();
  }

  async function run() {
    assertCurrent();
    const { cssVisualViewport: viewport } = await lease.session.sendCommand('Page.getLayoutMetrics') as {
      cssVisualViewport?: { clientWidth: number; clientHeight: number };
    };
    assertCurrent();
    if (!viewport || !Number.isFinite(viewport.clientWidth) || !Number.isFinite(viewport.clientHeight) ||
        points.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y) ||
          x < 0 || y < 0 || x >= viewport.clientWidth || y >= viewport.clientHeight)) {
      throw notDispatched('Browser pointer coordinates must be within the current viewport.');
    }
    return send(async event => {
      assertCurrent();
      dispatched = true;
      await lease.session.sendCommand('Input.dispatchMouseEvent', event);
      assertCurrent();
    });
  }

  try { return await Promise.race([run(), interrupted]); }
  catch (error) {
    if (dispatched) throw unknown();
    if (error instanceof Error && 'code' in error && error.code === 'BROWSER_NOT_DISPATCHED') throw error;
    throw stale();
  } finally {
    activePointers.delete(page);
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    lease.release();
  }
}

export function clickBrowserCoordinates(context: BrowserPointerContext, click: BrowserCoordinateClick) {
  const { x, y, button = 'left', modifiers: keys = [], doubleClick, delayMs = 0 } = click;
  const point = { x, y };
  const modifiers = keys.reduce((bits, key) => bits | modifierBits[key], 0);
  const holdMs = Math.max(0, Math.min(Math.floor(delayMs), 1000));
  return gesture(context, [point], async dispatch => {
    await dispatch({ ...point, type: 'mouseMoved', button: 'none', buttons: 0, modifiers });
    for (let clickCount = 1; clickCount <= (doubleClick ? 2 : 1); clickCount++) {
      await dispatch({ ...point, type: 'mousePressed', button, buttons: buttonBits[button], modifiers, clickCount });
      if (holdMs) await delay(holdMs, undefined, { signal: context.signal });
      await dispatch({ ...point, type: 'mouseReleased', button, buttons: 0, modifiers, clickCount });
    }
    return { clicked: point };
  });
}

export function dragBrowserPointer(context: BrowserPointerContext, drag: { start: BrowserPoint; end: BrowserPoint }) {
  const start = { x: drag.start.x, y: drag.start.y };
  const end = { x: drag.end.x, y: drag.end.y };
  const steps = 10;
  return gesture(context, [start, end], async dispatch => {
    await dispatch({ ...start, type: 'mouseMoved', button: 'none', buttons: 0 });
    await dispatch({ ...start, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
    await delay(50, undefined, { signal: context.signal });
    for (let step = 1; step <= steps; step++) {
      const fraction = step / steps;
      const x = start.x + (end.x - start.x) * fraction;
      const y = start.y + (end.y - start.y) * fraction;
      // Chromium starts native HTML drag-and-drop only when the held button is set on the move event.
      await dispatch({ x, y, type: 'mouseMoved', button: 'left', buttons: 1 });
      await delay(16, undefined, { signal: context.signal });
    }
    await dispatch({ ...end, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
    return { dragged: { start, end } };
  });
}
