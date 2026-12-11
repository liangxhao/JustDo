// @vitest-environment jsdom
import type { McpAppDiscovery } from '@shared/plugins/mcpApps';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ComponentProps, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { McpAppViewContext } from '@/libs/openclaw-chat/components/mcp-app/view';
import type { GatewayClient } from '@/libs/openclaw-chat/gateway/client';
import { McpAppSession } from '@/libs/openclaw-chat/gateway/mcp-app/mcp-app-session';
import { i18nService } from '@/services/i18n';

import DisplayPanelLauncher from '../display/DisplayPanelLauncher';
import * as fileApps from './fileApps';
import { type McpAppComposerMenu, McpAppsControls } from './McpAppsControls';
import {
  openWorkspaceApp,
  openWorkspaceAppControls,
  openWorkspaceAppFile,
  openWorkspaceAppLaunch,
} from './workspaceApps';

vi.mock('./NativeAppQuestions', () => ({ NativeAppQuestions: () => null }));
vi.mock('@/libs/openclaw-chat/pipeline/native-mcp-app', () => ({
  decodeMcpAppLaunch: (value: unknown) => value === 'launched' ? {
    viewId: 'view',
    descriptor: {
      serverName: 'sheets',
      uiResourceUri: 'ui://sheets/editor',
      originSessionKey: 'agent:main:session',
    },
  } : value,
  readNativeMcpAppIdentity: (value?: { descriptor?: unknown }) => value?.descriptor,
}));
vi.mock('./workspaceApps', () => ({
  openWorkspaceApp: vi.fn(),
  openWorkspaceAppFile: vi.fn(),
  openWorkspaceAppLaunch: vi.fn(),
  openWorkspaceAppControls: vi.fn(entry =>
    entry.attach(document.querySelector('[data-testid="workspace-controls"]')),
  ),
  closeWorkspaceAppControls: vi.fn(entry => {
    entry.attach(null);
    entry.onClose();
  }),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal('electron', {
    browser: { listHistory: vi.fn().mockResolvedValue({ success: true, entries: [] }) },
  });
});

function LauncherFixture({
  chatInputBlocked,
  ...props
}: ComponentProps<typeof McpAppsControls> & { chatInputBlocked?: boolean }) {
  const [menu, setMenu] = useState<McpAppComposerMenu | null>(null);
  return (
    <>
      <section data-testid="conversation">
        <McpAppsControls {...props} onMenuChange={setMenu} />
      </section>
      <aside id="cowork-display-panel">
        <DisplayPanelLauncher
          appItems={menu?.sessionId === props.sessionId ? menu.items : []}
          chatInputBlocked={chatInputBlocked}
          onCreateBrowser={vi.fn()}
          onCreateTerminal={vi.fn()}
        />
        <div data-testid="workspace-controls" />
      </aside>
    </>
  );
}

async function openApps() {
  await screen.findByRole('region', { name: 'Apps' });
}

test('discovers once authenticated history becomes ready without preparing a session', async () => {
  let ready = false;
  const request = vi.fn().mockResolvedValue({
    servers: [{ serverName: 'reports', label: 'Reports', entrypoints: [], mentionTool: 'search' }],
  });
  const client = { generation: 1, request } as unknown as GatewayClient;
  const apps = new McpAppSession(() =>
    ready
      ? {
          client,
          generation: 1,
          sessionId: 'native',
          sessionKey: 'agent:a:conversation',
          isCurrent: () => ready,
        }
      : undefined,
  );
  const prepare = vi.fn();
  i18nService.setLanguage('en', { persist: false });
  render(
    <LauncherFixture
      apps={apps}
      prepare={prepare}
      sessionId="session"
      canOpenApp
      canDraft={() => true}
      addDraft={vi.fn()}
      onOnboard={vi.fn()}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Apps' })).toBeNull();
  act(() => {
    ready = true;
    apps.refreshBinding();
  });
  await openApps();
  await screen.findByRole('button', { name: 'Reports' });
  expect(screen.queryByRole('button', { name: 'Apps' })).toBeNull();
  expect(prepare).not.toHaveBeenCalled();
  act(() => apps.reportContext('view', 'Selected', { updateId: 'selection' }));
  expect(apps.getContexts()).toEqual([
    { viewId: 'view', title: 'Selected', updateId: 'selection' },
  ]);
  expect(screen.queryByText('Selected')).toBeNull();
  expect(within(screen.getByTestId('conversation')).queryByRole('status')).toBeNull();
  act(() => apps.reportContext('view', 'Univer', { updateId: 'next-selection' }));
  expect(screen.queryByText('Univer')).toBeNull();
  expect(apps.getContexts()[0].updateId).toBe('next-selection');
  expect(request).toHaveBeenCalledOnce();
});

function setup(
  discover: () => Promise<McpAppDiscovery>,
  request = vi.fn(),
  addDraft = vi.fn().mockResolvedValue(true),
) {
  i18nService.setLanguage('en', { persist: false });
  const apps = {
    getContexts: () => [],
    subscribe: () => () => {},
    discover,
    bind: () => ({ request }),
  } as unknown as McpAppSession;
  const context = { apps, isCurrent: () => true } as McpAppViewContext;
  render(
    <LauncherFixture
      apps={apps}
      prepare={async () => context}
      sessionId="session"
      canOpenApp
      canDraft={() => true}
      addDraft={addDraft}
      onOnboard={vi.fn()}
    />,
  );
  return { addDraft };
}

test('does not expose an empty or still unknown catalog', async () => {
  let complete!: (catalog: McpAppDiscovery) => void;
  const discover = vi.fn(
    () =>
      new Promise<McpAppDiscovery>(resolve => {
        complete = resolve;
      }),
  );
  setup(discover);
  await waitFor(() => expect(discover).toHaveBeenCalledOnce());
  expect(screen.queryByRole('region', { name: 'Apps' })).toBeNull();
  complete({ servers: [] });
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Apps' })).toBeNull());
});

test('opens advanced app controls only in the workspace and restores focus on Escape', async () => {
  setup(async () => ({
    servers: [{ serverName: 'reports', label: 'Reports', entrypoints: [], mentionTool: 'search' }],
  }));
  await openApps();
  const trigger = screen.getByRole('button', { name: 'Reports' });
  trigger.focus();
  fireEvent.click(trigger);
  const search = screen.getByRole('button', { name: 'Search resources: Reports' });
  expect(openWorkspaceAppControls).toHaveBeenCalledOnce();
  expect(screen.getByTestId('workspace-controls').contains(search)).toBe(true);
  expect(screen.getByTestId('conversation').contains(search)).toBe(false);
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(screen.queryByRole('button', { name: 'Search resources: Reports' })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

const onboardingCatalog: McpAppDiscovery = {
  servers: [],
  onboarding: [{ pluginId: 'reports', title: 'Reports setup' }],
};

test('confirms onboarding in its detached workspace with native dialogs disabled', async () => {
  i18nService.setLanguage('en', { persist: false });
  const frame = document.body.appendChild(document.createElement('iframe'));
  const workspaceDocument = frame.contentDocument!;
  const workspaceWindow = frame.contentWindow!;
  const panel = workspaceDocument.body.appendChild(workspaceDocument.createElement('div'));
  const workspace = within(workspaceDocument.body);
  const nativeConfirm = vi.spyOn(workspaceWindow, 'confirm').mockReturnValue(false);
  vi.mocked(openWorkspaceAppControls).mockImplementationOnce(entry => entry.attach(panel));
  const apps = {
    subscribe: () => () => {},
    discover: async () => onboardingCatalog,
  } as unknown as McpAppSession;
  const context = { apps, isCurrent: () => true } as McpAppViewContext;
  const prepare = vi.fn().mockResolvedValue(context);
  const onOnboard = vi.fn();
  const onMenuChange = vi.fn();

  try {
    render(
      <McpAppsControls
        apps={apps}
        prepare={prepare}
        sessionId="session"
        canOpenApp
        canDraft={() => true}
        addDraft={vi.fn()}
        onOnboard={onOnboard}
        onMenuChange={onMenuChange}
      />,
    );
    await waitFor(() => expect(onMenuChange.mock.lastCall?.[0].items).toHaveLength(1));
    act(() => onMenuChange.mock.lastCall![0].items[0].onSelect());
    const setup = workspace.getByRole('button', { name: 'Reports setup' });

    setup.focus();
    fireEvent.click(setup);
    const dialog = workspace.getByRole('alertdialog', { name: 'Run setup guide' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    expect(workspace.queryByRole('alertdialog')).toBeNull();
    expect(workspace.getByRole('button', { name: 'Reports setup' })).toBe(setup);
    expect(prepare).not.toHaveBeenCalled();
    expect(onOnboard).not.toHaveBeenCalled();

    fireEvent.click(setup);
    expect(workspace.getByRole('alertdialog')).toBeTruthy();
    act(() => {
      panel.hidden = true;
      vi.mocked(openWorkspaceAppControls).mock.lastCall![0].onDeactivate?.();
    });
    expect(workspace.queryByRole('alertdialog')).toBeNull();
    expect(prepare).not.toHaveBeenCalled();

    panel.hidden = false;
    fireEvent.click(setup);
    fireEvent.click(workspace.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(onOnboard).toHaveBeenCalledExactlyOnceWith('reports', expect.any(AbortSignal)),
    );
    expect(prepare).toHaveBeenCalledOnce();
  } finally {
    cleanup();
    nativeConfirm.mockRestore();
    frame.remove();
  }
});

test.each(['the catalog changes', 'the panel is deactivated and restored'])(
  'drops confirmed onboarding when %s while preparing its session',
  async reason => {
    i18nService.setLanguage('en', { persist: false });
    let refreshCatalog!: () => void;
    vi.stubGlobal('electron', {
      extensions: {
        onChanged: (refresh: () => void) => {
          refreshCatalog = refresh;
          return () => {};
        },
      },
    });
    const apps = {
      subscribe: () => () => {},
      discover: vi.fn().mockResolvedValueOnce(onboardingCatalog).mockResolvedValue({
        servers: [],
        onboarding: [{ pluginId: 'analytics', title: 'Analytics setup' }],
      }),
    } as unknown as McpAppSession;
    let finishPrepare!: (context: McpAppViewContext) => void;
    const prepare = vi.fn(
      () =>
        new Promise<McpAppViewContext>(resolve => {
          finishPrepare = resolve;
        }),
    );
    const onOnboard = vi.fn();
    render(
      <LauncherFixture
        apps={apps}
        prepare={prepare}
        sessionId="session"
        canOpenApp
        canDraft={() => true}
        addDraft={vi.fn()}
        onOnboard={onOnboard}
      />,
    );
    await openApps();
    fireEvent.click(screen.getByRole('button', { name: 'Reports setup' }));
    const panel = screen.getByTestId('workspace-controls');
    const workspace = within(panel);
    fireEvent.click(workspace.getByRole('button', { name: 'Reports setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(prepare).toHaveBeenCalledOnce();

    await act(async () => {
      if (reason === 'the catalog changes') refreshCatalog();
      else {
        panel.hidden = true;
        vi.mocked(openWorkspaceAppControls).mock.lastCall![0].onDeactivate?.();
        panel.hidden = false;
      }
      finishPrepare({ apps, isCurrent: () => true } as McpAppViewContext);
    });

    if (reason === 'the catalog changes') {
      expect(workspace.getByRole('button', { name: 'Analytics setup' })).toBeTruthy();
    }
    expect(onOnboard).not.toHaveBeenCalled();
  },
);

test('Escape restores the selected tab in the detached document after the launcher unmounts', async () => {
  i18nService.setLanguage('en', { persist: false });
  const frame = document.createElement('iframe');
  const unrelatedInput = document.createElement('input');
  document.body.append(unrelatedInput, frame);
  const workspaceDocument = frame.contentDocument!;
  const workspaceWindow = frame.contentWindow!;
  Object.defineProperty(workspaceWindow, 'requestAnimationFrame', {
    configurable: true,
    value: (callback: FrameRequestCallback) => window.requestAnimationFrame(callback),
  });
  workspaceDocument.body.innerHTML =
    '<aside id="cowork-display-panel"><button role="tab" aria-selected="true">Start page</button><div id="launcher"></div><div id="controls"></div></aside>';
  const tabs = within(workspaceDocument.body);
  const selectedTab = tabs.getByRole('tab', { name: 'Start page' });
  const apps = {
    subscribe: () => () => {},
    discover: async () => ({
      servers: [
        { serverName: 'reports', label: 'Reports', entrypoints: [], mentionTool: 'search' },
      ],
    }),
  } as unknown as McpAppSession;
  const onMenuChange = vi.fn();
  const context = { apps, isCurrent: () => true } as McpAppViewContext;
  try {
    render(
      <McpAppsControls
        apps={apps}
        prepare={async () => context}
        sessionId="session"
        canDraft={() => true}
        canOpenApp
        addDraft={vi.fn()}
        onOnboard={vi.fn()}
        onMenuChange={onMenuChange}
      />,
    );
    await waitFor(() => expect(onMenuChange.mock.lastCall?.[0].items).toHaveLength(1));
    const launcher = render(
      <DisplayPanelLauncher
        appItems={onMenuChange.mock.lastCall![0].items}
        onCreateBrowser={vi.fn()}
        onCreateTerminal={vi.fn()}
      />,
      { container: workspaceDocument.getElementById('launcher')! },
    );
    vi.mocked(openWorkspaceAppControls).mockImplementationOnce(entry => {
      launcher.unmount();
      entry.attach(workspaceDocument.getElementById('controls'));
    });
    unrelatedInput.focus();
    const mainFocus = vi.spyOn(unrelatedInput, 'focus');
    const trigger = tabs.getByRole('button', { name: 'Reports' });
    trigger.focus();
    fireEvent.click(trigger);
    const search = await tabs.findByRole('button', { name: 'Search resources: Reports' });
    expect(trigger.isConnected).toBe(false);
    search.focus();
    fireEvent.keyDown(search, { key: 'Escape' });
    await waitFor(() => expect(workspaceDocument.activeElement).toBe(selectedTab));
    expect(mainFocus).not.toHaveBeenCalled();
    expect(tabs.queryByRole('button', { name: 'Search resources: Reports' })).toBeNull();
  } finally {
    cleanup();
    frame.remove();
    unrelatedInput.remove();
  }
});

test('resource selection preserves its descriptor and reports a rejected draft', async () => {
  const resource = { type: 'resource_link', uri: 'file:///report.txt', name: 'Report' };
  const request = vi.fn().mockResolvedValue({ resources: [resource] });
  const addDraft = vi.fn().mockResolvedValue(false);
  setup(
    async () => ({
      servers: [
        { serverName: 'reports', label: 'Reports', entrypoints: [], mentionTool: 'search' },
      ],
    }),
    request,
    addDraft,
  );
  await openApps();
  fireEvent.click(screen.getByRole('button', { name: 'Reports' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Search resources: Reports' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'report' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search resources' }));
  fireEvent.click(
    await within(screen.getByTestId('workspace-controls')).findByRole('button', {
      name: /^Report/,
    }),
  );
  await waitFor(() => expect(addDraft).toHaveBeenCalledOnce());
  expect(JSON.parse(addDraft.mock.calls[0][0])).toEqual({ serverName: 'reports', resource });
  await screen.findByRole('alert');
  expect(screen.queryByLabelText('Added to draft')).toBeNull();
});

const manualCatalog: McpAppDiscovery = {
  servers: ['drawio', 'planner'].map(serverName => ({
    serverName,
    label: serverName,
    entrypoints: [
      {
        toolName: 'open_editor',
        title: serverName,
        resourceUri: `ui://${serverName}/editor`,
        entrypoint: { type: 'global' },
      },
    ],
  })),
};

test('opens a sidebar editor while editing a message or waiting for a chat response', async () => {
  i18nService.setLanguage('en', { persist: false });
  let canDraft = false;
  const launch = vi.fn().mockResolvedValue('launched');
  const discover = vi.fn().mockResolvedValue({
    servers: manualCatalog.servers.map(server =>
      server.serverName === 'planner' ? { ...server, mentionTool: 'search' } : server,
    ),
  });
  const apps = {
    getContexts: () => [],
    subscribe: () => () => {},
    discover,
    launch,
  } as unknown as McpAppSession;
  const context = { apps, isCurrent: () => true } as McpAppViewContext;
  const prepare = vi.fn().mockResolvedValue(context);
  const props = {
    apps,
    prepare,
    sessionId: 'session',
    canOpenApp: true,
    canDraft: () => canDraft,
    addDraft: vi.fn(),
    onOnboard: vi.fn(),
  };
  const { rerender } = render(<LauncherFixture {...props} />);
  await openApps();
  const launcher = within(screen.getByRole('region', { name: 'Apps' }));
  expect(launcher.getAllByRole('button').map(item => item.getAttribute('aria-label'))).toEqual([
    'drawio',
    'planner',
  ]);
  const editor = launcher.getByRole<HTMLButtonElement>('button', { name: 'drawio' });
  const planner = launcher.getByRole<HTMLButtonElement>('button', { name: 'planner' });
  expect(editor.disabled).toBe(false);
  expect(planner.disabled).toBe(true);

  rerender(<LauncherFixture {...props} canOpenApp={false} />);
  expect(editor.disabled).toBe(true);

  canDraft = true;
  rerender(<LauncherFixture {...props} chatInputBlocked />);
  expect(editor.disabled).toBe(false);
  expect(planner.disabled).toBe(true);
  rerender(<LauncherFixture {...props} />);
  expect(planner.disabled).toBe(false);

  canDraft = false;
  rerender(<LauncherFixture {...props} chatInputBlocked />);
  expect(discover).toHaveBeenCalledOnce();
  expect(prepare).not.toHaveBeenCalled();
  fireEvent.click(editor);
  await waitFor(() => expect(openWorkspaceAppLaunch).toHaveBeenCalledOnce());
  expect(prepare).not.toHaveBeenCalled();
  expect(launch).not.toHaveBeenCalled();
  await act(async () => {
    await vi.mocked(openWorkspaceAppLaunch).mock.lastCall![0].load(new AbortController().signal);
  });
  expect(launch).toHaveBeenCalledExactlyOnceWith(
    {
      serverName: 'drawio',
      toolName: 'open_editor',
      entrypointType: 'global',
    },
    expect.any(AbortSignal),
  );
  expect(prepare).toHaveBeenCalledOnce();
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Apps' })).toBeNull();
});

test.each(['univer', 'future-editor'])(
  'file handlers never turn %s manual opening into an inline picker',
  async serverName => {
    const launch = vi.fn().mockResolvedValue('launched');
    const apps = {
      discoveryRevision: 1,
      subscribe: () => () => {},
      discover: async () => ({
        servers: [
          {
            serverName,
            label: 'Editor',
            entrypoints: [
              {
                toolName: 'preview_file',
                title: 'Preview file',
                resourceUri: 'ui://editor',
                entrypoint: { type: 'file', extensions: ['.abc'] },
              },
              {
                toolName: 'open_editor',
                title: 'Open editor',
                resourceUri: 'ui://editor',
                entrypoint: { type: 'global' },
              },
            ],
          },
        ],
      }),
      launch,
    } as unknown as McpAppSession;
    const context = { apps, isCurrent: () => true } as McpAppViewContext;
    render(
      <LauncherFixture
        apps={apps}
        prepare={async () => context}
        sessionId="session"
        canDraft={() => true}
        canOpenApp
        addDraft={vi.fn()}
        onOnboard={vi.fn()}
      />,
    );
    await openApps();
    fireEvent.click(screen.getByRole('button', { name: 'Editor' }));
    expect(openWorkspaceAppControls).not.toHaveBeenCalled();
    expect(screen.queryByText('Preview file')).toBeNull();
    const entry = vi.mocked(openWorkspaceAppLaunch).mock.lastCall![0];
    expect(entry).toMatchObject({ label: 'Editor', sessionId: 'session', retryable: false });
    await act(async () => {
      await entry.load(new AbortController().signal);
    });
    expect(launch).toHaveBeenCalledExactlyOnceWith(
      { serverName, toolName: 'open_editor', entrypointType: 'global' },
      expect.any(AbortSignal),
    );
  },
);

test.each([true, false])(
  'ties the composer file launch receipt to its discovered resource (match=%s)',
  async matches => {
    const resourceUri = 'ui://sheets/editor';
    const filePath = 'E:/work/budget.xlsx';
    const sessionKey = 'agent:main:session';
    const preview = {
      viewId: 'file-view',
      descriptor: {
        serverName: 'sheets',
        uiResourceUri: matches ? resourceUri : 'ui://sheets/other',
        originSessionKey: sessionKey,
      },
    };
    const launch = vi.fn().mockResolvedValue(preview);
    const apps = {
      discoveryRevision: 1,
      subscribe: () => () => {},
      discover: async () => ({
        servers: [{
          serverName: 'sheets',
          label: 'Sheets',
          entrypoints: [{
            toolName: 'preview_file',
            title: 'Preview file',
            resourceUri,
            entrypoint: { type: 'file', extensions: ['.xlsx'] },
          }],
        }],
      }),
      launch,
    } as unknown as McpAppSession;
    const context = { apps, sessionKey, isCurrent: () => true } as McpAppViewContext;
    render(
      <LauncherFixture
        apps={apps}
        prepare={async () => context}
        sessionId="session"
        canDraft={() => true}
        canOpenApp
        addDraft={vi.fn()}
        onOnboard={vi.fn()}
        filePath={filePath}
      />,
    );
    await openApps();
    fireEvent.click(screen.getByRole('button', { name: 'Sheets' }));
    const entry = vi.mocked(openWorkspaceAppLaunch).mock.lastCall![0];
    const signal = new AbortController().signal;
    const opened = entry.load(signal);
    if (matches) {
      await expect(opened).resolves.toEqual({ preview, context });
    } else {
      await expect(opened).rejects.toThrow('App launch was superseded');
    }
    expect(launch).toHaveBeenCalledExactlyOnceWith(
      { serverName: 'sheets', toolName: 'preview_file', entrypointType: 'file', filePath },
      signal,
    );
  },
);

test('withdraws menu actions after native binding changes or controls unmount', async () => {
  const launch = vi.fn();
  const onMenuChange = vi.fn();
  const apps = {
    discoveryRevision: 1,
    getContexts: () => [],
    subscribe: () => () => {},
    discover: async () => manualCatalog,
    launch,
  };
  const prepare = vi.fn();
  const view = render(
    <McpAppsControls
      apps={apps as unknown as McpAppSession}
      prepare={prepare}
      sessionId="session"
      canDraft={() => true}
      canOpenApp
      addDraft={vi.fn()}
      onOnboard={vi.fn()}
      onMenuChange={onMenuChange}
    />,
  );
  await waitFor(() => expect(onMenuChange.mock.lastCall?.[0].items).toHaveLength(2));
  const select = onMenuChange.mock.lastCall![0].items[0].onSelect;
  apps.discoveryRevision++;
  select();
  expect(prepare).not.toHaveBeenCalled();
  view.unmount();
  expect(onMenuChange).toHaveBeenLastCalledWith({ sessionId: 'session', items: [] });
  select();
  expect(launch).not.toHaveBeenCalled();
});

test('withdraws file icons while rediscovering plugins and ignores an older catalog response', async () => {
  const listeners = new Map<string, () => void>();
  const stopConfig = vi.fn();
  const stopExtensions = vi.fn();
  vi.stubGlobal('electron', {
    mcp: {
      onConfigSyncDone: (listener: () => void) => {
        listeners.set('config', listener);
        return stopConfig;
      },
    },
    extensions: {
      onChanged: (listener: () => void) => {
        listeners.set('extensions', listener);
        return stopExtensions;
      },
    },
  });
  const catalog: McpAppDiscovery = {
    servers: [
      {
        serverName: 'diagrams',
        label: 'Diagrams',
        icons: [{ src: 'data:image/png;base64,aWNvbg==' }],
        entrypoints: [
          {
            toolName: 'open_file',
            title: 'Diagrams',
            resourceUri: 'ui://diagrams/editor',
            entrypoint: { type: 'file', extensions: ['.drawio'] },
          },
        ],
      },
    ],
  };
  let resolveOlder!: (catalog: McpAppDiscovery) => void;
  const discover = vi
    .fn()
    .mockResolvedValueOnce(catalog)
    .mockReturnValueOnce(
      new Promise<McpAppDiscovery>(resolve => {
        resolveOlder = resolve;
      }),
    )
    .mockResolvedValueOnce({ servers: [] });
  const apps = {
    discoveryRevision: 1,
    subscribe: () => () => {},
    discover,
  } as unknown as McpAppSession;
  const onMenuChange = vi.fn();
  const view = render(
    <McpAppsControls
      apps={apps}
      prepare={vi.fn()}
      sessionId="session"
      canDraft={() => true}
      canOpenApp
      addDraft={vi.fn()}
      onOnboard={vi.fn()}
      onMenuChange={onMenuChange}
    />,
  );
  await waitFor(() => expect(onMenuChange.mock.lastCall?.[0].fileCatalog).toBe(catalog));
  act(() => listeners.get('extensions')!());
  expect(onMenuChange.mock.lastCall?.[0].fileCatalog).toBeUndefined();
  await act(async () => listeners.get('config')!());
  expect(onMenuChange.mock.lastCall?.[0].fileCatalog).toEqual({ servers: [] });
  await act(async () => resolveOlder(catalog));
  expect(onMenuChange.mock.lastCall?.[0].fileCatalog).toEqual({ servers: [] });
  view.unmount();
  expect(stopConfig).toHaveBeenCalledOnce();
  expect(stopExtensions).toHaveBeenCalledOnce();
});

test.each(['resolved', 'rejected'])(
  'ignores a manual catalog refresh %s after a newer plugin refresh',
  async completion => {
    i18nService.setLanguage('en', { persist: false });
    let refreshPlugins!: () => void;
    vi.stubGlobal('electron', {
      extensions: {
        onChanged: (listener: () => void) => {
          refreshPlugins = listener;
          return () => {};
        },
      },
    });
    const remaining: McpAppDiscovery = {
      servers: [
        { serverName: 'reports', label: 'Reports', entrypoints: [], mentionTool: 'search' },
      ],
    };
    const original: McpAppDiscovery = {
      servers: [
        ...remaining.servers,
        {
          serverName: 'diagrams',
          label: 'Diagrams',
          icons: [{ src: 'data:image/png;base64,aWNvbg==' }],
          entrypoints: [
            {
              toolName: 'open_file',
              title: 'Diagrams',
              resourceUri: 'ui://diagrams/editor',
              entrypoint: { type: 'file', extensions: ['.drawio'] },
            },
          ],
        },
      ],
    };
    let resolveManual!: (value: McpAppDiscovery) => void;
    let rejectManual!: (error: Error) => void;
    const discover = vi
      .fn()
      .mockResolvedValueOnce(original)
      .mockReturnValueOnce(
        new Promise<McpAppDiscovery>((resolve, reject) => {
          resolveManual = resolve;
          rejectManual = reject;
        }),
      )
      .mockResolvedValueOnce(remaining);
    const apps = {
      discoveryRevision: 1,
      subscribe: () => () => {},
      discover,
    } as unknown as McpAppSession;
    const context = { apps, isCurrent: () => true } as McpAppViewContext;
    const onMenuChange = vi.fn();
    render(
      <>
        <McpAppsControls
          apps={apps}
          prepare={async () => context}
          sessionId="session"
          canDraft={() => true}
          canOpenApp
          addDraft={vi.fn()}
          onOnboard={vi.fn()}
          onMenuChange={onMenuChange}
        />
        <aside id="cowork-display-panel">
          <div data-testid="workspace-controls" />
        </aside>
      </>,
    );
    await waitFor(() => expect(onMenuChange.mock.lastCall?.[0].fileCatalog).toBe(original));
    act(() => onMenuChange.mock.lastCall![0].items[0].onSelect());
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('mcpAppsRefresh') }));
    await waitFor(() => expect(discover).toHaveBeenCalledTimes(2));
    act(() => refreshPlugins());
    await waitFor(() => expect(onMenuChange.mock.lastCall?.[0].fileCatalog).toBe(remaining));
    await act(async () => {
      if (completion === 'resolved') resolveManual(original);
      else rejectManual(new Error('Old catalog unavailable'));
    });
    expect(onMenuChange.mock.lastCall?.[0].fileCatalog).toBe(remaining);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      await onMenuChange.mock.lastCall![0].openFile({
        filePath: '/work/flow.drawio',
        isCurrent: () => true,
      }),
    ).toBe(false);
  },
);

test.each([false, true])(
  'reserves a file tab only in the current navigation scope without composer loading (stale=%s)',
  async stale => {
    let navigationCurrent = !stale;
    let canInteract = true;
    const onMenuChange = vi.fn();
    const launch = vi.fn().mockResolvedValue('launched');
    const apps = {
      discoveryRevision: 1,
      getContexts: () => [],
      subscribe: () => () => {},
      launch,
      discover: async () => ({
        servers: [
          {
            serverName: 'sheets',
            label: 'Sheets',
            entrypoints: [
              {
                toolName: 'preview_file',
                title: 'Sheets',
                resourceUri: 'ui://sheets/editor',
                entrypoint: { type: 'file', extensions: ['.xlsx'] },
              },
            ],
          },
        ],
      }),
    };
    const context = { apps, isCurrent: () => true, sessionKey: 'agent:main:session' } as unknown as McpAppViewContext;
    context.resume = vi.fn(() => ({ ...context }));
    const prepare = vi.fn().mockResolvedValue(context);
    render(
      <McpAppsControls
        apps={apps as unknown as McpAppSession}
        prepare={prepare}
        sessionId="session"
        canDraft={() => canInteract}
        canOpenApp
        addDraft={vi.fn()}
        onOnboard={vi.fn()}
        onMenuChange={onMenuChange}
      />,
    );
    await waitFor(() => expect(onMenuChange.mock.lastCall?.[0].openFile).toBeTypeOf('function'));
    expect(onMenuChange.mock.lastCall![0].items).toHaveLength(0);
    const filePath = 'E:/项目/预算.xlsx';
    let opened: boolean | undefined;
    await act(async () => {
      opened = await onMenuChange.mock.lastCall![0].openFile({
        filePath,
        isCurrent: () => navigationCurrent,
      });
    });
    expect(opened).toBe(!stale);
    expect(prepare).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
    expect(openWorkspaceApp).not.toHaveBeenCalled();
    if (stale) expect(openWorkspaceAppFile).not.toHaveBeenCalled();
    else {
      expect(openWorkspaceAppFile).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'session',
          filePath,
          label: '预算.xlsx',
          load: expect.any(Function),
        }),
      );
      // A configured stdio file handler can omit pluginId in discovery.
      const openManaged = vi.spyOn(fileApps, 'openManagedFileApp').mockResolvedValueOnce(true);
      const cwd = 'E:/plugin-data/files/example';
      const managed = { filePath: `${cwd}/预算.xlsx`, cwd, name: '预算.xlsx', requestId: 'managed', takeWorkspace: vi.fn() };
      try {
        await expect(onMenuChange.mock.lastCall![0].openFile({
          filePath: managed.filePath,
          managed,
          isCurrent: () => navigationCurrent,
        })).resolves.toBe(true);
        expect(openManaged).toHaveBeenCalledWith(
          expect.objectContaining({ managed }),
          expect.objectContaining({ input: expect.objectContaining({ filePath: managed.filePath }) }),
          'session', context, expect.any(Function),
        );
      } finally {
        openManaged.mockRestore();
      }
      // Once reserved, another file selection must not prevent this tab from
      // completing in the background, or move its result into another tab.
      navigationCurrent = false;
      const file = vi.mocked(openWorkspaceAppFile).mock.lastCall![0];
      const abort = new AbortController();
      const { context: fileContext } = await file.load(abort.signal);
      expect(launch).toHaveBeenCalledWith(
        { serverName: 'sheets', toolName: 'preview_file', entrypointType: 'file', filePath },
        abort.signal,
      );
      expect(screen.queryByRole('status')).toBeNull();
      const calls = launch.mock.calls.length;
      abort.abort();
      await expect(file.load(abort.signal)).rejects.toThrow();
      expect(launch).toHaveBeenCalledTimes(calls);
      apps.discoveryRevision++;
      await file.load(new AbortController().signal);
      expect(launch).toHaveBeenCalledTimes(2);
      const reopened = await fileContext.reopen!();
      expect(reopened.preview.viewId).toBe('view');
      expect(launch).toHaveBeenCalledTimes(3);
      const resumed = fileContext.resume!();
      expect(context.resume).toHaveBeenCalledOnce();
      expect(resumed?.reopen).toBeTypeOf('function');
      expect(launch).toHaveBeenCalledTimes(3);
      expect((await resumed!.reopen!()).preview.viewId).toBe('view');
      expect(launch).toHaveBeenCalledTimes(4);
      launch.mockResolvedValueOnce({
        viewId: 'view',
        descriptor: {
          serverName: 'sheets',
          uiResourceUri: 'ui://sheets/replaced',
          originSessionKey: context.sessionKey,
        },
      });
      await expect(resumed!.reopen!()).rejects.toThrow('superseded');
      canInteract = false;
      await expect(resumed!.reopen!()).rejects.toThrow('no longer available');
      expect(launch).toHaveBeenCalledTimes(5);
    }
  },
);
