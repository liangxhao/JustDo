import { MAIN_USER_AGENT_ID } from '@shared/agents/agents';
import type { SessionDirectoryEntry } from '@shared/cowork/sessionDirectory';

import { coworkService } from '@/features/cowork/coworkService';
import { appBrowserRegistry } from '@/features/plugins/app/runtime';
import { store } from '@/store';

export function isShellSessionVisible(session: SessionDirectoryEntry): boolean {
  const anchor = appBrowserRegistry.sessionPresentation(session.id).anchorSessionId;
  if (anchor && anchor !== session.id) return false;
  return (
    Boolean(session.external) || (session.agentId || MAIN_USER_AGENT_ID) === MAIN_USER_AGENT_ID
  );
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
