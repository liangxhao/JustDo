import { isDomHTMLElement } from '@/shared/dom/ownerDocument';

const ACTIVE_CHAT_ROW = '.chat-container > :is(.chat-group, .timeline-content)';

function isCssAnimation(animation: Animation): animation is CSSAnimation {
  return 'animationName' in animation;
}

/** Lit can reinsert a keyed row when a durable guide changes its position. */
export function captureSteeringRowMotion(root: ShadowRoot): (() => void) | undefined {
  const active = root.activeElement;
  const focus = isDomHTMLElement(active) && active.closest(ACTIVE_CHAT_ROW) ? active : null;
  const samples = [...root.querySelectorAll(ACTIVE_CHAT_ROW)].flatMap(row =>
    (row.getAnimations?.({ subtree: true }) ?? []).flatMap(animation => {
      if (!isCssAnimation(animation) || animation.currentTime === null) return [];
      const target = (animation.effect as KeyframeEffect | null)?.target;
      return target ? [{ target, animation, time: animation.currentTime, paused: animation.playState === 'paused' }] : [];
    }),
  );
  if (!focus && !samples.length) return;

  return () => {
    for (const { target, animation, time, paused } of samples) {
      if (!target.isConnected) continue;
      const current = target.getAnimations();
      if (current.includes(animation)) continue;
      const replacement = current.find(candidate =>
        isCssAnimation(candidate) && candidate.animationName === animation.animationName,
      );
      if (replacement) {
        if (paused) replacement.pause();
        replacement.currentTime = time;
      }
    }
    const document = root.ownerDocument;
    if (focus?.isConnected && !root.activeElement &&
        (document.activeElement === document.body || document.activeElement === root.host)) {
      focus.focus({ preventScroll: true });
    }
  };
}
