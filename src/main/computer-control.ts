import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserWindow } from 'electron';

import { parseComputerAction, type ComputerAction } from '../../plugins/extensions/computer/actions.js';
import { showComputerFeedback } from './computer-feedback.js';
import type { createComputerExecutor } from './computer-executor.js';

export function computerControl(win: BrowserWindow, executor: ReturnType<typeof createComputerExecutor>, testing: boolean,
  options: () => { zh: boolean; share: boolean }) {
  let active: AbortController | undefined;
  let pending: { id: string; action: ComputerAction } | undefined;

  function reset() {
    active?.abort();
    active = undefined;
    pending = undefined;
    executor.reset();
  }

  async function behind<T>(signal: AbortSignal, work: () => Promise<T>) {
    if (testing) return work();
    if (!win.isFocused() || win.isMinimized()) throw new Error('App inactive');
    const { zh, share } = options();
    const controller = active;
    const close = await showComputerFeedback(zh, share, () => controller?.abort());
    const interrupt = () => controller?.abort();
    try {
      signal.throwIfAborted();
      if (!win.isFocused()) throw new Error('App inactive');
      win.once('restore', interrupt);
      win.minimize();
      await delay(400, undefined, { signal });
      if (!win.isMinimized()) throw new Error('Target unavailable');
      return await work();
    } finally {
      close();
      win.removeListener('restore', interrupt);
      if (!win.isDestroyed() && win.isMinimized()) {
        win.restore();
        win.focus();
      }
    }
  }

  async function prepare(input: unknown) {
    if (active) throw new Error('Computer busy');
    const action = parseComputerAction(input);
    const { signal } = active = new AbortController();
    try {
      const target = action.action === 'screenshot'
        ? await behind(signal, () => executor.prepare(signal)) : executor.target();
      signal.throwIfAborted();
      if (!target) throw new Error('Missing target');
      const id = randomUUID();
      pending = { id, action };
      return { id, path: target, content: JSON.stringify(action, null, 2) };
    } catch (error) {
      if (active?.signal === signal) reset();
      throw error;
    }
  }

  async function execute(id: string) {
    if (!active || pending?.id !== id) throw new Error('Expired approval');
    const { signal } = active;
    const { action } = pending;
    pending = undefined;
    try {
      const result = await behind(signal, () => executor.execute(action, signal));
      signal.throwIfAborted();
      active = undefined;
      return result;
    } catch (error) {
      if (active?.signal === signal) reset();
      throw error;
    }
  }
  function cancel(id: string) {
    if (pending?.id === id) reset();
  }
  return { prepare, execute, reset, cancel };
}
