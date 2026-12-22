import { sidePanelLanguage, sidePanelText as t } from './sidepanel-i18n.js';

const commandDescriptions = new Map([
  ['compact', 'composerCompactDescription'],
  ['context', 'composerCommandContext'],
  ['goal', 'composerGoalDescription'],
  ['learn', 'composerCommandLearn'],
  ['loop', 'composerCommandLoop'],
  ['skill', 'composerCommandSkill'],
  ['tools', 'composerCommandTools'],
]);
const argumentLabels = {
  mode: 'composerCommandArgumentMode', name: 'composerCommandArgumentName',
  input: 'composerCommandArgumentInput', request: 'composerCommandArgumentRequest', spec: 'composerCommandArgumentSpec',
};
const svgNamespace = 'http://www.w3.org/2000/svg';
const normalize = value => value?.trim().toLowerCase().replace(/^\//u, '') ?? '';
const matches = (query, values) => values.some(value => normalize(value).includes(query));
const itemLabel = item => `/${item.name}`;
const itemKey = item => `${item.source ?? 'native'}:${item.name}`;
const isSkill = item => item.source === 'skill';

function descriptionFor(item) {
  const key = (!item.source || item.source === 'native') && commandDescriptions.get(item.name);
  if (key) return t(key);
  const description = item.description?.trim();
  return isSkill(item) || sidePanelLanguage === 'en' || /\p{Script=Han}/u.test(description ?? '')
    ? description : undefined;
}

function argumentsFor(item) {
  if (isSkill(item) || item.name === 'goal' || !item.args) return '';
  return item.args.replace(/(<|\[)([a-z][a-z-]*)(>|\])/gu, (match, start, name, end) =>
    Object.hasOwn(argumentLabels, name) ? `${start}${t(argumentLabels[name])}${end}` : match);
}

function catalogIcon(doc, skill) {
  const icon = doc.createElementNS(svgNamespace, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(svgNamespace, 'path');
  path.setAttribute('d', skill
    ? 'M10 3l1.9 5.1L17 10l-5.1 1.9L10 17l-1.9-5.1L3 10l5.1-1.9L10 3Zm9 10v6m-3-3h6M18 3v4m-2-2h4'
    : 'm5 7 5 5-5 5m8 0h6');
  icon.append(path);
  return icon;
}

function positionPopup(popup, anchor, preferredWidth, heightLimit) {
  const win = popup.ownerDocument.defaultView;
  const anchorRect = anchor.getBoundingClientRect();
  const margin = 8;
  const gap = 6;
  const width = Math.max(0, Math.min(preferredWidth, win.innerWidth - margin * 2));
  popup.style.width = `${width}px`;
  popup.style.maxHeight = '';
  const wanted = Math.min(popup.offsetHeight, heightLimit);
  const above = Math.max(0, anchorRect.top - gap - margin);
  const below = Math.max(0, win.innerHeight - anchorRect.bottom - gap - margin);
  const openAbove = above >= wanted || above >= below;
  popup.style.maxHeight = `${Math.min(heightLimit, openAbove ? above : below)}px`;
  popup.style.left = `${Math.max(margin, Math.min(anchorRect.left, win.innerWidth - width - margin))}px`;
  popup.style.top = `${openAbove ? Math.max(margin, anchorRect.top - gap - popup.offsetHeight)
    : anchorRect.bottom + gap}px`;
}

function revealRow(list, row) {
  const frame = list.getBoundingClientRect();
  const rect = row.getBoundingClientRect();
  if (rect.top < frame.top) list.scrollTop -= frame.top - rect.top;
  else if (rect.bottom > frame.bottom) list.scrollTop += rect.bottom - frame.bottom;
}

function stepIndex(key, current, count) {
  if (key === 'Home') return 0;
  if (key === 'End' || (key === 'ArrowUp' && current < 0)) return count - 1;
  return (current + (key === 'ArrowUp' ? -1 : 1) + count) % count;
}

/** The popups share a catalog; the textarea always owns only the editable body. */
export function createComposerAddMenu(trigger, menu, options) {
  const doc = trigger.ownerDocument;
  const win = doc.defaultView;
  const { prompt } = options;
  const fileButton = menu.querySelector('#attachFiles');
  const workspace = menu.querySelector('#workspace');
  const attachments = menu.querySelector('#composerAttachmentGroup');
  const searchBox = menu.querySelector('#composerCatalogSearch');
  const search = searchBox.querySelector('input');
  const menuList = menu.querySelector('#composerAddList');
  const menuCatalog = menu.querySelector('#composerAddCatalog');
  const inlineMenu = doc.getElementById('composerInlineMenu');
  const inlineList = doc.getElementById('composerInlineList');
  const chip = doc.getElementById('composerCatalogChip');
  const chipLabel = chip.querySelector('span');
  const controller = new win.AbortController();
  const listener = { signal: controller.signal };
  let items = [];
  let catalogStatus = 'idle';
  let catalogEnabled = true;
  let selection = null;
  let inlineQuery = null;
  let dismissedQuery = null;
  let activeOption = null;
  let composing = false;
  let compositionBody;

  const isOpen = () => !menu.classList.contains('hidden');
  const promptUnlocked = () => !prompt.disabled && !prompt.readOnly;
  const canRemove = () => selection && !trigger.disabled && promptUnlocked();
  const hasFullBodySelection = () => prompt.value.length > 0 &&
    prompt.selectionStart === 0 && prompt.selectionEnd === prompt.value.length;

  function close(restoreFocus = false) {
    menu.classList.add('hidden');
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus && !trigger.disabled) trigger.focus({ preventScroll: true });
  }

  function setActiveOption(row) {
    activeOption?.setAttribute('aria-selected', 'false');
    activeOption = row;
    if (row) {
      row.setAttribute('aria-selected', 'true');
      prompt.setAttribute('aria-activedescendant', row.id);
      revealRow(inlineList, row);
    } else {
      prompt.removeAttribute('aria-activedescendant');
    }
  }

  function closeInline(dismiss = false) {
    if (dismiss && inlineQuery !== null) dismissedQuery = inlineQuery;
    inlineQuery = null;
    inlineMenu.classList.add('hidden');
    prompt.removeAttribute('aria-controls');
    prompt.removeAttribute('aria-autocomplete');
    setActiveOption(null);
  }

  function chooseItem(item, source) {
    if (!catalogEnabled || options.disabledReason?.(item, source) || options.canSelect?.(item, source) === false) return;
    close();
    closeInline(true);
    options.onSelect(item, source);
    prompt.focus({ preventScroll: true });
  }

  function renderCatalog(container, query, source, attachmentsVisible = false) {
    const inline = source === 'inline';
    const groups = [
      { name: t('composerCommands'), skill: false, rows: [] },
      { name: t('composerSkills'), skill: true, rows: [] },
    ];
    let rowIndex = 0;
    for (const item of items) {
      const description = descriptionFor(item);
      const args = argumentsFor(item);
      if (!matches(query, [item.name, item.description, description, item.args, args,
        item.skillDisplayName, ...(item.aliases ?? [])])) continue;
      const row = doc.createElement(inline ? 'div' : 'button');
      const label = itemLabel(item);
      const blockedReason = options.disabledReason?.(item, source) ||
        (options.canSelect?.(item, source) === false ? t('composerCommandNeedsEmptyDraft') : undefined);
      const blocked = Boolean(blockedReason);
      const hint = blockedReason || description;
      row.className = 'composer-catalog-row';
      row.dataset.catalogKey = itemKey(item);
      row.setAttribute('aria-label', label);
      row.setAttribute('role', inline ? 'option' : 'menuitem');
      if (inline) {
        row.id = `composerInlineOption-${rowIndex++}`;
        row.setAttribute('aria-selected', 'false');
        if (blocked) row.setAttribute('aria-disabled', 'true');
      } else {
        row.type = 'button';
        row.disabled = blocked;
        if (selection && itemKey(selection) === itemKey(item)) row.setAttribute('aria-current', 'true');
      }
      const name = doc.createElement('span');
      name.className = 'composer-catalog-label';
      name.textContent = label;
      row.append(catalogIcon(doc, isSkill(item)), name);
      const detail = [args, hint].filter(Boolean).join(' · ');
      if (detail) {
        const summary = doc.createElement('span');
        summary.className = 'composer-catalog-description';
        summary.textContent = detail;
        row.setAttribute('aria-description', detail);
        row.append(summary);
      }
      row.title = [label, detail].filter(Boolean).join(' ');
      row.addEventListener('click', () => chooseItem(item, source));
      groups[isSkill(item) ? 1 : 0].rows.push(row);
    }

    const sections = groups.filter(group => group.rows.length).map(group => {
      const section = doc.createElement('div');
      section.setAttribute('role', 'group');
      section.setAttribute('aria-label', group.name);
      const heading = doc.createElement('div');
      heading.className = 'composer-catalog-heading';
      heading.setAttribute('aria-hidden', 'true');
      heading.textContent = group.name;
      section.append(heading, ...group.rows);
      return section;
    });
    const status = catalogStatus === 'error' ? 'composerCatalogUnavailable'
      : catalogStatus !== 'ready' ? 'composerCatalogLoading'
      : sections.length || attachmentsVisible && query ? null
      : query || inline ? 'composerCatalogNoMatches' : 'composerCatalogEmpty';
    if (status) {
      const row = doc.createElement('div');
      row.className = 'composer-catalog-status';
      row.setAttribute('role', 'status');
      row.textContent = t(status);
      sections.push(row);
    }
    container.replaceChildren(...sections);
  }

  function renderMenu() {
    const focused = doc.activeElement;
    const focusedKey = focused?.dataset.catalogKey;
    const query = catalogEnabled ? normalize(search.value) : '';
    const attachMatches = matches(query, [t('composerAttachments'), t('attach')]);
    const workspaceMatches = matches(query, [t('composerAttachments'), workspace.textContent, workspace.querySelector('button')?.title]);
    fileButton.classList.toggle('hidden', !attachMatches);
    workspace.classList.toggle('hidden', !workspaceMatches);
    attachments.classList.toggle('hidden', !attachMatches && !workspaceMatches);
    searchBox.classList.toggle('hidden', !catalogEnabled);
    if (catalogEnabled) renderCatalog(menuCatalog, query, 'menu', attachMatches || workspaceMatches);
    else menuCatalog.replaceChildren();
    positionPopup(menu, trigger, 360, 420);
    if (focusedKey) {
      const row = [...menuCatalog.querySelectorAll('button:not(:disabled)')]
        .find(button => button.dataset.catalogKey === focusedKey);
      (row ?? (catalogEnabled ? search : fileButton)).focus({ preventScroll: true });
    } else if (!catalogEnabled && focused === search) {
      fileButton.focus({ preventScroll: true });
    }
  }

  const positionInline = () => positionPopup(inlineMenu, prompt, Math.max(260, prompt.getBoundingClientRect().width), 264);

  function renderInline() {
    const key = activeOption?.dataset.catalogKey;
    renderCatalog(inlineList, normalize(inlineQuery), 'inline');
    positionInline();
    const row = key && [...inlineList.querySelectorAll('[role="option"]:not([aria-disabled="true"])')]
      .find(option => option.dataset.catalogKey === key);
    setActiveOption(row || null);
  }

  function open() {
    if (controller.signal.aborted || trigger.disabled) return;
    if (isOpen()) return close(true);
    closeInline(true);
    search.value = '';
    menuList.scrollTop = 0;
    menu.classList.remove('hidden');
    trigger.setAttribute('aria-expanded', 'true');
    renderMenu();
    (catalogEnabled ? search : fileButton).focus({ preventScroll: true });
    if (catalogEnabled) options.onOpen?.();
  }

  function updateInline(query) {
    if (query === null) dismissedQuery = null;
    if (query === null || !catalogEnabled || !promptUnlocked() || selection || isOpen() || dismissedQuery === query) {
      closeInline();
      return;
    }
    if (query === inlineQuery) {
      positionInline();
      return;
    }
    const wasOpen = inlineQuery !== null;
    dismissedQuery = null;
    inlineQuery = query;
    inlineList.scrollTop = 0;
    inlineMenu.classList.remove('hidden');
    prompt.setAttribute('aria-controls', inlineList.id);
    prompt.setAttribute('aria-autocomplete', 'list');
    setActiveOption(null);
    renderInline();
    if (!wasOpen) options.onOpen?.();
  }

  function removeSelection() {
    if (!canRemove()) return;
    options.onRemove();
    prompt.focus({ preventScroll: true });
  }

  function onPromptKeydown(event) {
    if (event.isComposing || event.keyCode === 229) return false;
    if (composing) return true;
    const { key } = event;
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
    if (inlineQuery !== null && plain) {
      if (key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeInline(true);
        return true;
      }
      if (key === 'Enter' && activeOption) {
        event.preventDefault();
        activeOption.click();
        return true;
      }
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        const rows = [...inlineList.querySelectorAll('[role="option"]:not([aria-disabled="true"])')];
        if (rows.length) {
          event.preventDefault();
          setActiveOption(rows[stepIndex(key, rows.indexOf(activeOption), rows.length)]);
          return true;
        }
      }
    }
    if (!canRemove() || !plain) return false;
    if (hasFullBodySelection() && (key === 'Backspace' || key === 'Delete')) {
      removeSelection();
      return false;
    }
    if (prompt.selectionStart !== 0 || prompt.selectionEnd !== 0) return false;
    if (key !== 'Backspace' && key !== 'ArrowLeft' && (key !== 'Delete' || prompt.value)) return false;
    event.preventDefault();
    if (key === 'ArrowLeft') chip.focus({ preventScroll: true });
    else removeSelection();
    return true;
  }

  trigger.addEventListener('pointerdown', event => {
    if (inlineQuery !== null && event.button === 0) event.preventDefault();
  }, listener);
  trigger.addEventListener('click', open, listener);
  fileButton.addEventListener('click', () => { close(); options.onAttach(); }, listener);
  search.addEventListener('input', () => {
    menuList.scrollTop = 0;
    renderMenu();
  }, listener);
  menu.addEventListener('click', event => {
    if (event.target.closest('.workspace-button')) close();
  }, listener);
  menu.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Tab') {
      // Continue native focus traversal from the trigger, outside the menu's document layer.
      close(true);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) ||
      (doc.activeElement === search && (event.key === 'Home' || event.key === 'End'))) return;
    const rows = [...menuList.querySelectorAll('button:not(:disabled)')].filter(row => !row.closest('.hidden'));
    if (!rows.length) return;
    event.preventDefault();
    const row = rows[stepIndex(event.key, rows.indexOf(doc.activeElement), rows.length)];
    row.focus({ preventScroll: true });
    revealRow(menuList, row);
  }, listener);
  inlineMenu.addEventListener('pointerdown', event => {
    if (event.target.closest('[role="option"]')) event.preventDefault();
  }, listener);
  const outside = event => {
    if (!trigger.contains(event.target) && !menu.contains(event.target)) close();
    if (!trigger.contains(event.target) && !prompt.contains(event.target) && !inlineMenu.contains(event.target)) closeInline(true);
  };
  doc.addEventListener('pointerdown', outside, listener);
  doc.addEventListener('focusin', outside, listener);
  win.addEventListener('resize', () => {
    if (isOpen()) positionPopup(menu, trigger, 360, 420);
    if (inlineQuery !== null) positionInline();
  }, listener);
  chip.addEventListener('click', removeSelection, listener);
  chip.addEventListener('keydown', event => {
    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault();
      removeSelection();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      prompt.focus({ preventScroll: true });
    }
  }, listener);
  prompt.addEventListener('beforeinput', event => {
    if (!composing && !event.isComposing && /^(insert|delete)/u.test(event.inputType) && hasFullBodySelection()) removeSelection();
  }, listener);
  prompt.addEventListener('compositionstart', () => {
    composing = true;
    compositionBody = hasFullBodySelection() ? prompt.value : undefined;
    closeInline(true);
  }, listener);
  prompt.addEventListener('compositionend', () => {
    composing = false;
    if (compositionBody !== undefined && compositionBody !== prompt.value) removeSelection();
    compositionBody = undefined;
  }, listener);

  return {
    close,
    update({ catalogEnabled: enabled = true } = {}) {
      const changed = catalogEnabled !== enabled;
      catalogEnabled = enabled;
      chip.disabled = !canRemove();
      if (trigger.disabled) close();
      if (!catalogEnabled || !promptUnlocked()) closeInline();
      if (changed && isOpen()) {
        renderMenu();
        if (catalogEnabled) options.onOpen?.();
      }
    },
    setCatalog(catalogItems, status = 'ready') {
      items = catalogItems;
      catalogStatus = status;
      if (isOpen()) renderMenu();
      if (inlineQuery !== null) renderInline();
    },
    updateInline,
    onPromptKeydown,
    setSelection(item) {
      selection = item;
      chip.classList.toggle('hidden', !selection);
      chip.disabled = !canRemove();
      if (selection) {
        const label = itemLabel(selection);
        const remove = t('composerRemoveSelection', { label });
        chipLabel.textContent = label;
        chip.setAttribute('aria-label', remove);
        chip.title = remove;
        closeInline(true);
      }
      prompt.placeholder = t(selection?.name === 'goal' && !isSkill(selection) ? 'composerGoalObjectiveRequired' : 'prompt');
    },
    dispose() {
      controller.abort();
      close();
      closeInline();
    },
  };
}
