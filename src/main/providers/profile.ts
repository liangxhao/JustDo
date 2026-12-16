import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { safeStorage } from 'electron';

import type { ModelChange, ModelInfo, ModelInput } from '../../shared/protocol.js';
import type { ProbeInput, ProbeResult } from '../../shared/providers/model-probe.js';
import {
  type LanguageCatalogChange, type LanguageModelEntry, type LanguageProvider, type LanguageProviderDraft,
  MAX_LANGUAGE_PROVIDERS, MAX_LANGUAGE_MODELS, MAX_LANGUAGE_HEADERS, MAX_LANGUAGE_URL, MAX_LANGUAGE_PROVIDER_NAME,
  MAX_LANGUAGE_MODEL_NAME, MAX_LANGUAGE_MODEL_ID, normalizeLanguageHeaderName, normalizeLanguageHeaderValue,
} from '../../shared/providers/language-models.js';
import { probeConnection } from './model-probe.js';
import { writeDocument } from '../storage/replace-file.js';
import { changeAssistants, readAssistants } from '../agents/assistants.js';
import type { Assistant } from '../../shared/agents/assistants.js';

type ModelSettings = Pick<ModelInput, 'execution' | 'askEnabled' | 'drawEnabled' | 'todoEnabled'>;
type StoredModel = LanguageModelEntry & ModelSettings & { assistantId?: string };
type StoredProvider = Omit<LanguageProvider, 'hasKey' | 'models'> & {
  models: StoredModel[];
  encryptedKey?: string;
  encryptedHeaders?: string;
};
type Connection = ModelInput & { headers?: Record<string, string> };
type LegacyProfile = Omit<ModelInput, 'apiKey' | 'id'> & { id: string; encryptedKey?: string; assistantId?: string };

function normalizedText(value: string, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value))
    throw new Error('Invalid model configuration');
  return value.trim();
}

function normalizeURL(value: string) {
  if (typeof value !== 'string' || value.length > MAX_LANGUAGE_URL || /[\p{Cc}\p{Cf}]/u.test(value))
    throw new Error('Invalid model URL');
  const url = URL.parse(value.trim());
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Invalid model URL');
  const normalized = url.href.replace(/\/+$/, '');
  if (normalized.length > MAX_LANGUAGE_URL) throw new Error('Invalid model URL');
  return normalized;
}

export function isLoopback(baseURL: string) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname);
}

function normalizeKey(value?: string) {
  if (value === undefined) return;
  if (typeof value !== 'string' || value.length > 16384 || /[\p{Cc}\p{Cf}]/u.test(value))
    throw new Error('Invalid model credential');
  return value.trim() || undefined;
}

function seal(value: string) {
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
    throw new Error('Credential storage unavailable');
  return safeStorage.encryptString(value).toString('base64');
}

function openSecret(value?: string) {
  return value ? safeStorage.decryptString(Buffer.from(value, 'base64')) : undefined;
}

function validateSettings({ execution, askEnabled, drawEnabled, todoEnabled }: ModelSettings): ModelSettings {
  if ([askEnabled, drawEnabled, todoEnabled].some(value => value !== undefined && typeof value !== 'boolean'))
    throw new Error('Invalid tool settings');
  if (execution === undefined)
    return { askEnabled: askEnabled !== false, drawEnabled: drawEnabled !== false, todoEnabled: todoEnabled === true };
  if (!execution || typeof execution !== 'object' || Array.isArray(execution)) throw new Error('Invalid execution settings');
  const { contextWindow, imageInput, timeoutSeconds, instructions, workspaceAccess } = execution;
  if ((contextWindow !== undefined && (!Number.isInteger(contextWindow) || contextWindow < 1024 || contextWindow > 10000000)) ||
      (imageInput !== undefined && typeof imageInput !== 'boolean') ||
      (timeoutSeconds !== undefined && (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > 3600)) ||
      (instructions !== undefined && (typeof instructions !== 'string' || instructions.length > 4000 || instructions.includes('\0'))) ||
      (workspaceAccess !== undefined && !['read', 'edit', 'command'].includes(workspaceAccess)))
    throw new Error('Invalid execution settings');
  return { execution: { contextWindow, imageInput, timeoutSeconds, instructions: instructions?.trim() || undefined, workspaceAccess },
    askEnabled: askEnabled !== false, drawEnabled: drawEnabled !== false, todoEnabled: todoEnabled === true };
}

function parseConnection(value: ModelInput & { headers?: Record<string, string> }): Connection {
  const baseURL = normalizeURL(value.baseURL);
  const apiKey = normalizeKey(value.apiKey);
  if (!apiKey && !isLoopback(baseURL)) throw new Error('Model credential required');
  return { baseURL, apiKey, model: normalizedText(value.model, MAX_LANGUAGE_MODEL_ID), headers: value.headers, ...validateSettings(value) };
}

function headerPatch(patch: LanguageProviderDraft['headers']): Map<string, string | null> {
  if (patch === undefined) return new Map();
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid model headers');
  const entries = Object.entries(patch);
  // A full replace can delete the old list and add the new one in the same patch.
  if (entries.length > MAX_LANGUAGE_HEADERS * 2) throw new Error('Too many model headers');
  const result = new Map<string, string | null>();
  for (const [key, value] of entries) {
    const name = normalizeLanguageHeaderName(key);
    const normalized = typeof value === 'string' ? normalizeLanguageHeaderValue(value) : value === null ? null : undefined;
    if (!name || normalized === undefined || result.has(name)) throw new Error('Invalid model header');
    result.set(name, normalized);
  }
  return result;
}

function mergeHeaders(current: StoredProvider | undefined, patch: Map<string, string | null>) {
  let old = new Map<string, string | null>();
  if (current?.headerNames.some(name => !patch.has(name))) {
    try { old = headerPatch(JSON.parse(openSecret(current.encryptedHeaders) ?? '{}')); }
    catch { throw new Error('Headers unavailable'); }
  }
  const entries = new Map<string, string>();
  for (const name of current?.headerNames ?? []) {
    if (patch.has(name)) continue;
    const value = old.get(name);
    if (typeof value !== 'string') throw new Error('Headers unavailable');
    entries.set(name, value);
  }
  for (const [name, value] of patch) {
    if (value !== null) entries.set(name, value);
  }
  if (entries.size > MAX_LANGUAGE_HEADERS) throw new Error('Too many model headers');
  if (!entries.size) return;
  const headers = Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b, 'en')));
  // The Host receives these headers in one Windows-compatible environment value.
  if (JSON.stringify(headers).length > 24 * 1024) throw new Error('Model headers are too large');
  return headers;
}

function unlock(provider: StoredProvider, model: StoredModel) {
  const apiKey = openSecret(provider.encryptedKey);
  if (provider.encryptedKey && !apiKey?.trim()) throw new Error('Credential unavailable');
  return parseConnection({ ...model, baseURL: provider.baseURL, apiKey, headers: mergeHeaders(provider, new Map()) });
}

function findModel(providers: StoredProvider[], id?: string) {
  if (id === undefined) return;
  for (const provider of providers) {
    const model = provider.models.find(row => row.id === id);
    if (model) return { provider, model };
  }
}

function firstEnabled(providers: StoredProvider[]) {
  for (const provider of providers) {
    const canConnect = provider.encryptedKey || isLoopback(provider.baseURL);
    const model = provider.enabled && canConnect && provider.models.find(row => row.enabled);
    if (model) return model.id;
  }
}

function checkedId(value: string) {
  return normalizedText(value, 128);
}

function validateEntry(row: LanguageModelEntry): Omit<LanguageModelEntry, 'execution'> {
  if (typeof row?.enabled !== 'boolean') throw new Error('Invalid model entry');
  return { id: checkedId(row.id), name: normalizedText(row.name, MAX_LANGUAGE_MODEL_NAME),
    model: normalizedText(row.model, MAX_LANGUAGE_MODEL_ID), enabled: row.enabled };
}

function validateProvider(row: Omit<LanguageProvider, 'hasKey' | 'headerNames'>) {
  if (typeof row?.enabled !== 'boolean' || !Array.isArray(row.models) || row.models.length > MAX_LANGUAGE_MODELS)
    throw new Error('Invalid model provider');
  return { id: checkedId(row.id), name: normalizedText(row.name, MAX_LANGUAGE_PROVIDER_NAME),
    baseURL: normalizeURL(row.baseURL), enabled: row.enabled };
}

function validateCatalog(providers: StoredProvider[]) {
  if (providers.length > MAX_LANGUAGE_PROVIDERS) throw new Error('Too many model providers');
  const providerIds = new Set<string>();
  const modelIds = new Set<string>();
  for (const provider of providers) {
    if (providerIds.has(provider.id)) throw new Error('Duplicate provider');
    providerIds.add(provider.id);
    const modelNames = new Set<string>();
    for (const model of provider.models) {
      if (modelIds.has(model.id) || modelNames.has(model.model)) throw new Error('Duplicate model');
      modelIds.add(model.id);
      modelNames.add(model.model);
    }
  }
}

function readProviders(value: unknown, assistants: Assistant[]) {
  if (!Array.isArray(value) || value.length > MAX_LANGUAGE_PROVIDERS) throw new Error('Invalid model providers');
  const providers: StoredProvider[] = value.map((row: StoredProvider) => {
    const provider = validateProvider(row);
    const { encryptedKey, encryptedHeaders, headerNames } = row;
    if ((encryptedKey !== undefined && typeof encryptedKey !== 'string') ||
        (encryptedHeaders !== undefined && typeof encryptedHeaders !== 'string') ||
        !Array.isArray(headerNames) || headerNames.length > MAX_LANGUAGE_HEADERS ||
        new Set(headerNames).size !== headerNames.length ||
        headerNames.some(name => typeof name !== 'string' || normalizeLanguageHeaderName(name) !== name) ||
        !!encryptedHeaders !== !!headerNames.length) throw new Error('Invalid model credentials');
    const models = row.models.map(model => {
      const assistantId = model.assistantId;
      if (assistantId !== undefined && !assistants.some(item => item.id === assistantId && !item.archived))
        throw new Error('Invalid assistant selection');
      return { ...validateEntry(model), ...validateSettings(model), assistantId };
    });
    return { ...provider, models, encryptedKey, encryptedHeaders, headerNames };
  });
  validateCatalog(providers);
  return providers;
}

function readLegacyProviders(rows: LegacyProfile[], assistants: Assistant[]) {
  return readProviders(rows.map(({ id, baseURL, model, encryptedKey, assistantId, ...settings }) => {
    if (!encryptedKey && !isLoopback(normalizeURL(baseURL))) throw new Error('Model credential required');
    return { id, name: String(model).slice(0, MAX_LANGUAGE_PROVIDER_NAME), baseURL, enabled: true, headerNames: [], encryptedKey,
      models: [{ id, model, name: model, enabled: true, assistantId, ...settings }] };
  }), assistants);
}

function publicModel(model: StoredModel): LanguageModelEntry {
  const { id, name, model: route, enabled } = model;
  const imageInput = model.execution?.imageInput;
  return { id, name, model: route, enabled, ...(imageInput === undefined ? {} : { execution: { imageInput } }) };
}

function publicProvider(provider: StoredProvider): LanguageProvider {
  const { id, name, baseURL, enabled, encryptedKey, headerNames, models } = provider;
  return { id, name, baseURL, enabled, hasKey: !!encryptedKey, headerNames: [...headerNames], models: models.map(publicModel) };
}

export class ModelProfile {
  private assistants: Assistant[] = [];
  private providers: StoredProvider[] = [];
  private activeId?: string;
  private value?: Connection;
  private folder?: string;
  private browserEnabled = true;
  private readonly filename: string;
  readonly fromEnv: boolean;

  constructor(root: string, env: NodeJS.ProcessEnv, private readonly defaultWorkspace?: string) {
    this.filename = resolve(root, 'model.json');
    this.folder = defaultWorkspace;
    const { HARNESS_BASE_URL, HARNESS_MODEL, HARNESS_API_KEY, HARNESS_IMAGE_INPUT } = env;
    this.fromEnv = [HARNESS_BASE_URL, HARNESS_MODEL, HARNESS_API_KEY].some(value => value !== undefined);
    if (this.fromEnv) {
      this.browserEnabled = env.HARNESS_BROWSER === '1';
      this.value = parseConnection({
        baseURL: HARNESS_BASE_URL ?? '', model: HARNESS_MODEL ?? '', apiKey: HARNESS_API_KEY,
        execution: HARNESS_IMAGE_INPUT === '1' ? { imageInput: true } : undefined,
      });
    } else if (existsSync(this.filename)) {
      const saved = JSON.parse(readFileSync(this.filename, 'utf8'));
      this.assistants = readAssistants(saved.assistants);
      this.browserEnabled = saved.browserEnabled !== false;
      if (saved.providers !== undefined) {
        this.providers = readProviders(saved.providers, this.assistants);
        this.activeId = saved.activeId;
      } else {
        const rows = Array.isArray(saved.profiles) ? saved.profiles : [{ ...saved, id: randomUUID() }];
        this.providers = readLegacyProviders(rows, this.assistants);
        this.activeId = saved.activeId ?? rows[0]?.id;
      }
      const active = findModel(this.providers, this.activeId);
      if (this.activeId !== undefined && (!active?.provider.enabled || !active.model.enabled)) throw new Error('Unknown profile');
      // An unavailable credential leaves the selected model offline and repairable.
      if (active) {
        try { this.value = unlock(active.provider, active.model); } catch { this.value = undefined; }
      }
    }
  }

  private get assistant() {
    const id = findModel(this.providers, this.activeId)?.model.assistantId;
    return this.assistants.find(item => item.id === id && !item.archived);
  }

  get workspace() {
    return this.value ? this.folder : undefined;
  }

  get drawEnabled() {
    return this.value?.drawEnabled !== false;
  }

  info(): ModelInfo {
    return {
      workspace: this.workspace, defaultWorkspace: this.defaultWorkspace,
      assistants: this.assistants, assistantId: this.assistant?.id, activeId: this.activeId,
      providers: this.providers.map(publicProvider),
      model: this.value?.model ?? '', baseURL: this.value?.baseURL ?? '',
      execution: this.value?.execution,
      hasKey: !!this.value?.apiKey, fromEnv: this.fromEnv,
      askEnabled: this.value?.askEnabled !== false,
      drawEnabled: this.drawEnabled,
      browserEnabled: this.browserEnabled,
      todoEnabled: !!this.value?.todoEnabled,
    };
  }

  async probe(value: unknown, fetcher: typeof fetch = fetch): Promise<ProbeResult> {
    const input = value as ProbeInput;
    if (this.fromEnv || !input || !['list', 'test'].includes(input.action)) return { error: 'invalid' };
    try {
      const profile = findModel(this.providers, input.id);
      const providerId = input.providerId !== undefined ? checkedId(input.providerId) : undefined;
      const provider = providerId === undefined ? profile?.provider : this.providers.find(row => row.id === providerId);
      if (input.id !== undefined && (!profile || profile.provider !== provider)) return { error: 'invalid' };
      const baseURL = normalizeURL(input.baseURL);
      const current = provider?.baseURL === baseURL ? provider : undefined;
      const apiKey = current && input.apiKey === undefined ? openSecret(current.encryptedKey) : input.apiKey;
      const headers = mergeHeaders(current, headerPatch(input.headers));
      const connection = parseConnection({ baseURL, model: input.action === 'list' ? 'list' : input.model, apiKey, headers });
      return await probeConnection(input.action, connection.baseURL, connection.model, connection.apiKey, connection.headers, fetcher);
    } catch {
      return { error: 'invalid' };
    }
  }

  private async saveCatalog(input: LanguageCatalogChange) {
    if (!Array.isArray(input.providers) || input.providers.length > MAX_LANGUAGE_PROVIDERS) throw new Error('Invalid model catalog');
    const providers: StoredProvider[] = input.providers.map(row => {
      const provider = validateProvider(row);
      const previous = this.providers.find(item => item.id === provider.id);
      const matched = previous?.baseURL === provider.baseURL ? previous : undefined;
      const key = normalizeKey(row.apiKey);
      const encryptedKey = row.apiKey === undefined ? matched?.encryptedKey : key && seal(key);
      const patch = headerPatch(row.headers);
      const headers = patch.size ? mergeHeaders(matched, patch) : undefined;
      const encryptedHeaders = patch.size ? headers && seal(JSON.stringify(headers)) : matched?.encryptedHeaders;
      const headerNames = patch.size ? Object.keys(headers ?? {}) : matched?.headerNames ?? [];
      const models = row.models.map(entry => {
        const model = validateEntry(entry);
        const old = previous?.models.find(item => item.id === model.id);
        const sameRoute = !!matched && old?.model === model.model;
        const assistantId = sameRoute ? old.assistantId : undefined;
        const imageInput = validateSettings(entry).execution?.imageInput ?? (sameRoute ? old.execution?.imageInput : undefined);
        const execution = old?.execution || imageInput !== undefined ? { ...old?.execution, imageInput } : undefined;
        const policy = validateSettings({ ...old, execution });
        return { ...model, ...policy, todoEnabled: !!old?.todoEnabled, assistantId };
      });
      return { ...provider, encryptedKey, encryptedHeaders, headerNames, models };
    });
    validateCatalog(providers);
    return this.commit(providers, input.activeId);
  }

  save(input: ModelChange) {
    if (this.fromEnv) throw new Error('Model is configured by environment');
    if (!input || typeof input !== 'object') throw new Error('Invalid configuration');
    if ('type' in input && input.type === 'languageCatalog') return this.saveCatalog(input);
    if ('type' in input && input.type === 'browserControl') {
      if (typeof input.enabled !== 'boolean') throw new Error('Invalid Browser Control setting');
      if (this.browserEnabled === input.enabled) return false;
      return this.commit(this.providers, this.activeId, this.assistants, input.enabled);
    }
    const current = findModel(this.providers, input.id);
    if (input.id !== undefined && !current) throw new Error('Unknown profile');
    if ('type' in input) {
      if (!current) throw new Error('Unknown profile');
      if (input.type === 'assistant') {
        if (current.model.id !== this.activeId || !this.value) throw new Error('Inactive model');
        const assistants = changeAssistants(this.assistants, input);
        const { action, target } = input;
        const providers = this.providers.map(provider => ({ ...provider, models: provider.models.map(row => {
          if (action === 'select' && row === current.model) return { ...row, assistantId: target || undefined };
          if (action === 'archive' && row.assistantId === target) return { ...row, assistantId: undefined };
          return row;
        }) }));
        return this.commit(providers, current.model.id, assistants);
      }
      if (input.type === 'activate') return this.commit(this.providers, current.model.id);
      if (input.type !== 'remove') throw new Error('Invalid action');
      const providers = this.providers.map(provider => provider !== current.provider ? provider : {
        ...provider, models: provider.models.filter(model => model !== current.model),
      }).filter(provider => provider.id !== current.provider.id || provider.models.length);
      return this.commit(providers, current.model.id === this.activeId ? firstEnabled(providers) : this.activeId);
    }
    const baseURL = normalizeURL(input.baseURL);
    const model = normalizedText(input.model, MAX_LANGUAGE_MODEL_ID);
    const sameURL = current?.provider.baseURL === baseURL;
    const sameRoute = sameURL && current.model.model === model;
    const key = normalizeKey(input.apiKey);
    const encryptedKey = input.apiKey === undefined && sameURL ? current.provider.encryptedKey : key && seal(key);
    const id = current?.model.id ?? randomUUID();
    const previousExecution = current?.model.execution;
    const entry = {
      id, model, name: current?.model.model === model ? current.model.name : model, enabled: true,
      ...validateSettings({ ...input, todoEnabled: input.todoEnabled ?? current?.model.todoEnabled,
        execution: input.execution ?? (previousExecution && {
          ...previousExecution, imageInput: sameRoute ? previousExecution.imageInput : undefined,
        }) }),
      assistantId: sameRoute ? current.model.assistantId : undefined,
    };
    const provider: StoredProvider = {
      id: current?.provider.id ?? id, name: current?.provider.name ?? model.slice(0, MAX_LANGUAGE_PROVIDER_NAME),
      baseURL, enabled: true, encryptedKey, encryptedHeaders: sameURL ? current.provider.encryptedHeaders : undefined,
      headerNames: sameURL ? current.provider.headerNames : [],
      models: current ? current.provider.models.map(row => row === current.model ? entry : row) : [entry],
    };
    const providers = current ? this.providers.map(row => row === current.provider ? provider : row) : [...this.providers, provider];
    validateCatalog(providers);
    return this.commit(providers, id);
  }

  private async commit(providers: StoredProvider[], activeId?: string, assistants = this.assistants,
    browserEnabled = this.browserEnabled) {
    const active = findModel(providers, activeId);
    if (activeId !== undefined && (!active?.provider.enabled || !active.model.enabled)) throw new Error('Inactive model');
    const previous = findModel(this.providers, this.activeId);
    const selectionChanged = this.activeId !== activeId;
    const routeChanged = selectionChanged || active?.provider.id !== previous?.provider.id ||
      active?.provider.baseURL !== previous?.provider.baseURL || active?.model.model !== previous?.model.model ||
      active?.provider.encryptedKey !== previous?.provider.encryptedKey || active?.provider.encryptedHeaders !== previous?.provider.encryptedHeaders;
    const policyChanged = !!active && !!previous &&
      JSON.stringify(validateSettings(active.model)) !== JSON.stringify(validateSettings(previous.model));
    const role = assistants.find(item => item.id === active?.model.assistantId);
    const assistantChanged = role?.id !== this.assistant?.id || role?.instructions !== this.assistant?.instructions;
    const next = active && (routeChanged || policyChanged ? unlock(active.provider, active.model) : this.value);
    const partitionChanged = selectionChanged || this.value?.baseURL !== next?.baseURL || this.value?.model !== next?.model ||
      this.value?.apiKey !== next?.apiKey || JSON.stringify(this.value?.headers) !== JSON.stringify(next?.headers);
    const browserChanged = this.browserEnabled !== browserEnabled;
    await writeDocument(this.filename, JSON.stringify({ providers, activeId, assistants, browserEnabled }));
    this.browserEnabled = browserEnabled;
    this.assistants = assistants;
    if (partitionChanged && this.folder !== undefined) this.folder = this.defaultWorkspace;
    this.activeId = activeId;
    this.providers = providers;
    this.value = next;
    return partitionChanged || policyChanged || assistantChanged || browserChanged;
  }

  selectFolder(folder?: string) {
    if (!this.value) throw new Error('Model required');
    this.folder = folder;
  }

  partition(includeWorkspace = true) {
    if (!this.value) return;
    const { apiKey, model, baseURL, headers } = this.value;
    const identity: unknown[] = includeWorkspace && this.folder ? [baseURL, model, this.folder] : [baseURL, model];
    if (this.assistant) identity.push({ assistantId: this.assistant.id });
    if (headers) identity.push({ headers });
    return createHmac('sha256', apiKey ?? '').update(JSON.stringify(identity)).digest('hex');
  }

  subagentRoute(subagentModelId?: string | null) {
    const active = findModel(this.providers, this.activeId);
    const subagent = subagentModelId && active?.provider.models.find(row => row.id === subagentModelId && row.enabled);
    return subagent && subagent.model !== this.value?.model
      ? JSON.stringify({ model: subagent.model, contextWindow: subagent.execution?.contextWindow,
        imageInput: subagent.execution?.imageInput }) : undefined;
  }

  launch(harness: string, subagentModelId?: string | null) {
    const partition = this.partition();
    if (!this.value || !partition) return;
    const { apiKey, model, baseURL, headers } = this.value;
    return {
      directory: resolve(harness, 'profiles', partition),
      env: {
        HARNESS_MODEL: model, HARNESS_BASE_URL: baseURL,
        HARNESS_MODEL_HEADERS: headers && JSON.stringify(headers),
        HARNESS_EXECUTION: JSON.stringify(this.value.execution ?? {}),
        HARNESS_SUBAGENT_MODEL: this.subagentRoute(subagentModelId),
        HARNESS_ROLE: this.assistant?.instructions ?? '',
        HARNESS_WORKSPACE: this.folder ?? '',
        HARNESS_ASK: this.value.askEnabled === false ? '0' : '1',
        HARNESS_BROWSER: this.browserEnabled ? '1' : '0',
        HARNESS_TODO: this.value.todoEnabled ? '1' : '0',
        HARNESS_DRAWIO: this.value.drawEnabled === false ? '0' : '1',
        // The adapter requires a nonempty bearer value even on unauthenticated loopback.
        HARNESS_API_KEY: apiKey || randomUUID(),
      },
    };
  }
}
