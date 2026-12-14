export const OpenClawModelsIpc = {
  List: 'openclaw:models:list',
  Changed: 'openclaw:models:changed',
} as const;

export interface OpenClawModelsListOptions {
  agentId?: string;
  runtimeId?: string;
}

export type OpenClawModelUnavailableReason = 'missing-auth' | 'auth-failed';

export interface OpenClawModelChoice {
  id: string;
  name: string;
  provider: string;
  isExternal?: true;
  alias?: string;
  tags?: string[];
  available?: boolean;
  unavailableReason?: OpenClawModelUnavailableReason;
  contextWindow?: number;
  reasoning?: boolean;
  supportsTools?: boolean;
  input?: Array<'text' | 'image' | 'audio' | 'video' | 'document'>;
}

export interface OpenClawModelsListResult {
  success: boolean;
  models: OpenClawModelChoice[];
  error?: string;
}
