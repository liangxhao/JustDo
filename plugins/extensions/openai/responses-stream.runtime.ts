import { streamSimple } from 'openclaw/plugin-sdk/llm';
import type { ProviderWrapStreamFnContext } from 'openclaw/plugin-sdk/plugin-entry';
import { buildProviderStreamFamilyHooks } from 'openclaw/plugin-sdk/provider-stream-family';
import {
  createOpenAIHostedWebSearchWrapper,
  wrapProviderPayloadHook,
} from 'openclaw/plugin-sdk/provider-stream-shared';
import { asOptionalRecord, normalizeFastMode } from 'openclaw/plugin-sdk/string-coerce-runtime';
import { resolveNativeWebSearch } from './native-web-search-policy.js';
import { resolveOpenAIServiceTierPolicy } from './service-tier-policy.js';

const { wrapStreamFn } = buildProviderStreamFamilyHooks('openai-responses-defaults');

export function wrapOpenAIResponsesStream(ctx: ProviderWrapStreamFnContext) {
  let streamContext = ctx;
  const tierPolicy = ctx.model
    ? resolveOpenAIServiceTierPolicy({
        modelId: ctx.model.id,
        supportedServiceTiers: ctx.model.compat?.supportedServiceTiers,
        api: ctx.model.api,
        baseUrl: ctx.model.baseUrl,
      })
    : undefined;
  const fastAllowed = tierPolicy?.tiers.includes('priority') ?? true;
  if (tierPolicy && (!tierPolicy.enforceDeclaredTiers || !fastAllowed)) {
    const raw = ctx.extraParams?.fastMode ?? ctx.extraParams?.fast_mode;
    streamContext = {
      ...ctx,
      extraParams: {
        ...ctx.extraParams,
        ...(tierPolicy.enforceDeclaredTiers && raw !== undefined
          ? {
              serviceTier:
                ctx.extraParams?.serviceTier ?? ctx.extraParams?.service_tier ?? 'default',
            }
          : {}),
        fastMode: () => {
          const requested = normalizeFastMode(typeof raw === 'function' ? raw() : raw);
          if (tierPolicy.enforceDeclaredTiers) {
            return requested === true ? false : requested;
          }
          if (requested === undefined) {
            return undefined;
          }
          if (!fastAllowed) {
            return false;
          }
          return requested === 'ultrafast' ? true : requested;
        },
      },
    };
  }
  if (tierPolicy?.enforceDeclaredTiers) {
    const underlying = ctx.streamFn ?? streamSimple;
    streamContext = {
      ...streamContext,
      streamFn: (model, context, options) =>
        underlying(
          !fastAllowed &&
            tierPolicy.tiers.includes('ultrafast') &&
            model.compat !== ctx.model?.compat
            ? {
                ...model,
                compat: { ...model.compat, supportedServiceTiers: [...tierPolicy.tiers] },
              }
            : model,
          context,
          {
            ...options,
            onPayload: wrapProviderPayloadHook(
              options?.onPayload,
              (payload, transformed) => {
                const tier = asOptionalRecord(transformed ?? payload)?.service_tier;
                if (
                  (tier === 'ultrafast' || tier === 'priority') &&
                  !tierPolicy.tiers.includes(tier)
                ) {
                  throw new Error(
                    `${model.id} does not support ${tier === 'ultrafast' ? 'Ultrafast' : 'Fast'}. Choose a supported speed.`,
                  );
                }
                return transformed;
              },
              undefined,
              true,
            ),
          },
        ),
    };
  }
  return createOpenAIHostedWebSearchWrapper(
    wrapStreamFn?.(streamContext) ?? streamContext.streamFn,
    ({ model }) =>
      ctx.nativeWebSearchAllowedByToolPolicy !== false &&
      resolveNativeWebSearch({
        config: ctx.config,
        provider: model.provider,
        modelId: model.id,
        api: model.api,
        baseUrl: model.baseUrl,
      }),
  );
}
