import { ipcMain } from 'electron';

import {
  type OpenClawModelChoice,
  OpenClawModelsIpc,
  type OpenClawModelsListOptions,
  type OpenClawModelsListResult,
} from '../../../shared/openclaw/models';
import { normalizeOpenClawProviderId } from '../../../shared/providers';
import { ACP_MODEL_DISCOVERY_TIMEOUT_MS } from '../../agents/acpSessionModel';
import type { OpenClawRuntimeAdapter } from '../../engine';
import type { readNativeLanguageProviders } from '../../openclaw/config/models/nativeLanguageProviders';

interface Dependencies {
  getRuntime: () => OpenClawRuntimeAdapter | null;
  getNativeLanguageProviders: () => ReturnType<typeof readNativeLanguageProviders>;
}

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const positiveInteger = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;

const modelInputKinds = new Set(['text', 'image', 'audio', 'video', 'document']);
const unavailableReasons = new Set(['missing-auth', 'auth-failed']);

export const normalizeOpenClawModelChoices = (value: unknown) => {
  if (!Array.isArray(value)) return [];
  const models: OpenClawModelsListResult['models'] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const id = nonEmptyString(record.id);
    const name = nonEmptyString(record.name);
    const provider = nonEmptyString(record.provider);
    if (!id || !name || !provider) continue;
    const input = Array.isArray(record.input)
      ? record.input.filter(
          (kind): kind is NonNullable<OpenClawModelsListResult['models'][number]['input']>[number] =>
            typeof kind === 'string' && modelInputKinds.has(kind),
        )
      : undefined;
    const unavailableReason = nonEmptyString(record.unavailableReason);
    models.push({
      id,
      name,
      provider,
      ...(nonEmptyString(record.alias) ? { alias: nonEmptyString(record.alias) } : {}),
      ...(Array.isArray(record.tags)
        ? { tags: record.tags.map(nonEmptyString).filter((tag): tag is string => !!tag) }
        : {}),
      ...(typeof record.available === 'boolean' ? { available: record.available } : {}),
      ...(unavailableReason && unavailableReasons.has(unavailableReason)
        ? {
            unavailableReason:
              unavailableReason as OpenClawModelsListResult['models'][number]['unavailableReason'],
          }
        : {}),
      ...(positiveInteger(record.contextWindow) !== undefined
        ? { contextWindow: positiveInteger(record.contextWindow) }
        : {}),
      ...(typeof record.reasoning === 'boolean' ? { reasoning: record.reasoning } : {}),
      ...(typeof record.supportsTools === 'boolean'
        ? { supportsTools: record.supportsTools }
        : {}),
      ...(input ? { input } : {}),
    });
  }
  return models;
};

export const registerOpenClawModelHandlers = ({
  getRuntime,
  getNativeLanguageProviders,
}: Dependencies): void => {
  ipcMain.handle(
    OpenClawModelsIpc.List,
    async (_event, options?: OpenClawModelsListOptions): Promise<OpenClawModelsListResult> => {
      try {
        const runtime = getRuntime();
        if (!runtime) {
          return { success: false, models: [], error: 'OpenClaw runtime is not available' };
        }
        // Refreshing the menu must not start Gateway while auth cleanup is pending.
        const client = runtime.getGatewayClient();
        if (!client) {
          return { success: false, models: [], error: 'OpenClaw Gateway is not connected' };
        }
        const assertCurrent = () => {
          if (getRuntime() !== runtime || runtime.getGatewayClient() !== client) {
            throw new Error('OpenClaw Gateway connection changed');
          }
        };
        const runtimeId = nonEmptyString(options?.runtimeId);
        if (runtimeId) {
          const { models } = await runtime.requestGateway<{ models: Pick<OpenClawModelChoice, 'id' | 'name'>[] }>(
            'acpx.agentRuntimes.models', { runtimeId },
            { assertBeforeSend: assertCurrent, timeoutMs: ACP_MODEL_DISCOVERY_TIMEOUT_MS },
          );
          assertCurrent();
          return {
            success: true,
            models: models.map(({ id, name }) => ({ id, name, provider: runtimeId })),
          };
        }
        const agentId = nonEmptyString(options?.agentId);
        const result = await runtime.requestGateway<{ models?: unknown }>(
          'models.list',
          {
            ...(agentId ? { agentId } : {}),
            // Use the applied provider catalog instead of discovered public models.
            view: 'provider-config',
          },
          { assertBeforeSend: assertCurrent },
        );
        assertCurrent();
        const externalProviders = getNativeLanguageProviders();
        const models = normalizeOpenClawModelChoices(result?.models).map(model => {
          const provider = normalizeOpenClawProviderId(model.provider);
          return externalProviders.get(provider)?.models.some(entry => entry.id === model.id)
            ? { ...model, provider, isExternal: true as const }
            : model;
        });
        return { success: true, models };
      } catch (error) {
        return {
          success: false,
          models: [],
          error: error instanceof Error ? error.message : 'Failed to list OpenClaw models',
        };
      }
    },
  );
};
