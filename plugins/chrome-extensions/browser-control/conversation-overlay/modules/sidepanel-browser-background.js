/* global Event, HTMLInputElement, HTMLSelectElement, HTMLTextAreaElement, chrome, crypto, getComputedStyle */
import { BROWSER_ACTION_PORT, CHROME_ACTION_UNCONFIRMED } from './sidepanel-browser-client.js';
import { GLOBAL_SIDE_PANEL_PATH, tabIdFromSidePanelUrl } from './tab-side-panel.js';

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const errorResult = error => ({ ok: false, error });
const validId = value => Number.isSafeInteger(value) && value >= 0;
const TARGET_ID = 'chrome-page';
const WAIT_MAX_MS = 12_000;
const POPUP_OBSERVATION_MS = 300;
const POPUP_COMMIT_MS = 800;
const isRef = value => typeof value === 'string' && value.length > 0 && value.length <= 24;

function readFillFields(fields) {
  if (!Array.isArray(fields) || !fields.length || fields.length > 30)
    return undefined;
  const parsed = [];
  for (const field of fields) {
    if (!record(field) || !isRef(field.ref)) return undefined;
    const { ref, type = 'text', value } = field;
    if (type === 'text' && typeof value === 'string' && value.length <= 4_096) {
      parsed.push({ ref, type, value });
    } else if ((type === 'checkbox' || type === 'radio') && typeof value === 'boolean') {
      parsed.push({ ref, type, value });
    } else if (type === 'select' && (typeof value === 'string' ||
        (Array.isArray(value) && value.length && value.every(option => typeof option === 'string')))) {
      parsed.push({ ref, type, value: Array.isArray(value) ? value : [value] });
    } else return undefined;
  }
  return parsed;
}

function needsScriptHostPermission(error) {
  return typeof error?.message === 'string' &&
    /(?:Extension manifest must request permission to access this host\.|^Missing host permission for the tab\.?)$/u
      .test(error.message);
}

export function browserPageUrl(value) {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password)
      return url;
  } catch {
    // The page may be closing or a destination may be malformed.
  }
  return undefined;
}

function readCommand(raw, origin, targetId) {
  if (!record(raw)) return undefined;
  if (raw.headless === true || (raw.browser !== undefined && raw.browser !== 'chrome'))
    return { error: 'The shared Chrome page requires the foreground Chrome browser.' };
  const { action } = raw;
  if (raw.targetId !== undefined && raw.targetId !== targetId) return undefined;
  if (action === 'status' || action === 'tabs') return { action };
  if (action === 'screenshot') {
    if (raw.fullPage === true || raw.labels === true || raw.ref !== undefined || raw.element !== undefined ||
        raw.selector !== undefined || raw.frame !== undefined)
      return { error: 'Chrome captures only the shared tab viewport without cropping or labels.' };
    return { action, format: raw.type === 'png' ? 'png' : 'jpeg' };
  }
  if (action === 'text' || action === 'snapshot') {
    if (raw.frame) return { error: 'Chrome extension reads are limited to the main frame.' };
    return {
      action,
      ...(typeof raw.selector === 'string' && { selector: raw.selector.trim() }),
      ...(action === 'snapshot' && typeof raw.query === 'string' && { query: raw.query.trim() }),
      ...(Number.isInteger(raw.maxChars) && { maxChars: Math.max(0, raw.maxChars) }),
    };
  }
  if (action === 'open' || action === 'navigate') {
    const url = browserPageUrl(raw.url ?? raw.targetUrl);
    if (url?.origin === origin) return { action: 'navigate', url: url.href };
  }
  if (action !== 'act' || !record(raw.request)) return undefined;
  if (raw.frame || raw.request.frame)
    return { error: 'Chrome extension actions are limited to the main frame.' };
  const { kind, key, ref, text, values, fields, button, doubleClick, modifiers, submit, slowly } = raw.request;
  if (raw.request.targetId !== undefined && raw.request.targetId !== targetId) return undefined;
  if (kind === 'wait') {
    const { selector, textGone, url, loadState, fn, timeMs, timeoutMs } = raw.request;
    if (url !== undefined || loadState !== undefined || fn !== undefined || timeMs !== undefined)
      return { error: 'Chrome extension waits support visible text, textGone, or a visible CSS selector.' };
    const criteria = [text, textGone, selector].filter(value => value !== undefined);
    if (criteria.length && criteria.every(value => typeof value === 'string' && value.trim())) {
      const duration = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(timeoutMs, WAIT_MAX_MS)) : WAIT_MAX_MS;
      return { action, kind, text, textGone, waitSelector: selector, timeoutMs: duration };
    }
    return { error: 'Provide visible text, textGone, or a visible CSS selector to wait for.' };
  }
  if (kind === 'fill') {
    const controls = readFillFields(fields);
    return controls
      ? { action, kind, fields: controls }
      : { error: 'Use current snapshot refs and field values for Chrome form filling.' };
  }
  if (kind === 'press') {
    if (!modifiers?.length && (key === 'PageDown' || key === 'PageUp'))
      return { action, kind, direction: key === 'PageDown' ? 1 : -1 };
    return { error: 'Use PageDown or PageUp without modifiers to scroll the current Chrome page.' };
  }
  if (kind === 'click') {
    if (doubleClick || (button !== undefined && button !== 'left') || modifiers?.length)
      return { error: 'Use a regular left click on an element in the current Chrome document.' };
    if (typeof text === 'string' && text.trim()) {
      if (ref !== undefined) return { error: 'Use either a snapshot ref or exact text for a Chrome click.' };
      const { selector } = raw.request;
      return {
        action, kind, text: text.trim(),
        ...(typeof selector === 'string' && { selector: selector.trim() }),
      };
    }
    return isRef(ref)
      ? { action, kind, ref }
      : { error: 'Use a current snapshot ref or unique exact text for a Chrome click.' };
  }
  if (!isRef(ref)) return undefined;
  if (kind === 'scrollIntoView') return { action, kind, ref };
  if (kind === 'select') {
    if (!Array.isArray(values) || !values.length || !values.every(value => typeof value === 'string'))
      return { error: 'Provide the option values to select on this Chrome page.' };
    return { action, kind, ref, values };
  }
  if (kind === 'type' && typeof text === 'string' && text.length <= 4_096) {
    if (submit || slowly)
      return { error: 'Type the text first, then click the submit control in a separate Chrome action.' };
    return { action, kind, ref, text };
  }
  return undefined;
}

// Runs in Chrome's isolated extension world. The page never receives tool code or ref state.
function executePageAction(grant, command) {
  const clean = (value, limit = Infinity) => (value || '').replace(/\s+/gu, ' ').trim().slice(0, limit);
  const pointerKey = Symbol.for('side-panel-browser-pointer');
  const preparedPointer = globalThis[pointerKey];
  if (preparedPointer) delete globalThis[pointerKey];
  const activeModal = () => {
    const modal = document.querySelector('dialog:modal');
    return modal && (document.activeElement?.closest('dialog:modal') ??
      document.elementFromPoint(0, 0)?.closest('dialog:modal') ?? modal);
  };
  const exposed = (element, modal = activeModal()) =>
    element.isConnected && element.getClientRects().length > 0 &&
    !element.matches(':disabled,[aria-hidden="true"]') &&
    getComputedStyle(element).visibility === 'visible' &&
    (!modal || modal.contains(element));
  const tab = { title: clean(document.title, 240), url: location.href };
  const editableHost = '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';
  const controls = 'a[href],button,input:not([type="hidden"]),textarea,select,summary,[role="button"],[role="link"],' + editableHost;
  let root = document.body;
  let clickScopes;
  if (command.selector) {
    try {
      if (command.kind === 'click') {
        clickScopes = Array.from(document.querySelectorAll(command.selector));
        if (!clickScopes.length) return { error: 'No element matches the Chrome page selector.' };
      } else {
        root = document.querySelector(command.selector);
        if (!root) return { error: 'No element matches the Chrome page selector.' };
      }
    } catch {
      return { error: 'Invalid Chrome page selector.' };
    }
  }

  function labels(element, renderedText) {
    const labelIds = element.getAttribute('aria-labelledby')?.trim();
    const referencedLabel = labelIds && labelIds.split(/\s+/u)
      .map(id => element.ownerDocument.getElementById(id)?.textContent).filter(Boolean).join(' ');
    const buttonValue = element instanceof HTMLInputElement &&
      ['button', 'submit', 'reset', 'image'].includes(element.type)
      ? element.getAttribute('alt') || element.value : '';
    return [
      referencedLabel,
      element.getAttribute('aria-label'),
      element.labels?.[0]?.textContent,
      element.getAttribute('placeholder'),
      element.matches(editableHost) ? '' : renderedText,
      buttonValue,
      element.getAttribute('title'),
    ];
  }

  function identifyControl(element) {
    return JSON.stringify([
      element.tagName, element.getAttribute('role'), element.getAttribute('type'),
      element.getAttribute('name'), element.getAttribute('href'),
      ...labels(element, element.innerText ?? element.textContent).map(label => clean(label, 200)),
    ]);
  }

  function viewportPoint(element) {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    const insetLeft = Math.max(0, left);
    const insetTop = Math.max(0, top);
    const insetRight = Math.min(window.innerWidth, right);
    const insetBottom = Math.min(window.innerHeight, bottom);
    if (insetLeft >= insetRight || insetTop >= insetBottom) return undefined;
    const point = (column, row) => ({
      x: insetLeft + (insetRight - insetLeft) * column,
      y: insetTop + (insetBottom - insetTop) * row,
    });
    for (const [column, row] of [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]]) {
      const { x, y } = point(column, row);
      const hit = document.elementFromPoint(x, y);
      if (!element.contains(hit)) continue;
      const control = hit.closest(controls + ',[onclick]');
      if (!control || control === element || !element.contains(control)) return { x, y };
    }
  }

  function revealClickPoint(element) {
    const point = viewportPoint(element);
    if (point) return point;
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    return viewportPoint(element);
  }

  if (command.pointerToken) {
    const element = preparedPointer?.element.deref();
    if (preparedPointer?.token !== command.pointerToken || preparedPointer?.grant !== grant ||
        !element || !exposed(element) || identifyControl(element) !== preparedPointer.identity)
      return { error: 'The Chrome control changed before the click. Inspect the current page.' };
    const point = viewportPoint(element);
    return point ? { point } : { error: 'The Chrome control is outside the visible page or covered.' };
  }

  function labeledControls(scopes, query, exact) {
    const search = exact ? query : query.toLowerCase();
    const match = exact
      ? label => clean(label) === search
      : label => clean(label).toLowerCase().includes(search);
    const modal = activeModal();
    const matches = new Map();
    const scanned = new Set();
    for (const scope of scopes) {
      if (scanned.has(scope)) continue;
      for (const element of [scope, ...scope.querySelectorAll('*')]) {
        if (scanned.has(element)) continue;
        scanned.add(element);
        if (typeof element.click !== 'function') continue;
        const interactive = element.matches(controls + ',[onclick]') || typeof element.onclick === 'function';
        if (!interactive && getComputedStyle(element).cursor !== 'pointer') continue;
        const label = labels(element, element.innerText ?? element.textContent).find(match);
        if (!label || !exposed(element, modal) || element.checkVisibility?.({ opacityProperty: true }) === false)
          continue;
        matches.set(element, { element, label, interactive });
      }
    }

    // An inherited pointer cursor can match both a control and its label span.
    // Keep the control, and do not hide distinct matching sibling controls.
    const redundant = new Set();
    for (const { element, interactive } of matches.values()) {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const outer = matches.get(parent);
        if (!outer) continue;
        if (outer.interactive && !interactive) redundant.add(element);
        else if (!outer.interactive) redundant.add(parent);
      }
    }
    return Array.from(matches.values()).filter(match => !redundant.has(match.element));
  }
  if (command.action === 'text') {
    const limit = Math.min(command.maxChars ?? 24_000, 24_000);
    const text = clean(root?.innerText, limit + 1);
    return { ...tab, text: text.slice(0, limit), truncated: text.length > limit };
  }
  if (command.action === 'navigate') {
    if (new URL(command.url).origin !== location.origin)
      return { error: 'Chrome navigation requires the same site as the shared page.' };
    if (command.url === location.href) return { ...tab, alreadyOpen: true };
    location.assign(command.url);
    return { requestedUrl: command.url, navigationRequested: true };
  }
  if (command.kind === 'press') {
    const center = document.elementFromPoint?.(window.innerWidth / 2, window.innerHeight / 2);
    for (const start of [document.activeElement, center]) {
      for (let element = start; element && element !== document.scrollingElement; element = element.parentElement) {
        if (!/^(?:auto|scroll|overlay)$/u.test(getComputedStyle(element).overflowY)) continue;
        const previousY = element.scrollTop;
        if (command.direction < 0 ? previousY <= 0 : previousY >= element.scrollHeight - element.clientHeight) continue;
        element.scrollBy({ top: command.direction * element.clientHeight * 0.8, behavior: 'instant' });
        const deltaY = element.scrollTop - previousY;
        if (deltaY) return { scrolled: true, deltaY };
      }
    }
    const previousY = window.scrollY;
    window.scrollBy({ top: command.direction * window.innerHeight * 0.8, behavior: 'instant' });
    const deltaY = window.scrollY - previousY;
    return { scrolled: deltaY !== 0, deltaY };
  }
  if (command.kind === 'wait') {
    const visible = element => element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility === 'visible';
    const check = () => {
      // Validate the selector on the first observation even while text is absent.
      if (command.waitSelector && !Array.from(document.querySelectorAll(command.waitSelector)).some(visible))
        return false;
      const text = command.text || command.textGone ? (document.body?.innerText ?? '') : '';
      return (!command.text || text.includes(command.text)) && (!command.textGone || !text.includes(command.textGone));
    };
    try {
      if (check()) return { matched: true };
    } catch {
      return { error: 'Invalid CSS selector for the Chrome page wait.' };
    }
    return new Promise(resolve => {
      const finish = result => {
        observer.disconnect();
        clearTimeout(timer);
        document.removeEventListener('load', observe, true);
        document.removeEventListener('transitionend', observe, true);
        resolve({ matched: result });
      };
      const observe = () => { if (check()) finish(true); };
      const observer = new MutationObserver(observe);
      const timer = setTimeout(() => finish(check()), command.timeoutMs);
      observer.observe(document, { attributes: true, characterData: true, childList: true, subtree: true });
      document.addEventListener('load', observe, true);
      document.addEventListener('transitionend', observe, true);
    });
  }
  // A new snapshot replaces the last set of refs. A different document has a new isolated world.
  const stateKey = Symbol.for('side-panel-browser-references');
  const grants = (globalThis[stateKey] ??= new Map());
  if (command.action === 'snapshot') {
    // Scope refs to this snapshot so the same index cannot hit a different control.
    const snapshotId = Array.from(crypto.getRandomValues(new Uint8Array(8)), value =>
      value.toString(16).padStart(2, '0')).join('');
    const refs = new Map();
    const selects = [];
    const scope = root ?? document;
    const query = clean(command.query);
    const matches = query ? labeledControls([scope], query, false) :
      Array.from(scope.querySelectorAll(controls), element => ({ element }));
    if (!query && root?.matches(controls)) matches.unshift({ element: root });
    const limit = command.maxChars ?? 50_000;
    let snapshot = '';
    let truncated = false;
    const modal = activeModal();
    for (const { element, label: matchedLabel } of matches) {
      if (!query && !exposed(element, modal)) continue;
      const ref = `e${refs.size + 1}-${snapshotId}`;
      const label = matchedLabel || labels(element, element.innerText).find(Boolean);
      const role = element.getAttribute('role') || element.tagName.toLowerCase();
      const type = element instanceof HTMLInputElement ? ` (${element.type})` : '';
      const line = `${snapshot ? '\n' : ''}[ref=${ref}] ${role}${type}${label ? ` ${clean(label, 200)}` : ''}`;
      if (refs.size >= 150 || snapshot.length + line.length > limit) {
        truncated = true;
        break;
      }
      refs.set(ref, { element: new WeakRef(element), identity: identifyControl(element) });
      snapshot += line;
      if (element instanceof HTMLSelectElement) selects.push({ ref, element });
    }
    // Preserve the control list even when a select has more options than fit the snapshot.
    for (const { ref, element } of selects) {
      let count = 0;
      for (const option of element.options) {
        if (option.matches(':disabled')) continue;
        if (option.value.length > 200) {
          truncated = true;
          continue;
        }
        const line = `\n  [select=${ref}] ${JSON.stringify({ label: clean(option.label, 80), value: option.value })}`;
        if (count === 20 || snapshot.length + line.length > limit) {
          truncated = true;
          break;
        }
        snapshot += line;
        count += 1;
      }
    }
    grants.delete(grant);
    grants.set(grant, refs);
    if (grants.size > 32) grants.delete(grants.keys().next().value);
    return { ...tab, snapshot, truncated };
  }
  const reference = ref => {
    const entry = grants.get(grant)?.get(ref);
    const element = entry?.element.deref();
    if (element && identifyControl(element) === entry.identity) return element;
  };
  if (command.kind === 'fill') {
    const writable = (element, type) => {
      if (!element || !exposed(element)) return false;
      if (type === 'select') return element instanceof HTMLSelectElement;
      if (type === 'checkbox' || type === 'radio')
        return element instanceof HTMLInputElement && element.type === type;
      return editable(element) &&
        !/\b(?:one-time-code|current-password|new-password)\b/u.test(element.autocomplete?.toLowerCase() ?? '');
    };
    const elements = command.fields.map(field => reference(field.ref));
    if (command.fields.some((field, index) => !writable(elements[index], field.type)))
      return { error: 'A Chrome form reference is stale or not editable.' };
    const applied = [];
    let stoppedAt;
    for (const [index, field] of command.fields.entries()) {
      const element = elements[index];
      stoppedAt = field.ref;
      const stillCurrent = reference(field.ref) === element && writable(element, field.type);
      if (!stillCurrent || (field.type === 'select' && !selectOptions(element, field.value))) break;
      const expected = field.type === 'text' ? setText(element, field.value, field.ref) : field.value;
      if (expected === undefined) break;
      if (field.type === 'checkbox' || field.type === 'radio') {
        // Radio selection can clear another member of the group. Check that
        // outcome after all requested fields have run.
        if (element.checked !== expected && (field.type === 'checkbox' || expected)) {
          const point = revealClickPoint(element);
          const reachableLabel = !point && Array.from(element.labels).some(label =>
            exposed(label) && label.checkVisibility?.({ opacityProperty: true }) !== false &&
            revealClickPoint(label) && label.control === element,
          );
          if ((!point && !reachableLabel) || reference(field.ref) !== element || !writable(element, field.type)) break;
          element.click();
        }
      } else if (!element.matches(editableHost)) notifyChange(element);
      applied.push({ element, field, expected });
      stoppedAt = undefined;
    }
    // Later fields and synchronous input handlers can change an earlier value.
    const filled = applied.filter(({ element, field, expected }) => {
      if (!element.isConnected) return false;
      if (field.type === 'select') return selectionMatches(selectedValues(element), expected);
      if (field.type === 'checkbox' || field.type === 'radio') return element.checked === expected;
      return textFieldValue(element) === expected;
    }).map(({ field }) => field.ref);
    return {
      filled, completed: filled.length === command.fields.length,
      ...(stoppedAt !== undefined && { stoppedAt }),
    };
  }
  let element = reference(command.ref);
  if (command.kind === 'click' && command.text) {
    const matches = labeledControls(clickScopes ?? [root ?? document], clean(command.text), true);
    if (matches.length !== 1) {
      return {
        error: matches.length
          ? 'More than one Chrome control matches this text. Narrow the CSS scope or use snapshot with query to pick a current ref.'
          : 'No Chrome control matches this exact text. Use snapshot with query to find a current ref.',
      };
    }
    element = matches[0].element;
  }
  if (!element || !exposed(element)) return { error: 'Inspect the current page before using a reference.' };
  if (command.kind === 'scrollIntoView') {
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const inViewport = Boolean(viewportPoint(element));
    return inViewport ? { inViewport, scrolledIntoView: command.ref } : { inViewport };
  }
  if (command.kind === 'click') {
    if (typeof element.click !== 'function') return { error: 'This Chrome element cannot be clicked.' };
    if (command.preparePointer) {
      const identity = identifyControl(element);
      if (!revealClickPoint(element)) return { error: 'The Chrome control is outside the visible page or covered.' };
      const token = crypto.randomUUID();
      globalThis[pointerKey] = { grant, token, element: new WeakRef(element), identity };
      return { pointerToken: token };
    }
    element.click();
    return { clicked: true };
  }
  function notifyChange(element) {
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function selectOptions(element, requestedValues) {
    const options = Array.from(element.options);
    const values = new Set(requestedValues);
    const chosen = options.filter(option => values.has(option.value) && !option.matches(':disabled'));
    if ((!element.multiple && values.size !== 1) ||
        new Set(chosen.map(option => option.value)).size !== values.size)
      return false;
    if (element.multiple) {
      const selected = new Set(chosen);
      for (const option of options) option.selected = selected.has(option);
    } else {
      element.selectedIndex = chosen[0].index;
    }
    return true;
  }
  function selectedValues(element) {
    return Array.from(element.selectedOptions, option => option.value);
  }
  function selectionMatches(selected, requested) {
    const values = new Set(selected);
    return values.size === new Set(requested).size && requested.every(value => values.has(value));
  }
  if (command.kind === 'select') {
    if (!(element instanceof HTMLSelectElement))
      return { error: 'This Chrome reference is not a select control.' };
    if (!selectOptions(element, command.values))
      return { error: 'Use the available option values for this Chrome select control.' };
    notifyChange(element);
    const selected = selectedValues(element);
    return element.isConnected && selectionMatches(selected, command.values)
      ? { selected } : { selected, completed: false };
  }
  function editable(element) {
    return element.matches(editableHost) || !element.readOnly && (element instanceof HTMLTextAreaElement ||
      (element instanceof HTMLInputElement &&
        ['text', 'search', 'email', 'tel', 'url', 'number'].includes(element.type)));
  }
  function textFieldValue(element) {
    return element.matches(editableHost) ? element.innerText : element.value;
  }
  function setText(element, text, ref) {
    if (element.matches(editableHost)) {
      const selection = element.ownerDocument.getSelection();
      const range = element.ownerDocument.createRange();
      element.focus();
      if (!selection || reference(ref) !== element || !exposed(element) || !editable(element)) return undefined;
      range.selectNodeContents(element);
      selection.removeAllRanges();
      selection.addRange(range);
      // Chrome emits the editor's input event and preserves native undo history.
      if (!document.execCommand(text ? 'insertText' : 'delete', false, text) && textFieldValue(element) !== text)
        return undefined;
      return text;
    }
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const setValue = Object.getOwnPropertyDescriptor(prototype, 'value').set;
    const previous = element.value;
    setValue.call(element, text);
    const accepted = element.value;
    if (accepted || !text) return accepted;
    // A nonempty value rejected by the browser must not clear the old field.
    if (previous) setValue.call(element, previous);
  }
  if (!editable(element))
    return { error: 'This Chrome reference is not an editable text field.' };
  if (!element.matches(editableHost)) {
    element.focus();
    // Synchronous focus handlers can replace the field or open a modal.
    if (reference(command.ref) !== element || !exposed(element) || !editable(element))
      return { error: 'The Chrome text field stopped accepting input on focus.' };
  }
  const accepted = setText(element, command.text, command.ref);
  if (accepted === undefined) return { typed: false, reason: 'Chrome rejected the text for this field.' };
  if (!element.matches(editableHost)) notifyChange(element);
  const typed = element.isConnected && textFieldValue(element) === accepted;
  return typed ? { typed } : { typed, reason: 'The page did not retain the entered value.' };
}

export function createBrowserActionBroker({
  chromeApi = chrome, accessReady, policy, requireAutomationAllowed, desktopDocuments,
}) {
  const activeTabs = new Set();
  const relayDocuments = new WeakMap();
  const assertGrant = (grant, assertCurrent) => {
    assertCurrent();
    if (grant.sidePanel) {
      // A live panel only authorizes its current document. Relay enablement and
      // group membership govern desktop discovery, while a tab pause still applies.
      const current = policy.capture(grant.tabId);
      if (policy.isDenied(grant.tabId) || current.tabRevision !== grant.epoch.tabRevision ||
          current.documentRevision !== grant.epoch.documentRevision)
        throw new Error('Chrome page access was paused or the document changed.');
    }
    if ((!grant.sidePanel || grant.relayUrl) && !policy.epochIsCurrent(grant.tabId, grant.epoch)) {
      throw new Error('Chrome page access was revoked or the document changed.');
    }
  };
  const readTab = grant => grant.sidePanel && !grant.relayUrl
    ? chromeApi.tabs.get(grant.tabId)
    : policy.requireTab(grant.tabId, grant.epoch);
  const tabMatchesGrant = (tab, grant) => !tab.pendingUrl && !tab.incognito && !tab.discarded &&
    tab.windowId === grant.windowId && (!grant.requireActive || tab.active);
  const hasGrantedPage = (tab, grant) => {
    const url = browserPageUrl(tab.url);
    return tabMatchesGrant(tab, grant) && url?.origin === grant.origin &&
      (!grant.relayUrl || relayDocuments.has(grant) || url.href === grant.relayUrl);
  };
  const getRelayDocument = async (grant, assertCurrent) => {
    const existing = relayDocuments.get(grant);
    if (existing) return existing;
    const assertRelayGrant = () => assertGrant(grant, assertCurrent);
    assertRelayGrant();
    const relayDocument = await desktopDocuments.reserve(grant.tabId, grant.epoch, assertRelayGrant);
    assertRelayGrant();
    if (relayDocument.url !== grant.relayUrl)
      throw new Error('The Chrome page changed while reserving access.');
    relayDocuments.set(grant, relayDocument);
    return relayDocument;
  };
  return {
    async reserve({
      tabId, windowId, targetId = TARGET_ID, requireActive = false, sidePanel = false, epoch: capturedEpoch,
    }, assertCurrent) {
      await accessReady;
      assertCurrent();
      if (sidePanel) await requireAutomationAllowed?.();
      const epoch = capturedEpoch ?? policy.capture(tabId);
      const grant = { id: crypto.randomUUID(), tabId, windowId, targetId, epoch, requireActive, sidePanel };
      assertGrant(grant, assertCurrent);
      const tab = await readTab(grant);
      const url = browserPageUrl(tab.url);
      if (!url || !tabMatchesGrant(tab, grant))
        throw new Error('There is no eligible Chrome page in this window.');
      assertGrant(grant, assertCurrent);
      const relayGrant = { ...grant, origin: url.origin, relayUrl: url.href };
      if (!sidePanel) {
        await getRelayDocument(relayGrant, assertCurrent);
        return relayGrant;
      }
      let document;
      try {
        [document] = await chromeApi.scripting.executeScript({
          target: { tabId }, injectImmediately: true, func: () => location.href,
        });
      } catch (error) {
        // Only the read-only reservation can switch transports. The relay owner
        // independently requires the same tab to already be shared in Tab Access.
        if (!desktopDocuments || !needsScriptHostPermission(error)) throw error;
        assertGrant(relayGrant, assertCurrent);
        const sharedTab = await readTab(relayGrant);
        assertGrant(relayGrant, assertCurrent);
        if (!tabMatchesGrant(sharedTab, relayGrant) || browserPageUrl(sharedTab.url)?.href !== relayGrant.relayUrl)
          throw new Error('The Chrome page changed while reserving access.', { cause: error });
        // Side-panel chat can proceed without attaching a debugger. A real
        // browser action attaches only after rechecking this original grant.
        return relayGrant;
      }
      assertGrant(grant, assertCurrent);
      if (!document?.documentId || document.result !== url.href)
        throw new Error('The Chrome page changed while reserving access.');
      return { ...grant, origin: url.origin, documentId: document.documentId };
    },
    async execute(grant, raw, assertCurrent) {
      const command = readCommand(raw, grant.origin, grant.targetId);
      if (!command)
        return errorResult('This action is unavailable in the Chrome extension. Use a supported action on this page.');
      if (command.error) return errorResult(command.error);
      assertGrant(grant, assertCurrent);
      const tab = await readTab(grant);
      assertGrant(grant, assertCurrent);
      if (!hasGrantedPage(tab, grant))
        return errorResult('The shared Chrome page is no longer available.');
      if (command.action === 'status' || command.action === 'tabs') {
        if (command.action === 'status' && grant.sidePanel && grant.relayUrl && !desktopDocuments.isRelayConnected())
          return errorResult('The Chrome connection is unavailable.');
        const target = { targetId: grant.targetId, title: tab.title, url: tab.url };
        return { ok: true, result: command.action === 'tabs'
          ? { tabs: [target] }
          : {
            enabled: true, running: true, browser: 'chrome', connection: 'extension',
            viewportScreenshot: Boolean(grant.relayUrl || desktopDocuments?.screenshotSidePanel), url: tab.url,
          } };
      }
      if (activeTabs.has(grant.tabId))
        return errorResult('Another Chrome action is still running on this page.');
      activeTabs.add(grant.tabId);
      const mutation = (command.action === 'act' && command.kind !== 'wait') || command.action === 'navigate';
      const assertOperation = () => assertGrant(grant, assertCurrent);
      const assertResult = mutation ? assertCurrent : assertOperation;
      let dispatched = false;
      const onDispatch = () => { dispatched = true; };
      const openedTabs = new Map();
      const tabCreated = command.kind === 'click' ? chromeApi.tabs.onCreated : undefined;
      const tabUpdated = tabCreated && chromeApi.tabs.onUpdated;
      let popupObserved;
      const popupsHaveUrls = () => openedTabs.size > 0 &&
        Array.from(openedTabs.values()).every(tab => !tab.pendingUrl && browserPageUrl(tab.url));
      const observePopupsUntil = (condition, ms) => {
        if (condition()) return;
        return new Promise(resolve => {
          const finish = () => {
            clearTimeout(timer);
            popupObserved = undefined;
            resolve();
          };
          const timer = setTimeout(finish, ms);
          popupObserved = () => { if (condition()) finish(); };
        });
      };
      const onTabCreated = created => {
        if (!dispatched || created.openerTabId !== grant.tabId || !Number.isInteger(created.id) || openedTabs.size >= 10) return;
        openedTabs.set(created.id, created);
        popupObserved?.();
      };
      const onTabUpdated = (tabId, _change, updated) => {
        if (!openedTabs.has(tabId)) return;
        openedTabs.set(tabId, updated);
        popupObserved?.();
      };
      const executeInDocument = async (pageCommand = command) => {
        if (pageCommand === command) onDispatch();
        const [execution] = await chromeApi.scripting.executeScript({
          target: { tabId: grant.tabId, documentIds: [grant.documentId] },
          injectImmediately: true,
          func: executePageAction,
          args: [grant.id, pageCommand],
        });
        if (execution?.documentId === grant.documentId) return execution.result;
      };
      try {
        tabCreated?.addListener(onTabCreated);
        tabUpdated?.addListener(onTabUpdated);
        let result;
        const sidePanelScreenshot = !grant.relayUrl && command.action === 'screenshot';
        const sidePanelClick = !grant.relayUrl && command.kind === 'click' && desktopDocuments?.clickSidePanel;
        if (sidePanelScreenshot || sidePanelClick) {
          const assertCurrentPage = async () => {
            const currentTab = await readTab(grant);
            assertOperation();
            if (!hasGrantedPage(currentTab, grant)) throw new Error('The Chrome page changed.');
          };
          const assertGrantedDocument = async () => {
            assertOperation();
            const [document] = await chromeApi.scripting.executeScript({
              target: { tabId: grant.tabId, documentIds: [grant.documentId] },
              injectImmediately: true, func: () => location.href,
            });
            assertOperation();
            if (document?.documentId !== grant.documentId || browserPageUrl(document.result)?.origin !== grant.origin)
              throw new Error('The Chrome document changed.');
            await assertCurrentPage();
            return document.result;
          };
          const options = { tabId: grant.tabId, assertCurrent: assertOperation, assertGrantedDocument };
          if (sidePanelScreenshot) {
            if (!desktopDocuments?.screenshotSidePanel)
              return errorResult('Current-tab screenshot is unavailable in this Chrome extension.');
            const image = await desktopDocuments.screenshotSidePanel({ ...options, format: command.format });
            await assertGrantedDocument();
            return { ok: true, result: { content: [image], details: { ok: true, targetId: grant.targetId } } };
          }
          let locatingControl = false;
          try {
            const locate = async pageCommand => {
              if (grant.requireActive) await assertCurrentPage();
              assertOperation();
              locatingControl = true;
              return executeInDocument(pageCommand);
            };
            result = await desktopDocuments.clickSidePanel(
              { ...options, onDispatch, assertResultCurrent: assertResult },
              () => locate({ ...command, preparePointer: true }),
              pointerToken => locate({ action: 'act', kind: 'click', pointerToken }),
            );
          } catch (error) {
            if (dispatched || locatingControl) throw error;
            // A debugger failure before the click does not disable ordinary
            // document scripting or justify replaying a dispatched action.
            await assertCurrentPage();
            assertOperation();
            const scriptResult = await executeInDocument();
            result = record(scriptResult) && scriptResult.clicked === true
              ? { ...scriptResult, userActivation: false, trustedInput: false } : scriptResult;
          }
        } else if (grant.relayUrl) {
          const relayDocument = await getRelayDocument(grant, assertCurrent);
          const beforeDispatch = grant.sidePanel ? async () => {
            // Debugger attachment and frame checks can outlive the current tab selection.
            const currentTab = await chromeApi.tabs.get(grant.tabId);
            assertOperation();
            if (!hasGrantedPage(currentTab, grant))
              throw new Error('The shared Chrome page is no longer available.');
          } : undefined;
          if (command.action === 'screenshot') {
            const image = await relayDocument.screenshot(command.format, assertOperation, beforeDispatch);
            await beforeDispatch?.();
            return { ok: true, result: { content: [image], details: { ok: true, targetId: grant.targetId } } };
          }
          result = await relayDocument.execute(executePageAction, grant.id, command, {
            assertOperationCurrent: assertOperation, assertResultCurrent: assertResult, beforeDispatch, onDispatch,
          });
        } else {
          result = await executeInDocument();
        }
        if (command.kind === 'wait' && grant.requireActive) {
          const currentTab = await readTab(grant);
          assertOperation();
          if (!hasGrantedPage(currentTab, grant))
            return errorResult('The Chrome page changed while waiting.');
        }
        assertResult();
        if (!record(result))
          throw new Error('The shared Chrome document is no longer available.');
        if (typeof result.error === 'string') return errorResult(result.error);
        if (tabCreated && result.clicked === true) {
          await observePopupsUntil(() => openedTabs.size > 0, POPUP_OBSERVATION_MS);
          if (openedTabs.size) await observePopupsUntil(popupsHaveUrls, POPUP_COMMIT_MS);
          assertResult();
          if (openedTabs.size) {
            const observed = Array.from(openedTabs.values(), popup => {
              const url = !popup.pendingUrl && browserPageUrl(popup.url);
              const title = url && popup.title?.trim().slice(0, 240);
              return { ...(url && { url: url.href }), ...(title && { title }) };
            });
            result = { ...result, openedTabs: observed };
          }
        }
        return { ok: true, result: { ...result, targetId: grant.targetId } };
      } catch (error) {
        if (mutation && dispatched) return errorResult(CHROME_ACTION_UNCONFIRMED);
        throw error;
      } finally {
        tabCreated?.removeListener(onTabCreated);
        tabUpdated?.removeListener(onTabUpdated);
        activeTabs.delete(grant.tabId);
      }
    },
  };
}

export function registerSidePanelBrowser({ chromeApi = chrome, broker }) {
  chromeApi.runtime.onConnect.addListener(port => {
    if (port.name !== BROWSER_ACTION_PORT) return;
    const sender = port.sender;
    const boundTabId = tabIdFromSidePanelUrl(sender?.url, chromeApi);
    const globalPanel = sender?.url === chromeApi.runtime.getURL(GLOBAL_SIDE_PANEL_PATH);
    const extensionOrigin = chromeApi.runtime.getURL('').replace(/\/$/u, '');
    if (sender?.id !== chromeApi.runtime.id || sender.tab ||
        (sender.origin && sender.origin !== extensionOrigin) ||
        (!globalPanel && boundTabId === null)) {
      port.disconnect();
      return;
    }
    let closed = false;
    let grant;
    let panelDocumentId;
    let busy;
    port.onDisconnect.addListener(() => { closed = true; });
    const readPanel = async () => {
      // Chrome does not always put a side panel's documentId in Port.sender.
      // Without it, the exact extension URL must identify one live context.
      const contexts = await chromeApi.runtime.getContexts({
        documentUrls: [sender.url],
        ...(sender.documentId ? { documentIds: [sender.documentId] } : {}),
      });
      const panel = contexts.length === 1 ? contexts[0] : undefined;
      if (panel?.contextType !== 'SIDE_PANEL' || !panel.documentId ||
          (sender.documentId && panel.documentId !== sender.documentId) ||
          (panelDocumentId && panel.documentId !== panelDocumentId))
        throw new Error('The Chrome side panel is unavailable.');
      return panel;
    };
    const handle = async (message, current) => {
      const assertCurrent = () => {
        if (closed || !current.active) throw new Error('Chrome page request was cancelled.');
      };
      if (message.type === 'reserve') {
        const { tabId, windowId } = message;
        if (grant || !validId(tabId) || !validId(windowId) || (!globalPanel && boundTabId !== tabId))
          return errorResult('Invalid Chrome page reservation.');
        assertCurrent();
        const panel = await readPanel();
        if ((validId(panel.windowId) && panel.windowId !== windowId) ||
            (validId(panel.tabId) && panel.tabId !== tabId))
          return errorResult('The Chrome side panel is unavailable.');
        panelDocumentId = panel.documentId;
        grant = await broker.reserve({ tabId, windowId, requireActive: globalPanel, sidePanel: true }, assertCurrent);
        return { ok: true, grant: grant.id };
      }
      if (message.type !== 'action' || !grant || message.grant !== grant.id)
        return errorResult('Chrome page access is unavailable for this turn.');
      await readPanel();
      return broker.execute(grant, message.command, assertCurrent);
    };
    port.onMessage.addListener(message => {
      if (typeof message?.id !== 'string' || message.id.length > 64) return;
      if (message.type === 'cancel') {
        if (busy?.id === message.id) busy.active = false;
        return;
      }
      if (closed) return;
      if (busy) {
        port.postMessage({ id: message.id, response: errorResult('Another Chrome page request is active.') });
        return;
      }
      const current = { id: message.id, active: true };
      busy = current;
      void handle(message, current).catch(error => errorResult(error.message)).then(response => {
        busy = undefined;
        if (!closed && current.active) port.postMessage({ id: message.id, response });
      }).catch(() => { closed = true; });
    });
  });
}
