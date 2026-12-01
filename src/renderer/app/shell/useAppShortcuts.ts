import {
  type AppShortcutAction,
  resolveAppShortcut,
  type ShortcutSettingsValue,
} from '@shared/app/shortcuts';
import { useEffect, useLayoutEffect, useRef } from 'react';

import { surfaceKeyboardDocument } from '@/shared/dom/surfaceKeyboard';

const blockingSelectors =
  '[data-shortcut-input="true"], [data-workspace-overlay="true"], [role="dialog"][aria-modal="true"], [role="alertdialog"], dialog[open]';

function hasBlockingShortcutSurface(owner: Document): boolean {
  const active = owner.activeElement;
  if (active?.closest(blockingSelectors)) return true;
  return Array.from(owner.querySelectorAll(blockingSelectors)).some(
    element => element.getClientRects().length > 0,
  );
}

export function useAppShortcuts(
  enabled: boolean,
  getBindings: () => ShortcutSettingsValue,
  onAction: (action: AppShortcutAction) => void,
) {
  const latest = useRef({ enabled, getBindings, onAction });
  useLayoutEffect(() => {
    latest.current = { enabled, getBindings, onAction };
  }, [enabled, getBindings, onAction]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const { enabled, getBindings, onAction } = latest.current;
      if (
        !enabled ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.getModifierState('AltGraph')
      )
        return;

      const action = resolveAppShortcut(event, getBindings());
      if (!action || hasBlockingShortcutSurface(document)) return;
      const source = surfaceKeyboardDocument.get(event);
      if (source && source !== document && hasBlockingShortcutSurface(source)) return;
      event.preventDefault();
      onAction(action);
    };

    document.addEventListener('keydown', handleKeyDown);
    const unsubscribe = window.electron.shortcuts.onAction(({ action }) => {
      const { enabled, onAction } = latest.current;
      if (enabled && !hasBlockingShortcutSurface(document)) onAction(action);
    });
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      unsubscribe();
    };
  }, []);
}
