import type { ModelInput } from '../protocol.js';
import type { ModelExecution } from './model-execution.js';

export type ProbeInput = Pick<ModelInput, 'id' | 'baseURL' | 'model' | 'apiKey'> & {
  action: 'list' | 'test';
  providerId?: string;
  execution?: ModelExecution;
  headers?: import('./language-models.js').LanguageProviderDraft['headers'];
};
export type ProbeResult = { models: string[] } | { error: 'invalid' | 'auth' | 'network' | 'unsupported' | 'limit' };

export interface ExecutionOptions extends ModelExecution {
  timeoutSeconds?: number;
  instructions?: string;
  workspaceAccess?: 'read' | 'edit' | 'command';
}
