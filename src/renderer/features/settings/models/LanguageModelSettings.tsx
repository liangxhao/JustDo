import './modelProviderEditor.css';

import {
  ArrowPathIcon,
  CheckIcon,
  CubeIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  EyeSlashIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  SignalIcon,
  Squares2X2Icon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { normalizeOpenClawProviderId } from '@shared/providers';
import { buildOpenAIChatCompletionsUrl } from '@shared/providers/modelDiscovery';
import React, { useEffect, useState } from 'react';

import {
  type AppConfig,
  defaultConfig,
  getCustomProviderDefaultName,
  getProviderDisplayName,
  isBuiltinModelsProvider,
  isCustomProvider,
  isReservedProviderDisplayName,
  validateDisplayName,
} from '@/app/config';
import { hasConfirmedModelCapabilities } from '@/features/settings/models/modelCapabilityState';
import { getModelActionAvailability } from '@/features/settings/models/modelSettingsAvailability';
import { i18nService } from '@/services/i18n';
import CustomProviderIcon from '@/shared/components/icons/CustomProviderIcon';
import PencilIcon from '@/shared/components/icons/PencilIcon';
import PlusCircleIcon from '@/shared/components/icons/PlusCircleIcon';
import TrashIcon from '@/shared/components/icons/TrashIcon';

import ProviderRequestHeadersModal from './ProviderRequestHeadersModal';

type ProviderType = string;
type ProvidersConfig = NonNullable<AppConfig['providers']>;
type ProviderConfig = ProvidersConfig[string];
const formatContextLength = (tokens: number): string => {
  if (tokens >= 1000000) return `${(tokens / 1000000).toFixed(1)}M`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}K`;
  return String(tokens);
};

const modelToolbarButtonClassName =
  'inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border-input !bg-white px-2.5 text-xs font-medium text-foreground shadow-sm transition-all hover:border-foreground/25 hover:!bg-surface-raised/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/15 disabled:cursor-not-allowed disabled:text-muted disabled:opacity-40 dark:!bg-surface dark:hover:!bg-surface-raised/60';

const modelBulkActionButtonClassName =
  'inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[10px] font-medium text-secondary transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-secondary';

export interface LanguageModelSettingsProps {
  activeProvider: ProviderType;
  providers: ProvidersConfig;
  isTesting: boolean;
  displayNameError: string | null;
  providerRequiresApiKey: (provider: ProviderType) => boolean;
  isProviderReadOnly: (provider: ProviderType, config?: ProviderConfig) => boolean;
  getProviderDefaultBaseUrl: (provider: ProviderType) => string | null;
  handleProviderChange: (provider: ProviderType) => void;
  handleProviderConfigChange: (provider: ProviderType, field: string, value: string) => void;
  toggleProviderEnabled: (provider: ProviderType) => void;
  handleAddCustomProvider: () => void;
  handleAddModel: () => void;
  handleDetectModels: () => void;
  handleEditModel: (
    modelId: string,
    modelName: string,
    supportsImage?: boolean,
    contextLength?: number,
    maxTokens?: number,
    capabilitiesConfirmed?: boolean,
  ) => void;
  handleDeleteModel: (modelId: string) => void;
  handleModelEnabledChange: (modelId: string, enabled: boolean) => void;
  handleSetAllModelsEnabled: (enabled: boolean) => void;
  handleTestConnection: () => void;
  handleTestModelConnection: (modelId: string) => void;
  handleRefreshBuiltinModels: () => void;
  isRefreshingBuiltinModels: boolean;
  isDetectingModels: boolean;
  modelDiscoveryMessage: string | null;
  modelConnectionTestStatuses: Record<string, 'success' | 'failed'>;
  setDisplayNameError: (value: string | null) => void;
  setProviders: React.Dispatch<React.SetStateAction<ProvidersConfig>>;
  setError: (value: string | null) => void;
  onRequestDeleteProvider: (provider: ProviderType) => void;
}

const LanguageModelSettings: React.FC<LanguageModelSettingsProps> = ({
  activeProvider,
  providers,
  isTesting,
  providerRequiresApiKey,
  isProviderReadOnly,
  getProviderDefaultBaseUrl,
  handleProviderChange,
  handleProviderConfigChange,
  toggleProviderEnabled,
  handleAddCustomProvider,
  handleAddModel,
  handleDetectModels,
  handleEditModel,
  handleDeleteModel,
  handleModelEnabledChange,
  handleSetAllModelsEnabled,
  handleTestConnection,
  handleTestModelConnection,
  handleRefreshBuiltinModels,
  isRefreshingBuiltinModels,
  isDetectingModels,
  modelDiscoveryMessage,
  modelConnectionTestStatuses,
  displayNameError,
  setDisplayNameError,
  setProviders,
  onRequestDeleteProvider,
}) => {
  const [isApiKeyVisible, setIsApiKeyVisible] = useState(false);
  const [isHeadersModalOpen, setIsHeadersModalOpen] = useState(false);
  useEffect(() => {
    setIsApiKeyVisible(false);
    setIsHeadersModalOpen(false);
  }, [activeProvider]);
  const activeConfig: ProviderConfig = providers[activeProvider] ??
    Object.values(providers)[0] ?? {
      enabled: false,
      apiKey: '',
      baseUrl: '',
      apiFormat: 'openai',
      models: [],
    };
  const isReadOnly = isProviderReadOnly(activeProvider, activeConfig);
  const isBaseUrlLocked = false;
  const chatCompletionsUrl = activeConfig.baseUrl.trim()
    ? buildOpenAIChatCompletionsUrl(activeConfig.baseUrl)
    : '';
  const hasModels = (activeConfig.models?.length ?? 0) > 0;
  const allModelsEnabled =
    hasModels && (activeConfig.models ?? []).every(model => model.enabled !== false);
  const noModelsEnabled =
    hasModels && (activeConfig.models ?? []).every(model => model.enabled === false);
  const isModelActionBusy = isTesting || isDetectingModels || isRefreshingBuiltinModels;
  const actionAvailability = getModelActionAvailability({
    requiresCredentials: providerRequiresApiKey(activeProvider),
    baseUrl: activeConfig.baseUrl,
    apiKey: activeConfig.apiKey,
    modelCount: activeConfig.models?.length ?? 0,
    busy: isModelActionBusy,
  });
  const modelActionDisabledReason = !actionAvailability.credentialsReady
    ? i18nService.t('modelActionsRequireCredentials')
    : undefined;
  const providerEntries = Object.entries(providers);

  return (
    <div className="model-provider-editor flex w-full min-w-0 flex-wrap items-start gap-5">
      <div className="model-provider-list space-y-1.5">
        <div className="mb-2 flex h-8 items-center px-1">
          <h3 className="text-sm font-medium text-foreground">{i18nService.t('modelProviders')}</h3>
        </div>

        {providerEntries.map(([provider, config]) => {
          const providerKey = provider as ProviderType;
          const isCustom = isCustomProvider(provider);
          const readOnlyProviderRow = isProviderReadOnly(providerKey, config);
          const displayLabel =
            providerKey === 'builtin_models'
              ? i18nService.t('builtinModelsProvider')
              : getProviderDisplayName(providerKey, config);

          return (
            <div
              key={provider}
              onClick={() => handleProviderChange(providerKey)}
              className={`group flex min-h-12 cursor-pointer items-center rounded-xl border p-2 transition-colors ${
                activeProvider === provider
                  ? 'border-primary/35 bg-primary-muted text-primary'
                  : 'border-transparent bg-surface hover:bg-surface-raised'
              }`}
            >
              <div className="flex flex-1 items-center min-w-0">
                <div className="mr-2 flex h-7 w-7 items-center justify-center shrink-0">
                  <span className="text-foreground">
                    {isCustom ? (
                      <CustomProviderIcon />
                    ) : isBuiltinModelsProvider(providerKey) ? (
                      <CubeIcon className="h-5 w-5" />
                    ) : null}
                  </span>
                </div>
                <div className="flex flex-col min-w-0">
                  <span
                    className={`text-sm font-medium truncate ${
                      activeProvider === provider ? 'text-primary' : 'text-foreground'
                    }`}
                  >
                    {displayLabel}
                  </span>
                  {isCustom && (
                    <span className="text-[9px] leading-tight mt-0.5 text-primary">
                      {i18nService.t('customBadge')}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center space-x-1 shrink-0">
                {isCustom && (
                  <button
                    type="button"
                    className="opacity-0 group-hover:opacity-100 transition-opacity text-secondary hover:text-red-500 p-0.5"
                    onClick={e => {
                      e.stopPropagation();
                      onRequestDeleteProvider(providerKey);
                    }}
                    title={i18nService.t('deleteCustomProvider')}
                  >
                    <XMarkIcon className="h-3.5 w-3.5" />
                  </button>
                )}
                {!readOnlyProviderRow && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.enabled}
                    onClick={e => {
                      e.stopPropagation();
                      toggleProviderEnabled(providerKey);
                    }}
                    className={`relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors ${
                      config.enabled ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                        config.enabled ? 'translate-x-[18px]' : 'translate-x-1'
                      }`}
                    />
                  </button>
                )}
              </div>
            </div>
          );
        })}

        <button
          type="button"
          onClick={handleAddCustomProvider}
          disabled={isModelActionBusy}
          className="mt-2 h-9 w-full rounded-xl border border-dashed border-border px-3 text-xs font-medium text-secondary transition-all hover:border-primary/50 hover:bg-primary-muted/40 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          <PlusIcon className="mr-1 inline h-3.5 w-3.5" />
          {i18nService.t('addCustomProvider')}
        </button>
      </div>

      <div className="model-provider-details">
        <div className="flex flex-col gap-3">
          {!isBuiltinModelsProvider(activeProvider) && (
            <div className="mx-auto flex w-full max-w-md items-start gap-3">
              <label
                htmlFor={`${activeProvider}-displayName`}
                className="shrink-0 py-1.5 text-xs font-medium text-foreground"
              >
                {i18nService.t('customDisplayName')}
              </label>
              <div className="min-w-0 flex-1">
                <input
                  type="text"
                  id={`${activeProvider}-displayName`}
                  value={(activeConfig as ProviderConfig)?.displayName ?? ''}
                  onChange={e => {
                    const value = e.target.value;
                    const validation = validateDisplayName(value);
                    const duplicateName = Object.entries(providers).some(
                      ([providerKey, providerConfig]) =>
                        providerKey !== activeProvider &&
                        isCustomProvider(providerKey) &&
                        normalizeOpenClawProviderId(
                          getProviderDisplayName(providerKey, providerConfig),
                        ) === normalizeOpenClawProviderId(value),
                    );
                    const nameError = isReservedProviderDisplayName(value)
                      ? i18nService.t('providerNameReserved')
                      : duplicateName
                        ? i18nService.t('providerNameExists')
                        : validation.valid
                          ? undefined
                          : i18nService.t('providerNameInvalid');
                    setDisplayNameError(nameError ?? null);
                    handleProviderConfigChange(activeProvider, 'displayName', value);
                  }}
                  aria-invalid={displayNameError ? true : undefined}
                  aria-describedby={
                    displayNameError ? `${activeProvider}-displayName-error` : undefined
                  }
                  className={`block w-full rounded-xl border border-border-input bg-surface px-3 py-1.5 text-center text-xs text-foreground shadow-sm transition-colors hover:border-primary/40 focus:border-primary focus:ring-1 focus:ring-primary/30 ${displayNameError ? 'border-red-500 focus:border-red-500' : ''}`}
                  placeholder={getCustomProviderDefaultName(activeProvider)}
                />
                {displayNameError && (
                  <p
                    id={`${activeProvider}-displayName-error`}
                    role="alert"
                    className="mt-1 text-xs text-red-500"
                  >
                    {displayNameError}
                  </p>
                )}
              </div>
            </div>
          )}

          {!isReadOnly && (
            <div className="rounded-xl border border-border bg-surface p-3">
              <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                <h3 className="shrink-0 text-xs font-semibold text-foreground">
                  {i18nService.t('providerCredentials')}
                </h3>
                <span className="min-w-0 text-[10px] text-muted">
                  {i18nService.t('providerCredentialsHint')}
                </span>
                {!isBuiltinModelsProvider(activeProvider) && (
                  <button
                    type="button"
                    onClick={() => setIsHeadersModalOpen(true)}
                    disabled={isModelActionBusy}
                    className="ml-auto inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border-input bg-background px-2.5 text-[11px] font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Squares2X2Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    {i18nService.t('providerHeadersButton')}
                    {Object.keys(activeConfig.headers ?? {}).length > 0 && (
                      <span className="rounded-full bg-primary-muted px-1.5 text-[9px] text-primary">
                        {Object.keys(activeConfig.headers ?? {}).length}
                      </span>
                    )}
                  </button>
                )}
              </div>
              <div className="model-provider-credentials grid gap-2.5">
                <div>
                  <label
                    htmlFor={`${activeProvider}-baseUrl`}
                    className="block text-xs font-medium text-foreground mb-1"
                  >
                    {i18nService.t('baseUrl')}
                    {isCustomProvider(activeProvider) && <span className="text-red-500"> *</span>}
                  </label>
                  <input
                    type="text"
                    id={`${activeProvider}-baseUrl`}
                    value={activeConfig.baseUrl}
                    onChange={e =>
                      handleProviderConfigChange(activeProvider, 'baseUrl', e.target.value)
                    }
                    disabled={isBaseUrlLocked || isModelActionBusy}
                    className={`block w-full rounded-xl border border-border-input !bg-white px-3 py-1.5 pr-8 text-xs text-foreground shadow-sm transition-colors hover:border-primary/40 focus:border-primary focus:ring-1 focus:ring-primary/30 dark:!bg-surface ${isBaseUrlLocked || isModelActionBusy ? 'opacity-50 cursor-not-allowed' : ''}`}
                    placeholder={
                      getProviderDefaultBaseUrl(activeProvider) ||
                      defaultConfig.providers?.[activeProvider]?.baseUrl ||
                      i18nService.t('baseUrlPlaceholder')
                    }
                    required={isCustomProvider(activeProvider)}
                  />
                  <div
                    className={`mt-1 min-h-[15px] truncate px-1 font-mono text-[10px] text-muted ${chatCompletionsUrl ? '' : 'invisible'}`}
                    title={chatCompletionsUrl || undefined}
                    aria-hidden={!chatCompletionsUrl}
                  >
                    {chatCompletionsUrl || '\u00a0'}
                  </div>
                </div>

                {!isBuiltinModelsProvider(activeProvider) && (
                  <div>
                    <label
                      htmlFor={`${activeProvider}-apiKey`}
                      className="block text-xs font-medium text-foreground mb-1"
                    >
                      {i18nService.t('apiKey')}
                      {isCustomProvider(activeProvider) && <span className="text-red-500"> *</span>}
                    </label>
                    <div className="relative">
                      <input
                        type={isApiKeyVisible ? 'text' : 'password'}
                        id={`${activeProvider}-apiKey`}
                        value={activeConfig.apiKey}
                        onChange={e =>
                          handleProviderConfigChange(activeProvider, 'apiKey', e.target.value)
                        }
                        disabled={isModelActionBusy}
                        className="block w-full rounded-xl border border-border-input !bg-white pl-3 pr-10 py-1.5 text-xs text-foreground shadow-sm transition-colors hover:border-primary/40 focus:border-primary focus:ring-1 focus:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-50 dark:!bg-surface"
                        placeholder={i18nService.t('apiKeyPlaceholder')}
                        required={isCustomProvider(activeProvider)}
                      />
                      <button
                        type="button"
                        onClick={() => setIsApiKeyVisible(visible => !visible)}
                        aria-label={i18nService.t(isApiKeyVisible ? 'hideApiKey' : 'showApiKey')}
                        title={i18nService.t(isApiKeyVisible ? 'hideApiKey' : 'showApiKey')}
                        aria-controls={`${activeProvider}-apiKey`}
                        aria-pressed={isApiKeyVisible}
                        className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-xl text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                      >
                        {isApiKeyVisible ? (
                          <EyeSlashIcon className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <EyeIcon className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          <ProviderRequestHeadersModal
            isOpen={isHeadersModalOpen && !isBuiltinModelsProvider(activeProvider)}
            providerName={getProviderDisplayName(activeProvider, activeConfig)}
            headers={activeConfig.headers}
            onClose={() => setIsHeadersModalOpen(false)}
            onSave={headers =>
              setProviders(current => ({
                ...current,
                [activeProvider]: {
                  ...current[activeProvider],
                  ...(Object.keys(headers).length > 0 ? { headers } : { headers: undefined }),
                },
              }))
            }
          />

          <div className="flex min-h-[220px] flex-col rounded-xl border border-border bg-surface p-3">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3 className="text-xs font-semibold text-foreground">
                  {i18nService.t('availableModels')}
                </h3>
                {hasModels && (
                  <div className="flex items-center gap-0.5 rounded-lg bg-surface-raised/70 p-0.5">
                    <button
                      type="button"
                      onClick={() => handleSetAllModelsEnabled(true)}
                      disabled={isModelActionBusy || allModelsEnabled}
                      className={modelBulkActionButtonClassName}
                    >
                      <CheckIcon className="h-3 w-3" />
                      {i18nService.t('selectAllModels')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSetAllModelsEnabled(false)}
                      disabled={isModelActionBusy || noModelsEnabled}
                      className={modelBulkActionButtonClassName}
                    >
                      <XMarkIcon className="h-3 w-3" />
                      {i18nService.t('deselectAllModels')}
                    </button>
                  </div>
                )}
              </div>
              {(isBuiltinModelsProvider(activeProvider) || !isReadOnly) && (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  {!isReadOnly && (
                    <>
                      <button
                        type="button"
                        onClick={handleDetectModels}
                        disabled={!actionAvailability.canManageModels}
                        title={modelActionDisabledReason}
                        className={modelToolbarButtonClassName}
                      >
                        {isDetectingModels ? (
                          <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <MagnifyingGlassIcon className="h-3.5 w-3.5" />
                        )}
                        {isDetectingModels
                          ? i18nService.t('detectingModels')
                          : i18nService.t('detectModels')}
                      </button>
                      <button
                        type="button"
                        onClick={handleAddModel}
                        disabled={!actionAvailability.canManageModels}
                        title={modelActionDisabledReason}
                        className={modelToolbarButtonClassName}
                      >
                        <PlusCircleIcon className="h-3.5 w-3.5" />
                        {i18nService.t('manualAddModel')}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={handleTestConnection}
                    disabled={!actionAvailability.canTestConnection}
                    title={
                      !hasModels
                        ? i18nService.t('connectionTestRequiresModels')
                        : modelActionDisabledReason
                    }
                    className={`${modelToolbarButtonClassName} shrink-0`}
                  >
                    <SignalIcon className="h-3.5 w-3.5" />
                    {isTesting ? i18nService.t('testing') : i18nService.t('testConnection')}
                  </button>
                  {activeProvider === 'builtin_models' && (
                    <button
                      type="button"
                      onClick={handleRefreshBuiltinModels}
                      disabled={isModelActionBusy}
                      className={modelToolbarButtonClassName}
                    >
                      <ArrowPathIcon
                        className={`h-3.5 w-3.5 ${isRefreshingBuiltinModels ? 'animate-spin' : ''}`}
                      />
                      {i18nService.t('refresh')}
                    </button>
                  )}
                </div>
              )}
            </div>

            {modelDiscoveryMessage && !isReadOnly && (
              <div className="mb-2 rounded-xl bg-primary-muted px-3 py-2 text-[11px] text-primary">
                {modelDiscoveryMessage}
              </div>
            )}

            <div className="min-h-[120px] flex-1 space-y-2 overflow-y-auto">
              {(activeConfig.models ?? []).map(model => {
                const capabilitiesConfirmed = isReadOnly || hasConfirmedModelCapabilities(model);
                const connectionTestStatus = modelConnectionTestStatuses[model.id];
                return (
                  <div
                    key={model.id}
                    className="rounded-lg border border-border-subtle bg-background p-2.5 transition-colors hover:border-primary/35"
                  >
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-[1_1_9rem] items-center gap-1.5">
                        <div className="flex w-3 shrink-0 items-center justify-center">
                          {connectionTestStatus && (
                            <div
                              className={`h-2 w-2 rounded-full ${
                                connectionTestStatus === 'success' ? 'bg-green-400' : 'bg-red-500'
                              }`}
                              title={i18nService.t(
                                connectionTestStatus === 'success'
                                  ? 'connectionSuccess'
                                  : 'connectionFailed',
                              )}
                            />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="text-foreground font-medium text-[11px] truncate">
                            {model.name}
                          </div>
                        </div>
                      </div>
                      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 whitespace-nowrap">
                        {!isReadOnly && !capabilitiesConfirmed && (
                          <button
                            type="button"
                            onClick={() =>
                              handleEditModel(
                                model.id,
                                model.name,
                                model.supportsImage,
                                model.contextLength,
                                model.maxTokens,
                                model.capabilitiesConfirmed,
                              )
                            }
                            className="rounded-md p-0.5 text-red-500 transition-colors hover:bg-red-500/10 hover:text-red-600"
                            title={i18nService.t('modelCapabilitiesNeedConfirmation')}
                            aria-label={i18nService.t('modelCapabilitiesNeedConfirmation')}
                          >
                            <ExclamationTriangleIcon className="h-4 w-4" />
                          </button>
                        )}
                        {capabilitiesConfirmed && model.supportsImage && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-primary-muted text-primary">
                            {i18nService.t('imageInput')}
                          </span>
                        )}
                        {capabilitiesConfirmed && model.contextLength && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-surface-raised text-secondary">
                            {i18nService.t('contextShort')}{' '}
                            {formatContextLength(model.contextLength)}
                          </span>
                        )}
                        {capabilitiesConfirmed && model.maxTokens && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-surface-raised text-secondary">
                            {i18nService.t('outputShort')} {formatContextLength(model.maxTokens)}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleTestModelConnection(model.id)}
                          disabled={!actionAvailability.canTestConnection}
                          className="rounded-md p-0.5 text-secondary transition-colors hover:bg-primary-muted hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
                          title={i18nService.t('testThisModel')}
                          aria-label={`${i18nService.t('testThisModel')}: ${model.name}`}
                        >
                          <SignalIcon className="h-3.5 w-3.5" />
                        </button>
                        {!isReadOnly && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                handleEditModel(
                                  model.id,
                                  model.name,
                                  model.supportsImage,
                                  model.contextLength,
                                  model.maxTokens,
                                  model.capabilitiesConfirmed,
                                )
                              }
                              disabled={isModelActionBusy}
                              className="rounded-md p-0.5 text-secondary transition-colors hover:bg-primary-muted hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
                              title={i18nService.t('editModel')}
                              aria-label={`${i18nService.t('editModel')}: ${model.name}`}
                            >
                              <PencilIcon className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteModel(model.id)}
                              disabled={isModelActionBusy}
                              className="rounded-md p-0.5 text-secondary transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-40"
                              title={i18nService.t('deleteModel')}
                              aria-label={`${i18nService.t('deleteModel')}: ${model.name}`}
                            >
                              <TrashIcon className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={model.enabled !== false}
                          aria-label={`${i18nService.t('includeModelInAvailableModels')}: ${model.name}`}
                          title={i18nService.t('includeModelInAvailableModels')}
                          disabled={isModelActionBusy}
                          onClick={() =>
                            handleModelEnabledChange(model.id, model.enabled === false)
                          }
                          className={`ml-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border bg-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50 ${
                            model.enabled !== false
                              ? 'border-primary text-primary hover:border-primary-hover hover:text-primary-hover'
                              : 'border-border text-transparent hover:border-secondary'
                          }`}
                        >
                          <CheckIcon className="h-3.5 w-3.5" strokeWidth={2.5} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

              {(!activeConfig.models || activeConfig.models.length === 0) && (
                <div className="flex min-h-[140px] flex-col items-center justify-center rounded-lg bg-surface-raised/40 p-5 text-center">
                  <CubeIcon className="mb-2 h-5 w-5 text-muted" />
                  <p className="text-xs font-medium text-secondary">
                    {i18nService.t('noModelsAvailable')}
                  </p>
                  {!isReadOnly && (
                    <p className="mt-1 text-[10px] text-muted">
                      {actionAvailability.credentialsReady
                        ? i18nService.t('emptyModelListHint')
                        : i18nService.t('modelActionsRequireCredentials')}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default LanguageModelSettings;
