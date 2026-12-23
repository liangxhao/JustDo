import { WorkspaceSurfaceKind } from '@shared/cowork/workspaceWindow';
import { type RefObject, useLayoutEffect, useState, useSyncExternalStore } from 'react';

import { getMcpAppPresentations } from '@/libs/openclaw-chat/components/mcp-app/presentations';
import { NativePresentationSurface } from '@/shared/dom/nativePresentationSurface';

export function useSummaryPresentation(
  owner: Document,
  sessionId: string,
  visible: boolean,
  inlineHost: RefObject<HTMLDivElement>,
  moveContent: (host: HTMLElement) => void,
) {
  const apps = getMcpAppPresentations(owner);
  const hasNativeApp = useSyncExternalStore(apps.subscribe, () =>
    apps.entries.some(entry => entry.scope === sessionId && entry.surface && !entry.surface.failed),
  );
  const expanded = useSyncExternalStore(apps.subscribe, () =>
    apps.entries.some(entry => entry.scope === sessionId && entry.view.expanded && entry.primary?.isConnected),
  );
  const [presentation, setPresentation] = useState<{
    sessionId: string;
    native: { layer: HTMLDivElement; surface: NativePresentationSurface } | null;
  }>();
  useLayoutEffect(() => {
    if (!visible || !hasNativeApp) return;
    const layer = owner.createElement('div');
    const returnContent = () => {
      if (inlineHost.current) moveContent(inlineHost.current);
    };
    let mounted = false;
    const surface = NativePresentationSurface.create(
      layer,
      () => {
        if (!surface?.ready) {
          returnContent();
          setPresentation({ sessionId, native: null });
          return;
        }
        if (mounted) return;
        mounted = true;
        layer.ownerDocument.body.style.background = 'transparent';
        layer.ownerDocument.body.style.minWidth = '0';
        moveContent(layer);
        setPresentation({ sessionId, native: { layer, surface } });
      },
      WorkspaceSurfaceKind.Popup,
    );
    if (!surface) setPresentation({ sessionId, native: null });
    return () => {
      returnContent();
      surface?.dispose();
      setPresentation(undefined);
    };
  }, [hasNativeApp, inlineHost, moveContent, owner, sessionId, visible]);
  const enabled = visible && hasNativeApp;
  const prepared = presentation?.sessionId === sessionId;
  return {
    native: enabled && prepared ? presentation.native ?? undefined : undefined,
    pending: enabled && !prepared,
    expanded,
  };
}
