// @vitest-environment jsdom
import { BROWSER_AGENT_PANEL_TARGET_ID } from '@shared/browser/browser';
import { BrowserLinkTarget } from '@shared/browser/browserLinkOpening';
import { DEFAULT_BROWSER_TAB_LIMIT } from '@shared/browser/browserTabLimit';
import { MessageFileLinkSourceKind } from '@shared/preview/messageFileLink';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, StrictMode, useLayoutEffect } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

import { defaultConfig } from '@/app/config';
import { BROWSER_TAB_CAPACITY_EVENT } from '@/features/browser/browserTabCapacity';
import { MessageBrowserEvent } from '@/features/browser/messageBrowserLinks';
import { useMessageFileLinkNavigation } from '@/features/cowork/components/preview/useMessageFileLinkNavigation';
import { configService } from '@/services/config';

import { useCoworkBrowserPanels } from './useCoworkBrowserPanels';
import { useSessionDisplayState } from './useSessionDisplayState';

type Options = Parameters<typeof useCoworkBrowserPanels>[0];

vi.mock('@/features/browser/BrowserPanel', () => ({
  createBrowserPanelTab: (
    url = 'about:blank',
    options: { targetId?: string; profile?: string } = {},
  ) => ({
    ...options,
    id: options.targetId ?? 'user-tab',
    targetId: options.targetId ?? 'user-tab',
    url,
    title: '',
    profile: options.profile,
  }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test.each([BrowserLinkTarget.Embedded, BrowserLinkTarget.Chrome])(
  'opens a local HTML preview in %s for the clicked conversation',
  async target => {
    vi.spyOn(configService, 'getConfig').mockReturnValue({
      ...defaultConfig,
      browserHtmlLinkTarget: target,
    });
    const preview = {
      success: true,
      url: 'http://127.0.0.1:43210/preview/report.html',
      filePath: 'C:\\project\\report.html',
      rootPath: 'C:\\project',
      previewRootUrl: 'http://127.0.0.1:43210/preview/',
    };
    const createLocalHtmlPreview = vi.fn().mockResolvedValue(preview);
    const openInChrome = vi.fn().mockResolvedValue({ success: true });
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: {
        chrome: { openUrl: openInChrome },
        browser: {
          createLocalHtmlPreview,

          onAgentEnsureTab: () => vi.fn(),
          onAgentInteractionState: () => vi.fn(),
          onAgentCloseTab: () => vi.fn(),
        },
      },
    });
    const openBrowserTab = vi.fn();
    const options: Options = {
      pendingBrowserTabsRef: { current: new Map() },
      displaySessionKey: 'clicked-session',
      currentSessionId: 'clicked-session',
      browserTabs: [],
      isDisplayPanelOpen: false,
      hasDisplayTabs: false,
      setIsWorkspaceFilesOpen: vi.fn(),
      setIsDisplayPanelOpen: vi.fn(),
      setHasBrowserPanelOpened: vi.fn(),
      setIsBrowserPanelOpen: vi.fn(),
      setBrowserTabCreationSequence: vi.fn(),
      browserTabCreationSequence: 0,
      browserPanelRefs: { current: new Map() },
      displayStates: {},
      setSessionField: vi.fn(),
      pendingBrowserAgentPanelStatesRef: { current: new Map() },
      sessions: [{ id: 'clicked-session', status: 'idle' }],
      availableAgentBrowserSessionIdsRef: { current: [] },
      handleBrowserTargetChange: vi.fn(),
      openBrowserTab,
    };
    const { rerender } = renderHook(current => useCoworkBrowserPanels(current), {
      initialProps: options,
    });
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(MessageBrowserEvent.OpenLocalHtml, {
          detail: { filePath: 'report.html', workingDirectory: 'C:\\project' },
        }),
      );
      rerender({ ...options, displaySessionKey: 'another-session' });
    });
    expect(createLocalHtmlPreview).toHaveBeenCalledWith('report.html', 'C:\\project');
    if (target === BrowserLinkTarget.Chrome) {
      expect(openInChrome).toHaveBeenCalledWith(preview.url);
      expect(openBrowserTab).not.toHaveBeenCalled();
    } else {
      expect(openInChrome).not.toHaveBeenCalled();
      expect(openBrowserTab).toHaveBeenCalledWith(
        'clicked-session',
        expect.objectContaining({ url: preview.url, sourceFilePath: preview.filePath }),
        DEFAULT_BROWSER_TAB_LIMIT,
      );
    }
  },
);

test.each([
  { mounted: true, accepted: true },
  { mounted: false, accepted: true },
  { mounted: true, accepted: false },
])('handles an agent tab with mounted=$mounted and accepted=$accepted', ({ mounted, accepted }) => {
  type Options = Parameters<typeof useCoworkBrowserPanels>[0];
  type Ensure = Parameters<Window['electron']['browser']['onAgentEnsureTab']>[0];
  let ensure!: Ensure;
  const rejectAgentTabAtCapacity = vi.fn();
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      browser: {
        rejectAgentTabAtCapacity,
        onAgentEnsureTab: (callback: Ensure) => {
          ensure = callback;
          return vi.fn();
        },
        onAgentInteractionState: () => vi.fn(),
        onAgentCloseTab: () => vi.fn(),
      },
    },
  });
  const openTab = vi.fn().mockReturnValue(accepted);
  const setSessionField = vi.fn();
  const options: Options = {
    pendingBrowserTabsRef: { current: new Map() },
    displaySessionKey: 'session',
    currentSessionId: 'session',
    browserTabs: [],
    isDisplayPanelOpen: false,
    hasDisplayTabs: false,
    setIsWorkspaceFilesOpen: vi.fn(),
    setIsDisplayPanelOpen: vi.fn(),
    setHasBrowserPanelOpened: vi.fn(),
    setIsBrowserPanelOpen: vi.fn(),
    setBrowserTabCreationSequence: vi.fn(),
    browserTabCreationSequence: 0,
    browserPanelRefs: {
      current: new Map(
        mounted
          ? [
              [
                'session',
                {
                  openTab,
                  closeTab: vi.fn(),
                  openTabContextMenu: vi.fn(),
                  promoteRecordingSession: vi.fn(),
                },
              ],
            ]
          : [],
      ),
    },
    displayStates: {},
    setSessionField,
    pendingBrowserAgentPanelStatesRef: { current: new Map() },
    sessions: [],
    availableAgentBrowserSessionIdsRef: { current: ['session'] },
    handleBrowserTargetChange: vi.fn(),
    openBrowserTab: vi.fn(),
  };
  renderHook(() => useCoworkBrowserPanels(options));
  act(() => ensure({ sessionId: 'session', targetId: 'requested', profile: 'embedded' }));
  if (mounted)
    expect(openTab).toHaveBeenCalledWith('about:blank', {
      targetId: 'requested',
      profile: 'embedded',
      customTitle: undefined,
      notifyOnCapacity: false,
      preserveSelection: false,
    });
  else expect(openTab).not.toHaveBeenCalled();
  if (mounted && !accepted) {
    expect(rejectAgentTabAtCapacity).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'session',
      targetId: 'requested',
      profile: 'embedded',
    });
    expect(setSessionField).not.toHaveBeenCalled();
    expect(options.setIsDisplayPanelOpen).not.toHaveBeenCalled();
    return;
  }
  expect(rejectAgentTabAtCapacity).not.toHaveBeenCalled();
  const update = setSessionField.mock.calls.find(call => call[1] === 'browserTabs')![2];
  expect(update([])).toEqual([expect.objectContaining({ targetId: 'requested' })]);
  expect(setSessionField).toHaveBeenCalledWith('session', 'hasBrowserPanelOpened', true);
  expect(setSessionField).toHaveBeenCalledWith('session', 'browserPanelTargetId', 'requested');
  expect(setSessionField).toHaveBeenCalledWith(
    'session',
    'preferredDisplayTabId',
    'browser:requested',
  );
  expect(setSessionField).toHaveBeenCalledWith('session', 'isDisplayPanelOpen', true);
  expect(setSessionField).toHaveBeenCalledWith('session', 'isWorkspaceFilesOpen', false);
  expect(options.setIsDisplayPanelOpen).not.toHaveBeenCalled();
  expect(options.setIsWorkspaceFilesOpen).not.toHaveBeenCalled();
  openTab.mockClear();
  act(() => ensure({ sessionId: 'other-session', targetId: 'foreign', profile: 'embedded' }));
  expect(openTab).not.toHaveBeenCalled();
});

function createOptions(overrides: Partial<Options> = {}): Options {
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      browser: {
        acknowledgeAgentInteraction: vi.fn(),
        onAgentEnsureTab: () => vi.fn(),
        onAgentInteractionState: () => vi.fn(),
        onAgentCloseTab: () => vi.fn(),
      },
    },
  });
  return {
    pendingBrowserTabsRef: { current: new Map() },
    displaySessionKey: 'session',
    currentSessionId: 'session',
    browserTabs: [],
    isDisplayPanelOpen: false,
    hasDisplayTabs: false,
    setIsWorkspaceFilesOpen: vi.fn(),
    setIsDisplayPanelOpen: vi.fn(),
    setHasBrowserPanelOpened: vi.fn(),
    setIsBrowserPanelOpen: vi.fn(),
    setBrowserTabCreationSequence: vi.fn(),
    browserTabCreationSequence: 0,
    browserPanelRefs: { current: new Map() },
    displayStates: {},
    setSessionField: vi.fn(),
    pendingBrowserAgentPanelStatesRef: { current: new Map() },
    sessions: [
      { id: 'session', status: 'idle' },
      { id: 'other-session', status: 'idle' },
    ],
    availableAgentBrowserSessionIdsRef: { current: [] },
    handleBrowserTargetChange: vi.fn(),
    openBrowserTab: vi.fn(),
    ...overrides,
  };
}

test.each([
  { sessionId: 'session', ownerSessionId: undefined, reveal: true },
  { sessionId: 'other-session', ownerSessionId: undefined, reveal: false },
  { sessionId: 'team-leader', ownerSessionId: 'session', reveal: false },
  { sessionId: 'team-member', ownerSessionId: 'session', reveal: false },
  { sessionId: 'workflow-node', ownerSessionId: 'session', reveal: false },
])(
  'only reveals a new browser page from the selected main conversation: $sessionId',
  ({ sessionId, ownerSessionId, reveal }) => {
    type Ensure = Parameters<Window['electron']['browser']['onAgentEnsureTab']>[0];
    let ensure!: Ensure;
    const options = createOptions({
      availableAgentBrowserSessionIdsRef: { current: ['session', 'other-session'] },
      hasDisplayTabs: true,
    });
    vi.spyOn(window.electron.browser, 'onAgentEnsureTab').mockImplementation(callback => {
      ensure = callback;
      return vi.fn();
    });
    const { result } = renderHook(() => {
      const display = useSessionDisplayState('session', 520);
      useCoworkBrowserPanels({
        ...options,
        ...display.setters,
        displayStates: display.states,
        browserTabs: display.state.browserTabs,
        isDisplayPanelOpen: display.state.isDisplayPanelOpen,
        setSessionField: display.setSessionField,
        openBrowserTab: display.openBrowserTab,
      });
      return display;
    });
    act(() => {
      result.current.setters.setPreferredDisplayTabId('app:agent-team:team');
      result.current.setters.setIsWorkspaceFilesOpen(true);
    });
    act(() => ensure({ sessionId, ownerSessionId, targetId: 'new-page', label: 'Main Agent', profile: 'embedded' }));
    const owner = ownerSessionId ?? sessionId;
    expect(result.current.states[owner].browserTabs).toEqual([
      expect.objectContaining({ targetId: 'new-page' }),
    ]);
    expect(result.current.state.preferredDisplayTabId).toBe(
      reveal ? 'browser:new-page' : 'app:agent-team:team',
    );
    expect(result.current.state.browserPanelTargetId).toBe(reveal ? 'new-page' : null);
    expect(result.current.state.isDisplayPanelOpen).toBe(reveal);
    expect(result.current.state.isWorkspaceFilesOpen).toBe(!reveal);

    if (!reveal) return;
    act(() => result.current.setters.setIsDisplayPanelOpen(false));
    act(() => ensure({ sessionId, targetId: 'second-page', profile: 'embedded' }));
    expect(result.current.state.browserTabs.map(tab => tab.targetId)).toEqual([
      'new-page',
      'second-page',
    ]);
    expect(result.current.state.preferredDisplayTabId).toBe('browser:second-page');
    expect(result.current.state.browserPanelTargetId).toBe('second-page');
    expect(result.current.state.isDisplayPanelOpen).toBe(true);
  },
);

test('does not reveal an old conversation page while switching, before listeners are replaced', () => {
  type Ensure = Parameters<Window['electron']['browser']['onAgentEnsureTab']>[0];
  let ensure!: Ensure;
  const openTab = vi.fn(() => true);
  const setSessionField = vi.fn();
  const options = createOptions({
    setSessionField,
    availableAgentBrowserSessionIdsRef: { current: ['session', 'other-session'] },
    browserPanelRefs: {
      current: new Map([
        [
          'session',
          {
            openTab,
            closeTab: vi.fn(),
            openTabContextMenu: vi.fn(),
            promoteRecordingSession: vi.fn(),
          },
        ],
      ]),
    },
  });
  vi.spyOn(window.electron.browser, 'onAgentEnsureTab').mockImplementation(callback => {
    ensure = callback;
    return vi.fn();
  });
  const { rerender } = renderHook(
    props => {
      useCoworkBrowserPanels(props);
      useLayoutEffect(() => {
        if (props.displaySessionKey === 'other-session') {
          ensure({ sessionId: 'session', targetId: 'late-page', profile: 'embedded' });
        }
      }, [props.displaySessionKey]);
    },
    { initialProps: options },
  );
  rerender({ ...options, displaySessionKey: 'other-session', currentSessionId: 'other-session' });
  expect(openTab).toHaveBeenCalledWith(
    'about:blank',
    expect.objectContaining({ targetId: 'late-page', preserveSelection: true }),
  );
  expect(
    setSessionField.mock.calls.some(([, field]) =>
      [
        'browserPanelTargetId',
        'preferredDisplayTabId',
        'isDisplayPanelOpen',
        'isWorkspaceFilesOpen',
      ].includes(field),
    ),
  ).toBe(false);
});

test('routes a message link to the new workspace before old passive listeners are replaced', () => {
  const { options, openTab } = createMessageLinkOptions(true, true);
  const otherOpenTab = vi.fn(() => true);
  options.browserPanelRefs.current.set('other-session', {
    openTab: otherOpenTab,
    closeTab: vi.fn(),
    openTabContextMenu: vi.fn(),
    promoteRecordingSession: vi.fn(),
  });
  const { rerender } = renderHook(props => {
    useCoworkBrowserPanels(props);
    useLayoutEffect(() => {
      if (props.displaySessionKey === 'other-session') {
        window.dispatchEvent(new CustomEvent(MessageBrowserEvent.OpenWebUrl, {
          detail: { url: 'https://current.example/' },
        }));
      }
    }, [props.displaySessionKey]);
  }, { initialProps: options });

  rerender({ ...options, displaySessionKey: 'other-session', currentSessionId: 'other-session' });

  expect(openTab).not.toHaveBeenCalled();
  expect(otherOpenTab).toHaveBeenCalledExactlyOnceWith(
    'https://current.example/', expect.objectContaining({ targetId: 'user-tab' }),
  );
  expect(options.openBrowserTab).toHaveBeenCalledWith(
    'other-session', expect.objectContaining({ url: 'https://current.example/' }), DEFAULT_BROWSER_TAB_LIMIT,
  );
});

test('routes sibling execution resources into their owner sidebar without changing their resource identity', () => {
  type Ensure = Parameters<Window['electron']['browser']['onAgentEnsureTab']>[0];
  type Close = Parameters<Window['electron']['browser']['onAgentCloseTab']>[0];
  let ensure!: Ensure;
  let close!: Close;
  const openTab = vi.fn(() => true);
  const closeTab = vi.fn();
  const setSessionField = vi.fn();
  const options = createOptions({
    availableAgentBrowserSessionIdsRef: { current: ['owner'] },
    displaySessionKey: 'owner',
    setSessionField,
    browserPanelRefs: {
      current: new Map([
        [
          'owner',
          {
            openTab,
            closeTab,
            openTabContextMenu: vi.fn(),
            promoteRecordingSession: vi.fn(),
          },
        ],
      ]),
    },
  });
  vi.spyOn(window.electron.browser, 'onAgentEnsureTab').mockImplementation(callback => {
    ensure = callback;
    return vi.fn();
  });
  vi.spyOn(window.electron.browser, 'onAgentCloseTab').mockImplementation(callback => {
    close = callback;
    return vi.fn();
  });
  renderHook(() => useCoworkBrowserPanels(options));
  act(() => {
    ensure({
      sessionId: 'child-a',
      ownerSessionId: 'owner',
      targetId: 'page-a',
      profile: 'embedded',
    });
    ensure({
      sessionId: 'child-b',
      ownerSessionId: 'owner',
      targetId: 'page-b',
      profile: 'embedded',
    });
  });
  expect(openTab).toHaveBeenNthCalledWith(
    1,
    'about:blank',
    expect.objectContaining({
      targetId: 'page-a',
      resourceSessionId: 'child-a',
      preserveSelection: true,
    }),
  );
  expect(openTab).toHaveBeenNthCalledWith(
    2,
    'about:blank',
    expect.objectContaining({
      targetId: 'page-b',
      resourceSessionId: 'child-b',
      preserveSelection: true,
    }),
  );
  const updates = setSessionField.mock.calls.filter(([, field]) => field === 'browserTabs');
  expect(updates.every(([id]) => id === 'owner')).toBe(true);
  const tabs = updates.reduce((current, [, , update]) => update(current), []);
  expect(tabs).toEqual([
    expect.objectContaining({ targetId: 'page-a', resourceSessionId: 'child-a' }),
    expect.objectContaining({ targetId: 'page-b', resourceSessionId: 'child-b' }),
  ]);
  expect(
    setSessionField.mock.calls.some(([, field]) =>
      [
        'browserPanelTargetId',
        'preferredDisplayTabId',
        'isDisplayPanelOpen',
        'isWorkspaceFilesOpen',
      ].includes(field),
    ),
  ).toBe(false);
  expect(options.handleBrowserTargetChange).not.toHaveBeenCalled();
  expect(options.setIsDisplayPanelOpen).not.toHaveBeenCalled();
  expect(options.setIsWorkspaceFilesOpen).not.toHaveBeenCalled();
  act(() => close({ sessionId: 'child-a', ownerSessionId: 'owner', targetId: 'page-a' }));
  expect(closeTab).toHaveBeenCalledExactlyOnceWith('page-a', {
    resourceSessionId: 'child-a',
    preserveFocus: true,
  });
  expect(setSessionField.mock.calls.some(([id]) => id === 'child-a' || id === 'child-b')).toBe(
    false,
  );
});

test('does not clear another resource selection when its panel is not mounted', () => {
  type Ensure = Parameters<Window['electron']['browser']['onAgentEnsureTab']>[0];
  type Close = Parameters<Window['electron']['browser']['onAgentCloseTab']>[0];
  let ensure!: Ensure;
  let close!: Close;
  const setSessionField = vi.fn();
  const options = createOptions({
    setSessionField,
    availableAgentBrowserSessionIdsRef: { current: ['owner'] },
    displaySessionKey: 'owner',
  });
  vi.spyOn(window.electron.browser, 'onAgentEnsureTab').mockImplementation(callback => {
    ensure = callback;
    return vi.fn();
  });
  vi.spyOn(window.electron.browser, 'onAgentCloseTab').mockImplementation(callback => {
    close = callback;
    return vi.fn();
  });
  renderHook(() => useCoworkBrowserPanels(options));
  act(() => ensure({ sessionId: 'child-a', ownerSessionId: 'owner', targetId: 'page-a', profile: 'embedded' }));
  setSessionField.mockClear();
  act(() => close({ sessionId: 'child-b', ownerSessionId: 'owner', targetId: 'page-a' }));
  expect(setSessionField).not.toHaveBeenCalled();
  act(() => close({ sessionId: 'child-a', ownerSessionId: 'owner', targetId: 'page-a' }));
  expect(setSessionField).toHaveBeenCalledWith(
    'owner',
    'browserPanelTargetId',
    expect.any(Function),
  );
  const remove = setSessionField.mock.calls.find(([, field]) => field === 'browserTabs')![2];
  expect(
    remove([
      { targetId: 'page-a', resourceSessionId: 'child-a' },
      { targetId: 'page-b', resourceSessionId: 'child-b' },
    ]),
  ).toEqual([{ targetId: 'page-b', resourceSessionId: 'child-b' }]);
});

test('acknowledges the first browser open before the workspace portal mounts its panel', () => {
  type Browser = Window['electron']['browser'];
  let interaction!: Parameters<Browser['onAgentInteractionState']>[0];
  let ensure!: Parameters<Browser['onAgentEnsureTab']>[0];
  const options = createOptions({ availableAgentBrowserSessionIdsRef: { current: ['session'] } });
  vi.spyOn(window.electron.browser, 'onAgentInteractionState').mockImplementation(callback => {
    interaction = callback;
    return vi.fn();
  });
  vi.spyOn(window.electron.browser, 'onAgentEnsureTab').mockImplementation(callback => {
    ensure = callback;
    return vi.fn();
  });
  const { result } = renderHook(() => {
    const display = useSessionDisplayState('session', 520);
    useCoworkBrowserPanels({
      ...options,
      ...display.setters,
      displayStates: display.states,
      browserTabs: display.state.browserTabs,
      setSessionField: display.setSessionField,
    });
    return display;
  });

  act(() => interaction({
    sessionId: 'child', ownerSessionId: 'session', targetId: BROWSER_AGENT_PANEL_TARGET_ID,
    profile: 'embedded', operationId: 'first-open', busy: true,
  }));

  expect(result.current.state.browserTabs).toEqual([]);
  expect(window.electron.browser.acknowledgeAgentInteraction).toHaveBeenCalledExactlyOnceWith({
    sessionId: 'child', targetId: BROWSER_AGENT_PANEL_TARGET_ID,
    profile: 'embedded', operationId: 'first-open',
  });

  act(() => ensure({
    sessionId: 'child', ownerSessionId: 'session', targetId: 'first-tab', profile: 'embedded',
  }));
  expect(result.current.state.browserTabs).toMatchObject([
    { targetId: 'first-tab', resourceSessionId: 'child' },
  ]);
  act(() => interaction({
    sessionId: 'child', ownerSessionId: 'session', targetId: BROWSER_AGENT_PANEL_TARGET_ID,
    profile: 'embedded', operationId: 'existing-tab', busy: true,
  }));
  expect(window.electron.browser.acknowledgeAgentInteraction).toHaveBeenCalledTimes(1);
});

test('retains the actual group selection, sidebar visibility and file tree across sibling tab creation', () => {
  type Ensure = Parameters<Window['electron']['browser']['onAgentEnsureTab']>[0];
  type Close = Parameters<Window['electron']['browser']['onAgentCloseTab']>[0];
  let ensure!: Ensure;
  let close!: Close;
  const options = createOptions({
    displaySessionKey: 'owner',
    currentSessionId: 'owner',
    availableAgentBrowserSessionIdsRef: { current: ['owner'] },
    hasDisplayTabs: true,
  });
  vi.spyOn(window.electron.browser, 'onAgentEnsureTab').mockImplementation(callback => {
    ensure = callback;
    return vi.fn();
  });
  vi.spyOn(window.electron.browser, 'onAgentCloseTab').mockImplementation(callback => {
    close = callback;
    return vi.fn();
  });
  const { result } = renderHook(() => {
    const display = useSessionDisplayState('owner', 520);
    useCoworkBrowserPanels({
      ...options,
      ...display.setters,
      displayStates: display.states,
      browserTabs: display.state.browserTabs,
      isDisplayPanelOpen: display.state.isDisplayPanelOpen,
      setSessionField: display.setSessionField,
      openBrowserTab: display.openBrowserTab,
    });
    return display;
  });
  act(() => {
    result.current.setters.setPreferredDisplayTabId('app:agent-team:team');
    result.current.setters.setIsDisplayPanelOpen(true);
    result.current.setters.setIsWorkspaceFilesOpen(true);
  });
  act(() => {
    ensure({ sessionId: 'child-b', ownerSessionId: 'owner', targetId: 'b', profile: 'embedded' });
    ensure({ sessionId: 'child-c', ownerSessionId: 'owner', targetId: 'c', profile: 'embedded' });
  });
  expect(result.current.state.browserTabs.map(tab => tab.targetId)).toEqual(['b', 'c']);
  expect(result.current.state.preferredDisplayTabId).toBe('app:agent-team:team');
  expect(result.current.state.browserPanelTargetId).toBeNull();
  expect(result.current.state.isDisplayPanelOpen).toBe(true);
  expect(result.current.state.isWorkspaceFilesOpen).toBe(true);
  act(() => {
    result.current.setters.setBrowserPanelTargetId('b');
    result.current.setters.setPreferredDisplayTabId('browser:b');
    result.current.setters.setIsDisplayPanelOpen(false);
  });
  act(() => close({ sessionId: 'child-c', ownerSessionId: 'owner', targetId: 'c' }));
  expect(result.current.state.browserPanelTargetId).toBe('b');
  expect(result.current.state.preferredDisplayTabId).toBe('browser:b');
  expect(result.current.state.isDisplayPanelOpen).toBe(false);
});

const localHtmlPreview = {
  success: true,
  url: 'http://127.0.0.1:43210/preview/report.html',
  filePath: 'C:\\project\\report.html',
  rootPath: 'C:\\project',
  previewRootUrl: 'http://127.0.0.1:43210/preview/',
};

test('opens a summary HTML output in the workspace even when ordinary HTML links use Chrome', async () => {
  vi.spyOn(configService, 'getConfig').mockReturnValue({
    ...defaultConfig,
    browserHtmlLinkTarget: BrowserLinkTarget.Chrome,
  });
  const { options, openTab, openInChrome } = createMessageLinkOptions(true, true);
  renderHook(() => useCoworkBrowserPanels(options));
  await act(async () =>
    window.dispatchEvent(
      new CustomEvent(MessageBrowserEvent.OpenLocalHtml, {
        detail: {
          filePath: 'report.html',
          displayTarget: BrowserLinkTarget.Embedded,
          currentSessionOnly: true,
        },
      }),
    ),
  );
  expect(openTab).toHaveBeenCalledWith(
    localHtmlPreview.url,
    expect.objectContaining({ sourceFilePath: localHtmlPreview.filePath }),
  );
  expect(openInChrome).not.toHaveBeenCalled();
});

test('drops a summary HTML preview completed after leaving its chat', async () => {
  const { options, createLocalHtmlPreview, openTab } = createMessageLinkOptions(true, true);
  let resolve!: (value: typeof localHtmlPreview) => void;
  createLocalHtmlPreview.mockImplementation(
    () =>
      new Promise(done => {
        resolve = done;
      }),
  );
  const hook = renderHook(useCoworkBrowserPanels, { initialProps: options });
  act(() =>
    window.dispatchEvent(
      new CustomEvent(MessageBrowserEvent.OpenLocalHtml, {
        detail: {
          filePath: 'report.html',
          displayTarget: BrowserLinkTarget.Embedded,
          currentSessionOnly: true,
        },
      }),
    ),
  );
  hook.rerender({ ...options, displaySessionKey: 'other', currentSessionId: 'other' });
  await act(async () => resolve(localHtmlPreview));
  expect(openTab).not.toHaveBeenCalled();
  expect(options.openBrowserTab).not.toHaveBeenCalled();
});

test('drops a summary HTML preview superseded by another resource in the same chat', async () => {
  const { options, createLocalHtmlPreview, openTab } = createMessageLinkOptions(true, true);
  let resolve!: (value: typeof localHtmlPreview) => void;
  let current = true;
  createLocalHtmlPreview.mockImplementation(
    () =>
      new Promise(done => {
        resolve = done;
      }),
  );
  renderHook(() => useCoworkBrowserPanels(options));
  act(() =>
    window.dispatchEvent(
      new CustomEvent(MessageBrowserEvent.OpenLocalHtml, {
        detail: {
          filePath: 'report.html',
          displayTarget: BrowserLinkTarget.Embedded,
          currentSessionOnly: true,
          isCurrent: () => current,
        },
      }),
    ),
  );
  current = false;
  await act(async () => resolve(localHtmlPreview));
  expect(openTab).not.toHaveBeenCalled();
  expect(options.openBrowserTab).not.toHaveBeenCalled();
});

test.each(['legacy-event', 'direct'])(
  'a newer %s HTML action invalidates an earlier file navigation',
  async entry => {
    vi.spyOn(configService, 'getConfig').mockReturnValue(defaultConfig);
    const { options, createLocalHtmlPreview, openTab } = createMessageLinkOptions(true, true);
    options.filePreviewRequestIdRef = { current: 0 };
    let finishOld!: (preview: typeof localHtmlPreview) => void;
    const nextPreview = { ...localHtmlPreview, url: 'http://127.0.0.1:43210/preview/next.html' };
    createLocalHtmlPreview
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finishOld = resolve;
          }),
      )
      .mockResolvedValueOnce(nextPreview);
    const { result } = renderHook(() => useCoworkBrowserPanels(options));
    let oldOpening!: Promise<void>;
    act(() => {
      oldOpening = result.current.openLocalHtml({ filePath: 'old.html' });
    });
    expect(options.filePreviewRequestIdRef.current).toBe(1);
    await act(async () => {
      if (entry === 'legacy-event') {
        window.dispatchEvent(
          new CustomEvent(MessageBrowserEvent.OpenLocalHtml, {
            detail: { filePath: 'next.html' },
          }),
        );
      } else {
        await result.current.openLocalHtml({ filePath: 'next.html' });
      }
    });
    expect(options.filePreviewRequestIdRef.current).toBe(2);
    await act(async () => {
      finishOld(localHtmlPreview);
      await oldOpening;
    });
    expect(openTab).toHaveBeenCalledExactlyOnceWith(nextPreview.url, expect.any(Object));
  },
);

test('an embedded web navigation invalidates an earlier file navigation', async () => {
  const { options, createLocalHtmlPreview, openTab } = createMessageLinkOptions(true, true);
  options.filePreviewRequestIdRef = { current: 0 };
  let finish!: (preview: typeof localHtmlPreview) => void;
  createLocalHtmlPreview.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  const { result } = renderHook(() => useCoworkBrowserPanels(options));
  let opening!: Promise<void>;
  act(() => {
    opening = result.current.openLocalHtml({ filePath: 'old.html' });
  });
  act(() =>
    window.dispatchEvent(
      new CustomEvent(MessageBrowserEvent.OpenWebUrl, {
        detail: { url: 'https://example.com/current' },
      }),
    ),
  );
  await act(async () => {
    finish(localHtmlPreview);
    await opening;
  });
  expect(options.filePreviewRequestIdRef.current).toBe(2);
  expect(openTab).toHaveBeenCalledExactlyOnceWith(
    'https://example.com/current',
    expect.any(Object),
  );
});

test.each([undefined, 'https://example.com/current'])(
  'creating a browser tab with URL %s supersedes pending message file preparation',
  async url => {
    const { options, openTab } = createMessageLinkOptions(true, true);
    const filePreviewRequestIdRef = { current: 0 };
    options.filePreviewRequestIdRef = filePreviewRequestIdRef;
    let finish!: (result: { success: true; filePath: string }) => void;
    const prepareMessageFileLink = vi.fn().mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    Object.assign(window.electron, { shell: { prepareMessageFileLink } });
    const openFilePreview = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => {
      const panels = useCoworkBrowserPanels(options);
      const openFile = useMessageFileLinkNavigation({
        workspaceSessionId: 'session',
        projectRoot: 'C:/project',
        filePreviewRequestIdRef,
        openFilePreview,
        openLocalHtml: panels.openLocalHtml,
      });
      return { ...panels, openFile };
    });
    act(() => {
      result.current.openFile({
        sourceKind: MessageFileLinkSourceKind.NativePath,
        target: 'C:/project/report.pdf',
      });
      result.current.handleCreateBrowserTab(url);
    });
    await act(async () => finish({ success: true, filePath: 'C:/project/report.pdf' }));
    expect(options.pendingBrowserTabsRef.current.get('session')).toEqual([url ? { url } : {}]);
    expect(openFilePreview).not.toHaveBeenCalled();
    expect(openTab).not.toHaveBeenCalled();
    expect(options.openBrowserTab).not.toHaveBeenCalled();
  },
);

test.each(['user', 'automatic'])(
  '%s browser tab creation treats a pending HTML preview according to navigation ownership',
  async entry => {
    const { options, createLocalHtmlPreview, openTab } = createMessageLinkOptions(true, true);
    options.filePreviewRequestIdRef = { current: 0 };
    let finish!: (preview: typeof localHtmlPreview) => void;
    createLocalHtmlPreview.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const { result, rerender } = renderHook(useCoworkBrowserPanels, { initialProps: options });
    let opening!: Promise<void>;
    act(() => {
      opening = result.current.openLocalHtml({ filePath: 'old.html' });
    });
    if (entry === 'user') {
      act(() => result.current.handleCreateBrowserTab());
    } else {
      rerender({ ...options, isDisplayPanelOpen: true });
    }
    openTab.mockClear();
    await act(async () => {
      finish(localHtmlPreview);
      await opening;
    });
    if (entry === 'user') {
      expect(openTab).not.toHaveBeenCalled();
      expect(options.openBrowserTab).not.toHaveBeenCalled();
    } else {
      expect(openTab).toHaveBeenCalledExactlyOnceWith(localHtmlPreview.url, expect.any(Object));
    }
  },
);

test('closing the final display tab prevents a late HTML result from reopening it', async () => {
  const { options, createLocalHtmlPreview, openTab } = createMessageLinkOptions(true, true);
  options.filePreviewRequestIdRef = { current: 0 };
  options.hasDisplayTabs = true;
  let finish!: (preview: typeof localHtmlPreview) => void;
  createLocalHtmlPreview.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  const { result, rerender } = renderHook(useCoworkBrowserPanels, { initialProps: options });
  let opening!: Promise<void>;
  act(() => {
    opening = result.current.openLocalHtml({ filePath: 'old.html' });
  });
  rerender({ ...options, hasDisplayTabs: false });
  await act(async () => {
    finish(localHtmlPreview);
    await opening;
  });
  expect(options.filePreviewRequestIdRef.current).toBe(2);
  expect(options.setIsDisplayPanelOpen).toHaveBeenCalledWith(false);
  expect(openTab).not.toHaveBeenCalled();
  expect(options.openBrowserTab).not.toHaveBeenCalled();
});

test('keeps a pending summary HTML preview when another session updates the tab callback', async () => {
  const { options, createLocalHtmlPreview, openTab } = createMessageLinkOptions(true, true);
  let resolve!: (value: typeof localHtmlPreview) => void;
  createLocalHtmlPreview.mockImplementation(() => new Promise(done => (resolve = done)));
  const hook = renderHook(useCoworkBrowserPanels, { initialProps: options });
  act(() =>
    window.dispatchEvent(
      new CustomEvent(MessageBrowserEvent.OpenLocalHtml, {
        detail: { filePath: 'report.html', currentSessionOnly: true },
      }),
    ),
  );
  const updatedOpenBrowserTab = vi.fn();
  hook.rerender({ ...options, openBrowserTab: updatedOpenBrowserTab });
  await act(async () => resolve(localHtmlPreview));
  expect(openTab).toHaveBeenCalledWith(localHtmlPreview.url, expect.any(Object));
  expect(updatedOpenBrowserTab).toHaveBeenCalledWith(
    'session',
    expect.objectContaining({ url: localHtmlPreview.url }),
    DEFAULT_BROWSER_TAB_LIMIT,
  );
});

test.each([BrowserLinkTarget.Embedded, BrowserLinkTarget.Chrome])(
  'drops an ordinary pending HTML preview in %s after its workspace unmounts',
  async displayTarget => {
    const { options, createLocalHtmlPreview, openTab, openInChrome } = createMessageLinkOptions(true, true);
    let resolve!: (value: typeof localHtmlPreview) => void;
    createLocalHtmlPreview.mockImplementation(() => new Promise(done => (resolve = done)));
    const hook = renderHook(useCoworkBrowserPanels, { initialProps: options });
    act(() => window.dispatchEvent(new CustomEvent(MessageBrowserEvent.OpenLocalHtml, {
      detail: { filePath: 'report.html', displayTarget },
    })));
    hook.unmount();
    await act(async () => resolve(localHtmlPreview));
    expect(openTab).not.toHaveBeenCalled();
    expect(openInChrome).not.toHaveBeenCalled();
    expect(options.openBrowserTab).not.toHaveBeenCalled();
  },
);

test('a retired workspace callback cannot invalidate a newer navigation', async () => {
  const { options, createLocalHtmlPreview } = createMessageLinkOptions(true, true);
  const requestId = { current: 7 };
  const { result, unmount } = renderHook(useCoworkBrowserPanels, {
    initialProps: { ...options, filePreviewRequestIdRef: requestId },
  });
  const retiredOpen = result.current.openLocalHtml;
  unmount();

  await retiredOpen({ filePath: 'report.html' });

  expect(requestId.current).toBe(7);
  expect(createLocalHtmlPreview).not.toHaveBeenCalled();
});

test('does not recreate a deleted source conversation from a pending HTML preview', async () => {
  const { options, createLocalHtmlPreview, openTab, openInChrome } = createMessageLinkOptions(true, true);
  let resolve!: (value: typeof localHtmlPreview) => void;
  createLocalHtmlPreview.mockImplementation(() => new Promise(done => (resolve = done)));
  const hook = renderHook(useCoworkBrowserPanels, { initialProps: options });
  act(() => window.dispatchEvent(new CustomEvent(MessageBrowserEvent.OpenLocalHtml, {
    detail: { filePath: 'report.html' },
  })));
  hook.rerender({
    ...options,
    displaySessionKey: 'other-session',
    currentSessionId: 'other-session',
    sessions: [{ id: 'other-session', status: 'idle' }],
  });
  await act(async () => resolve(localHtmlPreview));
  expect(openTab).not.toHaveBeenCalled();
  expect(openInChrome).not.toHaveBeenCalled();
  expect(options.openBrowserTab).not.toHaveBeenCalled();
});

test('drops a pending summary HTML preview after the workspace owner unmounts', async () => {
  const { options, createLocalHtmlPreview, openTab } = createMessageLinkOptions(true, true);
  let resolve!: (value: typeof localHtmlPreview) => void;
  createLocalHtmlPreview.mockImplementation(() => new Promise(done => (resolve = done)));
  const hook = renderHook(useCoworkBrowserPanels, { initialProps: options });
  act(() =>
    window.dispatchEvent(
      new CustomEvent(MessageBrowserEvent.OpenLocalHtml, {
        detail: { filePath: 'report.html', currentSessionOnly: true },
      }),
    ),
  );
  hook.unmount();
  await act(async () => resolve(localHtmlPreview));
  expect(openTab).not.toHaveBeenCalled();
  expect(options.openBrowserTab).not.toHaveBeenCalled();
});

function createMessageLinkOptions(mounted: boolean, accepted: boolean) {
  const options = createOptions();
  const openTab = vi.fn().mockReturnValue(accepted);
  if (mounted) {
    options.browserPanelRefs.current.set('session', {
      openTab,
      closeTab: vi.fn(),
      openTabContextMenu: vi.fn(),
      promoteRecordingSession: vi.fn(),
    });
  }
  const createLocalHtmlPreview = vi.fn().mockResolvedValue(localHtmlPreview);
  const openInChrome = vi.fn().mockResolvedValue({ success: true });
  Object.assign(window.electron.browser, { createLocalHtmlPreview });
  Object.assign(window.electron, { chrome: { openUrl: openInChrome } });
  return { options, openTab, createLocalHtmlPreview, openInChrome };
}

test.each([
  { mounted: true, accepted: true },
  { mounted: false, accepted: true },
  { mounted: true, accepted: false },
])(
  'opens a message web link with mounted=$mounted and accepted=$accepted',
  ({ mounted, accepted }) => {
    const { options, openTab } = createMessageLinkOptions(mounted, accepted);
    renderHook(() => useCoworkBrowserPanels(options));

    act(() => {
      window.dispatchEvent(
        new CustomEvent(MessageBrowserEvent.OpenWebUrl, {
          detail: { url: 'https://example.com/report.html?q=1#chart' },
        }),
      );
    });

    if (mounted) {
      expect(openTab).toHaveBeenCalledWith(
        'https://example.com/report.html?q=1#chart',
        expect.objectContaining({ targetId: 'user-tab' }),
      );
    } else {
      expect(openTab).not.toHaveBeenCalled();
    }
    if (mounted && !accepted) {
      expect(options.openBrowserTab).not.toHaveBeenCalled();
    } else {
      expect(options.openBrowserTab).toHaveBeenCalledWith(
        'session',
        expect.objectContaining({
          targetId: 'user-tab',
          url: 'https://example.com/report.html?q=1#chart',
        }),
        DEFAULT_BROWSER_TAB_LIMIT,
      );
    }
  },
);

test('reopens the sidebar for a message link already published by the mounted browser', () => {
  vi.spyOn(configService, 'getConfig').mockReturnValue({ ...defaultConfig, browserTabLimit: 2 });
  const { options, openTab } = createMessageLinkOptions(true, true);
  const { result } = renderHook(() => {
    const display = useSessionDisplayState('session', 520);
    useCoworkBrowserPanels({
      ...options,
      ...display.setters,
      browserTabs: display.state.browserTabs,
      displayStates: display.states,
      isDisplayPanelOpen: display.state.isDisplayPanelOpen,
      hasDisplayTabs: display.state.browserTabs.length > 0,
      setSessionField: display.setSessionField,
      openBrowserTab: display.openBrowserTab,
    });
    return display;
  });
  const firstTab = { id: 'first', targetId: 'first', title: 'First', url: 'https://example.com/' };
  act(() => result.current.openBrowserTab('session', firstTab, 2));
  act(() => result.current.setters.setIsDisplayPanelOpen(false));
  expect(result.current.state.isDisplayPanelOpen).toBe(false);

  openTab.mockImplementation((url: string, { targetId }: { targetId: string }) => {
    const { setBrowserTabs, setBrowserPanelTargetId, setPreferredDisplayTabId } = result.current.setters;
    setBrowserTabs(tabs => [...tabs, { id: targetId, targetId, url, title: 'Mounted page' }]);
    setBrowserPanelTargetId(targetId);
    setPreferredDisplayTabId(`browser:${targetId}`);
    return true;
  });
  act(() => {
    window.dispatchEvent(new CustomEvent(MessageBrowserEvent.OpenWebUrl, {
      detail: { url: 'https://example.com/report' },
    }));
  });

  expect(result.current.state.isDisplayPanelOpen).toBe(true);
  expect(result.current.state.isBrowserPanelOpen).toBe(true);
  expect(result.current.state.preferredDisplayTabId).toBe('browser:user-tab');
  expect(result.current.state.browserTabs).toEqual([
    firstTab,
    { id: 'user-tab', targetId: 'user-tab', url: 'https://example.com/report', title: 'Mounted page' },
  ]);
});

test.each([
  { mounted: true, accepted: true },
  { mounted: false, accepted: true },
  { mounted: true, accepted: false },
])(
  'opens an HTML link in its original session with mounted=$mounted and accepted=$accepted',
  async ({ mounted, accepted }) => {
    vi.spyOn(configService, 'getConfig').mockReturnValue({
      ...defaultConfig,
      browserHtmlLinkTarget: BrowserLinkTarget.Embedded,
    });
    const { options, openTab, createLocalHtmlPreview, openInChrome } = createMessageLinkOptions(
      mounted,
      accepted,
    );
    let finishPreview!: (value: typeof localHtmlPreview) => void;
    createLocalHtmlPreview.mockReturnValue(
      new Promise(resolve => {
        finishPreview = resolve;
      }),
    );
    const otherOpenTab = vi.fn().mockReturnValue(true);
    options.browserPanelRefs.current.set('other-session', {
      openTab: otherOpenTab,
      closeTab: vi.fn(),
      openTabContextMenu: vi.fn(),
      promoteRecordingSession: vi.fn(),
    });
    const { rerender } = renderHook(useCoworkBrowserPanels, { initialProps: options });

    act(() => {
      window.dispatchEvent(
        new CustomEvent(MessageBrowserEvent.OpenLocalHtml, {
          detail: { filePath: 'report.html', workingDirectory: 'C:\\project' },
        }),
      );
    });
    rerender({ ...options, displaySessionKey: 'other-session', currentSessionId: 'other-session' });
    await act(async () => finishPreview(localHtmlPreview));

    expect(createLocalHtmlPreview).toHaveBeenCalledWith('report.html', 'C:\\project');
    expect(otherOpenTab).not.toHaveBeenCalled();
    expect(openInChrome).not.toHaveBeenCalled();
    const source = {
      targetId: 'user-tab',
      sourceFilePath: localHtmlPreview.filePath,
      sourcePreviewUrl: localHtmlPreview.url,
      sourceRootPath: localHtmlPreview.rootPath,
      sourcePreviewRootUrl: localHtmlPreview.previewRootUrl,
    };
    if (mounted) {
      expect(openTab).toHaveBeenCalledWith(localHtmlPreview.url, source);
    } else {
      expect(openTab).not.toHaveBeenCalled();
    }
    if (mounted && !accepted) {
      expect(options.openBrowserTab).not.toHaveBeenCalled();
    } else {
      expect(options.openBrowserTab).toHaveBeenCalledWith(
        'session',
        expect.objectContaining({ ...source, url: localHtmlPreview.url }),
        DEFAULT_BROWSER_TAB_LIMIT,
      );
    }
  },
);

test.each(
  [BrowserLinkTarget.Embedded, BrowserLinkTarget.Chrome].flatMap(target =>
    ['#chart', '?view=compact&next=//example.com#chart'].map(navigationSuffix => ({
      target,
      navigationSuffix,
    })),
  ),
)(
  'preserves HTML navigation $navigationSuffix in $target',
  async ({ target, navigationSuffix }) => {
    vi.spyOn(configService, 'getConfig').mockReturnValue({
      ...defaultConfig,
      browserHtmlLinkTarget: target,
    });
    const { options, openTab, openInChrome } = createMessageLinkOptions(true, true);
    renderHook(() => useCoworkBrowserPanels(options));

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(MessageBrowserEvent.OpenLocalHtml, {
          detail: {
            filePath: 'report.html',
            navigationSuffix,
          },
        }),
      );
    });

    const url = `${localHtmlPreview.url}${navigationSuffix}`;
    if (target === BrowserLinkTarget.Chrome) {
      expect(openInChrome).toHaveBeenCalledWith(url);
      expect(openTab).not.toHaveBeenCalled();
      expect(options.openBrowserTab).not.toHaveBeenCalled();
    } else {
      expect(openInChrome).not.toHaveBeenCalled();
      expect(openTab).toHaveBeenCalledWith(url, expect.objectContaining({ sourcePreviewUrl: url }));
      expect(options.openBrowserTab).toHaveBeenCalledWith(
        'session',
        expect.objectContaining({ url, sourcePreviewUrl: url }),
        DEFAULT_BROWSER_TAB_LIMIT,
      );
    }
  },
);

test.each(['https://example.com', '//example.com', '?value=bad\n', '#bad\u0000', 1])(
  'rejects invalid HTML navigation suffix %s',
  async navigationSuffix => {
    const { options, openTab, createLocalHtmlPreview, openInChrome } = createMessageLinkOptions(
      true,
      true,
    );
    renderHook(() => useCoworkBrowserPanels(options));
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(MessageBrowserEvent.OpenLocalHtml, {
          detail: { filePath: 'report.html', navigationSuffix },
        }),
      );
    });
    expect(createLocalHtmlPreview).not.toHaveBeenCalled();
    expect(openInChrome).not.toHaveBeenCalled();
    expect(openTab).not.toHaveBeenCalled();
    expect(options.openBrowserTab).not.toHaveBeenCalled();
  },
);

test('a direct HTML message action opens only in its receiving workspace', async () => {
  vi.spyOn(configService, 'getConfig').mockReturnValue(defaultConfig);
  const owner = createOptions();
  const other = createOptions({ displaySessionKey: 'another-workspace' });
  const createLocalHtmlPreview = vi.fn().mockResolvedValue({
    success: true,
    url: 'file:///C:/project/Quarterly%20%23100%25.html',
    filePath: 'C:/project/Quarterly #100%.html',
    rootPath: 'C:/project',
    previewRootUrl: 'file:///C:/project/',
  });
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      browser: {
        createLocalHtmlPreview,
        onAgentEnsureTab: () => vi.fn(),
        onAgentInteractionState: () => vi.fn(),
        onAgentCloseTab: () => vi.fn(),
      },
    },
  });
  const { result } = renderHook(() => useCoworkBrowserPanels(owner));
  renderHook(() => useCoworkBrowserPanels(other));
  await act(async () =>
    result.current.openLocalHtml({
      filePath: 'C:/project/Quarterly #100%.html',
      navigationSuffix: '#chart',
      isCurrent: () => true,
    }),
  );
  expect(createLocalHtmlPreview).toHaveBeenCalledExactlyOnceWith(
    'C:/project/Quarterly #100%.html',
    undefined,
  );
  expect(owner.openBrowserTab).toHaveBeenCalledWith(
    owner.displaySessionKey,
    expect.objectContaining({ url: 'file:///C:/project/Quarterly%20%23100%25.html#chart' }),
    DEFAULT_BROWSER_TAB_LIMIT,
  );
  expect(other.openBrowserTab).not.toHaveBeenCalled();
});

test('reopens the sidebar at tab capacity without creating another tab', () => {
  const options = createOptions({
    filePreviewRequestIdRef: { current: 7 },
    browserTabs: Array.from({ length: DEFAULT_BROWSER_TAB_LIMIT }, (_, index) => ({
      id: String(index),
      targetId: String(index),
      url: 'about:blank',
      title: '',
      profile: 'embedded',
    })),
    hasDisplayTabs: true,
  });
  const { result } = renderHook(() => useCoworkBrowserPanels(options));
  act(() => result.current.handleCreateBrowserTab());
  expect(options.setIsDisplayPanelOpen).toHaveBeenCalledWith(true);
  expect(options.pendingBrowserTabsRef.current.size).toBe(0);
  expect(options.setBrowserTabCreationSequence).not.toHaveBeenCalled();
  expect(options.filePreviewRequestIdRef?.current).toBe(7);
});

test('closes the sidebar when its last tab disappears without creating a replacement', () => {
  const options = createOptions({ isDisplayPanelOpen: true, hasDisplayTabs: true });
  const { rerender } = renderHook(props => useCoworkBrowserPanels(props), {
    initialProps: options,
  });
  rerender({ ...options, hasDisplayTabs: false });
  expect(options.setIsDisplayPanelOpen).toHaveBeenCalledWith(false);
  expect(options.pendingBrowserTabsRef.current.size).toBe(0);
  expect(options.setBrowserTabCreationSequence).not.toHaveBeenCalled();
});

test('does not treat switching to an empty session as closing the last tab', () => {
  const options = createOptions({ isDisplayPanelOpen: true, hasDisplayTabs: true });
  const { rerender } = renderHook(props => useCoworkBrowserPanels(props), {
    initialProps: options,
  });
  rerender({
    ...options,
    displaySessionKey: 'other',
    currentSessionId: 'other',
    hasDisplayTabs: false,
  });
  expect(options.setIsDisplayPanelOpen).not.toHaveBeenCalledWith(false);
  expect(options.pendingBrowserTabsRef.current.get('other')).toEqual([{}]);
});

test.each(['session', null])(
  'creates one initial new-tab page when opening an empty %s sidebar',
  sessionId => {
    const options = createOptions({
      currentSessionId: sessionId,
      displaySessionKey: sessionId ?? '__home__',
    });
    const { rerender } = renderHook(useCoworkBrowserPanels, { initialProps: options });
    expect(options.pendingBrowserTabsRef.current.size).toBe(0);

    rerender({ ...options, isDisplayPanelOpen: true });

    expect(options.pendingBrowserTabsRef.current.get(options.displaySessionKey)).toEqual([{}]);
    expect(options.setIsDisplayPanelOpen).toHaveBeenCalledWith(true);
    expect(options.setIsBrowserPanelOpen).toHaveBeenCalledWith(true);
    expect(options.setHasBrowserPanelOpened).toHaveBeenCalledWith(true);
    rerender({ ...options, isDisplayPanelOpen: true, displayStates: {} });
    expect(options.pendingBrowserTabsRef.current.get(options.displaySessionKey)).toEqual([{}]);
    expect(options.setBrowserTabCreationSequence).toHaveBeenCalledTimes(1);
  },
);

test('allows reopening the sidebar after its last tool is closed', () => {
  const options = createOptions({ isDisplayPanelOpen: true, hasDisplayTabs: true });
  const { rerender } = renderHook(useCoworkBrowserPanels, { initialProps: options });
  expect(options.pendingBrowserTabsRef.current.size).toBe(0);

  rerender({ ...options, hasDisplayTabs: false });
  expect(options.setIsDisplayPanelOpen).toHaveBeenCalledWith(false);
  expect(options.pendingBrowserTabsRef.current.size).toBe(0);
  rerender({ ...options, hasDisplayTabs: false, isDisplayPanelOpen: false });
  rerender({ ...options, hasDisplayTabs: false, isDisplayPanelOpen: true });

  expect(options.pendingBrowserTabsRef.current.get('session')).toEqual([{}]);
});

test('reopens retained browser tabs without creating an extra page', () => {
  const options = createOptions({
    isDisplayPanelOpen: true,
    browserTabs: [
      { id: 'retained', targetId: 'retained', title: 'Page', url: 'https://example.com' },
    ],
  });
  renderHook(() => useCoworkBrowserPanels(options));

  expect(options.pendingBrowserTabsRef.current.size).toBe(0);
  expect(options.setIsBrowserPanelOpen).toHaveBeenCalledWith(true);
  expect(options.handleBrowserTargetChange).toHaveBeenCalledWith('retained');
});

test('queues another blank page on each creation and includes pending tabs in the capacity limit', () => {
  vi.spyOn(configService, 'getConfig').mockReturnValue({ ...defaultConfig, browserTabLimit: 12 });
  const options = createOptions({
    isDisplayPanelOpen: true,
    hasDisplayTabs: true,
    browserTabs: Array.from({ length: 10 }, (_, index) => ({
      id: `tab-${index}`,
      targetId: `tab-${index}`,
      title: '',
      url: 'about:blank',
    })),
  });
  const { result } = renderHook(() => useCoworkBrowserPanels(options));
  const dispatch = vi.spyOn(window, 'dispatchEvent');

  act(() => {
    result.current.handleCreateBrowserTab();
    result.current.handleCreateBrowserTab();
    result.current.handleCreateBrowserTab();
  });

  expect(options.pendingBrowserTabsRef.current.get('session')).toEqual([{}, {}]);
  expect(options.setBrowserTabCreationSequence).toHaveBeenCalledTimes(2);
  expect(dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      type: BROWSER_TAB_CAPACITY_EVENT,
      detail: { sessionKey: 'session' },
    }),
  );
});

test('explains capacity for message links and local HTML without creating a phantom page', async () => {
  vi.spyOn(configService, 'getConfig').mockReturnValue({ ...defaultConfig, browserTabLimit: 1 });
  const options = createOptions({
    hasDisplayTabs: true,
    browserTabs: [{ id: 'one', targetId: 'one', title: 'Page', url: 'https://example.com' }],
  });
  window.electron.browser.createLocalHtmlPreview = vi.fn().mockResolvedValue({
    success: true,
    url: 'file:///C:/project/report.html',
    filePath: 'C:/project/report.html',
  });
  const { result } = renderHook(() => useCoworkBrowserPanels(options));
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  act(() =>
    window.dispatchEvent(
      new CustomEvent(MessageBrowserEvent.OpenWebUrl, { detail: { url: 'https://new.example' } }),
    ),
  );
  await act(async () => result.current.openLocalHtml({ filePath: 'C:/project/report.html' }));
  expect(
    dispatch.mock.calls.filter(([event]) => event.type === BROWSER_TAB_CAPACITY_EVENT),
  ).toHaveLength(2);
  expect(options.openBrowserTab).not.toHaveBeenCalled();
  expect(options.pendingBrowserTabsRef.current.size).toBe(0);
});

test('waits for a temporary conversation to become available before creating its first tab', () => {
  const options = createOptions({ currentSessionId: 'temp-1', isDisplayPanelOpen: true });
  const { rerender } = renderHook(useCoworkBrowserPanels, { initialProps: options });
  expect(options.pendingBrowserTabsRef.current.size).toBe(0);

  rerender({ ...options, currentSessionId: 'session' });

  expect(options.pendingBrowserTabsRef.current.get('session')).toEqual([{}]);
});

test('a late capacity rejection preserves the active conversation and its retained pages', async () => {
  vi.spyOn(configService, 'getConfig').mockReturnValue({ ...defaultConfig, browserTabLimit: 1 });
  const options = createOptions({
    hasDisplayTabs: true,
    sessions: [{ id: 'session-a', status: 'idle' }, { id: 'session-b', status: 'idle' }],
  });
  let finishPreview!: (value: typeof localHtmlPreview) => void;
  window.electron.browser.createLocalHtmlPreview = vi.fn().mockReturnValue(
    new Promise(resolve => {
      finishPreview = resolve;
    }),
  );
  const { result, rerender } = renderHook(
    ({ sessionId }) => {
      const display = useSessionDisplayState(sessionId, 520, 1);
      const panels = useCoworkBrowserPanels({
        ...options,
        ...display.setters,
        displaySessionKey: display.sessionKey,
        currentSessionId: sessionId,
        browserTabs: display.state.browserTabs,
        displayStates: display.states,
        isDisplayPanelOpen: display.state.isDisplayPanelOpen,
        setSessionField: display.setSessionField,
        openBrowserTab: display.openBrowserTab,
      });
      return { display, panels };
    },
    { initialProps: { sessionId: 'session-a' } },
  );
  const browserTab = (id: string) => ({ id, targetId: id, title: id, url: 'https://example.com' });
  act(() => result.current.display.setters.setBrowserTabs([browserTab('browser-a')]));
  let opening!: Promise<void>;
  act(() => {
    opening = result.current.panels.openLocalHtml({ filePath: 'report.html' });
  });

  rerender({ sessionId: 'session-b' });
  act(() => {
    result.current.display.setters.setBrowserTabs([browserTab('browser-b')]);
    result.current.display.setters.setTerminalTabs([
      { id: 'terminal:b', cwd: 'C:/project', label: 'Terminal' },
    ]);
  });
  expect(result.current.display.state.browserTabs).toHaveLength(1);
  await act(async () => {
    finishPreview(localHtmlPreview);
    await opening;
  });

  expect(result.current.display.state.browserTabs.map(tab => tab.targetId)).toEqual(['browser-b']);
  expect(result.current.display.state.terminalTabs).toHaveLength(1);
  expect(result.current.display.states['session-a'].isDisplayPanelOpen).toBe(false);
});

test('reports a same-batch message rejection before the panel mounts and releases capacity after closing', () => {
  vi.spyOn(configService, 'getConfig').mockReturnValue({ ...defaultConfig, browserTabLimit: 1 });
  const options = createOptions();
  const { result } = renderHook(() => {
    const display = useSessionDisplayState('session', 520);
    useCoworkBrowserPanels({
      ...options,
      ...display.setters,
      browserTabs: display.state.browserTabs,
      displayStates: display.states,
      isDisplayPanelOpen: display.state.isDisplayPanelOpen,
      hasDisplayTabs: display.state.browserTabs.length > 0,
      setSessionField: display.setSessionField,
      openBrowserTab: display.openBrowserTab,
    });
    return display;
  });
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  const open = (url: string) =>
    window.dispatchEvent(new CustomEvent(MessageBrowserEvent.OpenWebUrl, { detail: { url } }));
  act(() => {
    open('https://first.example/');
    open('https://second.example/');
  });
  expect(result.current.state.browserTabs.map(tab => tab.url)).toEqual(['https://first.example/']);
  expect(
    dispatch.mock.calls.filter(([event]) => event.type === BROWSER_TAB_CAPACITY_EVENT),
  ).toHaveLength(1);
  act(() => result.current.setters.setBrowserTabs([]));
  act(() => {
    open('https://third.example/');
  });
  expect(result.current.state.browserTabs.map(tab => tab.url)).toEqual(['https://third.example/']);
  expect(
    dispatch.mock.calls.filter(([event]) => event.type === BROWSER_TAB_CAPACITY_EVENT),
  ).toHaveLength(1);
});

test('drains the initial page once when its browser panel becomes ready', () => {
  const options = createOptions({ isDisplayPanelOpen: true });
  const { rerender } = renderHook(useCoworkBrowserPanels, { initialProps: options });
  const openTab = vi.fn().mockReturnValue(true);
  options.browserPanelRefs.current.set('session', {
    openTab,
    closeTab: vi.fn(),
    openTabContextMenu: vi.fn(),
    promoteRecordingSession: vi.fn(),
  });

  rerender({ ...options, hasDisplayTabs: true, browserTabCreationSequence: 1 });
  rerender({ ...options, hasDisplayTabs: true, browserTabCreationSequence: 2 });

  expect(openTab).toHaveBeenCalledTimes(1);
  expect(openTab).toHaveBeenCalledWith(undefined, expect.any(Object));
  expect(options.pendingBrowserTabsRef.current.size).toBe(0);
});

test('creates one initial page when StrictMode replays effects after the queue has drained', () => {
  const options = createOptions({ isDisplayPanelOpen: true });
  const openTab = vi.fn().mockReturnValue(true);
  options.browserPanelRefs.current.set('session', {
    openTab,
    closeTab: vi.fn(),
    openTabContextMenu: vi.fn(),
    promoteRecordingSession: vi.fn(),
  });
  const { rerender } = renderHook(useCoworkBrowserPanels, {
    initialProps: options,
    wrapper: ({ children }) => createElement(StrictMode, null, children),
  });

  expect(openTab).toHaveBeenCalledTimes(1);
  expect(options.setBrowserTabCreationSequence).toHaveBeenCalledTimes(1);
  expect(options.pendingBrowserTabsRef.current.size).toBe(0);

  rerender({ ...options, hasDisplayTabs: true });
  rerender({ ...options, hasDisplayTabs: false, browserTabCreationSequence: 1 });

  expect(openTab).toHaveBeenCalledTimes(1);
  expect(options.setIsDisplayPanelOpen).toHaveBeenCalledWith(false);
});
