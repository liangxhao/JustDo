import { i18nService } from '@/services/i18n';

import type { GatewayClient, GatewayRequestOptions } from './client';

const ASK_TIMEOUT_MS = 310_000;

export interface SessionCompanionExchange {
  question: string;
  answer: string;
  ts: number;
}

export interface SessionCompanionState {
  exchanges: SessionCompanionExchange[];
  defaultModel?: string;
}

export interface SessionCompanionAsk {
  askId: string;
  question: string;
  selectionContext?: string;
  model?: string;
}

export interface SessionCompanionConnection {
  productSessionId: string;
  sessionKey: string;
  nativeSessionId: string | null;
  agentId?: string;
  read(): Promise<SessionCompanionState>;
  ask(params: SessionCompanionAsk): Promise<{ answer: string; ts: number }>;
  reset(cancelAskId?: string): Promise<void>;
  isCurrent(): boolean;
}

export function createSessionCompanionConnection(
  client: Pick<GatewayClient, 'request'>,
  scope: Pick<SessionCompanionConnection, 'productSessionId' | 'sessionKey' | 'nativeSessionId' | 'agentId'>,
  isCurrent: () => boolean,
): SessionCompanionConnection {
  const { productSessionId, sessionKey, nativeSessionId, agentId } = scope;
  const target = { sessionKey, ...(agentId ? { agentId } : {}) };
  async function request<T>(method: string, params: unknown, options?: GatewayRequestOptions): Promise<T> {
    if (!isCurrent()) {
      throw new Error(i18nService.t('sideChatRunInterrupted'));
    }
    const result = await client.request<T>(method, params, options);
    if (!isCurrent()) {
      throw new Error(i18nService.t('sideChatRunInterrupted'));
    }
    return result;
  }

  return {
    productSessionId,
    sessionKey,
    nativeSessionId,
    agentId,
    read: () => request<SessionCompanionState>('sessions.companion.state', target),
    ask: params => request<{ answer: string; ts: number }>(
      'sessions.companion.ask', { ...params, ...target }, { timeoutMs: ASK_TIMEOUT_MS },
    ),
    async reset(cancelAskId) {
      await request('sessions.companion.reset', {
        ...target,
        ...(cancelAskId === undefined ? {} : { cancelAskId }),
      });
    },
    isCurrent,
  };
}
