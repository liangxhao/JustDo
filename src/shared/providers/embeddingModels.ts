import { ProviderName } from './constants';

export interface EmbeddingModelSelection {
  providerId: string;
  modelId: string;
}

export function compareEmbeddingModelIds(
  left: { id: string },
  right: { id: string },
): number {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/** A missing preference uses the first built-in model. Null records an explicit cancellation. */
export function getDefaultEmbeddingModelSelection(
  selection: EmbeddingModelSelection | null | undefined,
  builtinModels: readonly { id: string }[] = [],
): EmbeddingModelSelection | undefined {
  if (selection !== undefined) return selection ?? undefined;

  const first = builtinModels
    .filter(model => model.id.trim())
    .sort(compareEmbeddingModelIds)[0];
  return first ? { providerId: ProviderName.BuiltinModels, modelId: first.id } : undefined;
}

/** Accept either the service base URL or its OpenAI-compatible embeddings endpoint. */
export function normalizeEmbeddingModelBaseUrl(baseUrl: string): string | undefined {
  const trimmed = baseUrl.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  try {
    const url = new URL(trimmed);
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return undefined;
    }

    const path = url.pathname.replace(/\/+$/, '').replace(/\/embeddings$/i, '');
    return url.origin + path;
  } catch {
    return undefined;
  }
}
