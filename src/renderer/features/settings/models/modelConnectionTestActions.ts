import { isValidModelConnectionTestResponse } from '@shared/network/modelConnectionTestResponse';
import {
  type ApiResponse,
  buildModelConnectionTestRequestBody,
  BuiltinModelProbeOutcome,
  type BuiltinModelProbeResult,
  getModelConnectionTestAcceptHeader,
  MODEL_CONNECTION_TEST_MAX_TOKENS,
  ModelConnectionTestFormat,
  NetworkFetchPurpose,
} from '@shared/network/network';
import type { BuiltinModelAuthIssue } from '@shared/providers/builtinModels';
import { mergeModelProviderHeaders } from '@shared/providers/modelProviderHeaders';
import { buildOpenAIJsonRequestHeaders } from '@shared/providers/modelRequestHeaders';
import type React from 'react';

import { getProviderDisplayName, isBuiltinModelsProvider } from '@/app/config';
import {
  MODEL_CONNECTION_TEST_TIMEOUT_MS,
  selectModelsForConnectionTest,
  withModelConnectionTestTimeout,
} from '@/features/settings/models/modelConnectionTest';
import { i18nService } from '@/services/i18n';

import {
  getConnectivityErrorMessage,
  ModelConnectionTestResult,
  ModelConnectionTestStatus,
  ProviderConnectionTestResult,
  providerRequiresApiKey,
  ProvidersConfig,
  ProviderType,
  resolveBaseUrl,
} from './providerSettingsConfig';

const waitForNextPaint = () =>
  new Promise<void>(resolve => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });

const stringifyConnectivityLogValue = (value: unknown): string => {
  if (typeof value === 'string') {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

type CompletedModelConnectionTestResult = Extract<ModelConnectionTestResult, { status: ModelConnectionTestStatus }>;
type ConnectionProbeResult = BuiltinModelProbeResult |
  { outcome: typeof BuiltinModelProbeOutcome.Completed; response: ApiResponse };

interface ModelConnectionTestActionsOptions {
  providers: ProvidersConfig;
  setTestResult: React.Dispatch<React.SetStateAction<ProviderConnectionTestResult | null>>;
  setModelConnectionTestStatuses: React.Dispatch<
    React.SetStateAction<Record<string, Record<string, ModelConnectionTestStatus>>>
  >;
  setProviders: React.Dispatch<React.SetStateAction<ProvidersConfig>>;
  cancelConnectionTest: (updateState?: boolean) => void;
  activeProvider: string;
  connectionTestRef: React.MutableRefObject<{ generation: number; requestId: string | null }>;
  setIsTesting: React.Dispatch<React.SetStateAction<boolean>>;
  isDetectingModels: boolean;
  enableProvider: (provider: ProviderType) => void;
  onAuthenticationRejected: (issue: BuiltinModelAuthIssue) => void;
}

export function createModelConnectionTestActions({
  providers,
  setTestResult,
  setModelConnectionTestStatuses,
  setProviders,
  cancelConnectionTest,
  activeProvider,
  connectionTestRef,
  setIsTesting,
  isDetectingModels,
  enableProvider,
  onAuthenticationRejected,
}: ModelConnectionTestActionsOptions) {
  const updateConnectionTestModelResult = (nextResult: ModelConnectionTestResult) => {
    setTestResult(current => {
      if (!current) {
        return current;
      }

      return {
        ...current,
        modelResults: current.modelResults?.map(result =>
          result.modelId === nextResult.modelId ? nextResult : result,
        ),
      };
    });
  };

  const applyModelConnectionTestOutcome = (
    provider: ProviderType,
    result: CompletedModelConnectionTestResult,
    restoreEnabledModelIds?: ReadonlySet<string>,
    disableOnFailure = true,
  ) => {
    setModelConnectionTestStatuses(current => ({
      ...current,
      [provider]: {
        ...current[provider],
        [result.modelId]: result.status,
      },
    }));
    const enabled = result.status === 'success';
    const updateModelEnabled = enabled ? restoreEnabledModelIds?.has(result.modelId) : disableOnFailure;
    if (!isBuiltinModelsProvider(provider) && updateModelEnabled) {
      setProviders(current => ({
        ...current,
        [provider]: {
          ...current[provider],
          models: (current[provider].models ?? []).map(model =>
            model.id === result.modelId && (model.enabled ?? true) !== enabled
              ? { ...model, enabled }
              : model,
          ),
        },
      }));
    }
  };

  // 测试 API 连接
  const handleTestConnection = async ({ modelId, stream, initiallyEnabledModelIds }: {
    modelId?: string;
    stream: boolean;
    initiallyEnabledModelIds?: ReadonlySet<string>;
  }) => {
    cancelConnectionTest();
    const testingProvider = activeProvider;
    const builtinProvider = isBuiltinModelsProvider(testingProvider);
    const providerConfig = providers[testingProvider];
    const testGeneration = connectionTestRef.current.generation;
    const isCurrentTest = () => connectionTestRef.current.generation === testGeneration;
    setIsTesting(true);
    setTestResult(null);
    if (!builtinProvider) {
      setModelConnectionTestStatuses(current => ({
        ...current,
        [testingProvider]: modelId
          ? Object.fromEntries(
              Object.entries(current[testingProvider] ?? {}).filter(
                ([testedModelId]) => testedModelId !== modelId,
              ),
            )
          : {},
      }));
    }

    // Check if provider has valid authentication
    if (
      (providerRequiresApiKey(testingProvider) &&
        (!providerConfig.apiKey.trim() || !providerConfig.baseUrl.trim())) ||
      isDetectingModels
    ) {
      setIsTesting(false);
      connectionTestRef.current.requestId = null;
      return;
    }

    const originalModels = providerConfig.models ?? [];
    const modelsToTest = selectModelsForConnectionTest(originalModels, modelId).map(model => ({
      ...model,
    }));
    const scope = {
      modelId,
      initiallyEnabledModelIds: initiallyEnabledModelIds ?? new Set(
        modelsToTest.filter(model => model.enabled !== false).map(model => model.id),
      ),
    };
    const baseUrl = builtinProvider
      ? undefined
      : resolveBaseUrl(testingProvider, providerConfig.baseUrl).replace(/\/+$/, '');
    const openaiUrl = baseUrl === undefined ? undefined : `${baseUrl}/chat/completions`;
    const showTestResultModal = (
      result: Omit<ProviderConnectionTestResult, 'provider' | 'providerName' | 'stream' | 'scope' | 'baseUrl' | 'requestUrl'>,
    ) => {
      setTestResult({
        ...result,
        provider: testingProvider,
        providerName: getProviderDisplayName(testingProvider, providerConfig),
        stream,
        scope,
        baseUrl,
        requestUrl: openaiUrl,
      });
    };

    if (originalModels.length === 0) {
      showTestResultModal({ message: i18nService.t('noModelsConfigured') });
      setIsTesting(false);
      connectionTestRef.current.requestId = null;
      return;
    }

    if (modelsToTest.length === 0) {
      setIsTesting(false);
      connectionTestRef.current.requestId = null;
      return;
    }

    const requestLog = openaiUrl === undefined ? [] : [`${i18nService.t('testRequestUrl')}: ${openaiUrl}`];
    const expectedFormat = stream ? ModelConnectionTestFormat.EventStream : ModelConnectionTestFormat.Json;
    const timeoutMessage = i18nService
      .t('connectionTestTimeout')
      .replace('{seconds}', String(MODEL_CONNECTION_TEST_TIMEOUT_MS / 1000));
    const failureMessage = (error: unknown): string =>
      error instanceof Error && (!builtinProvider || error.message === timeoutMessage)
        ? error.message
        : i18nService.t('connectionFailed');
    const failureLogDetail = (error: unknown): string => builtinProvider
      ? failureMessage(error)
      : error instanceof Error ? error.stack || error.message : stringifyConnectivityLogValue(error);
    try {
      showTestResultModal(
        {
          message: i18nService.t('testing'),
          modelResults: modelsToTest.map(model => ({
            status: 'pending',
            modelLabel: model.name?.trim() || model.id,
            modelId: model.id,
          })),
        },
      );

      const results: CompletedModelConnectionTestResult[] = [];
      for (const model of modelsToTest) {
        if (!isCurrentTest()) {
          return;
        }
        const modelLabel = model.name?.trim() || model.id;
        updateConnectionTestModelResult({
          status: 'testing',
          modelLabel,
          modelId: model.id,
        });
        await waitForNextPaint();
        if (!isCurrentTest()) {
          return;
        }

        const requestId = `model-connection-test-${crypto.randomUUID()}`;
        connectionTestRef.current.requestId = requestId;

        try {
          let request: Promise<ConnectionProbeResult>;
          if (openaiUrl === undefined) {
            request = window.electron.api.testBuiltinModel({ modelId: model.id, requestId, stream })
              .catch(() => ({ outcome: BuiltinModelProbeOutcome.Interrupted }));
          } else {
            const body = buildModelConnectionTestRequestBody(model.id, MODEL_CONNECTION_TEST_MAX_TOKENS, { stream });
            const headers = mergeModelProviderHeaders(
              buildOpenAIJsonRequestHeaders(body, providerConfig.apiKey, {
                accept: getModelConnectionTestAcceptHeader(stream),
                includeContentLength: false,
              }),
              providerConfig.headers,
            );
            request = window.electron.api.fetch({
              url: openaiUrl, method: 'POST', headers, body, requestId,
              purpose: NetworkFetchPurpose.ModelConnectionTest,
            }).then(response => ({ outcome: BuiltinModelProbeOutcome.Completed, response }));
          }
          const outcome = await withModelConnectionTestTimeout(
            request,
            () => window.electron.api.cancelFetch(requestId),
            timeoutMessage,
          );
          if (!isCurrentTest()) {
            return;
          }
          if (connectionTestRef.current.requestId === requestId) {
            connectionTestRef.current.requestId = null;
          }
          if (outcome.outcome !== BuiltinModelProbeOutcome.Completed) {
            if (outcome.outcome === BuiltinModelProbeOutcome.AuthenticationRejected) {
              onAuthenticationRejected(outcome.issue);
            }
            break;
          }
          const { response } = outcome;
          const data = response.data || {};
          const actualFormat = response.modelConnectionTestFormat;
          const valid = builtinProvider ? data === true : isValidModelConnectionTestResponse(data, stream);
          if (response.ok && actualFormat === expectedFormat && valid) {
            const nextResult: CompletedModelConnectionTestResult = {
              status: 'success',
              modelLabel,
              modelId: model.id,
            };
            results.push(nextResult);
            updateConnectionTestModelResult(nextResult);
            applyModelConnectionTestOutcome(testingProvider, nextResult, initiallyEnabledModelIds);
            continue;
          }

          const unexpectedFormat = response.ok && actualFormat !== undefined && actualFormat !== expectedFormat;
          const transportError = 'error' in response ? response.error : undefined;
          const hasOutputInOtherFormat = !builtinProvider && unexpectedFormat && isValidModelConnectionTestResponse(data, !stream);
          const responseError = builtinProvider
            ? null
            : transportError || (hasOutputInOtherFormat ? null : getConnectivityErrorMessage(data));
          const modeMismatch = unexpectedFormat && !responseError;
          const detail = responseError || (modeMismatch
            ? i18nService.t(stream ? 'connectionTestReceivedJson' : 'connectionTestReceivedEventStream')
            : i18nService.t(response.ok ? 'connectionInvalidResponse' : 'connectionFailed'));

          const nextResult: CompletedModelConnectionTestResult = {
            status: 'failed',
            modelLabel,
            modelId: model.id,
            detail,
            httpStatus: response.status > 0 ? response.status : undefined,
            log: [
              ...requestLog,
              `${i18nService.t('testModel')}: ${modelLabel} (${model.id})`,
              ...(response.status > 0 ? [`${i18nService.t('testStatus')}: ${response.status}`] : []),
              builtinProvider
                ? `${i18nService.t('testError')}: ${detail}`
                : `${i18nService.t('testResponse')}: ${stringifyConnectivityLogValue(data)}`,
            ].join('\n'),
          };
          results.push(nextResult);
          updateConnectionTestModelResult(nextResult);
          applyModelConnectionTestOutcome(testingProvider, nextResult, initiallyEnabledModelIds, !modeMismatch);
        } catch (err) {
          if (!isCurrentTest()) {
            return;
          }
          if (connectionTestRef.current.requestId === requestId) {
            connectionTestRef.current.requestId = null;
          }
          const nextResult: CompletedModelConnectionTestResult = {
            status: 'failed',
            modelLabel,
            modelId: model.id,
            detail: failureMessage(err),
            log: [
              ...requestLog,
              `${i18nService.t('testModel')}: ${modelLabel} (${model.id})`,
              `${i18nService.t('testError')}: ${failureLogDetail(err)}`,
            ].join('\n'),
          };
          results.push(nextResult);
          updateConnectionTestModelResult(nextResult);
          applyModelConnectionTestOutcome(testingProvider, nextResult, initiallyEnabledModelIds);
        }
      }

      if (!isCurrentTest()) {
        return;
      }
      if (results.length === 0) {
        setTestResult(null);
        return;
      }

      const passedCount = results.filter(result => result.status === 'success').length;
      const allPassed = passedCount === modelsToTest.length;
      if (allPassed) {
        enableProvider(testingProvider);
      }

      showTestResultModal(
        {
          message: i18nService
            .t('connectionTestSummary')
            .replace('{tested}', String(results.length))
            .replace('{total}', String(modelsToTest.length)),
          modelResults: results,
        },
      );
    } catch (err) {
      if (!isCurrentTest()) {
        return;
      }
      showTestResultModal(
        {
          message: failureMessage(err),
          modelLabel: modelsToTest[0]?.name?.trim() || modelsToTest[0]?.id,
          modelId: modelsToTest[0]?.id,
          log: [
            ...requestLog,
            `${i18nService.t('testModel')}: ${modelsToTest[0]?.name?.trim() || modelsToTest[0]?.id} (${modelsToTest[0]?.id})`,
            `${i18nService.t('testError')}: ${failureLogDetail(err)}`,
          ].join('\n'),
        },
      );
    } finally {
      if (isCurrentTest()) {
        connectionTestRef.current.requestId = null;
        setIsTesting(false);
      }
    }
  };
  return { handleTestConnection };
}
