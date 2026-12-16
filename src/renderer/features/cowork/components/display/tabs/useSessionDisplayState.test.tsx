// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { REVIEW_TAB_ID } from '@/features/cowork/components/review/reviewNavigation';

import {
  fileDisplayTabId,
  SUBAGENTS_DISPLAY_TAB_ID,
  SUMMARY_RESOURCE_DISPLAY_TAB_IDS,
  WORKSPACE_FILES_DISPLAY_TAB_ID,
} from './displayTabIds';
import {
  createSessionDisplayState,
  enforceBackgroundTabLimit,
  HOME_DISPLAY_SESSION_KEY,
  useSessionDisplayState,
} from './useSessionDisplayState';

describe('useSessionDisplayState', () => {
  it('retains both resource list tabs per chat and closes them independently', () => {
    const { result, rerender } = renderHook(({ id }) => useSessionDisplayState(id, 520), {
      initialProps: { id: 'a' },
    });
    act(() => {
      result.current.setters.setSummaryResourceTabs(['outputs', 'sources']);
      result.current.setters.setPreferredDisplayTabId(SUMMARY_RESOURCE_DISPLAY_TAB_IDS.sources);
    });
    expect(
      result.current.state.tabRecency[SUMMARY_RESOURCE_DISPLAY_TAB_IDS.outputs],
    ).toBeGreaterThan(0);
    rerender({ id: 'b' });
    expect(result.current.state.summaryResourceTabs).toEqual([]);
    rerender({ id: 'a' });
    expect(result.current.state.summaryResourceTabs).toEqual(['outputs', 'sources']);
    expect(result.current.state.preferredDisplayTabId).toBe(
      SUMMARY_RESOURCE_DISPLAY_TAB_IDS.sources,
    );

    act(() => {
      result.current.setters.setSummaryResourceTabs(current =>
        current.filter(kind => kind !== 'sources'),
      );
      result.current.setters.setPreferredDisplayTabId(SUMMARY_RESOURCE_DISPLAY_TAB_IDS.outputs);
    });
    expect(result.current.state.summaryResourceTabs).toEqual(['outputs']);
    expect(
      result.current.state.tabRecency[SUMMARY_RESOURCE_DISPLAY_TAB_IDS.sources],
    ).toBeUndefined();
    act(() => result.current.setters.setSummaryResourceTabs(['outputs', 'sources']));
    expect(result.current.state.summaryResourceTabs).toEqual(['outputs', 'sources']);
  });

  it('counts resource lists toward the background tab limit and preserves the active chat', () => {
    const background = {
      ...createSessionDisplayState(520),
      summaryResourceTabs: ['outputs', 'sources'] as const,
    };
    const states = {
      background: {
        ...background,
        summaryResourceTabs: [...background.summaryResourceTabs],
        preferredDisplayTabId: SUMMARY_RESOURCE_DISPLAY_TAB_IDS.outputs,
        tabRecency: {
          [SUMMARY_RESOURCE_DISPLAY_TAB_IDS.outputs]: 1,
          [SUMMARY_RESOURCE_DISPLAY_TAB_IDS.sources]: 2,
        },
      },
      active: { ...background, summaryResourceTabs: [...background.summaryResourceTabs] },
    };
    const retained = enforceBackgroundTabLimit(states, 'active', 1);
    expect(retained.background.summaryResourceTabs).toEqual(['sources']);
    expect(retained.background.preferredDisplayTabId).toBeNull();
    expect(retained.background.tabRecency).toEqual({
      [SUMMARY_RESOURCE_DISPLAY_TAB_IDS.sources]: 2,
    });
    expect(retained.active.summaryResourceTabs).toEqual(['outputs', 'sources']);
  });

  it('retains the subagent list Tab per chat and reopens it after closing', () => {
    const hook = renderHook(({ id }) => useSessionDisplayState(id, 520), {
      initialProps: { id: 'a' },
    });
    act(() => {
      hook.result.current.setters.setIsSubagentsTabOpen(true);
      hook.result.current.setters.setPreferredDisplayTabId(SUBAGENTS_DISPLAY_TAB_ID);
    });
    hook.rerender({ id: 'b' });
    expect(hook.result.current.state.isSubagentsTabOpen).toBe(false);
    hook.rerender({ id: 'a' });
    expect(hook.result.current.state.isSubagentsTabOpen).toBe(true);
    expect(hook.result.current.state.preferredDisplayTabId).toBe(SUBAGENTS_DISPLAY_TAB_ID);
    act(() => hook.result.current.setters.setIsSubagentsTabOpen(false));
    expect(hook.result.current.state.isSubagentsTabOpen).toBe(false);
    act(() => hook.result.current.setters.setIsSubagentsTabOpen(true));
    expect(hook.result.current.state.isSubagentsTabOpen).toBe(true);
  });
  it('keeps the open-file tab and its selection isolated by session', () => {
    const { result, rerender } = renderHook(
      ({ sessionId }) => useSessionDisplayState(sessionId, 520),
      { initialProps: { sessionId: 'session-a' } },
    );
    act(() => {
      result.current.setters.setIsWorkspaceFilesTabOpen(true);
      result.current.setters.setIsWorkspaceFilesOpen(true);
      result.current.setters.setPreferredDisplayTabId(WORKSPACE_FILES_DISPLAY_TAB_ID);
    });
    rerender({ sessionId: 'session-b' });
    expect(result.current.state.isWorkspaceFilesTabOpen).toBe(false);
    rerender({ sessionId: 'session-a' });
    expect(result.current.state.isWorkspaceFilesTabOpen).toBe(true);
    expect(result.current.state.isWorkspaceFilesOpen).toBe(true);
    expect(result.current.state.preferredDisplayTabId).toBe(WORKSPACE_FILES_DISPLAY_TAB_ID);
  });

  it('replaces the open-file tab when selecting a preview and keeps the tree visible', () => {
    const { result } = renderHook(() => useSessionDisplayState('session-a', 520));
    act(() => {
      result.current.setters.setIsWorkspaceFilesTabOpen(true);
      result.current.setters.setIsWorkspaceFilesOpen(true);
      result.current.setters.setPreferredDisplayTabId(WORKSPACE_FILES_DISPLAY_TAB_ID);
    });
    const filePath = 'C:/workspace/notes.md';
    act(() => {
      result.current.setters.setFilePreviews([
        { filePath, content: 'notes', editToken: 'grant', version: '1' },
      ]);
      result.current.setters.setPreferredDisplayTabId(fileDisplayTabId(filePath));
    });
    expect(result.current.state.isWorkspaceFilesTabOpen).toBe(false);
    expect(result.current.state.isWorkspaceFilesOpen).toBe(true);
    expect(result.current.state.preferredDisplayTabId).toBe(fileDisplayTabId(filePath));
    expect(result.current.state.tabRecency[WORKSPACE_FILES_DISPLAY_TAB_ID]).toBeUndefined();
  });

  it.each([
    ['session-a', 'text'],
    ['session-a', 'image'],
    ['session-a', 'unsupported'],
    [null, 'text'],
    [null, 'image'],
    [null, 'unsupported'],
  ] as const)(
    'restores the open-file tab after closing the last %s %s preview',
    (sessionId, kind) => {
      const { result } = renderHook(() => useSessionDisplayState(sessionId, 520));
      const filePath = kind === 'image' ? 'C:/work/photo.png' : 'C:/work/notes.md';
      const closingId = fileDisplayTabId(filePath);
      act(() => {
        result.current.setters.setIsWorkspaceFilesOpen(true);
        if (kind === 'unsupported') {
          result.current.setters.setUnsupportedFilePreviews([filePath]);
        } else {
          result.current.setters.setFilePreviews([
            kind === 'image'
              ? {
                  kind: 'image',
                  filePath,
                  src: 'localfile:///C:/work/photo.png',
                  label: 'photo.png',
                }
              : { filePath, content: 'notes', editToken: 'grant', version: '1' },
          ]);
        }
        result.current.setters.setPreferredDisplayTabId(closingId);
      });
      expect(result.current.state.isWorkspaceFilesTabOpen).toBe(false);

      act(() => {
        if (kind === 'unsupported') result.current.setters.setUnsupportedFilePreviews([]);
        else result.current.setters.setFilePreviews([]);
        result.current.setters.setPreferredDisplayTabId(current =>
          current === closingId ? null : current,
        );
      });

      expect(result.current.state.isWorkspaceFilesTabOpen).toBe(true);
      expect(result.current.state.isWorkspaceFilesOpen).toBe(true);
      expect(result.current.state.preferredDisplayTabId).toBe(WORKSPACE_FILES_DISPLAY_TAB_ID);
      expect(result.current.state.tabRecency[WORKSPACE_FILES_DISPLAY_TAB_ID]).toBeGreaterThan(0);
      expect(result.current.state.tabRecency[closingId]).toBeUndefined();
    },
  );

  it('restores the open-file tab only after every regular and unsupported preview is closed', () => {
    const { result } = renderHook(() => useSessionDisplayState('session-a', 520));
    const filePath = 'C:/work/notes.md';
    const unsupportedPath = 'C:/work/report.docx';
    act(() => {
      result.current.setters.setIsWorkspaceFilesOpen(true);
      result.current.setters.setFilePreviews([
        { filePath, content: 'notes', editToken: 'grant', version: '1' },
      ]);
      result.current.setters.setUnsupportedFilePreviews([unsupportedPath]);
      result.current.setters.setPreferredDisplayTabId(fileDisplayTabId(filePath));
    });

    act(() => {
      result.current.setters.setFilePreviews([]);
      result.current.setters.setPreferredDisplayTabId(fileDisplayTabId(unsupportedPath));
    });
    expect(result.current.state.isWorkspaceFilesTabOpen).toBe(false);
    expect(result.current.state.preferredDisplayTabId).toBe(fileDisplayTabId(unsupportedPath));

    act(() => result.current.setters.setUnsupportedFilePreviews([]));
    expect(result.current.state.isWorkspaceFilesTabOpen).toBe(true);
    expect(result.current.state.preferredDisplayTabId).toBe(WORKSPACE_FILES_DISPLAY_TAB_ID);
  });

  it('keeps a selected tool tab when the last background file preview is closed', () => {
    const { result } = renderHook(() => useSessionDisplayState('session-a', 520));
    act(() => {
      result.current.setters.setIsWorkspaceFilesOpen(true);
      result.current.setters.setFilePreviews([
        { filePath: 'C:/work/notes.md', content: 'notes', editToken: 'grant', version: '1' },
      ]);
      result.current.setters.setPreferredDisplayTabId(fileDisplayTabId('C:/work/notes.md'));
      result.current.setters.setTerminalTabs([
        { id: 'terminal:one', cwd: 'C:/work', label: 'Terminal' },
      ]);
      result.current.setters.setPreferredDisplayTabId('terminal:one');
    });

    act(() => result.current.setters.setFilePreviews([]));

    expect(result.current.state.isWorkspaceFilesTabOpen).toBe(true);
    expect(result.current.state.preferredDisplayTabId).toBe('terminal:one');
  });

  it('restores the chooser on reopening an empty tree after closing its preview while hidden', () => {
    const { result } = renderHook(() => useSessionDisplayState('session-a', 520));
    act(() => {
      result.current.setters.setIsWorkspaceFilesOpen(true);
      result.current.setters.setFilePreviews([
        { filePath: 'C:/work/notes.md', content: 'notes', editToken: 'grant', version: '1' },
      ]);
      result.current.setters.setPreferredDisplayTabId(fileDisplayTabId('C:/work/notes.md'));
      result.current.setters.setIsWorkspaceFilesOpen(false);
    });

    act(() => {
      result.current.setters.setFilePreviews([]);
      result.current.setters.setPreferredDisplayTabId(null);
    });
    expect(result.current.state.isWorkspaceFilesTabOpen).toBe(false);
    expect(result.current.state.isWorkspaceFilesOpen).toBe(false);

    act(() => result.current.setters.setIsWorkspaceFilesOpen(true));
    expect(result.current.state.isWorkspaceFilesTabOpen).toBe(true);
    expect(result.current.state.preferredDisplayTabId).toBe(WORKSPACE_FILES_DISPLAY_TAB_ID);
  });

  it('allows explicitly closing the open-file tab and its tree', () => {
    const { result } = renderHook(() => useSessionDisplayState('session-a', 520));
    act(() => result.current.setters.setIsWorkspaceFilesOpen(true));
    expect(result.current.state.isWorkspaceFilesTabOpen).toBe(true);

    act(() => {
      result.current.setters.setIsWorkspaceFilesTabOpen(false);
      result.current.setters.setIsWorkspaceFilesOpen(false);
      result.current.setters.setPreferredDisplayTabId(null);
    });

    expect(result.current.state.isWorkspaceFilesTabOpen).toBe(false);
    expect(result.current.state.isWorkspaceFilesOpen).toBe(false);
    expect(result.current.state.preferredDisplayTabId).toBeNull();
  });

  it('evicts the open-file tab with the shared background limit and closes its tree', () => {
    const background = {
      ...createSessionDisplayState(520),
      isWorkspaceFilesTabOpen: true,
      isWorkspaceFilesOpen: true,
      preferredDisplayTabId: WORKSPACE_FILES_DISPLAY_TAB_ID,
      tabRecency: { [WORKSPACE_FILES_DISPLAY_TAB_ID]: 1 },
    };
    const retained = enforceBackgroundTabLimit(
      { background, active: createSessionDisplayState(520) },
      'active',
      0,
    );
    expect(retained.background.isWorkspaceFilesTabOpen).toBe(false);
    expect(retained.background.isWorkspaceFilesOpen).toBe(false);
    expect(retained.background.preferredDisplayTabId).toBeNull();
  });

  it('isolates review navigation by session and restores it when returning', () => {
    const { result, rerender } = renderHook(
      ({ sessionId }) => useSessionDisplayState(sessionId, 520),
      { initialProps: { sessionId: 'session-a' } },
    );
    act(() => {
      result.current.setters.setIsReviewOpen(true);
      result.current.setters.setReviewFocusPath('src/main.ts');
      result.current.setters.setReviewFocusVersion(1);
      result.current.setters.setPreferredDisplayTabId(REVIEW_TAB_ID);
    });
    rerender({ sessionId: 'session-b' });
    expect(result.current.state.isReviewOpen).toBe(false);
    expect(result.current.state.reviewFocusPath).toBe('');
    rerender({ sessionId: 'session-a' });
    expect(result.current.state.isReviewOpen).toBe(true);
    expect(result.current.state.reviewFocusPath).toBe('src/main.ts');
    expect(result.current.state.reviewFocusVersion).toBe(1);
    expect(result.current.state.preferredDisplayTabId).toBe(REVIEW_TAB_ID);
  });

  it('evicts review tabs through the shared background limit and clears their selection', () => {
    const background = {
      ...createSessionDisplayState(520),
      isReviewOpen: true,
      preferredDisplayTabId: REVIEW_TAB_ID,
      tabRecency: { [REVIEW_TAB_ID]: 1 },
    };
    const active = { ...background, tabRecency: { [REVIEW_TAB_ID]: 2 } };
    const retained = enforceBackgroundTabLimit({ background, active }, 'active', 0);
    expect(retained.background.isReviewOpen).toBe(false);
    expect(retained.background.preferredDisplayTabId).toBeNull();
    expect(retained.background.tabRecency).toEqual({});
    expect(retained.active.isReviewOpen).toBe(true);
  });

  it('keeps only the most recently used background tabs while protecting the active session', () => {
    const sessionA = {
      ...createSessionDisplayState(520),
      terminalTabs: [
        { id: 'terminal:old', cwd: 'C:\\a', label: 'Old' },
        { id: 'terminal:recent', cwd: 'C:\\a', label: 'Recent' },
      ],
      filePreviews: [
        {
          filePath: 'C:\\a\\large.txt',
          content: 'large content',
          editToken: 'token',
          version: '1',
        },
      ],
      tabRecency: {
        'terminal:old': 1,
        'file:C:/a/large.txt': 2,
        'terminal:recent': 3,
      },
    };
    const activeSession = {
      ...createSessionDisplayState(520),
      terminalTabs: [
        { id: 'terminal:active-1', cwd: 'C:\\b', label: 'Active 1' },
        { id: 'terminal:active-2', cwd: 'C:\\b', label: 'Active 2' },
      ],
      tabRecency: { 'terminal:active-1': 4, 'terminal:active-2': 5 },
    };

    const retained = enforceBackgroundTabLimit(
      { 'session-a': sessionA, 'session-b': activeSession },
      'session-b',
      1,
    );

    expect(retained['session-a'].terminalTabs.map(tab => tab.id)).toEqual(['terminal:recent']);
    expect(retained['session-a'].filePreviews).toEqual([]);
    expect(retained['session-b'].terminalTabs).toHaveLength(2);
  });

  it('protects every display tab owned by a running background task', () => {
    const background = {
      ...createSessionDisplayState(520),
      browserTabs: [
        { id: 'embedded-1', targetId: 'embedded-1', title: 'Agent', url: 'https://example.com/' },
      ],
      terminalTabs: [{ id: 'terminal:old', cwd: 'C:\\a', label: 'Old' }],
      tabRecency: { 'browser:embedded-1': 1, 'terminal:old': 2 },
    };
    const active = createSessionDisplayState(520);

    const retained = enforceBackgroundTabLimit({ background, active }, 'active', 0, ['background']);

    expect(retained.background.browserTabs).toEqual(background.browserTabs);
    expect(retained.background.terminalTabs).toEqual(background.terminalTabs);
  });

  it('evicts idle embedded browser tabs using the same bounded background policy', () => {
    const background = {
      ...createSessionDisplayState(520),
      browserTabs: [
        { id: 'embedded-1', targetId: 'embedded-1', title: 'Agent', url: 'https://example.com/' },
      ],
      tabRecency: { 'browser:embedded-1': 1 },
    };
    const active = createSessionDisplayState(520);

    const retained = enforceBackgroundTabLimit({ background, active }, 'active', 0);

    expect(retained.background.browserTabs).toEqual([]);
    expect(retained.background.browserPanelTargetId).toBeNull();
  });

  it('leaves an empty browser panel available when its session loses a background terminal tab', () => {
    const active = createSessionDisplayState(520);
    const openingBrowser = {
      ...active,
      hasBrowserPanelOpened: true,
      terminalTabs: [{ id: 'terminal:idle', cwd: 'C:\\work', label: 'Idle' }],
    };

    const retained = enforceBackgroundTabLimit({ active, openingBrowser }, 'active', 0);

    expect(retained.openingBrowser.terminalTabs).toEqual([]);
    expect(retained.openingBrowser.hasBrowserPanelOpened).toBe(true);
  });

  it('retains an unsent recording runtime even with zero background tabs, then releases protection', () => {
    const background = {
      ...createSessionDisplayState(520),
      hasBrowserPanelOpened: true,
      hasBrowserRecording: true,
      browserTabs: [
        { id: 'recording', targetId: 'recording', title: 'Recording', url: 'https://example.com/' },
      ],
    };
    const states = { background, active: createSessionDisplayState(520) };
    const retained = enforceBackgroundTabLimit(states, 'active', 0);
    expect(retained.background.browserTabs).toHaveLength(1);
    expect(retained.background.hasBrowserPanelOpened).toBe(true);
    const released = enforceBackgroundTabLimit(
      { ...retained, background: { ...retained.background, hasBrowserRecording: false } },
      'active',
      0,
    );
    expect(released.background.browserTabs).toHaveLength(0);
    expect(released.background.hasBrowserPanelOpened).toBe(false);
  });

  it('keeps tabs and panel visibility isolated by session', () => {
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string | null }) => useSessionDisplayState(sessionId, 520),
      { initialProps: { sessionId: 'session-a' } },
    );

    act(() => {
      result.current.setters.setTerminalTabs([
        { id: 'terminal:a', cwd: 'C:\\workspace-a', label: 'Terminal 1' },
      ]);
      result.current.setters.setIsDisplayPanelOpen(true);
      result.current.setters.setPreferredDisplayTabId('terminal:a');
    });
    const sessionASetters = result.current.setters;

    rerender({ sessionId: 'session-b' });
    expect(result.current.state.terminalTabs).toEqual([]);
    expect(result.current.state.isDisplayPanelOpen).toBe(false);

    act(() => {
      result.current.setters.setIsDisplayPanelOpen(true);
      sessionASetters.setTerminalTabs(current => [
        ...current,
        { id: 'terminal:a2', cwd: 'C:\\workspace-a', label: 'Terminal 2' },
      ]);
    });
    expect(result.current.state.terminalTabs).toEqual([]);
    rerender({ sessionId: 'session-a' });
    expect(result.current.state.terminalTabs).toHaveLength(2);
    expect(result.current.state.preferredDisplayTabId).toBe('terminal:a');
    expect(result.current.state.isDisplayPanelOpen).toBe(true);
  });

  it('keeps a separate state for the new-conversation home', () => {
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string | null }) => useSessionDisplayState(sessionId, 520),
      { initialProps: { sessionId: null as string | null } },
    );

    act(() => result.current.setters.setIsWorkspaceFilesOpen(true));
    rerender({ sessionId: 'session-a' });
    expect(result.current.state.isWorkspaceFilesOpen).toBe(false);

    rerender({ sessionId: null });
    expect(result.current.sessionKey).toBe(HOME_DISPLAY_SESSION_KEY);
    expect(result.current.state.isWorkspaceFilesOpen).toBe(true);
  });

  it('restores file preview tabs after switching away from a session', () => {
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string | null }) => useSessionDisplayState(sessionId, 520),
      { initialProps: { sessionId: 'session-a' } },
    );
    const preview = {
      filePath: 'C:\\workspace-a\\notes.md',
      content: '# Notes',
      editToken: 'edit-token',
      version: '1',
    };

    act(() => {
      result.current.setters.setFilePreviews([preview]);
      result.current.setters.setPreferredDisplayTabId('file:C:/workspace-a/notes.md');
      result.current.setters.setIsDisplayPanelOpen(true);
    });

    rerender({ sessionId: 'session-b' });
    expect(result.current.state.filePreviews).toEqual([]);

    rerender({ sessionId: 'session-a' });
    expect(result.current.state.filePreviews).toEqual([preview]);
    expect(result.current.state.preferredDisplayTabId).toBe('file:C:/workspace-a/notes.md');
    expect(result.current.state.isDisplayPanelOpen).toBe(true);
  });

  it('restores image tabs and their selection after switching sessions', () => {
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) => useSessionDisplayState(sessionId, 520),
      { initialProps: { sessionId: 'session-a' } },
    );
    const preview = {
      kind: 'image' as const,
      filePath: 'C:/workspace/a.png',
      src: 'localfile:///C%3A/workspace/a.png',
      label: 'a.png',
    };
    act(() => {
      result.current.setters.setFilePreviews([preview]);
      result.current.setters.setPreferredDisplayTabId('file:C:/workspace/a.png');
      result.current.setters.setIsDisplayPanelOpen(true);
    });
    rerender({ sessionId: 'session-b' });
    expect(result.current.state.filePreviews).toEqual([]);
    rerender({ sessionId: 'session-a' });
    expect(result.current.state.filePreviews).toEqual([preview]);
    expect(result.current.state.preferredDisplayTabId).toBe('file:C:/workspace/a.png');
  });

  it('restores the resized display panel width after switching sessions', () => {
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) => useSessionDisplayState(sessionId, 520),
      { initialProps: { sessionId: 'session-a' } },
    );

    act(() => result.current.setters.setBrowserPanelWidth(680));
    rerender({ sessionId: 'session-b' });
    expect(result.current.state.browserPanelWidth).toBe(520);

    act(() => result.current.setters.setBrowserPanelWidth(440));
    rerender({ sessionId: 'session-a' });
    expect(result.current.state.browserPanelWidth).toBe(680);

    rerender({ sessionId: 'session-b' });
    expect(result.current.state.browserPanelWidth).toBe(440);
  });

  it('updates retained background runtime state without activating the session', () => {
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) => useSessionDisplayState(sessionId, 520),
      { initialProps: { sessionId: 'session-a' } },
    );

    act(() => {
      result.current.setters.setTerminalTabs([
        { id: 'terminal:a', cwd: 'C:\\workspace-a', label: 'Terminal 1' },
      ]);
    });
    rerender({ sessionId: 'session-b' });

    act(() => {
      result.current.setSessionField('session-a', 'browserPanelTargetId', 'page-a');
    });

    expect(result.current.sessionKey).toBe('session-b');
    expect(result.current.state.browserPanelTargetId).toBeNull();
    expect(result.current.states['session-a'].browserPanelTargetId).toBe('page-a');
    expect(result.current.states['session-a'].terminalTabs).toHaveLength(1);
  });

  it('applies concurrent functional browser-tab updates without dropping either tab', () => {
    const { result } = renderHook(() => useSessionDisplayState('session-a', 520));
    const first = {
      id: 'embedded-1',
      targetId: 'embedded-1',
      title: 'First',
      url: 'https://first.example/',
    };
    const second = {
      id: 'embedded-2',
      targetId: 'embedded-2',
      title: 'Second',
      url: 'https://second.example/',
    };

    act(() => {
      result.current.setSessionField('session-a', 'browserTabs', current => [...current, first]);
      result.current.setSessionField('session-a', 'browserTabs', current => [...current, second]);
    });

    expect(result.current.state.browserTabs.map(tab => tab.targetId)).toEqual([
      'embedded-1',
      'embedded-2',
    ]);
  });

  it('opens the first browser tab atomically with the display panel', () => {
    const { result } = renderHook(() => useSessionDisplayState('session-a', 520));
    const tab = {
      id: 'embedded-local-html',
      targetId: 'embedded-local-html',
      title: '',
      url: 'http://127.0.0.1:43128/token/index.html',
      sourceFilePath: 'C:\\workspace\\site\\index.html',
      sourcePreviewUrl: 'http://127.0.0.1:43128/token/index.html',
      sourceRootPath: 'C:\\workspace\\site',
      sourcePreviewRootUrl: 'http://127.0.0.1:43128/token/',
    };

    act(() => result.current.openBrowserTab('session-a', tab, 8));

    expect(result.current.state.browserTabs).toEqual([tab]);
    expect(result.current.state.browserPanelTargetId).toBe(tab.targetId);
    expect(result.current.state.preferredDisplayTabId).toBe(`browser:${tab.targetId}`);
    expect(result.current.state.isDisplayPanelOpen).toBe(true);
    expect(result.current.state.isBrowserPanelOpen).toBe(true);
    expect(result.current.state.hasBrowserPanelOpened).toBe(true);
    expect(result.current.state.isWorkspaceFilesOpen).toBe(false);
  });

  it('moves home state through temporary-session promotion', () => {
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string | null }) => useSessionDisplayState(sessionId, 520),
      { initialProps: { sessionId: null as string | null } },
    );

    act(() => {
      result.current.setters.setIsDisplayPanelOpen(true);
      result.current.setters.setUnsupportedFilePreviews(['C:\\workspace\\notes.txt']);
      result.current.promote(HOME_DISPLAY_SESSION_KEY, 'temp-1');
    });
    rerender({ sessionId: 'temp-1' });
    const runtimeId = result.current.state.runtimeId;
    expect(result.current.state.isDisplayPanelOpen).toBe(true);
    expect(result.current.state.unsupportedFilePreviews).toEqual(['C:\\workspace\\notes.txt']);

    act(() => result.current.promote('temp-1', 'session-a'));
    rerender({ sessionId: 'session-a' });
    expect(result.current.state.runtimeId).toBe(runtimeId);
    expect(result.current.state.isDisplayPanelOpen).toBe(true);
    expect(result.current.state.unsupportedFilePreviews).toEqual(['C:\\workspace\\notes.txt']);

    rerender({ sessionId: null });
    expect(result.current.state.isDisplayPanelOpen).toBe(false);
  });
});
