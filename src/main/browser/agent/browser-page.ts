import type { BrowserRequest } from '../../../../plugins/extensions/embedded-browser/browserToolContract.js';

export interface PageTask {
  scope: string;
  id: string;
  url: string;
  request: BrowserRequest;
  approved: boolean;
  testing: boolean;
  expires: number;
}

interface Control {
  kind: 'field' | 'button' | 'link' | 'select';
  label: string;
  destination?: string;
  options?: string[];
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
// local and use only platform APIs. No page scripts or selectors are accepted.
export function pageTask(task: PageTask): string | null {
  if (location.href !== task.url || Date.now() > task.expires || (!task.testing && document.hidden)) return null;
  const world = globalThis as typeof globalThis & { browserTargets?: Registry };
  const { request, approved } = task;
  if (world.browserTargets?.scope !== task.scope || world.browserTargets.document !== document) {
    if (approved || 'ref' in request) return null;
    world.browserTargets = { scope: task.scope, document, references: new Map() };
  }
  const refs = world.browserTargets.references;
  if (request.action === 'navigate' || (request.action === 'snapshot' && !approved)) return 'ready';
  if (request.action === 'scroll') {
    if (!approved) return 'ready';
    const before = scrollY;
    const distance = Math.max(1, Math.round(innerHeight * 0.8));
    window.scrollBy({ top: request.direction === 'down' ? distance : -distance, behavior: 'instant' });
    refs.clear();
    return scrollY === before ? 'Page did not move.' : 'Page scrolled. Request a new snapshot for further actions.';
  }

  const protectedField = /pass(?:word|wd|code)|pwd|credential|secret|token|one[-_ ]?time|otp|verification|security[-_ ]?code|(?:^|\W)(?:pin|pass|pw)(?:\W|$)|credit[-_ ]?card|card[-_ ]?number|cvv|cvc|密码|口令|验证码|密钥|安全码|卡号/i;
  const masked = (node: HTMLElement) => !['', 'none'].includes(getComputedStyle(node).getPropertyValue('-webkit-text-security'));
  function privateInput(node: HTMLInputElement | HTMLTextAreaElement) {
    if (!['text', 'search', 'textarea'].includes(node.type) ||
        !['', 'on', 'off'].includes(node.autocomplete) ||
        masked(node)) return true;
    const labels = Array.from(node.labels ?? [], item => readText(item, 150, 20));
    return protectedField.test([node.name, node.id, node.placeholder, node.getAttribute('aria-label'), ...labels].join(' '));
  }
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
    return !!hit && node.contains(hit) && (!control || hit.closest('button,a[href],input,textarea,select') === node);
  }
  function clean(text: string) {
    return text.replace(/[\p{Cf}\p{Cc}\s]+/gu, ' ').trim();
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
  function dropdown(node: HTMLSelectElement) {
    if (node.multiple || node.size > 1 || node.options.length > 500 ||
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
        // Keep option identity and the underlying value inside the isolated
        // world. Only display labels are included in the model's snapshot.
        if (unique.size < 20) unique.set(name, { node: item, value: item.value });
      }
    }
    return unique.size ? unique : undefined;
  }
  function describe(node: HTMLElement) {
    if (node.closest('[hidden],[inert],[aria-hidden=true],[aria-disabled=true],[contenteditable]') ||
        node.matches(':disabled') || !visible(node, node.getBoundingClientRect(), true)) return;
    let info: Control;
    let form: HTMLFormElement | null = null;
    let choices: Map<string, Choice> | undefined;
    if (node instanceof HTMLAnchorElement) {
      const href = URL.parse(node.href);
      if (!href || !/^https?:$/.test(href.protocol) || href.username || href.password || node.hasAttribute('download')) return;
      info = { kind: 'link', label: readText(node, 150, 25), destination: href.href };
    } else if (node instanceof HTMLButtonElement) {
      form = node.form;
      if (form && [...form.elements].some(item =>
        (item instanceof HTMLInputElement || item instanceof HTMLTextAreaElement) && privateInput(item) &&
        !['hidden', 'button', 'submit', 'checkbox', 'radio'].includes(item.type))) return;
      info = { kind: 'button', label: readText(node, 150, 25) };
      if (form && node.type === 'submit') info.destination = node.hasAttribute('formaction') ? node.formAction : form.action;
    } else if (node instanceof HTMLSelectElement) {
      choices = dropdown(node);
      if (!choices) return;
      form = node.form;
      const label = node.labels[0];
      info = { kind: 'select', label: label ? readText(label, 120, 20) : '', options: [...choices.keys()] };
    } else if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
      if (node.readOnly || privateInput(node)) return;
      form = node.form;
      const label = node.labels?.[0];
      info = { kind: 'field', label: (label && readText(label, 120, 20)) || clean(node.placeholder).slice(0, 120) };
    } else return;
    if (!info.label) info.label = clean(node.getAttribute('aria-label') ?? '').slice(0, 120);
    if (!info.label || protectedField.test(info.label)) return;
    const signature = JSON.stringify([info, node.id, node.getAttribute('name'), node.getAttribute('type'),
      node.getAttribute('formmethod'), form?.action, form?.method]);
    return { info, signature, form, choices };
  }

  if (request.action === 'snapshot') {
    if (!document.body) return null;
    refs.clear();
    const controls: (Control & { ref: string })[] = [];
    const candidates = document.querySelectorAll<HTMLElement>('button,a[href],input,textarea,select');
    for (let i = 0; i < Math.min(candidates.length, 500) && controls.length < 40; i++) {
      const node = candidates[i];
      const target = describe(node);
      if (!target) continue;
      const ref = task.id + '.' + i;
      refs.set(ref, { node, form: target.form, metadata: target.signature, choices: target.choices });
      const { kind, label, options } = target.info;
      controls.push({ ref, kind, label, options });
    }
    return JSON.stringify({ origin: location.origin, text: readText(document.body, 6000, 2000), controls });
  }

  const saved = refs.get(request.ref);
  if (!saved) return null;
  const { node } = saved;
  const actual = describe(node);
  if (!actual || actual.signature !== saved.metadata || saved.form !== actual.form) return null;
  if (request.action === 'select') {
    const choice = saved.choices?.get(request.option);
    const current = actual.choices?.get(request.option);
    if (!(node instanceof HTMLSelectElement) || !choice || !current ||
        current.node !== choice.node || current.value !== choice.value) return null;
    if (!approved) return JSON.stringify(actual.info);
    if (Date.now() > task.expires) return null;
    node.selectedIndex = current.node.index;
    node.dispatchEvent(new Event('input', { bubbles: true }));
    if (node.isConnected) node.dispatchEvent(new Event('change', { bubbles: true }));
    return 'Option selected. Its effect is unverified.';
  }
  if (request.action === 'click' ? !['button', 'link'].includes(actual.info.kind) : actual.info.kind !== 'field') return null;
  if (!approved) return JSON.stringify(actual.info);
  if (Date.now() > task.expires) return null;
  if (request.action === 'click') {
    node.click();
    return 'Click dispatched. Its effect is unverified.';
  }
  if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)) return null;
  if (request.action === 'press') {
    // Dispatch on this checked element only. A native keystroke could instead
    // reach a password field if a page moved focus after the user's decision.
    const init = { key: request.key, code: request.key, bubbles: true, cancelable: true };
    node.dispatchEvent(new KeyboardEvent('keydown', init));
    if (node.isConnected && !privateInput(node)) node.dispatchEvent(new KeyboardEvent('keyup', init));
    return 'Key event dispatched. Native keyboard actions and form submission are not guaranteed.';
  }
  if (node.maxLength >= 0 && request.text.length > node.maxLength) return null;
  node.value = request.text;
  node.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: request.text }));
  return 'Text entered. No submit action requested.';
}
