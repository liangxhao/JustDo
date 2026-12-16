import type { ModelInput } from '../protocol.js';

export type ProbeInput = Pick<ModelInput, 'id' | 'baseURL' | 'model' | 'apiKey'> & {
  action: 'list' | 'test';
  providerId?: string;
  headers?: import('./language-models.js').LanguageProviderDraft['headers'];
};
export type ProbeResult = { models: string[] } | { error: 'invalid' | 'auth' | 'network' | 'unsupported' | 'limit' };

export interface ExecutionOptions {
  contextWindow?: number;
  imageInput?: boolean;
  timeoutSeconds?: number;
  instructions?: string;
  workspaceAccess?: 'read' | 'edit' | 'command';
}
