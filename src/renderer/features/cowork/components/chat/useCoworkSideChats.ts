import type { Dispatch, UnknownAction } from '@reduxjs/toolkit';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';

import { removeDraftMessageQuotes, setDraftPrompt } from '@/features/cowork/coworkSlice';
import type {
  SessionCompanionConnection,
  SessionCompanionState,
} from '@/libs/openclaw-chat/gateway/session-companion';
import { i18nService } from '@/services/i18n';
import { store } from '@/store';

import { companionSelectionContext, submitMessageQuoteDrafts } from '../composer/draft/messageQuote';
import type { CoworkSideChatTab } from '../display/tabs/useSessionDisplayState';

const SIDE_CHAT_DISPLAY_TAB_PREFIX = 'side-chat:';

interface CoworkSideChatsOptions {
  currentSessionId: string | null;
  isOpenClawEngine: boolean;
  connection: SessionCompanionConnection | null;
  presented: boolean;
  setSideChatTabs: React.Dispatch<React.SetStateAction<CoworkSideChatTab[]>>;
  setPreferredDisplayTabId: React.Dispatch<React.SetStateAction<string | null>>;
  setIsDisplayPanelOpen: React.Dispatch<React.SetStateAction<boolean>>;
  dispatch: Dispatch<UnknownAction>;
  selectAdjacentDisplayTabAfterClose: (closingId: string) => void;
}

interface PendingQuestion {
  askId: string;
  question: string;
  startedAt: number;
}

type CompanionView = SessionCompanionState & {
  connection: SessionCompanionConnection;
  loading: boolean;
  error?: string;
  interrupted?: boolean;
};

const requestError = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function targetsSameThread(left: SessionCompanionConnection, right?: SessionCompanionConnection): boolean {
  return right !== undefined && left.productSessionId === right.productSessionId &&
    left.sessionKey === right.sessionKey && left.agentId === right.agentId &&
    (!left.nativeSessionId || !right.nativeSessionId || left.nativeSessionId === right.nativeSessionId);
}

function priorView(
  previous: CompanionView | undefined,
  scope: SessionCompanionConnection,
): Omit<CompanionView, 'connection' | 'loading'> {
  return previous && targetsSameThread(scope, previous.connection) ? previous : { exchanges: [] };
}

export function useCoworkSideChats({
  currentSessionId,
  isOpenClawEngine,
  connection: candidate,
  presented,
  setSideChatTabs,
  setPreferredDisplayTabId,
  setIsDisplayPanelOpen,
  dispatch,
  selectAdjacentDisplayTabAfterClose,
}: CoworkSideChatsOptions) {
  const connection = candidate?.productSessionId === currentSessionId ? candidate : null;
  const currentSessionRef = useRef(currentSessionId);
  currentSessionRef.current = currentSessionId;
  const connectionRef = useRef(connection);
  connectionRef.current = connection;
  const [snapshot, setView] = useState<CompanionView>();
  const [, update] = useReducer((value: number) => value + 1, 0);
  const [readRevision, refresh] = useReducer((value: number) => value + 1, 0);
  const [focusVersion, requestFocus] = useReducer((value: number) => value + 1, 0);
  const requests = useRef(new Map<string, { scope: SessionCompanionConnection; question: PendingQuestion }>());
  const closing = useRef(new Map<string, SessionCompanionConnection>());
  const [models, setModels] = useState<Record<string, string | undefined>>({});
  const registered = connection && requests.current.get(connection.productSessionId);
  const request = connection && registered && targetsSameThread(connection, registered.scope) ? registered : null;
  const view = snapshot?.connection.productSessionId === currentSessionId &&
    (!connection || targetsSameThread(connection, snapshot.connection)) ? snapshot : undefined;
  const closingCurrent = Boolean(connection && targetsSameThread(connection, closing.current.get(connection.productSessionId)));

  useEffect(() => {
    if (!connection || !presented || request || closingCurrent || !connection.isCurrent()) return;
    let active = true;
    setView(previous => ({
      ...priorView(previous, connection),
      connection,
      loading: true,
    }));
    void connection.read().catch(() => undefined).then(state => {
      const id = connection.productSessionId;
      if (!active || !connection.isCurrent() || targetsSameThread(connection, requests.current.get(id)?.scope) ||
          targetsSameThread(connection, closing.current.get(id))) return;
      setView(previous => {
        const view = priorView(previous, connection);
        return {
          ...(state ?? view),
          connection,
          loading: false,
          error: view.error,
          interrupted: !state && view.interrupted,
        };
      });
    });
    return () => { active = false; };
  }, [connection, presented, request, closingCurrent, readRevision]);

  const handleCreateSideChat = useCallback((): string | undefined => {
    if (!currentSessionId || currentSessionId.startsWith('temp-') || !isOpenClawEngine) return;
    const id = SIDE_CHAT_DISPLAY_TAB_PREFIX + currentSessionId;
    setSideChatTabs(current => current.some(tab => tab.id === id) ? current : [
      ...current, { id, sessionId: currentSessionId },
    ]);
    setPreferredDisplayTabId(id);
    setIsDisplayPanelOpen(true);
    requestFocus();
    return id;
  }, [currentSessionId, isOpenClawEngine, setIsDisplayPanelOpen, setPreferredDisplayTabId, setSideChatTabs]);

  const closeSideChat = useCallback(async (tabId: string): Promise<boolean> => {
    const scope = connectionRef.current;
    if (!scope?.isCurrent() || tabId !== SIDE_CHAT_DISPLAY_TAB_PREFIX + scope.productSessionId ||
        targetsSameThread(scope, closing.current.get(scope.productSessionId))) return false;
    const id = scope.productSessionId;
    const draft = store.getState().cowork;
    const originalText = draft.draftPrompts[tabId];
    const quoteIds = (draft.draftMessageQuotes[tabId] ?? []).map(quote => quote.id);
    closing.current.set(id, scope);
    update();
    try {
      await scope.reset();
      const currentScope = connectionRef.current;
      const stillSelected = currentSessionRef.current === id;
      if (!scope.isCurrent() || (stillSelected && currentScope && !targetsSameThread(scope, currentScope))) {
        return false;
      }
      if (targetsSameThread(scope, requests.current.get(id)?.scope)) requests.current.delete(id);
      const currentDraft = store.getState().cowork;
      const unchangedText = currentDraft.draftPrompts[tabId] === originalText;
      const addedQuotes = currentDraft.draftMessageQuotes[tabId]?.some(quote => !quoteIds.includes(quote.id));
      if (unchangedText) dispatch(setDraftPrompt({ sessionId: tabId, draft: '' }));
      if (quoteIds.length) dispatch(removeDraftMessageQuotes({ draftKey: tabId, ids: quoteIds }));
      setView(previous => targetsSameThread(scope, previous?.connection) ? undefined : previous);
      if (!stillSelected || !currentScope || !unchangedText || addedQuotes) return false;
      selectAdjacentDisplayTabAfterClose(tabId);
      setSideChatTabs(current => current.filter(tab => tab.id !== tabId));
      return true;
    } catch (error) {
      const currentScope = connectionRef.current;
      if (currentScope && scope.isCurrent() && targetsSameThread(scope, currentScope)) {
        setView(previous => ({
          ...priorView(previous, currentScope),
          connection: currentScope, loading: false, error: requestError(error),
        }));
      }
      return false;
    } finally {
      if (closing.current.get(id) === scope) closing.current.delete(id);
      update();
    }
  }, [dispatch, selectAdjacentDisplayTabAfterClose, setSideChatTabs]);

  const stopSideChat = useCallback(async (): Promise<boolean> => {
    const scope = connectionRef.current;
    if (!scope?.isCurrent()) return false;
    const pending = requests.current.get(scope.productSessionId);
    if (!pending || !targetsSameThread(scope, pending.scope) ||
        targetsSameThread(scope, closing.current.get(scope.productSessionId))) return false;
    try {
      const owner = pending.scope.isCurrent() ? pending.scope : scope;
      await owner.reset(pending.question.askId);
      return true;
    } catch (error) {
      const currentScope = connectionRef.current;
      if (currentScope && scope.isCurrent() && targetsSameThread(scope, currentScope) &&
          requests.current.get(scope.productSessionId) === pending) {
        setView(previous => ({
          ...priorView(previous, currentScope),
          connection: currentScope, loading: false, error: requestError(error),
        }));
      }
      return false;
    }
  }, []);

  const handleSendSideChat = useCallback(async (
    question: string,
    selectionContext?: string,
  ): Promise<boolean> => {
    const scope = connectionRef.current;
    const text = question.trim();
    if (!scope?.isCurrent() || !text) return false;
    const id = scope.productSessionId;
    if (targetsSameThread(scope, requests.current.get(id)?.scope) ||
        targetsSameThread(scope, closing.current.get(id))) return false;
    const pending = { scope, question: { askId: crypto.randomUUID(), question: text, startedAt: Date.now() } };
    requests.current.set(id, pending);
    setView(previous => ({
      ...priorView(previous, scope),
      connection: scope, loading: false, error: undefined,
      interrupted: false,
    }));
    try {
      const result = await scope.ask({
        askId: pending.question.askId,
        question: text,
        ...(selectionContext ? { selectionContext } : {}),
        ...(models[id] ? { model: models[id] } : {}),
      });
      if (requests.current.get(id) !== pending) return true;
      const currentScope = connectionRef.current;
      if (currentScope && scope.isCurrent() && targetsSameThread(scope, currentScope)) {
        setView(previous => {
          const view = priorView(previous, currentScope);
          return {
            ...view,
            connection: currentScope,
            loading: false,
            exchanges: [...view.exchanges, { question: text, ...result }],
          };
        });
        refresh();
      }
      return true;
    } catch (error) {
      if (requests.current.get(id) !== pending) return true;
      const currentScope = connectionRef.current ?? scope;
      if (currentSessionRef.current === id && targetsSameThread(scope, currentScope)) {
        const interrupted = !scope.isCurrent();
        setView(previous => ({
          ...priorView(previous, currentScope),
          connection: currentScope, loading: false,
          error: interrupted ? undefined : i18nService.t('sideChatSendFailed').replace('{error}', requestError(error)),
          interrupted,
        }));
      }
      return false;
    } finally {
      if (requests.current.get(id) === pending) requests.current.delete(id);
      update();
    }
  }, [models]);

  const handleSideChatCommand = useCallback((question: string): boolean => {
    const draftKey = handleCreateSideChat();
    if (!draftKey) return false;
    const text = question.trim();
    if (text) {
      const quotes = store.getState().cowork.draftMessageQuotes[draftKey] ?? [];
      void submitMessageQuoteDrafts(
        quotes,
        () => handleSendSideChat(text, companionSelectionContext(quotes)),
        ids => dispatch(removeDraftMessageQuotes({ draftKey, ids })),
      ).then(sent => {
        if (sent !== false) return;
        const previousDraft = store.getState().cowork.draftPrompts[draftKey];
        dispatch(setDraftPrompt({
          sessionId: draftKey,
          draft: previousDraft?.trim() ? previousDraft + '\n\n' + text : text,
        }));
      });
    }
    return true;
  }, [dispatch, handleCreateSideChat, handleSendSideChat]);

  const changeModel = useCallback((model?: string) => {
    if (currentSessionId) setModels(current => ({ ...current, [currentSessionId]: model }));
  }, [currentSessionId]);

  return {
    handleCreateSideChat, closeSideChat, handleSendSideChat, handleSideChatCommand, stopSideChat,
    companion: {
      exchanges: view?.exchanges ?? [],
      loading: Boolean(connection && view?.loading),
      error: view?.error ?? (view?.interrupted ? i18nService.t('sideChatRunInterrupted') : undefined),
      pending: request?.question,
      focusVersion,
      connected: Boolean(connection),
      closing: closingCurrent,
      model: {
        value: currentSessionId ? models[currentSessionId] : undefined,
        defaultModel: view?.defaultModel,
        onChange: changeModel,
      },
    },
  };
}
