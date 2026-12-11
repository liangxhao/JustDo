// @vitest-environment jsdom
import type { OpenClawModelChoice } from '@shared/openclaw/models';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, expect, test, vi } from 'vitest';

import { addDraftMessageQuote } from '@/features/cowork/coworkSlice';
import { setAvailableModels, setSelectedModel } from '@/features/models/modelSlice';
import { configService } from '@/services/config';
import { i18nService } from '@/services/i18n';
import { store } from '@/store';

import CoworkPromptInput from './CoworkPromptInput';
import { captureHomeComposerModelSelection } from './selection/homeModelSelection';
import type { ComposerSubmissionMetadata } from './submission/composerSubmissionTiming';

vi.mock('@/app/shell/startup/routing/useEngineReadiness', () => ({
  useEngineReadiness: () => ({ ready: true, pending: false, failed: false }),
  getEngineReadinessSnapshot: () => ({ ready: true, pending: false, failed: false }),
  subscribeEngineReadiness: () => () => {},
}));

const originalModels = store.getState().model.availableModels;
const originalSelectedModel = store.getState().model.selectedModel;

afterEach(() => {
  cleanup();
  store.dispatch(setAvailableModels(originalModels));
  store.dispatch(setSelectedModel(originalSelectedModel));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function modelSendFixture() {
  const models = ['Current', 'Next'].map(name => ({
    id: name.toLowerCase(), name, provider: 'Acme', providerKey: 'custom_0',
  }));
  store.dispatch(setAvailableModels(models));
  store.dispatch(setSelectedModel(models[0]));
  vi.spyOn(configService, 'acceptDefaultModelSelection').mockImplementation(() => undefined);
  let finishPatch!: (result: { success: boolean; modelRef?: string; error?: string }) => void;
  let finishDefaults!: (result: { success: boolean; error?: string }) => void;
  const patch = new Promise<{ success: boolean; modelRef?: string; error?: string }>(resolve => { finishPatch = resolve; });
  const defaults = new Promise<{ success: boolean; error?: string }>(resolve => { finishDefaults = resolve; });
  const patchSessionModel = vi.fn(() => patch);
  const setDefaultModel = vi.fn(() => defaults);
  let onModelsChanged: (() => void) | undefined;
  const listModels = vi.fn().mockResolvedValue({ success: true, models: [] as OpenClawModelChoice[] });
  vi.stubGlobal('electron', {
    extensions: { list: vi.fn().mockResolvedValue({ success: true, extensions: [] }), onChanged: () => () => {} },
    cowork: {
      patchSessionModel, setDefaultModel,
      getSessionModel: vi.fn().mockResolvedValue({ success: true, source: 'gateway', modelRef: 'acme/current' }),
      getSessionGoal: vi.fn().mockResolvedValue({ success: true, goal: null }),
      getGoalExecution: vi.fn().mockResolvedValue({ success: true }),
      onSessionGoalChanged: () => () => {}, onGoalExecutionChanged: () => () => {},
    },
    slashCommands: { list: vi.fn().mockResolvedValue({ success: true, commands: [] }) },
    localAsr: { getStatus: vi.fn().mockResolvedValue({ available: false }) },
    localSpeechModels: { onChanged: () => () => {} },
    openclaw: { models: {
      list: listModels,
      onChanged: (callback: () => void) => {
        onModelsChanged = callback;
        return () => { if (onModelsChanged === callback) onModelsChanged = undefined; };
      },
    } },
  });
  return { finishPatch, finishDefaults, patchSessionModel, setDefaultModel, listModels,
    notifyModelsChanged: () => onModelsChanged?.() };
}

test('shows a hot-added external model and uses the native session selection without saving a product default', async () => {
  const fixture = modelSendFixture();
  const onSubmit = vi.fn(() => false);
  render(<Provider store={store}>
    <CoworkPromptInput size="large" sessionId="hot-added-model" sessionModelRef="acme/current"
      modelAgentId="main" showModelSelector onSubmit={onSubmit} />
  </Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Current' }));
  expect(screen.queryByText('External chat')).toBeNull();
  fixture.listModels.mockResolvedValue({ success: true, models: [
    { id: 'family/Chat', name: 'External chat', provider: 'team', isExternal: true },
  ] });
  act(() => fixture.notifyModelsChanged());
  fireEvent.click(await screen.findByText('External chat'));
  await waitFor(() => expect(fixture.patchSessionModel).toHaveBeenCalledExactlyOnceWith({
    sessionId: 'hot-added-model', agentId: 'main', model: 'team/family/Chat',
  }));
  await act(async () => { fixture.finishPatch({ success: true, modelRef: 'team/family/Chat' }); });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Use the loaded model' } });
  fireEvent.click(screen.getByRole('button', { name: i18nService.t('coworkSendMessage') }));

  await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  expect(fixture.setDefaultModel).not.toHaveBeenCalled();
});

test('uses the applied external default on the home composer when product settings have no models', async () => {
  const fixture = modelSendFixture();
  store.dispatch(setAvailableModels([]));
  const onSubmit = vi.fn((_prompt: string, ..._rest: unknown[]) => false);
  fixture.listModels.mockResolvedValue({ success: true, models: [
    { id: 'another', name: 'Another chat', provider: 'team', isExternal: true },
    { id: 'family/Default', name: 'Native default', provider: 'team', isExternal: true, tags: ['default'] },
  ] });

  render(<Provider store={store}>
    <CoworkPromptInput size="large" modelAgentId="external-only-test" showModelSelector onSubmit={onSubmit} />
  </Provider>);
  await screen.findByRole('button', { name: 'Native default' });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Use the native default' } });
  fireEvent.click(screen.getByRole('button', { name: i18nService.t('coworkSendMessage') }));

  await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  expect(onSubmit.mock.calls[0][5]).toMatchObject({ externalModelRef: 'team/family/Default' });
  expect(fixture.setDefaultModel).not.toHaveBeenCalled();
});

test('keeps a chosen external home model and blocks sending if it is removed', async () => {
  const fixture = modelSendFixture();
  const onSubmit = vi.fn((_prompt: string, ..._rest: unknown[]) => false);
  const agentId = 'external-home-selection';
  const contextKey = `__home__\0${agentId}`;
  const externalModel: OpenClawModelChoice = {
    id: 'family/Chat', name: 'External choice', provider: 'team', isExternal: true,
  };
  fixture.listModels.mockResolvedValue({ success: true, models: [externalModel] });

  render(<Provider store={store}>
    <CoworkPromptInput size="large" modelAgentId={agentId} showModelSelector onSubmit={onSubmit} />
  </Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Current' }));
  fireEvent.click(await screen.findByText('External choice'));
  await waitFor(() => expect(store.getState().cowork.pendingModelSelectionTaskIds[contextKey]).toBeUndefined());
  expect(screen.getByRole('button', { name: 'External choice' })).toBeTruthy();
  expect(captureHomeComposerModelSelection(store.getState(), agentId)).toEqual({
    modelRef: 'team/family/Chat', requireExternalModel: true,
  });

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Use my chosen model' } });
  const send = screen.getByRole<HTMLButtonElement>('button', { name: i18nService.t('coworkSendMessage') });
  fireEvent.click(send);
  await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  expect(onSubmit.mock.calls[0][5]).toMatchObject({ externalModelRef: 'team/family/Chat' });
  expect(fixture.setDefaultModel).not.toHaveBeenCalled();

  fixture.listModels.mockResolvedValue({ success: true, models: [] });
  act(() => fixture.notifyModelsChanged());
  const unavailable = await screen.findByRole('button', {
    name: i18nService.t('modelSelectorUnavailableSelection'),
  });
  expect(send.disabled).toBe(true);
  fireEvent.click(send);
  expect(onSubmit).toHaveBeenCalledOnce();

  fireEvent.click(unavailable);
  fireEvent.click(screen.getByText('Current'));
  await waitFor(() => expect(send.disabled).toBe(false));
  await act(async () => { fixture.finishDefaults({ success: true }); });
});

test('allows an external-only side chat to send with the model picker hidden', async () => {
  const fixture = modelSendFixture();
  store.dispatch(setAvailableModels([]));
  fixture.listModels.mockResolvedValue({ success: true, models: [
    { id: 'family/Chat', name: 'External model', provider: 'team', isExternal: true },
  ] });
  const onSubmit = vi.fn((_prompt: string) => false);

  render(<Provider store={store}>
    <CoworkPromptInput mode="side-chat" sessionId="external-only-peer"
      modelAgentId="peer" onSubmit={onSubmit} />
  </Provider>);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Follow up on the subtask' } });
  const send = screen.getByRole<HTMLButtonElement>('button', { name: i18nService.t('coworkSendMessage') });
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);

  await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  expect(onSubmit.mock.calls[0][0]).toBe('Follow up on the subtask');
  expect(fixture.patchSessionModel).not.toHaveBeenCalled();
});

test('sends a temporary side question with an empty catalog while the main model change is pending', async () => {
  const fixture = modelSendFixture();
  const sessionId = 'temporary-side-model';
  const onSubmit = vi.fn(() => true);
  const view = render(<Provider store={store}>
    <CoworkPromptInput size="large" sessionId={sessionId} sessionModelRef="acme/current"
      modelAgentId="main" showModelSelector onSubmit={vi.fn()} />
  </Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Current' }));
  fireEvent.click(await screen.findByText('Next'));
  await waitFor(() => expect(fixture.patchSessionModel).toHaveBeenCalledOnce());
  act(() => { store.dispatch(setAvailableModels([])); });

  view.rerender(<Provider store={store}>
    <CoworkPromptInput key="temporary" mode="temporary-side-chat" sessionId={sessionId}
      modelAgentId="main" onSubmit={onSubmit} />
  </Provider>);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Continue the side conversation' } });
  const send = screen.getByRole<HTMLButtonElement>('button', { name: i18nService.t('coworkSendMessage') });
  expect(send.disabled).toBe(false);
  fireEvent.click(send);

  await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  await act(async () => { fixture.finishPatch({ success: true, modelRef: 'acme/next' }); });
});

test('uses the native side chat model and sends selected text separately from the question', async () => {
  const fixture = modelSendFixture();
  const draftKey = 'side-chat:native-controls';
  const question = 'How does this work?\n\nPlease show an example.';
  store.dispatch(addDraftMessageQuote({
    draftKey,
    quote: { id: 'quote', sessionKey: 'native', entryId: 'answer', text: 'Selected source text' },
  }));
  const onSubmit = vi.fn(() => true);
  const onChange = vi.fn();
  render(<Provider store={store}>
    <CoworkPromptInput size="large" mode="temporary-side-chat" sessionId="native-controls"
      modelAgentId="main" draftKeyOverride={draftKey} showModelSelector
      companionModel={{ defaultModel: 'acme/current', onChange }} onSubmit={onSubmit} />
  </Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Current' }));
  fireEvent.click(await screen.findByText('Next'));
  expect(onChange).toHaveBeenCalledExactlyOnceWith('acme/next');
  expect(fixture.patchSessionModel).not.toHaveBeenCalled();
  expect(fixture.setDefaultModel).not.toHaveBeenCalled();

  fireEvent.change(screen.getByRole('textbox'), { target: { value: question } });
  fireEvent.click(screen.getByRole('button', { name: i18nService.t('coworkSendMessage') }));

  await waitFor(() => expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
    question, undefined, undefined, false, undefined,
    expect.objectContaining({ selectionContext: expect.stringContaining('Selected source text') }),
  ));
  expect(store.getState().cowork.draftMessageQuotes[draftKey]).toEqual([]);
});

test('routes a side-chat slash command while a main reply is active', async () => {
  modelSendFixture();
  store.dispatch(setAvailableModels([]));
  const onSideChatCommand = vi.fn(() => true);
  const onSubmit = vi.fn();
  render(<Provider store={store}>
    <CoworkPromptInput sessionId="side-chat-command" isStreaming
      onSubmit={onSubmit} onSideChatCommand={onSideChatCommand} />
  </Provider>);

  fireEvent.change(screen.getByRole('textbox'), { target: { value: '/side: What changed?' } });
  fireEvent.click(screen.getByRole('button', { name: i18nService.t('coworkSendMessage') }));

  await waitFor(() => expect(onSideChatCommand).toHaveBeenCalledExactlyOnceWith('What changed?'));
  expect(onSubmit).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox')).toHaveProperty('value', '');
});

test.each(['send', 'queue', 'rejected', 'unconfirmed', 'navigate', 'return', 'disabled'] as const)(
  'accepts an immediate %s click once and waits for the exact model receipt',
  async outcome => {
    const fixture = modelSendFixture();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const sessionId = `immediate-model-${outcome}`;
    const onSubmit = vi.fn((_prompt: string, ..._rest: unknown[]) => false);
    const onQueue = vi.fn((_prompt: string) => false);
    const composer = (id: string, disabled = false) => (
      <Provider store={store}>
        <CoworkPromptInput
          size="large" sessionId={id} sessionModelRef="acme/current" modelAgentId="main"
          showModelSelector onSubmit={onSubmit} onQueue={outcome === 'queue' ? onQueue : undefined}
          isStreaming={outcome === 'queue'} disabled={disabled}
        />
      </Provider>
    );
    const view = render(composer(sessionId));
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Captured draft' } });
    const sendLabel = i18nService.t(outcome === 'queue' ? 'coworkQueueMessage' : 'coworkSendMessage');
    await waitFor(() => expect((screen.getByRole('button', {
      name: sendLabel,
    }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Current' }));
    const send = screen.getByRole('button', { name: sendLabel });
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    act(() => {
      fireEvent.click(screen.getByText('Next'));
      fireEvent.click(send);
      fireEvent.click(send);
    });
    await waitFor(() => expect(fixture.patchSessionModel).toHaveBeenCalledOnce());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onQueue).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    expect(input.value).toBe('Captured draft');
    if (outcome === 'navigate') view.rerender(composer('new-destination'));
    if (outcome === 'return') {
      view.rerender(composer('other-destination'));
      view.rerender(composer(sessionId));
    }
    if (outcome === 'disabled') view.rerender(composer(sessionId, true));
    now.mockReturnValue(20_000);
    await act(async () => {
      fixture.finishPatch(outcome === 'rejected'
        ? { success: false, error: 'Unknown model update outcome' }
        : { success: true, modelRef: outcome === 'unconfirmed' ? undefined : 'acme/next' });
    });
    if (outcome === 'send' || outcome === 'queue') {
      await waitFor(() => expect(outcome === 'queue' ? onQueue : onSubmit).toHaveBeenCalledOnce());
      expect((outcome === 'queue' ? onQueue : onSubmit).mock.calls[0][0]).toBe('Captured draft');
      if (outcome === 'send') expect(onSubmit.mock.calls[0][5]).toMatchObject({ startedAt: 10_000 });
    } else {
      const contextKey = `${sessionId}${String.fromCharCode(0)}main`;
      await waitFor(() => expect(store.getState().cowork.pendingModelSelectionTaskIds[contextKey])[
        outcome === 'rejected' || outcome === 'unconfirmed' ? 'toBeDefined' : 'toBeUndefined'
      ]());
      expect(onSubmit).not.toHaveBeenCalled();
      expect(onQueue).not.toHaveBeenCalled();
    }
    if (outcome !== 'navigate') expect(input.value).toBe('Captured draft');
    await act(async () => { fixture.finishDefaults({ success: true }); });
  },
);

test('allows followup for a normal send and keeps the draft if submission becomes blocked', async () => {
  modelSendFixture();
  let completeSend!: (accepted: boolean) => void;
  const pending = new Promise<boolean>(resolve => { completeSend = resolve; });
  const onSubmit = vi.fn((_prompt: string, ..._rest: unknown[]) => pending);
  const onQueue = vi.fn();
  const composer = (disabled: boolean) => (
    <Provider store={store}>
      <CoworkPromptInput
        sessionId="ordinary-followup" disabled={disabled}
        onSubmit={onSubmit} onQueue={onQueue}
      />
    </Provider>
  );
  const view = render(composer(false));
  const input = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: 'Follow up on the delegated task' } });
  const send = screen.getByRole('button', { name: i18nService.t('coworkSendMessage') });
  await waitFor(() => expect(send).toHaveProperty('disabled', false));
  fireEvent.click(send);

  await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  const submission = onSubmit.mock.calls[0][5] as ComposerSubmissionMetadata;
  expect(submission.canQueueFollowup?.()).toBe(true);
  view.rerender(composer(true));
  expect(submission.canQueueFollowup?.()).toBe(false);
  await act(async () => completeSend(false));

  expect(input.value).toBe('Follow up on the delegated task');
  expect(onQueue).not.toHaveBeenCalled();
});

test('keeps a failed prewarm choice across navigation, reports only on Send, and replaces its receipt on the next choice', async () => {
  const fixture = modelSendFixture();
  const toast = vi.fn();
  window.addEventListener('app:showToast', toast);
  try {
    const sessionId = 'deferred-model-failure';
    const contextKey = `${sessionId}\0main`;
    const onSubmit = vi.fn(() => false);
    const composer = (id: string) => <Provider store={store}>
      <CoworkPromptInput size="large" sessionId={id} sessionModelRef="acme/current"
        modelAgentId="main" showModelSelector onSubmit={onSubmit} />
    </Provider>;
    const view = render(composer(sessionId));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Preserve this draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Current' }));
    fireEvent.click(screen.getByText('Next'));
    await waitFor(() => expect(fixture.patchSessionModel).toHaveBeenCalledOnce());
    await act(async () => { fixture.finishPatch({ success: false, error: 'Model confirmation unavailable' }); });
    expect(toast).not.toHaveBeenCalled();
    expect(store.getState().cowork.manualModelSelections[contextKey]?.id).toBe('next');
    expect(store.getState().cowork.userConfirmedSessionModelRefs[sessionId]).toBeUndefined();
    view.rerender(composer('another-model-context'));
    view.rerender(composer(sessionId));
    expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy();
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Preserve this draft' } });
    await waitFor(() => expect((screen.getByRole('button', {
      name: i18nService.t('coworkSendMessage'),
    }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('coworkSendMessage') }));
    await waitFor(() => expect(toast).toHaveBeenCalledOnce());
    expect((toast.mock.calls[0][0] as CustomEvent).detail).toBe(
      i18nService.t('coworkModelPreparationFailed').replace('{error}', 'Model confirmation unavailable'),
    );
    expect(input.value).toBe('Preserve this draft');
    expect(onSubmit).not.toHaveBeenCalled();
    expect(fixture.patchSessionModel).toHaveBeenCalledOnce();
    fixture.patchSessionModel.mockResolvedValueOnce({ success: true, modelRef: 'acme/current' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByText('Current'));
    await waitFor(() => expect(store.getState().cowork.pendingModelSelectionTaskIds[contextKey]).toBeUndefined());
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('coworkSendMessage') }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(toast).toHaveBeenCalledOnce();
    await act(async () => { fixture.finishDefaults({ success: true }); });
  } finally {
    window.removeEventListener('app:showToast', toast);
  }
});

test('a default-save failure never reports a model switch error or blocks its confirmed session send', async () => {
  const fixture = modelSendFixture();
  const toast = vi.fn();
  window.addEventListener('app:showToast', toast);
  try {
    const onSubmit = vi.fn(() => false);
    render(<Provider store={store}>
      <CoworkPromptInput size="large" sessionId="default-failure-confirmed-model" sessionModelRef="acme/next"
        modelAgentId="main" showModelSelector onSubmit={onSubmit} />
    </Provider>);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Send with desired model' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByText('Current'));
    await act(async () => { fixture.finishPatch({ success: true, modelRef: 'acme/current' }); });
    await waitFor(() => expect(fixture.setDefaultModel).toHaveBeenCalledOnce());
    await act(async () => { fixture.finishDefaults({ success: false, error: 'Preference storage unavailable' }); });
    expect(toast).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('coworkSendMessage') }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(store.getState().cowork.userConfirmedSessionModelRefs['default-failure-confirmed-model']).toBe('acme/current');
    expect(toast).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('app:showToast', toast);
  }
});

test('home sends the mounted manual choice immediately while its default save remains pending', async () => {
  const fixture = modelSendFixture();
  const captured: (string | undefined)[] = [];
  const onSubmit = vi.fn(() => {
    captured.push(captureHomeComposerModelSelection(store.getState(), 'main').modelRef);
    return false;
  });
  render(<Provider store={store}>
    <CoworkPromptInput size="large" modelAgentId="main" showModelSelector onSubmit={onSubmit} />
  </Provider>);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Send immediately' } });
  fireEvent.click(screen.getByRole('button', { name: 'Current' }));
  act(() => {
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('coworkSendMessage') }));
  });
  await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  expect(captured).toEqual(['acme/next']);
  expect(fixture.patchSessionModel).not.toHaveBeenCalled();
  expect(store.getState().model.selectedModel?.id).toBe('current');
  expect(store.getState().cowork.pendingModelSelectionTaskIds[`__home__${String.fromCharCode(0)}main`]).toBeDefined();
  await act(async () => { fixture.finishDefaults({ success: true }); });
});
