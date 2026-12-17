import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { DownloadItem, Event, WebContents } from 'electron';

import { webAddress } from '../../../shared/network/web-address.js';
import { remoteImageTarget } from '../../core/network/remote-image.js';
import { acquireBrowserDebugger } from './browser-debugger.js';
import { resolveBrowserFileInputReference, type BrowserFileInputReference } from './browser-file-input-reference.js';
import type { BrowserWorkspaceInputs, BrowserWorkspaceOutput } from './browser-workspace-files.js';

export interface BrowserFileContext {
  page: WebContents;
  current(): boolean;
  signal?: AbortSignal;
}

type DownloadState = 'completed' | 'cancelled' | 'interrupted';
type DownloadReceipt = {
  state: DownloadState;
  url?: string;
  suggestedFilename: string;
  mimeType: string;
  receivedBytes: number;
  totalBytes: number;
  path?: string;
};

type DownloadCapture = {
  url?: string;
  accept(event: Event, item: DownloadItem): void;
};

const downloads = new WeakMap<WebContents, DownloadCapture>();
const claimedDownloads = new WeakSet<DownloadItem>();

function fileError(message: string, code = 'BROWSER_FILE_UNAVAILABLE') {
  return Object.assign(new Error(message), { code });
}

function notDispatched() {
  return fileError('The approved browser page changed before the file operation.', 'BROWSER_NOT_DISPATCHED');
}

function assertCurrent({ page, current, signal }: BrowserFileContext) {
  if (signal?.aborted || page.isDestroyed() || !current()) throw notDispatched();
}

function directDownloadTarget(value: unknown) {
  const url = webAddress(value);
  return url && remoteImageTarget(url)?.href;
}

function allowedDownload(url: string, origin: string) {
  if (directDownloadTarget(url)) return true;
  const parsed = URL.parse(url);
  return parsed?.protocol === 'blob:' && parsed.origin === origin;
}

function downloadAddress(value: string) {
  const address = webAddress(value);
  const url = address && new URL(address);
  return url ? url.origin + url.pathname : undefined;
}

function downloadReceipt(item: DownloadItem, state: DownloadState): DownloadReceipt {
  return {
    state,
    url: downloadAddress(item.getURL()),
    suggestedFilename: item.getFilename().replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 255),
    mimeType: item.getMimeType().slice(0, 128),
    receivedBytes: item.getReceivedBytes(),
    totalBytes: item.getTotalBytes(),
  };
}

function admitDownload(context: BrowserFileContext, event: Event, incoming: DownloadItem, origin: string) {
  assertCurrent(context);
  if (event.defaultPrevented) throw fileError('Chromium cancelled the browser download.');
  const chain = incoming.getURLChain();
  if (!chain.length || !chain.every(address => allowedDownload(address, origin)))
    throw fileError('The browser download redirected to an unsupported address.');
}

/** Both browser lanes consult the same one-use event before applying their ordinary download policy. */
export function claimBrowserFileDownload(event: Event, item: DownloadItem, page: WebContents | undefined): boolean {
  if (claimedDownloads.has(item)) return true;
  const capture = page && downloads.get(page);
  if (!capture || (capture.url && directDownloadTarget(item.getURLChain()[0]) !== capture.url)) return false;
  claimedDownloads.add(item);
  capture.accept(event, item);
  return true;
}

export async function printBrowserPdf(context: BrowserFileContext, output: BrowserWorkspaceOutput) {
  assertCurrent(context);
  const stage = output.stage();
  try {
    const pdf = await context.page.printToPDF({ printBackground: true });
    assertCurrent(context);
    await writeFile(stage.file, pdf, { flag: 'wx' });
    assertCurrent(context);
    stage.publish();
    return { ok: true, path: output.path };
  } finally {
    stage.dispose();
  }
}

function pendingResult<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((deliver, fail) => { resolve = deliver; reject = fail; });
  return { promise, resolve, reject };
}

export async function downloadBrowserFile(context: BrowserFileContext, output: BrowserWorkspaceOutput, options: {
  url?: string;
  timeoutMs?: number;
  trigger?(): Promise<void>;
}): Promise<DownloadReceipt> {
  assertCurrent(context);
  const { page, signal } = context;
  const pageUrl = webAddress(page.getURL());
  const url = directDownloadTarget(options.url);
  if (!pageUrl || (options.url !== undefined && !url) || downloads.has(page))
    throw fileError('The download address is invalid or this browser tab is already waiting for a download.');
  const origin = new URL(pageUrl).origin;
  const stage = output.stage();
  let item: DownloadItem | undefined;
  let dispatched = false;
  let finished = false;
  let savePathSet = false;
  let retiring = false;
  const { promise, resolve, reject } = pendingResult<DownloadReceipt>();
  const cancel = () => reject(dispatched || item
    ? fileError('The browser download did not finish while this page was authorized. Check the page before retrying.', 'TOOL_OUTCOME_UNKNOWN')
    : notDispatched());
  const capture: DownloadCapture = {
    url,
    accept(event, incoming) {
      if (item) { event.preventDefault(); return; }
      try {
        admitDownload(context, event, incoming, origin);
        item = incoming;
        incoming.once('done', (_event, state) => {
          finished = true;
          if (retiring) { stage.dispose(); return; }
          resolve(downloadReceipt(incoming, state));
        });
        incoming.setSavePath(stage.file);
        savePathSet = true;
      } catch (error) {
        event.preventDefault();
        reject(error);
      }
    },
  };
  downloads.set(page, capture);
  signal?.addEventListener('abort', cancel, { once: true });
  page.once('destroyed', cancel);
  const timer = setTimeout(() => {
    if (dispatched || item) cancel();
    else reject(fileError('Timed out waiting for a future download on this browser tab.', 'BROWSER_DOWNLOAD_TIMEOUT'));
  }, Math.max(1, Math.min(options.timeoutMs ?? 120_000, 120_000)));
  try {
    const start = Promise.resolve().then(async () => {
      assertCurrent(context);
      if (url) {
        dispatched = true;
        page.downloadURL(url);
      } else if (options.trigger) {
        dispatched = true;
        await options.trigger();
      }
    });
    const [receipt] = await Promise.all([promise, start]);
    assertCurrent(context);
    if (receipt.state !== 'completed') return receipt;
    stage.publish();
    return { ...receipt, path: output.path };
  } finally {
    clearTimeout(timer);
    downloads.delete(page);
    signal?.removeEventListener('abort', cancel);
    page.off('destroyed', cancel);
    if (item && savePathSet && !finished) {
      retiring = true;
      try { item.cancel(); } catch { stage.dispose(); }
    } else stage.dispose();
  }
}

const actionDownloadWindow = 350;
const actionDownloadTimeout = 30_000;

/** Observe downloads during one approved action. The preapproved workspace outputs are one-use. */
export async function observeBrowserActionDownloads<T>(context: BrowserFileContext, outputs: BrowserWorkspaceOutput[],
  dispatch: () => Promise<T>, observeAfterDispatch: (result: T) => boolean) {
  assertCurrent(context);
  const { page, signal } = context;
  const pageUrl = webAddress(page.getURL());
  if (!pageUrl || downloads.has(page)) throw notDispatched();
  const origin = new URL(pageUrl).origin;
  const handles: { settle(): Promise<DownloadReceipt | undefined>; close(): void }[] = [];
  const issues = new Set<string>();
  let outputIndex = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let captureTimer: ReturnType<typeof setTimeout> | undefined;
  const stopped = pendingResult<undefined>();
  function stop() { stopped.resolve(undefined); }
  const capture: DownloadCapture = {
    accept(event, incoming) {
      const output = outputs[outputIndex++];
      if (!output) {
        event.preventDefault();
        issues.add('BROWSER_ACTION_DOWNLOAD_LIMIT');
        return;
      }
      let stage: ReturnType<BrowserWorkspaceOutput['stage']> | undefined;
      try {
        admitDownload(context, event, incoming, origin);
        const destination = stage = output.stage();
        const completed = pendingResult<DownloadReceipt>();
        let retired = false;
        let done = false;
        incoming.once('done', (_event, state) => {
          done = true;
          if (retired) { destination.dispose(); return; }
          completed.resolve(downloadReceipt(incoming, state));
        });
        incoming.setSavePath(destination.file);
        handles.push({
          async settle() {
            const receipt = await Promise.race([completed.promise, stopped.promise]);
            if (!receipt) {
              issues.add('BROWSER_ACTION_DOWNLOAD_UNCONFIRMED');
              return;
            }
            if (receipt.state !== 'completed') return receipt;
            try {
              assertCurrent(context);
              destination.publish();
              return { ...receipt, path: output.path };
            } catch {
              issues.add('BROWSER_ACTION_DOWNLOAD_SAVE_FAILED');
              return;
            }
          },
          close() {
            if (done) destination.dispose();
            else {
              retired = true;
              try { incoming.cancel(); } catch { destination.dispose(); }
            }
          },
        });
      } catch {
        event.preventDefault();
        stage?.dispose();
        issues.add('BROWSER_ACTION_DOWNLOAD_SAVE_FAILED');
      }
    },
  };
  downloads.set(page, capture);
  signal?.addEventListener('abort', stop, { once: true });
  page.once('destroyed', stop);
  let result: T | undefined;
  let failure: { error: unknown } | undefined;
  try {
    try { result = await dispatch(); }
    catch (error) { failure = { error }; }
    if (result !== undefined && observeAfterDispatch(result) && !signal?.aborted && !page.isDestroyed()) await Promise.race([
      stopped.promise, new Promise<void>(resolve => { captureTimer = setTimeout(resolve, actionDownloadWindow); }),
    ]);
    downloads.delete(page);
    timer = setTimeout(stop, actionDownloadTimeout);
    const receipts = (await Promise.all(handles.map(handle => handle.settle()))).filter(receipt => receipt !== undefined);
    if (failure && !receipts.length && !issues.size) throw failure.error;
    const error = failure?.error;
    const actionError = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code : 'TOOL_OUTCOME_UNKNOWN';
    return {
      output: result, downloads: receipts, downloadErrors: [...issues],
      ...(failure && { actionError }),
    };
  } finally {
    clearTimeout(timer);
    clearTimeout(captureTimer);
    if (downloads.get(page) === capture) downloads.delete(page);
    signal?.removeEventListener('abort', stop);
    page.off('destroyed', stop);
    for (const handle of handles) handle.close();
  }
}

interface UploadOptions {
  element?: string;
  frame?: string;
  trigger?(): Promise<void>;
  fileInputRef?: BrowserFileInputReference;
}

interface ArmedUpload {
  context: BrowserFileContext;
  inputs: BrowserWorkspaceInputs;
  retire(): void;
}

const chooserTimeoutMs = 30_000;
const armedUploads = new WeakMap<WebContents, ArmedUpload>();

function armBrowserUpload(context: BrowserFileContext, inputs: BrowserWorkspaceInputs) {
  assertCurrent(context);
  inputs.resolve();
  const { page, signal } = context;
  const previous = armedUploads.get(page);
  previous?.retire();
  const arm: ArmedUpload = {
    context, inputs,
    retire() {
      if (armedUploads.get(page) !== arm) return;
      armedUploads.delete(page);
      clearTimeout(timer);
      signal?.removeEventListener('abort', arm.retire);
      page.off('destroyed', arm.retire);
    },
  };
  const timer = setTimeout(arm.retire, chooserTimeoutMs);
  timer.unref();
  armedUploads.set(page, arm);
  signal?.addEventListener('abort', arm.retire, { once: true });
  page.once('destroyed', arm.retire);
  return { ok: true, armed: true, completed: false, timeoutMs: chooserTimeoutMs, paths: inputs.paths.map(path => basename(path)) };
}

/** The first separately approved click can consume the same run and document's chooser arm. */
export async function runArmedBrowserUpload(context: BrowserFileContext, trigger: () => Promise<void>) {
  const arm = armedUploads.get(context.page);
  if (!arm) return undefined;
  arm.retire();
  try { assertCurrent(arm.context); }
  catch { return undefined; }
  const signals = [arm.context.signal, context.signal].filter((signal): signal is AbortSignal => !!signal);
  return uploadBrowserFiles({
    page: context.page,
    current: () => context.current() && arm.context.current(),
    signal: signals.length ? AbortSignal.any(signals) : undefined,
  }, arm.inputs, { trigger });
}

// Serialized into an isolated Chromium world. Filesystem paths stay in Main.
function selectInput(selector: string, frame?: string): HTMLInputElement | null {
  let root: Document = document;
  if (frame) {
    const frames = root.querySelectorAll(frame);
    const child = frames[0] instanceof HTMLIFrameElement ? frames[0].contentDocument : null;
    if (frames.length !== 1 || !child) return null;
    root = child;
  }
  const roots: ParentNode[] = [root];
  let selected: HTMLInputElement | null = null;
  for (const branch of roots) {
    for (const item of branch.querySelectorAll(selector)) {
      if (selected || item.localName !== 'input' || !item.isConnected) return null;
      const input = item as HTMLInputElement;
      if (input.type !== 'file' || input.disabled) return null;
      selected = input;
    }
    for (const item of branch.querySelectorAll('*')) {
      if (item.shadowRoot) roots.push(item.shadowRoot);
    }
  }
  return selected;
}

export async function uploadBrowserFiles(context: BrowserFileContext, inputs: BrowserWorkspaceInputs, options: UploadOptions) {
  assertCurrent(context);
  const { page } = context;
  const { element, fileInputRef } = options;
  let releaseObject: (() => Promise<void>) | undefined;
  let debuggerLease: ReturnType<typeof acquireBrowserDebugger> | undefined;
  try {
    assertCurrent(context);
    if (element === undefined && !fileInputRef && !options.trigger) return armBrowserUpload(context, inputs);
    armedUploads.get(page)?.retire();
    debuggerLease = acquireBrowserDebugger(page);
    const { session } = debuggerLease;
    const { frameTree: { frame: { id: frameId } } } = await session.sendCommand('Page.getFrameTree') as {
      frameTree: { frame: { id: string } };
    };
    assertCurrent(context);
    if (element !== undefined || fileInputRef) {
      let objectId: string;
      if (fileInputRef) {
        const target = await resolveBrowserFileInputReference(session, frameId, fileInputRef, () => assertCurrent(context));
        objectId = target.objectId;
        releaseObject = () => target.release();
      } else {
        const { executionContextId } = await session.sendCommand('Page.createIsolatedWorld', { frameId, worldName: 'browser-file-input' }) as {
          executionContextId: number;
        };
        assertCurrent(context);
        const { result, exceptionDetails } = await session.sendCommand('Runtime.evaluate', {
          expression: '(' + selectInput.toString() + ')(' + JSON.stringify(element) + ', ' + JSON.stringify(options.frame ?? '') + ')',
          contextId: executionContextId,
        }) as { result?: { objectId?: string; subtype?: string }; exceptionDetails?: object };
        if (exceptionDetails || !result?.objectId || result.subtype === 'null')
          throw fileError('The approved locator did not match one available file input.');
        objectId = result.objectId;
        releaseObject = async () => { await session.sendCommand('Runtime.releaseObject', { objectId }); };
      }
      assertCurrent(context);
      const { result: capacity } = await session.sendCommand('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: 'function(count) { return this.isConnected && this.type === "file" && !this.disabled && (this.multiple || count === 1); }',
        arguments: [{ value: inputs.paths.length }],
        returnByValue: true,
      }) as { result?: { value?: boolean } };
      assertCurrent(context);
      if (capacity?.value !== true) throw fileError('The approved input changed or accepts only one file.');
      const files = inputs.resolve();
      assertCurrent(context);
      try {
        await session.sendCommand('DOM.setFileInputFiles', { files, objectId });
      } catch {
        throw fileError('File input assignment could not be confirmed.', 'TOOL_OUTCOME_UNKNOWN');
      }
    } else if (options.trigger) {
      await uploadToChooser(context, frameId, inputs, options.trigger);
    }
    if (context.signal?.aborted || page.isDestroyed() || !context.current())
      throw fileError('The approved browser page changed after the file assignment.', 'TOOL_OUTCOME_UNKNOWN');
    return { ok: true, armed: false, completed: true, paths: inputs.paths.map(path => basename(path)) };
  } finally {
    await releaseObject?.().catch(() => {});
    debuggerLease?.release();
  }
}

async function uploadToChooser(context: BrowserFileContext, frameId: string, inputs: BrowserWorkspaceInputs,
  trigger: () => Promise<void>) {
  const { page, signal } = context;
  const session = page.debugger;
  let live = true;
  let triggered = false;
  const assertActive = () => {
    if (!live) throw notDispatched();
    assertCurrent(context);
  };
  const { promise, resolve, reject } = pendingResult<{ backendNodeId: number; multiple: boolean }>();
  const abort = () => reject(triggered
    ? fileError('The browser could not confirm file selection after the approved click.', 'TOOL_OUTCOME_UNKNOWN')
    : notDispatched());
  const receive = (_event: Event, event: string, value: unknown) => {
    if (!triggered || event !== 'Page.fileChooserOpened' || !value || typeof value !== 'object') return;
    const params = value as { frameId?: string; backendNodeId?: number; mode?: string };
    if (params.frameId !== frameId || !Number.isSafeInteger(params.backendNodeId) ||
        !params.backendNodeId || !['selectSingle', 'selectMultiple'].includes(params.mode ?? '')) {
      reject(fileError('The file chooser does not belong to the approved page.'));
      return;
    }
    resolve({ backendNodeId: params.backendNodeId, multiple: params.mode === 'selectMultiple' });
  };
  session.on('message', receive);
  signal?.addEventListener('abort', abort, { once: true });
  page.once('destroyed', abort);
  const timer = setTimeout(() => reject(fileError('The approved click did not produce a confirmed file chooser.', 'TOOL_OUTCOME_UNKNOWN')), chooserTimeoutMs);
  try {
    const prepare = async () => {
      await session.sendCommand('Page.enable');
      assertActive();
      await session.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
      assertActive();
      inputs.resolve();
      assertActive();
      triggered = true;
      return trigger();
    };
    const [chooser] = await Promise.all([promise, prepare()]);
    assertActive();
    const files = inputs.resolve();
    if (!chooser.multiple && files.length !== 1) throw fileError('This file chooser accepts one file.');
    assertCurrent(context);
    try {
      await session.sendCommand('DOM.setFileInputFiles', { files, backendNodeId: chooser.backendNodeId });
    } catch {
      throw fileError('File chooser assignment could not be confirmed.', 'TOOL_OUTCOME_UNKNOWN');
    }
  } finally {
    live = false;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    page.off('destroyed', abort);
    session.off('message', receive);
    if (!page.isDestroyed() && session.isAttached()) {
      await session.sendCommand('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
      await session.sendCommand('Page.disable').catch(() => {});
    }
  }
}
