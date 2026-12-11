import { ChatBubbleLeftEllipsisIcon } from '@heroicons/react/24/outline';
import { useEffect, useMemo, useRef } from 'react';

import ChatMessageDisplay from '@/features/cowork/components/chat/ChatMessageDisplay';
import CoworkPromptInput, {
  type CoworkPromptInputRef,
} from '@/features/cowork/components/composer/CoworkPromptInput';
import type { SessionCompanionExchange } from '@/libs/openclaw-chat/gateway/session-companion';
import type { GatewayMessage } from '@/libs/openclaw-chat/types';
import { i18nService } from '@/services/i18n';
import { useOwnerWindow } from '@/shared/dom/ownerDocument';

interface SideChatPanelProps {
  assistantName?: string;
  disabled?: boolean;
  draftKey: string;
  exchanges: readonly SessionCompanionExchange[];
  loading?: boolean;
  error?: string;
  focusVersion?: number;
  pending?: { askId: string; question: string; startedAt: number };
  model: { value?: string; defaultModel?: string; onChange: (value?: string) => void };
  modelAgentId?: string;
  onSubmit: (question: string, selectionContext?: string) => boolean | Promise<boolean>;
  onStop: () => Promise<boolean>;
  sessionId: string;
  workingDirectory?: string;
}

const SideChatPanel = ({
  assistantName, disabled, draftKey, exchanges, loading, error, focusVersion, pending, model, modelAgentId,
  onSubmit, onStop, sessionId, workingDirectory,
}: SideChatPanelProps) => {
  const ownerWindow = useOwnerWindow();
  const inputRef = useRef<CoworkPromptInputRef>(null);
  const messages = useMemo<GatewayMessage[]>(() => {
    const hydrated = exchanges.flatMap<GatewayMessage>(({ question, answer, ts }, index) => [
      { id: `${ts}:${index}:question`, role: 'user', content: question },
      { id: `${ts}:${index}:answer`, role: 'assistant', content: answer, timestamp: ts },
    ]);
    if (pending) {
      hydrated.push({ id: pending.askId, role: 'user', content: pending.question, timestamp: pending.startedAt });
    }
    return hydrated;
  }, [exchanges, pending]);

  useEffect(() => {
    const frameId = ownerWindow.requestAnimationFrame(() => inputRef.current?.focus());
    return () => ownerWindow.cancelAnimationFrame(frameId);
  }, [draftKey, focusVersion, ownerWindow]);

  return (
    <section
      className="absolute inset-0 flex min-h-0 flex-col bg-background"
      aria-label={i18nService.t('sideChatTitle')}
    >
      {messages.length ? (
        <ChatMessageDisplay
          className="min-h-0 flex-1"
          gatewayMessages={messages}
          isStreaming={Boolean(pending)}
          assistantName={assistantName}
          workingDirectory={workingDirectory}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-5 text-center">
          <ChatBubbleLeftEllipsisIcon className="mb-3 h-8 w-8 text-muted" aria-hidden="true" />
          <h2 className="text-base font-semibold text-foreground">
            {i18nService.t('sideChatTitle')}
          </h2>
          <p className="mt-2 max-w-sm text-sm leading-6 text-secondary">
            {i18nService.t('sideChatDescription')}
          </p>
        </div>
      )}
      {loading && (
        <p className="px-4 text-center text-sm text-muted" role="status">
          {i18nService.t('loading')}
        </p>
      )}
      {error && <p className="px-4 text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
      <div className="shrink-0 px-4 pb-4 pt-2">
        <div className="mx-auto w-full max-w-2xl rounded-2xl shadow-glow-accent">
          <CoworkPromptInput
            ref={inputRef}
            onSubmit={(question, _attachments, _gatewayPrompt, _useWorktree, _plugin, submission) =>
              onSubmit(question, submission?.selectionContext)}
            disabled={disabled}
            isStreaming={Boolean(pending)}
            onStop={onStop}
            stopOperationKey={pending?.askId}
            placeholder={i18nService.t('sideChatPlaceholder')}
            size="large"
            showModelSelector
            sessionId={sessionId}
            workingDirectory={workingDirectory}
            draftKeyOverride={draftKey}
            modelAgentId={modelAgentId}
            companionModel={model}
            mode="temporary-side-chat"
          />
        </div>
        <p className="mt-1.5 px-1 text-center text-[11px] font-light leading-4 text-muted">
          {i18nService.t('aiGeneratedDisclaimer')}
        </p>
      </div>
    </section>
  );
};

export default SideChatPanel;
