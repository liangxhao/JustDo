// @vitest-environment jsdom

import { CoworkSessionExportStage } from '@shared/cowork/sessionExport';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { appBrowserRegistry } from '@/features/plugins/app/runtime';
import { translations } from '@/services/i18n/translations';

import ApplicationSessionSearch from './ApplicationSessionSearch';
import Sidebar from './Sidebar';
import { SidebarView } from './sidebarNavigation';

const state = vi.hoisted(() => ({
  cowork: { sessionListStatus: 'ready', sessionRuntimeActivity: {} as Record<string, boolean> },
  scheduledTask: { unreadResultCount: 0 },
}));
const config = vi.hoisted(() => ({ developerMode: false, controlUiEnabled: false }));
const exportSession = vi.hoisted(() => vi.fn());
const exportSource = vi.hoisted(() => ({ id: 'target-chat', title: 'Target chat', status: 'idle' }));
const assistantSession = vi.hoisted(() => ({
  id: 'assistant-chat', title: 'Assistant chat', status: 'idle', agentId: 'reviewer',
}));
const teamPeer = vi.hoisted(() => ({
  ...assistantSession, id: 'team-peer', title: 'Team peer', hiddenFromSessionList: true,
}));
const chromeSession = vi.hoisted(() => ({
  ...assistantSession, id: 'chrome-chat', title: 'Chrome chat', source: 'chrome-extension',
}));
const clientSessions = vi.hoisted(() => [
  ['cli', 'CLI chat'],
  ['multica', 'Historical App-Server chat'],
].map(([origin, title]) => ({
  ...assistantSession,
  id: origin,
  title,
  external: { origin, readOnly: true, status: 'completed', sessionKey: `agent:main:${origin}` },
})));

vi.mock('react-redux', () => ({
  useSelector: (selector: (value: typeof state) => unknown) => selector(state),
}));
vi.mock('@/store', () => ({ store: { getState: () => state } }));
vi.mock('@/features/cowork/coworkSelectors', () => ({
  selectCoworkSessions: () => [exportSource],
  selectSessionDirectory: () => [exportSource, assistantSession, teamPeer, chromeSession, ...clientSessions],
  selectGroups: () => [],
  selectCurrentSessionId: () => 'existing-chat',
  selectIsOpenClawEngine: () => true,
}));
vi.mock('@/features/cowork/coworkService', () => ({ coworkService: {} }));
vi.mock('@/features/cowork/components/sessions/CoworkSessionList', () => ({
  default: ({ directory, onExportSession }: {
    directory: Array<{ id: string; title: string }>;
    onExportSession: (sessionId: string) => void;
  }) => (
    <>
      {directory.map(session => <span key={session.id}>{session.title}</span>)}
      <button type="button" onClick={() => onExportSession(exportSource.id)}>Export target</button>
    </>
  ),
}));
vi.mock('@/services/config', () => ({
  configService: { getConfig: () => config },
}));
vi.mock('@/services/i18n', () => ({
  i18nService: { t: (key: string) => translations.zh[key] ?? key, getLanguage: () => 'zh' },
}));

beforeEach(() => {
  config.developerMode = false;
  config.controlUiEnabled = false;
  state.cowork.sessionRuntimeActivity = {};
  exportSource.status = 'idle';
  exportSession.mockReset();
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: { platform: 'win32', cowork: { exportSession } },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const createProps = () => ({
  onShowSettings: vi.fn(),
  activeView: SidebarView.Home,
  onShowCowork: vi.fn(),
  onShowExternalSessions: vi.fn(),
  onShowScheduledTasks: vi.fn(),
  onShowWorkboard: vi.fn(),
  showWorkboard: true,
  onShowMemory: vi.fn(),
  onShowPlugins: vi.fn(),
  onNewChat: vi.fn(),
  onBeforeCoworkNavigation: vi.fn(async () => true),
  onSearch: vi.fn(),
  searchOpen: false,
  isCollapsed: false,
  onToggleCollapse: vi.fn(),
});

describe('Sidebar', () => {
  it('shows independent conversations and hides collaboration peers without a plugin presentation', () => {
    render(<Sidebar {...createProps()} />);

    expect(screen.getByText('Target chat')).toBeTruthy();
    expect(screen.getByText('Assistant chat')).toBeTruthy();
    expect(screen.queryByText('Team peer')).toBeNull();
  });

  it('switches between desktop and unpinned external conversations through More', () => {
    const props = createProps();
    const Shell = () => {
      const [activeView, setActiveView] = useState<SidebarView>(SidebarView.Home);
      const [isCollapsed, setIsCollapsed] = useState(true);
      return (
        <Sidebar
          {...props}
          activeView={activeView}
          isCollapsed={isCollapsed}
          onShowCowork={() => setActiveView(SidebarView.Home)}
          onShowExternalSessions={() => setActiveView(SidebarView.ExternalSessions)}
          onToggleCollapse={() => setIsCollapsed(value => !value)}
        />
      );
    };
    render(<Shell />);

    const more = screen.getByRole('button', { name: translations.zh.sidebarMore });
    const openExternalSessions = () => {
      fireEvent.click(more);
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '外部会话' }));
    };
    openExternalSessions();
    const externalList = within(screen.getByRole('complementary', { name: '外部会话' }));
    expect(more.getAttribute('aria-current')).toBe('page');
    expect(externalList.getByText('Chrome chat')).toBeTruthy();
    expect(externalList.getByText('CLI chat')).toBeTruthy();
    expect(externalList.getByText('Historical App-Server chat')).toBeTruthy();
    expect(externalList.queryByText('Target chat')).toBeNull();
    const externalSearch = externalList.getByRole('button', { name: translations.zh.searchDialogTitle });
    fireEvent.click(externalSearch);
    const scrollContainer = externalList.getByText('Chrome chat').parentElement!;
    fireEvent.scroll(scrollContainer, { target: { scrollTop: 80 } });

    fireEvent.click(screen.getByRole('button', { name: '主页' }));
    const homeList = within(screen.getByRole('complementary', { name: '主页' }));
    expect(homeList.getByText('Target chat')).toBeTruthy();
    expect(homeList.queryByText('Chrome chat')).toBeNull();
    expect(homeList.queryByText('CLI chat')).toBeNull();
    expect(homeList.queryByText('Historical App-Server chat')).toBeNull();
    const homeSearch = homeList.getByRole('button', { name: translations.zh.searchDialogTitle });
    expect(homeSearch.className).toBe(externalSearch.className);
    fireEvent.click(homeSearch);
    expect(props.onSearch).toHaveBeenCalledTimes(2);
    expect(scrollContainer.scrollTop).toBe(0);
    openExternalSessions();
    expect(scrollContainer.scrollTop).toBe(80);
  });

  it('searches titles and native messages within the selected list scope', async () => {
    const summaries = [exportSource, assistantSession, teamPeer, chromeSession, ...clientSessions]
      .map(session => ({ ...session, pinned: false, createdAt: 1, updatedAt: 1 }));
    const searchSessionMessages = vi.fn().mockResolvedValue({ success: true, matches: [] });
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { cowork: {
        listSessionSearchSummaries: async () => ({ success: true, sessions: summaries }),
        searchSessionMessages,
      } },
    });
    const props = { onClose: vi.fn(), onSelectSession: vi.fn(), suspended: false };
    const { rerender } = render(<ApplicationSessionSearch {...props} externalOnly />);

    await screen.findByText('Chrome chat');
    expect(screen.queryByText('Target chat')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'chat' } });
    await waitFor(() => expect(searchSessionMessages).toHaveBeenLastCalledWith('chat', {
      sessionIds: ['chrome-chat', 'cli', 'multica'],
    }));

    rerender(<ApplicationSessionSearch {...props} externalOnly={false} />);
    await waitFor(() => expect(searchSessionMessages).toHaveBeenLastCalledWith('chat', {
      sessionIds: ['assistant-chat', 'target-chat'],
    }));
    expect(screen.queryByText('Chrome chat')).toBeNull();
  });

  it('exports the selected row without opening its conversation and passes the raw data choice', async () => {
    exportSession.mockResolvedValue({ success: true, canceled: false });
    const props = { ...createProps(), readSessionExportBranding: vi.fn() };
    render(<Sidebar {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'Export target' }));
    const options = within(screen.getByRole('dialog', { name: translations.zh.sessionExportMain }));
    expect(options.getByText('Target chat')).toBeTruthy();
    expect((options.getByRole('radio', { name: translations.zh.coworkExportOpenAiFormat }) as HTMLInputElement).checked).toBe(true);
    const includeRaw = options.getByRole('checkbox', { name: translations.zh.coworkExportIncludeRaw });
    expect((includeRaw as HTMLInputElement).checked).toBe(true);
    fireEvent.click(includeRaw);
    fireEvent.click(options.getByRole('button', { name: translations.zh.coworkExportSave }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(exportSession).toHaveBeenCalledExactlyOnceWith(
      { sessionId: exportSource.id, includeRawData: false }, expect.any(Function),
    );
    expect(props.readSessionExportBranding).not.toHaveBeenCalled();
    expect(props.onShowCowork).not.toHaveBeenCalled();
    expect(props.onBeforeCoworkNavigation).not.toHaveBeenCalled();
  });

  it('selects HTML from the same dialog and keeps the choice if the save is canceled', async () => {
    exportSession
      .mockResolvedValueOnce({ success: true, canceled: true })
      .mockResolvedValueOnce({ success: true, canceled: false });
    const mcpAppBranding = {
      sessionKey: 'agent:main:target-chat', nativeSessionId: 'physical',
      servers: [{ serverName: 'planner', icons: [{ src: 'data:image/png;base64,aWNvbg==' }], entrypoints: [] }],
    };
    const props = { ...createProps(), readSessionExportBranding: vi.fn(() => mcpAppBranding) };
    render(<Sidebar {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'Export target' }));
    const dialog = screen.getByRole('dialog', { name: translations.zh.sessionExportMain });
    const options = within(dialog);
    await waitFor(() => expect(document.activeElement).toBe(options.getByRole('radio', {
      name: translations.zh.coworkExportOpenAiFormat,
    })));
    const html = options.getByRole('radio', { name: translations.zh.coworkExportHtmlFormat }) as HTMLInputElement;
    fireEvent.click(html);

    expect(html.checked).toBe(true);
    expect(options.queryByRole('checkbox', { name: translations.zh.coworkExportIncludeRaw })).toBeNull();
    const save = options.getByRole('button', { name: translations.zh.coworkExportSaveHtml });
    save.focus();
    fireEvent.click(save);

    await waitFor(() => expect(document.activeElement).toBe(save));
    expect(html.checked).toBe(true);
    expect(exportSession).toHaveBeenCalledExactlyOnceWith(
      { sessionId: exportSource.id, format: 'html', mcpAppBranding }, expect.any(Function),
    );
    expect(props.readSessionExportBranding).toHaveBeenCalledExactlyOnceWith(exportSource.id);
    fireEvent.keyDown(save, { key: 'Tab' });
    expect(document.activeElement).toBe(options.getByRole('button', { name: translations.zh.close }));
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(save);
    dialog.focus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(save);
    fireEvent.click(save);

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(exportSession).toHaveBeenCalledTimes(2);
    expect(props.onShowCowork).not.toHaveBeenCalled();
    expect(props.onBeforeCoworkNavigation).not.toHaveBeenCalled();
  });

  it('exports a confirmed idle session and shows actual progress from the export request', async () => {
    exportSource.status = 'running';
    state.cowork.sessionRuntimeActivity[exportSource.id] = false;
    let finishExport!: (result: { success: true; canceled: boolean }) => void;
    exportSession.mockImplementation(() => new Promise(resolve => { finishExport = resolve; }));
    render(<Sidebar {...createProps()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Export target' }));
    const dialog = within(screen.getByRole('dialog', { name: translations.zh.sessionExportMain }));
    fireEvent.click(dialog.getByRole('radio', { name: translations.zh.coworkExportHtmlFormat }));
    fireEvent.click(dialog.getByRole('button', { name: translations.zh.coworkExportSaveHtml }));

    expect(dialog.getByRole('status').textContent).toBe(translations.zh.coworkExportChoosingLocation);
    const onProgress = exportSession.mock.calls[0][1];
    act(() => onProgress({ stage: CoworkSessionExportStage.ReadingHistory }));
    let bar = dialog.getByRole('progressbar', { name: translations.zh.coworkExportReadingHistory });
    expect(bar.hasAttribute('value')).toBe(false);
    act(() => onProgress({ stage: CoworkSessionExportStage.ReadingHistory, completed: 120, total: 360 }));
    expect(bar.getAttribute('value')).toBe('120');
    expect(bar.getAttribute('max')).toBe('360');

    act(() => onProgress({ stage: CoworkSessionExportStage.WritingFile }));
    bar = dialog.getByRole('progressbar', { name: translations.zh.coworkExportWritingFile });
    expect(bar.hasAttribute('value')).toBe(false);
    await act(async () => finishExport({ success: true, canceled: false }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['plugin', 'runtime'] as const)('rechecks %s restrictions before sending the export', restriction => {
    const spy = vi.spyOn(appBrowserRegistry, 'sessionPresentation').mockReturnValue({});
    render(<Sidebar {...createProps()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export target' }));
    if (restriction === 'plugin') spy.mockReturnValue({ exportAllowed: false });
    else state.cowork.sessionRuntimeActivity[exportSource.id] = true;

    const dispatch = vi.spyOn(window, 'dispatchEvent');
    fireEvent.click(screen.getByRole('button', { name: translations.zh.coworkExportSave }));

    expect(exportSession).not.toHaveBeenCalled();
    const toast = dispatch.mock.calls.map(([event]) => event as CustomEvent)
      .find(event => event.type === 'app:showToast');
    expect(toast?.detail).toBe(restriction === 'plugin'
      ? translations.zh.coworkExportFailed
      : translations.zh.coworkExportWaitForCompletion);
  });

  it('toggles the home list through Home while keeping navigation available', () => {
    const props = createProps();
    const Shell = () => {
      const [isCollapsed, setIsCollapsed] = useState(false);
      return (
        <Sidebar
          {...props}
          isCollapsed={isCollapsed}
          onToggleCollapse={() => setIsCollapsed(value => !value)}
        />
      );
    };
    render(<Shell />);
    expect(screen.getByRole('complementary', { name: '主页' })).toBeTruthy();
    const home = screen.getByRole('button', { name: '主页' });
    expect(home.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByRole('button', { name: translations.zh.collapse })).toBeNull();
    fireEvent.click(home);
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(home.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('navigation')).toBeTruthy();
    expect(screen.getByRole('button', { name: translations.zh.authLogin })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '主页' }));
    expect(screen.getByRole('complementary', { name: '主页' })).toBeTruthy();
    expect(home.getAttribute('aria-expanded')).toBe('true');
    expect(props.onShowCowork).toHaveBeenCalledTimes(2);
    expect(props.onNewChat).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: translations.zh.newChat }));
    expect(props.onNewChat).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    'opens the home list from another page with collapsed=%s',
    initialCollapsed => {
      const props = createProps();
      const Shell = () => {
        const [activeView, setActiveView] = useState<SidebarView>(SidebarView.Plugins);
        const [isCollapsed, setIsCollapsed] = useState(initialCollapsed);
        return (
          <Sidebar
            {...props}
            activeView={activeView}
            isCollapsed={isCollapsed}
            onShowCowork={() => setActiveView(SidebarView.Home)}
            onToggleCollapse={() => setIsCollapsed(value => !value)}
          />
        );
      };
      render(<Shell />);
      const home = screen.getByRole('button', { name: '主页' });
      expect(screen.queryByRole('complementary')).toBeNull();
      fireEvent.click(home);
      expect(screen.getByRole('complementary', { name: '主页' })).toBeTruthy();
      expect(home.getAttribute('aria-expanded')).toBe('true');
      fireEvent.click(home);
      expect(screen.queryByRole('complementary')).toBeNull();
      expect(home.getAttribute('aria-expanded')).toBe('false');
      expect(props.onNewChat).not.toHaveBeenCalled();
    },
  );

  it('shows the home list only on Home, preserving feature navigation and settings elsewhere', () => {
    const props = createProps();
    const { rerender } = render(<Sidebar {...props} />);
    for (const activeView of [
      SidebarView.ScheduledTasks,
      SidebarView.Plugins,
      SidebarView.Memory,
      SidebarView.Workboard,
    ]) {
      rerender(<Sidebar {...props} activeView={activeView} />);
      expect(screen.queryByRole('complementary')).toBeNull();
      expect(screen.getByRole('button', { name: '主页' })).toBeTruthy();
      expect(screen.getByRole('button', { name: translations.zh.settings })).toBeTruthy();
      expect(screen.getByRole('button', { name: translations.zh.authLogin })).toBeTruthy();
    }
    rerender(<Sidebar {...props} />);
    expect(screen.getByRole('complementary')).toBeTruthy();
  });

  it('opens the application search from the home list', () => {
    const props = createProps();
    render(<Sidebar {...props} />);
    fireEvent.click(screen.getByRole('button', { name: translations.zh.searchDialogTitle }));
    expect(props.onSearch).toHaveBeenCalledOnce();
  });

  it.each([false, true])('keeps WebChat out of More when Control UI is %s', enabled => {
    config.developerMode = true;
    config.controlUiEnabled = enabled;
    render(<Sidebar {...createProps()} />);
    fireEvent.click(screen.getByRole('button', { name: translations.zh.sidebarMore }));
    expect(screen.queryByRole('button', { name: translations.zh.openChatWeb })).toBeNull();
  });
});
