import { normalizeOutboundTarget } from '../network/outbound-headers.js';

export const WebSearchSettingsChannel = 'plugins:web-search-settings';
export const webFetchToolName = 'web_fetch';

export const WebFetchMode = {
  Direct: 'direct',
  Service: 'service',
  Off: 'off',
} as const;
export type WebFetchMode = (typeof WebFetchMode)[keyof typeof WebFetchMode];

export interface WebSearchEndpoints {
  searchEndpoint: string;
  fetchEndpoint: string;
}

export interface WebSearchConfiguration extends WebSearchEndpoints {
  fetchMode: WebFetchMode;
}

export interface WebSearchSettings extends WebSearchConfiguration {
  enabled: boolean;
  hasSearchApiKey: boolean;
  hasFetchApiKey: boolean;
}

export interface WebSearchUpdate extends WebSearchConfiguration {
  searchApiKey?: string;
  fetchApiKey?: string;
}

export type WebSearchChange = WebSearchUpdate | { type: 'setEnabled'; enabled: boolean };

export interface WebSearchLaunch {
  search?: { endpoint: string; apiKey?: string };
  fetch?: { kind: typeof WebFetchMode.Direct } | { kind: typeof WebFetchMode.Service; endpoint: string; apiKey?: string };
}

export const maxWebSearchApiKeyLength = 4096;
export const webSearchDefaults: Readonly<WebSearchConfiguration & { enabled: boolean }> = {
  searchEndpoint: '', fetchEndpoint: '', fetchMode: WebFetchMode.Direct, enabled: true,
};

export function hasWebProvider(settings: WebSearchConfiguration) {
  return settings.searchEndpoint !== '' || settings.fetchMode !== WebFetchMode.Off;
}

export function isWebFetchMode(value: unknown): value is WebFetchMode {
  return value === WebFetchMode.Direct || value === WebFetchMode.Service || value === WebFetchMode.Off;
}

export function validateWebFetchMode(value: unknown, endpoint: string): WebFetchMode {
  if (!isWebFetchMode(value) || (value === WebFetchMode.Service) !== !!endpoint)
    throw new Error('Invalid web fetch provider');
  return value;
}

export function validateWebSearchEndpoints(input: unknown): WebSearchEndpoints {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid web search settings');
  const { searchEndpoint, fetchEndpoint } = input as WebSearchEndpoints;
  return { searchEndpoint: validateWebSearchEndpoint(searchEndpoint), fetchEndpoint: validateWebSearchEndpoint(fetchEndpoint) };
}

export function validateWebSearchEndpoint(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid web service endpoint');
  const url = value.trim();
  if (!url) return '';
  if (!normalizeOutboundTarget(url)) throw new Error('Invalid web service endpoint');
  return new URL(url).href;
}

export function normalizeWebSearchApiKey(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > maxWebSearchApiKeyLength) return;
  const key = value.trim();
  if (/^[!-~]*$/u.test(key)) return key;
}
