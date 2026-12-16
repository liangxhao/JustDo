const viewportOverlayAttributes = ['open', 'aria-modal', 'hidden', 'data-workspace-picker-bounds', 'data-question-window-bounds',
  'data-session-menu-bounds', 'data-group-menu-bounds', 'data-app-allow-fullscreen'];

const menus = '.file-tree-menu, .panel-tab-list, .composer-model-menu, .browser-address-dismiss, .chat-find-bar, #workspace-picker, ' +
  '.session-menu, .group-context-menu, [data-question-window]';
const overlays = 'dialog, [aria-modal], ' + menus;

// Native child views render above HTML. Hide them for modal dialogs and overlapping menus.
export function covered(bounds: DOMRect, owner?: Element) {
  for (const modal of document.querySelectorAll('dialog[open], [aria-modal=true]:not(dialog, [hidden])')) {
    if (!owner || !modal.contains(owner)) return true;
  }
  for (const element of document.querySelectorAll(menus)) {
    if (element.matches('.file-tree-menu:not(:popover-open), .panel-tab-list[hidden]')) continue;
    const menu = element.getBoundingClientRect();
    if (menu.width > 0 && menu.height > 0 && bounds.left < menu.right && bounds.right > menu.left &&
        bounds.top < menu.bottom && bounds.bottom > menu.top) return true;
  }
  return false;
}

function containsOverlay(node: Node) {
  return node instanceof Element && (node.matches(overlays) || !!node.querySelector(overlays));
}

export function watchNativeViewport(node: HTMLElement, sync: () => void, { scroll, theme }: {
  scroll?: boolean; theme?: boolean;
} = {}) {
  let frame: number | undefined;
  const schedule = () => {
    frame ??= window.requestAnimationFrame(() => {
      frame = undefined;
      sync();
    });
  };
  const page = node.closest('.panel-page');
  const resize = new ResizeObserver(schedule);
  resize.observe(node);
  // Chat updates only matter if they add, remove, or change an overlay.
  const mutations = new MutationObserver(records => {
    if (records.some(({ type, target, attributeName, addedNodes, removedNodes }) => {
      if (page?.contains(target)) return true;
      if (type === 'attributes') {
        if (attributeName === 'open') return target.nodeName === 'DIALOG';
        return attributeName !== 'hidden' || target.contains(node) || containsOverlay(target);
      }
      return (target instanceof Element && !!target.closest(overlays)) ||
        Array.from(addedNodes).some(containsOverlay) || Array.from(removedNodes).some(containsOverlay);
    })) schedule();
  });
  mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: viewportOverlayAttributes });
  if (theme) mutations.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  const toggle = (event: Event) => {
    if (event.target instanceof Element && event.target.matches(overlays)) schedule();
  };
  window.addEventListener('resize', schedule);
  if (scroll) window.addEventListener('scroll', schedule, true);
  document.addEventListener('transitionend', schedule);
  document.addEventListener('toggle', toggle, true);
  sync();
  return () => {
    resize.disconnect();
    mutations.disconnect();
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    window.removeEventListener('resize', schedule);
    if (scroll) window.removeEventListener('scroll', schedule, true);
    document.removeEventListener('transitionend', schedule);
    document.removeEventListener('toggle', toggle, true);
  };
}
