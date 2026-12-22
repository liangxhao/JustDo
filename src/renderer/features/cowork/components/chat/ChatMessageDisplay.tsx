import '@/libs/openclaw-chat/components/justdo-chat';

import type { SessionExecutionStart, SessionRunTiming, SessionSubagentActivity } from '@shared/cowork/sessionRun';
import { useEffect, useRef } from 'react';

import type { DirectReplyIdentity, JustDoChatElement } from '@/libs/openclaw-chat/components/justdo-chat';
import type { ChatController } from '@/libs/openclaw-chat/gateway/chat-controller';
import type { AssistantTurn } from '@/libs/openclaw-chat/model/chat-transcript-state';
import type { GatewayMessage, UserMessageHistoryAction } from '@/libs/openclaw-chat/types';

import type { MessageQuoteHandler } from '../composer/draft/messageQuote';
import { type OpenMessageFileLink, useMessageFileLinkOpener } from '../preview/messageFileLinks';

interface ChatMessageDisplayProps {
  productSessionId?: string;
  className?: string;
  controller?: ChatController | null;
  showHistoryEmptyState?: boolean;
  showProcessTurnStatus?: boolean;
  pendingSteersInComposer?: boolean;
  gatewayMessages?: GatewayMessage[];
  isStreaming?: boolean;
  activeTurn?: AssistantTurn | null;
  directReply?: DirectReplyIdentity;
  fullWidth?: boolean;
  assistantName?: string;
  assistantId?: string;
  peerColors?: Readonly<Record<string, string>>;
  peerNames?: Readonly<Record<string, string>>;
  peerPerspective?: boolean;
  subagentParentSessionKey?: string;
  executionStart?: SessionExecutionStart | null;
  subagentActivity?: SessionSubagentActivity;
  subagentTaskEntryId?: string;
  workingDirectory?: string;
  onOpenFile?: OpenMessageFileLink;
  searchQuery?: string;
  searchCaseSensitive?: boolean;
  searchNavigationToken?: number;
  searchNavigationDirection?: 1 | -1;
  processSummariesExpanded?: boolean;
  onSearchMatchCountChange?: (total: number, index: number) => void;
  runTimings?: SessionRunTiming[];
  useOpenRunTimingForActivity?: boolean;
  onLastUserMessageAction?: (
    action: UserMessageHistoryAction,
    entryId: string,
    editedText?: string,
  ) => boolean | Promise<boolean>;
  onMessageQuote?: MessageQuoteHandler;
  onAssistantMessageFork?: (entryId: string) => boolean | Promise<boolean>;
  onChatElementChange?: (element: JustDoChatElement | null) => void;
}

const EMPTY_PEER_NAMES: Readonly<Record<string, string>> = {};

/**
 * Shared message surface for both the primary agent and subagents.
 * It keeps the OpenClaw message pipeline, shadow-DOM theme and scrolling
 * behavior in one place while callers only provide a controller or messages.
 */
const ChatMessageDisplay: React.FC<ChatMessageDisplayProps> = ({
  productSessionId,
  className,
  controller = null,
  showHistoryEmptyState = false,
  showProcessTurnStatus = false,
  pendingSteersInComposer = false,
  gatewayMessages,
  isStreaming = false,
  activeTurn = null,
  directReply,
  fullWidth = false,
  assistantName,
  assistantId = '',
  peerColors = EMPTY_PEER_NAMES,
  peerNames = EMPTY_PEER_NAMES,
  peerPerspective = false,
  subagentParentSessionKey = '',
  executionStart,
  subagentActivity,
  subagentTaskEntryId = '',
  workingDirectory = '',
  onOpenFile,
  searchQuery = '',
  searchCaseSensitive = false,
  searchNavigationToken = 0,
  searchNavigationDirection = 1,
  processSummariesExpanded = false,
  onSearchMatchCountChange,
  runTimings = [],
  useOpenRunTimingForActivity = true,
  onLastUserMessageAction,
  onMessageQuote,
  onAssistantMessageFork,
  onChatElementChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const workspaceOpenFile = useMessageFileLinkOpener();
  const openFile = onOpenFile ?? workspaceOpenFile;
  const chatRef = useRef<JustDoChatElement | null>(null);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    container.appendChild(chat);
    chatRef.current = chat;

    const syncTheme = () => {
      chat.classList.toggle('dark', document.documentElement.classList.contains('dark'));
    };
    syncTheme();

    const themeObserver = new MutationObserver(syncTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });

    return () => {
      themeObserver.disconnect();
      chat.controller = null;
      chat.remove();
      chatRef.current = null;
    };
  }, []);

  useEffect(() => {
    chatRef.current?.classList.toggle('full-width', fullWidth);
  }, [fullWidth]);

  useEffect(() => {
    const chat = chatRef.current;
    if (!chat || !onChatElementChange) return;
    onChatElementChange(chat);
    chat.requestUpdate();
    return () => onChatElementChange(null);
  }, [onChatElementChange]);

  useEffect(() => {
    const chat = chatRef.current;
    if (!chat) return;
    chat.controller = controller;
    chat.showHistoryEmptyState = showHistoryEmptyState;
    chat.showProcessTurnStatus = showProcessTurnStatus;
    chat.pendingSteersInComposer = pendingSteersInComposer;
    chat.directReply = controller ? undefined : directReply;
    if (!controller) {
      chat.messages = gatewayMessages ?? [];
      chat.isStreaming = isStreaming;
      chat.activeTurn = activeTurn;
    }
    chat.assistantName = assistantName ?? '';
    chat.assistantId = assistantId;
    chat.peerColors = peerColors;
    chat.peerNames = peerNames;
    chat.peerPerspective = peerPerspective;
    chat.subagentParentSessionKey = subagentParentSessionKey;
    chat.executionStart = executionStart;
    chat.subagentActivity = subagentActivity;
    chat.subagentTaskEntryId = subagentTaskEntryId;
    chat.workingDirectory = workingDirectory;
    chat.onOpenFile = openFile;
    chat.processSummariesExpanded = processSummariesExpanded;
    chat.runTimings = runTimings;
    chat.useOpenRunTimingForActivity = useOpenRunTimingForActivity;
    chat.productSessionId = productSessionId ?? '';
    chat.onLastUserMessageAction = onLastUserMessageAction;
    chat.onMessageQuote = onMessageQuote;
    chat.onAssistantMessageFork = onAssistantMessageFork;
  }, [
    assistantName,
    assistantId,
    peerColors,
    peerNames,
    peerPerspective,
    subagentParentSessionKey,
    executionStart,
    subagentActivity,
    subagentTaskEntryId,
    controller,
    showHistoryEmptyState,
    showProcessTurnStatus,
    pendingSteersInComposer,
    gatewayMessages,
    isStreaming,
    activeTurn,
    directReply,
    processSummariesExpanded,
    workingDirectory,
    openFile,
    runTimings,
    useOpenRunTimingForActivity,
    productSessionId,
    onLastUserMessageAction,
    onMessageQuote,
    onAssistantMessageFork,
  ]);

  useEffect(() => {
    const chat = chatRef.current;
    if (!chat) return;
    const handleSearchMatchCountChange = (event: Event) => {
      const detail = (event as CustomEvent<{ total?: number; index?: number }>).detail;
      onSearchMatchCountChange?.(detail?.total ?? 0, detail?.index ?? -1);
    };
    chat.addEventListener('search-match-count-change', handleSearchMatchCountChange);
    chat.searchQuery = searchQuery;
    chat.searchCaseSensitive = searchCaseSensitive;
    const ownerWindow = chat.ownerDocument.defaultView ?? window;
    const frame = ownerWindow.requestAnimationFrame(() => {
      onSearchMatchCountChange?.(chat.getSearchMatchCount(), -1);
    });
    return () => {
      ownerWindow.cancelAnimationFrame(frame);
      chat.removeEventListener('search-match-count-change', handleSearchMatchCountChange);
    };
  }, [onSearchMatchCountChange, searchCaseSensitive, searchQuery]);

  useEffect(() => {
    const chat = chatRef.current;
    if (!chat || searchNavigationToken === 0) return;
    const result = chat.navigateSearch(searchNavigationDirection);
    onSearchMatchCountChange?.(result.total, result.index);
  }, [onSearchMatchCountChange, searchNavigationDirection, searchNavigationToken]);

  return (
    <div
      ref={containerRef}
      className={className}
      style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}
    />
  );
};

export default ChatMessageDisplay;
