/** Shared by native workspace surfaces and retained same-document App surfaces. */
export function readSurfaceOcclusion(
  rect: DOMRect,
  doc: Document = document,
  ignoredOverlay?: Element,
) {
  const blocked = Array.from(doc.querySelectorAll('[data-workspace-overlay="true"]')).some(
    overlay => overlay !== ignoredOverlay && overlay.getClientRects().length > 0,
  );
  const occluded =
    blocked ||
    Array.from(
      doc.querySelectorAll(
        '[role="menu"], [role="listbox"], [role="tooltip"], [data-workspace-occlusion="true"]',
      ),
    ).some(element => {
      if (!element.getClientRects().length) return false;
      const popup = element.getBoundingClientRect();
      if (!(
        popup.right > rect.left &&
        popup.left < rect.right &&
        popup.bottom > rect.top &&
        popup.top < rect.bottom
      )) return false;
      const visibility = doc.defaultView?.getComputedStyle(element).visibility;
      return visibility !== 'hidden' && visibility !== 'collapse';
    });
  return { blocked, occluded };
}
