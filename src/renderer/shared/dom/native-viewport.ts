import type { BrowserBounds } from '@shared/browser/browser.js';

const viewportOverlayAttributes = ['open', 'aria-modal', 'hidden', 'data-workspace-picker-bounds', 'data-question-window-bounds',
  'data-question-window', 'data-session-menu-bounds', 'data-group-menu-bounds', 'data-app-allow-fullscreen'];

const menus = '.file-tree-menu, .panel-tab-list, .composer-model-menu, .chat-find-bar, #workspace-picker, ' +
  '.session-menu, .group-context-menu, [data-question-window]';
const browserMenus = menus + ', [role=menu], #chat-summary, #composer-suggestions';

function coveredByModal(owner?: Element) {
  for (const modal of document.querySelectorAll('dialog[open], [aria-modal=true]:not(dialog, [hidden])')) {
    if (modal.checkVisibility() && (!owner || !modal.contains(owner))) return true;
  }
  return false;
}

function overlaps(bounds: DOMRectReadOnly, overlay: DOMRectReadOnly) {
  return overlay.width > 0 && overlay.height > 0 && bounds.left < overlay.right && bounds.right > overlay.left &&
    bounds.top < overlay.bottom && bounds.bottom > overlay.top;
}

function* visibleMenus(selector: string) {
  for (const element of document.querySelectorAll(selector)) {
    if (element.matches('.file-tree-menu:not(:popover-open)') || !element.checkVisibility({ visibilityProperty: true })) continue;
    yield element.getBoundingClientRect();
  }
}

// File and app previews need their native surfaces at their original size.
export function covered(bounds: DOMRect, owner?: Element) {
  if (coveredByModal(owner)) return true;
  for (const overlay of visibleMenus(menus)) if (overlaps(bounds, overlay)) return true;
  return false;
}

// A browser can keep rendering in the largest available part of its viewport.
export function availableNativeViewport(bounds: DOMRect): BrowserBounds | null {
  if (!bounds.width || !bounds.height || coveredByModal()) return null;
  const blocked = Array.from(visibleMenus(browserMenus)).filter(menu => overlaps(bounds, menu));
  if (!blocked.length) {
    const { x, y, width, height } = bounds;
    return { x, y, width, height };
  }

  // For each vertical band bounded by the viewport or a menu edge, scan the free horizontal spans.
  blocked.sort((first, second) => first.left - second.left);
  const tops = new Set([bounds.top]);
  const bottoms = new Set([bounds.bottom]);
  for (const menu of blocked) {
    if (menu.bottom < bounds.bottom) tops.add(menu.bottom);
    if (menu.top > bounds.top) bottoms.add(menu.top);
  }
  let best: BrowserBounds | null = null;
  let bestArea = 0;
  const keep = (x: number, y: number, width: number, height: number) => {
    if (width * height <= bestArea) return;
    bestArea = width * height;
    best = { x, y, width, height };
  };
  for (const top of tops) {
    for (const bottom of bottoms) {
      const height = bottom - top;
      if (height <= 0) continue;
      let left = bounds.left;
      for (const menu of blocked) {
        if (menu.bottom <= top || menu.top >= bottom) continue;
        keep(left, top, menu.left - left, height);
        left = Math.max(left, menu.right);
        if (left >= bounds.right) break;
      }
      keep(left, top, bounds.right - left, height);
    }
  }
  return best;
}

export function watchNativeViewport(node: HTMLElement, sync: () => void, { scroll, theme, browser }: {
  scroll?: boolean; theme?: boolean; browser?: boolean;
} = {}) {
  const overlays = 'dialog, [aria-modal], ' + (browser ? browserMenus : menus);
  const containsOverlay = (target: Node) =>
    target instanceof Element && (target.matches(overlays) || !!target.querySelector(overlays));
  let frame: number | undefined;
  const refresh = () => {
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    sync();
  };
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
      if (type === 'attributes') {
        if (attributeName === 'open') return target.nodeName === 'DIALOG';
        return attributeName !== 'hidden' || containsOverlay(target);
      }
      return (target instanceof Element && !!target.closest(overlays)) ||
        Array.from(addedNodes).some(containsOverlay) || Array.from(removedNodes).some(containsOverlay);
    })) refresh();
    else if (records.some(({ target, attributeName }) => page?.contains(target) ||
      attributeName === 'hidden' && target.contains(node))) schedule();
  });
  mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: viewportOverlayAttributes });
  if (theme) mutations.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  const toggle = (event: Event) => {
    if (event.target instanceof Element && event.target.matches(overlays)) refresh();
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
