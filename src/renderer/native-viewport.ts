export const viewportOverlayAttributes = ['open', 'aria-modal', 'hidden', 'data-workspace-picker-bounds', 'data-question-window-bounds',
  'data-session-menu-bounds', 'data-group-menu-bounds'];

// Native child views render above HTML, including the rail's flyout when the
// session list is collapsed. Leave unrelated, non-overlapping pages visible.
export function covered(bounds: DOMRect) {
  if (document.querySelector('dialog[open], [aria-modal=true]:not(dialog, [hidden])')) return true;
  return [...document.querySelectorAll('#rail-menu, .file-tree-menu:popover-open, .panel-tab-list:not([hidden]), .composer-model-menu, #workspace-picker, .session-menu, .group-context-menu, [data-question-window]')].some(element => {
    const menu = element.getBoundingClientRect();
    return menu.width > 0 && menu.height > 0 && bounds.left < menu.right && bounds.right > menu.left &&
      bounds.top < menu.bottom && bounds.bottom > menu.top;
  });
}
