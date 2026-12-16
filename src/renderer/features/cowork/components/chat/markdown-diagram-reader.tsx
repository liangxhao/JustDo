import { useEffect, useRef, useState, type PointerEvent } from 'react';

import { usePreferences } from '@/services/rendererPreferences';
import { renderSanitizedMermaid } from '@/shared/dom/mermaid';

type DiagramPreview = { url: string; error?: never } | { url?: never; error: 'limit' | 'render' };

export function useMarkdownDiagram(source: string) {
  usePreferences(); // Re-render when the shell reapplies the selected or system theme.
  const dark = document.documentElement.classList.contains('dark');
  const [result, setResult] = useState<{ source: string; preview: DiagramPreview }>();
  useEffect(() => {
    let disposed = false;
    const publish = (preview: DiagramPreview) => {
      if (!disposed) setResult({ source, preview });
    };
    async function render() {
      const preview = await renderSanitizedMermaid(source, dark ? 'dark' : 'default', () => !disposed);
      if (preview?.limit) publish({ error: 'limit' });
      else if (preview?.svg) publish({ url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(preview.svg) });
    }
    void render().catch(() => publish({ error: 'render' }));
    return () => { disposed = true; };
  }, [source, dark]);
  return result?.source === source ? result.preview : undefined;
}

export function ZoomableDiagram({ url, label }: { url: string; label: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ id: number; x: number; y: number }>();
  const [dragging, setDragging] = useState(false);
  const [position, setPosition] = useState({ scale: 1, x: 0, y: 0 });
  useEffect(() => {
    const element = viewport.current!;
    function zoom(event: WheelEvent) {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      setPosition(current => {
        const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.04 : 0.002));
        const scale = Math.min(5, Math.max(0.2, current.scale * factor));
        const ratio = scale / current.scale;
        return { scale, x: x - (x - current.x) * ratio, y: y - (y - current.y) * ratio };
      });
    }
    element.addEventListener('wheel', zoom, { passive: false });
    return () => element.removeEventListener('wheel', zoom);
  }, []);
  function stop(event: PointerEvent<HTMLDivElement>) {
    if (pointer.current?.id !== event.pointerId) return;
    pointer.current = undefined;
    setDragging(false);
  }
  return <div className="markdown-diagram-viewport" data-dragging={dragging || undefined} ref={viewport}
    onPointerDown={event => {
      if (event.button !== 0 || pointer.current) return;
      pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    }} onPointerMove={event => {
      const previous = pointer.current;
      if (previous?.id !== event.pointerId) return;
      const dx = event.clientX - previous.x;
      const dy = event.clientY - previous.y;
      pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      setPosition(current => ({ ...current, x: current.x + dx, y: current.y + dy }));
    }} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}>
    <img src={url} alt={label} draggable={false}
      style={{ transform: `translate(${position.x}px, ${position.y}px) scale(${position.scale})` }} />
  </div>;
}
