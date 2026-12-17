import {
  type LanguageModelEntry, type LanguageProviderDraft, MAX_LANGUAGE_MODEL_ID, MAX_LANGUAGE_MODEL_NAME,
  MAX_LANGUAGE_MODELS, MAX_LANGUAGE_PROVIDERS, MAX_LANGUAGE_PROVIDER_NAME, MAX_LANGUAGE_URL,
} from './language-models.js';
import { parseModelExecution, projectModelExecution } from './model-execution.js';

type TransferProvider = Omit<LanguageProviderDraft, 'apiKey' | 'headers'>;

const FORMAT = 'language-model-catalog';
const VERSION = 1;
export const MAX_LANGUAGE_MODEL_TRANSFER_BYTES = 8 * 1024 * 1024;

function invalid(): never {
  throw new Error('Invalid language model catalog');
}

function record(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  if (required.some(key => !Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) invalid();
  return value as Record<string, unknown>;
}

function field(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max || !value.trim() || /[\p{Cc}\p{Cf}]/u.test(value)) invalid();
  return value.trim();
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') invalid();
  return value;
}

function list(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) invalid();
  return value;
}

function endpoint(value: unknown): string {
  const url = URL.parse(field(value, MAX_LANGUAGE_URL));
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) invalid();
  return field(url.href.replace(/\/+$/, ''), MAX_LANGUAGE_URL);
}

function unique(seen: Set<string>, id: string): string {
  if (seen.has(id)) invalid();
  seen.add(id);
  return id;
}

function validation(value: unknown): TransferProvider[] {
  const catalog = record(value, ['format', 'version', 'providers']);
  if (catalog.format !== FORMAT || catalog.version !== VERSION) invalid();
  const providerIds = new Set<string>();
  const modelIds = new Set<string>();
  return list(catalog.providers, MAX_LANGUAGE_PROVIDERS).map(value => {
    const provider = record(value, ['id', 'name', 'baseURL', 'enabled', 'models']);
    const modelNames = new Set<string>();
    return {
      id: unique(providerIds, field(provider.id, 128)),
      name: field(provider.name, MAX_LANGUAGE_PROVIDER_NAME),
      baseURL: endpoint(provider.baseURL),
      enabled: flag(provider.enabled),
      models: list(provider.models, MAX_LANGUAGE_MODELS).map((value): LanguageModelEntry => {
        const model = record(value, ['id', 'model', 'name', 'enabled'], ['execution']);
        const execution = model.execution === undefined ? undefined : parseModelExecution(record(model.execution, [],
          ['contextWindow', 'maxOutputTokens', 'imageInput', 'requestBody']));
        return {
          id: unique(modelIds, field(model.id, 128)),
          model: unique(modelNames, field(model.model, MAX_LANGUAGE_MODEL_ID)),
          name: field(model.name, MAX_LANGUAGE_MODEL_NAME),
          enabled: flag(model.enabled),
          ...(execution && { execution }),
        };
      }),
    };
  });
}

function checkSize(text: string): string {
  if (text.length > MAX_LANGUAGE_MODEL_TRANSFER_BYTES ||
    new TextEncoder().encode(text).byteLength > MAX_LANGUAGE_MODEL_TRANSFER_BYTES) invalid();
  return text;
}

export function serializeLanguageModelTransfer(providers: readonly TransferProvider[]): string {
  const catalog = {
    format: FORMAT,
    version: VERSION,
    providers: providers.map(({ id, name, baseURL, enabled, models }) => ({
      id, name, baseURL, enabled, models: models.map(({ id, model, name, enabled, execution }) => {
        const options = projectModelExecution(execution);
        return { id, model, name, enabled, ...(options && { execution: options }) };
      }),
    })),
  };
  return checkSize(`${JSON.stringify({ ...catalog, providers: validation(catalog) }, null, 2)}\n`);
}

function freshId(used: Set<string>): string {
  let id = crypto.randomUUID();
  while (used.has(id)) id = crypto.randomUUID();
  used.add(id);
  return id;
}

export function importLanguageModelTransfer(text: string, current: readonly TransferProvider[]): LanguageProviderDraft[] {
  const imported = validation(JSON.parse(checkSize(text).replace(/^\uFEFF/, '')) as unknown);
  if (current.length + imported.length > MAX_LANGUAGE_PROVIDERS) invalid();
  const used = new Set(current.flatMap(({ id, models }) => [id, ...models.map(model => model.id)]));
  return imported.map(provider => ({
    ...provider,
    id: freshId(used),
    models: provider.models.map(model => ({ ...model, id: freshId(used) })),
  }));
}
