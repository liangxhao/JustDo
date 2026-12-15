import { randomUUID } from 'node:crypto';
import type { Debugger, Event, WebContents } from 'electron';

import { acquireBrowserDebugger } from './browser-debugger.js';

export interface BrowserDialogContext {
  page: WebContents;
  current(): boolean;
  signal?: AbortSignal;
}

export interface BrowserDialogResponse {
  dialogId?: string;
  accept: boolean;
  promptText?: string;
  timeoutMs?: number;
}

const dialogTypes = ['alert', 'confirm', 'prompt', 'beforeunload'] as const;
type DialogType = typeof dialogTypes[number];

export interface BrowserDialogInfo {
  id: string;
  type: DialogType;
  message: string;
  defaultPrompt?: string;
}

interface ArmedDialog {
  context: BrowserDialogContext;
  response: BrowserDialogResponse;
  retire(): void;
}

interface DialogCapture {
  context: BrowserDialogContext;
  info?: BrowserDialogInfo;
  answer(context: BrowserDialogContext, response: BrowserDialogResponse): Promise<void>;
  close(): Promise<void>;
}

const dialogLifetime = 30_000;
const debuggerTimeout = 5000;

function staleDialog() {
  return Object.assign(new Error('The approved browser page or dialog changed.'), { code: 'BROWSER_NOT_DISPATCHED' });
}

function unconfirmedDialog() {
  return Object.assign(new Error('Chrome did not confirm the JavaScript dialog response.'), { code: 'TOOL_OUTCOME_UNKNOWN' });
}

function isCurrent({ page, current, signal }: BrowserDialogContext) {
  return !signal?.aborted && !page.isDestroyed() && current();
}

function cleanText(value: unknown) {
  return typeof value === 'string' ? value.slice(0, 4000).replace(/[\p{Cc}\p{Cf}]/gu, ' ') : '';
}

function blockedByDialog(info: BrowserDialogInfo) {
  return { blockedByDialog: true as const, browserState: { dialogs: { pending: [info], recent: [] } } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((deliver, fail) => { resolve = deliver; reject = fail; });
  return { promise, resolve, reject };
}

async function send<T>(session: Debugger, command: string, params?: object) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      session.sendCommand(command, params) as Promise<T>,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(unconfirmedDialog()), debuggerTimeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createBrowserDialogs() {
  let armed: ArmedDialog | undefined;
  let capture: DialogCapture | undefined;
  let retiring: Promise<void> | undefined;

  function pending(page: WebContents) {
    const active = capture;
    if (!active || active.context.page !== page || !active.info) return;
    if (!isCurrent(active.context)) {
      void active.close();
      return;
    }
    return active.info;
  }

  async function respond(context: BrowserDialogContext, response: BrowserDialogResponse) {
    if (!isCurrent(context)) throw staleDialog();
    const info = pending(context.page);
    if (response.dialogId !== undefined) {
      const active = capture;
      if (!active || info?.id !== response.dialogId) throw staleDialog();
      try { await active.answer(context, response); }
      finally { if (!active.info || active.info.id === info.id) await active.close(); }
      return { ok: true, dialogId: info.id };
    }
    if (info) throw staleDialog();
    armed?.retire();
    const { page, signal } = context;
    const entry: ArmedDialog = {
      context, response,
      retire() {
        if (armed !== entry) return;
        armed = undefined;
        clearTimeout(timer);
        signal?.removeEventListener('abort', entry.retire);
        page.off('destroyed', entry.retire);
      },
    };
    const timeoutMs = Math.max(500, Math.min(response.timeoutMs ?? dialogLifetime, 120_000));
    const timer = setTimeout(entry.retire, timeoutMs);
    timer.unref();
    armed = entry;
    signal?.addEventListener('abort', entry.retire, { once: true });
    page.once('destroyed', entry.retire);
    return { ok: true, armed: true, timeoutMs };
  }

  async function around<T>(context: BrowserDialogContext, dispatch: () => Promise<T>) {
    if (!isCurrent(context)) throw staleDialog();
    const previous = pending(context.page);
    if (previous) return blockedByDialog(previous);
    await capture?.close();
    await retiring;
    if (!isCurrent(context)) throw staleDialog();

    const { page, signal } = context;
    const expectedUrl = page.getURL();
    const lease = acquireBrowserDebugger(page);
    const { session } = lease;
    let frameId: string | undefined;
    let closing: Promise<void> | undefined;
    let dialogOpen = false;
    let answering = false;
    let dispatched = false;
    let enabled = false;
    let answered: Promise<void> | undefined;
    let timer: NodeJS.Timeout | undefined;
    let retainPending = false;
    const observed = deferred<ReturnType<typeof blockedByDialog>>();

    const entry: DialogCapture = {
      context,
      async answer(invocation, response) {
        const info = entry.info;
        if (!info || info.id !== response.dialogId || !dialogOpen || answering || closing ||
            !lease.active() || !isCurrent(context) || !isCurrent(invocation)) throw staleDialog();
        answering = true;
        try {
          await send(session, 'Page.handleJavaScriptDialog', {
            accept: response.accept,
            ...(response.accept && info.type === 'prompt' && response.promptText !== undefined && { promptText: response.promptText }),
          });
        } catch { throw unconfirmedDialog(); }
        finally { answering = false; }
        if (entry.info?.id === info.id) dialogOpen = false;
        if (!isCurrent(context) || !isCurrent(invocation)) throw unconfirmedDialog();
      },
      close() {
        if (closing) return closing;
        if (capture === entry) capture = undefined;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        page.off('destroyed', abort);
        session.off('message', receive);
        session.off('detach', abort);
        closing = Promise.resolve().then(async () => {
          if (dialogOpen && lease.active()) {
            await send(session, 'Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
          }
          if (enabled && lease.active()) {
            await send(session, 'Page.disable').catch(() => {});
          }
          lease.release();
        });
        const release = closing;
        retiring = release;
        void release.finally(() => { if (retiring === release) retiring = undefined; }).catch(() => {});
        return release;
      },
    };
    capture = entry;

    function abort() {
      observed.reject(dispatched ? unconfirmedDialog() : staleDialog());
      void entry.close();
    }

    function receive(_event: Event, method: string, raw: unknown) {
      if (method === 'Page.javascriptDialogClosed') {
        dialogOpen = false;
        entry.info = undefined;
        clearTimeout(timer);
        if (retainPending && !answering) void entry.close();
        return;
      }
      if (method !== 'Page.javascriptDialogOpening' || !raw || typeof raw !== 'object') return;
      const value = raw as { url?: unknown; frameId?: unknown; type?: unknown; message?: unknown; defaultPrompt?: unknown };
      const type = dialogTypes.find(candidate => candidate === value.type);
      dialogOpen = true;
      if (!dispatched || !isCurrent(context) || value.frameId !== frameId || value.url !== expectedUrl || !type) {
        void send(session, 'Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
        return;
      }
      const info: BrowserDialogInfo = {
        id: randomUUID(), type, message: cleanText(value.message),
        ...(type === 'prompt' && { defaultPrompt: cleanText(value.defaultPrompt) }),
      };
      entry.info = info;
      const next = armed;
      if (next?.context.page === page && isCurrent(next.context)) {
        next.retire();
        answered = entry.answer(next.context, { ...next.response, dialogId: info.id });
        void answered.catch(observed.reject);
        return;
      }
      retainPending = true;
      timer = setTimeout(() => { void entry.close(); }, dialogLifetime);
      timer.unref();
      observed.resolve(blockedByDialog(info));
    }

    signal?.addEventListener('abort', abort, { once: true });
    page.once('destroyed', abort);
    session.once('detach', abort);
    session.on('message', receive);
    const run = async () => {
      const result = await send<{ frameTree: { frame: { id: string } } }>(session, 'Page.getFrameTree');
      if (closing || !isCurrent(context)) throw staleDialog();
      frameId = result.frameTree.frame.id;
      enabled = true;
      await send(session, 'Page.enable');
      if (closing || !isCurrent(context)) throw staleDialog();
      dispatched = true;
      const output = await dispatch();
      if (answered) await answered;
      return output;
    };
    try {
      return await Promise.race([observed.promise, run()]);
    } finally {
      if (!retainPending) await entry.close();
    }
  }

  return {
    pending, respond, around,
    async dispose() {
      armed?.retire();
      await capture?.close();
      await retiring;
    },
  };
}
