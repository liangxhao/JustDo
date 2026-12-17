import { createHash, createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { safeStorage } from 'electron';

import type { ModelChange, ModelInfo, ModelInput } from '../../shared/protocol.js';
import type { ProbeInput, ProbeResult } from '../../shared/providers/model-probe.js';
import { parseModelExecution, projectModelExecution } from '../../shared/providers/model-execution.js';
import type { ExternalProviderBootstrap } from '../../shared/providers/external-models.js';
import {
  type LanguageCatalogChange, type LanguageModelEntry, type LanguageProvider, type LanguageProviderDraft,
  MAX_LANGUAGE_PROVIDERS, MAX_LANGUAGE_MODELS, MAX_LANGUAGE_HEADERS, MAX_LANGUAGE_URL, MAX_LANGUAGE_PROVIDER_NAME,
  MAX_LANGUAGE_MODEL_NAME, MAX_LANGUAGE_MODEL_ID, normalizeLanguageHeaderName, normalizeLanguageHeaderValue,
} from '../../shared/providers/language-models.js';
import { probeConnection } from './model-probe.js';
import { writeDocument } from '../storage/replace-file.js';
import { changeAssistants, readAssistants } from '../agents/assistants.js';
import type { Assistant } from '../../shared/agents/assistants.js';

type ModelSettings = Pick<ModelInput, 'execution'>;
type StoredModel = Omit<LanguageModelEntry, 'execution'> & ModelSettings & { assistantId?: string };
type StoredProvider = Omit<LanguageProvider, 'hasKey' | 'models'> & {
  models: StoredModel[];
  encryptedKey?: string;
  encryptedHeaders?: string;
};
type Connection = ModelInput & { headers?: Record<string, string> };
type LegacyProfile = Omit<ModelInput, 'apiKey' | 'id'> & { id: string; encryptedKey?: string; assistantId?: string };

export type ModelScopeSelection = { cwd: string | null } & (
  { kind: 'model'; modelId: string; authorityHash?: string } | { kind: 'environment' }
);

type ExposedModel = { id: string; name: string; isDefault: boolean; inputModalities: Array<'text' | 'image'> };
type ScopedLaunch = {
  scope: string;
  directory: string;
  env: ReturnType<typeof hostEnvironment> & { HARNESS_REPLACEMENT_PROFILE?: '1' };
  modelProviders: ExternalProviderBootstrap[];
  externalModels: ExposedModel[];
};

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

function validateSettings({ execution }: ModelSettings): ModelSettings {
  if (execution === undefined) return {};
  const attributes = parseModelExecution(execution);
  const { timeoutSeconds, instructions, workspaceAccess } = execution;
  if ((timeoutSeconds !== undefined && (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > 3600)) ||
      (instructions !== undefined && (typeof instructions !== 'string' || instructions.length > 4000 || instructions.includes('\0'))) ||
      (workspaceAccess !== undefined && !['read', 'edit', 'command'].includes(workspaceAccess)))
    throw new Error('Invalid execution settings');
  const settings = {
    ...attributes,
    ...(timeoutSeconds !== undefined && { timeoutSeconds }),
    ...(instructions?.trim() && { instructions: instructions.trim() }),
    ...(workspaceAccess !== undefined && { workspaceAccess }),
  };
  return Object.keys(settings).length ? { execution: settings } : {};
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
  const execution = projectModelExecution(model.execution);
  return { id, name, model: route, enabled, ...(execution && { execution }) };
}

function publicProvider(provider: StoredProvider): LanguageProvider {
  const { id, name, baseURL, enabled, encryptedKey, headerNames, models } = provider;
  return { id, name, baseURL, enabled, hasKey: !!encryptedKey, headerNames: [...headerNames], models: models.map(publicModel) };
}

function hostPolicy(model: ModelSettings) {
  const { timeoutSeconds, instructions, workspaceAccess } = model.execution ?? {};
  return [timeoutSeconds, instructions, workspaceAccess];
}

function compatibleProviders(providers: StoredProvider[], id?: string) {
  const active = findModel(providers, id);
  if (!active) return [];
  const settings = JSON.stringify(hostPolicy(active.model));
  return providers.flatMap(provider => {
    if (!provider.enabled || (!provider.encryptedKey && !isLoopback(provider.baseURL))) return [];
    const models = provider.models.filter(model => model.enabled && model.assistantId === active.model.assistantId &&
      JSON.stringify(hostPolicy(model)) === settings);
    return models.length ? [{ provider, models, primary: provider === active.provider }] : [];
  });
}

function externalRoutingIdentity(providers: StoredProvider[], id?: string) {
  return JSON.stringify(compatibleProviders(providers, id).map(({ provider, models }) => [
    provider.id, provider.baseURL, provider.encryptedKey, provider.encryptedHeaders,
    models.map(row => [row.id, row.model, projectModelExecution(row.execution)]),
  ]));
}

const externalRefPrefix = 'catalog:';

function replacementRouteRevision(connection: Connection, model: StoredModel) {
  return createHmac('sha256', connection.apiKey ?? '').update(JSON.stringify([
    'replacement-model', connection.baseURL, model.model, connection.headers ?? null, projectModelExecution(model.execution),
  ])).digest('hex');
}

function providerRoutes(provider: StoredProvider, models: StoredModel[], primary: boolean, activeId?: string,
  connection?: Connection, replacement = false): ExternalProviderBootstrap {
  return {
    id: provider.id, primary, baseURL: provider.baseURL,
    apiKey: !primary && connection ? connection.apiKey ?? randomUUID() : undefined,
    headers: primary ? undefined : connection?.headers,
    models: models.map(row => {
      const execution = projectModelExecution(row.execution);
      return {
        ref: !replacement && primary && !row.model.startsWith(externalRefPrefix) ? row.model : externalRefPrefix + row.id,
        model: row.model, name: row.name, execution, imageInput: execution?.imageInput, isDefault: row.id === activeId,
        ...(replacement && connection && { revision: replacementRouteRevision(connection, row) }),
      };
    }),
  };
}

function launchProviders(providers: StoredProvider[], id?: string): ExternalProviderBootstrap[] {
  return compatibleProviders(providers, id).flatMap(({ provider, models, primary }) => {
    let connection: Connection | undefined;
    if (!primary) {
      // An unavailable secondary credential does not disable the selected provider.
      try { connection = unlock(provider, models[0]); } catch { return []; }
    }
    return [providerRoutes(provider, models, primary, id, connection)];
  });
}

function exposeModels(routes: readonly ExternalProviderBootstrap[], providers: readonly StoredProvider[]): ExposedModel[] {
  const labels = new Map<string, number>();
  for (const { models } of routes) {
    for (const { name } of models) labels.set(name, (labels.get(name) ?? 0) + 1);
  }
  return routes.flatMap(provider => {
    const label = providers.find(row => row.id === provider.id)?.name;
    return provider.models.map(row => ({ id: row.ref,
      name: label && (labels.get(row.name) ?? 0) > 1 ? row.name + ' · ' + label : row.name, isDefault: row.isDefault,
      inputModalities: row.imageInput ? ['text', 'image'] : ['text'] }));
  });
}

function environmentModel(value: Connection): ExposedModel[] {
  return [{ id: value.model, name: value.model, isDefault: true,
    inputModalities: value.execution?.imageInput ? ['text', 'image'] : ['text'] }];
}

function scopeIdentity(value: Connection, folder?: string, assistant?: Assistant) {
  const { apiKey, model, baseURL, headers } = value;
  const identity: unknown[] = folder ? [baseURL, model, folder] : [baseURL, model];
  if (assistant) identity.push({ assistantId: assistant.id });
  if (headers) identity.push({ headers });
  return createHmac('sha256', apiKey ?? '').update(JSON.stringify(identity)).digest('hex');
}

function scopeAuthority(settings: ModelSettings, assistant: Assistant | undefined) {
  return createHash('sha256').update(JSON.stringify([
    hostPolicy(settings), assistant?.id ?? null, assistant?.instructions ?? '',
  ])).digest('hex');
}

function subagentRouteFor(model: string | undefined, provider: StoredProvider | undefined, subagentModelId?: string | null) {
  const subagent = subagentModelId && provider?.models.find(row => row.id === subagentModelId && row.enabled);
  return subagent && subagent.model !== model
    ? JSON.stringify({ model: subagent.model, ...projectModelExecution(subagent.execution) }) : undefined;
}

function hostEnvironment(value: Connection, folder: string | undefined, assistant?: Assistant, subagentRoute?: string) {
  const { apiKey, model, baseURL, headers } = value;
  return {
    HARNESS_MODEL: model, HARNESS_BASE_URL: baseURL,
    HARNESS_MODEL_HEADERS: headers && JSON.stringify(headers),
    HARNESS_EXECUTION: JSON.stringify(value.execution ?? {}),
    HARNESS_SUBAGENT_MODEL: subagentRoute,
    HARNESS_ROLE: assistant?.instructions ?? '',
    HARNESS_WORKSPACE: folder ?? '',
    // The adapter requires a nonempty bearer value even on unauthenticated loopback.
    HARNESS_API_KEY: apiKey || randomUUID(),
  };
}

export class ModelProfile {
  private assistants: Assistant[] = [];
  private providers: StoredProvider[] = [];
  private activeId?: string;
  private value?: Connection;
  private folder?: string;
  private modelRoutes?: ExternalProviderBootstrap[];
  private readonly filename: string;
  readonly fromEnv: boolean;

  constructor(root: string, env: NodeJS.ProcessEnv, private readonly defaultWorkspace?: string) {
    this.filename = resolve(root, 'model.json');
    this.folder = defaultWorkspace;
    const { HARNESS_BASE_URL, HARNESS_MODEL, HARNESS_API_KEY, HARNESS_IMAGE_INPUT } = env;
    this.fromEnv = [HARNESS_BASE_URL, HARNESS_MODEL, HARNESS_API_KEY].some(value => value !== undefined);
    if (this.fromEnv) {
      this.value = parseConnection({
        baseURL: HARNESS_BASE_URL ?? '', model: HARNESS_MODEL ?? '', apiKey: HARNESS_API_KEY,
        execution: HARNESS_IMAGE_INPUT === '1' ? { imageInput: true } : undefined,
      });
    } else if (existsSync(this.filename)) {
      const saved = JSON.parse(readFileSync(this.filename, 'utf8'));
      this.assistants = readAssistants(saved.assistants);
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
    return this.availableAssistant(id);
  }

  private availableAssistant(id?: string) {
    return this.assistants.find(item => item.id === id && !item.archived);
  }

  get workspace() {
    return this.value ? this.folder : undefined;
  }

  externalModels(): ExposedModel[] {
    if (!this.value) return [];
    return this.fromEnv ? environmentModel(this.value) : exposeModels(this.externalProviders(), this.providers);
  }

  externalProviders(): ExternalProviderBootstrap[] {
    if (!this.value) return [];
    // The active catalog is stable until settings change.
    return this.modelRoutes ??= launchProviders(this.providers, this.activeId);
  }

  info(): ModelInfo {
    return {
      workspace: this.workspace, defaultWorkspace: this.defaultWorkspace,
      assistants: this.assistants, assistantId: this.assistant?.id, activeId: this.activeId,
      providers: this.providers.map(publicProvider),
      model: this.value?.model ?? '', baseURL: this.value?.baseURL ?? '',
      execution: this.value?.execution,
      hasKey: !!this.value?.apiKey, fromEnv: this.fromEnv,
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
      const execution = input.action === 'test' ? parseModelExecution(input.execution) : undefined;
      return await probeConnection(input.action, connection.baseURL, connection.model, connection.apiKey, connection.headers, fetcher, execution);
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
        const { timeoutSeconds, instructions, workspaceAccess } = old?.execution ?? {};
        const execution = {
          ...parseModelExecution(entry.execution),
          ...(timeoutSeconds !== undefined && { timeoutSeconds }),
          ...(instructions !== undefined && { instructions }),
          ...(workspaceAccess !== undefined && { workspaceAccess }),
        };
        return { ...model, ...(Object.keys(execution).length > 0 && { execution }), assistantId };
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
      ...validateSettings({ execution: input.execution ?? (previousExecution && {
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

  private async commit(providers: StoredProvider[], activeId?: string, assistants = this.assistants) {
    const active = findModel(providers, activeId);
    if (activeId !== undefined && (!active?.provider.enabled || !active.model.enabled)) throw new Error('Inactive model');
    const previous = findModel(this.providers, this.activeId);
    const selectionChanged = this.activeId !== activeId;
    const routeChanged = selectionChanged || active?.provider.id !== previous?.provider.id ||
      active?.provider.baseURL !== previous?.provider.baseURL || active?.model.model !== previous?.model.model ||
      active?.provider.encryptedKey !== previous?.provider.encryptedKey || active?.provider.encryptedHeaders !== previous?.provider.encryptedHeaders;
    const policyChanged = !!active && !!previous &&
      JSON.stringify(active.model.execution) !== JSON.stringify(previous.model.execution);
    const role = assistants.find(item => item.id === active?.model.assistantId);
    const assistantChanged = role?.id !== this.assistant?.id || role?.instructions !== this.assistant?.instructions;
    const next = active && (routeChanged || policyChanged ? unlock(active.provider, active.model) : this.value);
    const partitionChanged = selectionChanged || this.value?.baseURL !== next?.baseURL || this.value?.model !== next?.model ||
      this.value?.apiKey !== next?.apiKey || JSON.stringify(this.value?.headers) !== JSON.stringify(next?.headers);
    const externalRoutingChanged = externalRoutingIdentity(this.providers, this.activeId) !== externalRoutingIdentity(providers, activeId);
    await writeDocument(this.filename, JSON.stringify({ providers, activeId, assistants }));
    this.assistants = assistants;
    if (partitionChanged && this.folder !== undefined) this.folder = this.defaultWorkspace;
    this.activeId = activeId;
    this.providers = providers;
    this.value = next;
    this.modelRoutes = undefined;
    return partitionChanged || policyChanged || assistantChanged || externalRoutingChanged;
  }

  selectFolder(folder?: string) {
    if (!this.value) throw new Error('Model required');
    this.folder = folder;
  }

  partition(includeWorkspace = true) {
    if (!this.value) return;
    return scopeIdentity(this.value, includeWorkspace ? this.folder : undefined, this.assistant);
  }

  subagentRoute(subagentModelId?: string | null) {
    const active = findModel(this.providers, this.activeId);
    return subagentRouteFor(this.value?.model, active?.provider, subagentModelId);
  }

  launch(harness: string, subagentModelId?: string | null) {
    const partition = this.partition();
    if (!this.value || !partition) return;
    return {
      directory: resolve(harness, 'profiles', partition),
      env: hostEnvironment(this.value, this.folder, this.assistant, this.subagentRoute(subagentModelId)),
    };
  }

  scopeSelection(): ModelScopeSelection | undefined {
    if (!this.value) return;
    const cwd = this.folder ?? null;
    if (this.fromEnv) return { kind: 'environment', cwd };
    if (this.activeId) return { kind: 'model', modelId: this.activeId, cwd,
      authorityHash: scopeAuthority(this.value, this.assistant) };
  }

  // The selection comes from the Main-owned scope store after checking the
  // original workspace identity. Current settings remain the credential owner.
  launchForScope(harness: string, scope: string, selection: ModelScopeSelection, subagentModelId?: string | null): ScopedLaunch | undefined {
    let value: Connection | undefined;
    let assistant: Assistant | undefined;
    let subagentRoute: string | undefined;
    if (selection.kind === 'environment') {
      if (!this.fromEnv) return;
      value = this.value;
    } else {
      if (this.fromEnv) return;
      const selected = findModel(this.providers, selection.modelId);
      if (!selected?.provider.enabled || !selected.model.enabled) return;
      assistant = this.availableAssistant(selected.model.assistantId);
      if (selected.model.assistantId && !assistant) return;
      try { value = unlock(selected.provider, selected.model); } catch { return; }
      subagentRoute = subagentRouteFor(value.model, selected.provider, subagentModelId);
    }
    const folder = selection.cwd ?? undefined;
    if (!value || scopeIdentity(value, folder, assistant) !== scope) return;
    const modelProviders = selection.kind === 'model' ? launchProviders(this.providers, selection.modelId) : [];
    return {
      scope, directory: resolve(harness, 'profiles', scope), env: hostEnvironment(value, folder, assistant, subagentRoute),
      modelProviders, externalModels: selection.kind === 'environment'
        ? environmentModel(value) : exposeModels(modelProviders, this.providers),
    };
  }

  private matchesReplacementAuthority(model: StoredModel, authorityHash: string) {
    if (!model.enabled) return false;
    const assistant = this.availableAssistant(model.assistantId);
    return (!model.assistantId || !!assistant) &&
      scopeAuthority(model, assistant) === authorityHash;
  }

  private replacementProviders(authorityHash: string) {
    return this.providers.flatMap(provider => {
      if (!provider.enabled) return [];
      const models = provider.models.filter(model => this.matchesReplacementAuthority(model, authorityHash));
      if (!models.length) return [];
      // Prefer the current active row where it can serve this scope. The other
      // rows of that provider share its endpoint, headers and credentials.
      const selected = models.find(model => model.id === this.activeId) ?? models[0];
      try { return [{ provider, models, selected, connection: unlock(provider, selected) }]; }
      catch { return []; }
    });
  }

  private replacementRoutes(selection: ModelScopeSelection) {
    if (this.fromEnv || selection.kind !== 'model' || !selection.authorityHash) return;
    const providers = this.replacementProviders(selection.authorityHash);
    const primary = providers.find(row => row.selected.id === this.activeId) ?? providers[0];
    if (!primary) return;
    const routes = providers.map(row => providerRoutes(row.provider, row.models, row === primary,
      primary.selected.id, row.connection, true));
    return { primary, routes };
  }

  replacementModels(selection: ModelScopeSelection): ExposedModel[] {
    const replacement = this.replacementRoutes(selection);
    return replacement ? exposeModels(replacement.routes, this.providers) : [];
  }

  replacementModel(selection: ModelScopeSelection, requested: string): string | undefined {
    if (this.fromEnv || selection.kind !== 'model' || !selection.authorityHash) return;
    let id: string;
    if (requested.startsWith(externalRefPrefix)) id = requested.slice(externalRefPrefix.length);
    else {
      // Raw IDs are relative to the currently advertised primary provider.
      const primary = this.externalProviders().find(row => row.primary);
      const route = primary?.models.find(row => row.ref === requested);
      const entry = route && this.providers.find(row => row.id === primary?.id)?.models.find(row => row.model === route.model);
      if (!entry) return;
      id = entry.id;
    }
    const selected = findModel(this.providers, id);
    if (!selected?.provider.enabled || !this.matchesReplacementAuthority(selected.model, selection.authorityHash)) return;
    try { unlock(selected.provider, selected.model); } catch { return; }
    return externalRefPrefix + id;
  }

  // A replacement only supplies a compatible runner for the original storage
  // scope. Main separately authorizes the exact external thread before use.
  launchForReplacement(harness: string, scope: string, selection: ModelScopeSelection, subagentModelId?: string | null): ScopedLaunch | undefined {
    if (!/^[a-f0-9]{64}$/u.test(scope)) return;
    const replacement = this.replacementRoutes(selection);
    if (!replacement) return;
    const { primary, routes } = replacement;
    const assistant = this.availableAssistant(primary.selected.assistantId);
    const subagentRoute = subagentRouteFor(primary.connection.model, primary.provider, subagentModelId);
    return {
      scope, directory: resolve(harness, 'profiles', scope),
      env: { ...hostEnvironment(primary.connection, selection.cwd ?? undefined, assistant, subagentRoute),
        HARNESS_REPLACEMENT_PROFILE: '1' },
      modelProviders: routes, externalModels: exposeModels(routes, this.providers),
    };
  }
}
