import { isDomHTMLElement } from '@/shared/dom/ownerDocument';
export type ChatScrollMode = 'follow' | 'paused';

interface ReadingAnchor {
  element: HTMLElement;
  offset: number;
  replacement?: { key: string; offset: number };
}

interface FollowMotion {
  window: Window;
  frameId: number;
  historyAnswer?: HTMLElement;
}

function scrollBottom(host: HTMLElement): number {
  return Math.max(0, host.scrollHeight - host.clientHeight);
}

export class ChatScrollController {
  private static readonly MIN_HISTORY_SHIFT_THRESHOLD_PX = 160;
  private static readonly HISTORY_SHIFT_THRESHOLD_VIEWPORTS = 2;
  private static readonly SMOOTH_FOLLOW_THRESHOLD_PX = 64;
  private static readonly SMOOTH_FOLLOW_TIME_CONSTANT_MS = 35;
  private static readonly SMOOTH_FOLLOW_RAMP_MS = 80;
  private static readonly FRAME_AT_60_HZ_MS = 1000 / 60;
  private static readonly FOLLOW_SETTLE_DISTANCE_PX = 2;
  private static readonly BOTTOM_TOLERANCE_PX = 1;
  private host: HTMLElement | null = null;
  private mode: ChatScrollMode = 'follow';
  private hasContentBelow = false;
  private lastScrollTop = 0;
  private lastScrollBottom = 0;
  private previousRevision = -1;
  private unseenRevisions = 0;
  private resizeObserver: ResizeObserver | null = null;
  private observedContent: Element | null = null;
  private pausedAnchors: ReadingAnchor[] = [];
  private retainedHistoryAnswer: HTMLElement | null = null;
  private anchorCaptureFrame: number | null = null;
  private anchorCaptureWindow: Window | null = null;
  private pendingOlderHistoryRequest: object | null = null;
  private interactionAnchor: { element: HTMLElement; offset: number } | null = null;
  private navigationTargetTop: number | null = null;
  private scrollbarPointerId: number | null = null;
  private scrollbarOwnerDocument: Document | null = null;
  private scrollbarDirection = 0;
  private historyTouchY: number | null = null;
  private anchorScrollRemainder = 0;
  private followMotion: FollowMotion | null = null;
  private followAnswerAnchor?: ReadingAnchor;
  private followCommitOwnsScroll = false;

  constructor(
    private readonly onStateChange: () => void,
    private readonly onNearTop?: () => boolean | void | Promise<boolean>,
    private readonly onScrollbarInteractionChange?: (dragging: boolean) => void,
  ) {}

  get state(): { mode: ChatScrollMode; unseenRevisions: number } {
    return { mode: this.mode, unseenRevisions: this.unseenRevisions };
  }

  get canScrollDown(): boolean {
    return this.hasContentBelow;
  }

  get isDraggingScrollbar(): boolean {
    return this.scrollbarPointerId !== null;
  }

  get followsHistoryTail(): boolean {
    return this.mode === 'follow' && !this.followMotion && !this.followAnswerAnchor;
  }

  get liveReadingAnchors(): { key: string; displayKey: string }[] {
    if (this.isDraggingScrollbar || this.navigationTargetTop !== null || this.interactionAnchor)
      return [];
    const anchors = this.mode === 'paused' ? this.pausedAnchors
      : this.followAnswerAnchor ? [this.followAnswerAnchor] : [];
    return anchors.flatMap(anchor => {
      const displayKey = anchor.element.dataset.groupKey;
      if (displayKey && anchor.replacement && anchor.element.matches('.chat-group--content')) {
        return [{ key: anchor.replacement.key, displayKey }];
      }
      return [];
    });
  }

  get retainedHistoryAnchor(): { key: string; anchorKey: string } | undefined {
    const element = this.retainedHistoryAnswer ?? this.followMotion?.historyAnswer;
    const key = element?.dataset.historyKey;
    const anchorKey = element?.dataset.readingAnchor;
    return key && anchorKey ? { key, anchorKey } : undefined;
  }

  private updateScrollAvailability(bottom?: number): void {
    const host = this.host;
    if (!host) return;
    this.lastScrollBottom = bottom ?? scrollBottom(host);
    // Scroll offsets may be fractional while layout dimensions are rounded.
    const next = this.lastScrollBottom - host.scrollTop > ChatScrollController.BOTTOM_TOLERANCE_PX;
    if (next === this.hasContentBelow) return;
    this.hasContentBelow = next;
    this.onStateChange();
  }

  connect(host: HTMLElement): void {
    if (this.host === host) return;
    this.disconnect();
    this.host = host;
    this.mode = 'follow';
    this.anchorScrollRemainder = 0;
    this.lastScrollTop = host.scrollTop;
    this.lastScrollBottom = scrollBottom(host);
    host.addEventListener('scroll', this.handleScroll, { passive: true });
    host.addEventListener('scrollend', this.handleScrollEnd, { passive: true });
    host.addEventListener('wheel', this.handleHistoryIntent, { passive: true });
    host.addEventListener('keydown', this.handleHistoryIntent);
    host.addEventListener('touchstart', this.handleHistoryIntent, { passive: true });
    host.addEventListener('touchmove', this.handleHistoryIntent, { passive: true });
    host.addEventListener('touchend', this.handleHistoryIntent, { passive: true });
    host.addEventListener('touchcancel', this.handleHistoryIntent, { passive: true });
    host.addEventListener('pointerdown', this.handleScrollbarPointerDown);
    const ownerWindow = (host.ownerDocument.defaultView ?? window) as Window & typeof globalThis;
    if (ownerWindow.ResizeObserver) {
      this.resizeObserver = new ownerWindow.ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(host);
    }
  }

  beforeRender(captureLiveAnswer = false): void {
    const host = this.host;
    if (!host || this.isDraggingScrollbar) return;
    this.reconcileScrollPosition(host);
    if (this.host !== host) return;
    const position = host.scrollTop;
    this.followCommitOwnsScroll = this.mode === 'follow' && position === this.lastScrollTop;
    // At the bottom the tail owns the position. An answer whose start moves up
    // during reflow must not pull the viewport away from its growing end.
    this.followAnswerAnchor = this.mode === 'follow' && (this.followMotion || captureLiveAnswer) &&
      scrollBottom(host) - position > ChatScrollController.BOTTOM_TOLERANCE_PX
      ? this.captureFollowingAnswer(host) : undefined;
    if (this.navigationTargetTop !== null) {
      this.pausedAnchors = [];
    } else if (!this.interactionAnchor) {
      this.pausedAnchors = this.mode === 'paused' ? this.captureVisibleAnchorsNow(host) : [];
    }
  }

  afterRender(revision: number, historyHandoffKey?: string, smoothGrowth = false): void {
    const host = this.host;
    if (!host) return;
    const followCommitOwnsScroll = this.followCommitOwnsScroll;
    this.followCommitOwnsScroll = false;
    if (this.isDraggingScrollbar) {
      this.observeContent();
      this.updateScrollAvailability();
      return;
    }
    const changed = revision !== this.previousRevision;
    this.previousRevision = revision;
    if (this.mode === 'follow') {
      // A synchronous layout change can clamp the position and then grow
      // again before its native scroll event reaches us.
      if (followCommitOwnsScroll) this.lastScrollTop = host.scrollTop;
      let anchor = this.followAnswerAnchor;
      this.followAnswerAnchor = undefined;
      if (anchor && !this.canRestoreAnchor(anchor.element)) {
        anchor = anchor.replacement
          ? this.rebindReadingAnchor(
              anchor, this.readingAnchorElements(anchor.replacement.key), historyHandoffKey,
            )
          : undefined;
      }
      if (anchor) {
        const delta = anchor.element.getBoundingClientRect().top - host.getBoundingClientRect().top - anchor.offset;
        // Keep the visible answer steady across an exact history handoff.
        // Reflow of the still-live answer must not rewind tail following.
        if (delta > 0.5 || (delta < -0.5 && anchor.element.dataset.historyKey)) {
          this.setScrollTop(Math.max(0, host.scrollTop + delta), true);
        }
      }
      this.followBottom(smoothGrowth);
      if (this.followMotion && anchor?.element.dataset.historyKey) {
        this.followMotion.historyAnswer = anchor.element;
      }
      this.observeContent();
      return;
    }
    const navigating = this.navigationTargetTop !== null;
    if (!navigating) {
      const survivingAnchor = this.takeReadingAnchor(historyHandoffKey);
      if (survivingAnchor) {
        const nextOffset =
          survivingAnchor.element.getBoundingClientRect().top - host.getBoundingClientRect().top;
        this.setScrollTop(
          Math.max(0, host.scrollTop + (nextOffset - survivingAnchor.offset)),
          true,
        );
      }
    }
    this.interactionAnchor = null;
    if (changed) {
      this.unseenRevisions += 1;
      this.onStateChange();
    }
    this.pausedAnchors = navigating ? [] : this.captureVisibleAnchorsNow(host);
    this.observeContent();
    this.updateScrollAvailability();
  }

  jumpToLatest(): void {
    this.cancelFollowMotion();
    this.mode = 'follow';
    this.retainedHistoryAnswer = null;
    this.unseenRevisions = 0;
    this.cancelOlderHistoryWait();
    this.interactionAnchor = null;
    this.historyTouchY = null;
    this.cancelScrollbarInteraction();
    this.finishNavigation();
    if (this.host) this.setScrollTop(scrollBottom(this.host));
    this.onStateChange();
  }

  navigateTo(top: number, behavior: ScrollBehavior): void {
    this.performNavigation(top, () => this.host?.scrollTo({ top: Math.max(0, top), behavior }));
  }

  navigateToElement(element: HTMLElement, behavior: ScrollBehavior): void {
    const host = this.host;
    if (!host || !element.isConnected) return;
    const nested = this.hasNestedScrollContainer(element);
    const rect = element.getBoundingClientRect();
    const top =
      host.scrollTop +
      rect.top -
      host.getBoundingClientRect().top -
      host.clientTop -
      (host.clientHeight - rect.height) / 2;
    this.performNavigation(top, () =>
      element.scrollIntoView({
        behavior: nested ? 'instant' : behavior,
        block: 'center',
        inline: 'nearest',
      }),
    );
    if (nested) {
      // Native navigation may only move an inner container and emit no host
      // scrollend. Settle all nested offsets together, using the real host top.
      this.finishNavigation();
      this.lastScrollTop = host.scrollTop;
      this.updateScrollAvailability();
    }
  }

  private hasNestedScrollContainer(element: HTMLElement): boolean {
    const overflow = ['auto', 'scroll', 'overlay', 'hidden'];
    for (
      let parent = element.parentElement;
      parent && parent !== this.host;
      parent = parent.parentElement
    ) {
      const style = parent.ownerDocument.defaultView?.getComputedStyle(parent);
      if (
        style &&
        ((parent.scrollHeight > parent.clientHeight && overflow.includes(style.overflowY)) ||
          (parent.scrollWidth > parent.clientWidth && overflow.includes(style.overflowX)))
      ) {
        return true;
      }
    }
    return false;
  }

  private performNavigation(top: number, scroll: () => void): void {
    const host = this.host;
    if (!host) return;
    this.cancelFollowMotion();
    this.cancelScrollbarInteraction();
    this.anchorScrollRemainder = 0;
    const modeChanged = this.mode !== 'paused';
    this.mode = 'paused';
    this.retainedHistoryAnswer = null;
    this.interactionAnchor = null;
    this.pausedAnchors = [];
    this.navigationTargetTop = Math.max(0, top);
    scroll();
    if (this.isNavigationAtTarget(host)) {
      this.finishNavigation();
      this.lastScrollTop = host.scrollTop;
    }
    if (modeChanged) this.onStateChange();
  }

  preserveAnchorForInteraction(element: HTMLElement): void {
    if (!this.host || !element.isConnected) return;
    this.cancelFollowMotion();
    this.cancelScrollbarInteraction();
    this.anchorScrollRemainder = 0;
    this.retainedHistoryAnswer = null;
    this.finishNavigation();
    const modeChanged = this.mode !== 'paused';
    this.mode = 'paused';
    this.lastScrollTop = this.host.scrollTop;
    this.interactionAnchor = {
      element,
      offset: element.getBoundingClientRect().top - this.host.getBoundingClientRect().top,
    };
    this.pausedAnchors = this.captureVisibleAnchorsNow(this.host);
    if (modeChanged) this.onStateChange();
  }

  reset(): void {
    this.cancelFollowMotion();
    this.followCommitOwnsScroll = false;
    this.anchorScrollRemainder = 0;
    this.mode = 'follow';
    this.retainedHistoryAnswer = null;
    this.unseenRevisions = 0;
    this.previousRevision = -1;
    this.cancelOlderHistoryWait();
    this.cancelScheduledAnchorCapture();
    this.interactionAnchor = null;
    this.historyTouchY = null;
    this.cancelScrollbarInteraction();
    this.finishNavigation();
    this.pausedAnchors = [];
    if (this.host) this.lastScrollTop = this.host.scrollTop;
    this.onStateChange();
  }

  disconnect(): void {
    this.cancelFollowMotion();
    this.followCommitOwnsScroll = false;
    this.anchorScrollRemainder = 0;
    this.retainedHistoryAnswer = null;
    this.host?.removeEventListener('scroll', this.handleScroll);
    this.host?.removeEventListener('scrollend', this.handleScrollEnd);
    this.host?.removeEventListener('wheel', this.handleHistoryIntent);
    this.host?.removeEventListener('keydown', this.handleHistoryIntent);
    this.host?.removeEventListener('touchstart', this.handleHistoryIntent);
    this.host?.removeEventListener('touchmove', this.handleHistoryIntent);
    this.host?.removeEventListener('touchend', this.handleHistoryIntent);
    this.host?.removeEventListener('touchcancel', this.handleHistoryIntent);
    this.host?.removeEventListener('pointerdown', this.handleScrollbarPointerDown);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.observedContent = null;
    this.cancelScheduledAnchorCapture();
    this.host = null;
    this.hasContentBelow = false;
    this.cancelOlderHistoryWait();
    this.interactionAnchor = null;
    this.navigationTargetTop = null;
    this.historyTouchY = null;
    this.clearScrollbarPointer();
  }

  private readonly handleScrollbarPointerDown = (event: PointerEvent): void => {
    const host = this.host;
    if (
      !host ||
      event.defaultPrevented ||
      event.button !== 0 ||
      (event.composedPath()[0] ?? event.target) !== host ||
      host.scrollHeight <= host.clientHeight ||
      host.offsetWidth <= host.clientWidth
    )
      return;
    const rect = host.getBoundingClientRect();
    const contentLeft = rect.left + host.clientLeft;
    if (
      event.clientY < rect.top ||
      event.clientY > rect.bottom ||
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      (event.clientX >= contentLeft && event.clientX < contentLeft + host.clientWidth)
    )
      return;
    // Take ownership before the first native scroll event: a stream commit can
    // otherwise move the thumb while the user is still pressing it.
    this.cancelFollowMotion();
    this.clearScrollbarPointer();
    this.scrollbarPointerId = event.pointerId;
    this.scrollbarDirection = 0;
    this.scrollbarOwnerDocument = host.ownerDocument;
    this.scrollbarOwnerDocument.addEventListener('pointerup', this.handleScrollbarPointerEnd, true);
    this.scrollbarOwnerDocument.addEventListener(
      'pointercancel',
      this.handleScrollbarPointerEnd,
      true,
    );
    this.scrollbarOwnerDocument.defaultView?.addEventListener('blur', this.handleScrollbarBlur);
    if (this.navigationTargetTop !== null) {
      host.scrollTo({ top: host.scrollTop, behavior: 'instant' });
      this.finishNavigation();
    }
    this.anchorScrollRemainder = 0;
    this.interactionAnchor = null;
    this.retainedHistoryAnswer = null;
    const modeChanged = this.mode !== 'paused';
    this.mode = 'paused';
    this.pausedAnchors = this.captureVisibleAnchorsNow(host);
    if (modeChanged) this.onStateChange();
    this.onScrollbarInteractionChange?.(true);
  };

  private readonly handleScrollbarPointerEnd = (event: PointerEvent): void => {
    const host = this.host;
    if (!host || this.scrollbarPointerId === null || event.pointerId !== this.scrollbarPointerId)
      return;
    const direction = this.scrollbarDirection;
    this.clearScrollbarPointer();
    this.pausedAnchors = this.captureVisibleAnchorsNow(host);
    this.lastScrollTop = host.scrollTop;
    const threshold = Math.max(
      ChatScrollController.MIN_HISTORY_SHIFT_THRESHOLD_PX,
      host.clientHeight * ChatScrollController.HISTORY_SHIFT_THRESHOLD_VIEWPORTS,
    );
    if (event.type === 'pointerup' && direction < 0 && host.scrollTop <= threshold) {
      this.requestOlderHistory();
    }
    if (event.type === 'pointerup' &&
        scrollBottom(host) - host.scrollTop <= ChatScrollController.BOTTOM_TOLERANCE_PX) {
      this.mode = 'follow';
      this.unseenRevisions = 0;
      this.onStateChange();
    }
    this.onScrollbarInteractionChange?.(false);
  };

  private clearScrollbarPointer(): void {
    this.scrollbarOwnerDocument?.removeEventListener(
      'pointerup',
      this.handleScrollbarPointerEnd,
      true,
    );
    this.scrollbarOwnerDocument?.defaultView?.removeEventListener('blur', this.handleScrollbarBlur);
    this.scrollbarOwnerDocument?.removeEventListener(
      'pointercancel',
      this.handleScrollbarPointerEnd,
      true,
    );
    this.scrollbarPointerId = null;
    this.scrollbarOwnerDocument = null;
    this.scrollbarDirection = 0;
  }

  private cancelScrollbarInteraction(): void {
    const active = this.isDraggingScrollbar;
    this.clearScrollbarPointer();
    if (active) this.onScrollbarInteractionChange?.(false);
  }

  private readonly handleScrollbarBlur = (): void => {
    if (!this.host || !this.isDraggingScrollbar) return;
    this.pausedAnchors = this.captureVisibleAnchorsNow(this.host);
    this.lastScrollTop = this.host.scrollTop;
    this.cancelScrollbarInteraction();
  };

  private readonly handleHistoryIntent = (event: Event): void => {
    const host = this.host;
    if (!host || event.defaultPrevented) return;

    let upward = false;
    let scrollIntent = false;
    if (event.type === 'wheel') {
      if ((event as WheelEvent).ctrlKey) return;
      upward = (event as WheelEvent).deltaY < 0;
      scrollIntent = (event as WheelEvent).deltaY !== 0;
    } else if (event.type === 'keydown') {
      // Keyboard events crossing the chat shadow root are retargeted to the
      // host; inspect their original target before treating editing as scrolling.
      const target = event.composedPath()[0] ?? event.target;
      const editing =
        typeof HTMLElement !== 'undefined' &&
        isDomHTMLElement(target) &&
        (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      if (
        editing ||
        (event as KeyboardEvent).ctrlKey ||
        (event as KeyboardEvent).metaKey ||
        (event as KeyboardEvent).altKey
      )
        return;
      const key = event as KeyboardEvent;
      const spaceScroll = target === host && key.key === ' ';
      upward = ['ArrowUp', 'PageUp', 'Home'].includes(key.key) || (spaceScroll && key.shiftKey);
      scrollIntent = upward || spaceScroll || ['ArrowDown', 'PageDown', 'End'].includes(key.key);
    } else if (event.type.startsWith('touch')) {
      const touches = (event as TouchEvent).touches;
      const touchY = touches.length === 1 ? touches[0].clientY : null;
      if (event.type === 'touchstart' || this.historyTouchY === null) {
        this.historyTouchY = touchY;
        return;
      }
      if (touchY === null || event.type === 'touchend' || event.type === 'touchcancel') {
        this.historyTouchY = null;
        return;
      }
      const movement = touchY - this.historyTouchY;
      if (Math.abs(movement) < 8) return;
      this.historyTouchY = touchY;
      upward = movement > 0;
      scrollIntent = true;
    }
    if (scrollIntent && this.nestedElementConsumesScroll(event, upward)) return;
    const motionBeforeInput = this.followMotion;
    if (scrollIntent && !upward) {
      this.reconcileScrollPosition(host);
      if (this.host !== host) return;
      // Measure the limit for this input after acknowledging earlier movement.
      this.lastScrollBottom = scrollBottom(host);
    }
    const hadRetainedAnswer = this.retainedHistoryAnswer !== null;
    if (scrollIntent) this.retainedHistoryAnswer = null;
    const interruptsFollow = scrollIntent && motionBeforeInput !== null && this.followMotion === motionBeforeInput &&
      (upward || this.lastScrollBottom - host.scrollTop >
        ChatScrollController.FOLLOW_SETTLE_DISTANCE_PX);
    if (interruptsFollow) this.cancelFollowMotion();
    if (scrollIntent && this.navigationTargetTop !== null) {
      // User input owns scrolling from this point, including interrupted smooth navigation.
      host.scrollTo({ top: host.scrollTop, behavior: 'instant' });
      this.finishNavigation();
    }
    if (upward || interruptsFollow) {
      this.anchorScrollRemainder = 0;
      const modeChanged = this.mode !== 'paused';
      this.mode = 'paused';
      this.interactionAnchor = null;
      this.lastScrollTop = host.scrollTop;
      this.pausedAnchors = this.captureVisibleAnchorsNow(host);
      if (modeChanged) this.onStateChange();
      const threshold = Math.max(
        ChatScrollController.MIN_HISTORY_SHIFT_THRESHOLD_PX,
        host.clientHeight * ChatScrollController.HISTORY_SHIFT_THRESHOLD_VIEWPORTS,
      );
      if (upward && host.scrollTop <= threshold && !this.isDraggingScrollbar) {
        this.requestOlderHistory();
      }
    } else if (scrollIntent && hadRetainedAnswer) {
      this.pausedAnchors = this.captureVisibleAnchorsNow(host);
    }
  };

  private nestedElementConsumesScroll(event: Event, upward: boolean): boolean {
    for (const target of event.composedPath()) {
      if (target === this.host) break;
      if (!isDomHTMLElement(target)) continue;
      const style = target.ownerDocument.defaultView?.getComputedStyle(target);
      if (!style || !['auto', 'scroll', 'overlay'].includes(style.overflowY)) continue;
      const available = upward
        ? target.scrollTop > 0
        : target.scrollTop + target.clientHeight < target.scrollHeight;
      // Native scrolling does not preventDefault. Only take over once scrolling
      // can chain from the inner container to the transcript.
      if (available || ['contain', 'none'].includes(style.overscrollBehaviorY)) return true;
    }
    return false;
  }

  private readonly handleScroll = (): void => {
    const host = this.host;
    if (!host) return;
    const previousBottom = this.lastScrollBottom;
    this.updateScrollAvailability();
    if (this.navigationTargetTop !== null) {
      if (!this.isNavigationAtTarget(host)) {
        this.lastScrollTop = host.scrollTop;
        return;
      }
      this.finishNavigation();
      this.lastScrollTop = host.scrollTop;
      return;
    }
    const scrollTop = host.scrollTop;
    // Native scroll events arrive after the write, beyond its microtask. A
    // notification for an already-recorded position must not change user intent.
    if (scrollTop === this.lastScrollTop) return;
    const maxScrollTop = this.lastScrollBottom;
    // Layout can clamp before ResizeObserver runs, possibly coalescing with
    // real user input. Only the movement beyond that clamp changes the anchor.
    const previousPosition = this.lastScrollTop;
    const scrollDelta = scrollTop - Math.min(previousPosition, maxScrollTop);
    this.lastScrollTop = scrollTop;
    if (scrollDelta === 0) return;
    this.cancelFollowMotion();
    this.anchorScrollRemainder = 0;
    const hadRetainedAnswer = this.retainedHistoryAnswer !== null;
    this.retainedHistoryAnswer = null;
    if (this.isDraggingScrollbar) {
      this.scrollbarDirection = Math.sign(scrollDelta);
      return;
    }
    // The next frame refreshes the visible rows. Until then, keep the old
    // anchors relative to the user's new position so resize cannot undo it.
    this.pausedAnchors = hadRetainedAnswer ? this.captureVisibleAnchorsNow(host) : this.pausedAnchors.map(anchor => ({
      ...anchor,
      offset: anchor.offset - scrollDelta,
      replacement: anchor.replacement && { ...anchor.replacement, offset: anchor.replacement.offset - scrollDelta },
    }));
    if (this.interactionAnchor) {
      this.interactionAnchor = {
        ...this.interactionAnchor,
        offset: this.interactionAnchor.offset - scrollDelta,
      };
    }
    const tolerance = ChatScrollController.BOTTOM_TOLERANCE_PX;
    const distance = maxScrollTop - scrollTop;
    // Content may grow after the wheel reaches the bottom but before its
    // native scroll event. Accept the observed landing at that previous limit.
    const reachedPreviousBottom = distance > tolerance && previousBottom - previousPosition > tolerance &&
      Math.abs(scrollTop - previousBottom) <= tolerance;
    const nextMode: ChatScrollMode =
      scrollDelta > 0 && (distance <= tolerance || reachedPreviousBottom) ? 'follow' : 'paused';
    if (nextMode !== this.mode) {
      this.mode = nextMode;
      if (nextMode === 'follow') {
        this.unseenRevisions = 0;
        this.cancelScheduledAnchorCapture();
      }
      this.onStateChange();
    }
    if (nextMode === 'follow' && reachedPreviousBottom) this.followBottom(true);
    if (this.mode === 'paused') this.scheduleVisibleAnchorCapture(host);
    if (scrollDelta < 0 && host.scrollTop <= Math.max(
      ChatScrollController.MIN_HISTORY_SHIFT_THRESHOLD_PX,
      host.clientHeight * ChatScrollController.HISTORY_SHIFT_THRESHOLD_VIEWPORTS,
    )) {
      this.requestOlderHistory();
    }
  };

  private readonly handleScrollEnd = (): void => {
    if (this.navigationTargetTop === null) return;
    this.finishNavigation();
    if (this.host) this.lastScrollTop = this.host.scrollTop;
  };

  private handleResize(): void {
    const host = this.host;
    if (!host) return;
    if (this.navigationTargetTop !== null || this.isDraggingScrollbar) {
      this.updateScrollAvailability();
      return;
    }
    // Native scrolling can move the viewport before its event is delivered.
    // Anchor restoration must use that position before making another write.
    this.reconcileScrollPosition(host);
    if (this.host !== host) return;
    if (this.mode === 'follow') {
      this.updateScrollAvailability();
      this.followBottom();
      return;
    }
    const survivingAnchor = this.takeReadingAnchor();
    if (survivingAnchor) {
      const delta =
        survivingAnchor.element.getBoundingClientRect().top -
        host.getBoundingClientRect().top -
        survivingAnchor.offset;
      if (Math.abs(delta) > 0.5) this.setScrollTop(Math.max(0, host.scrollTop + delta), true);
    }
    this.pausedAnchors = this.captureVisibleAnchorsNow(host);
    this.updateScrollAvailability();
  }

  private takeReadingAnchor(historyHandoffKey?: string): ReadingAnchor | undefined {
    const interaction = this.interactionAnchor;
    this.interactionAnchor = null;
    if (interaction && this.canRestoreAnchor(interaction.element)) return interaction;
    let replacements: Map<string, HTMLElement | null> | undefined;
    for (const anchor of this.pausedAnchors) {
      if (this.canRestoreAnchor(anchor.element)) return anchor;
      if (!anchor.replacement) continue;
      replacements ??= this.readingAnchorElements();
      const rebound = this.rebindReadingAnchor(anchor, replacements, historyHandoffKey);
      if (rebound) {
        if ((anchor.element.dataset.groupKey && historyHandoffKey &&
          historyHandoffKey === rebound.element.dataset.historyKey) ||
          anchor.element === this.retainedHistoryAnswer) {
          this.retainedHistoryAnswer = rebound.element;
        }
        return rebound;
      }
    }
    return undefined;
  }

  private rebindReadingAnchor(
    anchor: ReadingAnchor,
    replacements: Map<string, HTMLElement | null>,
    historyHandoffKey?: string,
  ): ReadingAnchor | undefined {
    if (!anchor.replacement) return;
    const element = replacements.get(anchor.replacement.key);
    const groupKey = anchor.element.dataset.groupKey;
    const historyKey = groupKey ? historyHandoffKey : anchor.element.dataset.historyKey;
    if (element && ((groupKey && element.dataset.groupKey === groupKey) ||
      (historyKey && element.dataset.historyKey === historyKey))) {
      return { element, offset: anchor.replacement.offset };
    }
  }

  private readingAnchorElements(anchorKey?: string): Map<string, HTMLElement | null> {
    const anchors = new Map<string, HTMLElement | null>();
    const css = this.host?.ownerDocument.defaultView?.CSS;
    const selector = anchorKey && css?.escape
      ? `[data-reading-anchor="${css.escape(anchorKey)}"]` : '[data-reading-anchor]';
    const elements = this.host?.shadowRoot?.querySelectorAll<HTMLElement>(selector);
    for (const element of elements ?? []) {
      const key = element.dataset.readingAnchor;
      if (key && (anchorKey === undefined || key === anchorKey) && this.canRestoreAnchor(element))
        anchors.set(key, anchors.has(key) ? null : element);
    }
    return anchors;
  }

  private canRestoreAnchor(element: HTMLElement): boolean {
    if (!element.isConnected) return false;
    for (let details = element.closest?.('details:not([open])'); details;
      details = details.parentElement?.closest('details:not([open])') ?? null) {
      if (!details.querySelector(':scope > summary')?.contains(element)) return false;
    }
    return true;
  }

  private finishNavigation(): void {
    if (this.navigationTargetTop === null) return;
    this.navigationTargetTop = null;
    this.pausedAnchors = this.host ? this.captureVisibleAnchorsNow(this.host) : [];
  }

  private isNavigationAtTarget(host: HTMLElement): boolean {
    if (this.navigationTargetTop === null) return false;
    return Math.abs(host.scrollTop - Math.min(this.navigationTargetTop, scrollBottom(host))) <= 0.5;
  }

  private observeContent(): void {
    const content = this.host?.shadowRoot?.querySelector('.chat-container') ?? null;
    if (!this.resizeObserver || content === this.observedContent) return;
    if (this.observedContent) this.resizeObserver.unobserve(this.observedContent);
    if (content) this.resizeObserver.observe(content);
    this.observedContent = content;
  }

  private reconcileScrollPosition(host: HTMLElement): void {
    // User input can move the native scroll position before its event is
    // delivered. Let that movement take ownership before another write.
    if (host.scrollTop !== this.lastScrollTop) this.handleScroll();
  }

  cancelFollowMotion(): void {
    const motion = this.followMotion;
    this.followMotion = null;
    this.followAnswerAnchor = undefined;
    if (motion) motion.window.cancelAnimationFrame(motion.frameId);
  }

  private captureFollowingAnswer(host: HTMLElement): ReadingAnchor | undefined {
    const viewportTop = host.getBoundingClientRect().top;
    const viewportBottom = viewportTop + host.clientHeight;
    const capture = (answer: HTMLElement): ReadingAnchor | undefined => {
      const rect = answer.getBoundingClientRect();
      if (rect.bottom <= viewportTop || rect.top >= viewportBottom) return;
      const offset = rect.top - viewportTop;
      const key = answer.dataset.readingAnchor;
      const replacement = key && this.readingAnchorElements(key).get(key) === answer
        ? { key, offset } : undefined;
      return { element: answer, offset, replacement };
    };
    const motion = this.followMotion;
    const historyAnswer = motion?.historyAnswer;
    if (historyAnswer) {
      const captured = this.canRestoreAnchor(historyAnswer) ? capture(historyAnswer) : undefined;
      if (captured) return captured;
      motion.historyAnswer = undefined;
    }
    const answers = host.shadowRoot?.querySelectorAll<HTMLElement>(
      '.chat-container > .chat-group--assistant.chat-group--content[data-group-key]',
    );
    if (!answers?.length) return;
    for (let index = answers.length - 1; index >= 0; index -= 1) {
      const captured = capture(answers[index]);
      if (captured) return captured;
    }
  }

  private followBottom(smoothGrowth = false): void {
    const host = this.host;
    if (!host) return;
    this.reconcileScrollPosition(host);
    if (this.host !== host || this.mode !== 'follow') return;
    const ownerWindow = host.ownerDocument.defaultView;
    const bottom = scrollBottom(host);
    const distance = bottom - host.scrollTop;
    if (this.followMotion) {
      if (distance <= ChatScrollController.FOLLOW_SETTLE_DISTANCE_PX) {
        this.cancelFollowMotion();
        this.setScrollTop(bottom);
      }
      return;
    }
    if (distance >= 0 && distance <= ChatScrollController.BOTTOM_TOLERANCE_PX) {
      this.updateScrollAvailability(bottom);
      return;
    }
    if (!smoothGrowth || distance < ChatScrollController.SMOOTH_FOLLOW_THRESHOLD_PX ||
        !ownerWindow?.requestAnimationFrame) {
      this.setScrollTop(bottom);
      return;
    }
    const motion: FollowMotion = { window: ownerWindow, frameId: 0 };
    this.followMotion = motion;
    let previousTime = ownerWindow.performance.now();
    let motionTime = 0;
    const step = (time: number) => {
      if (this.followMotion !== motion) return;
      this.reconcileScrollPosition(host);
      if (this.followMotion !== motion) return;
      const bottom = scrollBottom(host);
      const position = host.scrollTop;
      const remaining = bottom - position;
      if (remaining <= ChatScrollController.FOLLOW_SETTLE_DISTANCE_PX) {
        this.cancelFollowMotion();
        this.setScrollTop(bottom);
        return;
      }
      // Read the live bottom on every frame so later text, the footer and
      // process folding share a single follow motion. Limit frame catch-up
      // after a stalled render to keep it from looking like an instant jump.
      const elapsed = Math.max(0, Math.min(32, time - previousTime));
      previousTime = time;
      motionTime += elapsed;
      const ramp = Math.min(1, motionTime / ChatScrollController.SMOOTH_FOLLOW_RAMP_MS);
      const fraction =
        1 - Math.exp((-elapsed * ramp ** 2) / ChatScrollController.SMOOTH_FOLLOW_TIME_CONSTANT_MS);
      // A new burst can change the destination by many screens. Bound the
      // actual travel per frame as well as its time-based speed.
      const frameShare = Math.min(1, elapsed / ChatScrollController.FRAME_AT_60_HZ_MS);
      const maxStep = (host.clientHeight / 2) * frameShare * (0.25 + 0.75 * ramp);
      this.setScrollTop(position + Math.max(1, Math.min(maxStep, remaining * fraction)));
      if (this.followMotion === motion) motion.frameId = ownerWindow.requestAnimationFrame(step);
    };
    motion.frameId = ownerWindow.requestAnimationFrame(step);
  }

  private setScrollTop(value: number, preserveFraction = false): void {
    const host = this.host;
    if (!host) return;
    const target = value + (preserveFraction ? this.anchorScrollRemainder : 0);
    // Even writing the current position cancels Chromium's native thumb drag.
    if (host.scrollTop !== target) host.scrollTop = target;
    // Chromium can round scroll offsets while message heights remain fractional.
    // Carry that rounding across batches instead of drifting a little every frame.
    this.anchorScrollRemainder = preserveFraction
      ? Math.max(0, Math.min(host.scrollHeight - host.clientHeight, target)) - host.scrollTop
      : 0;
    this.lastScrollTop = host.scrollTop;
    this.updateScrollAvailability();
  }

  private scheduleVisibleAnchorCapture(host: HTMLElement): void {
    if (this.anchorCaptureFrame !== null) return;
    const animationWindow = host.ownerDocument?.defaultView ?? null;
    if (!animationWindow) {
      this.pausedAnchors = this.captureVisibleAnchors(host);
      return;
    }
    this.anchorCaptureWindow = animationWindow;
    this.anchorCaptureFrame = animationWindow.requestAnimationFrame(() => {
      this.anchorCaptureFrame = null;
      this.anchorCaptureWindow = null;
      if (this.host === host && this.mode === 'paused') {
        this.pausedAnchors = this.captureVisibleAnchors(host);
      }
    });
  }

  private requestOlderHistory(): void {
    const request = this.onNearTop;
    if (!request || this.pendingOlderHistoryRequest) return;
    const token = {};
    this.pendingOlderHistoryRequest = token;
    try {
      const result = request();
      void Promise.resolve(result).then(
        () => this.releaseOlderHistoryRequest(token),
        () => this.releaseOlderHistoryRequest(token),
      );
    } catch (error) {
      this.releaseOlderHistoryRequest(token);
      throw error;
    }
  }

  private releaseOlderHistoryRequest(token: object): void {
    if (this.pendingOlderHistoryRequest === token) this.pendingOlderHistoryRequest = null;
  }

  cancelOlderHistoryWait(): void {
    this.pendingOlderHistoryRequest = null;
  }

  private captureVisibleAnchorsNow(
    host: HTMLElement,
  ): ReadingAnchor[] {
    this.cancelScheduledAnchorCapture();
    return this.captureVisibleAnchors(host);
  }

  private cancelScheduledAnchorCapture(): void {
    if (this.anchorCaptureFrame !== null && this.anchorCaptureWindow) {
      this.anchorCaptureWindow.cancelAnimationFrame(this.anchorCaptureFrame);
    }
    this.anchorCaptureFrame = null;
    this.anchorCaptureWindow = null;
  }

  private captureVisibleAnchors(host: HTMLElement): ReadingAnchor[] {
    const root = host.shadowRoot;
    if (!root) return [];
    const viewportTop = host.getBoundingClientRect().top;
    const rows = [...root.querySelectorAll<HTMLElement>(
      '.chat-container .history-viewport-row, .chat-container > [data-history-key], .chat-container > [data-process-id], .chat-container > .timeline-content, .chat-container > .chat-group',
    )];
    const virtualRows = rows.filter(element =>
      element.matches?.('.history-viewport-row') && !element.closest('details:not([open])'),
    );
    // An expanded process can span many viewports. Anchor its actual visible
    // child rather than the outer disclosure's distant top edge.
    const parentRows = new Set<Element>();
    for (const element of virtualRows) {
      const parent = element.parentElement?.closest('.history-viewport-row');
      if (parent) parentRows.add(parent);
    }
    const visibleRows = new Set(virtualRows);
    const candidates = rows.filter(element => element.matches?.('.history-viewport-row')
      ? visibleRows.has(element) && !parentRows.has(element)
      : !element.closest?.('.history-viewport-row'));
    let low = 0;
    let high = candidates.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (candidates[middle].getBoundingClientRect().bottom > viewportTop) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }
    const viewportBottom = viewportTop + host.clientHeight;
    let replacementElements: Map<string, HTMLElement | null> | undefined;
    const visibleAnchor = (element: HTMLElement): ReadingAnchor[] => {
      const rect = element.getBoundingClientRect();
      // A newly mounted row may be shorter than its temporary drag height.
      // Its empty trailing space isn't a reading position to restore.
      const content = element.matches?.('.history-viewport-row') && element.style?.height
        ? element.firstElementChild?.getBoundingClientRect()
        : undefined;
      if (rect.top >= viewportBottom || Math.min(rect.bottom, content?.bottom ?? rect.bottom) <= viewportTop) {
        return [];
      }
      const marked = element.matches?.('[data-reading-anchor]') ? element : element.firstElementChild;
      if (isDomHTMLElement(marked) && marked.dataset.readingAnchor) {
        const key = marked.dataset.readingAnchor;
        replacementElements ??= this.readingAnchorElements();
        if (replacementElements.get(key) === marked) {
          const offset = (marked === element ? rect : marked.getBoundingClientRect()).top - viewportTop;
          return [{ element: marked, offset, replacement: { key, offset } }];
        }
      }
      return [{ element, offset: rect.top - viewportTop }];
    };
    const anchors = candidates.slice(low, low + 4).flatMap(visibleAnchor);
    if (this.retainedHistoryAnswer) {
      const retained = this.canRestoreAnchor(this.retainedHistoryAnswer)
        ? visibleAnchor(this.retainedHistoryAnswer)[0] : undefined;
      if (retained) return [retained, ...anchors.filter(anchor => anchor.element !== retained.element).slice(0, 3)];
      this.retainedHistoryAnswer = null;
    }
    if (anchors.length) return anchors;
    // If the details heading is on screen but its nested window starts
    // below the viewport, keep the heading as the local reading position.
    for (const parent of parentRows) {
      const summary = parent.querySelector<HTMLElement>(
        ':scope > .completed-process > summary, :scope > .chat-group--timeline > .chat-group__content > .process-summary-group > summary',
      );
      if (!summary) continue;
      const visibleSummary = visibleAnchor(summary);
      if (visibleSummary.length) return visibleSummary;
    }
    return [];
  }
}
