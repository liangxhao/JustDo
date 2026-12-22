import { sidePanelText as t } from './sidepanel-i18n.js';

const Grouping = { Time: 'time', Workspace: 'workspace' };
const GROUPING_KEY = 'sidePanelConversationGrouping';
const DATE_GROUPS = ['conversationToday', 'conversationYesterday', 'conversationLast7Days',
  'conversationLast30Days', 'conversationEarlier'];
const SVG_NS = 'http://www.w3.org/2000/svg';

export const conversationTitle = entry => entry.name || entry.preview || t('untitled');

function calendarDay(timestamp) {
  const date = new Date(timestamp);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

function workspaceDirectory(cwd) {
  const windows = /^[a-z]:[\\/]|^(?:\\\\|\/\/)/i.test(cwd);
  const normalized = windows ? cwd.replace(/\\/g, '/') : cwd;
  const path = normalized.replace(/\/+$/, '') || normalized;
  return {
    key: windows ? path.toLowerCase() : path,
    label: path.slice(path.lastIndexOf('/') + 1) || path || t('conversationNoWorkspace'),
    path: cwd,
  };
}

function groupConversations(entries, mode) {
  const groups = new Map();
  const today = calendarDay(Date.now());
  // thread/list provides epoch seconds and orders rows by recent activity.
  for (const entry of entries) {
    let group;
    if (mode === Grouping.Time) {
      const age = today - calendarDay(entry.updatedAt * 1000);
      const key = DATE_GROUPS[age <= 0 ? 0 : age === 1 ? 1 : age <= 7 ? 2 : age <= 30 ? 3 : 4];
      group = { key, label: t(key), path: '' };
    } else {
      group = workspaceDirectory(entry.cwd ?? '');
    }
    if (!groups.has(group.key)) groups.set(group.key, { ...group, entries: [] });
    groups.get(group.key).entries.push(entry);
  }
  if (mode === Grouping.Time) return DATE_GROUPS.map(key => groups.get(key)).filter(Boolean);
  const unassigned = groups.get('');
  groups.delete('');
  if (unassigned) groups.set('', unassigned);
  return [...groups.values()];
}

export function createConversationPicker(select, { onLoadMore, storage = globalThis.chrome?.storage } = {}) {
  const doc = select.ownerDocument;
  const trigger = doc.getElementById('conversationToggle');
  const title = trigger.querySelector('span');
  const panel = doc.getElementById('conversationPanel');
  const groupsRoot = doc.getElementById('conversationGroups');
  const scroll = groupsRoot.parentElement;
  const status = doc.getElementById('conversationStatus');
  const more = doc.getElementById('conversationMore');
  const newChat = doc.getElementById('conversationNew');
  const modes = [...panel.querySelectorAll('[data-grouping]')];
  const expansion = new Map();
  let rows = new Map();
  let directory = { entries: [], selected: null, nextCursor: null, loading: true, error: null };
  let mode = Grouping.Time;
  let preferenceRevision = 0;
  let selectedId = '';

  function svg(d, className) {
    const icon = doc.createElementNS(SVG_NS, 'svg');
    const path = doc.createElementNS(SVG_NS, 'path');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    if (className) icon.setAttribute('class', className);
    path.setAttribute('d', d);
    icon.append(path);
    return icon;
  }

  function span(className, text) {
    const label = doc.createElement('span');
    label.className = className;
    label.textContent = text;
    return label;
  }

  function close(restoreFocus = false) {
    if (panel.hidden) return;
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  function selectConversation(id) {
    if (select.disabled) return;
    close(true);
    if (id === select.value) return;
    select.value = id;
    syncSelection();
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function syncSelection() {
    trigger.disabled = select.disabled;
    if (trigger.disabled) close();
    const label = select.selectedOptions[0]?.textContent || t('newChat');
    if (title.textContent !== label) title.textContent = label;
    if (trigger.title !== label) trigger.title = label;
    const accessibleTitle = t('conversationCurrent', { title: label });
    if (trigger.getAttribute('aria-label') !== accessibleTitle) trigger.setAttribute('aria-label', accessibleTitle);
    if (selectedId !== select.value) {
      rows.get(selectedId)?.removeAttribute('aria-current');
      selectedId = select.value;
    }
    const selected = rows.get(selectedId);
    if (selected && !selected.hasAttribute('aria-current')) selected.setAttribute('aria-current', 'true');
  }

  function activeMode() {
    return modes.find(button => button.dataset.grouping === mode);
  }

  function renderGroups({ revealSelection = false } = {}) {
    const previousRows = rows;
    const focused = doc.activeElement;
    const hadListFocus = groupsRoot.contains(focused);
    const focusedRow = focused?.dataset.threadId;
    const focusedGroup = focused?.parentElement?.dataset.group;
    const focusedMore = focused === more;
    const scrollTop = scroll.scrollTop;
    const entries = directory.selected ? [...directory.entries, directory.selected] : directory.entries;
    const groups = groupConversations(entries, mode);
    const workspaceLabels = new Map();
    for (const group of groups) {
      workspaceLabels.set(group.label, (workspaceLabels.get(group.label) ?? 0) + 1);
    }
    const selectionGroup = groups.find(group => group.entries.some(entry => entry.id === select.value));
    const fragment = doc.createDocumentFragment();
    let nextFocus;
    rows = new Map();
    for (const group of groups) {
      const details = doc.createElement('details');
      const summary = doc.createElement('summary');
      const key = `${mode}:${group.key}`;
      details.className = 'conversation-group';
      details.dataset.group = key;
      const defaultOpen = mode === Grouping.Time
        ? group === groups[0] || DATE_GROUPS.slice(0, 2).includes(group.key) || group === selectionGroup
        : group === (selectionGroup ?? groups[0]);
      details.open = (revealSelection && group === selectionGroup) || (expansion.get(key) ?? defaultOpen);
      summary.addEventListener('click', () => expansion.set(key, !details.open));
      const labels = doc.createElement('span');
      labels.className = 'conversation-group-labels';
      labels.append(span('conversation-group-label', group.label));
      if (group.path && workspaceLabels.get(group.label) > 1)
        labels.append(span('conversation-group-path', group.path));
      summary.append(svg('m9 18 6-6-6-6', 'conversation-group-caret'));
      if (group.path) {
        summary.title = group.path;
        summary.append(svg('M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z'));
      }
      summary.append(labels, span('conversation-group-count', group.entries.length));
      const groupRows = doc.createElement('div');
      groupRows.className = 'conversation-rows';
      for (const entry of group.entries) {
        const row = doc.createElement('button');
        row.type = 'button';
        row.className = 'conversation-row';
        row.dataset.threadId = entry.id;
        row.title = conversationTitle(entry);
        row.append(span('', row.title), svg('m5 12 4 4L19 6'));
        rows.set(entry.id, row);
        groupRows.append(row);
        if (focusedMore && !previousRows.has(entry.id)) nextFocus ??= details.open ? row : summary;
      }
      details.append(summary, groupRows);
      fragment.append(details);
      if (key === focusedGroup) nextFocus = summary;
    }
    groupsRoot.replaceChildren(fragment);
    syncSelection();
    scroll.scrollTop = scrollTop;
    if (panel.hidden) return;
    const replacement = rows.get(focusedRow);
    const closedGroup = replacement?.closest('details:not([open])');
    const focusTarget = closedGroup?.querySelector('summary') ?? replacement ?? nextFocus;
    if (focusTarget) focusTarget.focus();
    else if (hadListFocus) activeMode().focus({ preventScroll: true });
  }

  function update(next) {
    const changed = directory.entries !== next.entries || directory.selected !== next.selected;
    directory = next;
    const statusKey = next.error ? 'conversationLoadFailed' : !next.entries.length
      ? next.loading ? 'conversationLoading' : 'conversationEmpty'
      : '';
    status.hidden = !statusKey;
    status.textContent = statusKey ? t(statusKey) : '';
    // Render before hiding the footer so its keyboard focus can move to new rows.
    if (changed && !panel.hidden) renderGroups();
    if (!next.nextCursor && doc.activeElement === more) activeMode().focus({ preventScroll: true });
    more.hidden = !next.nextCursor;
    more.textContent = t(next.loading ? 'conversationLoading' : next.error === 'more' ? 'conversationRetry' : 'conversationMore');
    more.setAttribute('aria-disabled', String(next.loading));
  }

  function setMode(value) {
    const next = value === Grouping.Workspace ? Grouping.Workspace : Grouping.Time;
    if (mode === next) return;
    mode = next;
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.grouping === mode));
    if (!panel.hidden) {
      scroll.scrollTop = 0;
      renderGroups({ revealSelection: true });
    }
  }

  function onPreferenceChanged(changes, area) {
    if (area !== 'local' || !Object.hasOwn(changes, GROUPING_KEY)) return;
    preferenceRevision += 1;
    setMode(changes[GROUPING_KEY].newValue);
  }

  const events = new AbortController();
  const { signal } = events;
  doc.addEventListener('pointerdown', event => {
    if (!panel.contains(event.target) && !trigger.contains(event.target)) close();
  }, { signal });
  doc.addEventListener('focusin', event => {
    if (!panel.contains(event.target) && !trigger.contains(event.target)) close();
  }, { signal });
  doc.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || panel.hidden) return;
    event.preventDefault();
    close(true);
  }, { signal });
  trigger.addEventListener('click', () => {
    if (!panel.hidden) return close();
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    renderGroups({ revealSelection: true });
    activeMode().focus();
  }, { signal });
  for (const button of modes) {
    button.addEventListener('click', async () => {
      if (mode === button.dataset.grouping) return;
      preferenceRevision += 1;
      setMode(button.dataset.grouping);
      try { await storage?.local?.set?.({ [GROUPING_KEY]: mode }); } catch { /* Keep this panel's choice. */ }
    }, { signal });
  }
  newChat.addEventListener('click', () => selectConversation(''), { signal });
  groupsRoot.addEventListener('click', event => {
    const row = event.target.closest('button[data-thread-id]');
    if (row) selectConversation(row.dataset.threadId);
  }, { signal });
  more.addEventListener('click', () => {
    if (directory.nextCursor && !directory.loading) void onLoadMore();
  }, { signal });
  storage?.onChanged?.addListener(onPreferenceChanged);
  void (async () => {
    try {
      const result = await storage?.local?.get?.(GROUPING_KEY);
      if (!preferenceRevision && !signal.aborted) setMode(result?.[GROUPING_KEY]);
    } catch { /* Use time grouping when storage is unavailable. */ }
  })();
  update(directory);
  syncSelection();

  return {
    close,
    update,
    syncSelection,
    dispose() {
      events.abort();
      storage?.onChanged?.removeListener(onPreferenceChanged);
    },
  };
}
