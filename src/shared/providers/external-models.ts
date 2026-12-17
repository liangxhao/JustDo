import type { ModelExecution } from './model-execution.js';

export interface ExternalProviderBootstrap {
  id: string;
  primary: boolean;
  baseURL: string;
  apiKey?: string;
  headers?: Record<string, string>;
  models: Array<{
    ref: string;
    model: string;
    name: string;
    imageInput?: boolean;
    execution?: ModelExecution;
    isDefault: boolean;
    revision?: string;
  }>;
}

export type NativeModelRoute = { provider: string; model: string; revision?: string };
