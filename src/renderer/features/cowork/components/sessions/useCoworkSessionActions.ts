import { SessionCopyErrorCode } from '@shared/cowork/sessionCopy';
import { useEffect } from 'react';

import { coworkService } from '@/features/cowork/coworkService';
import type { CoworkSession } from '@/features/cowork/coworkTypes';
import {
  COWORK_SESSION_LIST_ACTION_EVENT,
  type CoworkSessionListActionDetail,
} from '@/features/cowork/sessionListActions';
import { appBrowserRegistry } from '@/features/plugins/app/runtime';
import { i18nService } from '@/services/i18n';

const copyFailureTranslation = (code: SessionCopyErrorCode | undefined): string => {
  switch (code) {
    case SessionCopyErrorCode.SourceUnavailable: return 'coworkCopySourceUnavailable';
    case SessionCopyErrorCode.SourceRestricted: return 'coworkCopySourceRestricted';
    case SessionCopyErrorCode.GatewayUnavailable: return 'coworkCopyGatewayUnavailable';
    case SessionCopyErrorCode.CreationUnconfirmed: return 'coworkCopyCreationUnconfirmed';
    case SessionCopyErrorCode.PreparationFailed: return 'coworkCopyPreparationFailed';
    default: return 'coworkCopySessionFailed';
  }
};

interface CoworkSessionActionsOptions {
  setPendingSessionListAction: React.Dispatch<
    React.SetStateAction<CoworkSessionListActionDetail | null>
  >;
  pendingSessionListAction: CoworkSessionListActionDetail | null;
  currentSession: CoworkSession | null;
  sessionTranscriptMutationRef: React.MutableRefObject<SessionTranscriptMutation | null>;
  setSessionTranscriptMutation: React.Dispatch<
    React.SetStateAction<SessionTranscriptMutation | null>
  >;
  sessionTranscriptMutation: SessionTranscriptMutation | null;
}

export function useCoworkSessionActions({
  setPendingSessionListAction,
  pendingSessionListAction,
  currentSession,
  sessionTranscriptMutationRef,
  setSessionTranscriptMutation,
  sessionTranscriptMutation,
}: CoworkSessionActionsOptions) {
  useEffect(() => {
    const handleSessionListAction = (event: Event) => {
      const detail = (event as CustomEvent<CoworkSessionListActionDetail>).detail;
      if (!detail?.sessionId || detail.action !== 'copy') return;
      setPendingSessionListAction(detail);
    };
    window.addEventListener(COWORK_SESSION_LIST_ACTION_EVENT, handleSessionListAction);
    return () => {
      window.removeEventListener(COWORK_SESSION_LIST_ACTION_EVENT, handleSessionListAction);
    };
  }, [setPendingSessionListAction]);

  useEffect(() => {
    if (!pendingSessionListAction) return;
    if (currentSession?.id !== pendingSessionListAction.sessionId) {
      setPendingSessionListAction(null);
      return;
    }
    if (sessionTranscriptMutationRef.current) return;
    if (appBrowserRegistry.sessionPresentation(currentSession.id).copyAllowed === false) {
      window.dispatchEvent(
        new CustomEvent('app:showToast', {
          detail: i18nService.t('coworkCopySessionFailed'),
        }),
      );
      setPendingSessionListAction(null);
      return;
    }

    const operation = { sessionId: currentSession.id };
    setPendingSessionListAction(null);
    sessionTranscriptMutationRef.current = operation;
    setSessionTranscriptMutation(operation);
    let failureCode: SessionCopyErrorCode | undefined;
    void coworkService
      .copySession(currentSession, code => { failureCode = code; })
      .then(copied => {
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: i18nService.t(
              copied ? 'coworkCopySessionSuccess' : copyFailureTranslation(failureCode),
            ),
          }),
        );
      })
      .finally(() => {
        if (sessionTranscriptMutationRef.current === operation) {
          sessionTranscriptMutationRef.current = null;
          setSessionTranscriptMutation(null);
        }
      });
  }, [
    currentSession,
    pendingSessionListAction,
    sessionTranscriptMutation,
    setPendingSessionListAction,
    sessionTranscriptMutationRef,
    setSessionTranscriptMutation,
  ]);
}

export type SessionTranscriptMutation = {
  sessionId: string;
};
