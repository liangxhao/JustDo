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
  metadata: string;
  form: HTMLFormElement | null;
  choices?: Map<string, Choice>;
}

interface Registry {
  scope: string;
  document: Document;
  references: Map<string, Reference>;
}

// Serialized as a fixed function for a dedicated isolated world. Keep helpers
// local and use only platform APIs. A selector can scope a read or exact click.
export function pageTask(task: PageTask): string | null | Promise<string | null> {
  function unchanged() {
    return location.href === task.url && Date.now() <= task.expires && (task.testing || task.background || !document.hidden);
  }
  if (!unchanged()) return null;
  const world = globalThis as typeof globalThis & { browserTargets?: Registry };
  const { request, approved } = task;
  if (world.browserTargets?.scope !== task.scope || world.browserTargets.document !== document) {
    if (approved || ('ref' in request && request.ref)) return null;
    world.browserTargets = { scope: task.scope, document, references: new Map() };
  }
  const refs = world.browserTargets.references;
  if (request.action === 'clickCoords') return task.nativePointer ? 'ready' : null;
  if (request.action === 'navigate' || (!approved && (request.action === 'snapshot' || request.action === 'text'))) return 'ready';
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
  const masked = (node: HTMLElement) => !['', 'none'].includes(getComputedStyle(node).getPropertyValue('-webkit-text-security'));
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
  function visible(node: HTMLElement, box: DOMRect, control = false) {
    if (!node.isConnected || node.ownerDocument !== document || !node.checkVisibility({
      opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true,
    })) return false;
    const left = Math.max(0, box.left);
    const right = Math.min(innerWidth, box.right);
    const top = Math.max(0, box.top);
    const bottom = Math.min(innerHeight, box.bottom);
    if (right <= left || bottom <= top) return false;
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return !!hit && node.contains(hit) && (!control || hit.closest(controlSelector) === node);
  }
  function clean(text: string) {
    return text.replace(/[\p{Cf}\p{Cc}\s]+/gu, ' ').trim();
  }
  function rootFor(selector?: string) {
    if (!selector) return document.body;
    try { return document.querySelector<HTMLElement>(selector); }
    catch { return null; }
  }
  function readText(root: HTMLElement, budget: number, maxNodes: number) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = new Range();
    const lines: string[] = [];
    let segments = 0;
    for (let i = 0; i < maxNodes && budget > 0; i++) {
      const text = walker.nextNode() as Text | null;
      if (!text) break;
      const parent = text.parentElement;
      if (!(parent instanceof HTMLElement) || parent.closest(skip) || !text.length || masked(parent)) continue;
      // A long article can be a single text node. Bound each measured range
      // rather than sharing the entire article when only one line is visible.
      for (let start = 0; start < Math.min(text.length, 16384) && budget > 0; start += 80) {
        if (++segments > maxNodes * 2) return lines.join('\n');
        const end = Math.min(start + 80, text.length);
        range.setStart(text, start);
        range.setEnd(text, end);
        // A partly visible run can include an offscreen line or horizontal overflow.
        const box = range.getBoundingClientRect();
        if (box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight ||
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
  function accessibleLabel(node: HTMLElement) {
    const linked = node.getAttribute('aria-labelledby')?.trim().split(/\s+/u).slice(0, 10)
      .map(id => document.getElementById(id)).filter((label): label is HTMLElement => label instanceof HTMLElement)
      .map(label => readText(label, 120, 20)).join(' ');
    return clean(linked || node.getAttribute('aria-label') || '').slice(0, 120);
  }
  function reachableChoice(node: HTMLInputElement) {
    return node.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) &&
      Array.from(node.labels ?? []).some(label => label.control === node &&
        visible(label, label.getBoundingClientRect()) && !label.closest('[inert],[hidden],[aria-hidden=true]'));
  }
  function dropdown(node: HTMLSelectElement) {
    if (node.options.length > 500 ||
        !['', 'on', 'off'].includes(node.autocomplete) || protectedField.test(node.name + ' ' + node.id)) return;
    const unique = new Map<string, Choice>();
    const seen = new Set<string>();
    for (const item of node.options) {
      if (item.matches(':disabled') || item.closest('[hidden],[aria-hidden=true],optgroup[disabled]')) continue;
      const style = getComputedStyle(item);
      if (style.display === 'none' || style.visibility !== 'visible') continue;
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
    const checkable = node instanceof HTMLInputElement && (node.type === 'checkbox' || node.type === 'radio');
    const editableAncestor = node.parentElement?.closest('[contenteditable], [role=textbox]');
    if (node.closest('[hidden],[inert],[aria-hidden=true],[aria-disabled=true]') || editableAncestor ||
        (!editable && node.hasAttribute('contenteditable')) || node.matches(':disabled') ||
        (!visible(node, node.getBoundingClientRect(), true) && !(checkable && reachableChoice(node)))) return;
    let info: Control;
    let form: HTMLFormElement | null = null;
    let choices: Map<string, Choice> | undefined;
    if (node instanceof HTMLAnchorElement) {
      const href = URL.parse(node.href);
      const download = node.hasAttribute('download');
      if (!href || href.username || href.password || (download && !task.workspaceFiles) ||
          (!/^https?:$/.test(href.protocol) && !(download && href.protocol === 'blob:' && href.origin === location.origin))) return;
      info = { kind: download ? 'download' : 'link', label: readText(node, 150, 25), ...(!download && { destination: href.href }) };
    } else if (editable) {
      if (masked(node) || node.closest('[aria-readonly=true]') ||
          protectedField.test([node.id, node.getAttribute('name'), node.getAttribute('autocomplete')].join(' '))) return;
      info = { kind: 'editor', label: accessibleLabel(node) };
    } else if (node.matches(buttonSelector)) {
      form = node instanceof HTMLButtonElement || node instanceof HTMLInputElement ? node.form : node.closest('form');
      if (form && [...form.elements].some(item =>
        (item instanceof HTMLInputElement || item instanceof HTMLTextAreaElement) && privateInput(item) &&
        !['hidden', 'button', 'submit', 'checkbox', 'radio'].includes(item.type))) return;
      info = { kind: 'button', label: accessibleLabel(node) || readText(node, 150, 25) ||
        (node instanceof HTMLInputElement ? clean(node.getAttribute('alt') || node.value).slice(0, 120) : '') };
      if (form && (node instanceof HTMLButtonElement || node instanceof HTMLInputElement) &&
          (node.type === 'submit' || node.type === 'image'))
        info.destination = node.hasAttribute('formaction') ? node.formAction : form.action;
    } else if (node instanceof HTMLSelectElement) {
      choices = dropdown(node);
      if (!choices) return;
      form = node.form;
      const label = node.labels[0];
      info = { kind: 'select', label: label ? readText(label, 120, 20) : '', options: [...choices.keys()],
        ...(node.multiple && { multiple: true }) };
    } else if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
      const file = node instanceof HTMLInputElement && node.type === 'file';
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
      checkable && node instanceof HTMLInputElement ? node.getAttribute('value') : null]);
    return { info, signature, form, choices };
  }

  if (request.action === 'text' || request.action === 'snapshot') {
    const root = rootFor(request.selector);
    if (!(root instanceof HTMLElement) || root.closest(skip) || masked(root)) return null;
    const limit = request.maxChars ?? 6000;
    const query = request.query?.toLocaleLowerCase();
    const text = readText(root, query ? 16000 : limit, query ? 3500 : 2000);
    const excerpt = (query ? text.split('\n').filter(line => line.toLocaleLowerCase().includes(query)).join('\n') : text).slice(0, limit);
    if (request.action === 'text') return JSON.stringify({ origin: location.origin, text: excerpt });
    refs.clear();
    const controls: (Control & { ref: string; optionValues?: { label: string; value: string }[] })[] = [];
    const candidates = root.querySelectorAll<HTMLElement>(controlSelector);
    for (let i = 0; i < Math.min(candidates.length, 500) && controls.length < 40; i++) {
      const node = candidates[i];
      const target = describe(node);
      if (!target) continue;
      if (query && ![target.info.label, ...(target.info.options ?? [])].some(text => text.toLocaleLowerCase().includes(query))) continue;
      const ref = task.id + '.' + i;
      refs.set(ref, { node, form: target.form, metadata: target.signature, choices: target.choices });
      const { kind, label, options, multiple } = target.info;
      const optionValues = task.chromeFormValues && target.choices && [...target.choices].flatMap(([label, choice]) =>
        choice.value.length <= 200 && !protectedField.test(choice.value) && !/[\p{Cc}\p{Cf}]/u.test(choice.value)
          ? [{ label, value: choice.value }] : []);
      controls.push({ ref, kind, label, options, multiple, ...(optionValues && { optionValues }) });
    }
    return JSON.stringify({ origin: location.origin, text: excerpt, controls });
  }

  if (request.action === 'wait') {
    const { selector, text, textGone, timeoutMs = 5000 } = request;
    if (!approved) return 'ready';
    const start = performance.now();
    const registry = world.browserTargets;
    return new Promise<string | null>(resolve => {
      function check() {
        if (!unchanged() || world.browserTargets !== registry) return resolve(null);
        const selected = rootFor(selector);
        const visibleText = (text || textGone) && document.body ? readText(document.body, 12000, 2000) : '';
        const selectorMatches = !selector || (selected instanceof HTMLElement &&
          (selected.closest(skip) ? !!describe(selected) : visible(selected, selected.getBoundingClientRect())));
        const matches = selectorMatches &&
          (!text || visibleText.includes(text)) && (!textGone || !visibleText.includes(textGone));
        if (matches || performance.now() - start >= timeoutMs) return resolve(JSON.stringify({ matched: matches }));
        setTimeout(check, 150);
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

  type CurrentReference = NonNullable<ReturnType<typeof currentReference>>;

  function selectChoices(current: CurrentReference, selection: { option: string } | { values: string[] }) {
    const { node, saved, actual } = current;
    if (!(node instanceof HTMLSelectElement) || !saved.choices || !actual.choices) return;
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
    return node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement ? node.value : node.innerText;
  }

  function enterText(ref: string, node: HTMLElement, value: string, emitChange = false) {
    if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
      if (node.maxLength >= 0 && value.length > node.maxLength) return false;
      const prototype = node instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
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
      if (!unchanged() || document.activeElement !== node || currentReference(ref)?.node !== node) return false;
      const selection = document.getSelection();
      if (!selection) return false;
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
      // Keep the page editor's input events and normal undo history.
      document.execCommand(value ? 'insertText' : 'delete', false, value);
    }
    return node.isConnected && fieldText(node) === value;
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
      if (!(node instanceof HTMLInputElement) || actual.info.kind !== field.type) return;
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
      const rect = saved.node.getBoundingClientRect();
      const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
      const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
      return { x, y, label: actual.info.label };
    }
    const start = endpoint(request.startRef);
    const end = endpoint(request.endRef);
    return start && end ? JSON.stringify({ start, end }) : null;
  }
  if (!('ref' in request || request.action === 'click')) return null;
  let ref = request.ref;
  if (request.action === 'click' && !ref && request.text) {
    const root = rootFor(request.selector);
    if (!(root instanceof HTMLElement)) return null;
    const candidates = Array.from(root.querySelectorAll<HTMLElement>(buttonSelector)).slice(0, 500);
    if (root.matches(buttonSelector)) candidates.unshift(root);
    const matches = candidates.flatMap(node => {
      const target = describe(node);
      return target && target.info.label === request.text ? [{ node, target }] : [];
    });
    if (matches.length !== 1) return null;
    const { node, target } = matches[0];
    ref = task.id + '.0';
    if (!approved) refs.set(ref, { node, form: target.form, metadata: target.signature });
    else if (refs.get(ref)?.node !== node) return null;
  }
  const saved = ref && refs.get(ref);
  if (!saved) return null;
  const { node } = saved;
  const actual = describe(node);
  if (!actual || actual.signature !== saved.metadata || saved.form !== actual.form) return null;
  function pointer() {
    const box = node.getBoundingClientRect();
    return JSON.stringify({
      x: (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2,
      y: (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2,
    });
  }
  if (task.fileInput) return !approved ? JSON.stringify({ kind: actual.info.kind, label: actual.info.label }) : null;
  if (request.action === 'hover') return approved ? pointer() : JSON.stringify(actual.info);
  if (request.action === 'scrollIntoView') {
    if (!approved) return JSON.stringify(actual.info);
    node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    refs.clear();
    return JSON.stringify({ inViewport: visible(node, node.getBoundingClientRect(), true) });
  }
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
      !(task.download && actual.info.kind === 'download') : !['field', 'editor'].includes(actual.info.kind)) return null;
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
