import {
  browserBatchActions, browserBatchLimit, browserKeys, browserLoadStates, browserPointerButtons, browserPointerModifiers, browserScriptData,
  browserSelectorStates, isBrowserFileAction, isBrowserScriptSource, type BrowserBatchAction, type BrowserFileRequest,
  type BrowserFormField, type BrowserFrameAction, type BrowserPageRequest, type BrowserRequest,
} from '../../../plugins/extensions/browser-control/browserToolContract.js';
import { webAddress } from '../../shared/network/web-address.js';
import { isBrowserMetadataHost } from '../core/network/metadata-host.js';

const stale = 'The visible page or target changed. Do not reuse the reference or retry automatically.';
const unsafe = 'Unsupported browser operation or sensitive address.';
export const notDispatched = () => Object.assign(new Error(stale), { code: 'BROWSER_NOT_DISPATCHED' });
export const unsupported = () => Object.assign(new Error(unsafe), { code: 'BROWSER_UNSUPPORTED_ACTION' });

function browserFrameOrigin(value: unknown) {
  const address = webAddress(value);
  if (!address || address.length > 512) return;
  const url = new URL(address);
  if (!isBrowserMetadataHost(url.hostname) && url.href === url.origin + '/') return url.origin;
}

const selectorSegment = /^(?:(?:[a-z][a-z\d-]*)?(?:[.#]-?[_\p{L}][_\p{L}\p{N}\p{M}-]*){1,3}|[a-z][a-z\d-]*)?(?::nth-(?:child|of-type)\([1-9]\d{0,2}\))?$/iu;

export function isBrowserFrameSelector(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 300 && value.split('>').every(segment =>
    segment.trim().length > 0 && selectorSegment.test(segment.trim()));
}

const isRef = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}\.\d{1,3}$/.test(value);
export const bounded = (value: unknown, limit: number): value is string =>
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

export function isFileOperation(request: BrowserRequest): request is BrowserFileRequest {
  return isBrowserFileAction(request.action);
}

export function isFrameAction(request: BrowserRequest): request is BrowserFrameAction {
  return request.action === 'frameClick' || request.action === 'frameFill';
}

export function isPageOperation(request: BrowserRequest): request is BrowserPageRequest {
  return !isFileOperation(request) && !isFrameAction(request) && request.action !== 'evaluate' &&
    !['start', 'stop', 'tabs', 'focus', 'close', 'open', 'openFile', 'screenshot', 'console', 'requests', 'errors', 'dialog', 'emulate', 'resize', 'batch'].includes(request.action);
}

export function browserOperationWrites(request: BrowserRequest) {
  return !['snapshot', 'text', 'table', 'evaluate', 'screenshot', 'wait', 'tabs', 'console', 'requests', 'errors'].includes(request.action);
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
