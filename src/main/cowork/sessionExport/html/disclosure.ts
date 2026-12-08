import { createHash } from 'node:crypto';

import { PROCESS_DETAILS_ICON_PATHS } from '../../../../shared/cowork/processDetailsIcon';
import { escapeHtml } from '../../../../shared/markdown/escapeHtml';

const processDetailsIcon = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" ' +
  'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  PROCESS_DETAILS_ICON_PATHS.map(path => `<path d="${path}"/>`).join('') + '</svg>';

export function renderSessionExportProcessToggle(labels: { expandAllProcessDetails: string; collapseAllProcessDetails: string }): string {
  const expand = escapeHtml(labels.expandAllProcessDetails);
  const collapse = escapeHtml(labels.collapseAllProcessDetails);
  return `<button type="button" class="titlebar-process-toggle" disabled aria-pressed="false" aria-controls="chat-content" ` +
    `aria-label="${expand}" title="${expand}" data-expand-label="${expand}" data-collapse-label="${collapse}">` +
    processDetailsIcon + '</button>';
}

// Only this fixed script is admitted by the exported page's CSP. Keep conversation content in the DOM.
export const sessionExportDisclosureScript = `(() => {
  const setToggleLabel = (button, expanded) => {
    const label = expanded ? button.dataset.collapseLabel : button.dataset.expandLabel;
    button.setAttribute('aria-label', label);
    button.title = label;
    return label;
  };
  const processToggle = document.querySelector('.titlebar-process-toggle');
  const processGroups = document.querySelectorAll('#chat-content > details.process, #chat-content > details.process details.process-summary-group');
  if (processToggle && processGroups.length) {
    processToggle.disabled = false;
    processToggle.addEventListener('click', () => {
      const expanded = processToggle.getAttribute('aria-pressed') === 'false';
      for (const group of processGroups) group.open = expanded;
      processToggle.setAttribute('aria-pressed', String(expanded));
      setToggleLabel(processToggle, expanded);
    });
  }

  const measurements = new Map();
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
    for (const entry of entries) measurements.get(entry.target)();
  }) : undefined;
  for (const [index, bubble] of document.querySelectorAll('.text-preview').entries()) {
    const viewport = bubble.querySelector('.text-preview-viewport');
    const body = viewport.querySelector('.text-preview-body');
    const button = bubble.querySelector('.text-preview-toggle');
    const buttonText = button.querySelector('span');
    body.id = 'export-preview-' + index;
    button.setAttribute('aria-controls', body.id);
    const setExpanded = expanded => {
      bubble.toggleAttribute('data-expanded', expanded);
      button.setAttribute('aria-expanded', String(expanded));
      const label = setToggleLabel(button, expanded);
      if (buttonText) buttonText.textContent = label;
    };
    const measure = () => {
      if (body.getClientRects().length === 0) return;
      const style = getComputedStyle(viewport);
      const maxHeight = parseFloat(style.lineHeight) * Number(style.getPropertyValue('--preview-lines'));
      const overflow = body.scrollHeight > maxHeight + 1;
      bubble.toggleAttribute('data-overflow', overflow);
      button.hidden = !overflow;
      if (!overflow && bubble.hasAttribute('data-expanded')) setExpanded(false);
    };
    button.addEventListener('click', () => setExpanded(!bubble.hasAttribute('data-expanded')));
    viewport.addEventListener('focusin', () => {
      if (bubble.hasAttribute('data-overflow')) setExpanded(true);
    });
    measurements.set(body, measure);
    observer?.observe(body);
    measure();
  }
  if (!observer && measurements.size) {
    const measureAll = () => { for (const measure of measurements.values()) measure(); };
    window.addEventListener('resize', measureAll);
    document.addEventListener('toggle', measureAll, true);
  }
})();`;

export const sessionExportDisclosureScriptHash = `sha256-${createHash('sha256')
  .update(sessionExportDisclosureScript).digest('base64')}`;
