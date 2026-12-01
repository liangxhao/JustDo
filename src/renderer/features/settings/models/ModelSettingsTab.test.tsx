// @vitest-environment jsdom

import { ProviderName } from '@shared/providers';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LanguageModelSettingsProps } from './LanguageModelSettings';
import ModelSettingsTab from './ModelSettingsTab';

vi.mock('@/services/i18n', () => ({
  i18nService: { t: (key: string) => key },
}));

vi.mock('./LanguageModelSettings', () => ({
  default: () => <div>language-model-settings</div>,
}));

vi.mock('./NonLanguageModelSettings', () => ({
  default: ({
    kind,
    initialBuiltinModels,
    initialProviderId,
    builtinEmbeddingCatalog,
  }: {
    kind: string;
    initialBuiltinModels?: boolean;
    initialProviderId?: string;
    builtinEmbeddingCatalog?: { models: Array<{ id: string }> };
  }) => (
    <div
      data-testid="non-language-panel"
      data-builtin={Boolean(initialBuiltinModels)}
      data-provider={initialProviderId}
      data-embedding-models={builtinEmbeddingCatalog?.models.map(model => model.id).join(',')}
    >{`non-language-${kind}`}</div>
  ),
}));

afterEach(cleanup);

const languageSettings = { providers: {} } as LanguageModelSettingsProps;
const nonLanguageSettings = {
  categories: {},
  setCategory: vi.fn(),
  setCategories: vi.fn(),
};

describe('ModelSettingsTab', () => {
  it('forwards a built-in speech catalog request to the selected category', () => {
    render(
      <ModelSettingsTab
        activeKind="speech-synthesis"
        initialBuiltinModels
        onKindChange={vi.fn()}
        languageSettings={languageSettings}
        nonLanguageSettings={nonLanguageSettings}
      />,
    );

    expect(screen.getByTestId('non-language-panel').getAttribute('data-builtin')).toBe('true');
    expect(screen.getByTestId('non-language-panel').textContent).toBe(
      'non-language-speech-synthesis',
    );
  });

  it('renders the language model settings as the default panel', () => {
    render(
      <ModelSettingsTab
        activeKind="language"
        onKindChange={vi.fn()}
        languageSettings={languageSettings}
        nonLanguageSettings={nonLanguageSettings}
      />,
    );

    expect(screen.getByText('language-model-settings')).toBeTruthy();
    expect(
      screen.getByRole('tab', { name: 'modelTypeLanguage' }).getAttribute('aria-selected'),
    ).toBe('true');
  });

  it('forwards an online speech provider request to its category', () => {
    render(
      <ModelSettingsTab
        activeKind="speech-synthesis"
        initialBuiltinModels={false}
        initialProviderId="office"
        onKindChange={vi.fn()}
        languageSettings={languageSettings}
        nonLanguageSettings={nonLanguageSettings}
      />,
    );
    expect(screen.getByTestId('non-language-panel').getAttribute('data-provider')).toBe('office');
    expect(screen.getByTestId('non-language-panel').getAttribute('data-builtin')).toBe('false');
  });

  it('requests a model category change from the tab bar', () => {
    const onKindChange = vi.fn();
    render(
      <ModelSettingsTab
        activeKind="language"
        onKindChange={onKindChange}
        languageSettings={languageSettings}
        nonLanguageSettings={nonLanguageSettings}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'modelTypeSpeechRecognition' }));
    expect(onKindChange).toHaveBeenCalledWith('speech-recognition');
  });

  it('offers image and video generation categories', () => {
    const onKindChange = vi.fn();
    render(
      <ModelSettingsTab
        activeKind="video"
        onKindChange={onKindChange}
        languageSettings={languageSettings}
        nonLanguageSettings={nonLanguageSettings}
      />,
    );

    expect(screen.getByText('non-language-video')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'import' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'export' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'modelTypeImage' }));
    expect(onKindChange).toHaveBeenCalledWith('image');
  });

  it('places the embedding catalog after language and supplies only built-in embedding models', () => {
    render(
      <ModelSettingsTab
        activeKind="embedding"
        onKindChange={vi.fn()}
        languageSettings={{
          ...languageSettings,
          providers: {
            [ProviderName.BuiltinModels]: {
              enabled: true,
              baseUrl: 'http://models.test/v1',
              apiKey: '',
              models: [{ id: 'language', name: 'Language' }],
              embeddingModels: [{ id: 'embedding', name: 'Embedding' }],
            },
          },
        }}
        nonLanguageSettings={nonLanguageSettings}
      />,
    );

    expect(
      screen
        .getAllByRole('tab')
        .slice(0, 2)
        .map(tab => tab.textContent),
    ).toEqual(['modelTypeLanguage', 'modelTypeEmbedding']);
    expect(screen.getByTestId('non-language-panel').getAttribute('data-embedding-models')).toBe(
      'embedding',
    );
  });

  it('remounts custom settings when the model category changes', () => {
    const { rerender } = render(
      <ModelSettingsTab
        activeKind="speech-recognition"
        onKindChange={vi.fn()}
        languageSettings={languageSettings}
        nonLanguageSettings={nonLanguageSettings}
      />,
    );
    const recognitionPanel = screen.getByTestId('non-language-panel');

    rerender(
      <ModelSettingsTab
        activeKind="image"
        onKindChange={vi.fn()}
        languageSettings={languageSettings}
        nonLanguageSettings={nonLanguageSettings}
      />,
    );

    expect(screen.getByTestId('non-language-panel')).not.toBe(recognitionPanel);
    expect(screen.getByText('non-language-image')).toBeTruthy();
  });
});
