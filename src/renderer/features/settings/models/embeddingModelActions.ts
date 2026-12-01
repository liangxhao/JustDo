import {
  type ApiFetchOptions,
  type ApiResponse,
  buildEmbeddingModelConnectionTestRequestBody,
  NetworkFetchPurpose,
} from '@shared/network/network';
import { normalizeEmbeddingModelBaseUrl } from '@shared/providers/embeddingModels';
import {
  buildProviderModelInfoUrl,
  buildProviderModelsUrl,
  combineProviderModelDiscovery,
  parseProviderModelInfoResponse,
  parseProviderModelsResponse,
} from '@shared/providers/modelDiscovery';
import { buildOpenAIJsonRequestHeaders } from '@shared/providers/modelRequestHeaders';

import { i18nService } from '@/services/i18n';

type ProbeRequest = Omit<ApiFetchOptions, 'requestId'>;
type FetchProbe = (options: ProbeRequest) => Promise<ApiResponse>;
const MAX_UNTYPED_MODELS = 12;
const PROBE_CONCURRENCY = 3;
const isRecognizedMode = (mode?: string): boolean =>
  mode === 'embedding' || mode === 'chat' || mode === 'completion';

export function buildEmbeddingModelTestRequest(
  baseUrl: string,
  apiKey: string,
  modelId: string,
): ProbeRequest {
  const normalized = normalizeEmbeddingModelBaseUrl(baseUrl);
  if (!normalized) throw new Error(i18nService.t('customModelProviderUrlInvalid'));
  const body = buildEmbeddingModelConnectionTestRequestBody(modelId);
  return {
    url: `${normalized}/embeddings`,
    method: 'POST',
    headers: buildOpenAIJsonRequestHeaders(body, apiKey.trim(), { includeContentLength: false }),
    body,
    purpose: NetworkFetchPurpose.EmbeddingConnectionTest,
  };
}

export async function discoverEmbeddingModels(
  baseUrl: string,
  apiKey: string,
  fetch: FetchProbe,
  isCurrent: () => boolean,
): Promise<{ models: { id: string; name: string }[]; incomplete: boolean }> {
  const normalized = normalizeEmbeddingModelBaseUrl(baseUrl);
  if (!normalized) throw new Error(i18nService.t('customModelProviderUrlInvalid'));
  const key = apiKey.trim();
  const readModels = (url: string) =>
    fetch({
      url,
      method: 'GET',
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      purpose: NetworkFetchPurpose.NonLanguageModelDiscovery,
    });
  const listed = await readModels(buildProviderModelsUrl(normalized));
  if (!listed.ok) {
    const message = i18nService.t('connectionFailed');
    throw new Error(listed.status > 0 ? `${message} (${listed.status})` : message);
  }
  if (!Array.isArray((listed.data as { data?: unknown } | null)?.data)) {
    throw new Error(i18nService.t('connectionInvalidResponse'));
  }
  const models = parseProviderModelsResponse(listed.data).map(model =>
    isRecognizedMode(model.mode) ? model : { ...model, mode: undefined },
  );
  const needsMode = models.some(model => !model.mode);
  const info =
    needsMode && isCurrent()
      ? await readModels(buildProviderModelInfoUrl(normalized)).catch(() => undefined)
      : undefined;
  const { chatModels, embeddingModels } = combineProviderModelDiscovery(
    models,
    info?.ok ? parseProviderModelInfoResponse(info.data) : new Map(),
  );
  const detected = new Set(embeddingModels.map(model => model.id));
  const untyped = chatModels.filter(model => !isRecognizedMode(model.mode));
  const candidates = untyped.slice(0, MAX_UNTYPED_MODELS);
  let incomplete = untyped.length > candidates.length;
  for (let offset = 0; offset < candidates.length && isCurrent(); offset += PROBE_CONCURRENCY) {
    const batch = candidates.slice(offset, offset + PROBE_CONCURRENCY);
    const results = await Promise.allSettled(
      batch.map(model => fetch(buildEmbeddingModelTestRequest(normalized, key, model.id))),
    );
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        incomplete = true;
        return;
      }
      const response = result.value;
      if (response.ok && response.data === true) detected.add(batch[index].id);
      if (
        response.status === 0 ||
        response.status === 401 ||
        response.status === 403 ||
        response.status === 408 ||
        response.status === 429 ||
        response.status >= 500
      )
        incomplete = true;
    });
  }
  return {
    models: models.filter(model => detected.has(model.id)).map(({ id, name }) => ({ id, name })),
    incomplete,
  };
}
