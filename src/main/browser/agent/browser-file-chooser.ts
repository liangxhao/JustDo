import { randomUUID } from 'node:crypto';
import type { Debugger, Event, WebContents } from 'electron';

import { acquireBrowserDebugger } from './browser-debugger.js';
import type { BrowserFileContext } from './browser-file-operations.js';
import type { BrowserWorkspaceInputs } from './browser-workspace-files.js';

const chooserLifetime = 30_000;
const eventSettleTime = 75;
const debuggerTimeout = 1000;

type Identity = { runId: string; scope: string; targetId: string };
type Context = BrowserFileContext & Identity;
type Mode = 'selectSingle' | 'selectMultiple';
type PublicChooser = { id: string; pending: true; mode: Mode; timeoutMs: number };
type Choice = { backendNodeId: number; mode: Mode };
type Pending = {
  context: Context;
  id: string;
  expiresAt: number;
  choice: Choice;
  lease: ReturnType<typeof acquireBrowserDebugger>;
  retire(): void;
};

const choosers = new WeakMap<WebContents, Pending>();

function staleChooser() {
  return Object.assign(new Error('The approved page or pending file chooser changed.'), { code: 'BROWSER_NOT_DISPATCHED' });
}

function current(context: BrowserFileContext) {
  return !context.signal?.aborted && !context.page.isDestroyed() && context.current();
}

function send<T>(debuggerSession: Debugger, method: string, params?: object): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    debuggerSession.sendCommand(method, params) as Promise<T>,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(staleChooser()), debuggerTimeout); }),
  ]).finally(() => clearTimeout(timer));
}

function active(page: WebContents) {
  const entry = choosers.get(page);
  if (!entry) return;
  if (entry.expiresAt <= Date.now() || !entry.lease.active() || !current(entry.context)) {
    entry.retire();
    return;
  }
  return entry;
}

export function pendingBrowserChooser(page: WebContents): PublicChooser | undefined {
  const entry = active(page);
  if (entry) return { id: entry.id, pending: true, mode: entry.choice.mode, timeoutMs: Math.max(0, entry.expiresAt - Date.now()) };
}

function retain(context: Context, choice: Choice, lease: Pending['lease']) {
  const { page, signal } = context;
  const entry: Pending = {
    context, id: randomUUID(), expiresAt: Date.now() + chooserLifetime, choice, lease,
    retire() {
      if (choosers.get(page) !== entry) return;
      choosers.delete(page);
      clearTimeout(timer);
      signal?.removeEventListener('abort', entry.retire);
      page.off('destroyed', entry.retire);
      page.off('did-start-navigation', entry.retire);
      lease.session.off('detach', entry.retire);
      lease.release();
    },
  };
  const timer = setTimeout(entry.retire, chooserLifetime);
  timer.unref();
  choosers.set(page, entry);
  signal?.addEventListener('abort', entry.retire, { once: true });
  page.once('destroyed', entry.retire);
  page.once('did-start-navigation', entry.retire);
  lease.session.once('detach', entry.retire);
  return pendingBrowserChooser(page);
}

/** Only intercept native choosers while a separately approved agent action is dispatched. */
export async function observeBrowserChooser<T>(context: Context, dispatch: () => Promise<T>) {
  if (!current(context) || active(context.page)) throw staleChooser();
  const lease = acquireBrowserDebugger(context.page);
  const { session } = lease;
  let frameId: string | undefined;
  let dispatched = false;
  let intercept = false;
  let observed = false;
  let choice: Choice | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let received!: () => void;
  const chooserEvent = new Promise<void>(resolve => { received = resolve; });
  function receive(_event: Event, method: string, raw: unknown) {
    if (!dispatched || observed || method !== 'Page.fileChooserOpened' || !raw || typeof raw !== 'object') return;
    observed = true;
    const { frameId: origin, backendNodeId, mode } = raw as { frameId?: unknown; backendNodeId?: number; mode?: unknown };
    if (current(context) && origin === frameId && Number.isSafeInteger(backendNodeId) && backendNodeId! > 0 &&
        (mode === 'selectSingle' || mode === 'selectMultiple')) choice = { backendNodeId: backendNodeId!, mode };
    received();
  }
  let retained = false;
  try {
    const result = await send<{ frameTree: { frame: { id: string } } }>(session, 'Page.getFrameTree');
    if (!lease.active() || !current(context)) throw staleChooser();
    frameId = result.frameTree.frame.id;
    session.on('message', receive);
    intercept = true;
    await send(session, 'Page.setInterceptFileChooserDialog', { enabled: true });
    if (!lease.active() || !current(context)) throw staleChooser();
    dispatched = true;
    const output = await dispatch();
    // Input acknowledgement may reach Main just before the native chooser event.
    if (!observed && lease.active() && current(context)) await Promise.race([
      chooserEvent, new Promise<void>(resolve => { settleTimer = setTimeout(resolve, eventSettleTime); }),
    ]);
    const restored = lease.active() && await send(session, 'Page.setInterceptFileChooserDialog', { enabled: false })
      .then(() => true, () => false);
    intercept = !restored;
    const fileChooser = choice && restored && current(context) ? retain(context, choice, lease) : undefined;
    retained = !!fileChooser;
    return { output, fileChooser, chooserUnavailable: observed && !fileChooser };
  } finally {
    clearTimeout(settleTimer);
    session.off('message', receive);
    if (intercept && lease.active())
      await send(session, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
    if (!retained) lease.release();
  }
}

export async function completeBrowserChooser(context: Context, id: string, inputs: BrowserWorkspaceInputs) {
  const entry = active(context.page);
  const assertCurrent = () => {
    if (!entry || entry.id !== id || entry.context.scope !== context.scope ||
        entry.context.targetId !== context.targetId || entry.context.runId !== context.runId ||
        active(context.page) !== entry || !current(context)) throw staleChooser();
  };
  assertCurrent();
  const { choice, lease } = entry!;
  const { session } = lease;
  if (choice.mode === 'selectSingle' && inputs.paths.length !== 1)
    throw Object.assign(new Error('The pending browser file chooser accepts one file.'), { code: 'BROWSER_FILE_UNAVAILABLE' });
  let objectId: string | undefined;
  try {
    const node = await send<{ object?: { objectId?: string } }>(session, 'DOM.resolveNode', { backendNodeId: choice.backendNodeId });
    objectId = node.object?.objectId;
    assertCurrent();
    if (!objectId) throw staleChooser();
    const valid = await send<{ result?: { value?: boolean } }>(session, 'Runtime.callFunctionOn', {
      objectId, returnByValue: true, arguments: [{ value: inputs.paths.length }],
      functionDeclaration: 'function(count) { return this.isConnected && this.type === "file" && ' +
        '!this.matches(":disabled") && !this.webkitdirectory && (this.multiple || count === 1); }',
    });
    if (valid.result?.value !== true) throw staleChooser();
    const files = inputs.resolve();
    assertCurrent();
    try {
      await send(session, 'DOM.setFileInputFiles', { objectId, files });
      assertCurrent();
    } catch {
      throw Object.assign(new Error('Could not confirm file input assignment.'), { code: 'TOOL_OUTCOME_UNKNOWN' });
    }
    return { ok: true, armed: false, completed: true, paths: inputs.paths };
  } finally {
    if (objectId && lease.active()) await send(session, 'Runtime.releaseObject', { objectId }).catch(() => {});
    entry?.retire();
  }
}
