import path from 'node:path';

import { bufferToBlobPart } from 'openclaw/plugin-sdk/blob-runtime';
import type { OpenClawConfig } from 'openclaw/plugin-sdk/config-contracts';
import type {
  ImageGenerationOutputFormat,
  ImageGenerationProvider,
  ImageGenerationProviderConfiguredContext,
} from 'openclaw/plugin-sdk/image-generation';
import type { resolveClosestSize } from 'openclaw/plugin-sdk/media-generation-runtime';
import { extensionForMime } from 'openclaw/plugin-sdk/media-mime';
import { resolveIntegerOption } from 'openclaw/plugin-sdk/number-runtime';
import { isPrivateNetworkOptInEnabled } from 'openclaw/plugin-sdk/ssrf-policy';
import { filterStringRecord } from 'openclaw/plugin-sdk/string-coerce-runtime';

import { OpenAiCompatibleMediaConfigProviderIds } from './contracts/media-config.js';
import { OPENAI_DEFAULT_IMAGE_MODEL as DEFAULT_OPENAI_IMAGE_MODEL } from './default-models.js';
import {
  hasServiceBaseUrl,
  imageConfig,
  requireServiceBaseUrl,
  resolveServiceApiKey,
} from './intranet-config.js';

const OPENAI_TRANSPARENT_BACKGROUND_IMAGE_MODEL = 'gpt-image-1.5';
const DEFAULT_OPENAI_IMAGE_TIMEOUT_MS = 180_000;
const DEFAULT_AZURE_OPENAI_IMAGE_TIMEOUT_MS = 600_000;
const DEFAULT_OUTPUT_MIME = 'image/png';
const DEFAULT_SIZE = '1024x1024';
const OPENAI_SUPPORTED_SIZES = [
  '1024x1024',
  '1536x1024',
  '1024x1536',
  '2048x2048',
  '2048x1152',
  '3840x2160',
  '2160x3840',
] as const;
const OPENAI_LEGACY_IMAGE_SIZES = ['1024x1024', '1536x1024', '1024x1536'] as const;
const OPENAI_MAX_INPUT_IMAGES = 5;
const OPENAI_MAX_IMAGE_RESULTS = 4;
const MOCK_OPENAI_PROVIDER_ID = 'mock-openai';
const OPENAI_OUTPUT_FORMATS = ['png', 'jpeg', 'webp'] as const;
const OPENAI_BACKGROUNDS = ['transparent', 'opaque', 'auto'] as const;
const OPENAI_QUALITIES = ['low', 'medium', 'high', 'auto'] as const;
const OPENAI_IMAGE_25_MODELS = ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'] as const;
const OPENAI_IMAGE_25_QUALITIES = ['low', 'medium', 'high', 'xhigh', 'max', 'auto'] as const;
const OPENAI_IMAGE_MODELS = [
  DEFAULT_OPENAI_IMAGE_MODEL,
  ...OPENAI_IMAGE_25_MODELS,
  OPENAI_TRANSPARENT_BACKGROUND_IMAGE_MODEL,
  'gpt-image-1',
  'gpt-image-1-mini',
] as const;
const OPENAI_FLEXIBLE_IMAGE_MODELS = [
  DEFAULT_OPENAI_IMAGE_MODEL,
  ...OPENAI_IMAGE_25_MODELS,
  'gpt-image-2-2026-04-21',
] as const;

const AZURE_HOSTNAME_SUFFIXES = [
  '.openai.azure.com',
  '.services.ai.azure.com',
  '.cognitiveservices.azure.com',
] as const;

const DEFAULT_AZURE_OPENAI_API_VERSION = '2024-12-01-preview';

function resolveOpenAIImageTimeoutMs(
  timeoutMs: number | undefined,
  options?: { isAzure?: boolean },
): number {
  return (
    timeoutMs ??
    (options?.isAzure ? DEFAULT_AZURE_OPENAI_IMAGE_TIMEOUT_MS : DEFAULT_OPENAI_IMAGE_TIMEOUT_MS)
  );
}

function isPublicOpenAIImageBaseUrl(baseUrl: string): boolean {
  const parsed = URL.parse(baseUrl.trim());
  if (!parsed) {
    return false;
  }
  const pathName = parsed.pathname.replace(/\/+$/, '');
  return (
    parsed.protocol === 'https:' &&
    parsed.hostname.toLowerCase() === 'api.openai.com' &&
    parsed.port === '' &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.search === '' &&
    parsed.hash === '' &&
    pathName === '/v1'
  );
}

function isAzureOpenAIBaseUrl(baseUrl?: string): boolean {
  const hostname = URL.parse(baseUrl?.trim() ?? '')?.hostname.toLowerCase();
  return (
    hostname !== undefined && AZURE_HOSTNAME_SUFFIXES.some(suffix => hostname.endsWith(suffix))
  );
}

function resolveAzureApiVersion(): string {
  return process.env.AZURE_OPENAI_API_VERSION?.trim() || DEFAULT_AZURE_OPENAI_API_VERSION;
}

function buildAzureImageUrl(
  rawBaseUrl: string,
  model: string,
  action: 'generations' | 'edits',
): string {
  const cleanBase = rawBaseUrl
    .replace(/\/+$/, '')
    .replace(/\/openai\/v1$/, '')
    .replace(/\/v1$/, '');
  return `${cleanBase}/openai/deployments/${model}/images/${action}?api-version=${resolveAzureApiVersion()}`;
}

function resolveOutputMime(outputFormat?: ImageGenerationOutputFormat): {
  mimeType: string;
  extension: string;
} {
  switch (outputFormat) {
    case 'jpeg':
      return { mimeType: 'image/jpeg', extension: 'jpg' };
    case 'webp':
      return { mimeType: 'image/webp', extension: 'webp' };
    default:
      return { mimeType: DEFAULT_OUTPUT_MIME, extension: 'png' };
  }
}

type OpenAIImageRequest = Parameters<ImageGenerationProvider['generateImage']>[0];

function resolveOpenAIImageOptions(req: OpenAIImageRequest): Record<string, unknown> {
  const openai = req.providerOptions?.openai;
  const background = openai?.background ?? req.background;
  const outputCompression =
    req.outputFormat === 'jpeg' || req.outputFormat === 'webp'
      ? openai?.outputCompression
      : undefined;
  return {
    ...(req.quality !== undefined ? { quality: req.quality } : {}),
    ...(req.outputFormat !== undefined ? { output_format: req.outputFormat } : {}),
    ...(background !== undefined ? { background } : {}),
    ...(openai?.moderation !== undefined ? { moderation: openai.moderation } : {}),
    ...(outputCompression !== undefined ? { output_compression: outputCompression } : {}),
  };
}

function resolveOpenAIImageRequestModel(
  req: Parameters<ImageGenerationProvider['generateImage']>[0],
  options?: { allowTransparentDefaultReroute?: boolean },
): string {
  const model = req.model || DEFAULT_OPENAI_IMAGE_MODEL;
  if (
    options?.allowTransparentDefaultReroute === true &&
    model === DEFAULT_OPENAI_IMAGE_MODEL &&
    (req.providerOptions?.openai?.background ?? req.background) === 'transparent'
  ) {
    return OPENAI_TRANSPARENT_BACKGROUND_IMAGE_MODEL;
  }
  return model;
}

function resolveNativeOpenAIImageSizesForModel(model: string): readonly string[] {
  switch (model) {
    case 'gpt-image-1':
    case 'gpt-image-1-mini':
      return OPENAI_LEGACY_IMAGE_SIZES;
    default:
      return OPENAI_SUPPORTED_SIZES;
  }
}

function isValidFlexibleOpenAIImageSize(model: string, size: string | undefined): size is string {
  if (!OPENAI_FLEXIBLE_IMAGE_MODELS.some(candidate => candidate === model)) {
    return false;
  }
  if (size === 'auto') {
    return OPENAI_IMAGE_25_MODELS.some(candidate => candidate === model);
  }
  const dimensions = /^(\d+)x(\d+)$/.exec(size ?? '');
  if (!dimensions) {
    return false;
  }
  const width = Number(dimensions[1]);
  const height = Number(dimensions[2]);
  const pixels = width * height;
  return (
    width > 0 &&
    height > 0 &&
    width % 16 === 0 &&
    height % 16 === 0 &&
    Math.max(width, height) <= 3840 &&
    pixels >= 655_360 &&
    pixels <= 8_294_400 &&
    width <= height * 3 &&
    height <= width * 3
  );
}

function resolveConfiguredOpenAIImageBaseUrl(cfg: OpenClawConfig | undefined, model: string) {
  const modelId = model.trim().replace(/^openai\//u, '');
  const modelBaseUrl = cfg?.models?.providers?.openai?.models
    ?.find(candidate => candidate.id.trim().replace(/^openai\//u, '') === modelId)
    ?.baseUrl?.trim();
  return requireServiceBaseUrl(modelBaseUrl || cfg?.models?.providers?.openai?.baseUrl, 'Image');
}

function resolveOpenAIImageRequestSize(
  params: {
    model: string;
    requestedSize?: string;
    applyNativeLimits: boolean;
  },
  resolveSize: typeof resolveClosestSize,
): {
  size: string;
  metadata?: Record<string, string>;
} {
  const requestedSize = params.requestedSize ?? DEFAULT_SIZE;
  if (!params.applyNativeLimits) {
    return { size: requestedSize };
  }
  const supportedSizes = resolveNativeOpenAIImageSizesForModel(params.model);
  const size =
    resolveSize({
      requestedSize,
      supportedSizes,
    }) ?? DEFAULT_SIZE;
  if (size === requestedSize) {
    return { size };
  }
  return {
    size,
    metadata: {
      requestedSize,
      normalizedSize: size,
    },
  };
}

function shouldAllowPrivateImageEndpoint(req: OpenAIImageRequest, baseUrl: string) {
  if (req.provider === MOCK_OPENAI_PROVIDER_ID) {
    return true;
  }
  if (isPrivateNetworkOptInEnabled(req.cfg?.browser?.ssrfPolicy)) {
    return true;
  }
  if (!baseUrl.startsWith('http://127.0.0.1:') && !baseUrl.startsWith('http://localhost:')) {
    return false;
  }
  return process.env.OPENCLAW_QA_ALLOW_LOCAL_IMAGE_PROVIDER === '1';
}

function inferImageUploadFileName(params: {
  fileName?: string;
  mimeType?: string;
  index: number;
}): string {
  const fileName = params.fileName?.trim();
  if (fileName) {
    return path.basename(fileName);
  }
  const mimeType = params.mimeType?.trim().toLowerCase() || DEFAULT_OUTPUT_MIME;
  const ext = extensionForMime(mimeType)?.slice(1) ?? 'png';
  return `image-${params.index + 1}.${ext}`;
}

export function buildOpenAIImageGenerationProvider(): ImageGenerationProvider {
  const isConfigured = ({ cfg }: ImageGenerationProviderConfiguredContext) =>
    hasServiceBaseUrl(imageConfig(cfg).models?.providers?.openai?.baseUrl);
  return {
    id: 'openai',
    label: 'OpenAI',
    defaultModel: DEFAULT_OPENAI_IMAGE_MODEL,
    models: [...OPENAI_IMAGE_MODELS],
    capabilities: {
      generate: {
        maxCount: 4,
        supportsSize: true,
        supportsAspectRatio: false,
        supportsResolution: false,
      },
      edit: {
        enabled: true,
        maxCount: 4,
        maxInputImages: OPENAI_MAX_INPUT_IMAGES,
        supportsSize: true,
        supportsAspectRatio: false,
        supportsResolution: false,
      },
      geometry: {
        sizes: [...OPENAI_SUPPORTED_SIZES],
        // Empty model-specific lists stop core from snapping valid flexible dimensions.
        sizesByModel: Object.fromEntries(OPENAI_FLEXIBLE_IMAGE_MODELS.map(model => [model, []])),
      },
      output: {
        formats: [...OPENAI_OUTPUT_FORMATS],
        qualities: [...OPENAI_QUALITIES],
        qualitiesByModel: Object.fromEntries(
          OPENAI_IMAGE_25_MODELS.map(model => [model, [...OPENAI_IMAGE_25_QUALITIES]]),
        ),
        backgrounds: [...OPENAI_BACKGROUNDS],
      },
    },
    isConfigured,
    isConfiguredAsync: async context => isConfigured(context),
    async generateImage(request) {
      const req = { ...request, cfg: imageConfig(request.cfg) };
      const inputImages = req.inputImages ?? [];
      const isEdit = inputImages.length > 0;
      const rawBaseUrl = resolveConfiguredOpenAIImageBaseUrl(req.cfg, req.model);
      const publicOpenAIBaseUrl = isPublicOpenAIImageBaseUrl(rawBaseUrl);
      const imageAuth = {
        apiKey: resolveServiceApiKey(
          req.cfg.models?.providers?.openai?.apiKey,
          `models.providers.${OpenAiCompatibleMediaConfigProviderIds.image}.apiKey`,
        ),
      };
      const [
        {
          assertOkOrThrowHttpError,
          postJsonRequest,
          postMultipartRequest,
          readProviderJsonResponse,
          resolveProviderHttpRequestConfig,
          sanitizeConfiguredModelProviderRequest,
        },
        { parseOpenAiCompatibleImageResponse, resolveInlineImageJsonResponseMaxBytes },
        { resolveClosestSize, resolveGeneratedMediaMaxBytes },
      ] = await Promise.all([
        import('openclaw/plugin-sdk/provider-http'),
        import('openclaw/plugin-sdk/image-generation'),
        import('openclaw/plugin-sdk/media-generation-runtime'),
      ]);
      const isAzure = isAzureOpenAIBaseUrl(rawBaseUrl);
      const openAIProviderConfig = req.cfg?.models?.providers?.openai;

      const { baseUrl, allowPrivateNetwork, headers, dispatcherPolicy } =
        resolveProviderHttpRequestConfig({
          baseUrl: rawBaseUrl,
          defaultBaseUrl: rawBaseUrl,
          allowPrivateNetwork: shouldAllowPrivateImageEndpoint(req, rawBaseUrl) ? true : undefined,
          headers: filterStringRecord(openAIProviderConfig?.headers),
          request: sanitizeConfiguredModelProviderRequest(openAIProviderConfig?.request),
          api: openAIProviderConfig?.api,
          defaultHeaders: !imageAuth.apiKey
            ? {}
            : isAzure
              ? { 'api-key': imageAuth.apiKey }
              : { Authorization: `Bearer ${imageAuth.apiKey}` },
          provider: 'openai',
          capability: 'image',
          transport: 'http',
        });

      const model = resolveOpenAIImageRequestModel(req, {
        allowTransparentDefaultReroute: publicOpenAIBaseUrl,
      });
      const count = resolveIntegerOption(req.count, 1, { min: 1, max: OPENAI_MAX_IMAGE_RESULTS });
      const timeoutMs = resolveOpenAIImageTimeoutMs(req.timeoutMs, { isAzure });
      const sizeResolution = isValidFlexibleOpenAIImageSize(model, req.size)
        ? { size: req.size }
        : resolveOpenAIImageRequestSize(
            {
              model,
              requestedSize: req.size,
              applyNativeLimits: publicOpenAIBaseUrl || isAzure,
            },
            resolveClosestSize,
          );
      const size = sizeResolution.size;
      const url = isAzure
        ? buildAzureImageUrl(rawBaseUrl, model, isEdit ? 'edits' : 'generations')
        : `${baseUrl}/images/${isEdit ? 'edits' : 'generations'}`;
      const body: Record<string, unknown> = {
        ...(!isAzure ? { model } : {}),
        prompt: req.prompt,
        n: count,
        size,
        ...resolveOpenAIImageOptions(req),
        ...(req.providerOptions?.openai?.user !== undefined
          ? { user: req.providerOptions.openai.user }
          : {}),
      };
      const requestOptions = {
        url,
        headers: new Headers(headers),
        timeoutMs,
        fetchFn: fetch,
        allowPrivateNetwork,
        ssrfPolicy: req.ssrfPolicy,
        dispatcherPolicy,
      };
      const form = isEdit ? new FormData() : undefined;
      if (form) {
        for (const [key, value] of Object.entries(body)) {
          form.set(key, String(value));
        }
        for (const [index, image] of inputImages.entries()) {
          const mimeType = image.mimeType?.trim() || DEFAULT_OUTPUT_MIME;
          form.append(
            'image[]',
            new Blob([bufferToBlobPart(image.buffer)], { type: mimeType }),
            inferImageUploadFileName({ fileName: image.fileName, mimeType, index }),
          );
        }
        requestOptions.headers.delete('Content-Type');
      } else {
        requestOptions.headers.set('Content-Type', 'application/json');
      }
      const requestResult = form
        ? await postMultipartRequest({ ...requestOptions, body: form })
        : await postJsonRequest({ ...requestOptions, body });
      const { response, release } = requestResult;
      try {
        const operation = isEdit ? 'OpenAI image edit' : 'OpenAI image generation';
        await assertOkOrThrowHttpError(response, `${operation} failed`);

        const data = await readProviderJsonResponse(response, 'openai.image-generation', {
          maxBytes: resolveInlineImageJsonResponseMaxBytes(
            count,
            resolveGeneratedMediaMaxBytes(req.cfg, 'image'),
          ),
        });
        const output = resolveOutputMime(req.outputFormat);
        const images = parseOpenAiCompatibleImageResponse(data, {
          defaultMimeType: output.mimeType,
          malformedResponseError: `${operation} response malformed`,
        }).map((image, index) =>
          Object.assign(image, {
            fileName: `image-${index + 1}.${output.extension}`,
          }),
        );
        if (images.length === 0) {
          throw new Error(`${operation} response missing image data`);
        }

        return {
          images,
          model,
          ...(sizeResolution.metadata ? { metadata: sizeResolution.metadata } : {}),
        };
      } finally {
        await release();
      }
    },
  };
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
