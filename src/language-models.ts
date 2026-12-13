import type { ExecutionOptions } from './model-probe.js';

export interface LanguageModelEntry {
  id: string;
  model: string;
  name: string;
  enabled: boolean;
}

export interface LanguageProvider {
  id: string;
  name: string;
  baseURL: string;
  enabled: boolean;
  hasKey: boolean;
  headerNames: string[];
  models: LanguageModelEntry[];
}

export type LanguageProviderDraft = Omit<LanguageProvider, 'hasKey' | 'headerNames'> & {
  apiKey?: string;
  headers?: Record<string, string | null>;
};

export interface LanguageCatalogChange {
  type: 'languageCatalog';
  providers: LanguageProviderDraft[];
  activeId?: string;
  settings?: Array<{
    id: string;
    execution: ExecutionOptions;
    askEnabled: boolean;
    drawEnabled: boolean;
    browserEnabled: boolean;
  }>;
}

export const MAX_LANGUAGE_PROVIDERS = 100;
export const MAX_LANGUAGE_MODELS = 500;
export const MAX_LANGUAGE_HEADERS = 32;
export const MAX_LANGUAGE_URL = 2048;
export const MAX_LANGUAGE_PROVIDER_NAME = 120;
export const MAX_LANGUAGE_MODEL_NAME = 256;
export const MAX_LANGUAGE_MODEL_ID = 256;
export const MAX_LANGUAGE_HEADER_VALUE = 4096;

const reservedHeaders = new Set([
  '__proto__', 'authorization', 'constructor', 'connection', 'content-encoding', 'content-length', 'content-type', 'cookie', 'expect', 'forwarded',
  'host', 'keep-alive', 'origin', 'referer', 'x-original-host', 'x-http-method-override', 'x-method-override', 'set-cookie', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'user-agent',
  'via',
]);

export function normalizeLanguageHeaderName(name: string) {
  const key = name.trim().toLowerCase();
  if (key.length <= 128 && /^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(key) && !reservedHeaders.has(key) &&
      !/^(proxy-|sec-|x-forwarded-|x-stainless-|x-openai-)/.test(key)) return key;
}

export function normalizeLanguageHeaderValue(value: string) {
  if (value.length <= MAX_LANGUAGE_HEADER_VALUE && /^[\t\x20-\x7e\x80-\xff]*$/.test(value))
    return value.replace(/^[ \t]+|[ \t]+$/g, '');
}
