import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';
import './composer-menu.css';

const inset = 8;
const gap = 4;
const options = '[role=menuitemradio], [role=menuitem]';

export function useComposerMenu(available: boolean, maxHeight = 272) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const expanded = open && available;

  useLayoutEffect(() => {
    if (!expanded) {
      setOpen(false);
      return;
    }
    const button = trigger.current!;
    const popup = menu.current!;
    const place = () => {
      const anchor = button.getBoundingClientRect();
      if (!anchor.width || !anchor.height) {
        setOpen(false);
        return;
      }
      const above = Math.max(0, anchor.top - gap - inset);
      const below = Math.max(0, window.innerHeight - anchor.bottom - gap - inset);
      const height = Math.min(maxHeight, popup.scrollHeight + popup.offsetHeight - popup.clientHeight);
      const up = above >= Math.min(height, below);
      popup.style.left = Math.max(inset, Math.min(anchor.right - popup.offsetWidth,
        window.innerWidth - popup.offsetWidth - inset)) + 'px';
      popup.style.top = up ? 'auto' : anchor.bottom + gap + 'px';
      popup.style.bottom = up ? window.innerHeight - anchor.top + gap + 'px' : 'auto';
      popup.style.maxHeight = Math.min(maxHeight, up ? above : below) + 'px';
    };
    place();
    (popup.querySelector<HTMLElement>('[aria-checked=true]') ?? popup.querySelector<HTMLElement>(options))?.focus();
    const resize = new ResizeObserver(place);
    resize.observe(button);
    resize.observe(popup);
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !button.contains(event.target) && !popup.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      resize.disconnect();
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [expanded, maxHeight]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  function triggerKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (!expanded && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      setOpen(true);
    }
  }

  function menuKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(options));
    if (!rows.length) return;
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? (index + 1) % rows.length
      : event.key === 'ArrowUp' ? (index < 0 ? rows.length - 1 : (index + rows.length - 1) % rows.length)
        : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    rows[next].focus();
  }

  return { trigger, menu, expanded, close, triggerKey, menuKey, toggle: () => setOpen(current => !current) };
}
