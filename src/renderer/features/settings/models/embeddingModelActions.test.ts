import {
  type ApiFetchOptions,
  type ApiResponse,
  NetworkFetchPurpose,
} from '@shared/network/network';
import { describe, expect, it, vi } from 'vitest';

import { discoverEmbeddingModels } from './embeddingModelActions';

vi.mock('@/services/i18n', () => ({
  i18nService: { t: (key: string) => key },
}));

const response = (status: number, data: unknown): ApiResponse => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: '',
  headers: {},
  data,
});

describe('embedding model discovery', () => {
  it('uses declared types and verifies untyped models with the same fixed probe as the model test', async () => {
    const fetch = vi.fn(async (request: Omit<ApiFetchOptions, 'requestId'>) => {
      if (request.url.endsWith('/models')) {
        return response(200, {
          data: [
            { id: 'typed-vector', mode: ' Embedding ' },
            { id: 'known-chat', mode: 'chat' },
            { id: 'org/untagged', mode: 'vendor-vector' },
            { id: 'embedding-in-name-only' },
            { id: 'classified-later', name: 'Preferred name', mode: 'unknown' },
          ],
        });
      }
      if (request.url.endsWith('/model/info')) {
        return response(200, {
          data: [{ model_name: 'classified-later', model_info: { mode: 'embedding' } }],
        });
      }

      return response(200, JSON.parse(request.body!).model === 'org/untagged' ? true : null);
    });

    const result = await discoverEmbeddingModels(
      'https://vectors.test/v1/embeddings/',
      ' key ',
      fetch,
      () => true,
    );

    expect(result).toEqual({
      models: [
        { id: 'typed-vector', name: 'typed-vector' },
        { id: 'org/untagged', name: 'org/untagged' },
        { id: 'classified-later', name: 'Preferred name' },
      ],
      incomplete: false,
    });
    const probes = fetch.mock.calls
      .map(([request]) => request)
      .filter(request => request.method === 'POST');
    expect(probes).toHaveLength(2);
    expect(probes[0]).toMatchObject({
      url: 'https://vectors.test/v1/embeddings',
      purpose: NetworkFetchPurpose.EmbeddingConnectionTest,
      headers: { Authorization: 'Bearer key' },
      body: JSON.stringify({ model: 'org/untagged', input: ['Hi'] }),
    });
  });

  it('reports incomplete discovery after bounding requests to an untyped catalog', async () => {
    const fetch = vi.fn(async (request: Omit<ApiFetchOptions, 'requestId'>) => {
      if (request.url.endsWith('/models')) {
        return response(200, {
          data: Array.from({ length: 20 }, (_, index) => ({ id: `model-${index}` })),
        });
      }

      return request.method === 'POST' ? response(200, true) : response(404, null);
    });

    const result = await discoverEmbeddingModels('http://127.0.0.1:9001/v1', '', fetch, () => true);

    expect(fetch.mock.calls.filter(([request]) => request.method === 'POST')).toHaveLength(12);
    expect(result.incomplete).toBe(true);
    expect(result.models.map(model => model.id)).toEqual(
      Array.from({ length: 12 }, (_, index) => `model-${index}`),
    );
  });
});
