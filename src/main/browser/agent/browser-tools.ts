import { randomUUID } from 'node:crypto';

import type { WebContents } from 'electron';

import type { BrowserRequest } from '../../../../plugins/extensions/embedded-browser/browserToolContract.js';
import { pageTask, type PageTask } from './browser-page.js';

interface Pending {
  page: WebContents;
  task: Omit<PageTask, 'approved' | 'expires'>;
}

type FirstNavigation = { scope: string; url: string };

const unavailable = 'Open a web page in the visible browser tab and wait for it to finish loading.';
const stale = 'The visible page or target changed. Do not reuse the reference or retry automatically.';
const unsafe = 'Unsupported browser operation or sensitive address.';
const dispatchUnknown = 'Browser action unconfirmed. Do not repeat it.';
const source = '(' + pageTask.toString() + ')';

function parse(value: unknown, address: (url: unknown) => string | undefined): BrowserRequest {
  const { action, url, ref, text, direction, key, option } = (value ?? {}) as Record<string, unknown>;
  if (action === 'snapshot') return { action };
  if (action === 'scroll' && (direction === 'up' || direction === 'down')) return { action, direction };
  if (action === 'navigate') {
    const target = address(url);
    if (target) return { action, url: target };
  }
  if (typeof ref === 'string' && /^[a-f0-9-]{36}\.\d{1,3}$/.test(ref)) {
    if (action === 'click') return { action, ref };
    if (action === 'press' && (key === 'Enter' || key === 'Escape' || key === 'ArrowUp' || key === 'ArrowDown'))
      return { action, ref, key };
    if (action === 'select' && typeof option === 'string' && option.length > 0 && option.length <= 80 &&
        !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(option)) return { action, ref, option };
    if (action === 'fill' && typeof text === 'string' && text.length <= 2000 &&
        !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(text)) return { action, ref, text };
  }
  throw new Error(unsafe);
}

function preview(request: BrowserRequest, target: string, zh: boolean, address: (url: unknown) => string | undefined) {
  if (request.action === 'snapshot') return zh
    ? '将可见文字、控件名和下拉选项名称发送给模型，并保存在会话记录中。不包含输入值。'
    : 'Share visible text, controls and dropdown labels with the model and save them in chat history. Input values are excluded.';
  if (request.action === 'navigate') return (zh ? '在当前标签中访问\n' : 'Open in this tab\n') + request.url;
  if (request.action === 'scroll') return request.direction === 'up'
    ? (zh ? '向上滚动约一屏' : 'Scroll up about one screen')
    : (zh ? '向下滚动约一屏' : 'Scroll down about one screen');
  const { kind, label, destination } = JSON.parse(target);
  if (destination && !address(destination)) throw new Error(unsafe);
  if (request.action === 'select') return (zh ? '在下拉框 ' : 'In dropdown ') + JSON.stringify(label) +
    (zh ? '\n选择 ' : '\nSelect ') + JSON.stringify(request.option);
  if (request.action === 'press') return (zh ? '向输入框 ' : 'In field ') + JSON.stringify(label) +
    (zh ? '\n发送按键 ' : '\nSend key ') + request.key;
  if (request.action === 'fill') return (zh ? '填写字段 ' : 'Fill field ') + JSON.stringify(label) +
    (zh ? '\n替换为 ' : '\nReplace with ') + JSON.stringify(request.text);
  const verb = kind === 'link' ? (zh ? '点击链接 ' : 'Click link ') : (zh ? '点击按钮 ' : 'Click button ');
  return verb + JSON.stringify(label) + (destination ? '\n' + destination : '');
}

// This interface stays private to Main. The ordinary desktop bridge cannot
// prepare, approve or execute a model request.
export function browserTools(options: {
  onExecute?(page: WebContents): void;
  current(): WebContents | undefined;
  address(value: unknown): string | undefined;
  navigate(url: string): boolean;
  canOpenFirst(): boolean;
  openFirst(url: string): Promise<string>;
  testing: boolean;
  zh: boolean;
}) {
  let scope = randomUUID();
  let actions = 0;
  const pending = new Map<string, Pending | FirstNavigation>();

  function invalidate() {
    scope = randomUUID();
    pending.clear();
  }

  function valid({ page, task }: Pending) {
    return task.scope === scope && options.current() === page && page.getURL() === task.url;
  }

  async function perform({ page, task }: Pending, approved: boolean) {
    const mutation = approved && task.request.action !== 'snapshot' && task.request.action !== 'navigate';
    const expires = Date.now() + 5000;
    // Only the fixed page function is executable. The payload is a serialized
    // record constructed here, never a script, selector or snippet from the model.
    // A proposed fill stays in Main until approval. Navigation always happens
    // in Main, so the current page does not receive the new destination.
    const request = task.request.action === 'navigate' ? { action: task.request.action } :
      task.request.action === 'fill' && !approved ? { action: task.request.action, ref: task.request.ref } : task.request;
    const code = source + '(' + JSON.stringify({ ...task, request, approved, expires }) + ')';
    let timer: NodeJS.Timeout | undefined;
    let output: unknown;
    actions++;
    try {
      output = await Promise.race([
        page.executeJavaScriptInIsolatedWorld(1002, [{ code }], false),
        new Promise((_, reject) => { timer = setTimeout(reject, 5000); }),
      ]);
    } catch {
      throw new Error(mutation ? dispatchUnknown : stale);
    } finally {
      actions--;
      clearTimeout(timer);
    }
    if (typeof output !== 'string') throw new Error(stale);
    return output;
  }

  async function prepare(value: unknown) {
    const request = parse(value, options.address);
    const page = options.current();
    if (!page) {
      if (request.action !== 'navigate' || !options.canOpenFirst()) throw new Error(unavailable);
      const id = randomUUID();
      const { url } = request;
      pending.set(id, { scope, url });
      return { id, path: url, content: (options.zh ? '在浏览器中打开首个标签页\n' : 'Open the first browser tab\n') + url };
    }
    const url = options.address(page.getURL());
    if (!url) throw new Error(unsafe);
    const task = { scope, url, request, id: randomUUID(), testing: options.testing };
    const entry = { page, task };
    const target = await perform(entry, false);
    if (!valid(entry)) throw new Error(stale);
    const content = preview(request, target, options.zh, options.address);
    pending.set(task.id, entry);
    return { id: task.id, path: url, content };
  }

  async function execute(id: string) {
    const entry = pending.get(id);
    pending.delete(id);
    if (!entry) throw new Error(stale);
    if (!('page' in entry)) {
      if (entry.scope !== scope || !options.canOpenFirst()) throw new Error(stale);
      return options.openFirst(entry.url);
    }
    if (!valid(entry)) throw new Error(stale);
    options.onExecute?.(entry.page);
    const output = await perform(entry, true);
    const { request } = entry.task;
    if (request.action !== 'snapshot' && request.action !== 'navigate') return output;
    if (!valid(entry)) throw new Error(stale);
    if (request.action === 'navigate') {
      if (!options.navigate(request.url)) throw new Error(unsafe);
      return 'Navigation requested. Ask for a new snapshot after the page loads.';
    }
    return output;
  }

  return { prepare, execute, cancel(id: string) { pending.delete(id); }, invalidate, automating: () => actions > 0 };
}
