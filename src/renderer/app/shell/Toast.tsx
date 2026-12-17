import {
  CheckCircleIcon, ExclamationCircleIcon, ExclamationTriangleIcon, InformationCircleIcon,
} from '@heroicons/react/20/solid';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useLanguage } from '@/services/i18n';
import './toast.css';

const icons = {
  success: CheckCircleIcon,
  info: InformationCircleIcon,
  warning: ExclamationTriangleIcon,
  error: ExclamationCircleIcon,
};
const dismissLabel = { zh: '关闭提醒', en: 'Dismiss notification' };

export type ToastTone = keyof typeof icons;

function toastSurface() {
  const focused = document.activeElement?.closest('dialog:modal');
  if (focused) return focused;
  const modals = document.querySelectorAll('dialog:modal');
  return modals[modals.length - 1] ?? document.body;
}

export function Toast({ message, tone, onClose }: { message: string; tone: ToastTone; onClose(): void }) {
  const language = useLanguage();
  const [surface, setSurface] = useState(toastSurface);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const paused = hovered || focused;
  const urgent = tone === 'error' || tone === 'warning';
  const Icon = icons[tone];

  useLayoutEffect(() => {
    const relocate = () => {
      const next = toastSurface();
      if (next === surface) return;
      setSurface(next);
      setHovered(false);
      setFocused(false);
    };
    const onToggle = (event: Event) => {
      if (event.target instanceof HTMLDialogElement) relocate();
    };
    document.addEventListener('toggle', onToggle, true);
    // A React dialog can be detached without a close event. Observe only its ancestor chain.
    let observer: MutationObserver | undefined;
    if (surface !== document.body) {
      observer = new MutationObserver(() => {
        if (!surface.isConnected) relocate();
      });
      for (let parent = surface.parentElement; parent; parent = parent.parentElement) {
        observer.observe(parent, { childList: true });
      }
    }
    relocate();
    return () => {
      document.removeEventListener('toggle', onToggle, true);
      observer?.disconnect();
    };
  }, [surface]);

  useLayoutEffect(() => {
    const node = card.current;
    if (!node?.isConnected || (surface !== document.body && !surface.matches('dialog:modal'))) return;
    node.popover = 'manual';
    node.showPopover();
  }, [surface]);

  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(onClose, urgent ? 8500 : 4500);
    return () => window.clearTimeout(timer);
  }, [onClose, paused, urgent]);

  return createPortal(
    <div ref={card} className="app-toast" data-tone={tone}
      onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)} onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}>
      <span className="app-toast-icon" aria-hidden="true"><Icon /></span>
      <span className="app-toast-message" role={urgent ? 'alert' : 'status'} aria-atomic="true">{message}</span>
      <button type="button" className="app-toast-close" aria-label={dismissLabel[language]}
        title={dismissLabel[language]} onClick={() => { card.current?.hidePopover(); onClose(); }}>
        <XMarkIcon aria-hidden="true" />
      </button>
    </div>,
    surface,
  );
}
