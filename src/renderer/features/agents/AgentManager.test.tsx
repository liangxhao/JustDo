// @vitest-environment jsdom
import { configureStore } from '@reduxjs/toolkit';
import { createDefaultExternalAgentSettings, type ExternalAgentId } from '@shared/integrations/externalAgents';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_NAME } from '@/app/constants';
import { coworkService } from '@/features/cowork/coworkService';
import { assistantTranslations } from '@/services/i18n/assistantTranslations';

import AgentManager, { type AgentLeaveGuard } from './AgentManager';
import agentReducer, { setAgents } from './agentSlice';
const translationState = vi.hoisted(() => ({ language: null as 'zh' | 'en' | null }));
vi.mock('@/services/i18n', () => ({
  i18nService: {
    t: (key: string) => {
      const dictionary: Record<string, string> | null = translationState.language
        ? assistantTranslations[translationState.language]
        : null;
      return dictionary?.[key] ?? key;
    },
  },
}));
vi.mock('@/features/cowork/coworkService', () => ({
  coworkService: { updateConfig: vi.fn().mockResolvedValue(true) },
}));
vi.mock('./agentService', () => ({
  agentService: { loadAgents: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('@/features/models/openclawModelRef', () => ({
  toOpenClawModelRef: () => 'provider/model',
}));
const readFile = vi.fn();
const writeFile = vi.fn();
const save = vi.fn();
const deleteAgent = vi.fn();
const openPath = vi.fn();
const profile = {
  id: 'review',
  name: 'Reviewer',
  description: '',
  icon: '',
  model: '',
  enabled: true,
  isDefault: false,
  skillIds: [],
};
function mount(profiles = [profile], enabledExternalAgents: ExternalAgentId[] = []) {
  const savedExternalAgents = {
    ...createDefaultExternalAgentSettings().agents,
    ...Object.fromEntries(enabledExternalAgents.map(id => [id, { enabled: true }])),
  };
  const store = configureStore({
    reducer: {
      agent: agentReducer,
      model: () => ({ availableModels: [] }),
      cowork: () => ({ config: {} }),
    },
  });
  store.dispatch(setAgents(profiles));
  const leaveGuard = { current: null as AgentLeaveGuard | null };
  render(
    <Provider store={store}>
      <AgentManager leaveGuard={leaveGuard} savedExternalAgents={savedExternalAgents} />
    </Provider>,
  );
  return { leaveGuard };
}
beforeEach(() => {
  vi.clearAllMocks();
  translationState.language = null;
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: { agents: { readFile, writeFile, save, delete: deleteAgent }, shell: { openPath } },
  });
  readFile.mockResolvedValue({
    success: true,
    value: { workspace: '/roles/review', content: 'Read only', missing: false },
  });
});

it('labels the built-in and enabled external runtimes without gateway availability data', async () => {
  translationState.language = 'zh';
  mount([profile], ['codex', 'opencode']);
  const selector = screen.getByRole('combobox', {
    name: '执行运行时',
    description: '应用默认的执行方式。 仅影响新会话。',
  });
  expect(within(selector).getAllByRole('option').map(option => option.textContent)).toEqual([
    `${APP_NAME}（内置）`,
    'Codex（外部）',
    'OpenCode（外部）',
  ]);
  fireEvent.change(selector, { target: { value: 'acp-codex' } });
  expect(screen.getByRole('combobox', {
    name: '执行运行时',
    description: '通过 ACP 执行，可用功能因 Agent 而异。 仅影响新会话。',
  })).toBe(selector);
  await waitFor(() => expect(readFile).toHaveBeenCalled());
});

it('preserves a saved disabled runtime and model when editing the assistant', async () => {
  translationState.language = 'en';
  const configuredProfile = {
    ...profile,
    executionSelection: { runtimeId: 'acp-claude', model: { kind: 'native' as const, id: 'claude-local' } },
    executionRevision: 2,
  };
  save.mockResolvedValueOnce({ success: true, value: { ...configuredProfile, name: 'Edited reviewer' } });
  mount([configuredProfile]);

  const selector = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Execution runtime' });
  expect(selector).toHaveProperty('value', 'acp-claude');
  expect(selector.selectedOptions[0]?.textContent).toBe('Claude Code (external)');
  expect(within(selector).getAllByRole('option').map(option => option.textContent)).toEqual([`${APP_NAME} (built-in)`]);
  expect(screen.getByRole('textbox', { name: 'Runtime model' })).toHaveProperty('value', 'claude-local');

  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Edited reviewer' } });
  fireEvent.click(screen.getByRole('button', { name: 'save' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    name: 'Edited reviewer',
    executionSelection: configuredProfile.executionSelection,
    executionRevision: 2,
  })));
});

it('keeps a failed runtime draft and adopts its rollback revision for retry', async () => {
  const choice = { runtimeId: 'acp-claude', model: { kind: 'runtime-default' as const } };
  save.mockResolvedValueOnce({ success: false, error: 'sync-failed', executionRevision: 2 })
    .mockResolvedValueOnce({ success: true, value: { ...profile,
      executionSelection: choice, executionRevision: 3 } });
  mount([profile], ['claude']);
  fireEvent.change(screen.getByRole('combobox', { name: /agentExecutionRuntime/ }),
    { target: { value: 'acp-claude' } });
  fireEvent.click(screen.getByRole('button', { name: 'save' }));
  await screen.findByText('sync-failed');
  await waitFor(() => expect(screen.getByRole('button', { name: 'save' }).hasAttribute('disabled')).toBe(false));
  expect((screen.getByRole('combobox', { name: /agentExecutionRuntime/ }) as HTMLSelectElement).value).toBe('acp-claude');
  fireEvent.click(screen.getByRole('button', { name: 'save' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[1][0]).toMatchObject({ executionSelection: choice, executionRevision: 2 });
});

it('clears the previous legacy model when switching back to the OpenClaw default', async () => {
  save.mockResolvedValue({ success: true, value: { ...profile, executionRevision: 1,
    executionSelection: { runtimeId: 'openclaw', model: { kind: 'runtime-default' } } } });
  mount([{ ...profile, model: 'provider/previous' }], ['codex']);
  fireEvent.change(screen.getByRole('combobox', { name: /agentExecutionRuntime/ }),
    { target: { value: 'acp-codex' } });
  fireEvent.change(screen.getByRole('combobox', { name: /agentExecutionRuntime/ }),
    { target: { value: 'openclaw' } });
  expect(screen.getByRole('combobox', { name: 'agentModel' })).toHaveProperty('value', '');
  fireEvent.click(screen.getByRole('button', { name: 'save' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ model: '',
    executionSelection: { runtimeId: 'openclaw', model: { kind: 'runtime-default' } }, executionRevision: 0 })));
});

it('explains the external target and conversation permission requirements without changing them', async () => {
  window.electron.agents.runtimes = vi.fn().mockResolvedValue({ success: true, value: [
    { runtimeId: 'openclaw', name: 'OpenClaw', registered: true,
      permissionModes: ['ask', 'auto', 'full'], verifiedUseCases: ['conversation'] },
    { runtimeId: 'acp-codex', name: 'Codex', registered: false, permissionModes: [], verifiedUseCases: [],
      reason: 'target-permission-restriction' },
  ] });
  mount([profile], ['codex']);
  expect(window.electron.agents.runtimes).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('combobox', { name: /agentExecutionRuntime/ }),
    { target: { value: 'acp-codex' } });
  await screen.findByText('agentExecutionTargetPermissionRequired');
  expect(window.electron.agents.runtimes).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(coworkService.updateConfig).not.toHaveBeenCalled();
});

it.each([
  { registered: true, unavailableNotice: false },
  { registered: false, unavailableNotice: true },
])('uses registration to display availability before the model check ($registered)', async ({ registered, unavailableNotice }) => {
  window.electron.agents.runtimes = vi.fn().mockResolvedValue({ success: true, value: [
    { runtimeId: 'acp-opencode', name: 'OpenCode', registered, permissionModes: [], verifiedUseCases: [],
      reason: 'runtime-policy-check-required' },
  ] });
  await act(async () => { mount([profile], ['opencode']); });

  const selector = screen.getByRole('combobox', { name: /agentExecutionRuntime/ });
  await act(async () => { fireEvent.change(selector, { target: { value: 'acp-opencode' } }); });

  expect(selector).toHaveProperty('value', 'acp-opencode');
  expect(Boolean(screen.queryByText('agentExecutionUnavailable'))).toBe(unavailableNotice);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
describe('independent Agent manager', () => {
  it('reveals switching help on demand without changing the setting', async () => {
    mount();
    const help = screen.getByRole('button', { name: 'agentSwitchHelp' });
    expect(screen.queryByText('agentSwitchHelpEnabled')).toBeNull();
    fireEvent.click(help);
    expect(help.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('agentSwitchHelpEnabled')).toBeTruthy();
    expect(screen.getByText('agentSwitchHelpDisabled')).toBeTruthy();
    expect(coworkService.updateConfig).not.toHaveBeenCalled();
    fireEvent.click(help);
    expect(screen.queryByText('agentSwitchHelpEnabled')).toBeNull();
    await waitFor(() => expect(readFile).toHaveBeenCalled());
  });

  it('defaults assistant switching off and saves an explicit opt-in', async () => {
    mount();
    const checkbox = screen.getByRole('checkbox', { name: /agentAllowMainSwitch/ });
    expect(checkbox).toHaveProperty('checked', false);
    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(coworkService.updateConfig).toHaveBeenCalledWith({ allowMainAgentSwitch: true }),
    );
  });

  it('navigates file tabs with the keyboard without discarding the current draft', async () => {
    mount();
    const rules = screen.getByRole('tab', { name: 'AGENTS.md' });
    await waitFor(() => expect(rules).toHaveProperty('disabled', false));
    fireEvent.change(screen.getByRole('textbox', { name: 'AGENTS.md' }), {
      target: { value: 'Unsaved rules' },
    });
    rules.focus();
    fireEvent.keyDown(rules, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'SOUL.md' }));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'MEMORY.md' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(rules);
    expect(screen.getByRole('textbox', { name: 'AGENTS.md' })).toHaveProperty(
      'value',
      'Unsaved rules',
    );
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it('opens the native workspace from the icon toolbar and reports failures', async () => {
    openPath.mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(new Error('missing'));
    mount();
    const button = screen.getByRole('button', { name: 'agentOpenWorkspace' });
    await waitFor(() => expect(button).toHaveProperty('disabled', false));
    fireEvent.click(button);
    await waitFor(() => expect(openPath).toHaveBeenCalledWith('/roles/review'));
    fireEvent.click(button);
    await screen.findByText('agentOpenWorkspaceFailed');
  });

  it.each(['SOUL.md', 'IDENTITY.md', 'USER.md', 'BOOTSTRAP.md', 'MEMORY.md'])(
    'explains a missing main %s and allows creating it',
    async name => {
      const workspace = '/project';
      const missing = { workspace, content: '', missing: true };
      readFile.mockImplementation(async (_id, file) => ({
        success: true,
        value:
          file === 'AGENTS.md' ? { workspace, content: 'Main rules', missing: false } : missing,
      }));
      writeFile.mockResolvedValue({
        success: true,
        value: { workspace, content: 'Main identity', missing: false },
      });
      mount([{ ...profile, id: 'main', isDefault: true }]);
      await waitFor(() =>
        expect(screen.getByRole('tab', { name })).toHaveProperty('disabled', false),
      );
      fireEvent.click(screen.getByRole('tab', { name }));
      await screen.findByText('agentFileMissing');
      expect(readFile).toHaveBeenCalledWith('main', name);
      const editor = screen.getByRole('textbox', { name });
      expect(editor).toHaveProperty('disabled', false);
      fireEvent.change(editor, { target: { value: 'Main identity' } });
      fireEvent.click(screen.getByRole('button', { name: 'agentSaveFile' }));
      await waitFor(() =>
        expect(writeFile).toHaveBeenCalledWith('main', name, 'Main identity', missing),
      );
      await waitFor(() => expect(screen.queryByText('agentFileMissing')).toBeNull());
      expect(editor).toHaveProperty('value', 'Main identity');
    },
  );

  it('shows the normalized saved profile and confirms it with a toast', async () => {
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    save.mockResolvedValue({
      success: true,
      value: { ...profile, name: 'Reviewer renamed', description: 'Review changes' },
    });
    mount();
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'AGENTS.md' })).toHaveProperty(
        'value',
        'Read only',
      ),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'agentName' }), {
      target: { value: '  Reviewer renamed  ' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'agentDescription' }), {
      target: { value: '  Review changes  ' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'AGENTS.md' }), {
      target: { value: 'Unsaved rules' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'agentName' })).toHaveProperty(
        'value',
        'Reviewer renamed',
      ),
    );
    expect(screen.getByRole('textbox', { name: 'agentDescription' })).toHaveProperty(
      'value',
      'Review changes',
    );
    expect(screen.getByRole('textbox', { name: 'AGENTS.md' })).toHaveProperty(
      'value',
      'Unsaved rules',
    );
    expect(screen.getByRole('button', { name: 'save' })).toHaveProperty('disabled', true);
    expect(writeFile).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'app:showToast',
      detail: { message: 'settingsSaved', tone: 'success' },
    }));
    expect(screen.queryByText('settingsSaved')).toBeNull();
  });
  it('uses an application dialog when native confirmations are disabled and retains edits on failure', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    mount();
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'AGENTS.md' })).toHaveProperty(
        'value',
        'Read only',
      ),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'agentName' }), {
      target: { value: 'Unsaved name' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'AGENTS.md' }), {
      target: { value: 'Unsaved rules' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'agentDelete' }));
    expect(screen.getByRole('dialog', { name: 'agentDelete' })).toBeTruthy();
    expect(deleteAgent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(deleteAgent).not.toHaveBeenCalled();

    deleteAgent.mockResolvedValueOnce({ success: false, error: 'agentBusy' });
    fireEvent.click(screen.getByRole('button', { name: 'agentDelete' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'agentDelete' }),
    );
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'agentBusy');
    expect(screen.getByRole('textbox', { name: 'agentName' })).toHaveProperty(
      'value',
      'Unsaved name',
    );
    expect(screen.getByRole('textbox', { name: 'AGENTS.md' })).toHaveProperty(
      'value',
      'Unsaved rules',
    );

    deleteAgent.mockResolvedValueOnce({ success: true });
    fireEvent.click(screen.getByRole('button', { name: 'agentDelete' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'agentDelete' }),
    );
    expect(await screen.findByText('agentDeleted')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'agentName' })).toHaveProperty('value', '');
    expect(deleteAgent).toHaveBeenLastCalledWith('review');
    expect(confirm).not.toHaveBeenCalled();
  });
  it('cancels deletion with Escape and blocks closing or resubmitting while deletion is pending', async () => {
    let finish!: (result: { success: boolean }) => void;
    deleteAgent.mockReturnValueOnce(
      new Promise(resolve => {
        finish = resolve;
      }),
    );
    const { leaveGuard } = mount();
    await waitFor(() => expect(readFile).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'agentDelete' }));
    const leave = vi.fn();
    act(() => leaveGuard.current?.(leave));
    expect(leave).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(deleteAgent).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'agentDelete' }));
    const dialog = screen.getByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'agentDelete' });
    fireEvent.click(submit);
    expect(submit).toHaveProperty('disabled', true);
    expect(within(dialog).getByRole('button', { name: 'cancel' })).toHaveProperty('disabled', true);
    fireEvent.click(submit);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(deleteAgent).toHaveBeenCalledTimes(1);
    finish({ success: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  it('hides deleted profiles without removing their historical identity from the roster', async () => {
    mount([
      profile,
      {
        ...profile,
        id: 'deleted',
        name: 'Deleted reviewer',
        enabled: false,
        deletedAt: 123,
      } as typeof profile,
    ]);
    expect(screen.queryByRole('button', { name: /Deleted reviewer/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'agentDisabled' }));
    expect(screen.getByText('agentNoMatches')).toBeTruthy();
    await waitFor(() => expect(readFile).toHaveBeenCalled());
  });
  it('does not offer deletion for main', async () => {
    mount([{ ...profile, id: 'main', isDefault: true }]);
    expect(screen.queryByRole('button', { name: 'agentDelete' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'agentModel' })).toBeNull();
    await waitFor(() => expect(readFile).toHaveBeenCalled());
  });

  it('filters profiles by description and enabled state without changing the editor', async () => {
    mount([
      profile,
      { ...profile, id: 'writer', name: 'Writer', description: 'Documentation', enabled: false },
    ]);
    fireEvent.change(screen.getByRole('searchbox', { name: 'agentSearch' }), {
      target: { value: 'documentation' },
    });
    expect(screen.queryByRole('button', { name: /Reviewer/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Writer/ })).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'agentName' }) as HTMLInputElement).value).toBe(
      'Reviewer',
    );
    fireEvent.click(screen.getByRole('button', { name: 'agentEnabled' }));
    expect(screen.queryByRole('button', { name: /Writer/ })).toBeNull();
    expect(screen.getByText('agentNoMatches')).toBeTruthy();
    await waitFor(() => expect(readFile).toHaveBeenCalled());
  });
  it('duplicates only persisted profile settings into an unsaved independent draft', async () => {
    mount();
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'AGENTS.md' })).toHaveProperty(
        'value',
        'Read only',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'agentDuplicate' }));
    expect(screen.queryByRole('textbox', { name: 'AGENTS.md' })).toBeNull();
    expect(screen.getByText('agentCreateFirst')).toBeTruthy();
    expect(writeFile).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: 'agentEnabled' })).toHaveProperty('checked', true);
  });
  it('fills a new profile from a role preset without avatar controls', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'agentCreate' }));
    fireEvent.click(screen.getByRole('button', { name: /agentTemplateResearch$/ }));
    expect(screen.getByRole('textbox', { name: 'agentName' })).toHaveProperty(
      'value',
      'agentTemplateResearch',
    );
    expect(screen.getByRole('textbox', { name: 'agentDescription' })).toHaveProperty(
      'value',
      'agentTemplateResearchDescription',
    );
    expect(screen.getByRole('button', { name: 'save' })).toHaveProperty('disabled', false);
    expect(screen.queryByRole('textbox', { name: 'agentIcon' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'agentAvatarPresets' })).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });
  it('protects unsaved rule text when switching files or reloading', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    mount();
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'AGENTS.md' })).toHaveProperty(
        'value',
        'Read only',
      ),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'AGENTS.md' }), {
      target: { value: 'Unsaved rules' },
    });
    fireEvent.click(screen.getByRole('tab', { name: 'SOUL.md' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'agentReloadFile' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('textbox', { name: 'AGENTS.md' })).toHaveProperty(
      'value',
      'Unsaved rules',
    );
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'agentReloadFile' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'agentDiscard' }),
    );
    await waitFor(() => expect(readFile).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('textbox', { name: 'AGENTS.md' })).toHaveProperty('value', 'Read only');

    fireEvent.change(screen.getByRole('textbox', { name: 'AGENTS.md' }), {
      target: { value: 'Another draft' },
    });
    // Selecting the current tab keeps its draft without a confirmation.
    fireEvent.click(screen.getByRole('tab', { name: 'AGENTS.md' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'SOUL.md' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'agentDiscard' }),
    );
    await waitFor(() => expect(readFile).toHaveBeenLastCalledWith('review', 'SOUL.md'));
  });

  it('opens role files without exposing a direct chat or default-agent control', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: /Reviewer/ }));
    await waitFor(() =>
      expect(
        (screen.getByRole('textbox', { name: 'AGENTS.md' }) as HTMLTextAreaElement).value,
      ).toBe('Read only'),
    );
    expect(readFile).toHaveBeenCalledWith('review', 'AGENTS.md');
    expect(screen.queryByRole('button', { name: 'agentStartChat' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'agentDefault' })).toBeNull();
  });
  it('creates a persistent assistant with an inherited model and opens its role files', async () => {
    save.mockResolvedValue({ success: true, value: { ...profile, id: 'new-review' } });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'agentCreate' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'agentName' }), {
      target: { value: 'Reviewer' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(readFile).toHaveBeenCalledWith('new-review', 'AGENTS.md'));
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Reviewer',
        model: '',
        enabled: true,
        isDefault: false,
      }),
    );
  });
  it('keeps edits visible after a file conflict', async () => {
    writeFile.mockResolvedValue({ success: false, error: 'agentFileConflict' });
    mount();
    fireEvent.click(screen.getByRole('button', { name: /Reviewer/ }));
    await waitFor(() =>
      expect(
        (screen.getByRole('textbox', { name: 'AGENTS.md' }) as HTMLTextAreaElement).value,
      ).toBe('Read only'),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'AGENTS.md' }), {
      target: { value: 'My rules' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'agentSaveFile' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'agentFileConflict');
    expect((screen.getByRole('textbox', { name: 'AGENTS.md' }) as HTMLTextAreaElement).value).toBe(
      'My rules',
    );
  });
  it('does not discard an unsaved profile when the user cancels closing', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { leaveGuard } = mount();
    await waitFor(() => expect(readFile).toHaveBeenCalled());
    fireEvent.change(screen.getByRole('textbox', { name: 'agentName' }), {
      target: { value: 'Research' },
    });
    const leave = vi.fn();
    act(() => leaveGuard.current?.(leave));
    expect(leave).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'cancel' }));
    expect(leave).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'agentName' })).toHaveProperty('value', 'Research');
    expect(confirm).not.toHaveBeenCalled();
  });
  it('keeps a busy save editable and confirms only the first pending navigation', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    writeFile.mockResolvedValueOnce({ success: false, error: 'agentBusy' });
    const { leaveGuard } = mount();
    const editor = screen.getByRole('textbox', { name: 'AGENTS.md' });
    await waitFor(() => expect(editor).toHaveProperty('value', 'Read only'));
    fireEvent.change(editor, { target: { value: 'My rules' } });
    fireEvent.click(screen.getByRole('button', { name: 'agentSaveFile' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'agentBusy');
    expect(editor).toHaveProperty('value', 'My rules');
    expect(editor).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'agentSaveFile' })).toHaveProperty('disabled', false);
    fireEvent.change(editor, { target: { value: 'Still editable' } });

    const leave = vi.fn();
    const laterLeave = vi.fn();
    act(() => {
      leaveGuard.current?.(leave);
      leaveGuard.current?.(laterLeave);
    });
    expect(leave).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(editor).toHaveProperty('value', 'Still editable');
    expect(leave).not.toHaveBeenCalled();
    expect(laterLeave).not.toHaveBeenCalled();

    act(() => {
      leaveGuard.current?.(leave);
      leaveGuard.current?.(laterLeave);
    });
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'agentDiscard' }),
    );
    expect(leave).toHaveBeenCalledOnce();
    expect(laterLeave).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });
  it('discards edits before switching profiles or preparing a new draft', async () => {
    mount();
    await waitFor(() => expect(readFile).toHaveBeenCalled());
    fireEvent.change(screen.getByRole('textbox', { name: 'agentName' }), {
      target: { value: 'Edited name' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Reviewer/ }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'agentDiscard' }),
    );
    expect(screen.getByRole('textbox', { name: 'agentName' })).toHaveProperty('value', 'Reviewer');
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'AGENTS.md' })).toHaveProperty('disabled', false),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'AGENTS.md' }), {
      target: { value: 'Draft rules' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'agentDuplicate' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'agentDiscard' }),
    );
    expect(screen.getByRole('textbox', { name: 'agentName' })).toHaveProperty(
      'value',
      'agentCopyName',
    );
    expect(screen.queryByRole('textbox', { name: 'AGENTS.md' })).toBeNull();
  });
});

const presetRoles = ['Build', 'Review', 'Research', 'Product', 'Data', 'Write'] as const;
const presetCases = (['zh', 'en'] as const).flatMap(language =>
  presetRoles.map(role => ({ language, role })),
);

it.each(presetCases)(
  'prepares one complete baseline with the $role role in the $language UI without saving',
  ({ language, role }) => {
    translationState.language = language;
    const dictionary = assistantTranslations[language];
    mount([]);
    fireEvent.click(
      screen.getByRole('button', { name: new RegExp(`${dictionary[`agentTemplate${role}`]}$`) }),
    );
    const draft = (screen.getByRole('textbox', { name: 'AGENTS.md' }) as HTMLTextAreaElement).value;
    const baseline = dictionary.agentTemplateBaseRules;
    expect(baseline).not.toBe('');
    expect(draft.startsWith(baseline)).toBe(true);
    expect(draft.split(baseline)).toHaveLength(2);
    expect(draft).toContain(dictionary[`agentTemplate${role}Rules`]);
    expect(draft).toContain(dictionary.agentTemplatePeerRules);
    for (const otherRole of presetRoles.filter(candidate => candidate !== role)) {
      expect(draft).not.toContain(dictionary[`agentTemplate${otherRole}Rules`]);
    }
    expect(draft).not.toMatch(/^---(?:\r?\n|$)/);
    expect(draft).not.toMatch(/^read_when:/m);
    expect(screen.getByRole('textbox', { name: dictionary.agentName })).toHaveProperty(
      'value',
      dictionary[`agentTemplate${role}`],
    );
    expect(save).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  },
);

it('preserves edited preset rules when the interface language changes', () => {
  translationState.language = 'zh';
  mount([]);
  fireEvent.click(
    screen.getByRole('button', {
      name: new RegExp(`${assistantTranslations.zh.agentTemplateResearch}$`),
    }),
  );
  const editor = screen.getByRole('textbox', { name: 'AGENTS.md' }) as HTMLTextAreaElement;
  const edited = `${editor.value}\n\n用户保留的补充要求。`;
  fireEvent.change(editor, { target: { value: edited } });
  translationState.language = 'en';
  fireEvent.change(screen.getByRole('textbox', { name: assistantTranslations.zh.agentName }), {
    target: { value: 'Research profile' },
  });
  expect(screen.getByRole('textbox', { name: 'AGENTS.md' })).toHaveProperty('value', edited);
  expect(screen.getByRole('textbox', { name: assistantTranslations.en.agentName })).toHaveProperty(
    'value',
    'Research profile',
  );
  expect(writeFile).not.toHaveBeenCalled();
});

it('saves the complete preset with user edits through native role files', async () => {
  translationState.language = 'zh';
  const dictionary = assistantTranslations.zh;
  save.mockResolvedValue({ success: true, value: profile });
  writeFile.mockImplementation(async (_id, _file, content) => ({
    success: true,
    value: { workspace: '/roles/review', content, missing: false },
  }));
  mount([]);
  fireEvent.click(
    screen.getByRole('button', { name: new RegExp(`${dictionary.agentTemplateResearch}$`) }),
  );
  const rules = screen.getByRole('textbox', { name: 'AGENTS.md' }) as HTMLTextAreaElement;
  const edited = `${rules.value}\n\n用户补充的工作约束。`;
  fireEvent.change(rules, { target: { value: edited } });
  fireEvent.click(screen.getByRole('button', { name: 'save' }));
  await waitFor(() =>
    expect(writeFile).toHaveBeenCalledWith(
      'review',
      'AGENTS.md',
      edited,
      expect.objectContaining({ content: 'Read only' }),
    ),
  );
  expect(save).toHaveBeenCalledTimes(1);
});

it('keeps a created profile and role draft when the initial native role write fails', async () => {
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  const savedToast = expect.objectContaining({
    type: 'app:showToast',
    detail: { message: 'settingsSaved', tone: 'success' },
  });
  translationState.language = 'en';
  const dictionary = assistantTranslations.en;
  save.mockResolvedValue({ success: true, value: profile });
  writeFile.mockImplementation(async (_id, _file, content) => ({
    success: true,
    value: { workspace: '/roles/review', content, missing: false },
  }));
  writeFile.mockResolvedValueOnce({ success: false, error: 'agentSaveFailed' });
  mount([]);
  fireEvent.click(
    screen.getByRole('button', { name: new RegExp(`${dictionary.agentTemplateReview}$`) }),
  );
  const editor = screen.getByRole('textbox', { name: 'AGENTS.md' }) as HTMLTextAreaElement;
  const edited = `${editor.value}\n\nAdditional review constraints.`;
  fireEvent.change(editor, { target: { value: edited } });
  fireEvent.click(screen.getByRole('button', { name: 'save' }));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toBe(dictionary.agentTemplateSaveFailed),
  );
  expect(dispatch).not.toHaveBeenCalledWith(savedToast);
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'AGENTS.md' })).toHaveProperty('value', edited),
  );
  expect(screen.getByRole('button', { name: dictionary.agentSaveFile })).toHaveProperty(
    'disabled',
    false,
  );
  fireEvent.click(screen.getByRole('button', { name: dictionary.agentSaveFile }));
  await waitFor(() => expect(dispatch).toHaveBeenCalledWith(savedToast));
  expect(writeFile).toHaveBeenCalledTimes(2);
  expect(writeFile).toHaveBeenNthCalledWith(
    2,
    'review',
    'AGENTS.md',
    edited,
    expect.objectContaining({ content: 'Read only' }),
  );
  expect(save).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('settingsSaved')).toBeNull();
});
