// Native child views render above HTML, including the rail's flyout when the
// session list is collapsed. Leave unrelated, non-overlapping pages visible.
export function covered(bounds: DOMRect) {
  if (document.querySelector('dialog[open], [aria-modal=true]:not(dialog, [hidden])')) return true;
  const menu = document.getElementById('rail-menu')?.getBoundingClientRect();
  return !!menu && bounds.left < menu.right && bounds.right > menu.left &&
    bounds.top < menu.bottom && bounds.bottom > menu.top;
}
