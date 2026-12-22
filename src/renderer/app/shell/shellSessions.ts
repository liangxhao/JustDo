import type { SessionDirectoryEntry } from '@shared/cowork/sessionDirectory';
import { isSourceGroupedSession } from '@shared/cowork/sessionSource';

import { coworkService } from '@/features/cowork/coworkService';
import { appBrowserRegistry } from '@/features/plugins/app/runtime';
import { store } from '@/store';

export function isShellSessionVisible(session: SessionDirectoryEntry): boolean {
  if (session.hiddenFromSessionList) return false;
  const anchor = appBrowserRegistry.sessionPresentation(session.id).anchorSessionId;
  return !anchor || anchor === session.id;
}

export function isShellSessionInScope(session: SessionDirectoryEntry, externalOnly: boolean): boolean {
  return isSourceGroupedSession(session) === externalOnly;
}

export async function loadShellSession(
  sessionId: string,
  isCurrent: () => boolean,
  beforeSelection?: (sessionId: string) => void,
): Promise<string | null> {
  const target = appBrowserRegistry.sessionNavigation(sessionId);
  let selectedId: string | null = null;
  try {
    await coworkService.loadSession(target.sessionId, {
      canSelect: () => isCurrent() && target.isCurrent(),
      onSelected: () => {
        if (store.getState().cowork.currentSession?.id !== target.sessionId) return;
        beforeSelection?.(target.sessionId);
        if (target.isCurrent()) target.selected();
        selectedId = target.sessionId;
      },
    });
  } catch (error) {
    // The remote-management refresh follows selection and cannot undo it.
    if (selectedId === null) throw error;
  }
  return selectedId;
}
