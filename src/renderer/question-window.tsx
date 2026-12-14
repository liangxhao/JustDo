import { type PointerEvent, type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const dragMargin = 8;
const interactive = 'a[href], button, input, label, select, textarea, [contenteditable], [role=button], [tabindex]:not([tabindex="-1"])';

interface Offset { x: number; y: number }
interface Drag {
  pointerId: number;
  start: Offset;
  origin: Offset;
  min: Offset;
  max: Offset;
}

function clamp(value: number, min: number, max: number) {
  return min <= max ? Math.min(max, Math.max(min, value)) : (min + max) / 2;
}

function panelRange({ left, right, top, bottom }: DOMRect) {
  return {
    min: { x: dragMargin - left, y: dragMargin - top },
    max: { x: window.innerWidth - dragMargin - right, y: window.innerHeight - dragMargin - bottom },
  };
}

function reportBounds(node: HTMLElement) {
  const { x, y, width, height } = node.getBoundingClientRect();
  const bounds = `${x},${y},${width},${height}`;
  if (node.dataset.questionWindowBounds !== bounds) node.dataset.questionWindowBounds = bounds;
}

export function QuestionWindow({ visible, multiple, children }: { visible: boolean; multiple: boolean; children: ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<Drag>();
  const [offset, setOffset] = useState<Offset>({ x: 0, y: 0 });

  const endDrag = useCallback((pointerId?: number) => {
    const current = drag.current;
    if (!current || (pointerId !== undefined && current.pointerId !== pointerId)) return;
    drag.current = undefined;
    if (panel.current?.hasPointerCapture(current.pointerId)) panel.current.releasePointerCapture(current.pointerId);
  }, []);

  useLayoutEffect(() => {
    const node = panel.current;
    if (visible && node) reportBounds(node);
  }, [visible, offset]);

  useLayoutEffect(() => {
    const node = panel.current;
    if (!visible || !node) return;
    const size = new ResizeObserver(() => {
      endDrag();
      const { min, max } = panelRange(node.getBoundingClientRect());
      const x = clamp(0, min.x, max.x);
      const y = clamp(0, min.y, max.y);
      if (x || y) setOffset(current => ({ x: current.x + x, y: current.y + y }));
      reportBounds(node);
    });
    const recenter = () => { endDrag(); setOffset({ x: 0, y: 0 }); };
    size.observe(node);
    window.addEventListener('resize', recenter);
    return () => {
      size.disconnect();
      window.removeEventListener('resize', recenter);
      endDrag();
    };
  }, [visible, endDrag]);

  function start(event: PointerEvent<HTMLElement>) {
    const { target, currentTarget: node } = event;
    if (!event.isPrimary || event.button !== 0 || drag.current || !(target instanceof Element) ||
      !target.closest('[data-question-drag-handle]') || target.closest(interactive)) return;
    const { min, max } = panelRange(node.getBoundingClientRect());
    event.preventDefault();
    node.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, origin: offset, min, max };
  }

  function move(event: PointerEvent<HTMLElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const { min, max, origin, start } = current;
    setOffset({
      x: origin.x + clamp(event.clientX - start.x, min.x, max.x),
      y: origin.y + clamp(event.clientY - start.y, min.y, max.y),
    });
  }

  return createPortal(<div className="question-window" hidden={!visible}>
    <aside ref={panel} className="question-window-panel" data-multiple={multiple} data-question-window={visible || undefined}
      style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }}
      onPointerDown={start} onPointerMove={move} onPointerUp={event => endDrag(event.pointerId)}
      onPointerCancel={event => endDrag(event.pointerId)} onLostPointerCapture={event => endDrag(event.pointerId)}>
      {children}
    </aside>
  </div>, document.body);
}
