// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/i18n', () => ({
  i18nService: { t: (key: string) => key },
}));

import {
  commitNonLanguageModelConfigurations,
  getNonLanguageModelCategoryValidationError,
  hasNonLanguageModelDefaultChanges,
  type NonLanguageModelProviders,
  normalizeNonLanguageModelCategory,
} from './nonLanguageModelConfig';

describe('non-language model configuration persistence', () => {
  const saveTtsConfiguration = vi.fn();
  const saveAsrConfiguration = vi.fn();
  const clearAsrConfiguration = vi.fn();
  const clearTtsConfiguration = vi.fn();
  const saveMediaConfiguration = vi.fn();

  beforeEach(() => {
    saveTtsConfiguration.mockReset().mockResolvedValue(undefined);
    saveAsrConfiguration.mockReset().mockResolvedValue(undefined);
    clearAsrConfiguration.mockReset().mockResolvedValue(undefined);
    clearTtsConfiguration.mockReset().mockResolvedValue(undefined);
    saveMediaConfiguration.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: {
        onlineAsr: {
          saveConfiguration: saveAsrConfiguration,
          clearConfiguration: clearAsrConfiguration,
        },
        onlineTts: {
          saveConfiguration: saveTtsConfiguration,
          clearConfiguration: clearTtsConfiguration,
        },
        mediaGenerationModels: { saveConfiguration: saveMediaConfiguration },
      },
    });
  });

  it('persists a canceled vector default while keeping the provider and normalizing its endpoint', async () => {
    const saved: NonLanguageModelProviders = {
      embedding: {
        providers: {
          private: {
            displayName: 'Private vectors',
            baseUrl: 'http://vectors.internal/v1/embeddings/',
            apiKey: '',
            models: [{ id: 'vectors', name: 'Vectors' }],
          },
        },
      },
    };
    const draft: NonLanguageModelProviders = {
      embedding: { ...saved.embedding!, defaultSelection: null },
    };
    const persist = vi.fn();

    const committed = await commitNonLanguageModelConfigurations(saved, draft, persist);

    expect(hasNonLanguageModelDefaultChanges(saved, draft)).toBe(true);
    expect(persist).toHaveBeenCalledWith(committed);
    expect(JSON.parse(JSON.stringify(committed)).embedding).toEqual({
      providers: {
        private: { ...saved.embedding!.providers.private, baseUrl: 'http://vectors.internal/v1' },
      },
      defaultSelection: null,
    });
  });

  it('persists one provider protocol for multiple models without introducing model bindings', async () => {
    const draft: NonLanguageModelProviders = {
      'speech-recognition': {
        providers: {
          speech: {
            displayName: 'Speech API',
            baseUrl: 'http://speech.internal/v1/audio/transcriptions',
            apiKey: '',
            protocolId: 'openai-transcription-http',
            models: [
              { id: 'one', name: 'One' },
              { id: 'two', name: 'Two' },
            ],
          },
        },
      },
    };
    const persist = vi.fn().mockResolvedValue(undefined);
    const saved = await commitNonLanguageModelConfigurations({}, draft, persist);
    expect(saved['speech-recognition']!.providers.speech).toEqual({
      ...draft['speech-recognition']!.providers.speech,
      baseUrl: 'http://speech.internal/v1',
    });
    expect(persist).toHaveBeenCalledWith(saved);
    expect(
      getNonLanguageModelCategoryValidationError(
        'speech-recognition',
        saved['speech-recognition']!,
        'speech',
      ),
    ).toBe('');
    expect(saveAsrConfiguration).not.toHaveBeenCalled();
  });

  it('retains provider and model speech parameters and rejects protocol endpoint mismatches', () => {
    const category: NonNullable<NonLanguageModelProviders['speech-synthesis']> = {
      providers: {
        speech: {
          displayName: 'Speech API',
          baseUrl: 'http://speech.internal/v1/audio/speech',
          apiKey: '',
          protocolId: 'openai-speech-http',
          models: [{ id: 'reader', name: 'Reader', voicePolicy: 'preset' }],
        },
      },
    };
    const saved = normalizeNonLanguageModelCategory('speech-synthesis', category);
    expect(saved.providers.speech).toEqual({
      ...category.providers.speech,
      baseUrl: 'http://speech.internal/v1',
    });
    expect(getNonLanguageModelCategoryValidationError('speech-synthesis', saved, 'speech')).toBe(
      '',
    );
    saved.providers.speech.baseUrl = 'http://speech.internal/v1/audio/transcriptions';
    expect(
      getNonLanguageModelCategoryValidationError('speech-synthesis', saved, 'speech'),
    ).toBeTruthy();
  });

  it.each(['category', 'provider', 'model', 'binding', 'voice'] as const)(
    'rejects an own retired field on %s before normalization can erase it',
    async level => {
      const voice = { id: 'voice', name: 'Voice' };
      const binding = { id: 'speech', protocolId: 'openai-speech-http' as const };
      const model = { id: 'reader', name: 'Reader', voices: [voice], bindings: [binding] };
      const provider = {
        displayName: 'Speech',
        baseUrl: 'http://speech.internal/v1',
        apiKey: '',
        models: [model],
      };
      const category = { providers: { speech: provider } };
      Object.assign({ category, provider, model, binding, voice }[level], {
        compatibilityProfile: undefined,
      });
      const persist = vi.fn();
      await expect(
        commitNonLanguageModelConfigurations({}, { 'speech-synthesis': category }, persist),
      ).rejects.toThrow();
      expect(persist).not.toHaveBeenCalled();
    },
  );

  it('rejects retired Chat protocols and voice policies without changing the authored data', async () => {
    for (const retired of [
      { protocolId: 'chat-audio-speech' },
      { protocolId: 'openai-speech-http', voicePolicy: 'service-default' },
    ]) {
      const model = {
        id: 'reader',
        name: 'Reader',
        ...('voicePolicy' in retired ? { voicePolicy: retired.voicePolicy } : {}),
      };
      const category = {
        providers: {
          speech: {
            displayName: 'Speech',
            baseUrl: 'http://speech.internal/v1',
            apiKey: '',
            protocolId: retired.protocolId,
            models: [model],
          },
        },
      };
      const snapshot = structuredClone(category);
      const persist = vi.fn();
      await expect(
        commitNonLanguageModelConfigurations(
          {},
          { 'speech-synthesis': category } as unknown as NonLanguageModelProviders,
          persist,
        ),
      ).rejects.toThrow();
      expect(category).toEqual(snapshot);
      expect(persist).not.toHaveBeenCalled();
    }
  });

  it('keeps legacy providers and all their different model bindings unchanged until an explicit protocol is chosen', () => {
    const category: NonNullable<NonLanguageModelProviders['speech-recognition']> = {
      providers: {
        speech: {
          displayName: 'Speech API',
          baseUrl: 'http://speech.internal/v1',
          apiKey: '',
          models: [
            {
              id: 'asr',
              name: 'ASR',
              bindings: [
                { id: 'recorded', protocolId: 'openai-transcription-http' },
                { id: 'live', protocolId: 'openai-transcription-realtime' },
              ],
            },
          ],
        },
      },
    };
    const saved = normalizeNonLanguageModelCategory('speech-recognition', category);
    expect(saved.providers.speech).not.toHaveProperty('protocolId');
    expect(saved.providers.speech.models[0].bindings).toEqual(
      category.providers.speech.models[0].bindings,
    );
  });

  it.each(['decision', 'image', 'video'] as const)(
    'compares the saved and draft %s default identities without treating provider memory as a selection',
    kind => {
      const provider = {
        displayName: 'Model API',
        baseUrl: 'http://models.test/v1',
        apiKey: 'test-key',
        defaultModel: 'model/selected',
        models: [
          { id: 'model/selected', name: 'Selected' },
          { id: 'model/other', name: 'Other' },
        ],
      };
      const current: NonLanguageModelProviders = {
        [kind]: { defaultProviderId: 'provider', providers: { provider, second: { ...provider } } },
      };
      const draft = structuredClone(current);
      draft[kind]!.providers.second.defaultModel = 'model/other';
      draft[kind]!.providers.provider.displayName = 'Renamed';
      expect(hasNonLanguageModelDefaultChanges(current, draft)).toBe(false);
      draft[kind]!.providers.provider.defaultModel = 'model/other';
      expect(hasNonLanguageModelDefaultChanges(current, draft)).toBe(true);
      draft[kind]!.providers.provider.defaultModel = 'model/selected';
      draft[kind]!.defaultProviderId = 'second';
      expect(hasNonLanguageModelDefaultChanges(current, draft)).toBe(true);
      draft[kind]!.defaultProviderId = undefined;
      expect(hasNonLanguageModelDefaultChanges(current, draft)).toBe(true);
      expect(hasNonLanguageModelDefaultChanges({}, draft)).toBe(false);
      expect(hasNonLanguageModelDefaultChanges(draft, structuredClone(draft))).toBe(false);
    },
  );

  it('reports unsupported video providers at the settings validation boundary', () => {
    const video = {
      defaultProviderId: 'legacy',
      providers: {
        legacy: {
          displayName: 'Legacy',
          baseUrl: 'http://video.lan/v1/videos',
          apiKey: 'retained',
          defaultModel: 'old-video',
          models: [{ id: 'old-video', name: 'Old video' }],
        },
      },
    };
    expect(getNonLanguageModelCategoryValidationError('video', video)).toBeTruthy();
  });

  it.each(['', 'invalid/name', 'Same Name'])(
    'rejects an invalid or duplicate video provider display name: %s',
    displayName => {
      const valid = {
        nativeVideoProvider: 'video-openai' as const,
        displayName: 'Same Name',
        baseUrl: '',
        apiKey: '',
        models: [],
      };
      expect(
        getNonLanguageModelCategoryValidationError('video', {
          providers: { first: valid, second: { ...valid, displayName } },
        }),
      ).toBeTruthy();
    },
  );

  it('requires the selected video model to be present in its catalog while allowing unselected drafts', () => {
    const draft = {
      nativeVideoProvider: 'video-openai' as const,
      displayName: 'Video API',
      baseUrl: 'http://video.test/v1',
      apiKey: '',
      defaultModel: 'missing',
      models: [{ id: 'video-v1', name: 'Video' }],
    };
    expect(
      getNonLanguageModelCategoryValidationError('video', {
        defaultProviderId: 'selected',
        providers: { selected: draft },
      }),
    ).toBeTruthy();
    expect(
      getNonLanguageModelCategoryValidationError('video', {
        providers: { selected: { ...draft, defaultModel: undefined } },
      }),
    ).toBe('');
  });

  it('validates a category without requiring its settings panel to be mounted', () => {
    expect(
      getNonLanguageModelCategoryValidationError('image', {
        providers: {
          image: {
            displayName: 'Image API',
            baseUrl: 'not-a-url',
            apiKey: '',
            models: [],
          },
        },
      }),
    ).toBe('customModelProviderInvalid');
  });

  it.each([undefined, 'removed'])(
    'does not automatically select an image provider: %s',
    defaultProviderId => {
      const normalized = normalizeNonLanguageModelCategory('image', {
        defaultProviderId,
        providers: {
          remaining: {
            displayName: 'Remaining API',
            baseUrl: 'https://image.test/v1',
            apiKey: '',
            defaultModel: 'image-pro',
            models: [{ id: 'image-pro', name: 'Image Pro' }],
          },
        },
      });

      expect(normalized.defaultProviderId).toBeUndefined();
    },
  );

  it.each([undefined, 'removed'])(
    'does not select another decision provider without a retained default: %s',
    defaultProviderId => {
      const category = {
        defaultProviderId,
        providers: {
          lan: {
            displayName: 'LAN',
            baseUrl: 'http://inference.test/v1/systemone',
            apiKey: 'retained-test-key',
            defaultModel: 'kev-latest',
            models: [{ id: 'kev-latest', name: 'Kev' }],
          },
        },
      };

      const normalized = normalizeNonLanguageModelCategory('decision', category);

      expect(normalized.defaultProviderId).toBeUndefined();
      expect(normalized.providers.lan).toEqual({
        ...category.providers.lan,
        baseUrl: 'http://inference.test/v1',
      });
      expect(getNonLanguageModelCategoryValidationError('decision', normalized)).toBe('');
    },
  );

  it('normalizes and persists speech synthesis catalog data without selecting defaults', async () => {
    const draft: NonLanguageModelProviders = {
      'speech-synthesis': {
        providers: {
          speech: {
            displayName: 'Speech API',
            baseUrl: 'http://speech.lan/v1/audio/speech',
            apiKey: '',
            models: [
              {
                id: 'tts-pro',
                name: 'TTS Pro',
                voices: [{ id: 'voice-three', name: 'Voice Three' }],
              },
            ],
          },
        },
      },
    };

    const persist = vi.fn().mockResolvedValue(undefined);
    const normalized = await commitNonLanguageModelConfigurations({}, draft, persist);

    expect(saveTtsConfiguration).not.toHaveBeenCalled();
    expect(normalized['speech-synthesis']?.providers.speech.baseUrl).toBe('http://speech.lan/v1');
    expect(normalized['speech-synthesis']?.providers.speech.models[0]?.voices).toEqual([
      { id: 'voice-three', name: 'Voice Three' },
    ]);
    expect(persist).toHaveBeenCalledWith(normalized);
  });

  it('persists a deleted category without changing runtime selection', async () => {
    const current: NonLanguageModelProviders = {
      'speech-recognition': {
        providers: {
          speech: {
            displayName: 'Speech API',
            baseUrl: 'http://speech.lan/v1',
            apiKey: '',
            models: [{ id: 'whisper', name: 'Whisper' }],
          },
        },
      },
    };

    await commitNonLanguageModelConfigurations(
      current,
      { 'speech-recognition': { providers: {} } },
      vi.fn().mockResolvedValue(undefined),
    );

    expect(clearAsrConfiguration).not.toHaveBeenCalled();
  });

  it('does not contact the runtime when the configuration is unchanged', async () => {
    const category = {
      providers: {
        speech: {
          displayName: 'Speech API',
          baseUrl: 'http://speech.lan/v1',
          apiKey: '',
          models: [
            {
              id: 'tts-pro',
              name: 'TTS Pro',
              voices: [{ id: 'voice-three', name: 'Voice Three' }],
            },
          ],
        },
      },
    };
    const configuration: NonLanguageModelProviders = {
      'speech-synthesis': category,
    };

    await commitNonLanguageModelConfigurations(
      configuration,
      structuredClone(configuration),
      vi.fn().mockResolvedValue(undefined),
    );

    expect(saveTtsConfiguration).not.toHaveBeenCalled();
  });

  it('persists metadata edits without patching an unchanged runtime configuration', async () => {
    const current: NonLanguageModelProviders = {
      image: {
        defaultProviderId: 'image',
        providers: {
          image: {
            displayName: 'Old provider name',
            baseUrl: 'https://image.test/v1',
            apiKey: 'secret',
            defaultModel: 'image-pro',
            models: [{ id: 'image-pro', name: 'Old model name' }],
          },
        },
      },
    };
    const draft = structuredClone(current);
    draft.image!.providers.image.displayName = 'New provider name';
    draft.image!.providers.image.models[0].name = 'New model name';
    const persist = vi.fn().mockResolvedValue(undefined);

    await commitNonLanguageModelConfigurations(current, draft, persist);

    expect(window.electron.mediaGenerationModels.saveConfiguration).not.toHaveBeenCalled();
    expect(persist).toHaveBeenCalledOnce();
  });

  it('synchronizes an explicitly selected image model with the runtime', async () => {
    const draft: NonLanguageModelProviders = {
      image: {
        defaultProviderId: 'image',
        providers: {
          image: {
            displayName: 'Image API',
            baseUrl: 'https://image.test/v1/images/generations',
            apiKey: 'secret',
            defaultModel: 'image-pro',
            models: [{ id: 'image-pro', name: 'Image Pro' }],
          },
        },
      },
    };

    await commitNonLanguageModelConfigurations({}, draft, vi.fn().mockResolvedValue(undefined));

    expect(window.electron.mediaGenerationModels.saveConfiguration).toHaveBeenCalledWith('image', {
      primary: 'openai/image-pro',
      fallbacks: [],
      baseUrl: 'https://image.test/v1',
      apiKey: 'secret',
    });
  });

  it('clears a deleted image selection from the runtime', async () => {
    const current: NonLanguageModelProviders = {
      image: {
        defaultProviderId: 'image',
        providers: {
          image: {
            displayName: 'Image API',
            baseUrl: 'https://image.test/v1',
            apiKey: 'secret',
            defaultModel: 'image-pro',
            models: [{ id: 'image-pro', name: 'Image Pro' }],
          },
        },
      },
    };

    await commitNonLanguageModelConfigurations(
      current,
      { image: { providers: {} } },
      vi.fn().mockResolvedValue(undefined),
    );

    expect(saveMediaConfiguration).toHaveBeenCalledWith('image', {
      primary: '',
      fallbacks: [],
    });
  });

  it('restores the previous image selection when local persistence fails', async () => {
    const current: NonLanguageModelProviders = {
      image: {
        defaultProviderId: 'image',
        providers: {
          image: {
            displayName: 'Image API',
            baseUrl: 'https://image.test/v1',
            apiKey: 'secret',
            defaultModel: 'image-old',
            models: [
              { id: 'image-old', name: 'Image Old' },
              { id: 'image-new', name: 'Image New' },
            ],
          },
        },
      },
    };
    const draft = structuredClone(current);
    draft.image!.providers.image.defaultModel = 'image-new';

    await expect(
      commitNonLanguageModelConfigurations(
        current,
        draft,
        vi.fn().mockRejectedValue(new Error('disk full')),
      ),
    ).rejects.toThrow('disk full');

    expect(saveMediaConfiguration).toHaveBeenNthCalledWith(1, 'image', {
      primary: 'openai/image-new',
      fallbacks: [],
      baseUrl: 'https://image.test/v1',
      apiKey: 'secret',
    });
    expect(saveMediaConfiguration).toHaveBeenNthCalledWith(2, 'image', {
      primary: 'openai/image-old',
      fallbacks: [],
      baseUrl: 'https://image.test/v1',
      apiKey: 'secret',
    });
  });

  it('restores a cleared image default after persistence fails while retaining the unselected draft', async () => {
    const current: NonLanguageModelProviders = {
      image: {
        defaultProviderId: 'image',
        providers: {
          image: {
            displayName: 'Image API',
            baseUrl: 'http://image.test/v1',
            apiKey: 'test-key',
            defaultModel: 'image-pro',
            models: [{ id: 'image-pro', name: 'Image Pro' }],
          },
        },
      },
    };
    const draft = structuredClone(current);
    draft.image!.defaultProviderId = undefined;

    await expect(
      commitNonLanguageModelConfigurations(
        current,
        draft,
        vi.fn().mockRejectedValue(new Error('disk full')),
      ),
    ).rejects.toThrow('disk full');

    expect(saveMediaConfiguration).toHaveBeenNthCalledWith(1, 'image', {
      primary: '',
      fallbacks: [],
    });
    expect(saveMediaConfiguration).toHaveBeenNthCalledWith(2, 'image', {
      primary: 'openai/image-pro',
      fallbacks: [],
      baseUrl: 'http://image.test/v1',
      apiKey: 'test-key',
    });
    expect(draft.image!.defaultProviderId).toBeUndefined();
    expect(current.image!.defaultProviderId).toBe('image');
    expect(hasNonLanguageModelDefaultChanges(current, draft)).toBe(true);
  });

  it('propagates local persistence failures without touching runtime selection', async () => {
    const draft: NonLanguageModelProviders = {
      'speech-synthesis': {
        providers: {
          speech: {
            displayName: 'Speech API',
            baseUrl: 'http://speech.lan/v1',
            apiKey: '',
            models: [
              {
                id: 'tts-pro',
                name: 'TTS Pro',
                voices: [{ id: 'voice-three', name: 'Voice Three' }],
              },
            ],
          },
        },
      },
    };

    await expect(
      commitNonLanguageModelConfigurations(
        {},
        draft,
        vi.fn().mockRejectedValue(new Error('disk full')),
      ),
    ).rejects.toThrow('disk full');

    expect(saveTtsConfiguration).not.toHaveBeenCalled();
    expect(clearTtsConfiguration).not.toHaveBeenCalled();
  });
});

describe('decision model settings', () => {
  const category = {
    defaultProviderId: 'lan',
    providers: {
      lan: {
        displayName: 'LAN',
        baseUrl: 'http://10.0.0.5:8009/v1/systemone',
        apiKey: 'test-key',
        defaultModel: 'kev-latest',
        models: [{ id: 'kev-latest', name: 'Kev' }],
      },
    },
  };
  it('requires a key and a default model for intranet providers', () => {
    expect(getNonLanguageModelCategoryValidationError('decision', category, 'lan')).toBe('');
    const draft = structuredClone(category);
    draft.providers.lan.apiKey = ' ';
    expect(getNonLanguageModelCategoryValidationError('decision', draft, 'lan')).toBe(
      'decisionApiKeyRequired',
    );
    draft.providers.lan.apiKey = 'test-key';
    draft.providers.lan.defaultModel = '';
    expect(getNonLanguageModelCategoryValidationError('decision', draft, 'lan')).toBe(
      'customModelDefaultRequired',
    );
  });
  it('normalizes the evaluation endpoint and preserves the default model', async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const saved = await commitNonLanguageModelConfigurations({}, { decision: category }, persist);
    expect(saved.decision?.providers.lan.baseUrl).toBe('http://10.0.0.5:8009/v1');
    expect(saved.decision?.providers.lan.defaultModel).toBe('kev-latest');
    expect(persist).toHaveBeenCalledWith(saved);
  });
});
