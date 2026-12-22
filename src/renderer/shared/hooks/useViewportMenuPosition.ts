import { type RefObject, useLayoutEffect } from 'react';

const VIEWPORT_INSET = 8;
const ANCHOR_GAP = 4;

/** Keep a fixed menu at its trigger and preserve the inline DOM tab order. */
export function useViewportMenuPosition(
  open: boolean,
  triggerRef: RefObject<HTMLElement | null>,
  menuRef: RefObject<HTMLElement | null>,
  direction: 'up' | 'down',
  align: 'left' | 'right',
  maxHeightRem = Infinity,
  scrollAreaRef?: RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    const scrollArea = scrollAreaRef?.current;
    const ownerWindow = trigger?.ownerDocument.defaultView;
    if (!open || !trigger || !menu || !ownerWindow) return;

    const place = () => {
      const anchor = trigger.getBoundingClientRect();
      const viewportWidth = ownerWindow.innerWidth;
      const viewportHeight = ownerWindow.innerHeight;
      const width = menu.offsetWidth;
      const desiredLeft = align === 'right' ? anchor.right - width : anchor.left;
      const above = Math.max(0, anchor.top - ANCHOR_GAP - VIEWPORT_INSET);
      const below = Math.max(0, viewportHeight - anchor.bottom - ANCHOR_GAP - VIEWPORT_INSET);
      const rootFontSize =
        Number.parseFloat(
          ownerWindow.getComputedStyle(trigger.ownerDocument.documentElement).fontSize,
        ) || 16;
      const maxHeight = maxHeightRem * rootFontSize;
      const hiddenRows = scrollArea ? scrollArea.scrollHeight - scrollArea.clientHeight : 0;
      const desiredHeight = Math.min(
        maxHeight,
        menu.scrollHeight + menu.offsetHeight - menu.clientHeight + Math.max(0, hiddenRows),
      );
      const opensUp =
        direction === 'up'
          ? above >= Math.min(below, desiredHeight)
          : below < Math.min(above, desiredHeight);

      menu.style.left = `${Math.max(VIEWPORT_INSET, Math.min(desiredLeft, viewportWidth - width - VIEWPORT_INSET))}px`;
      menu.style.top = opensUp ? 'auto' : `${anchor.bottom + ANCHOR_GAP}px`;
      menu.style.bottom = opensUp ? `${viewportHeight - anchor.top + ANCHOR_GAP}px` : 'auto';
      menu.style.maxHeight = `${Math.min(maxHeight, opensUp ? above : below)}px`;
    };
    const onScroll = (event: Event) => {
      // Scrolling within the popup leaves the anchor's viewport bounds stable.
      if (event.target instanceof ownerWindow.Node && menu.contains(event.target)) return;
      place();
    };

    place();
    // Observe content as well as the trigger because loading and confirmation can change menu size.
    const observer = ownerWindow.ResizeObserver ? new ownerWindow.ResizeObserver(place) : null;
    observer?.observe(trigger);
    observer?.observe(menu);
    if (menu.firstElementChild) observer?.observe(menu.firstElementChild);
    // A constrained result list can gain rows without resizing its viewport.
    const contentObserver = scrollArea && ownerWindow.MutationObserver
      ? new ownerWindow.MutationObserver(place)
      : null;
    if (scrollArea) {
      observer?.observe(scrollArea);
      contentObserver?.observe(scrollArea, { childList: true, characterData: true, subtree: true });
    }
    const visibilityObserver = ownerWindow.IntersectionObserver
      ? new ownerWindow.IntersectionObserver(([entry]) => {
          menu.style.visibility = entry.isIntersecting ? '' : 'hidden';
          if (entry.isIntersecting) place();
        })
      : null;
    visibilityObserver?.observe(trigger);
    ownerWindow.addEventListener('resize', place);
    ownerWindow.addEventListener('scroll', onScroll, true);
    return () => {
      observer?.disconnect();
      contentObserver?.disconnect();
      visibilityObserver?.disconnect();
      ownerWindow.removeEventListener('resize', place);
      ownerWindow.removeEventListener('scroll', onScroll, true);
    };
  }, [align, direction, maxHeightRem, menuRef, open, scrollAreaRef, triggerRef]);
}
