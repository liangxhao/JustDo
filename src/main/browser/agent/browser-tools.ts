import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import type { WebContents } from 'electron';

import type { DeviceJob } from '../../../shared/protocol.js';
import { isBrowserAuthenticationAuthority } from '../authentication/browserTransportRequests.js';
import { acquireBrowserDebugger } from './browser-debugger.js';
import { createBrowserDialogs } from './browser-dialog.js';
import { createBrowserEmulation } from './browser-emulation.js';
import { completeBrowserChooser, observeBrowserChooser, pendingBrowserChooser } from './browser-file-chooser.js';
import {
  type ApprovedBrowserFrame, type ApprovedBrowserFrameInteraction, type BrowserFrameInteraction, browserFrameOrigin,
  executeBrowserFrameInteraction, isBrowserFrameSelector, prepareBrowserFrameInteraction, prepareBrowserFrameSnapshot, readBrowserFrameSnapshot,
} from './browser-frame-snapshot.js';
import { clickBrowserCoordinates, dragBrowserPointer } from './browser-pointer.js';
import { evaluateBrowserScript } from './browser-script.js';
import { downloadBrowserFile, observeBrowserActionDownloads, printBrowserPdf, runArmedBrowserUpload,
  uploadBrowserFiles } from './browser-file-operations.js';
import type { BrowserWorkspaceInputs, BrowserWorkspaceOutput, BrowserWorkspacePage, createBrowserWorkspaceFiles } from './browser-workspace-files.js';

import {
  browserBatchActions, browserBatchLimit, browserKeys, browserLoadStates, browserPointerButtons, browserPointerModifiers, browserScriptData,
  browserSelectorStates, isBrowserFileAction, isBrowserScriptSource, type BrowserBatchAction, type BrowserBatchRequest, type BrowserFileRequest,
  type BrowserFormField, type BrowserFrameAction, type BrowserPageRequest, type BrowserRequest, type BrowserScriptRequest, type BrowserToolResult,
} from '../../../../plugins/extensions/browser-control/browserToolContract.js';
import { pageTask, type PageTask } from './browser-page.js';

interface PendingPage {
  page: WebContents;
  task: Omit<PageTask, 'approved' | 'expires'>;
  runId?: string;
  waitScope?: string;
  downloadOutputs?: BrowserWorkspaceOutput[];
  frameApproval?: { frame: ApprovedBrowserFrame; targetId: string };
  script?: { source: string; targetId: string };
}

type PendingFrameInteraction = {
  page: WebContents;
  url: string;
  scope: string;
  targetId: string;
  runId: string;
  frameInteraction: ApprovedBrowserFrameInteraction;
  intent: BrowserFrameInteraction;
};

type BrowserTab = { targetId: string; url: string; title: string };
export type DiagnosticAction = 'console' | 'requests' | 'errors';
type PendingControl = {
  scope: string;
  request: Exclude<BrowserRequest, BrowserPageRequest | BrowserFileRequest | BrowserBatchRequest | BrowserFrameAction | BrowserScriptRequest>;
  tab?: BrowserTab;
  page?: WebContents;
  firstNavigation?: boolean;
  workspacePage?: () => BrowserWorkspacePage;
  runId?: string;
};

export type BrowserWorkspaceFor = (
  job: DeviceJob, current: () => boolean,
) => ReturnType<typeof createBrowserWorkspaceFiles>;

type PendingBatch = { children: string[]; page: WebContents; scope: string };

type PendingFile = {
  file: BrowserFileRequest;
  page: WebContents;
  runId: string;
  current(): boolean;
  output?: BrowserWorkspaceOutput;
  inputs?: BrowserWorkspaceInputs;
  reference?: PendingPage;
  directInput?: boolean;
  downloadUrl?: string;
  chooser?: { id: string; scope: string; targetId: string };
};

const unavailable = 'Open a web page in the visible browser tab and wait for it to finish loading.';
const stale = 'The visible page or target changed. Do not reuse the reference or retry automatically.';
const unsafe = 'Unsupported browser operation or sensitive address.';
const dispatchUnknown = 'Browser action unconfirmed. Do not repeat it.';
const source = '(' + pageTask.toString() + ')';
const notDispatched = () => Object.assign(new Error(stale), { code: 'BROWSER_NOT_DISPATCHED' });
const captureFailed = () => Object.assign(new Error('The browser viewport could not be captured.'), { code: 'BROWSER_CAPTURE_FAILED' });
const unsupported = () => Object.assign(new Error(unsafe), { code: 'BROWSER_UNSUPPORTED_ACTION' });
const isRef = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}\.\d{1,3}$/.test(value);
const bounded = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && value.length <= limit && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value);
const isSelector = (value: unknown): value is string =>
  bounded(value, 300) && !!value.trim() && !/:has\(/i.test(value);

function optionValues(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 20 && value.every(item => bounded(item, 200));
}

function formFields(value: unknown): BrowserFormField[] {
  if (!Array.isArray(value) || !value.length || value.length > 30) throw unsupported();
  return value.map(field => {
    if (!field || typeof field !== 'object' || Array.isArray(field)) throw unsupported();
    const { ref, value: input, type = 'text' } = field as Record<string, unknown>;
    if (!isRef(ref)) throw unsupported();
    if (type === 'text' && bounded(input, 2000)) return { ref, type, value: input };
    if ((type === 'checkbox' || type === 'radio') && typeof input === 'boolean') return { ref, type, value: input };
    if (type === 'select' && (bounded(input, 200) || optionValues(input))) return { ref, type, value: input };
    throw unsupported();
  });
}

export function parseBrowserOperation(value: unknown, address: (url: unknown) => string | undefined): BrowserRequest {
  const {
    action, url, ref, targetId, text, direction, key, option, query, selector, maxChars, timeoutMs,
    textGone, submit, startRef, endRef, type, deliver, fullPage, limit, path, paths, element, frame, inputRef,
    interactive, urls, frameOrigin, label, loadState, selectorState, timeMs, fn, data,
    dialogId, accept, promptText, device, colorScheme, timezoneId, locale,
    x, y, button, modifiers, doubleClick, delayMs, width, height, actions, fields, values,
  } = (value ?? {}) as Record<string, unknown>;
  if (targetId !== undefined && (!bounded(targetId, 100) || !targetId)) throw unsupported();
  const target = typeof targetId === 'string' ? { targetId } : {};
  if (action === 'openFile') {
    if (targetId !== undefined || !bounded(path, 1024) || !path.trim()) throw unsupported();
    return { action, path };
  }
  if (action === 'evaluate') {
    const allowed = ['action', 'fn', 'data', 'targetId', 'selector', 'frame', 'ref'];
    const selected = data === undefined ? 'text' : browserScriptData.find(scope => scope === data);
    if (!selected || !isBrowserScriptSource(fn) || Object.keys(value as object).some(key => !allowed.includes(key)) ||
        (selector !== undefined && !isBrowserFrameSelector(selector)) || (frame !== undefined && !isBrowserFrameSelector(frame)) ||
        (ref !== undefined && (!isRef(ref) || selected !== 'text' || selector !== undefined || frame !== undefined))) throw unsupported();
    return { action, fn, data: selected, selector, frame, ref, ...target };
  }
  if (action === 'frameClick' || action === 'frameFill') {
    const origin = browserFrameOrigin(frameOrigin);
    const allowed = new Set(['action', 'targetId', 'frame', 'frameOrigin', 'selector', 'label', ...(action === 'frameFill' ? ['text'] : [])]);
    if (!origin || !isBrowserFrameSelector(frame) || Object.keys(value as object).some(key => !allowed.has(key))) throw unsupported();
    const control = selector === undefined && bounded(label, 150) && label.trim() ? { label } :
      label === undefined && isBrowserFrameSelector(selector) ? { selector } : undefined;
    if (!control) throw unsupported();
    const site = { ...target, frame, frameOrigin: origin, ...control };
    if (action === 'frameClick') return { action, ...site };
    if (bounded(text, 2000)) return { action, text, ...site };
    throw unsupported();
  }
  if (action === 'batch') {
    if (!Array.isArray(actions) || !actions.length || actions.length > browserBatchLimit) throw unsupported();
    const batch = actions.map((operation: unknown) => {
      if (!operation || typeof operation !== 'object' || !('action' in operation) ||
          !browserBatchActions.some(candidate => candidate === operation.action)) throw unsupported();
      return parseBrowserOperation(operation, address) as BrowserBatchAction;
    });
    return { action, actions: batch, ...target };
  }
  if (action === 'clickCoords') {
    const selectedButton = browserPointerButtons.find(value => value === button);
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 ||
        (button !== undefined && !selectedButton) ||
        (modifiers !== undefined && (!Array.isArray(modifiers) || modifiers.length > 4 ||
          !modifiers.every(modifier => browserPointerModifiers.some(value => value === modifier)))) ||
        (doubleClick !== undefined && typeof doubleClick !== 'boolean') ||
        (delayMs !== undefined && (typeof delayMs !== 'number' || !Number.isInteger(delayMs) || delayMs < 0 || delayMs > 1000)))
      throw unsupported();
    return { action, x, y, button: selectedButton,
      modifiers: modifiers as (typeof browserPointerModifiers[number])[] | undefined, doubleClick, delayMs, ...target };
  }
  if (action === 'resize') {
    if (typeof width !== 'number' || !Number.isInteger(width) || width < 1 || width > 8192 ||
        typeof height !== 'number' || !Number.isInteger(height) || height < 1 || height > 8192) throw unsupported();
    return { action, width, height, ...target };
  }
  if (action === 'dialog') {
    if (typeof accept !== 'boolean' || (dialogId !== undefined && (!bounded(dialogId, 100) || !dialogId)) ||
        (promptText !== undefined && (!accept || !bounded(promptText, 2000))) ||
        (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) ||
          timeoutMs < 1 || timeoutMs > 120000)))
      throw unsupported();
    return { action, dialogId, accept, promptText, timeoutMs, ...target };
  }
  if (action === 'emulate') {
    if ((device !== undefined && (!bounded(device, 100) || !device.trim())) ||
        (colorScheme !== undefined && colorScheme !== 'light' && colorScheme !== 'dark' && colorScheme !== 'none') ||
        (timezoneId !== undefined && (!bounded(timezoneId, 100) || !timezoneId.trim())) ||
        (locale !== undefined && (!bounded(locale, 100) || !locale.trim())) ||
        (device === undefined && colorScheme === undefined && timezoneId === undefined && locale === undefined))
      throw unsupported();
    return { action, device, colorScheme, timezoneId, locale, ...target };
  }
  if (isBrowserFileAction(action)) {
    if (path !== undefined && (!bounded(path, 1024) || !path.trim())) throw unsupported();
    if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) ||
        timeoutMs < 1 || timeoutMs > 120000)) throw unsupported();
    if (action === 'pdf') return { action, path, ...target };
    if (action === 'waitfordownload') return { action, path, timeoutMs, ...target };
    if (action === 'download') {
      const source = url === undefined ? undefined : address(url);
      if (!path || (url !== undefined && !source) || (ref !== undefined && !isRef(ref)) || Boolean(source) === Boolean(ref))
        throw unsupported();
      return { action, path, url: source, ref, timeoutMs, ...target };
    }
    if (!Array.isArray(paths) || !paths.length || paths.length > 20 ||
        paths.some(value => !bounded(value, 1024) || !value.trim()) ||
        (ref !== undefined && !isRef(ref)) || (inputRef !== undefined && !isRef(inputRef)) ||
        (element !== undefined && (!bounded(element, 500) || !element.trim())) ||
        (frame !== undefined && (element === undefined || !bounded(frame, 500) || !frame.trim())) ||
        [ref, inputRef, element].filter(value => value !== undefined).length > 1)
      throw unsupported();
    return { action, paths, ref, inputRef, element, frame, ...target };
  }
  if (action === 'start' || action === 'stop' || action === 'tabs' || action === 'focus' || action === 'close') return { action, ...target };
  if (action === 'console' || action === 'requests' || action === 'errors') {
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 60))
      throw unsupported();
    return { action, limit, ...target };
  }
  if (action === 'table') {
    const allowed = ['action', 'targetId', 'selector', 'frame', 'limit', 'maxChars'];
    if (Object.keys(value as object).some(key => !allowed.includes(key)) ||
        (selector !== undefined && !isBrowserFrameSelector(selector)) || (frame !== undefined && !isBrowserFrameSelector(frame)) ||
        (limit !== undefined && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 60)) ||
        (maxChars !== undefined && (typeof maxChars !== 'number' || !Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > 12000)))
      throw unsupported();
    return { action, selector, frame, limit, maxChars, ...target };
  }
  if (action === 'snapshot' || action === 'text') {
    const origin = browserFrameOrigin(frameOrigin);
    if ((query !== undefined && !bounded(query, 200)) || (selector !== undefined && !isSelector(selector)) ||
        (frame !== undefined && !isSelector(frame)) ||
        (ref !== undefined && (action !== 'text' || !isRef(ref) || selector !== undefined || frame !== undefined)) ||
        (frameOrigin !== undefined && (!origin || action !== 'snapshot' || !frame || selector !== undefined || urls === true)) ||
        (interactive !== undefined && (action !== 'snapshot' || typeof interactive !== 'boolean')) ||
        (urls !== undefined && (action !== 'snapshot' || typeof urls !== 'boolean')) ||
        (limit !== undefined && (action !== 'snapshot' || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 80)) ||
        (maxChars !== undefined && (typeof maxChars !== 'number' || !Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > 12000)))
      throw unsupported();
    return { action, query, selector, maxChars, frame, frameOrigin: origin, interactive, urls, limit, ref, ...target };
  }
  if (action === 'scroll' && (direction === 'up' || direction === 'down')) return { action, direction, ...target };
  if (action === 'navigate' || action === 'open') {
    const destination = address(url);
    if (destination) return { action, url: destination, ...target };
  }
  if (action === 'screenshot' && (type === undefined || type === 'png' || type === 'jpeg') &&
      (deliver === undefined || typeof deliver === 'boolean') && (fullPage === undefined || typeof fullPage === 'boolean'))
    return { action, type, deliver, fullPage, ...target };
  if (action === 'click') {
    if (isRef(ref) && text === undefined && selector === undefined) return { action, ref, ...target };
    if (ref === undefined && bounded(text, 150) && text.trim() &&
        (selector === undefined || isSelector(selector))) return { action, text, selector, ...target };
  }
  if (action === 'press' && bounded(key, 35) && browserKeys.some(item => item === key) &&
      (isRef(ref) || (ref === undefined && ['PageUp', 'PageDown'].includes(key)))) return { action, ref, key, ...target };
  const readyState = browserLoadStates.find(state => state === loadState);
  const controlState = browserSelectorStates.find(state => state === selectorState);
  if (action === 'wait' && [selector, text, textGone, url, readyState, timeMs].some(value => value !== undefined) &&
      (text === undefined || (bounded(text, 200) && text.trim())) &&
      (textGone === undefined || (bounded(textGone, 200) && textGone.trim())) &&
      (selector === undefined || isSelector(selector)) &&
      (url === undefined || (bounded(url, 500) && !!url.trim())) &&
      (loadState === undefined || readyState !== undefined) &&
      (selectorState === undefined || (controlState !== undefined && isSelector(selector))) &&
      (timeMs === undefined || (typeof timeMs === 'number' && Number.isSafeInteger(timeMs) && timeMs > 0 &&
        timeMs <= (typeof timeoutMs === 'number' ? timeoutMs : 5000))) &&
      (timeoutMs === undefined || (typeof timeoutMs === 'number' && Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 12000)))
    return { action, selector, text, textGone, url, loadState: readyState, selectorState: controlState, timeMs, timeoutMs, ...target };
  if (action === 'fill' && fields !== undefined && ref === undefined && text === undefined && submit === undefined)
    return { action, fields: formFields(fields), ...target };
  if (isRef(ref)) {
    if (action === 'scrollIntoView' || action === 'hover') return { action, ref, ...target };
    if (action === 'select') {
      if (values === undefined && bounded(option, 80) && option.trim()) return { action, ref, option, ...target };
      if (option === undefined && optionValues(values)) return { action, ref, values, ...target };
    }
    if ((action === 'fill' || action === 'type') && fields === undefined && bounded(text, 2000) &&
        (submit === undefined || submit === false || (action === 'type' && submit === true)))
      return { action, ref, text, ...(submit === true && { submit: true }), ...target };
  }
  if (action === 'drag' && isRef(startRef) && isRef(endRef)) return { action, startRef, endRef, ...target };
  throw unsupported();
}

function isFileOperation(request: BrowserRequest): request is BrowserFileRequest {
  return isBrowserFileAction(request.action);
}

function isFrameAction(request: BrowserRequest): request is BrowserFrameAction {
  return request.action === 'frameClick' || request.action === 'frameFill';
}

function frameIntent(request: BrowserFrameAction): BrowserFrameInteraction {
  const control = request.selector === undefined ? { label: request.label } : { selector: request.selector };
  const target = { frame: request.frame, frameOrigin: request.frameOrigin, ...control };
  return request.action === 'frameClick' ? { ...target, action: 'click' } : { ...target, action: 'fill', text: request.text };
}

export function isPageOperation(request: BrowserRequest): request is BrowserPageRequest {
  return !isFileOperation(request) && !isFrameAction(request) && request.action !== 'evaluate' &&
    !['start', 'stop', 'tabs', 'focus', 'close', 'open', 'openFile', 'screenshot', 'console', 'requests', 'errors', 'dialog', 'emulate', 'resize', 'batch'].includes(request.action);
}

export function browserOperationWrites(request: BrowserRequest) {
  return !['snapshot', 'text', 'table', 'evaluate', 'screenshot', 'wait', 'tabs', 'console', 'requests', 'errors'].includes(request.action);
}

function scriptObservation(request: BrowserScriptRequest): BrowserPageRequest {
  const { data, targetId, selector, frame } = request;
  const scope = { targetId, selector, frame, maxChars: 6000 };
  if (data === 'table') return { action: 'table', limit: 20, ...scope };
  if (data === 'accessibility') return { action: 'snapshot', interactive: true, limit: 40, ...scope };
  return { action: 'text', ref: request.ref, ...scope };
}

function previewBrowserScript(request: BrowserScriptRequest, zh: boolean, label?: string) {
  const description = zh ? '用 JavaScript 离线处理以下可见网页数据，并将结果发送给模型。' :
    'Run JavaScript offline on the following visible page data and share the result with the model.';
  const dataset = zh ? { text: '可见文字', table: '可见表格', accessibility: '可访问控件名称和角色' }[request.data] :
    { text: 'Visible text', table: 'Visible tables', accessibility: 'Accessible control names and roles' }[request.data];
  const scope = [
    request.frame && (zh ? '框架选择器 ' : 'Iframe selector ') + JSON.stringify(request.frame),
    request.selector && (zh ? '可见区域 ' : 'Visible selection ') + JSON.stringify(request.selector),
    label !== undefined && (zh ? '控件 ' : 'Control ') + JSON.stringify(label),
  ].filter(Boolean);
  return [description, dataset, ...scope, '', 'JavaScript', request.fn].join('\n');
}

export function browserProbeRequest(request: BrowserPageRequest): BrowserPageRequest {
  if (request.action === 'fill' && 'fields' in request) {
    return { ...request, fields: request.fields.map(field => field.type === 'text' ? { ...field, value: '' } : field) };
  }
  return (request.action === 'fill' || request.action === 'type') && 'text' in request ? { ...request, text: '' } : request;
}

export function previewBrowserOperation(request: BrowserRequest, target: string, zh: boolean, address: (url: unknown) => string | undefined) {
  if (request.action === 'table') {
    const subject = zh ? '将当前视口内可见的表格、表头和单元格发送给模型。' : 'Share visible tables, headers and cells in this viewport with the model.';
    const details = [request.selector, request.frame && (zh ? '同源框架 ' : 'Same-origin frame ') + request.frame]
      .filter(Boolean).map(value => JSON.stringify(value));
    return [subject, ...details].join('\n');
  }
  if (request.action === 'snapshot' || request.action === 'text') {
    const intent = zh
      ? '将网页的可见文字和控件发送给模型，并保存在会话记录中。不包含输入值。'
      : 'Share visible webpage content with the model and save it in chat history. Input values are excluded.';
    const details = [request.query, request.selector, request.ref && JSON.parse(target).label,
      request.frame && (zh ? '同源框架 ' : 'Same-origin frame ') + request.frame,
      request.urls && (zh ? '包含链接的来源和路径' : 'Include link origins and paths')]
      .filter(value => value !== undefined && value !== false).map(value => JSON.stringify(value));
    return [intent, ...details].join('\n');
  }
  if (request.action === 'tabs') return zh ? '将当前浏览器的标签页名称和网址发送给模型。' : 'Share the browser tab titles and URLs with the model.';
  if (request.action === 'start') return zh ? '启动当前会话的内置浏览器控制' : 'Start the built-in browser for this conversation';
  if (request.action === 'stop') return zh ? '关闭当前会话的内置浏览器标签页' : 'Close the built-in browser tabs for this conversation';
  if (request.action === 'open') return (zh ? '在新标签页中访问\n' : 'Open in a new tab\n') + request.url;
  if (request.action === 'navigate') return (zh ? '在当前标签中访问\n' : 'Open in this tab\n') + request.url;
  if (request.action === 'focus') return zh ? '切换到此标签页' : 'Select this tab';
  if (request.action === 'close') return zh ? '关闭此标签页' : 'Close this tab';
  if (request.action === 'clickCoords') {
    const operation = request.doubleClick ? (zh ? '双击' : 'Double-click') : (zh ? '点击' : 'Click');
    const button = request.button ?? 'left';
    const mouse = zh ? { left: '左键', right: '右键', middle: '中键' }[button] : button + ' mouse button';
    return [operation + ' ' + mouse + ' (' + request.x + ', ' + request.y + ')', ...(request.modifiers ?? [])].join(' ');
  }
  if (request.action === 'drag') {
    const { start, end } = JSON.parse(target) as { start: { label: string }; end: { label: string } };
    return (zh ? '将 ' : 'Drag ') + JSON.stringify(start.label) + (zh ? ' 拖至 ' : ' to ') + JSON.stringify(end.label);
  }
  if (request.action === 'resize') return (zh ? '调整网页视口尺寸 ' : 'Resize the page viewport ') +
    request.width + ' × ' + request.height;
  if (request.action === 'emulate') return [zh ? '模拟当前网页的浏览环境' : 'Emulate the browsing environment for this page',
    request.device, request.colorScheme, request.timezoneId, request.locale].filter(Boolean).join('\n');
  if (request.action === 'screenshot') return zh
    ? (request.fullPage ? '截取整个网页，包含需滚动才能看到的内容。' : '截取网页当前可见区域。') +
      '截图可能包含网页中显示的信息。'
    : (request.fullPage ? 'Capture the entire web page, including content outside the viewport.' : 'Capture the current browser viewport.') +
      ' The screenshot can include visible page information.';
  if (request.action === 'console' || request.action === 'requests' || request.action === 'errors') {
    const label = { console: zh ? '控制台' : 'console', requests: zh ? '网络请求' : 'request', errors: zh ? '错误' : 'error' }[request.action];
    return zh ? '将当前网页的' + label + '记录发送给模型。' : 'Share ' + label + ' records for the current page.';
  }
  if (request.action === 'wait') return (zh ? '等待网页满足条件\n' : 'Wait for a page condition\n') +
      [request.text, request.textGone, request.selector, request.selectorState, request.url, request.loadState,
        request.timeMs && request.timeMs + ' ms'].filter(value => value !== undefined).map(value => JSON.stringify(value)).join('\n');
  if (request.action === 'scroll' || (request.action === 'press' && !request.ref)) {
    const up = request.action === 'scroll' ? request.direction === 'up' : request.key === 'PageUp';
    return up ? (zh ? '向上滚动约一屏' : 'Scroll up about one screen') : (zh ? '向下滚动约一屏' : 'Scroll down about one screen');
  }
  if (request.action === 'fill' && 'fields' in request) {
    const { fields } = JSON.parse(target) as { fields?: { ref: string; label: string; options?: string[] }[] };
    if (!Array.isArray(fields) || fields.length !== request.fields.length ||
        request.fields.some((field, index) => field.ref !== fields[index]?.ref || typeof fields[index]?.label !== 'string'))
      throw notDispatched();
    const lines = request.fields.map((field, index) => {
      const { label, options } = fields[index];
      const value = field.type === 'checkbox' || field.type === 'radio'
        ? field.value ? (zh ? '选中' : 'Checked') : (zh ? '取消选中' : 'Unchecked')
        : JSON.stringify(options ?? field.value);
      return JSON.stringify(label) + ' ' + value;
    });
    return [zh ? '填写当前表单字段' : 'Fill the selected form fields', ...lines].join('\n');
  }
  const { kind, label, destination, selectedLabels, submitMethod } = JSON.parse(target);
  if (destination && !address(destination)) throw unsupported();
  if (request.action === 'scrollIntoView') return (zh ? '将控件滚动到可见区域 ' : 'Scroll to the control ') + JSON.stringify(label);
  if (request.action === 'hover') return (zh ? '将指针悬停在控件上 ' : 'Hover over the control ') + JSON.stringify(label);
  if (request.action === 'select') return (zh ? '在下拉框 ' : 'In dropdown ') + JSON.stringify(label) +
    (zh ? '\n选择 ' : '\nSelect ') + JSON.stringify('option' in request ? request.option : selectedLabels ?? request.values);
  if (request.action === 'press') return (zh ? '向输入框 ' : 'In field ') + JSON.stringify(label) +
    (zh ? '\n发送按键 ' : '\nSend key ') + request.key;
  if ((request.action === 'fill' || request.action === 'type') && 'text' in request) {
    const fill = (zh ? '填写字段 ' : 'Fill field ') + JSON.stringify(label) +
      (zh ? '\n替换为 ' : '\nReplace with ') + JSON.stringify(request.text);
    if (!request.submit) return fill;
    const enter = zh ? '随后按 Enter' : 'Then press Enter';
    const form = destination && submitMethod ? (zh ? '表单提交 ' : 'Form submission ') + submitMethod.toUpperCase() + ' ' + destination : '';
    return [fill, enter, form].filter(Boolean).join('\n');
  }
  const verb = kind === 'link' ? (zh ? '点击链接 ' : 'Click link ') : (zh ? '点击按钮 ' : 'Click button ');
  return verb + JSON.stringify(label) + (destination ? '\n' + destination : '');
}

async function captureScreenshot(page: WebContents, type: 'png' | 'jpeg', fullPage: boolean, current: () => boolean) {
  let lease: ReturnType<typeof acquireBrowserDebugger>;
  try { lease = acquireBrowserDebugger(page); }
  catch { throw captureFailed(); }
  const { session } = lease;
  let timer: NodeJS.Timeout | undefined;
  async function capture() {
    const { cssVisualViewport: viewport, cssContentSize: document } = await session.sendCommand('Page.getLayoutMetrics') as {
      cssVisualViewport?: { pageX: number; pageY: number; clientWidth: number; clientHeight: number };
      cssContentSize?: { x: number; y: number; width: number; height: number };
    };
    if (!current()) throw notDispatched();
    if (!lease.active()) throw captureFailed();
    const clip = fullPage ? document : viewport && { x: viewport.pageX, y: viewport.pageY,
      width: viewport.clientWidth, height: viewport.clientHeight };
    if (!clip || !Object.values(clip).every(Number.isFinite) || clip.width < 1 || clip.height < 1 ||
        (fullPage && Math.max(clip.width, clip.height) > 32_768))
      throw captureFailed();
    const scale = Math.min(1, 1440 / clip.width, (fullPage ? 4096 : 1080) / clip.height);
    if (Math.min(clip.width, clip.height) * scale < 1) throw captureFailed();
    // Read only this WebContents, without resizing or painting over the page.
    const { data } = await session.sendCommand('Page.captureScreenshot', {
      format: type, ...(type === 'jpeg' && { quality: 80 }), captureBeyondViewport: true, fromSurface: true,
      clip: { ...clip, scale },
    }) as { data?: string };
    if (!lease.active() || typeof data !== 'string' || !data || data.length > 2_666_668) throw captureFailed();
    return { mimeType: type === 'jpeg' ? 'image/jpeg' as const : 'image/png' as const, data };
  }
  try {
    return await Promise.race([
      capture(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(captureFailed()), 5000); }),
    ]);
  } catch (error) {
    if (!current()) throw notDispatched();
    if (error instanceof Error && 'code' in error && error.code === 'BROWSER_CAPTURE_FAILED') throw error;
    throw captureFailed();
  } finally {
    clearTimeout(timer);
    lease.release();
  }
}

// The ordinary desktop bridge cannot prepare, approve, or execute a model request.
export function browserTools(options: {
  onExecute?(page: WebContents): void;
  current(): WebContents | undefined;
  currentTab(): BrowserTab | undefined;
  tabs(): BrowserTab[];
  canUseTabs(): boolean;
  address(value: unknown): string | undefined;
  pageAddress?(page: WebContents): string | undefined;
  openWorkspacePage?(grant: BrowserWorkspacePage): Promise<(BrowserTab & { ready: boolean }) | undefined>;
  navigate(url: string): boolean | Promise<BrowserTab & { ready: boolean } | undefined>;
  canOpenFirst(): boolean;
  openFirst(url: string): Promise<string>;
  openTab(url: string): BrowserTab | Promise<BrowserTab & { ready: boolean } | undefined> | undefined;
  focusTab(targetId: string): boolean;
  closeTab(targetId: string): boolean;
  start(): void;
  stop(): void;
  diagnostics(page: WebContents, action: DiagnosticAction, limit: number): unknown;
  networkIdle?(page: WebContents): boolean;
  background?: boolean;
  workspaceFor?: BrowserWorkspaceFor;
  testing: boolean;
  zh: boolean;
}) {
  let scope = randomUUID();
  let waitScope = randomUUID();
  let actions = 0;
  const observationAddress = (page: WebContents) => options.pageAddress?.(page) ?? options.address(page.getURL());
  const pending = new Map<string, PendingPage | PendingControl | PendingFile | PendingBatch | PendingFrameInteraction>();
  const dialogs = createBrowserDialogs();
  const emulation = createBrowserEmulation();
  let pageEffects: { runId: string; abort: AbortController } | undefined;
  let emulationRunId: string | undefined;

  function clearEmulation() {
    if (emulationRunId === undefined) return;
    emulationRunId = undefined;
    void emulation.dispose();
  }

  function effectsFor(runId: string) {
    if (pageEffects?.runId !== runId || pageEffects.abort.signal.aborted) {
      pageEffects?.abort.abort();
      pageEffects = { runId, abort: new AbortController() };
    }
    return pageEffects.abort;
  }

  function finishRun(runId: string) {
    waitScope = randomUUID();
    if (pageEffects?.runId === runId) {
      pageEffects.abort.abort();
      pageEffects = undefined;
    }
    if (emulationRunId === runId) clearEmulation();
  }

  function invalidate(keepEmulation = false, sameDocument = false) {
    scope = randomUUID();
    if (!sameDocument) waitScope = randomUUID();
    pending.clear();
    pageEffects?.abort.abort();
    pageEffects = undefined;
    if (!keepEmulation) clearEmulation();
  }

  function valid({ page, task }: PendingPage) {
    return task.scope === scope && options.current() === page && page.getURL() === task.url;
  }

  function validWait(entry: PendingPage) {
    return valid(entry) || (entry.waitScope === waitScope && entry.page === options.current());
  }

  async function perform({ page, task }: PendingPage, approved: boolean, userGesture = false) {
    const mutation = approved && browserOperationWrites(task.request) &&
      task.request.action !== 'navigate' && task.request.action !== 'hover';
    const timeout = task.request.action === 'wait' && approved ? (task.request.timeoutMs ?? 5000) + 2000 : 5000;
    const expires = Date.now() + timeout;
    const request = task.request.action === 'navigate' ? { action: task.request.action } :
      approved ? task.request : browserProbeRequest(task.request);
    const code = source + '(' + JSON.stringify({ ...task, request, approved, expires }) + ')';
    let timer: NodeJS.Timeout | undefined;
    let output: unknown;
    actions++;
    try {
      output = await Promise.race([
        page.executeJavaScriptInIsolatedWorld(1002, [{ code }], userGesture),
        new Promise((_, reject) => { timer = setTimeout(reject, timeout); }),
      ]);
    } catch {
      throw mutation ? Object.assign(new Error(dispatchUnknown), { code: 'TOOL_OUTCOME_UNKNOWN' }) : notDispatched();
    } finally {
      actions--;
      clearTimeout(timer);
    }
    if (typeof output !== 'string') throw notDispatched();
    return output;
  }

  async function waitForBrowserNetwork(entry: PendingPage, request: Extract<BrowserPageRequest, { action: 'wait' }>) {
    const idle = options.networkIdle;
    if (!idle) throw unsupported();
    const start = performance.now();
    const timeout = request.timeoutMs ?? 5000;
    const hasDocumentCondition = request.url || request.selector || request.text || request.textGone;
    while (performance.now() - start < timeout) {
      if (!validWait(entry)) throw notDispatched();
      if (performance.now() - start >= (request.timeMs ?? 0) && idle(entry.page)) {
        if (!hasDocumentCondition) return JSON.stringify({ matched: true });
        const result = await perform({ ...entry, task: { ...entry.task,
          request: { ...request, loadState: undefined, timeMs: undefined, timeoutMs: 1 },
        } }, true);
        if (!validWait(entry)) throw notDispatched();
        if (JSON.parse(result).matched && idle(entry.page)) return result;
      }
      await delay(Math.min(100, Math.max(1, timeout - (performance.now() - start))));
    }
    if (!validWait(entry)) throw notDispatched();
    return JSON.stringify({ matched: false });
  }

  async function prepareFile(file: BrowserFileRequest, page: WebContents | undefined, job?: DeviceJob) {
    const tab = options.currentTab();
    if (!page || !tab || !options.canUseTabs() || (file.targetId && file.targetId !== tab.targetId)) throw notDispatched();
    if (!job || !options.workspaceFor) throw Object.assign(new Error('Set a task workspace before using browser file actions.'),
      { code: 'BROWSER_FILE_UNAVAILABLE' });
    const url = options.address(page.getURL());
    if (!url) throw unsupported();
    const id = randomUUID();
    const preparedScope = scope;
    const current = () => preparedScope === scope && options.canUseTabs() &&
      options.currentTab()?.targetId === tab.targetId && options.current() === page && page.getURL() === url;
    const workspace = options.workspaceFor(job, current);
    let content: string;
    let entry: PendingFile = { file, page, runId: job.runId, current };
    const ref = file.action === 'upload' ? file.inputRef ?? file.ref : file.action === 'download' ? file.ref : undefined;
    let targetLabel: string | undefined;
    if (ref) {
      const task: PendingPage['task'] = {
        scope, id, url, request: { action: 'click', ref }, testing: options.testing, background: options.background,
        extendedObservation: true,
        workspaceFiles: true, ...(file.action === 'upload' ? { fileInput: {} } : { download: true }),
      };
      const reference = { page, task };
      const target = JSON.parse(await perform(reference, false)) as { kind: string; label: string; destination?: string };
      if (!current()) throw notDispatched();
      if (file.action === 'upload' && file.inputRef && target.kind !== 'file') throw unsupported();
      const downloadUrl = file.action === 'download' && target.kind === 'link' ? options.address(target.destination) : undefined;
      if (file.action === 'download' && target.kind === 'link' && !downloadUrl) throw unsupported();
      entry = { ...entry, reference, directInput: target.kind === 'file', downloadUrl };
      targetLabel = target.label;
    }
    if (file.action === 'upload') {
      const inputs = workspace.prepareInputs(file.paths);
      entry.inputs = inputs;
      const chooser = pendingBrowserChooser(page);
      if (chooser) {
        if (file.ref || file.inputRef || file.element) throw unsupported();
        entry.chooser = { id: chooser.id, scope: preparedScope, targetId: tab.targetId };
      }
      const destination = targetLabel ?? file.element ?? (options.zh ? '此网页的文件选择器' : 'the page file chooser');
      const description = options.zh ? '向当前网页提供以下工作区文件' : 'Provide these workspace files to the current page';
      const frame = file.frame && (options.zh ? '页面内嵌框架 ' : 'Page frame ') + file.frame;
      content = [description, frame, destination, ...inputs.paths].filter(Boolean).join('\n');
    } else {
      const name = file.action === 'pdf' ? 'page-' + id + '.pdf' : 'download-' + id;
      const output = workspace.prepareOutput(file.path, name);
      entry.output = output;
      const description = file.action === 'pdf' ? (options.zh ? '将当前网页保存为 PDF' : 'Save this page as PDF') :
        file.action === 'download' ? (options.zh ? '下载指定文件' : 'Download the selected file') :
          (options.zh ? '等待并保存此网页的下一次下载' : 'Wait for and save this page’s next download');
      const source = file.action === 'download' ? file.url ?? entry.downloadUrl ?? targetLabel : undefined;
      content = [description, source, output.path].filter(Boolean).join('\n');
    }
    if (!current()) throw notDispatched();
    pending.set(id, entry);
    return { id, path: url, content };
  }

  async function executeFile(entry: PendingFile) {
    if (!entry.current()) throw notDispatched();
    const { file, page, reference, current } = entry;
    const abort = effectsFor(entry.runId);
    actions++;
    try {
      const context = { page, current: () => !abort.signal.aborted && current(), signal: abort.signal };
      const trigger = reference && !entry.directInput ? async () => {
        if (!context.current()) throw notDispatched();
        await perform({ page, task: { ...reference.task, fileInput: undefined } }, true, file.action === 'upload');
      } : undefined;
      if (file.action === 'upload' && entry.inputs) {
        if (entry.chooser) {
          const { id, ...identity } = entry.chooser;
          return JSON.stringify(await completeBrowserChooser({ ...context, ...identity, runId: entry.runId }, id, entry.inputs));
        }
        const source = reference?.task;
        const fileInputRef = entry.directInput && source?.request.action === 'click' && source.request.ref
          ? { scope: source.scope, ref: source.request.ref, url: source.url, testing: source.testing, background: source.background }
          : undefined;
        return JSON.stringify(await uploadBrowserFiles(context, entry.inputs, {
          element: file.element, frame: file.frame, trigger, fileInputRef,
        }));
      }
      if (entry.output) {
        if (file.action === 'pdf') return JSON.stringify(await printBrowserPdf(context, entry.output));
        if (file.action === 'download' || file.action === 'waitfordownload') {
          if (entry.downloadUrl && reference) {
            const target = JSON.parse(await perform(reference, false)) as { destination?: string };
            if (options.address(target.destination) !== entry.downloadUrl) throw notDispatched();
          }
          const url = file.action === 'download' ? file.url ?? entry.downloadUrl : undefined;
          return JSON.stringify(await downloadBrowserFile(context, entry.output, {
            url, timeoutMs: file.timeoutMs, trigger: url ? undefined : trigger,
          }));
        }
      }
      throw unsupported();
    } finally {
      actions--;
    }
  }

  async function prepareBatch(request: BrowserBatchRequest, page: WebContents | undefined, job?: DeviceJob) {
    const active = options.currentTab();
    const preparedScope = scope;
    if (!page || !active || !options.canUseTabs() || (request.targetId && active.targetId !== request.targetId)) throw notDispatched();
    const path = observationAddress(page);
    if (!path) throw unsupported();
    const children: string[] = [];
    const descriptions: string[] = [];
    try {
      for (const [index, command] of request.actions.entries()) {
        if (scope !== preparedScope || page !== options.current() || (command.targetId && command.targetId !== active.targetId) ||
            (command.action === 'close' && index !== request.actions.length - 1)) throw notDispatched();
        const approval = await prepare({ ...command, targetId: active.targetId }, job);
        children.push(approval.id);
        descriptions.push((index + 1) + '. ' + approval.content);
      }
      if (scope !== preparedScope || page !== options.current()) throw notDispatched();
      const id = randomUUID();
      pending.set(id, { children, page, scope: preparedScope });
      return { id, path, content: descriptions.join('\n') };
    } catch (error) {
      for (const child of children) pending.delete(child);
      throw error;
    }
  }

  async function executeBatch(entry: PendingBatch) {
    const results: BrowserToolResult[] = [];
    try {
      for (const [index, child] of entry.children.entries()) {
        if (entry.scope !== scope || entry.page !== options.current())
          return JSON.stringify({ completed: false, stoppedAt: index + 1, results, reason: 'pageChanged' });
        try {
          results.push(await execute(child));
        } catch (error) {
          if (!results.length) throw error;
          const code = error instanceof Error && 'code' in error ? error.code : 'BROWSER_BATCH_INTERRUPTED';
          return JSON.stringify({ completed: false, stoppedAt: index + 1, results, code });
        }
        if (dialogs.pending(entry.page))
          return JSON.stringify({ completed: false, stoppedAt: index + 1, results, reason: 'dialog' });
        if (pendingBrowserChooser(entry.page))
          return JSON.stringify({ completed: false, stoppedAt: index + 1, results, reason: 'fileChooser' });
        const result = results.at(-1);
        if (typeof result === 'string' && result.startsWith('{')) {
          const receipt = JSON.parse(result) as { completed?: boolean; typed?: boolean; matched?: boolean; inViewport?: boolean; ok?: boolean };
          if ([receipt.completed, receipt.typed, receipt.matched, receipt.inViewport, receipt.ok].includes(false))
            return JSON.stringify({ completed: false, stoppedAt: index + 1, results, reason: 'actionIncomplete' });
        }
      }
      return JSON.stringify({ completed: true, results });
    } finally {
      for (const child of entry.children) pending.delete(child);
    }
  }

  function cancel(id: string) {
    const entry = pending.get(id);
    pending.delete(id);
    if (entry && 'children' in entry) for (const child of entry.children) pending.delete(child);
  }

  function frameCurrent(entry: Pick<PendingFrameInteraction, 'scope' | 'page' | 'url' | 'targetId'>) {
    return entry.scope === scope && options.canUseTabs() && options.current() === entry.page &&
      entry.page.getURL() === entry.url && options.currentTab()?.targetId === entry.targetId;
  }

  async function prepareFrameAction(request: BrowserFrameAction, page: WebContents | undefined, job?: DeviceJob) {
    const tab = options.currentTab();
    if (!page || !job || !tab || (request.targetId !== undefined && request.targetId !== tab.targetId)) throw notDispatched();
    const url = options.address(page.getURL());
    if (!url) throw unsupported();
    const entry = { page, url, scope, targetId: tab.targetId, runId: job.runId, intent: frameIntent(request) };
    const current = () => frameCurrent(entry);
    const frameInteraction = await prepareBrowserFrameInteraction({ page, current }, entry.intent);
    if (!current()) throw notDispatched();
    const id = randomUUID();
    pending.set(id, { ...entry, frameInteraction });
    const click = request.action === 'frameClick';
    const description = options.zh ? (click ? '点击跨源框架中的控件' : '填写跨源框架中的控件') :
      (click ? 'Click a control in the cross-origin iframe' : 'Fill a field in the cross-origin iframe');
    const label = (options.zh ? '控件 ' : 'Control ') + JSON.stringify(frameInteraction.label);
    const parent = (options.zh ? '所在网页来源 ' : 'Parent page origin ') + frameInteraction.parentOrigin;
    const frame = (options.zh ? '框架选择器 ' : 'Iframe selector ') + request.frame;
    const destination = frameInteraction.destination ? [(options.zh ? '链接目标 ' : 'Link destination ') + frameInteraction.destination] : [];
    const input = click ? [] : [(options.zh ? '输入 ' : 'Value ') + JSON.stringify(request.text)];
    return { id, path: request.frameOrigin, content: [description, request.frameOrigin, parent, frame, label, ...destination, ...input].join('\n') };
  }

  async function executeFrameAction(entry: PendingFrameInteraction) {
    const signal = effectsFor(entry.runId).signal;
    const current = () => !signal.aborted && frameCurrent(entry);
    if (!current()) throw notDispatched();
    options.onExecute?.(entry.page);
    actions++;
    try {
      return JSON.stringify(await executeBrowserFrameInteraction({ page: entry.page, current }, entry.intent, entry.frameInteraction));
    } finally { actions--; }
  }

  async function prepare(value: unknown, job?: DeviceJob) {
    const operation = parseBrowserOperation(value, options.address);
    const script = operation.action === 'evaluate' ? operation : undefined;
    if (script && !job) throw notDispatched();
    const request = operation.action === 'evaluate' ? scriptObservation(operation) : operation;
    const page = options.current();
    if (page && pendingBrowserChooser(page) && !['upload', 'snapshot', 'text', 'table', 'wait', 'close', 'stop'].includes(request.action))
      throw Object.assign(new Error('Supply approved workspace files to upload(paths), or close the page to dismiss the chooser.'),
        { code: 'BROWSER_FILE_CHOOSER_PENDING' });
    if (page && (isPageOperation(request) || isFileOperation(request) || isFrameAction(request) || request.action === 'emulate' || request.action === 'resize')) {
      const dialog = dialogs.pending(page);
      if (dialog) throw Object.assign(new Error('Respond to the pending ' + dialog.type + ' with dialogId=' + dialog.id + ' before continuing.'),
        { code: 'BROWSER_DIALOG_PENDING' });
    }
    if (isFrameAction(request)) return prepareFrameAction(request, page, job);
    if (isFileOperation(request)) return prepareFile(request, page, job);
    if (request.action === 'batch') return prepareBatch(request, page, job);
    if (!isPageOperation(request) || (!page && request.action === 'navigate')) {
      if (!options.canUseTabs()) throw notDispatched();
      const tab = !request.targetId ? options.currentTab() : options.tabs().find(tab => tab.targetId === request.targetId);
      if (request.targetId && !tab) throw notDispatched();
      if ((request.action === 'focus' || request.action === 'close' || request.action === 'screenshot') && !tab) throw notDispatched();
      if (['screenshot', 'console', 'requests', 'errors', 'dialog', 'emulate', 'resize'].includes(request.action) &&
          (!page || !tab || tab.targetId !== options.currentTab()?.targetId)) throw notDispatched();
      const id = randomUUID();
      if (request.action === 'openFile') {
        if (!job || !options.workspaceFor || !options.openWorkspacePage) throw unsupported();
        const preparedScope = scope;
        const current = () => scope === preparedScope && options.canUseTabs();
        const file = options.workspaceFor(job, current).preparePage(request.path);
        pending.set(id, { scope, request, workspacePage: file.authorize });
        const description = options.zh ? '在内置浏览器打开以下 HTML 及其工作区资源。' :
          'Open this HTML and its workspace resources in an isolated built-in tab.';
        return { id, path: file.path, content: description + '\n' + file.path };
      }
      if (request.action === 'dialog' && page && tab && job) {
        const dialog = dialogs.pending(page);
        if (request.dialogId !== undefined && request.dialogId !== dialog?.id) throw notDispatched();
        pending.set(id, { scope, request: { ...request, dialogId: dialog?.id }, tab, page, runId: job.runId });
        const action = request.accept ? (options.zh ? '接受' : 'Accept') : (options.zh ? '取消' : 'Dismiss');
        const description = dialog
          ? action + (options.zh ? '当前网页对话框 ' : ' this page dialog ') + dialog.type
          : action + (options.zh ? '当前网页下次弹出的对话框' : ' the next dialog on this page');
        return { id, path: tab.url, content: [description, dialog?.message, request.promptText].filter(Boolean).join('\n') };
      }
      if (request.action === 'navigate') {
        if (!options.canOpenFirst()) throw notDispatched();
        pending.set(id, { scope, request: { ...request, action: 'open' }, firstNavigation: true });
        return { id, path: request.url, content: (options.zh ? '在浏览器中打开首个标签页\n' : 'Open the first browser tab\n') + request.url };
      }
      pending.set(id, { scope, request, tab, page, runId: job?.runId });
      return { id, path: request.action === 'open' ? request.url : tab?.url ?? 'Browser',
        content: previewBrowserOperation(request, '', options.zh, options.address) };
    }
    if (!page) throw new Error(unavailable);
    if (request.targetId && request.targetId !== options.currentTab()?.targetId) throw notDispatched();
    const scriptTarget = script && options.currentTab()?.targetId;
    if (script && !scriptTarget) throw notDispatched();
    const url = observationAddress(page);
    if (!url) throw unsupported();
    if ((script || request.action === 'table' || (request.action === 'text' && request.ref)) && isBrowserAuthenticationAuthority(url)) throw unsupported();
    const task: PendingPage['task'] = { scope, url, request, id: randomUUID(), testing: options.testing, background: options.background,
      workspaceFiles: !script && !!options.workspaceFor, chooser: !!job && !!options.workspaceFor, nativePointer: true,
      extendedObservation: true, scriptObservation: !!script };
    const entry: PendingPage = { page, task, runId: job?.runId,
      script: script && scriptTarget ? { source: script.fn, targetId: scriptTarget } : undefined,
      waitScope: request.action === 'wait' && request.url ? waitScope : undefined };
    if (request.action === 'snapshot' && request.frame && request.frameOrigin) {
      const chosen = options.currentTab();
      if (!job || !chosen) throw notDispatched();
      const current = () => valid(entry) && options.currentTab()?.targetId === chosen.targetId;
      const frame = await prepareBrowserFrameSnapshot({ page, current }, { frame: request.frame, frameOrigin: request.frameOrigin });
      if (!current()) throw notDispatched();
      entry.frameApproval = { frame, targetId: chosen.targetId };
      pending.set(task.id, entry);
      const content = options.zh ? '读取此跨源网页框架的可访问名称和角色。' :
        'Read accessibility names and roles from this cross-origin iframe.';
      const scopeLabel = options.zh ? '框架选择器 ' : 'Iframe selector ';
      return { id: task.id, path: frame.frameOrigin, content: [content, frame.frameOrigin, scopeLabel + frame.frame].join('\n') };
    }
    if (job && options.workspaceFor && ['click', 'clickCoords', 'press', 'select'].includes(request.action)) {
      try {
        const workspace = options.workspaceFor(job, () => valid(entry));
        entry.downloadOutputs = Array.from({ length: 3 }, (_, index) =>
          workspace.prepareOutput(undefined, 'download-' + task.id + '-' + (index + 1)));
        task.download = true;
      } catch {
        // Browser actions without workspace write access can still use ordinary page controls.
      }
    }
    const target = await perform(entry, false);
    if (request.action === 'type' && request.submit) {
      const { submitSignature } = JSON.parse(target);
      if (!bounded(submitSignature, 4096) || !submitSignature) throw notDispatched();
      task.approvedSubmitSignature = submitSignature;
    }
    if ((request.action === 'table' || script) && 'frame' in request && request.frame) {
      const { document } = JSON.parse(target);
      if (!bounded(document, 36)) throw notDispatched();
      task.observedDocument = document;
    }
    if (request.action === 'click' && target.startsWith('{') && ['link', 'download'].includes(JSON.parse(target).kind))
      task.chooser = false;
    if (!valid(entry)) throw notDispatched();
    const content = script ? previewBrowserScript(script, options.zh, script.ref ? JSON.parse(target).label : undefined) :
      previewBrowserOperation(request, target, options.zh, options.address);
    const downloadNotice = entry.downloadOutputs && (options.zh
      ? '此操作触发的下载可保存到工作区 .agent-tasks/browser-artifacts/。'
      : 'Files downloaded by this action may be saved under .agent-tasks/browser-artifacts/ in the workspace.');
    pending.set(task.id, entry);
    return { id: task.id, path: url, content: downloadNotice ? content + '\n' + downloadNotice : content };
  }

  async function executeControl(entry: PendingControl): Promise<BrowserToolResult> {
    if (entry.scope !== scope || !options.canUseTabs()) throw notDispatched();
    const { request, tab, page } = entry;
    switch (request.action) {
      case 'start':
        options.start();
        return JSON.stringify({ enabled: true, running: true, tabCount: options.tabs().length });
      case 'stop':
        options.stop();
        return JSON.stringify({ enabled: true, running: false, tabCount: 0 });
      case 'tabs': {
        const tabs = options.tabs();
        return JSON.stringify({ tabs, tabCount: tabs.length });
      }
      case 'openFile': {
        const grant = entry.workspacePage?.();
        const opened = grant && await options.openWorkspacePage?.(grant);
        if (!opened) throw notDispatched();
        return JSON.stringify({ ...opened, opened: true, path: grant.path });
      }
      case 'open': {
        if (entry.firstNavigation) {
          if (!options.canOpenFirst()) throw notDispatched();
          return options.openFirst(request.url);
        }
        const opened = await options.openTab(request.url);
        if (!opened) throw notDispatched();
        return JSON.stringify({ ...opened, opened: true });
      }
      case 'focus':
      case 'close': {
        const current = tab && options.tabs().find(target => target.targetId === tab.targetId);
        if (!current || current.url !== tab?.url || current.title !== tab.title) throw notDispatched();
        const ok = request.action === 'focus' ? options.focusTab(current.targetId) : options.closeTab(current.targetId);
        if (!ok) throw notDispatched();
        return JSON.stringify({ ok, targetId: current.targetId });
      }
      case 'screenshot': {
        if (!page || !tab || page !== options.current() || tab.targetId !== options.currentTab()?.targetId) throw notDispatched();
        actions++;
        try {
          const current = () => entry.scope === scope && page === options.current() && tab.targetId === options.currentTab()?.targetId;
          const image = await captureScreenshot(page, request.type ?? 'png', request.fullPage === true, current);
          if (!current()) throw notDispatched();
          return { text: JSON.stringify({ captured: true, targetId: tab.targetId,
            ...(request.fullPage ? { fullPage: true } : { viewport: true }) }), image };
        } finally { actions--; }
      }
      case 'dialog':
      case 'emulate':
      case 'resize': {
        if (!page || !tab || !entry.runId) throw notDispatched();
        const abort = effectsFor(entry.runId);
        const current = () => entry.scope === scope && options.current() === page && options.currentTab()?.targetId === tab.targetId;
        if (!current()) throw notDispatched();
        const context = { page, current, signal: abort.signal };
        actions++;
        try {
          if (request.action === 'dialog') return JSON.stringify({ ...await dialogs.respond(context, request), targetId: tab.targetId });
          if (emulationRunId !== entry.runId) clearEmulation();
          emulationRunId = entry.runId;
          const settings = request.action === 'resize' ? { viewport: { width: request.width, height: request.height } } : request;
          return JSON.stringify({ ...await emulation.apply(context, settings), targetId: tab.targetId });
        } finally {
          actions--;
        }
      }
      case 'console':
      case 'requests':
      case 'errors':
        if (!page || !tab || page !== options.current() || tab.targetId !== options.currentTab()?.targetId) throw notDispatched();
        return JSON.stringify({ targetId: tab.targetId, [request.action]: options.diagnostics(page, request.action, request.limit ?? 30) });
    }
  }

  async function execute(id: string): Promise<BrowserToolResult> {
    const entry = pending.get(id);
    pending.delete(id);
    if (!entry) throw notDispatched();
    if ('file' in entry) return executeFile(entry);
    if ('children' in entry) return executeBatch(entry);
    if ('frameInteraction' in entry) return executeFrameAction(entry);
    if ('scope' in entry) return executeControl(entry);
    if (!valid(entry)) throw notDispatched();
    if (entry.frameApproval && entry.task.request.action === 'snapshot' && entry.runId) {
      const { frame, targetId } = entry.frameApproval;
      const signal = effectsFor(entry.runId).signal;
      const current = () => !signal.aborted && valid(entry) && options.currentTab()?.targetId === targetId;
      actions++;
      try {
        const output = await readBrowserFrameSnapshot({ page: entry.page, current }, frame, entry.task.request);
        if (!current()) throw notDispatched();
        return JSON.stringify(output);
      } finally {
        actions--;
      }
    }
    if (entry.script && entry.runId) {
      const signal = effectsFor(entry.runId).signal;
      const { source, targetId } = entry.script;
      const current = () => !signal.aborted && valid(entry) && options.currentTab()?.targetId === targetId;
      if (!current()) throw notDispatched();
      const data: unknown = JSON.parse(await perform(entry, true));
      if (!current()) throw notDispatched();
      const result = await evaluateBrowserScript(source, data, signal);
      if (!current()) throw notDispatched();
      return JSON.stringify({ result: result ?? null });
    }
    options.onExecute?.(entry.page);
    if (entry.task.request.action === 'hover') {
      let lease: ReturnType<typeof acquireBrowserDebugger>;
      try { lease = acquireBrowserDebugger(entry.page); }
      catch { throw notDispatched(); }
      actions++;
      try {
        const point = JSON.parse(await perform(entry, true)) as { x: number; y: number };
        if (!valid(entry) || !lease.active() || !Number.isFinite(point.x) || !Number.isFinite(point.y)) throw notDispatched();
        try {
          await lease.session.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
        } catch {
          throw Object.assign(new Error(dispatchUnknown), { code: 'TOOL_OUTCOME_UNKNOWN' });
        }
        return JSON.stringify({ hovered: true });
      } finally {
        actions--;
        lease.release();
      }
    }
    const { request } = entry.task;
    if (request.action === 'click' && pageEffects && pageEffects.runId === entry.runId) {
      const { abort } = pageEffects;
      const current = () => !abort.signal.aborted && valid(entry);
      const receipt = await runArmedBrowserUpload({ page: entry.page, current, signal: abort.signal }, async () => {
        if (!current()) throw notDispatched();
        await perform(entry, true, true);
      });
      if (receipt !== undefined) return JSON.stringify(receipt);
    }
    const isPointer = request.action === 'drag' || request.action === 'clickCoords';
    const gesture = isPointer ? new AbortController() : undefined;
    const runSignal = entry.runId ? effectsFor(entry.runId).signal : undefined;
    const dispatch = async () => {
      if (request.action === 'wait' && request.loadState === 'networkidle') return waitForBrowserNetwork(entry, request);
      if (request.action !== 'drag' && request.action !== 'clickCoords')
        return perform(entry, true, request.action === 'click' && entry.task.chooser === true);
      const context = { page: entry.page, current: () => valid(entry),
        signal: runSignal && gesture ? AbortSignal.any([runSignal, gesture.signal]) : gesture?.signal };
      if (request.action === 'clickCoords') return JSON.stringify(await clickBrowserCoordinates(context, request));
      const points = JSON.parse(await perform(entry, true)) as {
        start: { x: number; y: number; label: string }; end: { x: number; y: number; label: string };
      };
      await dragBrowserPointer(context, points);
      return JSON.stringify({ dragged: { from: points.start.label, to: points.end.label } });
    };
    const executeAction = async () => {
      const target = options.currentTab();
      if (!entry.task.chooser || !entry.runId || !target || !['click', 'clickCoords', 'press'].includes(request.action))
        return dispatch();
      const { output, fileChooser, chooserUnavailable } = await observeBrowserChooser({
        page: entry.page, current: () => valid(entry), signal: runSignal,
        runId: entry.runId, scope: entry.task.scope, targetId: target.targetId,
      }, dispatch);
      if (fileChooser) return JSON.stringify({ actionResult: output, blockedByFileChooser: true, fileChooser });
      if (chooserUnavailable) return JSON.stringify({ actionResult: output, fileChooserUnavailable: true });
      return output;
    };
    const dispatchAction = () => runSignal && ['click', 'clickCoords', 'drag', 'fill', 'type', 'press', 'select'].includes(request.action)
      ? dialogs.around({ page: entry.page, current: () => valid(entry), signal: runSignal }, executeAction)
      : executeAction();
    const captureDownloads = async () => {
      if (!entry.downloadOutputs) return dispatchAction();
      const result = await observeBrowserActionDownloads({
        page: entry.page, current: () => valid(entry), signal: runSignal,
      }, entry.downloadOutputs, dispatchAction, result => typeof result === 'string');
      if (!result.downloads.length && !result.downloadErrors.length && !result.actionError) return result.output!;
      const receipt: Record<string, unknown> = typeof result.output === 'string'
        ? result.output.startsWith('{') ? JSON.parse(result.output) : { actionResult: result.output }
        : result.output ?? {};
      return JSON.stringify({ ...receipt, downloads: result.downloads,
        ...(result.downloadErrors.length && { downloadErrors: result.downloadErrors }),
        ...(result.actionError && { actionError: result.actionError }) });
    };
    let output: Awaited<ReturnType<typeof dispatch>> | { blockedByDialog: true; browserState: unknown };
    if (isPointer) actions++;
    try {
      output = await captureDownloads();
    } finally {
      gesture?.abort();
      if (isPointer) actions--;
    }
    if (typeof output !== 'string') return JSON.stringify(output);
    if (!browserOperationWrites(request) && !(request.action === 'wait' ? validWait(entry) : valid(entry))) throw notDispatched();
    if (request.action === 'navigate') {
      if (!valid(entry)) throw notDispatched();
      const destination = await options.navigate(request.url);
      if (!destination) throw notDispatched();
      return typeof destination === 'boolean' ? 'Navigation requested. Ask for a new snapshot after the page loads.' :
        JSON.stringify({ ...destination, navigated: true });
    }
    const fileChooser = request.action === 'snapshot' ? pendingBrowserChooser(entry.page) : undefined;
    return fileChooser ? JSON.stringify({ ...JSON.parse(output), blockedByFileChooser: true, fileChooser }) : output;
  }

  return {
    prepare, execute, cancel, invalidate, automating: () => {
      const page = options.current();
      return actions > 0 || !!(page && pendingBrowserChooser(page));
    },
    finishRun,
  };
}
