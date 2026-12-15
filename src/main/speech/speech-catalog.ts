import { readFileSync } from 'node:fs';
import { safeStorage } from 'electron';

import {
  speechInputLanguages, speechRecordingLimits,
  type SpeechCatalog, type SpeechChoice, type SpeechEndpoint, type SpeechKind,
  type SpeechModel, type SpeechProvider, type SpeechRouting, type SpeechSettings,
} from '../../shared/speech/speech.js';
import { normalizeSpeechBaseURL } from '../../shared/speech/speech-url.js';

const kinds = ['input', 'output'] as const;

type StoredProvider = Omit<SpeechProvider, 'hasKey'> & { encrypted?: string };
export type SpeechService = SpeechEndpoint & { encrypted?: string; language?: string };

interface StoredCatalog {
  version: 1;
  providers: Record<SpeechKind, StoredProvider[]>;
  routing: SpeechRouting;
}

function emptyCatalog(): StoredCatalog {
  return {
    version: 1,
    providers: { input: [], output: [] },
    routing: {
      input: { enabled: false }, output: { enabled: false },
      inputDeviceId: '', inputLanguage: '', maxRecordingSeconds: speechRecordingLimits.initial,
    },
  };
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid speech settings');
  return value as Record<string, unknown>;
}

function field(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /\p{Cc}/u.test(value))
    throw new Error('Invalid speech field');
  return value.trim();
}

function uniqueItems<T extends { id: string }>(value: unknown, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error('Invalid speech list');
  const items = value.map(parse);
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error('Duplicate speech entry');
  return items;
}

function parseModel(kind: SpeechKind, item: unknown): SpeechModel {
  const { id, model, name, voices } = record(item);
  const savedVoices = uniqueItems(voices, entry => {
    const { id, name } = record(entry);
    return { id: field(id), name: field(name) };
  });
  if (kind === 'input' && savedVoices.length) throw new Error('Invalid speech recognition model');
  return { id: field(id), model: field(model), name: field(name), voices: savedVoices };
}

function parseProvider(kind: SpeechKind, raw: Record<string, unknown>): Omit<StoredProvider, 'encrypted'> {
  const baseURL = normalizeSpeechBaseURL(kind, raw.baseURL);
  if (!baseURL) throw new Error('Invalid speech URL');
  const models = uniqueItems(raw.models, item => parseModel(kind, item));
  if (new Set(models.map(item => item.model)).size !== models.length) throw new Error('Duplicate speech model');
  return { id: field(raw.id), name: field(raw.name), baseURL, models };
}

function parseCiphertext(value: unknown) {
  if (value === undefined) return;
  if (typeof value !== 'string' || !value || value.length > 8192 || value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value))
    throw new Error('Invalid speech credential');
  return value;
}

function encryptKey(value: unknown) {
  if (typeof value !== 'string' || /[^\x20-\x7e]/.test(value) || value.length > 4096)
    throw new Error('Invalid speech credential');
  const key = value.trim();
  if (!key) return;
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
    throw new Error('Secure storage unavailable');
  return safeStorage.encryptString(key).toString('base64');
}

function parseChoice(kind: SpeechKind, raw: unknown): SpeechChoice {
  const { enabled, providerId, modelId, voice } = record(raw);
  if (typeof enabled !== 'boolean' || (kind === 'input' && voice !== undefined))
    throw new Error('Invalid speech selection');
  return {
    enabled,
    providerId: providerId === undefined ? undefined : field(providerId),
    modelId: modelId === undefined ? undefined : field(modelId),
    voice: voice === undefined ? undefined : field(voice),
  };
}

function selectedModel(providers: StoredProvider[], choice: SpeechChoice) {
  const provider = providers.find(item => item.id === choice.providerId);
  return { provider, model: provider?.models.find(item => item.id === choice.modelId) };
}

function reconcileChoice(providers: StoredProvider[], kind: SpeechKind, choice: SpeechChoice): SpeechChoice {
  const { provider, model } = selectedModel(providers, choice);
  if (!provider) return { enabled: false };
  if (!model) return { enabled: false, providerId: provider.id };
  if (kind === 'input') return choice;
  if (model.voices.some(item => item.id === choice.voice)) return choice;
  return { ...choice, enabled: false, voice: undefined };
}

function parseRouting(providers: StoredCatalog['providers'], raw: unknown): SpeechRouting {
  const { inputDeviceId, inputLanguage, maxRecordingSeconds, ...choices } = record(raw);
  if (typeof inputDeviceId !== 'string' || inputDeviceId.length > 256 || /\p{Cc}/u.test(inputDeviceId) ||
      typeof inputLanguage !== 'string' || !speechInputLanguages.some(language => language === inputLanguage) ||
      typeof maxRecordingSeconds !== 'number' ||
      !Number.isInteger(maxRecordingSeconds) || maxRecordingSeconds < speechRecordingLimits.min ||
      maxRecordingSeconds > speechRecordingLimits.max) throw new Error('Invalid speech preferences');
  const choiceFor = (kind: SpeechKind) => {
    const choice = parseChoice(kind, choices[kind]);
    const valid = reconcileChoice(providers[kind], kind, choice);
    if (choice.enabled !== valid.enabled || choice.providerId !== valid.providerId ||
        choice.modelId !== valid.modelId || choice.voice !== valid.voice) throw new Error('Invalid speech selection');
    return valid;
  };
  return { input: choiceFor('input'), output: choiceFor('output'), inputDeviceId, inputLanguage, maxRecordingSeconds };
}

function migrateInline(data: Record<string, unknown>): StoredCatalog {
  const catalog = emptyCatalog();
  if (Object.keys(data).some(key => !kinds.some(kind => kind === key))) throw new Error('Invalid speech configuration');
  for (const kind of kinds) {
    if (data[kind] === undefined) continue;
    const previous = record(data[kind]);
    const baseURL = normalizeSpeechBaseURL(kind, previous.baseURL);
    if (!baseURL) throw new Error('Invalid speech URL');
    const model = field(previous.model);
    const voice = kind === 'output' ? field(previous.voice) : undefined;
    const providerId = 'default';
    const modelId = 'default';
    catalog.providers[kind] = [{
      id: providerId, name: new URL(baseURL).host.slice(0, 256), baseURL, encrypted: parseCiphertext(previous.encrypted),
      models: [{ id: modelId, name: model, model, voices: voice ? [{ id: voice, name: voice }] : [] }],
    }];
    catalog.routing[kind] = { enabled: true, providerId, modelId, voice };
  }
  return catalog;
}

export function readSpeechCatalog(file: string): StoredCatalog {
  let content: string;
  try {
    content = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyCatalog();
    throw error;
  }
  const saved = record(JSON.parse(content));
  if (saved.version === undefined) return migrateInline(saved);
  if (saved.version !== 1) throw new Error('Unknown speech configuration');
  const data = record(saved.providers);
  const load = (kind: SpeechKind) => uniqueItems(data[kind], item => {
    const raw = record(item);
    return { ...parseProvider(kind, raw), encrypted: parseCiphertext(raw.encrypted) };
  });
  const providers = { input: load('input'), output: load('output') };
  return { version: 1, providers, routing: parseRouting(providers, saved.routing) };
}

export function editSpeechCatalog(catalog: StoredCatalog, raw: unknown): StoredCatalog {
  const { type, kind, provider, id, routing } = record(raw);
  if (type === 'route') return { ...catalog, routing: parseRouting(catalog.providers, routing) };
  if (kind !== 'input' && kind !== 'output') throw new Error('Invalid speech category');
  let list = catalog.providers[kind];
  if (type === 'save-provider') {
    const value = record(provider);
    const parsed = parseProvider(kind, value);
    const previous = list.find(item => item.id === parsed.id);
    const encrypted = value.apiKey !== undefined ? encryptKey(value.apiKey) :
      previous?.baseURL === parsed.baseURL ? previous.encrypted : undefined;
    const saved = { ...parsed, encrypted };
    list = previous ? list.map(item => item === previous ? saved : item) : [...list, saved];
  } else if (type === 'remove-provider') {
    const providerId = field(id);
    list = list.filter(item => item.id !== providerId);
  } else {
    throw new Error('Invalid speech action');
  }
  return {
    ...catalog,
    providers: { ...catalog.providers, [kind]: list },
    routing: { ...catalog.routing, [kind]: reconcileChoice(list, kind, catalog.routing[kind]) },
  };
}

export function resolveSpeechService(catalog: StoredCatalog, kind: SpeechKind): SpeechService | undefined {
  const choice = catalog.routing[kind];
  if (!choice.enabled) return;
  const { provider, model } = selectedModel(catalog.providers[kind], choice);
  if (!provider || !model) return;
  return {
    baseURL: provider.baseURL, model: model.model, voice: choice.voice, encrypted: provider.encrypted,
    language: kind === 'input' ? catalog.routing.inputLanguage : undefined,
  };
}

function currentSpeechSettings(catalog: StoredCatalog): SpeechSettings {
  const settings: SpeechSettings = {};
  for (const kind of kinds) {
    const service = resolveSpeechService(catalog, kind);
    if (service) settings[kind] = {
      baseURL: service.baseURL, model: service.model, voice: service.voice, hasKey: !!service.encrypted,
    };
  }
  return settings;
}

export function speechCatalogView(catalog: StoredCatalog): SpeechCatalog {
  const safe = (kind: SpeechKind) => catalog.providers[kind].map(({ encrypted, ...provider }) =>
    ({ ...provider, hasKey: !!encrypted }));
  return {
    providers: { input: safe('input'), output: safe('output') }, routing: catalog.routing,
    settings: currentSpeechSettings(catalog),
  };
}

export function speechRouteChanged(previous: StoredCatalog, next: StoredCatalog, kind: SpeechKind) {
  const identity = (catalog: StoredCatalog) => {
    const service = resolveSpeechService(catalog, kind);
    if (!service) return undefined;
    const { inputDeviceId, maxRecordingSeconds, [kind]: { providerId, modelId } } = catalog.routing;
    return JSON.stringify([providerId, modelId, service, kind === 'input' && { inputDeviceId, maxRecordingSeconds }]);
  };
  return identity(previous) !== identity(next);
}
