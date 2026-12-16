import type { BrowserFormField, BrowserPageRequest } from './browserToolContract.js';

export interface PageTask {
  scope: string;
  id: string;
  url: string;
  request: BrowserPageRequest;
  approved: boolean;
  testing: boolean;
  background?: boolean;
  chromeFormValues?: boolean;
  pointer?: boolean;
  nativePointer?: boolean;
  workspaceFiles?: boolean;
  download?: boolean;
  chooser?: boolean;
  extendedObservation?: boolean;
  observedDocument?: string;
  scriptObservation?: boolean;
  approvedSubmitSignature?: string;
  fileInput?: { marker?: string; remove?: boolean };
  expires: number;
}

interface Control {
  kind: 'field' | 'editor' | 'checkbox' | 'radio' | 'button' | 'link' | 'select' | 'file' | 'download';
  label: string;
  destination?: string;
  options?: string[];
  multiple?: true;
}

type Choice = { node: HTMLOptionElement; value: string };

interface Reference {
  node: HTMLElement;
  ownerDocument: Document;
  label: string;
  metadata: string;
  form: HTMLFormElement | null;
  choices?: Map<string, Choice>;
}

interface Registry {
  scope: string;
  document: Document;
  references: Map<string, Reference>;
  observedDocuments: WeakMap<Document, string>;
  submitters?: WeakMap<HTMLElement, string>;
}

// Serialized as a fixed function for a dedicated isolated world. Keep helpers
// local and use only platform APIs. A selector can scope a read or exact click.
export function pageTask(task: PageTask): string | null | Promise<string | null> {
  function unchanged() {
    const sameDocumentWait = task.extendedObservation && task.request.action === 'wait' && task.request.url &&
      URL.parse(task.url)?.origin === location.origin;
    return (location.href === task.url || sameDocumentWait) &&
      Date.now() <= task.expires && (task.testing || task.background || !document.hidden);
  }
  if (!unchanged()) return null;
  const world = globalThis as typeof globalThis & { browserTargets?: Registry };
  const { request, approved } = task;
  if (world.browserTargets?.scope !== task.scope || world.browserTargets.document !== document) {
    if (approved || ('ref' in request && request.ref)) return null;
    world.browserTargets = { scope: task.scope, document, references: new Map(), observedDocuments: new WeakMap() };
  }
  const refs = world.browserTargets.references;
  const observedFrame = (request.action === 'table' ||
      (task.scriptObservation && (request.action === 'snapshot' || request.action === 'text'))) && 'frame' in request ? request.frame : undefined;
  if (request.action === 'clickCoords') return task.nativePointer ? 'ready' : null;
  if (request.action === 'navigate' || (!approved && !observedFrame &&
      (request.action === 'snapshot' || request.action === 'table' || (request.action === 'text' && !request.ref)))) return 'ready';
  if (request.action === 'scroll' || (request.action === 'press' && !request.ref && ['PageUp', 'PageDown'].includes(request.key))) {
    if (!approved) return 'ready';
    const down = request.action === 'scroll' ? request.direction === 'down' : request.key === 'PageDown';
    const direction = down ? 1 : -1;
    refs.clear();
    const center = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    for (const start of [document.activeElement, center]) {
      for (let node = start; node && node !== document.scrollingElement; node = node.parentElement) {
        if (!/^(?:auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) continue;
        const before = node.scrollTop;
        if (down ? before >= node.scrollHeight - node.clientHeight : before <= 0) continue;
        node.scrollBy({ top: direction * Math.max(1, Math.round(node.clientHeight * 0.8)), behavior: 'instant' });
        const deltaY = node.scrollTop - before;
        if (deltaY) return JSON.stringify({ scrolled: true, deltaY });
      }
    }
    const before = scrollY;
    window.scrollBy({ top: direction * Math.max(1, Math.round(innerHeight * 0.8)), behavior: 'instant' });
    return JSON.stringify({ scrolled: scrollY !== before, deltaY: scrollY - before });
  }

  const protectedField = /pass(?:word|wd|code)|pwd|credential|secret|token|one[-_ ]?time|otp|verification|security[-_ ]?code|(?:^|\W)(?:pin|pass|pw)(?:\W|$)|credit[-_ ]?card|card[-_ ]?number|cvv|cvc|密码|口令|验证码|密钥|安全码|卡号/i;
  function htmlElement(node: unknown): node is HTMLElement {
    return !!node && typeof node === 'object' && (node as Element).namespaceURI === 'http://www.w3.org/1999/xhtml';
  }
  function tag<K extends keyof HTMLElementTagNameMap>(node: unknown, name: K): node is HTMLElementTagNameMap[K] {
    return htmlElement(node) && node.localName === name;
  }
  function frameDocument(node: unknown) {
    if (task.extendedObservation && tag(node, 'iframe')) {
      try { return node.contentDocument; }
      catch { return null; }
    }
    return null;
  }
  function parentAcrossRoots(node: Element): Element | null {
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode();
    if ('host' in root) return (root as ShadowRoot).host;
    return task.extendedObservation && node.ownerDocument !== document ? node.ownerDocument.defaultView?.frameElement ?? null : null;
  }
  function closestAcrossRoots(node: Element, selector: string) {
    for (let current: Element | null = node; current; current = parentAcrossRoots(current))
      if (current.matches(selector)) return current;
    return null;
  }
  function style(node: Element) {
    return node.ownerDocument.defaultView?.getComputedStyle(node);
  }
  const masked = (node: HTMLElement) => !['', 'none'].includes(style(node)?.getPropertyValue('-webkit-text-security') ?? '');
  function privateInput(node: HTMLInputElement | HTMLTextAreaElement) {
    return !['text', 'search', 'textarea', 'email', 'tel', 'url', 'number'].includes(node.type) || protectedInput(node);
  }
  function protectedInput(node: HTMLInputElement | HTMLTextAreaElement) {
    const labels = Array.from(node.labels ?? [], item => readText(item, 150, 20));
    return !['', 'on', 'off'].includes(node.autocomplete) || masked(node) ||
      protectedField.test([node.name, node.id, node.placeholder, node.getAttribute('aria-label'), ...labels].join(' '));
  }
  const editableSelector = '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';
  const buttonSelector = 'button,a[href],summary,[role=button],[role=link],input[type=button],input[type=submit],input[type=image]';
  const controlSelector = buttonSelector + ',input,textarea,select,' + editableSelector;
  const skip = 'script,style,noscript,template,input,textarea,select,option,[inert],[hidden],[aria-hidden=true],[contenteditable],[role=textbox]';
  const tableSelector = 'table,[role=table],[role=grid],[role=treegrid]';

  function hitInOpenRoots(doc: Document, x: number, y: number) {
    let hit = doc.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const child = hit.shadowRoot.elementFromPoint(x, y);
      if (!child || child === hit) break;
      hit = child;
    }
    return hit;
  }
  function visiblePoint(node: Element, rect: DOMRect): { x: number; y: number } | undefined {
    let doc = node.ownerDocument;
    const view = doc.defaultView;
    if (!view) return;
    const left = Math.max(0, rect.left);
    const right = Math.min(view.innerWidth, rect.right);
    const top = Math.max(0, rect.top);
    const bottom = Math.min(view.innerHeight, rect.bottom);
    if (right <= left || bottom <= top) return;
    let x = (left + right) / 2;
    let y = (top + bottom) / 2;
    let hit = hitInOpenRoots(doc, x, y);
    while (hit && hit !== node) hit = parentAcrossRoots(hit);
    if (!hit) return;
    for (let depth = 0; doc !== document && depth < 8; depth++) {
      const frame = doc.defaultView?.frameElement;
      if (!tag(frame, 'iframe') || frameDocument(frame) !== doc) return;
      const rect = frame.getBoundingClientRect();
      // Transforms can change the mapping. Do not guess a target position when they do.
      if (Math.abs(rect.width - frame.offsetWidth) > 1 || Math.abs(rect.height - frame.offsetHeight) > 1) return;
      x += rect.left + frame.clientLeft;
      y += rect.top + frame.clientTop;
      doc = frame.ownerDocument;
      if (hitInOpenRoots(doc, x, y) !== frame) return;
    }
    if (doc === document) return { x, y };
  }
  function visible(node: HTMLElement, box: DOMRect, control = false) {
    if (!node.isConnected || !node.checkVisibility({
      opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true,
    })) return false;
    if (!visiblePoint(node, box)) return false;
    if (!control) return true;
    const viewport = node.ownerDocument.defaultView!;
    const left = Math.max(0, box.left);
    const right = Math.min(viewport.innerWidth, box.right);
    const top = Math.max(0, box.top);
    const bottom = Math.min(viewport.innerHeight, box.bottom);
    const hit = hitInOpenRoots(node.ownerDocument, (left + right) / 2, (top + bottom) / 2);
    return !!hit && closestAcrossRoots(hit, controlSelector) === node;
  }
  function clean(text: string) {
    return text.replace(/[\p{Cf}\p{Cc}\s]+/gu, ' ').trim();
  }
  function* walk(root: ParentNode & Node, nodes: number, includeRoot = false) {
    if (includeRoot) yield root;
    const walkers = [(root.ownerDocument ?? document).createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)];
    let scopes = 1;
    for (let i = 0; walkers.length && i < nodes; i++) {
      const node = walkers.at(-1)?.nextNode();
      if (!node) { walkers.pop(); continue; }
      yield node;
      if (task.extendedObservation && scopes < 20 && htmlElement(node)) {
        const scope = node.shadowRoot ?? (task.scriptObservation ? undefined : frameDocument(node)?.body);
        if (scope && !closestAcrossRoots(node, '[inert],[hidden],[aria-hidden=true]')) {
          scopes++;
          walkers.push((scope.ownerDocument ?? document).createTreeWalker(scope, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT));
        }
      }
    }
  }
  function rootFor(selector?: string, frame?: string) {
    try {
      const root = frame ? frameDocument(document.querySelector(frame)) : document;
      if (!root) return null;
      if (!selector) return root.body;
      if (task.scriptObservation) {
        let selected: HTMLElement | null = null;
        for (const node of walk(root, 4000)) {
          if (!htmlElement(node) || !node.matches(selector)) continue;
          if (selected) return null;
          selected = node;
        }
        return selected;
      }
      const direct = root.querySelector<HTMLElement>(selector);
      if (direct || !task.extendedObservation) return direct;
      for (const item of walk(root, 4000)) if (htmlElement(item) && item.matches(selector)) return item;
      return null;
    }
    catch { return null; }
  }
  function readText(root: HTMLElement, budget: number, maxNodes: number, table?: HTMLElement) {
    const lines: string[] = [];
    let segments = 0;
    for (const item of walk(root, maxNodes * 3)) {
      if (budget <= 0) break;
      if (item.nodeType !== Node.TEXT_NODE) continue;
      const text = item as Text;
      const container = item.getRootNode();
      const parent = text.parentElement ?? ('host' in container ? (container as ShadowRoot).host : null);
      if (!htmlElement(parent) || closestAcrossRoots(parent, skip) || !text.length || masked(parent) ||
          (table && closestAcrossRoots(parent, tableSelector) !== table)) continue;
      const range = text.ownerDocument.createRange();
      const view = text.ownerDocument.defaultView;
      if (!view) continue;
      // A long article can be a single text node. Bound each measured range
      // rather than sharing the entire article when only one line is visible.
      for (let start = 0; start < Math.min(text.length, 16384) && budget > 0; start += 80) {
        if (++segments > maxNodes * 2) return lines.join('\n');
        const end = Math.min(start + 80, text.length);
        range.setStart(text, start);
        range.setEnd(text, end);
        // A partly visible run can include an offscreen line or horizontal overflow.
        const box = range.getBoundingClientRect();
        if (box.left < 0 || box.top < 0 || box.right > view.innerWidth || box.bottom > view.innerHeight ||
            !visible(parent, box)) continue;
        const value = clean(text.substringData(start, Math.min(end - start, budget)));
        if (value) {
          lines.push(value);
          budget -= value.length + 1;
        }
      }
    }
    return lines.join('\n');
  }
  function protectedAddress(url: URL) {
    const sensitivePage = /(?:^|[./_-])(?:sso|saml|oidc|oauth2?|auth(?:enticate|entication)?|sign[-_]?in|log[-_]?in|authorize|mfa|checkout|payment)(?:[./_-]|$)/i;
    return sensitivePage.test(url.hostname + url.pathname) || Array.from(url.searchParams.keys()).some(key => protectedField.test(key));
  }
  function protectedRead(node: HTMLElement) {
    const url = URL.parse(node.ownerDocument.URL);
    if (url && protectedAddress(url)) return true;
    const form = closestAcrossRoots(node, 'form,[role=form]');
    const passwordField = 'input[type=password],input[autocomplete~="one-time-code"],input[autocomplete^="cc-"]';
    return !!(form ?? node).querySelector(passwordField);
  }
  if (observedFrame) {
    const matches = document.querySelectorAll(observedFrame);
    const frame = matches[0];
    if (matches.length !== 1 || !tag(frame, 'iframe') || (task.scriptObservation &&
        (closestAcrossRoots(frame, skip) || !visible(frame, frame.getBoundingClientRect())))) return null;
    const target = frameDocument(frame);
    if (!target?.body) return null;
    const documents = world.browserTargets.observedDocuments;
    if (!approved) {
      const id = documents.get(target) ?? task.id;
      documents.set(target, id);
      return JSON.stringify({ document: id });
    }
    if (!task.observedDocument || documents.get(target) !== task.observedDocument) return null;
  }
  if (request.action === 'table') {
    if (!task.extendedObservation) return null;
    const root = rootFor(undefined, request.frame);
    if (!htmlElement(root) || closestAcrossRoots(root, skip) || protectedRead(root)) return null;
    type Cell = { text: string; header?: 'row' | 'column'; colSpan?: number; rowSpan?: number };
    const tables: { caption?: string; rows: Cell[][] }[] = [];
    let rowsLeft = request.limit ?? 20;
    let charsLeft = request.maxChars ?? 6000;
    let cellInspections = 0;
    let truncated = false;
    for (const table of walk(root, 4500)) {
      if (!htmlElement(table) || table.ownerDocument !== root.ownerDocument || !table.matches(tableSelector) ||
          (request.selector && !table.matches(request.selector)) || closestAcrossRoots(table, skip) || protectedRead(table)) continue;
      if (!table.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) continue;
      if (tables.length === 4 || rowsLeft <= 0 || charsLeft <= 0 || cellInspections >= 360) { truncated = true; break; }
      const captionNode = tag(table, 'table') ? table.caption : null;
      const caption = captionNode ? clean(readText(captionNode, 160, 24, table)) : '';
      if (protectedField.test([caption, table.id, table.getAttribute('aria-label')].join(' '))) continue;
      const rows: Cell[][] = [];
      let tableChars = 0;
      let sensitive = false;
      for (const row of walk(table, 2400)) {
        if (!htmlElement(row) || !row.matches('tr,[role=row]') || closestAcrossRoots(row, tableSelector) !== table ||
            closestAcrossRoots(row, skip) || !row.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) continue;
        const cells: Cell[] = [];
        const rowCells = tag(row, 'tr') ? row.cells : row.children;
        for (let index = 0; index < rowCells.length; index++) {
          const cell = rowCells[index];
          if (!htmlElement(cell) || !cell.matches('th,td,[role=cell],[role=gridcell],[role=rowheader],[role=columnheader]') ||
              closestAcrossRoots(cell, skip) || masked(cell) || !visible(cell, cell.getBoundingClientRect())) continue;
          if (++cellInspections > 360 || cells.length >= 20) { truncated = true; break; }
          const text = clean(readText(cell, 160, 24, table));
          if (protectedField.test(text)) { sensitive = true; break; }
          const remaining = charsLeft - tableChars;
          if (remaining <= 0) { truncated = true; break; }
          if (text.length > remaining) truncated = true;
          const header = cell.matches('[role=rowheader],th[scope=row],th[scope=rowgroup]') ? 'row' :
            cell.matches('[role=columnheader],th') ? 'column' : undefined;
          const nativeCell = tag(cell, 'th') || tag(cell, 'td');
          cells.push({ text: text.slice(0, remaining), ...(header && { header }),
            ...(nativeCell && cell.colSpan > 1 && { colSpan: cell.colSpan }), ...(nativeCell && cell.rowSpan > 1 && { rowSpan: cell.rowSpan }) });
          tableChars += Math.min(text.length, remaining);
        }
        if (sensitive) break;
        if (cells.length) {
          if (rows.length >= rowsLeft) { truncated = true; break; }
          rows.push(cells);
        }
        if (cellInspections >= 360 || tableChars >= charsLeft) { truncated = true; break; }
      }
      if (sensitive || !rows.length) continue;
      const sharedCaption = caption.slice(0, charsLeft - tableChars);
      if (sharedCaption.length < caption.length) truncated = true;
      tables.push({ ...(sharedCaption && { caption: sharedCaption }), rows });
      charsLeft -= tableChars + sharedCaption.length;
      rowsLeft -= rows.length;
    }
    return JSON.stringify({ origin: location.origin, tables, truncated });
  }
  function accessibleLabel(node: HTMLElement) {
    const root = node.getRootNode() as Document | ShadowRoot;
    const linked = node.getAttribute('aria-labelledby')?.trim().split(/\s+/u).slice(0, 10)
      .map(id => root.getElementById(id)).filter(htmlElement)
      .map(label => readText(label, 120, 20)).join(' ');
    return clean(linked || node.getAttribute('aria-label') || '').slice(0, 120);
  }
  function reachableChoice(node: HTMLInputElement) {
    return node.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) &&
      Array.from(node.labels ?? []).some(label => label.control === node &&
        visible(label, label.getBoundingClientRect()) && !closestAcrossRoots(label, '[inert],[hidden],[aria-hidden=true]'));
  }
  function dropdown(node: HTMLSelectElement) {
    if (node.options.length > 500 ||
        !['', 'on', 'off'].includes(node.autocomplete) || protectedField.test(node.name + ' ' + node.id)) return;
    const unique = new Map<string, Choice>();
    const seen = new Set<string>();
    for (const item of node.options) {
      if (item.matches(':disabled') || item.closest('[hidden],[aria-hidden=true],optgroup[disabled]')) continue;
      const appearance = style(item);
      if (!appearance || appearance.display === 'none' || appearance.visibility !== 'visible') continue;
      const name = clean(item.label);
      if (!name || name.length > 80 || protectedField.test(name)) continue;
      if (seen.has(name)) unique.delete(name);
      else {
        seen.add(name);
        // Keep the exact option element and value for revalidation after approval.
        if (unique.size < 20) unique.set(name, { node: item, value: item.value });
      }
    }
    return unique.size ? unique : undefined;
  }
  function describe(node: HTMLElement) {
    const editable = node.matches(editableSelector) && node.isContentEditable;
    const checkable = tag(node, 'input') && (node.type === 'checkbox' || node.type === 'radio');
    const editableAncestor = node.parentElement?.closest('[contenteditable], [role=textbox]');
    if (closestAcrossRoots(node, '[hidden],[inert],[aria-hidden=true],[aria-disabled=true]') || editableAncestor ||
        (!editable && node.hasAttribute('contenteditable')) || node.matches(':disabled') ||
        (!visible(node, node.getBoundingClientRect(), true) && !(checkable && reachableChoice(node)))) return;
    let info: Control;
    let form: HTMLFormElement | null = null;
    let choices: Map<string, Choice> | undefined;
    if (tag(node, 'a')) {
      const href = URL.parse(node.href);
      const download = node.hasAttribute('download');
      if (!href || href.username || href.password || (download && !task.workspaceFiles) ||
          (!/^https?:$/.test(href.protocol) && !(download && href.protocol === 'blob:' &&
            href.origin === node.ownerDocument.defaultView?.origin))) return;
      info = { kind: download ? 'download' : 'link', label: readText(node, 150, 25), ...(!download && { destination: href.href }) };
    } else if (editable) {
      if (masked(node) || closestAcrossRoots(node, '[aria-readonly=true]') ||
          protectedField.test([node.id, node.getAttribute('name'), node.getAttribute('autocomplete')].join(' '))) return;
      info = { kind: 'editor', label: accessibleLabel(node) };
    } else if (node.matches(buttonSelector)) {
      form = tag(node, 'button') || tag(node, 'input') ? node.form : node.closest('form');
      if (form && [...form.elements].some(item =>
        (tag(item, 'input') || tag(item, 'textarea')) && privateInput(item) &&
        !['hidden', 'button', 'submit', 'checkbox', 'radio'].includes(item.type))) return;
      info = { kind: 'button', label: accessibleLabel(node) || readText(node, 150, 25) ||
        (tag(node, 'input') ? clean(node.getAttribute('alt') || node.value).slice(0, 120) : '') };
      if (form && (tag(node, 'button') || tag(node, 'input')) &&
          (node.type === 'submit' || node.type === 'image'))
        info.destination = node.hasAttribute('formaction') ? node.formAction : form.action;
    } else if (tag(node, 'select')) {
      choices = dropdown(node);
      if (!choices) return;
      form = node.form;
      const label = node.labels[0];
      info = { kind: 'select', label: label ? readText(label, 120, 20) : '', options: [...choices.keys()],
        ...(node.multiple && { multiple: true }) };
    } else if (tag(node, 'input') || tag(node, 'textarea')) {
      const file = tag(node, 'input') && node.type === 'file';
      if (node.readOnly || (file ? !task.workspaceFiles || node.webkitdirectory :
          checkable ? protectedInput(node) : privateInput(node))) return;
      form = node.form;
      const label = node.labels?.[0];
      const kind = file ? 'file' : checkable ? (node.type === 'checkbox' ? 'checkbox' : 'radio') : 'field';
      info = { kind, label: (label && readText(label, 120, 20)) || clean(node.placeholder).slice(0, 120) };
    } else return;
    if (!info.label) info.label = accessibleLabel(node);
    if (!info.label || protectedField.test(info.label)) return;
    const signature = JSON.stringify([info, node.id, node.getAttribute('name'), node.getAttribute('type'),
      node.getAttribute('formmethod'), form?.action, form?.method,
      info.kind === 'download' ? node.getAttribute('href') : null,
      checkable && tag(node, 'input') ? node.getAttribute('value') : null]);
    return { info, signature, form, choices };
  }

  function iframeSelector(frame: HTMLIFrameElement) {
    const path: string[] = [];
    let node: Element | null = frame;
    while (node && node !== document.body && path.length < 12) {
      let position = 1;
      for (let sibling = node.previousElementSibling; sibling && position <= 600; sibling = sibling.previousElementSibling)
        position++;
      if (position > 600) return;
      path.unshift((node === frame ? 'iframe' : '') + ':nth-child(' + position + ')');
      node = node.parentElement;
    }
    if (node !== document.body) return;
    const selector = ['body', ...path].join(' > ');
    if (document.querySelector(selector) === frame) return selector;
  }

  function visibleCrossOriginFrames(root: HTMLElement) {
    const hints: { selector: string; originHint: string }[] = [];
    if (!task.extendedObservation || root.getRootNode() !== document) return hints;
    const frames = tag(root, 'iframe') ? [root] : root.querySelectorAll('iframe');
    for (let index = 0; index < Math.min(frames.length, 128) && hints.length < 8; index++) {
      const frame = frames[index];
      if (frame.hasAttribute('srcdoc') || frame.contentDocument ||
          closestAcrossRoots(frame, '[inert],[hidden],[aria-hidden=true]') || !visible(frame, frame.getBoundingClientRect())) continue;
      const source = URL.parse(frame.src);
      if (!source || !['http:', 'https:'].includes(source.protocol) ||
          source.username || source.password || source.origin === location.origin) continue;
      const selector = iframeSelector(frame);
      if (selector) hints.push({ selector, originHint: source.origin });
    }
    return hints;
  }

  if ((request.action === 'text' && !request.ref) || request.action === 'snapshot') {
    const root = rootFor(request.selector, request.frame);
    if (!htmlElement(root) || closestAcrossRoots(root, skip) || masked(root) || (task.scriptObservation && protectedRead(root))) return null;
    const limit = request.maxChars ?? 6000;
    const query = request.query?.toLocaleLowerCase();
    const text = request.action === 'snapshot' && request.interactive ? '' : readText(root, query ? 16000 : limit, query ? 3500 : 2000);
    const excerpt = (query || task.scriptObservation ? text.split('\n').filter(line =>
      (!task.scriptObservation || !protectedField.test(line)) && (!query || line.toLocaleLowerCase().includes(query))).join('\n') : text).slice(0, limit);
    if (request.action === 'text') return JSON.stringify({ origin: location.origin, text: excerpt });
    if (task.scriptObservation) {
      const accessibility: { role: string; name: string }[] = [];
      const roles: Record<Control['kind'], string> = { button: 'button', link: 'link', download: 'link', checkbox: 'checkbox',
        radio: 'radio', select: 'combobox', editor: 'textbox', field: 'textbox', file: 'button' };
      let scanned = 0;
      let budget = limit;
      for (const node of walk(root, 6000, true)) {
        if (accessibility.length >= (request.limit ?? 40) || scanned >= 500 || budget <= 0) break;
        if (!htmlElement(node) || !node.matches(controlSelector)) continue;
        scanned++;
        const info = describe(node)?.info;
        if (!info?.label || protectedField.test(info.label)) continue;
        accessibility.push({ role: roles[info.kind], name: info.label.slice(0, budget) });
        budget -= info.label.length;
      }
      return JSON.stringify({ origin: location.origin, accessibility });
    }
    refs.clear();
    const controls: (Control & { ref: string; url?: string; frame?: string; optionValues?: { label: string; value: string }[] })[] = [];
    let scanned = 0;
    for (const node of walk(root, 6000)) {
      if (controls.length >= (request.limit ?? 40) || scanned >= 500) break;
      if (!htmlElement(node) || !node.matches(controlSelector)) continue;
      const i = scanned++;
      const target = describe(node);
      if (!target) continue;
      if (query && ![target.info.label, ...(target.info.options ?? [])].some(text => text.toLocaleLowerCase().includes(query))) continue;
      const ref = task.id + '.' + i;
      refs.set(ref, { node, ownerDocument: node.ownerDocument, label: target.info.label,
        form: target.form, metadata: target.signature, choices: target.choices });
      const { kind, label, options, multiple } = target.info;
      const optionValues = task.chromeFormValues && target.choices && [...target.choices].flatMap(([label, choice]) =>
        choice.value.length <= 200 && !protectedField.test(choice.value) && !/[\p{Cc}\p{Cf}]/u.test(choice.value)
          ? [{ label, value: choice.value }] : []);
      const link = request.urls && target.info.destination ? URL.parse(target.info.destination) : null;
      const url = link && /^https?:$/.test(link.protocol) && !link.username && !link.password
        ? (link.origin + link.pathname).slice(0, 512) : undefined;
      const frameUrl = node.ownerDocument !== document ? URL.parse(node.ownerDocument.URL) : null;
      const frame = frameUrl && /^https?:$/.test(frameUrl.protocol) ? (frameUrl.origin + frameUrl.pathname).slice(0, 512) : undefined;
      controls.push({ ref, kind, label, options, multiple, url, frame, ...(optionValues && { optionValues }) });
    }
    const crossOriginFrames = request.frame ? [] : visibleCrossOriginFrames(root);
    return JSON.stringify({ origin: location.origin, text: excerpt, controls,
      ...(crossOriginFrames.length && { crossOriginFrames }) });
  }

  if (request.action === 'wait') {
    const { selector, selectorState, text, textGone, url, loadState, timeMs = 0, timeoutMs = 5000 } = request;
    if (!approved) return 'ready';
    function matchesControlState(node: HTMLElement) {
      if (!node.matches(controlSelector + ',[role=checkbox],[role=radio],[role=switch]') ||
          closestAcrossRoots(node, '[hidden],[inert],[aria-hidden=true]') || !visible(node, node.getBoundingClientRect()) ||
          (tag(node, 'input') && (node.type === 'password' || protectedInput(node))) ||
          protectedField.test([node.id, node.getAttribute('name'), node.getAttribute('aria-label')].join(' '))) return false;
      if (selectorState === 'enabled' || selectorState === 'disabled') {
        const disabled = node.matches(':disabled') || !!closestAcrossRoots(node, '[aria-disabled=true]');
        return disabled === (selectorState === 'disabled');
      }
      const checked = tag(node, 'input') && ['checkbox', 'radio'].includes(node.type) ?
        String(node.checked) : node.getAttribute('aria-checked');
      return checked === (selectorState === 'checked' ? 'true' : 'false');
    }
    const start = performance.now();
    const registry = world.browserTargets;
    return new Promise<string | null>(resolve => {
      function check() {
        if (!unchanged() || world.browserTargets !== registry) return resolve(null);
        const elapsed = performance.now() - start;
        const selected = selector ? rootFor(selector) : null;
        const visibleText = (text || textGone) && document.body ? readText(document.body, 12000, 2000) : '';
        const selectorMatches = !selector || (htmlElement(selected) && (selectorState ? matchesControlState(selected) :
          selected.closest(skip) ? !!describe(selected) : visible(selected, selected.getBoundingClientRect())));
        const ready = !loadState || document.readyState === 'complete' ||
          (loadState === 'domcontentloaded' && document.readyState === 'interactive');
        const matches = elapsed >= timeMs && ready && selectorMatches && (!url || location.href.includes(url)) &&
          (!text || visibleText.includes(text)) && (!textGone || !visibleText.includes(textGone));
        if (matches || elapsed >= timeoutMs) return resolve(JSON.stringify({ matched: matches }));
        setTimeout(check, Math.min(150, timeoutMs - elapsed));
      }
      check();
    });
  }

  function currentReference(ref: string) {
    const saved = refs.get(ref);
    if (!saved) return;
    const actual = describe(saved.node);
    if (!actual || actual.signature !== saved.metadata || saved.form !== actual.form) return;
    return { saved, actual, node: saved.node };
  }

  if (request.action === 'text' && request.ref) {
    const current = currentReference(request.ref);
    if (!task.extendedObservation || !current || !['button', 'link', 'download'].includes(current.actual.info.kind) ||
        protectedRead(current.node)) return null;
    if (!approved) return JSON.stringify({ label: current.actual.info.label });
    const query = request.query?.toLocaleLowerCase();
    const limit = request.maxChars ?? 6000;
    const lines = readText(current.node, query ? 12000 : limit, 500).split('\n');
    const visibleText = lines.filter(line => !protectedField.test(line) && (!query || line.toLocaleLowerCase().includes(query))).join('\n');
    return JSON.stringify({ origin: location.origin, text: visibleText.slice(0, limit) });
  }

  type CurrentReference = NonNullable<ReturnType<typeof currentReference>>;

  function selectChoices(current: CurrentReference, selection: { option: string } | { values: string[] }) {
    const { node, saved, actual } = current;
    if (!tag(node, 'select') || !saved.choices || !actual.choices) return;
    const desired = 'option' in selection ? [selection.option] : [...new Set(selection.values)];
    if (!desired.length || (!node.multiple && desired.length !== 1)) return;
    const entries = [...saved.choices];
    const selected: { label: string; item: HTMLOptionElement; value: string }[] = [];
    for (const value of desired) {
      const matches = 'option' in selection || !task.chromeFormValues ? entries.filter(([label]) => label === value) :
        entries.filter(([, choice]) => choice.value === value && !protectedField.test(value));
      if (matches.length !== 1) return;
      const [label, choice] = matches[0];
      const live = actual.choices.get(label);
      if (!live || live.node !== choice.node || live.value !== choice.value) return;
      selected.push({ label, item: live.node, value: live.value });
    }
    if (node.multiple) {
      const admitted = new Set([...actual.choices.values()].map(choice => choice.node));
      if ([...node.selectedOptions].some(option => !admitted.has(option))) return;
    }
    return { node, selected };
  }

  type AvailableSelection = NonNullable<ReturnType<typeof selectChoices>>;

  function matchesSelection({ node, selected }: AvailableSelection) {
    return node.selectedOptions.length === selected.length && selected.every(choice =>
      choice.item.selected && choice.item.value === choice.value && node.contains(choice.item));
  }

  function applySelection({ node, selected }: AvailableSelection) {
    const entries = new Set(selected.map(choice => choice.item));
    if (node.multiple) {
      for (const option of node.options) option.selected = entries.has(option);
    } else node.selectedIndex = selected[0].item.index;
    node.dispatchEvent(new Event('input', { bubbles: true }));
    if (node.isConnected) node.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function fieldText(node: HTMLElement) {
    return tag(node, 'input') || tag(node, 'textarea') ? node.value : node.innerText;
  }

  function enterText(ref: string, node: HTMLElement, value: string, emitChange = false) {
    if (tag(node, 'input') || tag(node, 'textarea')) {
      if (node.maxLength >= 0 && value.length > node.maxLength) return false;
      const realm = node.ownerDocument.defaultView as (Window & typeof globalThis) | null;
      if (!realm) return false;
      const prototype = tag(node, 'input') ? realm.HTMLInputElement.prototype : realm.HTMLTextAreaElement.prototype;
      const set = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      const before = node.value;
      set?.call(node, value);
      if (node.value !== value) {
        set?.call(node, before);
        return false;
      }
      node.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      if (emitChange && node.isConnected) node.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      node.focus({ preventScroll: true });
      const doc = node.ownerDocument;
      if (!unchanged() || (node.getRootNode() as Document | ShadowRoot).activeElement !== node ||
          currentReference(ref)?.node !== node) return false;
      const selection = doc.getSelection();
      if (!selection) return false;
      const range = doc.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
      // Keep the page editor's input events and normal undo history.
      doc.execCommand(value ? 'insertText' : 'delete', false, value);
    }
    return node.isConnected && fieldText(node) === value;
  }

  function implicitEnter(node: HTMLElement, form: HTMLFormElement | null):
    { signature: string; destination?: string; method?: string; submit?(): void } | undefined {
    if (!tag(node, 'input') || privateInput(node) || protectedRead(node)) return;
    const keyOnly = { signature: 'Enter' };
    if (!form) return keyOnly;
    const elements = [...form.elements];
    if (elements.some(item => (tag(item, 'input') || tag(item, 'textarea')) && privateInput(item) &&
        !['hidden', 'button', 'submit', 'reset', 'checkbox', 'radio'].includes(item.type))) return;
    const owner = node.ownerDocument;
    const submitter = [...owner.querySelectorAll('button,input[type=submit],input[type=image]')].find(item =>
      (tag(item, 'button') || tag(item, 'input')) && item.form === form && (item.type === 'submit' || item.type === 'image'));
    const button = tag(submitter, 'button') || tag(submitter, 'input') ? submitter : undefined;
    if (button && (button.type === 'image' || button.matches(':disabled'))) return keyOnly;
    if (!button && elements.filter(item => tag(item, 'input') &&
      ['text', 'search', 'url', 'tel', 'email', 'password', 'date', 'month', 'week', 'time', 'datetime-local', 'number'].includes(item.type)).length > 1)
      return keyOnly;
    const dest = URL.parse(button?.hasAttribute('formaction') ? button.formAction : form.action);
    const target = button?.getAttribute('formtarget') ?? form.getAttribute('target') ?? owner.querySelector('base[target]')?.getAttribute('target');
    const method = button?.hasAttribute('formmethod') ? button.formMethod : form.method;
    if (!dest || !/^https?:$/.test(dest.protocol) || dest.origin !== owner.defaultView?.location.origin ||
        dest.username || dest.password || dest.href.length > 2048 || protectedAddress(dest) ||
        (target && target.toLowerCase() !== '_self') || (method !== 'get' && method !== 'post')) return;
    let marker: string | undefined;
    if (button) {
      const registry = world.browserTargets!;
      registry.submitters ??= new WeakMap();
      marker = registry.submitters.get(button);
      if (!marker && !approved) {
        marker = task.id;
        registry.submitters.set(button, marker);
      }
      if (!marker) return;
    }
    const signature = JSON.stringify([dest.href, method, target, marker, form.enctype, form.noValidate,
      button?.getAttribute('formenctype'), button?.formNoValidate, button?.name, button?.value]);
    return { signature, destination: dest.href, method, submit: () => {
      const realm = owner.defaultView as (Window & typeof globalThis) | null;
      realm?.HTMLFormElement.prototype.requestSubmit.call(form, button);
    } };
  }

  function formField(field: BrowserFormField) {
    const current = currentReference(field.ref);
    if (!current) return;
    const { node, actual } = current;
    const label = actual.info.label;
    if (field.type === 'select') {
      const selection = selectChoices(current, { values: typeof field.value === 'string' ? [field.value] : field.value });
      if (!selection) return;
      return { node, label, options: selection.selected.map(choice => choice.label), apply: () => applySelection(selection),
        matches: () => matchesSelection(selection) };
    }
    if (field.type !== 'text') {
      if (!tag(node, 'input') || actual.info.kind !== field.type) return;
      return { node, label, apply() {
        // A requested radio clear can be satisfied by a later selection in its group.
        if (node.checked !== field.value && (field.type === 'checkbox' || field.value)) node.click();
      }, matches: () => node.checked === field.value };
    }
    if (actual.info.kind !== 'field' && actual.info.kind !== 'editor') return;
    return { node, label, apply: () => enterText(field.ref, node, field.value, true), matches: () => fieldText(node) === field.value };
  }

  if (request.action === 'fill' && 'fields' in request) {
    const accepted = request.fields.flatMap(field => {
      const target = formField(field);
      return target ? [{ ref: field.ref, ...target }] : [];
    });
    if (accepted.length !== request.fields.length) return null;
    if (!approved) return JSON.stringify({ fields: accepted.map(({ ref, label, options }) => ({ ref, label, options })) });
    const applied = [];
    let stoppedAt: string | undefined;
    for (const [index, field] of request.fields.entries()) {
      stoppedAt = field.ref;
      const current = formField(field);
      if (!unchanged() || !current || current.node !== accepted[index].node) break;
      if (current.apply() === false) break;
      applied.push({ ref: field.ref, ...current });
      stoppedAt = undefined;
    }
    const filled = applied.filter(field => field.node.isConnected && field.matches()).map(field => field.ref);
    return JSON.stringify({ filled, completed: filled.length === request.fields.length, ...(stoppedAt && { stoppedAt }) });
  }

  if (request.action === 'drag') {
    if (!task.nativePointer) return null;
    function endpoint(ref: string) {
      const saved = refs.get(ref);
      if (!saved) return;
      const actual = describe(saved.node);
      if (!actual || actual.signature !== saved.metadata || actual.form !== saved.form) return;
      const point = visiblePoint(saved.node, saved.node.getBoundingClientRect());
      if (point) return { ...point, label: actual.info.label };
    }
    const start = endpoint(request.startRef);
    const end = endpoint(request.endRef);
    return start && end ? JSON.stringify({ start, end }) : null;
  }
  if (!('ref' in request || request.action === 'click')) return null;
  let ref = request.ref;
  if (request.action === 'click' && !ref && request.text) {
    const root = rootFor(request.selector);
    if (!htmlElement(root)) return null;
    const candidates: HTMLElement[] = [];
    for (const candidate of walk(root, 6000)) {
      if (htmlElement(candidate) && candidate.matches(buttonSelector)) candidates.push(candidate);
      if (candidates.length >= 500) break;
    }
    if (root.matches(buttonSelector)) candidates.unshift(root);
    const matches = candidates.flatMap(node => {
      const target = describe(node);
      return target && target.info.label === request.text ? [{ node, target }] : [];
    });
    if (matches.length !== 1) return null;
    const { node, target } = matches[0];
    ref = task.id + '.0';
    if (!approved) refs.set(ref, { node, ownerDocument: node.ownerDocument, label: target.info.label,
      form: target.form, metadata: target.signature });
    else if (refs.get(ref)?.node !== node) return null;
  }
  const saved = ref && refs.get(ref);
  if (!saved) return null;
  const { node } = saved;
  if (request.action === 'scrollIntoView') {
    const current = (element: HTMLElement) => element.isConnected &&
      !closestAcrossRoots(element, '[hidden],[inert],[aria-hidden=true],[aria-disabled=true]') &&
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    if (node.ownerDocument !== saved.ownerDocument || node.getRootNode({ composed: true }) !== saved.ownerDocument ||
        !current(node) || node.matches(':disabled,input[type=password]')) return null;
    for (let owner = saved.ownerDocument, depth = 0; owner !== document; depth++) {
      const frame = owner.defaultView?.frameElement;
      if (depth >= 8 || !tag(frame, 'iframe') || frameDocument(frame) !== owner || !current(frame)) return null;
      owner = frame.ownerDocument;
    }
    if (!approved) return JSON.stringify({ label: saved.label });
    if (!unchanged()) return null;
    node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    refs.clear();
    return JSON.stringify({ inViewport: visible(node, node.getBoundingClientRect(), true) });
  }
  const actual = describe(node);
  if (!actual || actual.signature !== saved.metadata || saved.form !== actual.form) return null;
  function pointer() {
    const point = visiblePoint(node, node.getBoundingClientRect());
    return point ? JSON.stringify(point) : null;
  }
  if (task.fileInput) return !approved ? JSON.stringify({ kind: actual.info.kind, label: actual.info.label }) : null;
  if (request.action === 'hover') return approved ? pointer() : JSON.stringify(actual.info);
  if (request.action === 'select') {
    const choice = selectChoices({ node, saved, actual }, request);
    if (!choice) return null;
    if (!approved) return JSON.stringify({ ...actual.info, selectedLabels: choice.selected.map(item => item.label) });
    if (!unchanged()) return null;
    applySelection(choice);
    const completed = node.isConnected && matchesSelection(choice);
    if ('option' in request) return completed ? 'Option selected. Its effect is unverified.' : null;
    const selected = choice.selected.filter(item => item.item.selected && item.item.value === item.value &&
      node.contains(item.item)).map(item => task.chromeFormValues ? item.value : item.label);
    return JSON.stringify({ completed, selected });
  }
  if (request.action === 'click' ? !['button', 'link'].includes(actual.info.kind) &&
      !(task.download && actual.info.kind === 'download') && !(task.chooser && actual.info.kind === 'file') :
      !['field', 'editor'].includes(actual.info.kind)) return null;
  if (request.action === 'type' && request.submit && ref) {
    const plan = implicitEnter(node, saved.form);
    if (!plan) return null;
    if (!approved) return JSON.stringify({ ...actual.info, destination: plan.destination, submitMethod: plan.method, submitSignature: plan.signature });
    if (!unchanged() || task.approvedSubmitSignature !== plan.signature) return null;
    const typed = enterText(ref, node, request.text);
    const current = typed && unchanged() ? currentReference(ref) : undefined;
    const live = current?.node === node ? implicitEnter(node, current.saved.form) : undefined;
    if (!live || live.signature !== plan.signature) return JSON.stringify({ typed, enterDispatched: false });
    if (live.submit) {
      live.submit();
      return JSON.stringify({ typed, enterDispatched: true, submitRequested: true });
    }
    const enter = { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, composed: true };
    node.dispatchEvent(new KeyboardEvent('keydown', enter));
    if (unchanged() && currentReference(ref)?.node === node) node.dispatchEvent(new KeyboardEvent('keyup', enter));
    return JSON.stringify({ typed, enterDispatched: true });
  }
  if (!approved) return JSON.stringify(actual.info);
  if (Date.now() > task.expires) return null;
  if (request.action === 'click') {
    if (task.pointer) return pointer();
    node.click();
    return 'Click dispatched. Its effect is unverified.';
  }
  if (request.action === 'press') {
    // Dispatch on this checked element only. A native keystroke could instead
    // reach a password field if a page moved focus after the user's decision.
    const init = { key: request.key, code: request.key, bubbles: true, cancelable: true };
    node.dispatchEvent(new KeyboardEvent('keydown', init));
    if (ref && currentReference(ref)?.node === node) node.dispatchEvent(new KeyboardEvent('keyup', init));
    return 'Key event dispatched. Native keyboard actions and form submission are not guaranteed.';
  }
  if ((request.action !== 'fill' && request.action !== 'type') || !ref || request.submit) return null;
  const typed = enterText(ref, node, request.text);
  if (request.action === 'type') return JSON.stringify({ typed });
  return typed ? 'Text entered. No submit action requested.' : null;
}
