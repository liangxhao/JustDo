// @vitest-environment jsdom
import { configureStore } from '@reduxjs/toolkit';
import { createDefaultAgentRuntimeSettings } from '@shared/agents/agentRuntimeSettings';
import { createDefaultExternalAgentSettings } from '@shared/integrations/externalAgents';
import { ModelConnectionTestFormat } from '@shared/network/network';
import { BuiltinModelRefreshErrorCode } from '@shared/providers/builtinModels';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { AppConfig } from '@/app/config';

import type { LanguageModelSettingsProps } from './models/LanguageModelSettings';
import Settings from './Settings';

const { builtinBaseUrl, fetchModels, refreshBuiltinModels, testBuiltinModel, locale, savedConfig } = vi.hoisted(() => ({
  builtinBaseUrl: 'https://builtin-models.example.test/v1',
  fetchModels: vi.fn(),
  refreshBuiltinModels: vi.fn(),
  testBuiltinModel: vi.fn(),
  locale: { language: 'zh' as 'zh' | 'en' },
  savedConfig: { patch: {} as Partial<AppConfig> },
}));

vi.mock('@/app/shell/window/WindowHeader', () => ({ default: () => null }));
vi.mock('@/services/config', async () => {
  const { defaultConfig } = await import('@/app/config');
  return {
    configService: {
      getConfig: () => ({
        ...structuredClone(defaultConfig),
        providers: {
          builtin_models: {
            ...defaultConfig.providers?.builtin_models,
            enabled: false,
            baseUrl: builtinBaseUrl,
            models: [
              { id: 'team-model', name: 'Team Model', enabled: true },
              { id: 'second-model', name: 'Second Model', enabled: true },
              { id: 'third-model', name: 'Third Model', enabled: true },
            ],
          },
          office: {
            enabled: true,
            apiKey: 'fixture-key',
            baseUrl: 'https://models.example.test/v1',
            models: [{ id: 'manual-model', name: 'Manual', enabled: true }],
          },
        },
        ...savedConfig.patch,
      }),
      updateConfig: async (patch: Partial<AppConfig>) => {
        savedConfig.patch = { ...savedConfig.patch, ...patch };
      },
    },
  };
});
vi.mock('@/theme/themeService', () => ({
  themeService: {
    getTheme: () => 'light',
    getThemeId: () => 'classic-light',
    restoreTheme: vi.fn(),
    setTheme: vi.fn(),
  },
}));
vi.mock('@/services/i18n', async () => {
  const { settingsTranslations } = await import('@/services/i18n/settingsTranslations');
  const dictionary: Record<'zh' | 'en', Record<string, string>> = settingsTranslations;
  return {
    i18nService: {
      t: (key: string) => key.startsWith('builtinModelRefresh') || key === 'connectionTestSummary'
        ? dictionary[locale.language][key] ?? key : key,
      getLanguage: () => locale.language,
      setLanguage: vi.fn(),
      subscribe: () => () => {},
    },
  };
});
vi.mock('./models/ModelSettingsTab', () => ({
  default: ({ languageSettings }: { languageSettings: LanguageModelSettingsProps }) => (
    <>
      <button type="button" onClick={languageSettings.handleDetectModels}>
        detect
      </button>
      <button type="button" onClick={languageSettings.handleRefreshBuiltinModels}>
        refresh built-in models
      </button>
      <button
        type="button"
        onClick={() => languageSettings.setError('Import failed: invalid file')}
      >
        import-error
      </button>
      <button type="button" onClick={() => languageSettings.handleProviderChange('builtin_models')}>
        switch-provider
      </button>
      <button type="button" onClick={() => languageSettings.handleTestModelConnection('team-model')}>
        test built-in model
      </button>
      <button type="button" onClick={() => languageSettings.handleTestModelConnection('manual-model')}>
        test custom model
      </button>
      <button
        type="button"
        onClick={() => {
          const model = languageSettings.providers.office?.models?.[0];
          if (model) languageSettings.handleEditModel(model);
        }}
      >
        edit custom model
      </button>
      <button type="button" onClick={() => languageSettings.handleTestConnection()}>
        test all models
      </button>
      <output>{languageSettings.providers.office?.models?.map(model => model.id).join(',')}</output>
      <output aria-label="Custom model enabled">
        {languageSettings.providers.office?.models?.[0]?.enabled ? 'enabled' : 'disabled'}
      </output>
      <output>{String(languageSettings.providers.builtin_models?.models?.[0]?.enabled)}</output>
      <output aria-label="Team Model status">{languageSettings.modelConnectionTestStatuses['team-model']}</output>
    </>
  ),
}));

beforeEach(() => {
  fetchModels.mockReset();
  refreshBuiltinModels.mockReset();
  testBuiltinModel.mockReset();
  locale.language = 'zh';
  savedConfig.patch = {};
  vi.stubGlobal('electron', {
    api: { fetch: fetchModels, testBuiltinModel, cancelFetch: vi.fn().mockResolvedValue(undefined) },
    builtinModels: { refresh: refreshBuiltinModels },
    cowork: {
      getAgentRuntimeSettings: vi
        .fn()
        .mockResolvedValue({ success: true, settings: createDefaultAgentRuntimeSettings() }),
      getConfig: vi.fn().mockResolvedValue({ success: true, config: {} }),
    },
    openclaw: {
      externalAgents: {
        getSettings: vi
          .fn()
          .mockResolvedValue({ success: true, settings: createDefaultExternalAgentSettings() }),
      },
      engine: { getPort: vi.fn().mockResolvedValue({ success: true, port: 18789 }) },
    },
    autoLaunch: { get: vi.fn().mockResolvedValue({ enabled: false }) },
    preventSleep: { get: vi.fn().mockResolvedValue({ enabled: false }) },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderSettings = (props: { notice?: string } = {}) =>
  render(
    <Provider store={configureStore({ reducer: () => ({}) })}>
      <Settings initialTab="model" onClose={vi.fn()} {...props} />
    </Provider>,
  );

test.each([
  {
    language: 'en',
    result: { errorCode: BuiltinModelRefreshErrorCode.ExchangeHttpError, httpStatus: 403 },
    message: 'The model authentication service returned HTTP 403.',
  },
  {
    language: 'zh',
    result: { errorCode: BuiltinModelRefreshErrorCode.DeviceUnavailable },
    message: 'Could not obtain a device MAC address for model authentication.',
  },
] as const)('shows the $result.errorCode built-in refresh failure in English in $language', async ({
  language, result, message,
}) => {
  locale.language = language;
  refreshBuiltinModels.mockResolvedValue({ success: false, ...result });

  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'refresh built-in models' }));

  const dialog = await screen.findByRole('alertdialog', { name: 'settingsOperationFailed' });
  expect(dialog.textContent).toContain(message);
});

test.each(['skipped', 'rejected'])('does not open an error dialog when built-in refresh is %s internally', async outcome => {
  if (outcome === 'skipped') refreshBuiltinModels.mockResolvedValue({ success: false, skipped: true });
  else refreshBuiltinModels.mockRejectedValue(new Error('private failure detail'));

  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'refresh built-in models' }));

  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'refresh built-in models' })).toHaveProperty('disabled', false));
  expect(screen.queryByRole('alertdialog', { name: 'settingsOperationFailed' })).toBeNull();
});

test('shows the real HTTP status and server reason in a dialog and preserves the model draft', async () => {
  fetchModels.mockResolvedValue({
    ok: false,
    status: 404,
    statusText: 'Not Found',
    headers: {},
    data: { error: { message: 'This service does not expose a model catalog' } },
  });
  renderSettings();
  const detect = screen.getByRole('button', { name: 'detect' });
  detect.focus();
  fireEvent.click(detect);

  const dialog = await screen.findByRole('alertdialog', { name: 'settingsOperationFailed' });
  expect(dialog.textContent).toContain('HTTP 404 Not Found');
  expect(dialog.textContent).toContain('This service does not expose a model catalog');
  expect(dialog.textContent).toContain('modelDiscoveryEndpointNotFound');
  expect(fetchModels).toHaveBeenCalledWith(
    expect.objectContaining({
      url: 'https://models.example.test/v1/models',
    }),
  );
  expect(screen.getByText('manual-model')).toBeTruthy();
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'confirm' }));

  fireEvent.click(within(dialog).getByRole('button', { name: 'confirm' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(document.activeElement).toBe(detect);
});

test('explains a closed model service connection without displaying a fictitious HTTP status', async () => {
  fetchModels.mockResolvedValue({
    ok: false,
    status: 0,
    statusText: 'net::ERR_CONNECTION_CLOSED',
    headers: {},
    data: null,
    error: 'net::ERR_CONNECTION_CLOSED',
  });
  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'detect' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog.textContent).toContain('modelDiscoveryConnectionClosed');
  expect(dialog.textContent).toContain('net::ERR_CONNECTION_CLOSED');
  expect(dialog.textContent).not.toContain('0 net::');
  expect(dialog.textContent).not.toContain('HTTP 0');

  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

test('uses the same dismissible dialog for other settings errors and traps keyboard focus', () => {
  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'import-error' }));
  const dialog = screen.getByRole('alertdialog');
  const confirm = within(dialog).getByRole('button', { name: 'confirm' });
  const close = within(dialog).getByRole('button', { name: 'close' });
  expect(dialog.textContent).toContain('Import failed: invalid file');
  fireEvent.keyDown(confirm, { key: 'Tab' });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(confirm);
  fireEvent.click(close);
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

test('uses a neutral title for notices', () => {
  renderSettings({ notice: 'Settings saved successfully' });
  const dialog = screen.getByRole('dialog', { name: 'settingsNoticeTitle' });
  expect(dialog.textContent).toContain('Settings saved successfully');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'confirm' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('ignores a failed discovery response after switching providers', async () => {
  let finish!: (response: unknown) => void;
  fetchModels.mockReturnValue(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'detect' }));
  fireEvent.click(screen.getByRole('button', { name: 'switch-provider' }));
  await act(async () => {
    finish({ ok: false, status: 404, statusText: 'Not Found', data: 'old provider error' });
  });
  expect(fetchModels).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

const openCustomModelEditor = () => {
  fireEvent.click(screen.getByRole('button', { name: 'edit custom model' }));
  const dialog = within(screen.getByRole('dialog', { name: 'editModel' }));
  fireEvent.click(dialog.getByText('modelRequestBody'));
  return {
    dialog,
    thinking: dialog.getByRole('combobox', { name: 'modelThinking' }),
    requestBody: dialog.getByRole<HTMLTextAreaElement>('textbox', { name: 'modelRequestBody' }),
    save: dialog.getByRole('button', { name: 'save' }),
    cancel: dialog.getByRole('button', { name: 'cancel' }),
  };
};

test('persists per-model thinking and multiline JSON and clears the body when saved as an empty object', async () => {
  const settings = renderSettings();
  const edit = openCustomModelEditor();
  const requestBody = { chat_template_kwargs: { reasoning_effort: 40, enable_thinking: true } };
  expect(edit.thinking).toHaveProperty('value', '');
  fireEvent.change(edit.thinking, { target: { value: 'omit' } });
  fireEvent.change(edit.requestBody, { target: { value: JSON.stringify(requestBody, null, 2) } });
  fireEvent.keyDown(edit.requestBody, { key: 'Enter' });
  expect(screen.getByRole('dialog', { name: 'editModel' })).toBeTruthy();

  fireEvent.click(edit.save);
  fireEvent.click(screen.getByRole('button', { name: 'save' }));
  await screen.findByText('settingsSaved');
  expect(savedConfig.patch.providers?.office.models?.[0]).toMatchObject({
    id: 'manual-model', thinking: 'omit', requestBody,
  });

  settings.unmount();
  renderSettings();
  const reopened = openCustomModelEditor();
  expect(reopened.thinking).toHaveProperty('value', 'omit');
  expect(JSON.parse(reopened.requestBody.value)).toEqual(requestBody);

  fireEvent.change(reopened.thinking, { target: { value: 'high' } });
  fireEvent.change(reopened.requestBody, { target: { value: '{}' } });
  fireEvent.click(reopened.save);
  fireEvent.click(screen.getByRole('button', { name: 'save' }));
  await screen.findByText('settingsSaved');
  expect(savedConfig.patch.providers?.office.models?.[0]).toMatchObject({ thinking: 'high' });
  expect(savedConfig.patch.providers?.office.models?.[0]).not.toHaveProperty('requestBody');
});

test('keeps a model editor open on a protected request field and discards the invalid draft on cancel', () => {
  renderSettings();
  const edit = openCustomModelEditor();
  const invalid = '{"messages":[]}';
  fireEvent.change(edit.thinking, { target: { value: 'high' } });
  fireEvent.change(edit.requestBody, { target: { value: invalid } });
  fireEvent.click(edit.save);

  expect(edit.dialog.getByRole('alert').textContent).toBe('modelRequestBodyManagedField');
  expect(edit.requestBody).toHaveProperty('value', invalid);
  expect(edit.requestBody.getAttribute('aria-invalid')).toBe('true');

  fireEvent.click(edit.cancel);
  const reopened = openCustomModelEditor();
  expect(reopened.thinking).toHaveProperty('value', '');
  expect(reopened.requestBody).toHaveProperty('value', '');
});

const successfulBuiltinProbe = {
  outcome: 'completed',
  response: {
    ok: true, status: 200, statusText: 'OK', modelConnectionTestFormat: ModelConnectionTestFormat.Json,
    data: true,
  },
};

const successfulBuiltinStreamingProbe = {
  outcome: 'completed',
  response: {
    ok: true, status: 200, statusText: 'OK', modelConnectionTestFormat: ModelConnectionTestFormat.EventStream,
    data: true,
  },
};

const successfulCustomResponse = {
  ...successfulBuiltinProbe.response,
  headers: {},
  data: { choices: [{ message: { content: 'Hi' } }] },
};

const successfulCustomStreamingResponse = {
  ...successfulBuiltinStreamingProbe.response,
  headers: {},
  data: { choices: [{ delta: { content: 'Hi' } }] },
};

test('runs a single built-in model in non-streaming mode and can retest it in streaming mode', async () => {
  const pending = Promise.withResolvers<typeof successfulBuiltinProbe>();
  testBuiltinModel.mockReturnValueOnce(pending.promise).mockResolvedValue(successfulBuiltinStreamingProbe);
  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'switch-provider' }));

  fireEvent.click(screen.getByRole('button', { name: 'test built-in model' }));

  await vi.waitFor(() => expect(testBuiltinModel).toHaveBeenCalledWith({
    modelId: 'team-model', requestId: expect.any(String), stream: false,
  }));
  expect(screen.getByText('connectionTestRunning')).toBeTruthy();
  const dialog = within(screen.getByRole('dialog', { name: 'connectionTestResult' }));
  const retest = dialog.getByRole('button', { name: 'connectionTestRetest' });
  expect(retest).toHaveProperty('disabled', true);
  const mode = dialog.getByRole('combobox', { name: 'connectionTestMode' });
  expect(mode).toHaveProperty('value', 'false');
  fireEvent.change(mode, { target: { value: 'true' } });
  expect(dialog.getByText('stream=false · timeout=60s')).toBeTruthy();
  fireEvent.click(retest);

  expect(window.electron.api.cancelFetch).toHaveBeenCalledWith(testBuiltinModel.mock.calls[0][0].requestId);
  await dialog.findAllByText('connectionSuccess');
  expect(testBuiltinModel).toHaveBeenNthCalledWith(2, {
    modelId: 'team-model', requestId: expect.any(String), stream: true,
  });
  await act(async () => { pending.resolve(successfulBuiltinProbe); });
  expect(dialog.getByText('stream=true · timeout=60s')).toBeTruthy();
  expect(testBuiltinModel).toHaveBeenCalledTimes(2);
  expect(fetchModels).not.toHaveBeenCalled();
});

test('closes an interrupted probe silently and preserves the previous model status', async () => {
  testBuiltinModel.mockResolvedValueOnce(successfulBuiltinProbe).mockResolvedValueOnce({ outcome: 'interrupted' });
  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'switch-provider' }));
  const probe = screen.getByRole('button', { name: 'test built-in model' });
  fireEvent.click(probe);
  await screen.findAllByText('connectionSuccess');
  fireEvent.click(within(screen.getByRole('dialog', { name: 'connectionTestResult' })).getByRole('button', { name: 'close' }));

  fireEvent.click(probe);
  await vi.waitFor(() => expect(testBuiltinModel).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('dialog', { name: 'connectionTestResult' })).toBeNull();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByLabelText('Team Model status').textContent).toBe('success');
  expect(screen.getByText('true', { selector: 'output' })).toBeTruthy();
});

test('stops an interrupted provider-wide probe and shows only the completed rows', async () => {
  locale.language = 'en';
  testBuiltinModel.mockResolvedValueOnce(successfulBuiltinProbe).mockResolvedValueOnce({ outcome: 'interrupted' });
  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'switch-provider' }));

  fireEvent.click(screen.getByRole('button', { name: 'test all models' }));

  await screen.findByText('Tested 1/3 models');
  const dialog = within(screen.getByRole('dialog', { name: 'connectionTestResult' }));
  expect(dialog.getByText('Team Model')).toBeTruthy();
  expect(dialog.queryByText('Second Model')).toBeNull();
  expect(dialog.queryByText('Third Model')).toBeNull();
  expect(dialog.getAllByText('connectionSuccess')).toHaveLength(1);
  expect(dialog.queryByText('connectionFailed')).toBeNull();
  expect(testBuiltinModel).toHaveBeenCalledTimes(2);

  testBuiltinModel.mockResolvedValue(successfulBuiltinStreamingProbe);
  fireEvent.change(dialog.getByRole('combobox', { name: 'connectionTestMode' }), { target: { value: 'true' } });
  fireEvent.click(dialog.getByRole('button', { name: 'connectionTestRetest' }));

  await dialog.findByText(/^Tested 3\/3 models/);
  expect(testBuiltinModel.mock.calls.slice(2).map(([{ modelId, stream }]) => [modelId, stream])).toEqual([
    ['team-model', true], ['second-model', true], ['third-model', true],
  ]);
});

test('keeps a failure compact, copies its full diagnosis and retests in the selected mode', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const serverError = { error: 'Model requires streaming', trace: 'diagnostic-id-123' };
  fetchModels.mockResolvedValueOnce({
    ok: false, status: 400, statusText: 'Bad Request', modelConnectionTestFormat: ModelConnectionTestFormat.EventStream,
    headers: {},
    data: serverError,
  }).mockResolvedValueOnce(successfulCustomStreamingResponse);
  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'test custom model' }));

  const dialog = within(await screen.findByRole('dialog', { name: 'connectionTestResult' }));
  await dialog.findByText('Model requires streaming');
  expect(dialog.getByText('HTTP 400')).toBeTruthy();
  expect(screen.queryByText(/diagnostic-id-123/)).toBeNull();
  expect(screen.getByLabelText('Custom model enabled').textContent).toBe('disabled');
  expect(JSON.parse(fetchModels.mock.calls[0][0].body)).toMatchObject({ model: 'manual-model', stream: false });

  const launchDetails = dialog.getByRole('button', { name: 'connectionTestModelErrorDetails' });
  fireEvent.click(launchDetails);
  const errorDialog = within(screen.getByRole('dialog', { name: 'connectionTestErrorDetails' }));
  expect(screen.queryByRole('dialog', { name: 'connectionTestResult' })).toBeNull();
  expect(errorDialog.getByText('400')).toBeTruthy();
  expect(errorDialog.queryByText(/diagnostic-id-123/)).toBeNull();

  fireEvent.click(errorDialog.getByRole('button', { name: 'connectionTestCopyLog' }));
  const fullLog = [
    'testRequestUrl: https://models.example.test/v1/chat/completions',
    'testModel: Manual (manual-model)',
    'testStatus: 400',
    `testResponse: ${JSON.stringify(serverError, null, 2)}`,
  ].join('\n');
  expect(writeText).toHaveBeenCalledWith(fullLog);
  await errorDialog.findByText('copied');

  fireEvent.click(errorDialog.getByRole('button', { name: 'connectionTestShowLog' }));
  expect(errorDialog.getByText(/diagnostic-id-123/).textContent).toBe(fullLog);
  fireEvent.keyDown(errorDialog.getByRole('button', { name: 'close' }), { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'connectionTestErrorDetails' })).toBeNull();
  expect(document.activeElement).toBe(launchDetails);

  fireEvent.change(dialog.getByRole('combobox', { name: 'connectionTestMode' }), { target: { value: 'true' } });
  fireEvent.click(dialog.getByRole('button', { name: 'connectionTestRetest' }));

  await dialog.findAllByText('connectionSuccess');
  expect(fetchModels).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetchModels.mock.calls[1][0].body)).toMatchObject({ model: 'manual-model', stream: true });
  expect(fetchModels.mock.calls[1][0].headers.Accept).toBe('text/event-stream, application/json');
  expect(screen.getByLabelText('Custom model enabled').textContent).toBe('enabled');
});

test('reports a mismatch for either mode without changing model enablement', async () => {
  fetchModels.mockResolvedValueOnce({
    ok: true, status: 200, statusText: 'OK', modelConnectionTestFormat: ModelConnectionTestFormat.EventStream, headers: {}, data: null,
  }).mockResolvedValueOnce({
    ...successfulCustomResponse,
    data: { ...successfulCustomResponse.data, message: 'OK' },
  });
  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'test custom model' }));

  const dialog = within(await screen.findByRole('dialog', { name: 'connectionTestResult' }));
  await dialog.findByText('connectionTestReceivedEventStream');
  expect(dialog.queryByText('connectionSuccess')).toBeNull();
  expect(screen.getByLabelText('Custom model enabled').textContent).toBe('enabled');

  fireEvent.change(dialog.getByRole('combobox', { name: 'connectionTestMode' }), { target: { value: 'true' } });
  fireEvent.click(dialog.getByRole('button', { name: 'connectionTestRetest' }));

  await dialog.findByText('connectionTestReceivedJson');
  expect(dialog.queryByText('connectionSuccess')).toBeNull();
  expect(screen.getByLabelText('Custom model enabled').textContent).toBe('enabled');
});

test('reports an actionable probe authentication rejection in English without failing the model', async () => {
  testBuiltinModel.mockResolvedValue({
    outcome: 'authentication-rejected',
    issue: { errorCode: BuiltinModelRefreshErrorCode.ExchangeHttpError, httpStatus: 403 },
  });
  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'switch-provider' }));

  const testButton = screen.getByRole('button', { name: 'test built-in model' });
  testButton.focus();
  fireEvent.click(testButton);

  const dialog = await screen.findByRole('alertdialog', { name: 'settingsOperationFailed' });
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  const confirm = within(dialog).getByRole('button', { name: 'confirm' });
  expect(document.activeElement).toBe(confirm);
  expect(dialog.textContent).toContain('The model authentication service returned HTTP 403.');
  expect(screen.queryByRole('dialog', { name: 'connectionTestResult' })).toBeNull();
  expect(screen.getByLabelText('Team Model status').textContent).toBe('');
  expect(screen.getByText('true', { selector: 'output' })).toBeTruthy();

  fireEvent.click(confirm);
  expect(document.activeElement).toBe(testButton);
});

test('returns focus through a provider-wide probe with partial results and an authentication alert', async () => {
  testBuiltinModel.mockResolvedValueOnce(successfulBuiltinProbe).mockResolvedValueOnce({
    outcome: 'authentication-rejected',
    issue: { errorCode: BuiltinModelRefreshErrorCode.ExchangeHttpError, httpStatus: 403 },
  });
  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'switch-provider' }));
  const testButton = screen.getByRole('button', { name: 'test all models' });
  testButton.focus();
  fireEvent.click(testButton);

  const alert = await screen.findByRole('alertdialog', { name: 'settingsOperationFailed' });
  fireEvent.click(within(alert).getByRole('button', { name: 'confirm' }));
  const result = screen.getByRole('dialog', { name: 'connectionTestResult' });
  const close = within(result).getByRole('button', { name: 'close' });
  await vi.waitFor(() => expect(document.activeElement).toBe(close));

  fireEvent.click(close);
  await vi.waitFor(() => expect(document.activeElement).toBe(testButton));
});

test('shows a built-in probe failure with a sanitized diagnosis and keeps the model enabled', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const privateError = `Model service is busy at ${builtinBaseUrl}/chat/completions`;
  testBuiltinModel.mockResolvedValue({
    outcome: 'completed',
    response: { ok: false, status: 503, statusText: 'Service Unavailable', data: { error: privateError }, error: privateError },
  });
  renderSettings();
  fireEvent.click(screen.getByRole('button', { name: 'switch-provider' }));
  fireEvent.click(screen.getByRole('button', { name: 'test built-in model' }));

  const dialog = await screen.findByRole('dialog', { name: 'connectionTestResult' });
  const result = within(dialog);
  expect(await result.findByText('connectionFailed')).toBeTruthy();
  expect(result.getByText('HTTP 503')).toBeTruthy();
  expect(dialog.textContent).not.toContain(builtinBaseUrl);
  expect(dialog.textContent).not.toContain('Model service is busy');
  expect(screen.getByText('true', { selector: 'output' })).toBeTruthy();

  fireEvent.click(result.getByRole('button', { name: 'connectionTestModelErrorDetails' }));
  const details = await screen.findByRole('dialog', { name: 'connectionTestErrorDetails' });
  const errorDialog = within(details);
  expect(errorDialog.queryByText('testRequestUrl')).toBeNull();
  expect(details.textContent).not.toContain(builtinBaseUrl);
  fireEvent.click(errorDialog.getByRole('button', { name: 'connectionTestCopyLog' }));
  await errorDialog.findByText('copied');
  expect(writeText).toHaveBeenCalledOnce();
  expect(writeText.mock.calls[0][0]).toContain('testStatus: 503');
  expect(writeText.mock.calls[0][0]).toContain('testError: connectionFailed');
  expect(writeText.mock.calls[0][0]).not.toContain(builtinBaseUrl);
  expect(writeText.mock.calls[0][0]).not.toContain('Model service is busy');
});
