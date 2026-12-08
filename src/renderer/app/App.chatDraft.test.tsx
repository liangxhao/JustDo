// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { forwardRef, useImperativeHandle, useRef } from 'react';
import { Provider, useSelector } from 'react-redux';
import { afterEach, expect, test, vi } from 'vitest';

import { agentService } from '@/features/agents/agentService';
import type { CoworkViewHandle } from '@/features/cowork/components';
import CoworkPromptInput, {
  type CoworkPromptInputRef,
} from '@/features/cowork/components/composer/CoworkPromptInput';
import { selectCurrentSessionId } from '@/features/cowork/coworkSelectors';
import {
  addDraftAttachment,
  clearCurrentSession,
  clearDraftAttachments,
  setDraftPrompt,
  setSessionDirectory,
  upsertSessionSummaries,
} from '@/features/cowork/coworkSlice';
import type { CoworkSession } from '@/features/cowork/coworkTypes';
import { scheduledTaskService } from '@/features/scheduled-tasks/scheduledTaskService';
import { configService } from '@/services/config';
import { i18nService } from '@/services/i18n';
import { store } from '@/store';

import App from './App';

vi.mock('@/app/shell/window/WindowHeader', () => ({ default: () => null }));
vi.mock('@/features/plugins/PluginsView', () => ({ default: () => <h1>Plugin Hub</h1> }));
vi.mock('@/theme/themeService', () => ({ themeService: { initialize: () => undefined } }));

// The shell and sidebar drive selection normally. Keep the real composer without a live Gateway.
vi.mock('@/features/cowork/components', () => ({
  CoworkView: forwardRef<CoworkViewHandle>(function ChatWorkspace(_props, ref) {
    const sessionId = useSelector(selectCurrentSessionId);
    const composer = useRef<CoworkPromptInputRef>(null);
    useImperativeHandle(ref, () => ({
      readSessionExportBranding: () => undefined,
      focusComposer: () => composer.current?.focus(),
      requestFilePreviewTransition: async () => true,
      runWorkspaceShortcut: () => undefined,
      revealSearchMatch: () => undefined,
    }));
    return (
      <CoworkPromptInput
        ref={composer}
        sessionId={sessionId ?? undefined}
        onSubmit={() => undefined}
      />
    );
  }),
}));

const historySession: CoworkSession = {
  id: 'draft-history-session',
  title: 'Earlier conversation',
  status: 'idle',
  pinned: false,
  cwd: 'E:/work',
  executionMode: 'local',
  permissionMode: 'auto',
  activeSkillIds: [],
  agentId: 'main',
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

afterEach(() => {
  cleanup();
  store.dispatch(clearCurrentSession());
  store.dispatch(setSessionDirectory([]));
  store.dispatch(clearDraftAttachments('__home__'));
  for (const sessionId of ['__home__', historySession.id]) {
    store.dispatch(setDraftPrompt({ sessionId, draft: '' }));
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('restores the new-chat draft after returning from feature pages and a history session', async () => {
  const subscribe = () => () => undefined;
  vi.stubGlobal('electron', {
    platform: 'win32',
    cowork: {
      onSessionsChanged: subscribe,
      getSession: async () => ({ success: true, session: historySession }),
      getSessionGoal: async () => ({ success: true, goal: null }),
    },
    openclaw: {
      approvals: {
        onRequested: subscribe,
        onResolved: subscribe,
        onSnapshot: subscribe,
        list: async () => ({ success: true, requests: [] }),
      },
    },
    appUpdate: { onStateChanged: subscribe, getState: async () => ({ phase: 'idle' }) },
    ipcRenderer: { on: subscribe },
    shortcuts: { onAction: subscribe },
    extensions: { list: async () => ({ success: true, extensions: [] }), onChanged: subscribe },
    workboard: { onChanged: subscribe },
    localAsr: { getStatus: async () => ({ available: false }) },
    localSpeechModels: { onChanged: subscribe },
  });
  vi.spyOn(configService, 'init').mockResolvedValue(undefined);
  vi.spyOn(i18nService, 'initialize').mockResolvedValue(undefined);
  vi.spyOn(scheduledTaskService, 'init').mockResolvedValue(undefined);
  vi.spyOn(agentService, 'loadAgents').mockResolvedValue(undefined);
  store.dispatch(setSessionDirectory([historySession]));
  store.dispatch(upsertSessionSummaries([historySession]));
  store.dispatch(addDraftAttachment({
    draftKey: '__home__',
    attachment: { path: 'E:/work/notes.txt', name: 'notes.txt' },
  }));

  render(<Provider store={store}><App /></Provider>);
  const draft = '第一行\nSecond line';
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: draft } });

  fireEvent.click(screen.getByRole('button', { name: i18nService.t('plugins') }));
  await screen.findByRole('heading', { name: 'Plugin Hub' });
  fireEvent.click(screen.getByRole('button', { name: i18nService.t('sidebarHome') }));
  expect(screen.getByRole('textbox')).toHaveProperty('value', draft);
  const newChat = () => screen.getByRole('button', { name: i18nService.t('newChat') });
  fireEvent.click(newChat());
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox')));
  expect(screen.getByRole('textbox')).toHaveProperty('value', draft);
  expect(screen.getByText('notes.txt')).toBeTruthy();

  fireEvent.click(screen.getByText(historySession.title));
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveProperty('value', ''));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'History draft' } });
  fireEvent.click(newChat());
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox')));
  expect(screen.getByRole('textbox')).toHaveProperty('value', draft);
  expect(screen.getByText('notes.txt')).toBeTruthy();

  fireEvent.click(screen.getByText(historySession.title));
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveProperty('value', 'History draft'));
});
