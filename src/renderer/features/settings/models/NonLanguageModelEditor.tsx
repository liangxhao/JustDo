import './modelProviderEditor.css';

import {
  ArrowPathIcon,
  CubeIcon,
  EyeIcon,
  EyeSlashIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  PlusIcon,
  SignalIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import {
  type ApiFetchOptions,
  BuiltinModelProbeOutcome,
  NetworkFetchPurpose,
} from '@shared/network/network';
import { normalizeOpenClawProviderId, ProviderName } from '@shared/providers';
import {
  compareEmbeddingModelIds,
  getDefaultEmbeddingModelSelection,
  normalizeEmbeddingModelBaseUrl,
} from '@shared/providers/embeddingModels';
import { parseProviderModelsResponse } from '@shared/providers/modelDiscovery';
import {
  findNativeVideoProvider,
  isNativeVideoModelSupported,
  type NATIVE_VIDEO_PROVIDERS,
} from '@shared/providers/nativeVideoProviders';
import { LocalSpeechModelKind } from '@shared/speech/localSpeechModels';
import {
  isOnlineSpeechBindingEndpointValid,
  isOnlineSpeechModelKind,
  type OnlineSpeechModelParameters,
  type OnlineSpeechProviderProtocol,
  parseOnlineSpeechModelParameters,
  parseOnlineSpeechProviderProtocol,
} from '@shared/speech/onlineSpeechModels';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { AppConfig, OnlineModelVoiceConfig } from '@/app/config';
import {
  getDefaultSpeechProviderProtocol,
  getSpeechProviderProtocolHint,
  getSpeechProviderProtocolOptions,
} from '@/features/speech/onlineSpeechPresentation';
import { i18nService } from '@/services/i18n';
import ThemedSelect from '@/shared/components/ui/ThemedSelect';

import BuiltinSpeechModelCatalog from './BuiltinSpeechModelCatalog';
import { buildEmbeddingModelTestRequest, discoverEmbeddingModels } from './embeddingModelActions';
import {
  MODEL_CONNECTION_TEST_TIMEOUT_MS,
  withModelConnectionTestTimeout,
} from './modelConnectionTest';
import ModelConnectionTestDialog, {
  type ModelConnectionTestDialogHost,
  type ModelConnectionTestDialogResult,
} from './ModelConnectionTestDialog';
import {
  getNonLanguageModelCategoryValidationError,
  getNonLanguageModelProviderNameError,
  type NonLanguageModelCategory,
} from './nonLanguageModelConfig';
import {
  buildNonLanguageModelEndpointPreview,
  buildNonLanguageModelModelsUrl,
  buildNonLanguageModelOpenApiUrl,
  buildVoiceDiscoveryUrls,
  type NonLanguageModelKind,
  normalizeNonLanguageModelBaseUrl,
} from './nonLanguageModelUrls';
import type { ModelConnectionTestResult } from './providerSettingsConfig';
import SpeechModelOptionsEditor from './SpeechModelOptionsEditor';

export type { NonLanguageModelKind } from './nonLanguageModelUrls';
export {
  buildNonLanguageModelEndpointPreview,
  buildNonLanguageModelModelsUrl,
  normalizeNonLanguageModelBaseUrl,
} from './nonLanguageModelUrls';

type Category = NonNullable<AppConfig['onlineModelProviders']>[NonLanguageModelKind];
type Provider = NonNullable<Category>['providers'][string];

const PROTOCOL_HINT_KEYS = {
  'speech-recognition': 'customRecognitionProtocolHint',
  'speech-synthesis': 'customSynthesisProtocolHint',
  'realtime-voice': 'customRealtimeVoiceProtocolHint',
  embedding: 'customEmbeddingProtocolHint',
  image: 'customImageProtocolHint',
  video: 'customVideoProtocolHint',
  decision: 'customDecisionProtocolHint',
} as const;

const DISCOVERY_TIMEOUT_MS = 10_000;

type DiscoveredVoice = OnlineModelVoiceConfig;
type DiscoveredModel = { id: string; name: string; voices?: DiscoveredVoice[] };
type DetectionRequestsRef = React.MutableRefObject<Set<string>>;
type EmbeddingModelTest = ModelConnectionTestDialogResult & {
  modelResults: [ModelConnectionTestResult];
};

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const trapDialogTab = (event: React.KeyboardEvent<HTMLDivElement>): void => {
  if (event.key !== 'Tab') return;
  const focusable = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter(element => !element.hasAttribute('hidden'));
  if (focusable.length === 0) {
    event.preventDefault();
    event.currentTarget.focus();
    return;
  }
  const currentIndex = focusable.indexOf(document.activeElement as HTMLElement);
  const nextIndex = event.shiftKey
    ? currentIndex <= 0
      ? focusable.length - 1
      : currentIndex - 1
    : currentIndex < 0 || currentIndex === focusable.length - 1
      ? 0
      : currentIndex + 1;
  event.preventDefault();
  focusable[nextIndex]?.focus();
};

const handleDialogConfirmKey = (
  event: React.KeyboardEvent<HTMLDivElement>,
  confirm: () => void,
): boolean => {
  if (
    event.key !== 'Enter' ||
    event.nativeEvent.isComposing ||
    event.target instanceof HTMLButtonElement
  ) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  confirm();
  return true;
};

const cancelDetectionRequests = (requests: DetectionRequestsRef): void => {
  requests.current.forEach(
    requestId => void window.electron.api.cancelFetch(requestId).catch(() => undefined),
  );
  requests.current.clear();
};

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export const parseDiscoveredVoices = (payload: unknown, modelId: string): DiscoveredVoice[] => {
  const root = toRecord(payload);
  const data = toRecord(root?.data);
  const catalogValues = (value: unknown): unknown[] => {
    if (Array.isArray(value)) return value;
    const record = toRecord(value);
    if (!record) return [];
    return Object.entries(record).map(([id, item]) => {
      if (typeof item === 'string') return { id, name: item };
      const itemRecord = toRecord(item);
      return itemRecord ? { id, ...itemRecord } : item;
    });
  };
  const candidates = [
    ...(Array.isArray(payload) ? payload : []),
    ...catalogValues(root?.voices),
    ...(Array.isArray(root?.data) ? root.data : []),
    ...catalogValues(data?.voices),
    ...catalogValues(data?.builtins),
    ...catalogValues(data?.custom),
    ...catalogValues(root?.builtins),
    ...catalogValues(root?.custom),
  ];
  const voices = new Map<string, DiscoveredVoice>();

  const addVoice = (value: unknown): void => {
    if (typeof value === 'string') {
      const id = value.trim();
      if (id) voices.set(id, { id, name: id });
      return;
    }

    const record = toRecord(value);
    if (!record) return;
    const nestedVoices = catalogValues(record.voices);
    if (nestedVoices.length > 0) {
      const nestedModel = String(
        record.model_id ?? record.modelId ?? record.model ?? record.id ?? '',
      );
      if (!nestedModel || nestedModel === modelId) nestedVoices.forEach(addVoice);
      return;
    }

    const supportedModels = [record.model_id, record.modelId, record.model]
      .filter((item): item is string => typeof item === 'string')
      .concat(
        Array.isArray(record.models)
          ? record.models.filter((item): item is string => typeof item === 'string')
          : [],
      );
    if (supportedModels.length > 0 && !supportedModels.includes(modelId)) return;
    const rawId = record.voice_id ?? record.voiceId ?? record.id ?? record.value;
    if (typeof rawId !== 'string' || !rawId.trim()) return;
    const id = rawId.trim();
    const rawName = record.name ?? record.label;
    voices.set(id, {
      id,
      name: typeof rawName === 'string' && rawName.trim() ? rawName.trim() : id,
    });
  };

  candidates.forEach(addVoice);
  return [...voices.values()];
};

const resolveOpenApiSchema = (
  root: Record<string, unknown>,
  value: unknown,
): Record<string, unknown> | null => {
  const schema = toRecord(value);
  const reference = schema?.$ref;
  if (typeof reference !== 'string' || !reference.startsWith('#/')) return schema;
  return reference
    .slice(2)
    .split('/')
    .reduce<unknown>(
      (current, segment) => toRecord(current)?.[decodeURIComponent(segment)],
      root,
    ) as Record<string, unknown> | null;
};

export const parseOpenApiDefaultModels = (
  payload: unknown,
  kind: NonLanguageModelKind,
  endpointUrl: string,
): DiscoveredModel[] => {
  const root = toRecord(payload);
  const paths = toRecord(root?.paths);
  if (!root || !paths) return [];
  let endpointPath = '';
  try {
    endpointPath = new URL(endpointUrl).pathname;
  } catch {
    return [];
  }
  const operation = toRecord(toRecord(paths[endpointPath])?.post);
  const content = toRecord(toRecord(operation?.requestBody)?.content);
  const mediaType = toRecord(
    (kind === 'video' || endpointPath.endsWith('/audio/transcriptions')
      ? content?.['multipart/form-data']
      : undefined) ?? content?.['application/json'],
  );
  const schema = resolveOpenApiSchema(root, mediaType?.schema);
  const properties = toRecord(schema?.properties);
  const modelSchema = resolveOpenApiSchema(root, properties?.model);
  const voiceSchema = resolveOpenApiSchema(root, properties?.voice);
  const modelValues = Array.isArray(modelSchema?.enum)
    ? modelSchema.enum
    : modelSchema?.default !== undefined
      ? [modelSchema.default]
      : [];
  const voice =
    kind === 'speech-synthesis' && typeof voiceSchema?.default === 'string'
      ? voiceSchema.default.trim()
      : '';
  return modelValues
    .filter((model): model is string => typeof model === 'string' && Boolean(model.trim()))
    .map(model => ({
      id: model.trim(),
      name: model.trim(),
      ...(voice ? { voices: [{ id: voice, name: voice }] } : {}),
    }));
};

type BuiltinEmbeddingCatalog = {
  models: readonly { id: string; name: string }[];
  onRefresh: () => void;
  isRefreshing: boolean;
  refreshDisabled: boolean;
};

export interface NonLanguageModelEditorProps {
  kind: NonLanguageModelKind;
  category: NonLanguageModelCategory;
  setCategory: React.Dispatch<React.SetStateAction<NonLanguageModelCategory>>;
  initialBuiltinModels?: boolean;
  initialProviderId?: string;
  videoProviders?: readonly (typeof NATIVE_VIDEO_PROVIDERS)[number][];
  builtinEmbeddingCatalog?: BuiltinEmbeddingCatalog;
  connectionTestDialogHost?: ModelConnectionTestDialogHost;
}

const NonLanguageModelEditor: React.FC<NonLanguageModelEditorProps> = ({
  kind,
  category,
  setCategory,
  initialBuiltinModels,
  initialProviderId,
  videoProviders = [],
  builtinEmbeddingCatalog,
  connectionTestDialogHost,
}) => {
  const isEmbedding = kind === 'embedding';
  const supportsCatalogDefault = kind === 'image' || kind === 'video' || kind === 'decision';
  const builtinKind =
    kind === 'speech-recognition'
      ? LocalSpeechModelKind.Asr
      : kind === 'speech-synthesis'
        ? LocalSpeechModelKind.Tts
        : undefined;
  const hasBuiltinCatalog = Boolean(builtinKind || isEmbedding);
  const builtinEmbeddingModels = [...(builtinEmbeddingCatalog?.models ?? [])].sort(
    compareEmbeddingModelIds,
  );
  const embeddingSelection = isEmbedding
    ? getDefaultEmbeddingModelSelection(category.defaultSelection, builtinEmbeddingModels)
    : undefined;
  const defaultProviderId = isEmbedding
    ? embeddingSelection?.providerId
    : category.defaultProviderId;
  const [showBuiltinModels, setShowBuiltinModels] = useState(
    hasBuiltinCatalog &&
      (initialBuiltinModels ??
        (isEmbedding
          ? !category.providers[initialProviderId ?? defaultProviderId ?? '']
          : Object.keys(category.providers).length === 0)),
  );
  const [activeProviderId, setActiveProviderId] = useState(
    initialProviderId && category.providers[initialProviderId]
      ? initialProviderId
      : (supportsCatalogDefault || isEmbedding) &&
          defaultProviderId &&
          category.providers[defaultProviderId]
        ? defaultProviderId
        : (Object.keys(category.providers)[0] ?? ''),
  );
  const [providerDialogOpen, setProviderDialogOpen] = useState(false);
  const [providerName, setProviderName] = useState('');
  const [modelDialog, setModelDialog] = useState<{ previousId?: string } | null>(null);
  const [modelId, setModelId] = useState('');
  const [modelName, setModelName] = useState('');
  const [modelParameters, setModelParameters] = useState<OnlineSpeechModelParameters>({});
  const [modelParametersError, setModelParametersError] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [formError, setFormError] = useState('');
  const [detectingModels, setDetectingModels] = useState(false);
  const [detectionMessage, setDetectionMessage] = useState('');
  const [embeddingModelTest, setEmbeddingModelTest] = useState<EmbeddingModelTest | null>(null);
  const embeddingTestLauncherRef = useRef<HTMLButtonElement | null>(null);
  const [detectedVoices, setDetectedVoices] = useState<DiscoveredVoice[]>([]);
  const [manualVoiceId, setManualVoiceId] = useState('');
  const [detectingVoices, setDetectingVoices] = useState(false);
  const [voiceDetectionMessage, setVoiceDetectionMessage] = useState('');
  const modelDetectionGenerationRef = useRef(0);
  const voiceDetectionGenerationRef = useRef(0);
  const modelDetectionRequestsRef = useRef(new Set<string>());
  const voiceDetectionRequestsRef = useRef(new Set<string>());
  const providerDialogReturnFocusRef = useRef<HTMLElement | null>(null);
  const modelDialogReturnFocusRef = useRef<HTMLElement | null>(null);

  const runCatalogRequest = async <T,>(
    requests: DetectionRequestsRef,
    run: (requestId: string) => Promise<T>,
    timeoutMessage: string,
    timeout: number,
  ): Promise<T> => {
    const requestId = `model-catalog-${crypto.randomUUID()}`;
    requests.current.add(requestId);
    try {
      return await withModelConnectionTestTimeout(
        run(requestId),
        () => window.electron.api.cancelFetch(requestId),
        timeoutMessage,
        timeout,
      );
    } finally {
      requests.current.delete(requestId);
    }
  };

  const fetchWithDiscoveryTimeout = (
    options: Omit<ApiFetchOptions, 'requestId'>,
    requests: DetectionRequestsRef,
  ) =>
    runCatalogRequest(
      requests,
      requestId => window.electron.api.fetch({ ...options, requestId }),
      i18nService.t('customModelDetectionTimeout'),
      DISCOVERY_TIMEOUT_MS,
    );

  useEffect(
    () => () => {
      modelDetectionGenerationRef.current += 1;
      voiceDetectionGenerationRef.current += 1;
      cancelDetectionRequests(modelDetectionRequestsRef);
      cancelDetectionRequests(voiceDetectionRequestsRef);
    },
    [],
  );

  const providerEntries = Object.entries(category.providers).filter(
    ([, provider]) =>
      kind !== 'video' || videoProviders.some(entry => entry.id === provider.nativeVideoProvider),
  );
  const visibleProviderIds = providerEntries.map(([id]) => id);
  const preferredProviderId =
    initialProviderId && visibleProviderIds.includes(initialProviderId)
      ? initialProviderId
      : (supportsCatalogDefault || isEmbedding) &&
          visibleProviderIds.includes(defaultProviderId ?? '')
        ? defaultProviderId
        : visibleProviderIds[0];
  const activeProviderVisible = visibleProviderIds.includes(activeProviderId);
  useEffect(() => {
    if (!activeProviderVisible) {
      setActiveProviderId(preferredProviderId ?? '');
      if (hasBuiltinCatalog && !preferredProviderId && initialBuiltinModels !== false)
        setShowBuiltinModels(true);
    }
  }, [activeProviderVisible, hasBuiltinCatalog, initialBuiltinModels, preferredProviderId]);
  useEffect(() => {
    if (hasBuiltinCatalog && initialBuiltinModels) setShowBuiltinModels(true);
  }, [hasBuiltinCatalog, initialBuiltinModels]);
  useEffect(() => setShowApiKey(false), [activeProviderId]);

  const cancelModelRequests = useCallback((): void => {
    modelDetectionGenerationRef.current += 1;
    cancelDetectionRequests(modelDetectionRequestsRef);
    setEmbeddingModelTest(null);
  }, []);

  const invalidateModelDetection = useCallback((): void => {
    cancelModelRequests();
    setDetectingModels(false);
    setDetectionMessage('');
  }, [cancelModelRequests]);

  const invalidateVoiceDetection = (): void => {
    voiceDetectionGenerationRef.current += 1;
    cancelDetectionRequests(voiceDetectionRequestsRef);
    setDetectingVoices(false);
  };

  const restoreDialogFocus = (target: HTMLElement | null): void => {
    window.requestAnimationFrame(() => {
      if (target?.isConnected) target.focus();
    });
  };

  const closeProviderDialog = (): void => {
    setProviderDialogOpen(false);
    restoreDialogFocus(providerDialogReturnFocusRef.current);
  };

  const closeModelDialog = (): void => {
    invalidateVoiceDetection();
    setModelDialog(null);
    restoreDialogFocus(modelDialogReturnFocusRef.current);
  };

  const activeProvider = activeProviderVisible ? category.providers[activeProviderId] : undefined;
  const customEmbeddingProvider = isEmbedding && !showBuiltinModels ? activeProvider : undefined;
  const embeddingProviderId = customEmbeddingProvider ? activeProviderId : undefined;
  const embeddingBaseUrl = customEmbeddingProvider
    ? normalizeEmbeddingModelBaseUrl(customEmbeddingProvider.baseUrl)
    : undefined;
  const embeddingApiKey = customEmbeddingProvider?.apiKey;
  // A provider import can change the visible connection directly in the draft.
  useLayoutEffect(() => {
    if (isEmbedding) invalidateModelDetection();
  }, [isEmbedding, embeddingProviderId, embeddingBaseUrl, embeddingApiKey, invalidateModelDetection]);
  const testingEmbedding = embeddingModelTest?.modelResults[0].status === 'testing';
  const settingsVisible = connectionTestDialogHost?.visible ?? true;
  const testedEmbeddingModel = embeddingModelTest
    ? (showBuiltinModels ? builtinEmbeddingModels : customEmbeddingProvider?.models)?.find(
        model => model.id === embeddingModelTest.modelResults[0].modelId,
      )
    : undefined;
  const canTestEmbedding =
    !detectingModels &&
    !testingEmbedding &&
    (showBuiltinModels ? builtinEmbeddingCatalog?.refreshDisabled === false : Boolean(embeddingBaseUrl));

  useLayoutEffect(() => {
    if (embeddingModelTest && (!settingsVisible || !testedEmbeddingModel)) cancelModelRequests();
  }, [cancelModelRequests, embeddingModelTest, settingsVisible, testedEmbeddingModel]);

  let speechProviderProtocol: OnlineSpeechProviderProtocol | undefined;
  let speechProviderProtocolInvalid = false;
  if (activeProvider && isOnlineSpeechModelKind(kind)) {
    try {
      speechProviderProtocol = parseOnlineSpeechProviderProtocol(activeProvider, kind);
    } catch {
      speechProviderProtocolInvalid = true;
    }
  }
  const speechConnectionInvalid = Boolean(
    speechProviderProtocol &&
    activeProvider?.baseUrl.trim() &&
    !isOnlineSpeechBindingEndpointValid(activeProvider, {
      id: 'provider',
      ...speechProviderProtocol,
    }),
  );
  const nativeVideoProvider =
    kind === 'video' ? findNativeVideoProvider(activeProvider?.nativeVideoProvider) : undefined;
  const canEditModels = kind !== 'video' || Boolean(nativeVideoProvider);
  const requiresApiKey = kind === 'decision';
  const requiresBaseUrl = kind === 'decision' || kind === 'video' || isEmbedding;
  const defaultProvider =
    supportsCatalogDefault && category.defaultProviderId
      ? category.providers[category.defaultProviderId]
      : undefined;
  const hasDefaultModel = isEmbedding
    ? Boolean(
        embeddingSelection &&
        (embeddingSelection.providerId === ProviderName.BuiltinModels
          ? builtinEmbeddingModels
          : (category.providers[embeddingSelection.providerId]?.models ?? [])
        ).some(model => model.id === embeddingSelection.modelId),
      )
    : Boolean(defaultProvider?.models.some(model => model.id === defaultProvider.defaultModel));
  const hasCatalogModels = providerEntries.some(([, provider]) => provider.models.length > 0);
  const defaultHintKey = !hasCatalogModels
    ? 'catalogDefaultAddModelsHint'
    : hasDefaultModel
      ? 'catalogDefaultConfiguredHint'
      : 'catalogDefaultSelectHint';
  const missingEmbeddingDefault =
    isEmbedding && Boolean(category.defaultSelection) && !hasDefaultModel;
  const builtinEmbeddingIsDefault =
    isEmbedding && hasDefaultModel && defaultProviderId === ProviderName.BuiltinModels;
  const endpointPreview =
    activeProvider &&
    canEditModels &&
    !speechConnectionInvalid &&
    (!isOnlineSpeechModelKind(kind) || speechProviderProtocol)
      ? buildNonLanguageModelEndpointPreview(kind, activeProvider.baseUrl, speechProviderProtocol)
      : '';

  const providerNameError = (name: string, currentId?: string): string =>
    getNonLanguageModelProviderNameError(category, name, currentId);

  const updateProvider = (
    patch: Partial<Provider>,
    modelChange?: { previousId: string; nextId?: string },
  ): void => {
    if (!activeProvider) return;
    setCategory(current => {
      const selection = current.defaultSelection;
      const updatesEmbeddingDefault =
        isEmbedding &&
        modelChange &&
        selection?.providerId === activeProviderId &&
        selection.modelId === modelChange.previousId;
      return {
        ...current,
        ...(updatesEmbeddingDefault
          ? {
              defaultSelection: modelChange.nextId
                ? { providerId: activeProviderId, modelId: modelChange.nextId }
                : null,
            }
          : {}),
        providers: {
          ...current.providers,
          [activeProviderId]: { ...current.providers[activeProviderId], ...patch },
        },
      };
    });
  };

  const nextProviderId = (name: string): string => {
    const base = normalizeOpenClawProviderId(name) || 'custom';
    if (!category.providers[base]) return base;
    let index = 2;
    while (category.providers[`${base}-${index}`]) index += 1;
    return `${base}-${index}`;
  };

  const addProvider = (): void => {
    const videoProvider = videoProviders[0];
    if (kind === 'video' && !videoProvider) return;
    const name = providerName.trim();
    if (!name) {
      setFormError(i18nService.t('customModelProviderNameRequired'));
      return;
    }
    const nameError = providerNameError(name);
    if (nameError) {
      setFormError(nameError);
      return;
    }
    const id = nextProviderId(name);
    invalidateModelDetection();
    invalidateVoiceDetection();
    setCategory(current => ({
      ...current,
      providers: {
        ...current.providers,
        [id]: {
          displayName: name,
          baseUrl: '',
          apiKey: '',
          models: [],
          ...(isOnlineSpeechModelKind(kind) ? getDefaultSpeechProviderProtocol(kind) : {}),
          ...(videoProvider ? { nativeVideoProvider: videoProvider.id } : {}),
        },
      },
    }));
    setActiveProviderId(id);
    setShowBuiltinModels(false);
    closeProviderDialog();
    setProviderName('');
    setFormError('');
  };

  const deleteProvider = (id: string): void => {
    invalidateModelDetection();
    invalidateVoiceDetection();
    const remaining = Object.fromEntries(
      Object.entries(category.providers).filter(([key]) => key !== id),
    );
    if (Object.keys(remaining).length === 0 && !isEmbedding) {
      setCategory({ providers: {} });
      setActiveProviderId('');
      return;
    }
    setCategory(current => ({
      providers: remaining,
      ...(supportsCatalogDefault && current.defaultProviderId !== id
        ? { defaultProviderId: current.defaultProviderId }
        : {}),
      ...(isEmbedding && current.defaultSelection !== undefined
        ? {
            defaultSelection:
              current.defaultSelection?.providerId === id ? null : current.defaultSelection,
          }
        : {}),
    }));
    if (activeProviderId === id) setActiveProviderId(Object.keys(remaining)[0] ?? '');
  };

  const openModelDialog = (model?: Provider['models'][number]): void => {
    invalidateVoiceDetection();
    modelDialogReturnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setModelDialog(model ? { previousId: model.id } : {});
    setModelId(model?.id ?? '');
    setModelName(model?.name ?? '');
    setModelParametersError('');
    if (model && speechProviderProtocol) {
      try {
        setModelParameters(parseOnlineSpeechModelParameters(model, speechProviderProtocol));
      } catch {
        setModelParameters({});
        setModelParametersError(i18nService.t('speechModelParametersReview'));
      }
    } else {
      setModelParameters({});
    }
    setDetectedVoices(model?.voices ?? []);
    setManualVoiceId('');
    setVoiceDetectionMessage('');
    setFormError('');
  };

  const applyModel = (): void => {
    if (!activeProvider) return;
    const id = modelId.trim();
    const name = modelName.trim() || id;
    if (
      !id ||
      (kind === 'video' &&
        (!nativeVideoProvider || !isNativeVideoModelSupported(nativeVideoProvider, id)))
    ) {
      setFormError(i18nService.t('mediaModelInvalidId'));
      return;
    }
    if (
      activeProvider.models.some(model => model.id === id && model.id !== modelDialog?.previousId)
    ) {
      setFormError(i18nService.t('mediaModelAlreadyExists'));
      return;
    }
    const previousModel = activeProvider.models.find(model => model.id === modelDialog?.previousId);
    let parameters: OnlineSpeechModelParameters = {};
    if (isOnlineSpeechModelKind(kind) && speechProviderProtocol) {
      if (modelParametersError) {
        setFormError(modelParametersError);
        return;
      }
      try {
        parameters = parseOnlineSpeechModelParameters(
          { ...previousModel, ...modelParameters },
          speechProviderProtocol,
        );
      } catch {
        setFormError(i18nService.t('speechModelParametersInvalid'));
        return;
      }
    }
    const nextModel = {
      ...previousModel,
      id,
      name,
      ...(kind === 'speech-synthesis' || kind === 'realtime-voice'
        ? { voices: detectedVoices.length ? detectedVoices : undefined }
        : {}),
      ...parameters,
      ...(!previousModel && isOnlineSpeechModelKind(kind) && !speechProviderProtocol
        ? { bindings: [] }
        : {}),
    };
    const models = modelDialog?.previousId
      ? activeProvider.models.map(model =>
          model.id === modelDialog.previousId ? nextModel : model,
        )
      : [...activeProvider.models, nextModel];
    const defaultModel = supportsCatalogDefault
      ? activeProvider.defaultModel === modelDialog?.previousId
        ? id
        : activeProvider.defaultModel || (models.length === 1 ? id : undefined)
      : undefined;
    const previousId = modelDialog?.previousId;
    if (isEmbedding && previousId && previousId !== id) invalidateModelDetection();
    updateProvider(
      { models, ...(defaultModel ? { defaultModel } : {}) },
      previousId && previousId !== id ? { previousId, nextId: id } : undefined,
    );
    closeModelDialog();
  };

  const deleteModel = (id: string): void => {
    if (!activeProvider) return;
    if (isEmbedding) invalidateModelDetection();
    const models = activeProvider.models.filter(model => model.id !== id);
    updateProvider(
      {
        models,
        ...(supportsCatalogDefault
          ? {
              defaultModel:
                activeProvider.defaultModel === id ? models[0]?.id : activeProvider.defaultModel,
            }
          : {}),
      },
      { previousId: id },
    );
    if (
      supportsCatalogDefault &&
      category.defaultProviderId === activeProviderId &&
      activeProvider.defaultModel === id
    ) {
      setCategory(current => ({ ...current, defaultProviderId: undefined }));
    }
  };

  const addManualVoice = (): void => {
    const id = manualVoiceId.trim();
    if (!id) return;
    setDetectedVoices(current =>
      current.some(voice => voice.id === id) ? current : [...current, { id, name: id }],
    );
    setManualVoiceId('');
  };

  const setDefaultModel = (id: string, providerId = activeProviderId): void => {
    if (!supportsCatalogDefault && !isEmbedding) return;
    setCategory(current => {
      const provider = current.providers[providerId];
      if (isEmbedding) {
        if (
          providerId !== ProviderName.BuiltinModels &&
          !provider?.models.some(model => model.id === id)
        )
          return current;
        return { ...current, defaultSelection: { providerId, modelId: id } };
      }
      if (!provider?.models.some(model => model.id === id)) return current;
      return {
        ...current,
        defaultProviderId: providerId,
        providers: {
          ...current.providers,
          [providerId]: { ...provider, defaultModel: id },
        },
      };
    });
  };

  const clearDefaultModel = (): void => {
    setCategory(current =>
      isEmbedding
        ? { ...current, defaultSelection: null }
        : { ...current, defaultProviderId: undefined },
    );
  };

  const testEmbeddingModel = async (model: Provider['models'][number]): Promise<void> => {
    if (!canTestEmbedding) return;
    const request = embeddingBaseUrl
      ? buildEmbeddingModelTestRequest(embeddingBaseUrl, embeddingApiKey ?? '', model.id)
      : undefined;
    const providerName = customEmbeddingProvider?.displayName || i18nService.t('builtinModelsProvider');
    const modelIdentity = { modelId: model.id, modelLabel: model.name?.trim() || model.id };
    const generation = ++modelDetectionGenerationRef.current;
    const timeoutMessage = i18nService
      .t('connectionTestTimeout')
      .replace('{seconds}', String(MODEL_CONNECTION_TEST_TIMEOUT_MS / 1000));
    const setResult = (row: ModelConnectionTestResult) => {
      if (generation !== modelDetectionGenerationRef.current) return;
      setEmbeddingModelTest({
        providerName,
        baseUrl: embeddingBaseUrl,
        requestUrl: request?.url,
        message:
          row.status === 'testing'
            ? i18nService.t('testing')
            : i18nService.t('connectionTestSummary').replace('{tested}', '1').replace('{total}', '1'),
        modelResults: [row],
      });
    };
    const fail = (detail: string, httpStatus?: number) => {
      setResult({
        ...modelIdentity,
        status: 'failed',
        detail,
        httpStatus,
        log: [
          `${i18nService.t('testModel')}: ${model.id}`,
          ...(httpStatus ? [`${i18nService.t('testStatus')}: ${httpStatus}`] : []),
          `${i18nService.t('testError')}: ${detail}`,
        ].join('\n'),
      });
    };
    setResult({ ...modelIdentity, status: 'testing' });
    try {
      const response = await runCatalogRequest(
        modelDetectionRequestsRef,
        async requestId => {
          if (request) return window.electron.api.fetch({ ...request, requestId });
          const result = await window.electron.api.testBuiltinModel({
            kind: 'embedding',
            modelId: model.id,
            requestId,
          });
          return result.outcome === BuiltinModelProbeOutcome.Completed ? result.response : undefined;
        },
        timeoutMessage,
        MODEL_CONNECTION_TEST_TIMEOUT_MS,
      );
      if (response?.ok && response.data === true) {
        setResult({ ...modelIdentity, status: 'success' });
      } else {
        fail(
          i18nService.t(response?.ok ? 'connectionInvalidResponse' : 'connectionFailed'),
          response?.status || undefined,
        );
      }
    } catch (error) {
      fail(
        error instanceof Error && error.message === timeoutMessage
          ? timeoutMessage
          : i18nService.t('connectionFailed'),
      );
    }
  };

  const detectModels = async (): Promise<void> => {
    if (
      !activeProvider?.baseUrl.trim() ||
      !canEditModels ||
      (requiresApiKey && !activeProvider.apiKey.trim()) ||
      detectingModels ||
      testingEmbedding ||
      (isEmbedding && !embeddingBaseUrl) ||
      speechProviderProtocolInvalid ||
      speechConnectionInvalid
    )
      return;
    const generation = ++modelDetectionGenerationRef.current;
    const providerId = activeProviderId;
    const baseUrl = activeProvider.baseUrl;
    const apiKey = activeProvider.apiKey;
    setDetectingModels(true);
    setDetectionMessage('');
    try {
      let discovered: DiscoveredModel[] = [];
      let incomplete = false;
      if (isEmbedding) {
        const result = await discoverEmbeddingModels(
          baseUrl,
          apiKey,
          options => fetchWithDiscoveryTimeout(options, modelDetectionRequestsRef),
          () => generation === modelDetectionGenerationRef.current,
        );
        if (generation !== modelDetectionGenerationRef.current) return;
        discovered = result.models;
        incomplete = result.incomplete;
      } else {
        const headers: Record<string, string> = apiKey.trim()
          ? { Authorization: `Bearer ${apiKey.trim()}` }
          : {};
        let receivedValidResponse = false;
        let lastError = '';
        try {
          const response = await fetchWithDiscoveryTimeout(
            {
              url: buildNonLanguageModelModelsUrl(kind, baseUrl, speechProviderProtocol),
              method: 'GET',
              headers,
              purpose: NetworkFetchPurpose.NonLanguageModelDiscovery,
            },
            modelDetectionRequestsRef,
          );
          if (generation !== modelDetectionGenerationRef.current) return;
          if (response.ok) {
            receivedValidResponse = true;
            discovered = parseProviderModelsResponse(response.data).filter(
              model =>
                !nativeVideoProvider || isNativeVideoModelSupported(nativeVideoProvider, model.id),
            );
          } else {
            lastError = `${response.status} ${response.statusText}`.trim();
          }
        } catch (error) {
          if (generation !== modelDetectionGenerationRef.current) return;
          lastError = error instanceof Error ? error.message : String(error);
        }
        if (discovered.length === 0) {
          try {
            const response = await fetchWithDiscoveryTimeout(
              {
                url: buildNonLanguageModelOpenApiUrl(kind, baseUrl, speechProviderProtocol),
                method: 'GET',
                headers,
                purpose: NetworkFetchPurpose.NonLanguageModelDiscovery,
              },
              modelDetectionRequestsRef,
            );
            if (generation !== modelDetectionGenerationRef.current) return;
            if (response.ok) {
              receivedValidResponse = true;
              discovered = parseOpenApiDefaultModels(
                response.data,
                kind,
                buildNonLanguageModelEndpointPreview(kind, baseUrl, speechProviderProtocol),
              );
            } else {
              lastError = `${response.status} ${response.statusText}`.trim();
            }
          } catch (error) {
            if (generation !== modelDetectionGenerationRef.current) return;
            lastError = error instanceof Error ? error.message : String(error);
          }
        }
        if (!receivedValidResponse) throw new Error(lastError);
        if (nativeVideoProvider) {
          discovered = discovered.filter(model =>
            isNativeVideoModelSupported(nativeVideoProvider, model.id),
          );
        }
      }
      setCategory(current => {
        const provider = current.providers[providerId];
        if (
          provider?.baseUrl !== baseUrl ||
          provider.apiKey !== apiKey ||
          provider.protocolId !== activeProvider.protocolId ||
          Object.prototype.hasOwnProperty.call(provider, 'compatibilityProfile')
        )
          return current;
        const existingIds = new Set(provider.models.map(model => model.id));
        const discoveredById = new Map(discovered.map(model => [model.id, model]));
        return {
          ...current,
          providers: {
            ...current.providers,
            [providerId]: {
              ...provider,
              ...(supportsCatalogDefault && !provider.defaultModel
                ? { defaultModel: provider.models[0]?.id ?? discovered[0]?.id }
                : {}),
              models: [
                ...provider.models.map(model => {
                  const found = discoveredById.get(model.id);
                  return found?.voices?.length && !model.voices?.length
                    ? { ...model, voices: found.voices }
                    : model;
                }),
                ...discovered
                  .filter(model => !existingIds.has(model.id))
                  .map(model => ({
                    id: model.id,
                    name: model.name,
                    ...(isOnlineSpeechModelKind(kind) && !speechProviderProtocol
                      ? { bindings: [] }
                      : {}),
                    ...(model.voices?.length ? { voices: model.voices } : {}),
                  })),
              ],
            },
          },
        };
      });
      setDetectionMessage(
        i18nService
          .t(
            incomplete
              ? 'embeddingModelDiscoveryIncomplete'
              : discovered.length
                ? 'modelDetectionSummarySimple'
                : 'noModelsDetected',
          )
          .replace('{count}', String(discovered.length)),
      );
    } catch (error) {
      if (generation === modelDetectionGenerationRef.current) {
        const detail = error instanceof Error ? error.message : String(error);
        setDetectionMessage(`${i18nService.t('modelDetectionFailed')}: ${detail}`);
      }
    } finally {
      if (generation === modelDetectionGenerationRef.current) setDetectingModels(false);
    }
  };

  const detectVoices = async (): Promise<void> => {
    if (
      !activeProvider?.baseUrl.trim() ||
      !modelId.trim() ||
      detectingVoices ||
      speechProviderProtocolInvalid ||
      speechConnectionInvalid
    )
      return;
    const generation = ++voiceDetectionGenerationRef.current;
    const providerId = activeProviderId;
    const baseUrl = activeProvider.baseUrl;
    const apiKey = activeProvider.apiKey;
    const detectingModelId = modelId.trim();
    setDetectingVoices(true);
    setVoiceDetectionMessage('');
    const headers: Record<string, string> = apiKey.trim()
      ? { Authorization: `Bearer ${apiKey.trim()}` }
      : {};
    let receivedValidResponse = false;
    let lastError = '';
    try {
      for (const url of buildVoiceDiscoveryUrls(baseUrl, speechProviderProtocol)) {
        try {
          const response = await fetchWithDiscoveryTimeout(
            {
              url,
              method: 'GET',
              headers,
              purpose: NetworkFetchPurpose.NonLanguageModelDiscovery,
            },
            voiceDetectionRequestsRef,
          );
          if (
            generation !== voiceDetectionGenerationRef.current ||
            providerId !== activeProviderId ||
            detectingModelId !== modelId.trim()
          ) {
            return;
          }
          if (!response.ok) {
            lastError = `${response.status} ${response.statusText}`.trim();
            continue;
          }
          receivedValidResponse = true;
          const voices = parseDiscoveredVoices(response.data, detectingModelId);
          if (voices.length === 0) continue;
          setDetectedVoices(current => [
            ...new Map([...current, ...voices].map(voice => [voice.id, voice])).values(),
          ]);
          setVoiceDetectionMessage(
            i18nService.t('voiceDetectionSummary').replace('{count}', String(voices.length)),
          );
          return;
        } catch (error) {
          if (generation !== voiceDetectionGenerationRef.current) return;
          lastError = error instanceof Error ? error.message : String(error);
        }
      }
      setDetectedVoices([]);
      setVoiceDetectionMessage(
        receivedValidResponse
          ? i18nService.t('noVoicesDetected')
          : `${i18nService.t('voiceDetectionFailed')}${lastError ? `: ${lastError}` : ''}`,
      );
    } finally {
      if (generation === voiceDetectionGenerationRef.current) setDetectingVoices(false);
    }
  };

  const validationError = getNonLanguageModelCategoryValidationError(
    kind,
    category,
    activeProviderId,
  );

  const inputControlClass =
    'block h-9 w-full rounded-xl border border-border-input bg-white px-3 text-xs text-foreground shadow-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary/30 dark:bg-surface';
  const inputClass = `mt-1 ${inputControlClass}`;

  const renderModelList = (models: readonly Provider['models'][number][], builtin = false) => {
    const providerId = builtin ? ProviderName.BuiltinModels : activeProviderId;
    const canChooseDefault = isEmbedding || supportsCatalogDefault;
    if (models.length === 0) {
      return (
        <div className="flex min-h-[140px] items-center justify-center rounded-lg bg-surface-raised/40 text-xs text-muted">
          {i18nService.t(builtin ? 'embeddingBuiltinModelsEmpty' : 'noModelsAvailable')}
        </div>
      );
    }
    return (
      <ul className="min-h-[140px] space-y-2">
        {models.map(model => {
          const isDefault =
            defaultProviderId === providerId &&
            (isEmbedding
              ? embeddingSelection?.modelId === model.id
              : supportsCatalogDefault && activeProvider?.defaultModel === model.id);
          return (
            <li
              key={model.id}
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-background p-2.5"
            >
              <div className="min-w-0 flex-[1_1_9rem]">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    title={model.name}
                    className="truncate text-[11px] font-medium text-foreground"
                  >
                    {model.name}
                  </span>
                  {isDefault ? (
                    <span className="shrink-0 rounded-md bg-primary-muted px-1.5 py-0.5 text-[10px] text-primary">
                      {i18nService.t(
                        builtin && category.defaultSelection === undefined
                          ? 'embeddingModelAutomaticDefault'
                          : 'mediaModelDefaultBadge',
                      )}
                    </span>
                  ) : null}
                </div>
                {(kind === 'speech-synthesis' || kind === 'realtime-voice') &&
                model.voices?.length ? (
                  <div className="truncate text-[10px] text-muted">
                    {i18nService
                      .t('availableVoiceCount')
                      .replace('{count}', String(model.voices.length))}
                  </div>
                ) : null}
                {isEmbedding && model.name !== model.id ? (
                  <div title={model.id} className="truncate text-[10px] text-muted">
                    {model.id}
                  </div>
                ) : null}
              </div>
              <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 whitespace-nowrap">
                {canChooseDefault ? (
                  <button
                    type="button"
                    onClick={() =>
                      isDefault ? clearDefaultModel() : setDefaultModel(model.id, providerId)
                    }
                    className="shrink-0 rounded px-1.5 py-1 text-[10px] text-secondary hover:text-primary"
                  >
                    {i18nService.t(isDefault ? 'mediaModelClearDefault' : 'mediaModelSetDefault')}
                  </button>
                ) : null}
                {isEmbedding ? (
                  <button
                    type="button"
                    onClick={event => {
                      embeddingTestLauncherRef.current = event.currentTarget;
                      void testEmbeddingModel(model);
                    }}
                    disabled={!canTestEmbedding}
                    title={i18nService.t('testThisModel')}
                    aria-label={`${i18nService.t('testThisModel')}: ${model.name}`}
                    className="rounded-md p-1 text-secondary hover:bg-primary-muted hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <SignalIcon className="h-3.5 w-3.5" />
                  </button>
                ) : null}
                {!builtin ? (
                  <>
                    <button
                      type="button"
                      onClick={() => openModelDialog(model)}
                      aria-label={`${i18nService.t('editModel')}: ${model.name}`}
                      className="p-1 text-secondary"
                    >
                      <PencilSquareIcon className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteModel(model.id)}
                      aria-label={`${i18nService.t('deleteModel')}: ${model.name}`}
                      className="p-1 text-secondary hover:text-red-500"
                    >
                      <TrashIcon className="h-3.5 w-3.5" />
                    </button>
                  </>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    );
  };

  const testDialog = embeddingModelTest && testedEmbeddingModel && settingsVisible ? (
    <ModelConnectionTestDialog
      result={embeddingModelTest}
      active={!connectionTestDialogHost?.blocked}
      launcherRef={embeddingTestLauncherRef}
      canRetest={canTestEmbedding}
      onRetest={() => void testEmbeddingModel(testedEmbeddingModel)}
      onClose={cancelModelRequests}
    />
  ) : null;
  const dialogContainer = connectionTestDialogHost?.containerRef.current;

  return (
    <div className="space-y-4">
      {testDialog && (dialogContainer ? createPortal(testDialog, dialogContainer) : testDialog)}
      {isEmbedding ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-xs leading-5 text-secondary" aria-live="polite">
            {i18nService.t(
              missingEmbeddingDefault
                ? 'embeddingModelDefaultUnavailable'
                : category.defaultSelection === null
                  ? 'embeddingModelNoDefault'
                  : 'embeddingModelMemoryHint',
            )}
          </p>
          {missingEmbeddingDefault ? (
            <button
              type="button"
              onClick={clearDefaultModel}
              className="shrink-0 rounded px-1.5 py-1 text-xs text-secondary hover:text-primary"
            >
              {i18nService.t('mediaModelClearDefault')}
            </button>
          ) : null}
        </div>
      ) : null}
      {supportsCatalogDefault && (kind !== 'video' || videoProviders.length > 0) ? (
        <p className="text-xs leading-5 text-secondary" aria-live="polite">
          {i18nService.t(defaultHintKey)}
        </p>
      ) : null}
      <div className="model-provider-editor flex w-full min-w-0 flex-wrap items-start gap-5">
        <aside className="model-provider-list space-y-1.5">
          <div className="mb-2 flex h-8 items-center px-1">
            <h3 className="text-sm font-medium text-foreground">
              {i18nService.t('modelProviders')}
            </h3>
          </div>
          {hasBuiltinCatalog && (
            <button
              type="button"
              aria-pressed={showBuiltinModels}
              aria-label={i18nService.t('builtinModelsProvider')}
              aria-describedby={
                builtinEmbeddingIsDefault ? 'catalog-default-builtin-embedding' : undefined
              }
              onClick={() => {
                invalidateModelDetection();
                invalidateVoiceDetection();
                setShowBuiltinModels(true);
              }}
              className={`flex min-h-12 w-full items-center rounded-xl border p-2 text-left transition-colors ${showBuiltinModels ? 'border-primary/35 bg-primary-muted text-primary' : 'border-transparent bg-surface hover:bg-surface-raised'}`}
            >
              <CubeIcon className="mr-2 h-5 w-5 shrink-0 text-foreground" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                {i18nService.t('builtinModelsProvider')}
              </span>
              {builtinEmbeddingIsDefault ? (
                <span
                  id="catalog-default-builtin-embedding"
                  className="ml-1 shrink-0 rounded-md bg-primary-muted px-1.5 py-0.5 text-[10px] text-primary"
                >
                  {i18nService.t('mediaModelDefaultBadge')}
                </span>
              ) : null}
            </button>
          )}
          {providerEntries.map(([id, provider]) => (
            <div
              key={id}
              className={`group flex min-h-12 items-center rounded-xl border transition-colors ${!showBuiltinModels && activeProviderId === id ? 'border-primary/35 bg-primary-muted text-primary' : 'border-transparent bg-surface hover:bg-surface-raised'}`}
            >
              <button
                type="button"
                aria-label={
                  provider.displayName ||
                  findNativeVideoProvider(provider.nativeVideoProvider)?.name
                }
                aria-describedby={
                  hasDefaultModel && defaultProviderId === id
                    ? `catalog-default-${encodeURIComponent(id)}`
                    : undefined
                }
                aria-pressed={!showBuiltinModels && activeProviderId === id}
                onClick={() => {
                  invalidateModelDetection();
                  invalidateVoiceDetection();
                  setActiveProviderId(id);
                  setShowBuiltinModels(false);
                }}
                className="flex min-w-0 flex-1 items-center self-stretch p-2 text-left"
              >
                <CubeIcon className="mr-2 h-5 w-5 shrink-0 text-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                  {provider.displayName ||
                    findNativeVideoProvider(provider.nativeVideoProvider)?.name}
                </span>
                {hasDefaultModel && defaultProviderId === id ? (
                  <span
                    id={`catalog-default-${encodeURIComponent(id)}`}
                    className="ml-1 shrink-0 rounded-md bg-primary-muted px-1.5 py-0.5 text-[10px] text-primary"
                  >
                    {i18nService.t('mediaModelDefaultBadge')}
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                onClick={() => deleteProvider(id)}
                aria-label={`${i18nService.t('deleteCustomProvider')}: ${provider.displayName}`}
                className="mr-2 rounded p-1 text-secondary opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 hover:text-red-500"
              >
                <TrashIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => {
              providerDialogReturnFocusRef.current =
                document.activeElement instanceof HTMLElement ? document.activeElement : null;
              setProviderDialogOpen(true);
              setProviderName('');
              setFormError('');
            }}
            disabled={kind === 'video' && videoProviders.length === 0}
            className="mt-2 h-9 w-full rounded-xl border border-dashed border-border px-3 text-xs font-medium text-secondary transition hover:border-primary/50 hover:bg-primary-muted/40 hover:text-primary disabled:opacity-50"
          >
            <PlusIcon className="mr-1 inline h-3.5 w-3.5" />
            {i18nService.t('addCustomProvider')}
          </button>
        </aside>

        <section className="model-provider-details min-h-[360px]">
          {builtinKind && showBuiltinModels ? (
            <BuiltinSpeechModelCatalog kind={builtinKind} />
          ) : isEmbedding && showBuiltinModels ? (
            <div className="rounded-xl border border-border bg-surface p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-foreground">
                  {i18nService.t('availableModels')}
                </h3>
                {builtinEmbeddingCatalog ? (
                  <button
                    type="button"
                    onClick={() => {
                      invalidateModelDetection();
                      builtinEmbeddingCatalog.onRefresh();
                    }}
                    disabled={builtinEmbeddingCatalog.refreshDisabled}
                    className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-border-input px-2.5 text-xs text-foreground disabled:opacity-50"
                  >
                    <ArrowPathIcon
                      className={`h-3.5 w-3.5 ${builtinEmbeddingCatalog.isRefreshing ? 'animate-spin' : ''}`}
                    />
                    {i18nService.t('refresh')}
                  </button>
                ) : null}
              </div>
              {renderModelList(builtinEmbeddingModels, true)}
            </div>
          ) : !activeProvider ? (
            <div className="flex min-h-[360px] flex-col items-center justify-center rounded-xl border border-dashed border-border bg-surface px-8 text-center">
              <CubeIcon className="mb-3 h-7 w-7 text-muted" />
              <p className="text-sm font-medium text-secondary">
                {i18nService.t(
                  kind === 'video' && videoProviders.length === 0
                    ? 'nativeVideoProvidersUnavailable'
                    : 'customModelNoProviders',
                )}
              </p>
              <p className="mt-1 text-xs text-muted">
                {kind !== 'video' || videoProviders.length > 0
                  ? i18nService.t('customModelNoProvidersHint')
                  : null}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="mx-auto flex w-full max-w-md items-start gap-3">
                <label
                  htmlFor={`${activeProviderId}-displayName`}
                  className="shrink-0 py-1.5 text-xs font-medium text-foreground"
                >
                  {i18nService.t('customDisplayName')}
                </label>
                <div className="min-w-0 flex-1">
                  <input
                    id={`${activeProviderId}-displayName`}
                    value={activeProvider.displayName ?? ''}
                    onChange={event => {
                      updateProvider({ displayName: event.target.value });
                      setFormError('');
                    }}
                    aria-invalid={Boolean(
                      providerNameError(activeProvider.displayName ?? '', activeProviderId),
                    )}
                    className={`${inputClass} mt-0 text-center`}
                  />
                </div>
              </div>
              <div className="rounded-xl border border-border bg-surface p-3">
                <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <h3 className="shrink-0 text-xs font-semibold text-foreground">
                    {i18nService.t('providerCredentials')}
                  </h3>
                  {!isOnlineSpeechModelKind(kind) ? (
                    <span className="min-w-0 text-[10px] text-muted">
                      {i18nService.t(PROTOCOL_HINT_KEYS[kind])}
                    </span>
                  ) : null}
                </div>
                {isOnlineSpeechModelKind(kind) ? (
                  <div className="mb-3 space-y-1.5">
                    <ThemedSelect
                      id={`${activeProviderId}-speech-protocol`}
                      value={speechProviderProtocol?.protocolId ?? ''}
                      label={i18nService.t('speechProviderProtocol')}
                      options={[
                        {
                          value: '',
                          label: i18nService.t('speechProviderProtocolChoose'),
                          disabled: true,
                        },
                        ...getSpeechProviderProtocolOptions(kind),
                      ]}
                      onChange={protocolId => {
                        if (
                          !getSpeechProviderProtocolOptions(kind).some(
                            option => option.value === protocolId,
                          )
                        )
                          return;
                        invalidateModelDetection();
                        invalidateVoiceDetection();
                        // Only an explicit user selection may replace retired connection metadata.
                        setCategory(current => ({
                          ...current,
                          providers: {
                            ...current.providers,
                            [activeProviderId]: {
                              ...Object.fromEntries(
                                Object.entries(current.providers[activeProviderId]).filter(
                                  ([key]) => key !== 'compatibilityProfile',
                                ),
                              ),
                              protocolId: protocolId as OnlineSpeechProviderProtocol['protocolId'],
                            } as Provider,
                          },
                        }));
                        setFormError('');
                      }}
                    />
                    <p
                      className={`text-[10px] ${speechProviderProtocolInvalid ? 'text-red-500' : 'text-muted'}`}
                    >
                      {speechProviderProtocolInvalid
                        ? i18nService.t('speechProviderProtocolInvalid')
                        : speechProviderProtocol
                          ? getSpeechProviderProtocolHint(speechProviderProtocol.protocolId)
                          : i18nService.t('speechProviderProtocolLegacy')}
                    </p>
                  </div>
                ) : null}
                <div className="model-provider-credentials grid gap-2.5">
                  <div className="text-xs text-secondary">
                    <label htmlFor={`${activeProviderId}-base-url`}>
                      {i18nService.t('baseUrl')}
                      {requiresBaseUrl ? ' *' : ''}
                    </label>
                    <input
                      id={`${activeProviderId}-base-url`}
                      required={requiresBaseUrl}
                      aria-describedby={`${activeProviderId}-endpoint-preview`}
                      value={activeProvider.baseUrl}
                      onChange={event => {
                        invalidateModelDetection();
                        invalidateVoiceDetection();
                        updateProvider({ baseUrl: event.target.value });
                      }}
                      onBlur={event => {
                        if (nativeVideoProvider || speechProviderProtocol || isEmbedding) {
                          updateProvider({
                            baseUrl: normalizeNonLanguageModelBaseUrl(
                              kind,
                              event.target.value,
                              speechProviderProtocol,
                            ),
                          });
                        }
                      }}
                      placeholder="http://127.0.0.1:8000/v1"
                      className={inputClass}
                    />
                    <span
                      id={`${activeProviderId}-endpoint-preview`}
                      className={`mt-1 block min-h-[14px] truncate font-mono text-[10px] text-muted ${endpointPreview ? '' : 'invisible'}`}
                      title={endpointPreview || undefined}
                    >
                      {endpointPreview || '\u00a0'}
                    </span>
                  </div>
                  <div className="min-w-0 text-xs text-secondary">
                    <label htmlFor={`${activeProviderId}-api-key`}>
                      {i18nService.t('apiKey')}
                      {requiresApiKey ? ' *' : ''}
                    </label>
                    <div className="relative mt-1">
                      <input
                        id={`${activeProviderId}-api-key`}
                        type={showApiKey ? 'text' : 'password'}
                        required={requiresApiKey}
                        value={activeProvider.apiKey}
                        onChange={event => {
                          invalidateModelDetection();
                          invalidateVoiceDetection();
                          updateProvider({ apiKey: event.target.value });
                        }}
                        autoComplete="off"
                        className={`${inputControlClass} pr-9`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowApiKey(value => !value)}
                        aria-label={i18nService.t(
                          showApiKey ? 'voiceOnlineHideApiKey' : 'voiceOnlineShowApiKey',
                        )}
                        aria-controls={`${activeProviderId}-api-key`}
                        aria-pressed={showApiKey}
                        className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-xl text-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                      >
                        {showApiKey ? (
                          <EyeSlashIcon className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <EyeIcon className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
                {speechConnectionInvalid ? (
                  <p className="mt-1.5 text-[10px] text-red-500" role="alert">
                    {i18nService.t('speechProviderProtocolConnectionInvalid')}
                  </p>
                ) : null}
              </div>
              <div className="rounded-xl border border-border bg-surface p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-foreground">
                    {i18nService.t('availableModels')}
                  </h3>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {canEditModels ? (
                      <button
                        type="button"
                        onClick={() => void detectModels()}
                        disabled={
                          !activeProvider.baseUrl.trim() ||
                          (requiresApiKey && !activeProvider.apiKey.trim()) ||
                          detectingModels ||
                          testingEmbedding ||
                          (isEmbedding && !embeddingBaseUrl) ||
                          speechProviderProtocolInvalid ||
                          speechConnectionInvalid
                        }
                        aria-describedby={
                          activeProvider.baseUrl.trim()
                            ? undefined
                            : `${activeProviderId}-model-detection-help`
                        }
                        className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-border-input px-2.5 text-xs text-foreground disabled:opacity-50"
                      >
                        {detectingModels ? (
                          <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <MagnifyingGlassIcon className="h-3.5 w-3.5" />
                        )}
                        {i18nService.t(detectingModels ? 'detectingModels' : 'detectModels')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => openModelDialog()}
                      className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-border-input px-2.5 text-xs text-foreground"
                    >
                      <PlusIcon className="h-3.5 w-3.5" />
                      {i18nService.t('manualAddModel')}
                    </button>
                  </div>
                </div>
                {isOnlineSpeechModelKind(kind) && speechProviderProtocol ? (
                  <p className="mb-2 text-[10px] text-muted">
                    {i18nService.t('speechProviderProtocolModelsHint')}
                  </p>
                ) : null}
                {!activeProvider.baseUrl.trim() ? (
                  <p
                    id={`${activeProviderId}-model-detection-help`}
                    className="mb-2 text-[10px] text-muted"
                  >
                    {i18nService.t('modelDetectionRequiresBaseUrl')}
                  </p>
                ) : null}
                {detectionMessage ? (
                  <p className="mb-2 text-xs text-secondary" role="status">
                    {detectionMessage}
                  </p>
                ) : null}
                {renderModelList(activeProvider.models)}
                {validationError ? (
                  <div className="mt-3 border-t border-border pt-3 text-xs text-amber-600">
                    {validationError}
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </section>
      </div>

      {providerDialogOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="custom-provider-dialog-title"
            tabIndex={-1}
            className="max-h-full w-full max-w-sm overflow-y-auto rounded-2xl border border-border bg-background p-5"
            onKeyDown={event => {
              if (handleDialogConfirmKey(event, addProvider)) return;
              if (event.key === 'Escape') closeProviderDialog();
              else trapDialogTab(event);
            }}
          >
            <h3 id="custom-provider-dialog-title" className="text-sm font-semibold">
              {i18nService.t('addCustomProvider')}
            </h3>
            <label className="mt-4 block text-xs text-secondary">
              {i18nService.t('customDisplayName')}
              <input
                autoFocus
                value={providerName}
                onChange={event => {
                  setProviderName(event.target.value);
                  setFormError('');
                }}
                className={inputClass}
              />
            </label>
            {formError ? <p className="mt-2 text-xs text-red-500">{formError}</p> : null}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeProviderDialog}
                className="h-9 rounded-lg border border-border px-4 text-sm"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                type="button"
                onClick={addProvider}
                className="h-9 rounded-lg bg-primary px-4 text-sm text-white"
              >
                {i18nService.t('confirm')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {modelDialog ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="custom-model-dialog-title"
            tabIndex={-1}
            className="max-h-full w-full max-w-md overflow-y-auto rounded-2xl border border-border bg-background p-5"
            onKeyDown={event => {
              if (handleDialogConfirmKey(event, applyModel)) return;
              if (event.key === 'Escape') closeModelDialog();
              else trapDialogTab(event);
            }}
          >
            <h3 id="custom-model-dialog-title" className="text-sm font-semibold">
              {i18nService.t(modelDialog.previousId ? 'mediaModelEditTitle' : 'mediaModelAddTitle')}
            </h3>
            <div className="mt-4 grid gap-3">
              <label className="text-xs text-secondary">
                {i18nService.t('mediaModelId')}
                <input
                  autoFocus
                  value={modelId}
                  onChange={event => {
                    invalidateVoiceDetection();
                    setModelId(event.target.value);
                    setDetectedVoices([]);
                    setVoiceDetectionMessage('');
                    setFormError('');
                  }}
                  className={inputClass}
                />
              </label>
              <label className="text-xs text-secondary">
                {i18nService.t('modelName')}
                <input
                  value={modelName}
                  onChange={event => setModelName(event.target.value)}
                  className={inputClass}
                />
              </label>
              {isOnlineSpeechModelKind(kind) ? (
                <SpeechModelOptionsEditor
                  protocol={speechProviderProtocol}
                  value={modelParameters}
                  onChange={value => {
                    setModelParameters(value);
                    setModelParametersError('');
                    setFormError('');
                  }}
                />
              ) : null}
              {modelParametersError ? (
                <p className="text-xs text-red-500" role="alert">
                  {modelParametersError}
                </p>
              ) : null}
              {kind === 'speech-synthesis' || kind === 'realtime-voice' ? (
                <div className="text-xs text-secondary">
                  <div className="flex items-center justify-between gap-2">
                    <span>{i18nService.t('availableVoices')}</span>
                    <button
                      type="button"
                      onClick={() => void detectVoices()}
                      disabled={
                        !activeProvider?.baseUrl.trim() ||
                        !modelId.trim() ||
                        detectingVoices ||
                        speechProviderProtocolInvalid ||
                        speechConnectionInvalid
                      }
                      title={
                        !activeProvider?.baseUrl.trim()
                          ? i18nService.t('modelDetectionRequiresBaseUrl')
                          : !modelId.trim()
                            ? i18nService.t('voiceDetectionRequiresModel')
                            : undefined
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-border-input px-2 text-[11px] text-foreground disabled:opacity-50"
                    >
                      {detectingVoices ? (
                        <ArrowPathIcon className="h-3 w-3 animate-spin" />
                      ) : (
                        <MagnifyingGlassIcon className="h-3 w-3" />
                      )}
                      {i18nService.t(detectingVoices ? 'detectingVoices' : 'detectVoices')}
                    </button>
                  </div>
                  <div className="mt-2 flex gap-2">
                    <input
                      aria-label={i18nService.t('manualVoiceId')}
                      value={manualVoiceId}
                      onChange={event => setManualVoiceId(event.target.value)}
                      placeholder={i18nService.t('manualVoiceIdPlaceholder')}
                      className={`${inputClass} mt-0 min-w-0 flex-1`}
                    />
                    <button
                      type="button"
                      disabled={!manualVoiceId.trim()}
                      onClick={addManualVoice}
                      className="h-9 shrink-0 rounded-lg border border-border-input px-3 text-xs text-foreground disabled:opacity-50"
                    >
                      {i18nService.t('addVoice')}
                    </button>
                  </div>
                  {detectedVoices.length > 0 ? (
                    <div
                      role="list"
                      aria-label={i18nService.t('availableVoices')}
                      className="mt-2 max-h-48 overflow-y-auto rounded-xl border border-border bg-background p-1"
                    >
                      {detectedVoices.map(voice => (
                        <div
                          key={voice.id}
                          role="listitem"
                          aria-label={voice.name}
                          className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs text-foreground"
                        >
                          <span className="truncate">{voice.name}</span>
                          {voice.name !== voice.id ? (
                            <span className="truncate text-[10px] text-muted">{voice.id}</span>
                          ) : null}
                          <button
                            type="button"
                            aria-label={`${i18nService.t('deleteVoice')}: ${voice.name}`}
                            onClick={() =>
                              setDetectedVoices(current =>
                                current.filter(candidate => candidate.id !== voice.id),
                              )
                            }
                            className="ml-1 shrink-0 p-1 text-secondary hover:text-red-500"
                          >
                            <TrashIcon className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {voiceDetectionMessage ? (
                    <p className="mt-1 text-[10px] text-muted" role="status">
                      {voiceDetectionMessage}
                    </p>
                  ) : (
                    <p className="mt-1 text-[10px] text-muted">
                      {i18nService.t('customVoiceDetectionHint')}
                    </p>
                  )}
                </div>
              ) : null}
            </div>
            {formError ? <p className="mt-2 text-xs text-red-500">{formError}</p> : null}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeModelDialog}
                className="h-9 rounded-lg border border-border px-4 text-sm"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                type="button"
                onClick={applyModel}
                className="h-9 rounded-lg bg-primary px-4 text-sm text-white"
              >
                {i18nService.t('confirm')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default NonLanguageModelEditor;
