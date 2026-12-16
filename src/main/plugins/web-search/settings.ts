import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { safeStorage } from 'electron';

import { normalizeWebSearchApiKey, validateWebFetchMode, validateWebSearchEndpoints, WebFetchMode, webSearchDefaults,
  type WebSearchConfiguration, type WebSearchLaunch, type WebSearchSettings, type WebSearchUpdate } from '../../../shared/plugins/web-search.js';
import { mainLog } from '../../core/logging/logger.js';
import { writeDocument } from '../../storage/replace-file.js';

type Stored = WebSearchConfiguration & { encryptedSearchApiKey?: string; encryptedFetchApiKey?: string };
type Operation = keyof WebSearchLaunch;

function requireSecureStorage() {
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
    throw new Error('Secure storage unavailable for web service credentials');
}

function credentialScope(operation: Operation, endpoint: string) {
  return JSON.stringify(['web-service', operation, endpoint]);
}

function readStored(input: unknown): Stored {
  const endpoints = validateWebSearchEndpoints(input);
  const { fetchMode: savedMode, encryptedSearchApiKey, encryptedFetchApiKey } = input as Stored;
  const fetchMode = validateWebFetchMode(savedMode === undefined
    ? (endpoints.fetchEndpoint ? WebFetchMode.Service : WebFetchMode.Off)
    : savedMode, endpoints.fetchEndpoint);
  const valid = (value: unknown, endpoint: string) => value === undefined || (endpoint && typeof value === 'string' && !!value);
  if (!valid(encryptedSearchApiKey, endpoints.searchEndpoint) || !valid(encryptedFetchApiKey, endpoints.fetchEndpoint))
    throw new Error('Invalid stored web service credentials');
  return { ...endpoints, fetchMode, encryptedSearchApiKey, encryptedFetchApiKey };
}

function updateKey(operation: Operation, endpoint: string, value: unknown, previous?: string) {
  if (value === undefined) return previous;
  const key = normalizeWebSearchApiKey(value);
  if (key === undefined || (key && !endpoint)) throw new Error('Invalid web service credential');
  if (!key) return undefined;
  requireSecureStorage();
  return safeStorage.encryptString(credentialScope(operation, endpoint) + key).toString('base64');
}

function launchEndpoint(operation: Operation, endpoint: string, encrypted?: string) {
  if (!endpoint) return;
  if (!encrypted) return { endpoint };
  try {
    requireSecureStorage();
    const scope = credentialScope(operation, endpoint);
    const plaintext = safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
    const apiKey = plaintext.slice(scope.length);
    if (!plaintext.startsWith(scope) || !apiKey || normalizeWebSearchApiKey(apiKey) !== apiKey)
      throw new Error('Invalid web service credential');
    return { endpoint, apiKey };
  } catch {
    mainLog.warn('WebSearch', 'Could not prepare a saved web service credential', { operation });
  }
}

export async function loadWebSearchSettings(root: string) {
  const filename = resolve(root, 'web-search.json');
  let settings: Stored = { ...webSearchDefaults };
  try {
    settings = readStored(JSON.parse(await readFile(filename, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      settings = { ...webSearchDefaults, fetchMode: WebFetchMode.Off };
      mainLog.warn('WebSearch', 'Could not read saved settings');
    }
  }
  return {
    current(): WebSearchSettings {
      const { searchEndpoint, fetchEndpoint, fetchMode, encryptedSearchApiKey, encryptedFetchApiKey } = settings;
      return { searchEndpoint, fetchEndpoint, fetchMode, hasSearchApiKey: !!encryptedSearchApiKey, hasFetchApiKey: !!encryptedFetchApiKey };
    },
    launch(): WebSearchLaunch {
      const service = settings.fetchMode === WebFetchMode.Service
        ? launchEndpoint('fetch', settings.fetchEndpoint, settings.encryptedFetchApiKey) : undefined;
      return { search: launchEndpoint('search', settings.searchEndpoint, settings.encryptedSearchApiKey),
        fetch: settings.fetchMode === WebFetchMode.Direct ? { kind: WebFetchMode.Direct }
          : service && { kind: WebFetchMode.Service, ...service } };
    },
    async save(input: unknown) {
      const endpoints = validateWebSearchEndpoints(input);
      const { fetchMode: requestedMode, searchApiKey, fetchApiKey } = input as WebSearchUpdate;
      const { searchEndpoint, fetchEndpoint } = endpoints;
      const fetchMode = validateWebFetchMode(requestedMode, fetchEndpoint);
      const encryptedSearchApiKey = updateKey('search', searchEndpoint, searchApiKey,
        searchEndpoint && searchEndpoint === settings.searchEndpoint ? settings.encryptedSearchApiKey : undefined);
      const encryptedFetchApiKey = updateKey('fetch', fetchEndpoint, fetchApiKey,
        fetchEndpoint && fetchEndpoint === settings.fetchEndpoint ? settings.encryptedFetchApiKey : undefined);
      const next = { ...endpoints, fetchMode, encryptedSearchApiKey, encryptedFetchApiKey };
      if (Object.keys(next).every(key => next[key as keyof Stored] === settings[key as keyof Stored])) return false;
      await writeDocument(filename, JSON.stringify(next));
      settings = next;
      return true;
    },
  };
}
