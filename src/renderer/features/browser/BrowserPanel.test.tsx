// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { DEFAULT_SHORTCUTS } from '@shared/app/shortcuts';
import {
  BROWSER_AGENT_PANEL_TARGET_ID,
  BROWSER_GUEST_COMMAND_CHANNEL,
  BROWSER_GUEST_ZOOM_CHANNEL,
  BROWSER_HISTORY_ADDRESS_SUGGESTIONS,
  type BrowserAgentInteractionState,
  type BrowserHistoryListResult,
  type BrowserLocalHtmlPreviewResult,
  type BrowserPanelFaviconUpdatedEvent,
  type BrowserPanelOpenTabEvent,
  type BrowserPanelTab,
  BrowserTabPresentation,
} from '@shared/browser/browser';
import { type BrowserAnnotationDraft } from '@shared/browser/browserAnnotation';
import { BrowserRecordingChannel } from '@shared/browser/browserRecording';
import type { RecordingNetworkCommand, RecordingNetworkReply } from '@shared/browser/browserRecordingNetwork';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import React, { type ComponentProps, StrictMode, useEffect, useRef, useState } from 'react';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { useAppShortcuts } from '@/app/shell/useAppShortcuts';
import CoworkDisplayPanel from '@/features/cowork/components/display/CoworkDisplayPanel';
import {
  BROWSER_DISPLAY_TAB_PREFIX,
  browserDisplayTabId,
} from '@/features/cowork/components/display/tabs/displayTabIds';
import { getBrowserPanelTargetId } from '@/features/cowork/components/display/tabs/displayTabSelection';
import NewDisplayTabButton from '@/features/cowork/components/display/tabs/NewDisplayTabButton';
import { useDisplayTabSelection } from '@/features/cowork/components/display/tabs/useDisplayTabSelection';
import { configService } from '@/services/config';
import { i18nService } from '@/services/i18n';

import BrowserPanel, {
  type BrowserPanelHandle,
  getBrowserTabAddress,
  getBrowserTabDisplayTitle,
} from './BrowserPanel';
import { getRetainedBrowserPanelTabs, promoteBrowserPanelTabs } from './browserPanelRetention';
import { BROWSER_TAB_CAPACITY_EVENT } from './browserTabCapacity';

vi.mock('@/features/cowork/components/composer/speech/LocalSpeechInputButton', () => ({
  LocalSpeechInputButton: () => null,
}));

type PanelOpenTabListener = (event: BrowserPanelOpenTabEvent) => void;
type PanelPdfDetectedListener = (event: { url: string; guestId: number }) => void;
type PanelHttpAuthListener = (event: {
  id: string;
  guestId: number;
  host: string;
  port: number;
  realm: string;
  scheme: string;
}) => void;

let panelOpenTabListener: PanelOpenTabListener | null = null;
let panelPdfDetectedListener: PanelPdfDetectedListener | null = null;
let panelFaviconUpdatedListener: ((event: BrowserPanelFaviconUpdatedEvent) => void) | null = null;
let panelHttpAuthListener: PanelHttpAuthListener | null = null;
let panelHttpAuthDismissedListener: ((event: { id: string; guestId: number }) => void) | null =
  null;
let agentInteractionListener: ((event: BrowserAgentInteractionState) => void) | null = null;
let nextId = 0;
const loadUrl = vi.fn(async function (this: HTMLElement, url: string) {
  this.setAttribute('src', url);
});
const reload = vi.fn();
const setAudioMuted = vi.fn();
const findInPage = vi.fn(() => 1);
const stopFind = vi.fn();
const printPage = vi.fn(async _options => {});
const setZoomFactor = vi.fn();
const openDevTools = vi.fn();
const guestSend = vi.fn(function (this: HTMLElement, channel: string, requestId?: unknown) {
  if (channel === BrowserRecordingChannel.Control) {
    this.dispatchEvent(
      Object.assign(new Event('ipc-message'), {
        channel: BrowserRecordingChannel.Ready,
        args: [{ ...(requestId as object), documentId: 'recording-document' }],
      }),
    );
    return;
  }
  if (channel !== 'justdo-browser-inspect') return;
  const event = new Event('ipc-message');
  Object.assign(event, {
    channel: 'justdo-browser-inspect-result',
    args: [requestId, [inspectedElement]],
  });
  this.dispatchEvent(event);
});
const listImportSources = vi.fn().mockResolvedValue({
  success: true,
  sources: [{ id: 'Default', browser: 'chrome', name: 'Google Chrome · Profile 1' }],
});
const importData = vi.fn().mockResolvedValue({
  success: true,
  imported: { passwords: 2, cookies: 3, history: 4 },
  skippedAppBound: { passwords: 0, cookies: 0 },
});
const getClearDataSummary = vi.fn().mockResolvedValue({
  success: true,
  summary: {
    history: 12,
    latestHistoryOrigin: 'example.com',
    cookieSites: 3,
    downloads: 2,
    autofill: 1,
  },
});
const clearBrowsingData = vi.fn().mockResolvedValue({ success: true });
const listHistory = vi.fn<Window['electron']['browser']['listHistory']>();
const createLocalHtmlPreview = vi.fn();
const openExternal = vi.fn().mockResolvedValue({ success: true });
const openLocalHtmlExternal = vi.fn().mockResolvedValue({ success: true });
const registerAgentTab = vi.fn();
const recordingNetwork = vi.fn<(command: RecordingNetworkCommand) => Promise<RecordingNetworkReply>>();
const unregisterAgentTab = vi.fn();
const setAgentActiveTab = vi.fn();
const setUserInteractionState = vi.fn();
const acknowledgeAgentInteraction = vi.fn();
const respondToPanelHttpAuth = vi.fn();
const inspectedElement = {
  tag: 'a',
  id: 'docs',
  classes: ['link'],
  role: 'link',
  name: 'Documentation',
  rect: { x: 20, y: 20, width: 100, height: 24 },
  focusable: true,
  cssPath: 'main > a#docs',
};
const pageTab: BrowserPanelTab = {
  id: 'page',
  targetId: 'page',
  title: '',
  url: 'https://example.com',
};

const defineWebviewMethod = (name: string, value: unknown) => {
  Object.defineProperty(HTMLElement.prototype, name, {
    configurable: true,
    writable: true,
    value,
  });
};

function BrowserPanelHarness({
  draftKey = '__home__',
  embedded = false,
  navigationBarVisible,
  isOpen = true,
  keepVisible = false,
  onTabsChange,
  onRecordingRetentionChange,
  onAddAnnotation = () => true,
  onRequestBrowserSettings,
  panelRef,
  initialTabs,
  retainedTargetIds,
  agentInteractionStates,
  acknowledgedPanelInteractions,
  onStopTask,
  onContinueTask,
  renderStartPage,
}: {
  draftKey?: string;
  embedded?: boolean;
  navigationBarVisible?: boolean;
  isOpen?: boolean;
  keepVisible?: boolean;
  onTabsChange?: ComponentProps<typeof BrowserPanel>['onTabsChange'];
  onRecordingRetentionChange?: ComponentProps<typeof BrowserPanel>['onRecordingRetentionChange'];
  onAddAnnotation?: ComponentProps<typeof BrowserPanel>['onAddAnnotation'];
  onRequestBrowserSettings?: (page?: 'history' | 'downloads') => void;
  panelRef?: (instance: BrowserPanelHandle | null) => void;
  initialTabs?: readonly BrowserPanelTab[];
  retainedTargetIds?: readonly string[];
  agentInteractionStates?: readonly BrowserAgentInteractionState[];
  acknowledgedPanelInteractions?: ComponentProps<typeof BrowserPanel>['acknowledgedPanelInteractions'];
  onStopTask?: ComponentProps<typeof BrowserPanel>['onStopTask'];
  onContinueTask?: ComponentProps<typeof BrowserPanel>['onContinueTask'];
  renderStartPage?: ComponentProps<typeof BrowserPanel>['renderStartPage'];
}) {
  const [activeTargetId, setActiveTargetId] = useState<string | null>(null);
  return (
    <BrowserPanel
      ref={panelRef}
      draftKey={draftKey}
      isOpen={isOpen}
      keepVisible={keepVisible}
      width={520}
      activeTargetId={activeTargetId}
      onClose={vi.fn()}
      onWidthChange={vi.fn()}
      onActiveTargetChange={setActiveTargetId}
      onAddAnnotation={onAddAnnotation}
      onTabsChange={onTabsChange}
      onRecordingRetentionChange={onRecordingRetentionChange}
      onRequestBrowserSettings={onRequestBrowserSettings}
      initialTabs={initialTabs}
      retainedTargetIds={retainedTargetIds}
      agentInteractionStates={agentInteractionStates}
      acknowledgedPanelInteractions={acknowledgedPanelInteractions}
      onStopTask={onStopTask}
      onContinueTask={onContinueTask}
      renderStartPage={renderStartPage}
      embedded={embedded}
      navigationBarVisible={navigationBarVisible}
    />
  );
}

/** Exercise the real child positions: an unkeyed array can remount despite stable panel keys. */
const productionRuntimePanelChildren = (relativePath: string) => {
  const filePath = path.resolve(__dirname, relativePath);
  const source = ts.createSourceFile(
    filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX,
  );
  let panel: ts.JsxElement | undefined;
  const visit = (node: ts.Node): void => {
    if (
      ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === 'CoworkDisplayPanel'
    ) panel = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!panel) throw new Error(`CoworkDisplayPanel is missing from ${relativePath}`);
  const neutralize: ts.TransformerFactory<ts.Node> = context => root => {
    const transform = (node: ts.Node): ts.VisitResult<ts.Node> => {
      if (
        (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) &&
        /^[A-Z]/u.test(
          (ts.isJsxElement(node) ? node.openingElement.tagName : node.tagName).getText(source),
        )
      ) return ts.factory.createJsxExpression(undefined, ts.factory.createNull());
      if (ts.isJsxExpression(node)) {
        return node.expression?.getText(source) === 'retainedRuntimePanels'
          ? node
          : ts.factory.createJsxExpression(undefined, ts.factory.createNull());
      }
      return ts.visitEachChild(node, transform, context);
    };
    return ts.visitNode(root, transform) as ts.Node;
  };
  const children = ts.factory.createJsxFragment(
    ts.factory.createJsxOpeningFragment(), panel.children, ts.factory.createJsxJsxClosingFragment(),
  );
  const transformed = ts.transform(children, [neutralize]);
  const expression = ts.createPrinter().printNode(
    ts.EmitHint.Expression, transformed.transformed[0], source,
  );
  transformed.dispose();
  const script = ts.transpileModule(`(${expression})`, {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ESNext },
  }).outputText;
  return new Function('React', 'retainedRuntimePanels', `return ${script}`) as (
    react: typeof React, panels: React.JSX.Element[],
  ) => React.JSX.Element;
};

const homeRuntimePanelChildren = productionRuntimePanelChildren(
  '../cowork/components/chat/CoworkHomeWorkspace.tsx',
);
const sessionRuntimePanelChildren = productionRuntimePanelChildren(
  '../cowork/components/CoworkView.tsx',
);

function BrowserWorkspaceHarness({ withTool = false }: { withTool?: boolean }) {
  const panel = useRef<BrowserPanelHandle>(null);
  const [tabs, setTabs] = useState<BrowserPanelTab[]>([
    { ...pageTab, title: 'First page' },
    ...(withTool ? [{ id: 'start', targetId: 'start', title: '', url: 'about:blank' }] : []),
  ]);
  const [targetId, setTargetId] = useState<string | null>(pageTab.targetId);
  const [toolOpen, setToolOpen] = useState(withTool);
  const [preferredTabId, setPreferredTabId] = useState<string | null>(
    withTool ? 'tool' : browserDisplayTabId(pageTab.targetId),
  );
  const activeTabId = useDisplayTabSelection(
    'browser-workspace',
    [...tabs.map(tab => browserDisplayTabId(tab.targetId)), ...(toolOpen ? ['tool'] : [])],
    preferredTabId,
    setPreferredTabId,
  );
  const selectTarget = (next: string | null) => {
    setTargetId(next);
    setPreferredTabId(next ? browserDisplayTabId(next) : null);
  };
  return (
    <CoworkDisplayPanel
      activeTabId={activeTabId ?? ''}
      isOpen
      onClose={vi.fn()}
      tabs={[
        ...tabs.map(tab => ({
          id: browserDisplayTabId(tab.targetId),
          label: getBrowserTabDisplayTitle(tab),
          icon: <span />,
          onSelect: () => selectTarget(tab.targetId),
        })),
        ...(toolOpen ? [{
          id: 'tool', label: 'Tool', icon: <span />,
          onSelect: () => setPreferredTabId('tool'),
        }] : []),
      ]}
      actions={<NewDisplayTabButton onCreateTab={() => panel.current?.openTab()} />}
    >
      {toolOpen && <button onClick={() => setToolOpen(false)}>Close tool</button>}
      <BrowserPanel
        ref={panel}
        draftKey={`browser-workspace-${withTool}`}
        embedded
        isOpen={Boolean(activeTabId?.startsWith(BROWSER_DISPLAY_TAB_PREFIX))}
        width={520}
        initialTabs={tabs}
        retainedTargetIds={tabs.map(tab => tab.targetId)}
        activeTargetId={getBrowserPanelTargetId(activeTabId, targetId)}
        onClose={vi.fn()}
        onWidthChange={vi.fn()}
        onTabsChange={setTabs}
        onActiveTargetChange={selectTarget}
        onAddAnnotation={() => true}
        renderStartPage={navigate => (
          <button onClick={() => navigate('https://recent.example/docs')}>Recent page</button>
        )}
      />
    </CoworkDisplayPanel>
  );
}

describe('BrowserPanel embedded webview', () => {
  it('keeps a newly created workspace tab selected while opening a recent visit', async () => {
    const { container } = render(<BrowserWorkspaceHarness />);
    const firstGuest = container.querySelector('webview');
    fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
    expect(screen.getByRole('tab', { name: 'New tab' }).getAttribute('aria-selected')).toBe('true');
    const guests = [...container.querySelectorAll<HTMLElement>('webview')];
    expect(guests).toHaveLength(2);
    expect(guests[1].style.opacity).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Recent page' }));
    await waitFor(() => expect(loadUrl).toHaveBeenCalledWith('https://recent.example/docs'));
    expect(loadUrl.mock.instances.at(-1)).toBe(guests[1]);
    expect(guests[0]).toBe(firstGuest);
    expect(screen.getByRole('tab', { name: 'https://recent.example/docs' })
      .getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'First page' }).getAttribute('aria-selected')).toBe('false');
  });

  it('navigates the displayed fallback tab after another workspace tool closes', async () => {
    const { container } = render(<BrowserWorkspaceHarness withTool />);
    const guests = [...container.querySelectorAll<HTMLElement>('webview')];
    fireEvent.click(screen.getByRole('button', { name: 'Close tool' }));
    expect(screen.getByRole('tab', { name: 'New tab' }).getAttribute('aria-selected')).toBe('true');
    expect(guests[0].style.opacity).toBe('0');
    expect(guests[1].style.opacity).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Recent page' }));
    await waitFor(() => expect(loadUrl.mock.instances.at(-1)).toBe(guests[1]));
    Object.defineProperties(guests[1], {
      getURL: { value: () => 'https://recent.example/article' },
      getTitle: { value: () => 'Recent article' },
    });
    fireEvent(guests[1], Object.assign(new Event('did-navigate'), {
      url: 'https://recent.example/article', isMainFrame: true,
    }));
    fireEvent(guests[1], Object.assign(new Event('page-title-updated'), { title: 'Recent article' }));
    fireEvent(guests[1], new Event('did-stop-loading'));
    expect(screen.getByRole('tab', { name: 'Recent article' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'First page' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('combobox', { name: 'Browser address' }).getAttribute('title'))
      .toBe('https://recent.example/article');
  });

  it('uses the destination URL while a navigated page still has its bootstrap title', () => {
    expect(getBrowserTabDisplayTitle({ ...pageTab, title: 'about:blank' })).toBe(pageTab.url);
  });

  it('does not select another browser tab when replacing the active start page with a tool', async () => {
    let panel: BrowserPanelHandle | null = null;
    const onActiveTargetChange = vi.fn();
    const onTabsChange = vi.fn();
    render(
      <BrowserPanel
        ref={instance => {
          panel = instance;
        }}
        draftKey="replace-start-page"
        embedded
        isOpen
        width={520}
        initialTabs={[
          { id: 'blank', targetId: 'blank', title: '', url: 'about:blank' },
          { id: 'other', targetId: 'other', title: '', url: 'about:blank' },
        ]}
        activeTargetId="blank"
        onClose={vi.fn()}
        onWidthChange={vi.fn()}
        onTabsChange={onTabsChange}
        onActiveTargetChange={onActiveTargetChange}
        onAddAnnotation={() => true}
      />,
    );
    await waitFor(() => expect(onTabsChange).toHaveBeenCalled());
    onActiveTargetChange.mockClear();
    act(() => panel?.closeTab('blank', { preserveSelection: true }));
    await waitFor(() =>
      expect(onTabsChange).toHaveBeenLastCalledWith([
        expect.objectContaining({ targetId: 'other' }),
      ]),
    );
    expect(onActiveTargetChange).not.toHaveBeenCalled();
  });

  it('adds and selects a new start page from the workspace plus button', async () => {
    const initialTab: BrowserPanelTab = {
      id: 'first',
      targetId: 'first',
      title: '',
      url: 'about:blank',
    };
    function Workspace() {
      const panel = useRef<BrowserPanelHandle>(null);
      const [tabs, setTabs] = useState([initialTab]);
      const [activeTargetId, setActiveTargetId] = useState<string | null>('first');
      return (
        <CoworkDisplayPanel
          activeTabId={`browser:${activeTargetId}`}
          isOpen
          onClose={vi.fn()}
          tabs={tabs.map(tab => ({
            id: `browser:${tab.targetId}`,
            label: getBrowserTabDisplayTitle(tab),
            icon: <span />,
            onSelect: () => setActiveTargetId(tab.targetId),
          }))}
          actions={<NewDisplayTabButton onCreateTab={() => panel.current?.openTab()} />}
        >
          <BrowserPanel
            ref={panel}
            draftKey="new-tab-workspace"
            embedded
            isOpen
            width={520}
            initialTabs={[initialTab]}
            activeTargetId={activeTargetId}
            onClose={vi.fn()}
            onWidthChange={vi.fn()}
            onTabsChange={setTabs}
            onActiveTargetChange={setActiveTargetId}
            onAddAnnotation={() => true}
            renderStartPage={() => <div>Workspace tools</div>}
          />
        </CoworkDisplayPanel>
      );
    }
    render(<Workspace />);
    expect(screen.getAllByRole('tab', { name: 'New tab' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'New tab' }));

    const tabs = await screen.findAllByRole('tab', { name: 'New tab' });
    expect(tabs).toHaveLength(2);
    expect(tabs[0].getAttribute('aria-selected')).toBe('false');
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Workspace tools')).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Browser address' })),
    );
    fireEvent.click(tabs[0]);
    expect(screen.getAllByRole('tab')[0].getAttribute('aria-selected')).toBe('true');
  });

  it('opens a start-page link in the existing blank guest and updates its address', async () => {
    render(
      <BrowserPanelHarness
        draftKey="start-page-navigation"
        renderStartPage={navigate => (
          <button onClick={() => navigate('https://example.com/docs')}>Project docs</button>
        )}
      />,
    );
    expect(document.querySelectorAll('webview')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Record actions' })).toBeTruthy();
    expect(screen.queryByLabelText('Draw annotation')).toBeNull();
    expect(screen.queryByLabelText('Switch annotation tool')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Project docs' }));
    await waitFor(() => expect(loadUrl).toHaveBeenCalledWith('https://example.com/docs'));
    expect(document.querySelectorAll('webview')).toHaveLength(1);
    const address = screen.getByRole('combobox', { name: 'Browser address' }) as HTMLInputElement;
    expect(address.value).toBe('example.com');
    expect(address.title).toBe('https://example.com/docs');
    fireEvent.mouseDown(address, { button: 0 });
    expect(document.activeElement).toBe(address);
    expect(address.value).toBe('https://example.com/docs');
    expect(address.selectionStart).toBe(0);
    expect(address.selectionEnd).toBe(address.value.length);
    fireEvent.change(address, { target: { value: '中文搜索草稿' } });
    fireEvent.keyDown(address, { key: 'Escape', isComposing: true });
    expect(address.value).toBe('中文搜索草稿');
    expect(document.activeElement).toBe(address);
    fireEvent.keyDown(address, { key: 'Escape' });
    expect(address.value).toBe('example.com');
    expect(document.activeElement).not.toBe(address);
    expect(screen.queryByRole('button', { name: 'Project docs' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Record actions' })).toBeTruthy();
    expect(screen.getByLabelText('Add comment')).toBeTruthy();
    expect(screen.getByLabelText('Switch annotation tool')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('New tab'));

    expect(screen.getByRole('button', { name: 'Project docs' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Record actions' })).toBeTruthy();
    expect(screen.queryByTestId('browser-annotation-tool-group')).toBeNull();
  });

  it.each(['report.pdf', 'notes.txt', 'image.png'])(
    'reopens a recent local %s directly in the existing start-page guest',
    async fileName => {
      const url = `file:///C:/reports/${fileName}`;
      render(
        <BrowserPanelHarness
          draftKey={`native-recent-${fileName}`}
          renderStartPage={navigate => <button onClick={() => navigate(url)}>Recent file</button>}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Recent file' }));

      await waitFor(() => expect(loadUrl).toHaveBeenCalledWith(url));
      expect(createLocalHtmlPreview).not.toHaveBeenCalled();
      expect(document.querySelectorAll('webview')).toHaveLength(1);
      expect((screen.getByLabelText('Browser address') as HTMLInputElement).value).toBe(
        `C:\\reports\\${fileName}`,
      );
    },
  );

  it('does not mount the start page of a hidden browser panel', () => {
    const renderStartPage = vi.fn(() => <div>Start page</div>);
    render(
      <BrowserPanelHarness
        draftKey="hidden-start-page"
        isOpen={false}
        renderStartPage={renderStartPage}
      />,
    );
    expect(renderStartPage).not.toHaveBeenCalled();
  });

  it('keeps the first tab opened by a parent effect during initial mount', () => {
    function FirstOpen() {
      const panel = useRef<BrowserPanelHandle | null>(null);
      const pending = useRef(true);
      const [tabs, setTabs] = useState<BrowserPanelTab[]>([]);
      useEffect(() => {
        if (!pending.current || !panel.current) return;
        pending.current = false;
        panel.current.openTab();
      }, []);
      return (
        <BrowserPanelHarness
          panelRef={instance => {
            panel.current = instance;
          }}
          initialTabs={tabs}
          retainedTargetIds={tabs.map(tab => tab.targetId)}
          onTabsChange={setTabs}
        />
      );
    }
    const { container } = render(
      <StrictMode>
        <FirstOpen />
      </StrictMode>,
    );
    expect(container.querySelectorAll('webview')).toHaveLength(1);
  });

  beforeEach(() => {
    panelOpenTabListener = null;
    panelPdfDetectedListener = null;
    panelFaviconUpdatedListener = null;
    panelHttpAuthListener = null;
    agentInteractionListener = null;
    loadUrl.mockClear();
    reload.mockClear();
    setAudioMuted.mockClear();
    findInPage.mockClear();
    stopFind.mockClear();
    printPage.mockClear();
    setZoomFactor.mockClear();
    openDevTools.mockClear();
    guestSend.mockClear();
    listImportSources.mockClear();
    importData.mockClear();
    getClearDataSummary.mockClear();
    clearBrowsingData.mockClear();
    listHistory.mockReset().mockResolvedValue({ success: true, entries: [] });
    createLocalHtmlPreview.mockReset();
    openExternal.mockClear();
    openLocalHtmlExternal.mockClear();
    registerAgentTab.mockClear();
    recordingNetwork.mockReset();
    recordingNetwork.mockImplementation(async command => ({
      status: 'ready', recordingId: command.lease.recordingId, sequence: command.sequence, segmentId: 1,
    }));
    unregisterAgentTab.mockClear();
    setAgentActiveTab.mockClear();
    setUserInteractionState.mockClear();
    acknowledgeAgentInteraction.mockClear();
    respondToPanelHttpAuth.mockClear();
    i18nService.setLanguage('en', { persist: false });

    vi.stubGlobal('crypto', {
      randomUUID: vi.fn(() => `browser-tab-${++nextId}`),
    });
    vi.stubGlobal(
      'ResizeObserver',
      class ResizeObserver {
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    defineWebviewMethod('canGoBack', () => false);
    defineWebviewMethod('canGoForward', () => false);
    defineWebviewMethod('getTitle', () => '');
    defineWebviewMethod('getURL', function (this: HTMLElement) {
      return this.getAttribute('src') ?? 'about:blank';
    });
    defineWebviewMethod('getWebContentsId', () => 7);
    defineWebviewMethod('goBack', vi.fn());
    defineWebviewMethod('goForward', vi.fn());
    defineWebviewMethod('loadURL', loadUrl);
    defineWebviewMethod('reload', reload);
    defineWebviewMethod('isAudioMuted', () => false);
    defineWebviewMethod('setAudioMuted', setAudioMuted);
    defineWebviewMethod('findInPage', findInPage);
    defineWebviewMethod('stopFindInPage', stopFind);
    defineWebviewMethod('print', printPage);
    defineWebviewMethod('getZoomFactor', () => 1);
    defineWebviewMethod('setZoomFactor', setZoomFactor);
    defineWebviewMethod('openDevTools', openDevTools);
    defineWebviewMethod('send', guestSend);
    defineWebviewMethod('capturePage', vi.fn());

    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: {
        shortcuts: { onAction: () => vi.fn() },
        browser: {
          listHistory,
          setRecordingLease: vi.fn().mockResolvedValue(true),
          recordingNetwork,
          createLocalHtmlPreview,
          registerAgentTab,
          unregisterAgentTab,
          setAgentActiveTab,
          setUserInteractionState,
          acknowledgeAgentInteraction,
          onPanelOpenTab: (listener: PanelOpenTabListener) => {
            panelOpenTabListener = listener;
            return () => {
              if (panelOpenTabListener === listener) panelOpenTabListener = null;
            };
          },
          onPanelPdfDetected: (listener: PanelPdfDetectedListener) => {
            panelPdfDetectedListener = listener;
            return () => {
              if (panelPdfDetectedListener === listener) panelPdfDetectedListener = null;
            };
          },
          onPanelFaviconUpdated: (listener: (event: BrowserPanelFaviconUpdatedEvent) => void) => {
            panelFaviconUpdatedListener = listener;
            return () => {
              if (panelFaviconUpdatedListener === listener) panelFaviconUpdatedListener = null;
            };
          },
          onPanelHttpAuthRequest: (listener: PanelHttpAuthListener) => {
            panelHttpAuthListener = listener;
            return () => {
              if (panelHttpAuthListener === listener) panelHttpAuthListener = null;
            };
          },
          respondToPanelHttpAuth,
          onPanelHttpAuthDismissed: (listener: typeof panelHttpAuthDismissedListener) => {
            panelHttpAuthDismissedListener = listener;
            return () => {
              panelHttpAuthDismissedListener = null;
            };
          },
          onAgentInteractionState: (listener: (event: BrowserAgentInteractionState) => void) => {
            agentInteractionListener = listener;
            return () => {
              if (agentInteractionListener === listener) agentInteractionListener = null;
            };
          },
          listImportSources,
          importData,
          getClearDataSummary,
          clearBrowsingData,
        },
        shell: {
          openExternal,
          openLocalHtmlExternal,
        },
      },
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: vi.fn().mockResolvedValue(''),
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  it('keeps the agent tab registration stable across ordinary rerenders', async () => {
    const view = render(<BrowserPanelHarness />);
    await waitFor(() => expect(registerAgentTab).toHaveBeenCalledTimes(1));
    const unregisterCount = unregisterAgentTab.mock.calls.length;

    view.rerender(<BrowserPanelHarness isOpen={false} />);

    expect(registerAgentTab).toHaveBeenCalledTimes(1);
    expect(unregisterAgentTab).toHaveBeenCalledTimes(unregisterCount);
  });

  it('does not reselect the visible tab for the Agent on subsequent page loads', () => {
    const { container } = render(<BrowserPanelHarness draftKey="agent-target-page-load" initialTabs={[pageTab]} />);
    const guest = container.querySelector('webview')!;
    expect(setAgentActiveTab).toHaveBeenCalledWith(expect.objectContaining({ targetId: pageTab.targetId }));
    setAgentActiveTab.mockClear();

    for (const name of ['did-start-loading', 'dom-ready', 'did-stop-loading']) {
      fireEvent(guest, new Event(name));
    }

    expect(setAgentActiveTab).not.toHaveBeenCalled();
  });

  it('keeps browser event subscriptions while hidden and releases them on unmount', () => {
    const browserSubscriptions = () => [
      panelOpenTabListener,
      panelPdfDetectedListener,
      panelFaviconUpdatedListener,
      panelHttpAuthListener,
      panelHttpAuthDismissedListener,
      agentInteractionListener,
    ];
    const view = render(<BrowserPanelHarness />);
    const subscriptions = browserSubscriptions();
    for (const subscription of subscriptions) expect(subscription).toBeTypeOf('function');

    view.rerender(<BrowserPanelHarness isOpen={false} />);
    expect(browserSubscriptions()).toEqual(subscriptions);

    view.unmount();
    for (const subscription of browserSubscriptions()) expect(subscription).toBeNull();
  });

  it('preserves the live page through home, temporary and canonical conversation layouts', async () => {
    const homeKey = `layout-home-${++nextId}`;
    const tempKey = `temp-layout-${++nextId}`;
    const sessionKey = `layout-session-${++nextId}`;
    const guestIds = new WeakMap<HTMLElement, number>();
    let nextGuestId = 7;
    defineWebviewMethod('getWebContentsId', function (this: HTMLElement) {
      if (!guestIds.has(this)) guestIds.set(this, nextGuestId++);
      return guestIds.get(this)!;
    });
    const panels = (draftKey: string) => [
      <BrowserPanelHarness
        key="retained-page-runtime"
        draftKey={draftKey}
        embedded
        isOpen={!draftKey.startsWith('temp-')}
        keepVisible={draftKey.startsWith('temp-')}
        initialTabs={[pageTab]}
      />,
    ];
    const view = render(homeRuntimePanelChildren(React, panels(homeKey)));
    const guest = view.container.querySelector('webview')!;
    const unsavedInput = document.createElement('input');
    unsavedInput.value = 'Unsubmitted page content';
    guest.appendChild(unsavedInput);
    const nativePageState = { revision: 42 };
    Object.assign(guest, { nativePageState });
    await waitFor(() => expect(registerAgentTab).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: homeKey, targetId: pageTab.targetId, webContentsId: 7 }),
    ));
    const removedNodes: Node[] = [];
    const collectRemovedNodes = (records: MutationRecord[]) => {
      removedNodes.push(...records.flatMap(record => [...record.removedNodes]));
    };
    const observer = new MutationObserver(collectRemovedNodes);
    observer.observe(view.container, { childList: true, subtree: true });
    onTestFinished(() => observer.disconnect());
    const expectGuestStayedAttached = () => {
      collectRemovedNodes(observer.takeRecords());
      expect(removedNodes.splice(0).some(node => node === guest || node.contains(guest))).toBe(false);
    };

    for (const [fromKey, toKey] of [[homeKey, tempKey], [tempKey, sessionKey]]) {
      promoteBrowserPanelTabs(fromKey, toKey);
      view.rerender(sessionRuntimePanelChildren(React, panels(toKey)));

      expectGuestStayedAttached();
      expect(view.container.querySelector('webview')).toBe(guest);
      expect(guest.contains(unsavedInput)).toBe(true);
      expect(unsavedInput.value).toBe('Unsubmitted page content');
      expect((guest as HTMLElement & { nativePageState: unknown }).nativePageState).toBe(nativePageState);
      const temporary = toKey === tempKey;
      const panel = view.container.querySelector('aside')!;
      expect(panel.style.opacity).toBe('1');
      expect(guest.style.opacity).toBe('1');
      expect(panel.style.pointerEvents).toBe(temporary ? 'none' : '');
      expect(guest.style.pointerEvents).toBe(temporary ? 'none' : '');
      expect(panel.hasAttribute('inert')).toBe(temporary);
      expect(guest.hasAttribute('inert')).toBe(temporary);
      expect(guest.tabIndex).toBe(temporary ? -1 : 0);
      expect(unregisterAgentTab).toHaveBeenCalledWith({ sessionId: fromKey, targetId: pageTab.targetId });
      expect(registerAgentTab).toHaveBeenLastCalledWith(
        expect.objectContaining({ sessionId: toKey, targetId: pageTab.targetId, webContentsId: 7 }),
      );
      expect(loadUrl).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
    }
    expect(registerAgentTab).toHaveBeenCalledTimes(3);
    expect(unregisterAgentTab).toHaveBeenCalledTimes(2);

    view.rerender(homeRuntimePanelChildren(React, panels(sessionKey)));
    expectGuestStayedAttached();
    expect(view.container.querySelector('webview')).toBe(guest);
    expect(unsavedInput.value).toBe('Unsubmitted page content');
    expect(loadUrl).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    const nextHomeKey = `layout-next-home-${++nextId}`;
    view.rerender(homeRuntimePanelChildren(React, [
      ...panels(sessionKey),
      <BrowserPanelHarness
        key="next-home-runtime"
        draftKey={nextHomeKey}
        embedded
        initialTabs={[pageTab]}
      />,
    ]));
    expectGuestStayedAttached();
    const guests = view.container.querySelectorAll('webview');
    expect(guests).toHaveLength(2);
    expect(guests[0]).toBe(guest);
    expect(guests[1]).not.toBe(guest);
    expect(guests[1].querySelector('input')).toBeNull();
    expect(registerAgentTab).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: nextHomeKey, webContentsId: 8 }),
    );
    expect(unregisterAgentTab).not.toHaveBeenCalledWith(
      { sessionId: sessionKey, targetId: pageTab.targetId },
    );
  });

  it('keeps only the selected page visible during promotion without enabling its input', () => {
    const props = {
      draftKey: `temp-visible-pages-${++nextId}`,
      embedded: true,
      isOpen: false,
      initialTabs: [
        pageTab,
        { ...pageTab, id: 'other-page', targetId: 'other-page', url: 'https://example.org' },
      ],
    };
    const view = render(<BrowserPanelHarness {...props} keepVisible />);
    const guests = [...view.container.querySelectorAll('webview')];
    expect(guests.map(guest => guest.style.opacity)).toEqual(['1', '0']);
    expect(guests.every(guest => guest.hasAttribute('inert'))).toBe(true);
    expect(guests.every(guest => guest.tabIndex === -1 && guest.style.pointerEvents === 'none')).toBe(true);

    view.rerender(<BrowserPanelHarness {...props} keepVisible={false} />);
    expect([...view.container.querySelectorAll('webview')]).toEqual(guests);
    expect(guests.map(guest => guest.style.opacity)).toEqual(['0', '0']);
    expect(view.container.querySelector('aside')!.style.opacity).toBe('0');
    expect(loadUrl).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it.each(['canGoBack', 'canGoForward'])(
    'survives an unavailable guest during %s and recovers on dom-ready',
    method => {
      let available = true;
      defineWebviewMethod(method, () => {
        if (!available) throw new Error('The WebView must be attached to the DOM');
        return true;
      });
      const view = render(<BrowserPanelHarness draftKey="navigation-draft" />);
      const webview = view.container.querySelector('webview')!;
      const label = i18nService.t(
        method === 'canGoBack' ? 'browserPanelBack' : 'browserPanelForward',
      );
      expect((screen.getByLabelText(label) as HTMLButtonElement).disabled).toBe(true);
      fireEvent(webview, new Event('dom-ready'));
      expect((screen.getByLabelText(label) as HTMLButtonElement).disabled).toBe(false);

      available = false;
      view.rerender(<BrowserPanelHarness draftKey="navigation-session" />);
      expect((screen.getByLabelText(label) as HTMLButtonElement).disabled).toBe(true);

      available = true;
      fireEvent(webview, new Event('dom-ready'));
      expect((screen.getByLabelText(label) as HTMLButtonElement).disabled).toBe(false);
      const navigate = vi.fn(() => {
        throw new Error('guest detached after render');
      });
      defineWebviewMethod(method === 'canGoBack' ? 'goBack' : 'goForward', navigate);
      fireEvent.click(screen.getByLabelText(label));
      expect(navigate).toHaveBeenCalledOnce();
      expect(view.container.querySelector('webview')).toBe(webview);
    },
  );

  it('dismisses the Back tooltip when the pointer moves from the toolbar into the tooltip', async () => {
    render(<BrowserPanelHarness draftKey="tooltip-hover" embedded initialTabs={[pageTab]} />);
    const back = screen.getByRole('button', { name: 'Back' });
    const trigger = back.parentElement!;

    fireEvent.mouseEnter(trigger);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent).toBe('Back');

    fireEvent.mouseOut(trigger, { relatedTarget: tooltip });

    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('dismisses the Back tooltip on leaving after a navigation click and another hover', async () => {
    defineWebviewMethod('canGoBack', () => true);
    const navigate = vi.fn();
    defineWebviewMethod('goBack', navigate);
    const { container } = render(
      <BrowserPanelHarness draftKey="tooltip-navigation" embedded initialTabs={[pageTab]} />,
    );
    const guest = container.querySelector('webview')!;
    fireEvent(guest, new Event('dom-ready'));
    const back = screen.getByRole('button', { name: 'Back' });
    const trigger = back.parentElement!;

    fireEvent.mouseEnter(trigger);
    act(() => back.focus());
    fireEvent.click(back);
    fireEvent.mouseLeave(trigger, { relatedTarget: guest });
    expect(navigate).toHaveBeenCalledOnce();

    fireEvent.mouseEnter(trigger);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Back');

    fireEvent.mouseLeave(trigger, { relatedTarget: guest });

    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('registers a delayed webview with the promoted session instead of a stale draft key', async () => {
    let guestReady = false;
    defineWebviewMethod('getWebContentsId', () => {
      if (!guestReady) throw new Error('guest is not ready');
      return 7;
    });
    const view = render(<BrowserPanelHarness draftKey="home-draft" />);
    expect(registerAgentTab).not.toHaveBeenCalled();

    view.rerender(<BrowserPanelHarness draftKey="canonical-session" />);
    guestReady = true;
    fireEvent(view.container.querySelector('webview')!, new Event('dom-ready'));

    await waitFor(() => expect(registerAgentTab).toHaveBeenCalledTimes(1));
    expect(registerAgentTab).toHaveBeenCalledWith({
      sessionId: 'canonical-session',
      targetId: expect.any(String),
      webContentsId: 7,
      profile: 'embedded',
    });
    expect(
      registerAgentTab.mock.calls.some(([registration]) => registration.sessionId === 'home-draft'),
    ).toBe(false);
  });

  it('creates and registers an agent-provided tab on the first render', async () => {
    const initialTab: BrowserPanelTab = {
      id: 'embedded-agent-tab',
      targetId: 'embedded-agent-tab',
      title: '',
      url: 'https://www.hao123.com/',
    };
    const { container } = render(
      <BrowserPanelHarness
        draftKey="agent-session"
        embedded
        initialTabs={[initialTab]}
        retainedTargetIds={[initialTab.targetId]}
      />,
    );

    const webview = container.querySelector('webview');
    expect(webview?.getAttribute('src')).toBe(initialTab.url);
    expect(webview?.getAttribute('plugins')).toBe('true');
    await waitFor(() =>
      expect(registerAgentTab).toHaveBeenCalledWith({
        sessionId: 'agent-session',
        targetId: initialTab.targetId,
        webContentsId: 7,
        profile: 'embedded',
      }),
    );
  });

  it.each([
    'https://example.com/report.pdf',
    'https://arxiv.org/pdf/2609.20859',
    'file:///C:/project/report.pdf#page=2',
  ])('keeps the original Chromium guest after a PDF response for %s', async url => {
    const navigationBarVisible = !url.startsWith('file:');
    const { container } = render(
      <BrowserPanelHarness
        draftKey={`native-pdf-${url}`}
        navigationBarVisible={navigationBarVisible}
        initialTabs={[{ id: 'pdf-tab', targetId: 'pdf-tab', title: '', url }]}
        retainedTargetIds={['pdf-tab']}
      />,
    );
    const webview = container.querySelector('webview')!;
    expect(webview.getAttribute('src')).toBe(url);
    expect(webview.getAttribute('plugins')).toBe('true');
    fireEvent(webview, new Event('dom-ready'));
    await waitFor(() => expect(panelPdfDetectedListener).not.toBeNull());
    act(() => panelPdfDetectedListener?.({ url, guestId: 7 }));
    if (navigationBarVisible) {
      fireEvent.click(screen.getByLabelText('More browser options'));
      const print = screen.getByRole('menuitem', { name: 'Print' }) as HTMLButtonElement;
      expect(print.disabled).toBe(true);
      expect(print.title).toBe(i18nService.t('browserPdfUseToolbar'));
      for (const name of ['Find in page', i18nService.t('browserMenuScreenshot')]) {
        expect((screen.getByRole('menuitem', { name }) as HTMLButtonElement).disabled).toBe(false);
      }
      fireEvent.keyDown(screen.getByRole('menu', { name: 'Browser menu' }), { key: 'Escape' });
      fireEvent.click(screen.getByLabelText(i18nService.t('browserPanelReload')));
    } else {
      for (const label of [
        'Browser address',
        'More browser options',
        i18nService.t('browserPanelBack'),
        i18nService.t('browserPanelForward'),
        i18nService.t('browserPanelReload'),
      ]) {
        expect(screen.queryByLabelText(label)).toBeNull();
      }
      fireEvent.keyDown(webview, { key: 'w', ctrlKey: true });
      expect(container.querySelector('webview')).toBe(webview);
      for (const action of ['new-tab', 'close-tab', 'reopen-tab', 'next-tab', 'previous-tab']) {
        const tabCommand = new Event('ipc-message');
        Object.assign(tabCommand, { channel: 'justdo-browser-command', args: [action] });
        fireEvent(webview, tabCommand);
        expect([...container.querySelectorAll('webview')]).toEqual([webview]);
      }
      const command = new Event('ipc-message');
      Object.assign(command, { channel: 'justdo-browser-command', args: ['reload'] });
      fireEvent(webview, command);
    }
    expect(reload).toHaveBeenCalledOnce();
    expect(printPage).not.toHaveBeenCalled();
    expect(container.querySelector('webview')).toBe(webview);
  });

  it.each([
    'https://example.com/report.pdf',
    'https://arxiv.org/pdf/2609.20859',
    'https://export.arxiv.org/pdf/2609.20859',
    'https://example.com/search?q=report.pdf',
  ])('does not infer a PDF from its URL before response detection: %s', url => {
    render(
      <BrowserPanelHarness
        draftKey={`unconfirmed-pdf-${url}`}
        initialTabs={[{ id: 'unconfirmed-pdf', targetId: 'unconfirmed-pdf', title: '', url }]}
        retainedTargetIds={['unconfirmed-pdf']}
      />,
    );

    fireEvent.click(screen.getByLabelText('More browser options'));
    expect((screen.getByRole('menuitem', { name: 'Print' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('clears PDF response detection when a new document starts loading at the same URL', async () => {
    const url = 'https://example.com/report.pdf';
    const { container } = render(
      <BrowserPanelHarness
        draftKey="reloaded-pdf-response"
        initialTabs={[{ id: 'reloaded-pdf', targetId: 'reloaded-pdf', title: '', url }]}
        retainedTargetIds={['reloaded-pdf']}
      />,
    );
    const webview = container.querySelector('webview')!;
    await waitFor(() => expect(panelPdfDetectedListener).not.toBeNull());
    act(() => panelPdfDetectedListener?.({ url, guestId: 7 }));
    fireEvent.click(screen.getByLabelText('More browser options'));
    expect((screen.getByRole('menuitem', { name: 'Print' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Browser menu' }), { key: 'Escape' });

    fireEvent(webview, new Event('did-start-loading'));
    fireEvent.click(screen.getByLabelText('More browser options'));
    expect((screen.getByRole('menuitem', { name: 'Print' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('recognizes a PDF response without replacing its Chromium guest', async () => {
    const url = 'https://documents.example.test/download?id=42';
    const { container } = render(
      <BrowserPanelHarness
        draftKey="pdf-response-session"
        initialTabs={[{ id: 'pdf-response', targetId: 'pdf-response', title: '', url }]}
        retainedTargetIds={['pdf-response']}
      />,
    );
    const webview = container.querySelector('webview')!;
    await waitFor(() => expect(panelPdfDetectedListener).not.toBeNull());
    act(() => panelPdfDetectedListener?.({ url, guestId: 7 }));
    fireEvent.click(screen.getByLabelText('More browser options'));
    expect((screen.getByRole('menuitem', { name: 'Print' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(container.querySelector('webview')).toBe(webview);
    expect(webview.getAttribute('src')).toBe(url);
  });

  it.each(['https://example.com/report.pdf', 'https://documents.example.test/download?id=42'])(
    'preserves a confirmed PDF across same-document fragment navigation: %s',
    async url => {
      const { container } = render(
        <BrowserPanelHarness
          draftKey={`pdf-fragment-navigation-${url}`}
          initialTabs={[{ id: 'pdf-fragment', targetId: 'pdf-fragment', title: '', url }]}
          retainedTargetIds={['pdf-fragment']}
        />,
      );
      const webview = container.querySelector('webview')!;
      await waitFor(() => expect(panelPdfDetectedListener).not.toBeNull());
      act(() => panelPdfDetectedListener?.({ url, guestId: 7 }));

      const navigation = new Event('did-navigate-in-page');
      Object.assign(navigation, { url: `${url}#page=2`, isMainFrame: true });
      fireEvent(webview, navigation);

      fireEvent.click(screen.getByLabelText('More browser options'));
      expect((screen.getByRole('menuitem', { name: 'Print' }) as HTMLButtonElement).disabled).toBe(
        true,
      );
      expect(container.querySelector('webview')).toBe(webview);
    },
  );

  it.each(['https://example.com/report.pdf', 'https://documents.example.test/download?id=42'])(
    'matches a PDF response to a document opened with a fragment: %s',
    async url => {
      render(
        <BrowserPanelHarness
          draftKey={`pdf-response-fragment-${url}`}
          initialTabs={[
            { id: 'pdf-fragment', targetId: 'pdf-fragment', title: '', url: `${url}#page=2` },
          ]}
          retainedTargetIds={['pdf-fragment']}
        />,
      );
      await waitFor(() => expect(panelPdfDetectedListener).not.toBeNull());
      act(() => panelPdfDetectedListener?.({ url, guestId: 7 }));

      fireEvent.click(screen.getByLabelText('More browser options'));
      expect((screen.getByRole('menuitem', { name: 'Print' }) as HTMLButtonElement).disabled).toBe(
        true,
      );
    },
  );

  it('does not apply a PDF response for a different query to the current document', async () => {
    render(
      <BrowserPanelHarness
        draftKey="different-pdf-query"
        initialTabs={[
          {
            id: 'different-pdf-query',
            targetId: 'different-pdf-query',
            title: '',
            url: 'https://documents.example.test/download?id=43#page=2',
          },
        ]}
        retainedTargetIds={['different-pdf-query']}
      />,
    );
    await waitFor(() => expect(panelPdfDetectedListener).not.toBeNull());
    act(() =>
      panelPdfDetectedListener?.({
        url: 'https://documents.example.test/download?id=42',
        guestId: 7,
      }),
    );

    fireEvent.click(screen.getByLabelText('More browser options'));
    expect((screen.getByRole('menuitem', { name: 'Print' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('retains native PDF guests when switching tabs', () => {
    const { container } = render(
      <BrowserPanelHarness
        draftKey="retained-pdfs"
        initialTabs={[
          {
            id: 'first',
            targetId: 'first',
            title: 'First PDF',
            url: 'https://example.com/first.pdf',
          },
          {
            id: 'second',
            targetId: 'second',
            title: 'Second PDF',
            url: 'file:///C:/project/second.pdf',
          },
        ]}
        retainedTargetIds={['first', 'second']}
      />,
    );
    const webviews = [...container.querySelectorAll<HTMLElement>('webview')];
    expect(webviews).toHaveLength(2);
    fireEvent.click(screen.getByRole('tab', { name: 'Second PDF' }));
    fireEvent.click(screen.getByRole('tab', { name: 'First PDF' }));
    expect([...container.querySelectorAll('webview')]).toEqual(webviews);
    expect(reload).not.toHaveBeenCalled();
    expect(webviews[0].style.opacity).toBe('1');
    expect(webviews[1].style.opacity).toBe('0');
  });

  it('registers as soon as a delayed webview attaches without waiting for page readiness', async () => {
    let guestAttached = false;
    defineWebviewMethod('getWebContentsId', () => {
      if (!guestAttached) throw new Error('guest is not attached');
      return 7;
    });
    const view = render(<BrowserPanelHarness />);
    expect(registerAgentTab).not.toHaveBeenCalled();

    guestAttached = true;
    fireEvent(view.container.querySelector('webview')!, new Event('did-attach'));

    await waitFor(() => expect(registerAgentTab).toHaveBeenCalledTimes(1));
  });

  it('uses the source file path as the user-facing address for local HTML', () => {
    expect(
      getBrowserTabAddress({
        id: 'local-preview',
        targetId: 'local-preview',
        title: 'Report',
        url: 'http://127.0.0.1:43128/token/report.html#summary',
        sourcePreviewUrl: 'http://127.0.0.1:43128/token/report.html',
        sourceFilePath: 'C:\\reports\\report.html',
      }),
    ).toBe('C:\\reports\\report.html');

    expect(
      getBrowserTabAddress({
        id: 'local-preview',
        targetId: 'local-preview',
        title: 'Details',
        url: 'http://127.0.0.1:43128/token/chapters/%E8%AF%A6%E6%83%85.html',
        sourcePreviewUrl: 'http://127.0.0.1:43128/token/report.html',
        sourceFilePath: 'C:\\reports\\report.html',
        sourcePreviewRootUrl: 'http://127.0.0.1:43128/token/',
        sourceRootPath: 'C:\\reports',
      }),
    ).toBe('C:\\reports\\chapters\\详情.html');

    expect(
      getBrowserTabAddress({
        id: 'local-preview',
        targetId: 'local-preview',
        title: 'Report',
        url: 'http://127.0.0.1:43128/token/',
        sourcePreviewUrl: 'http://127.0.0.1:43128/token/report.html',
        sourceFilePath: 'C:\\reports\\report.html',
        sourcePreviewRootUrl: 'http://127.0.0.1:43128/token/',
        sourceRootPath: 'C:\\reports',
      }),
    ).toBe('C:\\reports\\report.html');

    expect(
      getBrowserTabAddress({
        id: 'local-preview',
        targetId: 'local-preview',
        title: 'Report dashboard',
        url: 'http://127.0.0.1:43128/dashboard',
        sourcePreviewUrl: 'http://127.0.0.1:43128/token/report.html',
        sourceFilePath: 'C:\\reports\\report.html',
        sourcePreviewRootUrl: 'http://127.0.0.1:43128/token/',
        sourceRootPath: 'C:\\reports',
      }),
    ).toBe('C:\\reports\\report.html');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const name of [
      'canGoBack',
      'canGoForward',
      'getTitle',
      'getURL',
      'getWebContentsId',
      'goBack',
      'goForward',
      'loadURL',
      'reload',
      'isAudioMuted',
      'setAudioMuted',
      'findInPage',
      'stopFindInPage',
      'print',
      'getZoomFactor',
      'setZoomFactor',
      'openDevTools',
      'send',
      'capturePage',
    ]) {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
    }
    delete (window as unknown as { electron?: unknown }).electron;
  });

  it('shows a browser-style start page for a blank tab and focuses the address bar', () => {
    const { container } = render(<BrowserPanelHarness />);

    expect(screen.getByText('Start browsing')).toBeTruthy();
    expect(screen.getByText('Search or enter an address to open a page')).toBeTruthy();
    const activeTab = container.querySelector('[data-browser-tab-id]');
    expect(activeTab?.textContent).toContain('New tab');
    expect(activeTab?.textContent).not.toContain('about:blank');
    expect(screen.getByRole('button', { name: 'Record actions' })).toBeTruthy();
    expect(screen.queryByTestId('browser-annotation-tool-group')).toBeNull();
    expect(screen.getByLabelText('More browser options')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Focus the address bar'));
    expect(document.activeElement).toBe(screen.getByLabelText('Browser address'));
  });

  it('keeps idle blank pages free of task controls while checking for an existing hold', async () => {
    const config = configService.getConfig();
    vi.spyOn(configService, 'getConfig').mockReturnValue({ ...config, browserMode: 'embedded' });
    const intervention = vi.fn().mockResolvedValue({ success: true, value: null });
    window.electron.browser.intervention = intervention;
    const stop = vi.fn(async () => true);
    render(
      <BrowserPanelHarness
        draftKey="blank-task"
        embedded
        initialTabs={[{ id: 'blank', targetId: 'blank', title: '', url: 'about:blank' }]}
        onStopTask={stop}
        onContinueTask={async () => 'sent'}
      />,
    );
    expect(screen.queryByTestId('browser-intervention-bar')).toBeNull();
    expect(screen.queryByTestId('browser-agent-interaction-lock')).toBeNull();
    await waitFor(() =>
      expect(intervention).toHaveBeenCalledWith(expect.objectContaining({ action: 'read' })),
    );
    expect(stop).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Browser address'), {
      target: { value: 'example.com' },
    });
    expect(screen.getByLabelText('Browser address')).toHaveProperty('value', 'example.com');
  });

  it('preserves manual notes and the continue action when switching to a blank tab', async () => {
    const config = configService.getConfig();
    vi.spyOn(configService, 'getConfig').mockReturnValue({ ...config, browserMode: 'embedded' });
    window.electron.browser.intervention = vi.fn().mockResolvedValue({
      success: true,
      value: { token: 'hold', targetId: 'manual-page', phase: 'manual', stopConfirmed: true },
    });
    render(
      <BrowserPanelHarness
        draftKey="manual-tab-change"
        initialTabs={[
          { id: 'manual-page', targetId: 'manual-page', title: '', url: 'https://example.com' },
        ]}
        onStopTask={async () => true}
        onContinueTask={async () => 'sent'}
      />,
    );
    const note = await screen.findByRole('textbox', { name: 'Optional note, e.g. signed in' });
    fireEvent.change(note, { target: { value: 'Finished signing in' } });
    fireEvent.click(screen.getByLabelText('New tab'));
    expect(screen.getByRole('textbox', { name: 'Optional note, e.g. signed in' })).toHaveProperty(
      'value',
      'Finished signing in',
    );
    expect(screen.getByRole('button', { name: 'Done, continue task' })).toHaveProperty(
      'disabled',
      false,
    );
  });

  it('shows intervention only for the active embedded page, even when Chrome is the default', async () => {
    const config = configService.getConfig();
    vi
      .spyOn(configService, 'getConfig')
      .mockReturnValue({ ...config, browserMode: 'user', browserDefaultTarget: 'chrome' });
    window.electron.browser.intervention = vi
      .fn()
      .mockResolvedValue({ success: true, value: null });
    const { container } = render(
      <BrowserPanelHarness
        draftKey="intervention-session"
        embedded
        initialTabs={[{ id: 'page', targetId: 'page', title: '', url: 'https://example.com' }]}
        onStopTask={async () => true}
        onContinueTask={async () => 'sent'}
      />,
    );
    expect(container.querySelectorAll('webview')).toHaveLength(1);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('browser-intervention-bar')).toBeNull();
    act(() =>
      agentInteractionListener?.({ sessionId: 'other-session', targetId: 'page', busy: true }),
    );
    expect(screen.queryByTestId('browser-intervention-bar')).toBeNull();
    act(() =>
      agentInteractionListener?.({
        sessionId: 'intervention-session',
        targetId: 'other-page',
        busy: true,
      }),
    );
    expect(screen.queryByTestId('browser-intervention-bar')).toBeNull();
    act(() =>
      agentInteractionListener?.({
        sessionId: 'intervention-session',
        targetId: 'page',
        busy: true,
      }),
    );
    expect(screen.getByRole('button', { name: 'Stop task and interact manually' })).toBeTruthy();
    act(() =>
      agentInteractionListener?.({
        sessionId: 'intervention-session',
        targetId: 'page',
        busy: false,
      }),
    );
    expect(screen.queryByTestId('browser-intervention-bar')).toBeNull();
    expect(container.querySelectorAll('webview')).toHaveLength(1);
  });

  it('creates a requested agent target beside an existing page only once', async () => {
    let panelHandle: BrowserPanelHandle | null = null;
    let latestTabs: BrowserPanelTab[] = [];
    const { container } = render(
      <BrowserPanelHarness
        draftKey="agent-open-existing"
        embedded
        initialTabs={[
          { id: 'existing', targetId: 'existing', title: '', url: 'https://one.example' },
        ]}
        onTabsChange={tabs => {
          latestTabs = tabs;
        }}
        panelRef={instance => {
          panelHandle = instance;
        }}
      />,
    );
    act(() => {
      panelHandle?.openTab('https://two.example', { targetId: 'requested', profile: 'embedded' });
      panelHandle?.openTab('https://two.example', { targetId: 'requested', profile: 'embedded' });
    });
    await waitFor(() =>
      expect(latestTabs.map(tab => tab.targetId)).toEqual(['existing', 'requested']),
    );
    expect(container.querySelectorAll('webview')).toHaveLength(2);
  });

  it('reports rejected creation at capacity without selecting a nonexistent guest', () => {
    let config = { ...configService.getConfig(), browserTabLimit: 8 };
    vi.spyOn(configService, 'getConfig').mockImplementation(() => config);
    let panelHandle: BrowserPanelHandle | null = null;
    const initialTabs = Array.from({ length: 8 }, (_, index) => ({
      id: `page-${index}`,
      targetId: `page-${index}`,
      title: '',
      url: `https://example.com/${index}`,
    }));
    const onTabsChange = vi.fn();
    const { container } = render(
      <BrowserPanelHarness
        embedded
        initialTabs={initialTabs}
        draftKey="agent-open-capacity"
        onTabsChange={onTabsChange}
        panelRef={instance => {
          panelHandle = instance;
        }}
      />,
    );
    onTabsChange.mockClear();
    act(() => {
      expect(panelHandle?.openTab('https://example.com/overflow', { targetId: 'overflow' })).toBe(
        false,
      );
      expect(panelHandle?.openTab('https://example.com/0', { targetId: 'page-0' })).toBe(true);
    });
    expect(container.querySelectorAll('webview')).toHaveLength(8);
    expect(onTabsChange).not.toHaveBeenCalled();

    act(() => {
      config = { ...config, browserTabLimit: 12 };
      window.dispatchEvent(new CustomEvent('config-updated'));
      expect(panelHandle?.openTab('https://example.com/ninth', { targetId: 'ninth' })).toBe(true);
    });
    expect(container.querySelectorAll('webview')).toHaveLength(9);

    act(() => {
      config = { ...config, browserTabLimit: 2 };
      window.dispatchEvent(new CustomEvent('config-updated'));
      expect(panelHandle?.openTab('https://example.com/overflow', { targetId: 'overflow' })).toBe(
        false,
      );
      expect(panelHandle?.openTab('https://example.com/0', { targetId: 'page-0' })).toBe(true);
    });
    expect(container.querySelectorAll('webview')).toHaveLength(9);
  });

  it('reports user popup rejection but keeps Agent capacity rejection quiet', () => {
    vi.spyOn(configService, 'getConfig').mockReturnValue({ ...configService.getConfig(), browserTabLimit: 1 });
    let panel: BrowserPanelHandle | null = null;
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    const { container } = render(<BrowserPanelHarness initialTabs={[pageTab]} panelRef={value => { panel = value; }} />);
    act(() => { expect(panel?.openTab('https://agent.example', { notifyOnCapacity: false })).toBe(false); });
    expect(dispatch.mock.calls.filter(([event]) => event.type === BROWSER_TAB_CAPACITY_EVENT)).toHaveLength(0);
    act(() => panelOpenTabListener?.({ url: 'https://popup.example' }));
    expect(dispatch.mock.calls.filter(([event]) => event.type === BROWSER_TAB_CAPACITY_EVENT)).toHaveLength(1);
    expect(container.querySelectorAll('webview')).toHaveLength(1);
  });

  it('keeps a background member popup at capacity quiet while preserving user popup feedback', () => {
    vi.spyOn(configService, 'getConfig').mockReturnValue({
      ...configService.getConfig(),
      browserTabLimit: 2,
    });
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    const { container } = render(
      <BrowserPanelHarness
        initialTabs={[
          pageTab,
          { ...pageTab, id: 'member', targetId: 'member', resourceSessionId: 'member-resource' },
        ]}
      />,
    );
    const guests = [...container.querySelectorAll('webview')];
    Object.defineProperty(guests[1], 'getWebContentsId', { value: () => 8 });
    const address = screen.getByLabelText('Browser address');
    address.focus();
    const capacityEvents = () =>
      dispatch.mock.calls.filter(([event]) => event.type === BROWSER_TAB_CAPACITY_EVENT);

    act(() => panelOpenTabListener?.({ url: 'https://member.example/popup', openerGuestId: 8 }));

    expect(capacityEvents()).toHaveLength(0);
    expect(container.querySelectorAll('webview')).toHaveLength(2);
    expect(document.activeElement).toBe(address);
    expect(guests[0].style.opacity).toBe('1');
    expect(guests[1].style.opacity).toBe('0');

    act(() => panelOpenTabListener?.({ url: 'https://user.example/popup', openerGuestId: 7 }));
    expect(capacityEvents()).toHaveLength(1);
  });

  it('keeps capacity feedback quiet for hidden and Agent-controlled popup openers', () => {
    vi.spyOn(configService, 'getConfig').mockReturnValue({
      ...configService.getConfig(),
      browserTabLimit: 1,
    });
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    const tab = { ...pageTab, resourceSessionId: 'member-resource' };
    const view = render(<BrowserPanelHarness isOpen={false} initialTabs={[tab]} />);
    const popup = () =>
      act(() => panelOpenTabListener?.({ url: 'https://popup.example', openerGuestId: 7 }));
    const capacityEvents = () =>
      dispatch.mock.calls.filter(([event]) => event.type === BROWSER_TAB_CAPACITY_EVENT);

    popup();
    expect(capacityEvents()).toHaveLength(0);
    view.rerender(
      <BrowserPanelHarness
        initialTabs={[tab]}
        agentInteractionStates={[
          {
            sessionId: 'member-resource',
            ownerSessionId: '__home__',
            targetId: BROWSER_AGENT_PANEL_TARGET_ID,
            operationId: 'member-popup',
            busy: true,
          },
        ]}
      />,
    );
    expect(screen.queryByTestId('browser-agent-interaction-lock')).not.toBeNull();
    popup();
    expect(capacityEvents()).toHaveLength(0);

    view.rerender(<BrowserPanelHarness initialTabs={[tab]} />);
    popup();
    expect(capacityEvents()).toHaveLength(1);
  });

  it('preserves the reopen entry when capacity rejects restoration', () => {
    const config = configService.getConfig();
    const getConfig = vi.spyOn(configService, 'getConfig').mockReturnValue({ ...config, browserTabLimit: 2 });
    let panel: BrowserPanelHandle | null = null;
    const { container } = render(<BrowserPanelHarness initialTabs={[pageTab]} panelRef={value => { panel = value; }} />);
    act(() => { panel?.openTab('https://restore.example', { targetId: 'restore' }); });
    act(() => panel?.closeTab('restore'));
    getConfig.mockReturnValue({ ...config, browserTabLimit: 1 });
    const reopen = () => {
      const command = new Event('ipc-message');
      Object.assign(command, { channel: 'justdo-browser-command', args: ['reopen-tab'] });
      fireEvent(container.querySelector('webview')!, command);
    };
    reopen();
    expect(container.querySelectorAll('webview')).toHaveLength(1);
    getConfig.mockReturnValue({ ...config, browserTabLimit: 2 });
    reopen();
    expect(container.querySelectorAll('webview')).toHaveLength(2);
    expect(screen.getByLabelText('Browser address')).toHaveProperty('value', 'restore.example');
  });

  it('focuses the address bar when a shortcut opens a blank embedded tab', async () => {
    let panelHandle: BrowserPanelHandle | null = null;
    const onTabsChange = vi.fn();
    render(
      <BrowserPanelHarness
        embedded
        onTabsChange={onTabsChange}
        panelRef={instance => {
          panelHandle = instance;
        }}
      />,
    );

    act(() => panelHandle?.openTab());

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText('Browser address')),
    );
    const tabs = onTabsChange.mock.calls[
      onTabsChange.mock.calls.length - 1
    ]?.[0] as BrowserPanelTab[];
    act(() => panelHandle?.closeTab(tabs[tabs.length - 1]!.targetId));
  });

  it('unmounts only browser tabs evicted by the external retention limit', async () => {
    let panelHandle: BrowserPanelHandle | null = null;
    let latestTabs: BrowserPanelTab[] = [];
    const { container, rerender } = render(
      <BrowserPanelHarness
        draftKey="retention-eviction-test"
        embedded
        onTabsChange={tabs => {
          latestTabs = tabs;
        }}
        panelRef={instance => {
          panelHandle = instance;
        }}
      />,
    );

    act(() => {
      panelHandle?.openTab('https://one.example');
      panelHandle?.openTab('https://two.example');
    });
    await waitFor(() => expect(latestTabs).toHaveLength(2));
    const evictedTargetId = latestTabs[0]!.targetId;
    const retainedTargetId = latestTabs[1]!.targetId;

    rerender(
      <BrowserPanelHarness
        draftKey="retention-eviction-test"
        embedded
        retainedTargetIds={[retainedTargetId]}
        onTabsChange={tabs => {
          latestTabs = tabs;
        }}
        panelRef={instance => {
          panelHandle = instance;
        }}
      />,
    );

    await waitFor(() => expect(latestTabs.map(tab => tab.targetId)).toEqual([retainedTargetId]));
    await waitFor(() => expect(container.querySelectorAll('webview')).toHaveLength(1));
    expect(unregisterAgentTab).toHaveBeenCalledWith({
      sessionId: 'retention-eviction-test',
      targetId: evictedTargetId,
    });
  });

  it('lets the shell handle application shortcuts from panel controls', () => {
    const handleShortcut = vi.fn();
    renderHook(() => useAppShortcuts(true, () => DEFAULT_SHORTCUTS, handleShortcut));
    render(<BrowserPanelHarness />);

    const panel = screen.getByRole('complementary');
    fireEvent.keyDown(panel, { key: 'B', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(panel, { key: 'p', ctrlKey: true });
    fireEvent.keyDown(panel, { key: 'g', ctrlKey: true, shiftKey: true });

    expect(handleShortcut.mock.calls).toEqual([['browser'], ['files'], ['review']]);
  });

  it('does not read guest zoom until the current webview emits dom-ready', async () => {
    const getZoomFactor = vi.fn(() => 1.25);
    defineWebviewMethod('getZoomFactor', getZoomFactor);
    const { container } = render(<BrowserPanelHarness />);
    const webview = container.querySelector('webview')!;

    expect(getZoomFactor).not.toHaveBeenCalled();

    fireEvent(webview, new Event('dom-ready'));

    await waitFor(() => expect(getZoomFactor).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByLabelText('More browser options'));
    expect(screen.getAllByRole('button', { name: 'Reset zoom' })[0]?.textContent).toBe('125%');
  });

  it('tolerates a webview being detached while synchronizing its zoom', async () => {
    const getZoomFactor = vi.fn(() => {
      throw new Error('The WebView must be attached to the DOM');
    });
    defineWebviewMethod('getZoomFactor', getZoomFactor);
    const { container } = render(<BrowserPanelHarness />);
    const webview = container.querySelector('webview')!;

    fireEvent(webview, new Event('dom-ready'));

    await waitFor(() => expect(getZoomFactor).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByLabelText('More browser options'));
    expect(screen.getAllByRole('button', { name: 'Reset zoom' })[0]?.textContent).toBe('100%');
  });

  it('opens a local HTML tab in the system browser with its file URL', async () => {
    let panelHandle: BrowserPanelHandle | null = null;
    const onTabsChange = vi.fn();
    render(
      <BrowserPanelHarness
        embedded
        draftKey="open-external-local-test"
        panelRef={instance => {
          panelHandle = instance;
        }}
        onTabsChange={onTabsChange}
      />,
    );
    const previewUrl = 'http://127.0.0.1:43128/token/report.html?mode=3d#camera';
    const sourceFilePath = 'C:\\reports\\quarterly #100%.html';

    act(() =>
      panelHandle?.openTab(previewUrl, {
        sourceFilePath,
        sourcePreviewUrl: previewUrl,
      }),
    );
    await waitFor(() => expect(onTabsChange).toHaveBeenCalled());
    const latestTabs = onTabsChange.mock.calls[onTabsChange.mock.calls.length - 1]?.[0] as
      BrowserPanelTab[] | undefined;
    const targetId = latestTabs?.[latestTabs.length - 1]?.targetId;
    expect(targetId).toBeTruthy();

    act(() => panelHandle?.openTabContextMenu(targetId!, 40, 40));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in external browser' }));

    await waitFor(() => expect(openLocalHtmlExternal).toHaveBeenCalledWith(previewUrl));
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('zooms the live guest from a primary-modified mouse wheel event', () => {
    const { container } = render(<BrowserPanelHarness />);
    const webview = container.querySelector('webview')!;
    fireEvent(webview, new Event('dom-ready'));

    const zoomEvent = new Event('ipc-message');
    Object.assign(zoomEvent, { channel: BROWSER_GUEST_ZOOM_CHANNEL, args: [1] });
    fireEvent(webview, zoomEvent);

    expect(setZoomFactor).toHaveBeenCalledWith(1.1);
    fireEvent.click(screen.getByLabelText('More browser options'));
    expect(screen.getByText('110%')).toBeTruthy();
  });

  it('keeps interaction on the live guest and navigates it directly', async () => {
    const { container } = render(<BrowserPanelHarness />);
    const webview = container.querySelector('webview');
    const canvas = container.querySelector('canvas');
    expect(webview).not.toBeNull();
    expect(canvas).toBeNull();

    fireEvent.change(screen.getByLabelText('Browser address'), {
      target: { value: 'example.com/path' },
    });
    fireEvent.submit(screen.getByLabelText('Browser address').closest('form')!);

    await waitFor(() => expect(loadUrl).toHaveBeenCalledWith('https://example.com/path'));
    expect(loadUrl.mock.instances[0]).toBe(webview);
  });

  it('copies the full address and edits only the selected text from the address menu', async () => {
    const url = 'https://example.com/docs';
    render(<BrowserPanelHarness draftKey="address-menu-edit" initialTabs={[{ ...pageTab, url }]} />);
    const address = screen.getByRole('combobox', { name: 'Browser address' }) as HTMLInputElement;
    expect(address.value).toBe('example.com');

    fireEvent.contextMenu(address);
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' })));
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(url);
    expect(document.activeElement).toBe(address);

    address.setSelectionRange(url.indexOf('docs'), url.length);
    fireEvent.contextMenu(address);
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: 'Cut' })));
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith('docs');
    expect(address.value).toBe('https://example.com/');

    vi.mocked(navigator.clipboard.readText).mockResolvedValue('guide');
    fireEvent.contextMenu(address);
    expect(screen.getByRole('menuitem', { name: 'Cut' })).toHaveProperty('disabled', true);
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: 'Paste', exact: true })));
    expect(address.value).toBe('https://example.com/guide');
    expect(address.selectionStart).toBe(address.value.length);
    expect(loadUrl).not.toHaveBeenCalled();

    fireEvent.input(address, { target: { value: url } });
    expect(address.title).toBe(url);

    fireEvent.keyDown(address, { key: 'F10', shiftKey: true });
    const menu = screen.getByRole('menu', { name: 'Address bar menu' });
    fireEvent.keyDown(menu, { key: 'End' });
    const selectAll = screen.getByRole('menuitem', { name: 'Select All' });
    expect(document.activeElement).toBe(selectAll);
    fireEvent.click(selectAll);
    expect(address.selectionStart).toBe(0);
    expect(address.selectionEnd).toBe(address.value.length);
  });

  it('opens the selected address history match through the active guest', async () => {
    const url = 'https://example.com/guide';
    listHistory.mockResolvedValue({
      success: true,
      entries: [{ url, title: '文档', lastVisitAt: 1, visitCount: 1 }],
    });
    const { container } = render(<BrowserPanelHarness draftKey="address-history-open" />);
    const address = screen.getByRole('combobox', { name: 'Browser address' });
    let addressLeft = 120;
    vi.spyOn(address, 'getBoundingClientRect').mockImplementation(() => new DOMRect(addressLeft, 0));

    fireEvent.mouseDown(address, { button: 0 });
    fireEvent.compositionStart(address);
    fireEvent.change(address, { target: { value: 'we' } });
    fireEvent.change(address, { target: { value: '文档' } });
    fireEvent.compositionEnd(address);
    const match = await screen.findByRole('option', { name: /文档/ });
    expect(listHistory.mock.calls).toEqual([['文档', BROWSER_HISTORY_ADDRESS_SUGGESTIONS]]);
    expect(address.getAttribute('aria-activedescendant')).toBeNull();
    const suggestions = screen.getByRole('listbox');
    expect(suggestions.style.left).toBe('120px');
    addressLeft = 90;
    fireEvent.scroll(address.closest('form')!);
    expect(suggestions.style.left).toBe('90px');

    fireEvent.keyDown(address, { key: 'ArrowDown' });
    expect(address.getAttribute('aria-activedescendant')).toBe(match.id);
    expect(address).toHaveProperty('value', '文档');
    fireEvent.keyDown(address, { key: 'Enter' });

    expect(loadUrl).toHaveBeenCalledExactlyOnceWith(url);
    expect(loadUrl.mock.instances[0]).toBe(container.querySelector('webview'));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('ignores a late history lookup so only matches for the latest input are clickable', async () => {
    const older = Promise.withResolvers<BrowserHistoryListResult>();
    const url = 'https://docs.example.com/new';
    listHistory.mockReturnValueOnce(older.promise).mockResolvedValueOnce({
      success: true,
      entries: [{ url, title: 'New guide', lastVisitAt: 2, visitCount: 1 }],
    });
    render(<BrowserPanelHarness draftKey="address-history-stale" />);
    const address = screen.getByRole('combobox', { name: 'Browser address' });
    fireEvent.mouseDown(address, { button: 0 });
    fireEvent.change(address, { target: { value: 'old' } });
    await waitFor(() => expect(listHistory).toHaveBeenCalledWith('old', BROWSER_HISTORY_ADDRESS_SUGGESTIONS));
    fireEvent.change(address, { target: { value: 'new' } });
    const match = await screen.findByRole('option', { name: /New guide/ });

    await act(async () => older.resolve({
      success: true,
      entries: [{ url: 'https://docs.example.com/old', title: 'Old guide', lastVisitAt: 1, visitCount: 1 }],
    }));
    expect(screen.queryByRole('option', { name: /Old guide/ })).toBeNull();
    fireEvent.mouseDown(match, { button: 0 });
    fireEvent.click(match);
    expect(loadUrl).toHaveBeenCalledExactlyOnceWith(url);
  });

  it('submits pasted search text through the current browser tab', async () => {
    const { container } = render(<BrowserPanelHarness draftKey="address-menu-go" />);
    const address = screen.getByRole('combobox', { name: 'Browser address' });
    vi.mocked(navigator.clipboard.readText).mockResolvedValue('11');

    fireEvent.contextMenu(address);
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: 'Paste and go' })));

    expect(loadUrl).toHaveBeenCalledWith('https://www.baidu.com/s?wd=11');
    expect(loadUrl.mock.instances[0]).toBe(container.querySelector('webview'));
  });

  it('ignores a clipboard read after another browser tab is selected', async () => {
    const otherTab = { ...pageTab, id: 'address-menu-other', targetId: 'address-menu-other', url: 'https://other.example/' };
    const { promise, resolve } = Promise.withResolvers<string>();
    vi.mocked(navigator.clipboard.readText).mockReturnValue(promise);
    render(<BrowserPanelHarness draftKey="address-menu-stale" initialTabs={[pageTab, otherTab]} />);
    const address = screen.getByRole('combobox', { name: 'Browser address' });

    fireEvent.contextMenu(address);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Paste and go' }));
    fireEvent.click(screen.getAllByRole('tab')[1]!);
    await act(async () => resolve('https://clipboard.example/'));

    expect(loadUrl).not.toHaveBeenCalled();
    expect(address).toHaveProperty('title', otherTab.url);
  });

  it.each([
    ['electron browser panel', 'https://www.baidu.com/s?wd=electron+browser+panel'],
    ['11', 'https://www.baidu.com/s?wd=11'],
  ])(
    'searches non-address input %s with the configured default search engine',
    async (query, url) => {
      render(<BrowserPanelHarness />);

      fireEvent.change(screen.getByLabelText('Browser address'), {
        target: { value: query },
      });
      fireEvent.submit(screen.getByLabelText('Browser address').closest('form')!);

      await waitFor(() => expect(loadUrl).toHaveBeenCalledWith(url));
    },
  );

  it('adds the original local HTML as a real tab when a mounted panel opens a message link', async () => {
    let panel: BrowserPanelHandle | null = null;
    const { container } = render(
      <BrowserPanelHarness
        draftKey="native-message-link"
        panelRef={instance => {
          panel = instance;
        }}
      />,
    );
    const url = 'file:///C:/reports/%E8%AF%A6%E6%83%85.html?mode=3d#camera';
    act(() => {
      expect(
        panel?.openTab(url, {
          targetId: 'native-message-target',
          sourceFilePath: 'C:\\reports\\详情.html',
          sourcePreviewUrl: url,
        }),
      ).toBe(true);
    });

    expect(
      [...container.querySelectorAll('webview')].some(view => view.getAttribute('src') === url),
    ).toBe(true);
    expect((screen.getByLabelText('Browser address') as HTMLInputElement).value).toBe(
      'C:\\reports\\详情.html',
    );
    await waitFor(() =>
      expect(registerAgentTab).toHaveBeenCalledWith(
        expect.objectContaining({ targetId: 'native-message-target' }),
      ),
    );
  });

  it.each([
    'file:///C:/Users/lianghao/justdo/project/ai-assistant-3d/index.html',
    'C:\\Users\\lianghao\\justdo\\project\\ai-assistant-3d\\index.html',
  ])('opens the local address %s with native Chromium handling', async address => {
    createLocalHtmlPreview.mockResolvedValue({
      success: true,
      url: 'file:///C:/Users/lianghao/justdo/project/ai-assistant-3d/index.html',
      filePath: 'C:\\Users\\lianghao\\justdo\\project\\ai-assistant-3d\\index.html',
      rootPath: 'C:\\Users\\lianghao\\justdo\\project\\ai-assistant-3d',
      previewRootUrl: 'file:///C:/Users/lianghao/justdo/project/ai-assistant-3d/',
    });
    const { container } = render(<BrowserPanelHarness draftKey={`native-address-${address}`} />);
    const fileUrl = 'file:///C:/Users/lianghao/justdo/project/ai-assistant-3d/index.html';

    fireEvent.change(screen.getByLabelText('Browser address'), {
      target: { value: address },
    });
    fireEvent.submit(screen.getByLabelText('Browser address').closest('form')!);

    await waitFor(() => expect(createLocalHtmlPreview).toHaveBeenCalledWith(address));
    expect(loadUrl).toHaveBeenCalledWith(fileUrl);
    expect((screen.getByLabelText('Browser address') as HTMLInputElement).value).toBe(
      'C:\\Users\\lianghao\\justdo\\project\\ai-assistant-3d\\index.html',
    );

    fireEvent(container.querySelector('webview')!, new Event('dom-ready'));
    expect(setZoomFactor).toHaveBeenCalledWith(1);
  });

  it.each([
    ['file:///C:/summary/%E8%AF%A6%E6%83%85%20%23100%25.html', 'C:\\summary\\详情 #100%.html'],
    ['file:///tmp/summary.html', '/tmp/summary.html'],
    ['file://server/share/summary.html', '\\\\server\\share\\summary.html'],
    ['https://example.com/summary', 'https://example.com/summary'],
    ['data:text/html,summary', 'data:text/html,summary'],
  ])('shows the actual destination after leaving a local HTML for %s', (url, address) => {
    expect(
      getBrowserTabAddress({
        id: 'local-navigation',
        targetId: 'local-navigation',
        title: '',
        url,
        sourceFilePath: 'C:\\reports\\chapter\\entry.html',
        sourcePreviewUrl: 'file:///C:/reports/chapter/entry.html',
        sourceRootPath: 'C:\\reports\\chapter',
        sourcePreviewRootUrl: 'file:///C:/reports/chapter/',
      }),
    ).toBe(address);
  });

  it('ignores a stale local file preview when a newer address submission finishes first', async () => {
    let resolveFirst!: (result: BrowserLocalHtmlPreviewResult) => void;
    let resolveSecond!: (result: BrowserLocalHtmlPreviewResult) => void;
    createLocalHtmlPreview
      .mockReturnValueOnce(
        new Promise<BrowserLocalHtmlPreviewResult>(resolve => {
          resolveFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<BrowserLocalHtmlPreviewResult>(resolve => {
          resolveSecond = resolve;
        }),
      );
    render(<BrowserPanelHarness draftKey="local-preview-race-test" />);
    const address = screen.getByLabelText('Browser address');
    const form = address.closest('form')!;

    fireEvent.change(address, { target: { value: 'file:///C:/reports/first.html' } });
    fireEvent.submit(form);
    fireEvent.change(address, { target: { value: 'file:///C:/reports/second.html' } });
    fireEvent.submit(form);
    await act(async () => {
      resolveSecond({
        success: true,
        url: 'http://127.0.0.1:43128/second/second.html',
        filePath: 'C:\\reports\\second.html',
        rootPath: 'C:\\reports',
        previewRootUrl: 'http://127.0.0.1:43128/second/',
      });
    });
    await waitFor(() =>
      expect(loadUrl).toHaveBeenCalledWith('http://127.0.0.1:43128/second/second.html'),
    );

    await act(async () => {
      resolveFirst({
        success: true,
        url: 'http://127.0.0.1:43128/first/first.html',
        filePath: 'C:\\reports\\first.html',
        rootPath: 'C:\\reports',
        previewRootUrl: 'http://127.0.0.1:43128/first/',
      });
    });

    expect(loadUrl).not.toHaveBeenCalledWith('http://127.0.0.1:43128/first/first.html');
    expect((address as HTMLInputElement).value).toBe('C:\\reports\\second.html');
  });

  it('ignores a superseded address load failure on the same tab', async () => {
    let rejectFirstLoad!: (reason: Error) => void;
    loadUrl.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
      rejectFirstLoad = reject;
    }));
    render(<BrowserPanelHarness draftKey="superseded-address-load" initialTabs={[pageTab]} />);
    const address = screen.getByRole('combobox', { name: 'Browser address' });
    for (const url of ['https://first.example/path', 'https://second.example/path']) {
      fireEvent.change(address, { target: { value: url } });
      fireEvent.submit(address.closest('form')!);
    }
    expect(loadUrl).toHaveBeenLastCalledWith('https://second.example/path');

    await act(async () => rejectFirstLoad(new Error('First page failed')));

    expect(address).toHaveProperty('title', 'https://second.example/path');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('retains the current URL when the panel is hidden and mounted again', async () => {
    const firstRender = render(<BrowserPanelHarness />);
    const firstWebview = firstRender.container.querySelector('webview')!;
    const navigated = new Event('did-navigate');
    Object.assign(navigated, { url: 'https://example.com/retained' });
    firstWebview.dispatchEvent(navigated);

    await waitFor(() =>
      expect((screen.getByLabelText('Browser address') as HTMLInputElement).title).toBe(
        'https://example.com/retained',
      ),
    );
    firstRender.unmount();

    const secondRender = render(<BrowserPanelHarness />);
    const restoredWebview = secondRender.container.querySelector('webview')!;
    expect(restoredWebview.getAttribute('src')).toBe('https://example.com/retained');

    const bootstrapNavigation = new Event('did-navigate');
    Object.assign(bootstrapNavigation, { url: 'about:blank' });
    restoredWebview.dispatchEvent(bootstrapNavigation);

    expect((screen.getByLabelText('Browser address') as HTMLInputElement).title).toBe(
      'https://example.com/retained',
    );
  });

  it('ignores iframe navigation in the top-level address and recording steps', async () => {
    const retain = vi.fn();
    const view = render(
      <BrowserPanelHarness
        onRecordingRetentionChange={retain}
        initialTabs={[
          {
            targetId: 'recording-page',
            id: 'recording-page',
            url: 'https://example.com/',
            title: 'Example',
          },
        ]}
      />,
    );
    const guest = view.container.querySelector('webview')!;
    act(() => guest.dispatchEvent(new Event('dom-ready')));
    fireEvent.click(screen.getByRole('button', { name: 'Record actions' }));
    await screen.findByRole('button', { name: 'Pause recording' });
    expect(retain).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('1')).toBeTruthy();
    act(() =>
      guest.dispatchEvent(
        Object.assign(new Event('did-navigate-in-page'), {
          isMainFrame: false,
          url: 'https://example.com/frame#changed',
        }),
      ),
    );
    expect((screen.getByLabelText('Browser address') as HTMLInputElement).title).toBe(
      'https://example.com/',
    );
    expect(screen.getByText('1')).toBeTruthy();
    act(() =>
      guest.dispatchEvent(
        Object.assign(new Event('did-navigate-in-page'), {
          isMainFrame: true,
          url: 'https://example.com/#changed',
        }),
      ),
    );
    expect(screen.getByText('2')).toBeTruthy();
    view.rerender(<BrowserPanelHarness isOpen={false} onRecordingRetentionChange={retain} />);
    await waitFor(() =>
      expect(guestSend).toHaveBeenLastCalledWith(
        BrowserRecordingChannel.Control,
        expect.objectContaining({ active: false }),
      ),
    );
    expect(retain).toHaveBeenLastCalledWith(true);
  });

  it('starts from a blank tab and releases only the latest staged address after network preparation', async () => {
    let panel: BrowserPanelHandle | null = null;
    const view = render(<BrowserPanelHarness draftKey="recording-blank" panelRef={value => { panel = value; }} />);
    const first = view.container.querySelector('webview')!;
    defineWebviewMethod('getWebContentsId', function (this: HTMLElement) {
      return this === first ? 7 : 8;
    });
    fireEvent(first, new Event('dom-ready'));
    fireEvent.click(screen.getByRole('button', { name: 'Record actions' }));
    await screen.findByRole('button', { name: 'Pause recording' });
    expect(recordingNetwork).toHaveBeenCalledWith(expect.objectContaining({
      action: 'start', page: expect.objectContaining({ expectedWebContentsId: 7 }),
    }));
    const address = screen.getByRole('combobox', { name: 'Browser address' });
    fireEvent.change(address, { target: { value: 'https://example.com/initial' } });
    fireEvent.submit(address.closest('form')!);
    await waitFor(() => expect(loadUrl).toHaveBeenCalledWith('https://example.com/initial'));
    fireEvent(first, Object.assign(new Event('did-navigate'), { url: 'https://example.com/initial' }));
    expect(screen.getByText('1')).toBeTruthy();

    let ready: () => void = () => {};
    recordingNetwork.mockImplementation(async command => {
      const response = {
        status: 'ready' as const, recordingId: command.lease.recordingId,
        sequence: command.sequence, segmentId: 2,
      };
      if (command.action === 'setTarget' && command.page?.expectedWebContentsId === 8)
        return new Promise(resolve => { ready = () => resolve(response); });
      return response;
    });
    act(() => { panel!.openTab('https://other.example/orders'); });
    const second = view.container.querySelectorAll('webview')[1]!;
    expect(second.getAttribute('src')).toBe('about:blank');
    const replacement = screen.getByRole('combobox', { name: 'Browser address' });
    fireEvent.change(replacement, { target: { value: 'https://other.example/updated' } });
    fireEvent.submit(replacement.closest('form')!);
    await act(async () => { fireEvent(second, new Event('dom-ready')); });
    expect(loadUrl).not.toHaveBeenCalledWith('https://other.example/orders');
    expect(loadUrl).not.toHaveBeenCalledWith('https://other.example/updated');
    expect(screen.getByText('1')).toBeTruthy();

    await act(async () => { ready(); });
    fireEvent(second, new Event('dom-ready'));
    expect(loadUrl).not.toHaveBeenCalledWith('https://other.example/orders');
    expect(loadUrl.mock.calls.filter(([url]) => url === 'https://other.example/updated')).toHaveLength(1);
    fireEvent(second, Object.assign(new Event('did-navigate'), { url: 'https://other.example/updated' }));
    expect(screen.getByText('2')).toBeTruthy();
  });

  it('waits for the network handoff before replacing a paused guest registration', async () => {
    let panel: BrowserPanelHandle | null = null;
    const panelRef = (value: BrowserPanelHandle | null) => { panel = value; };
    const view = render(<BrowserPanelHarness draftKey="__home__" initialTabs={[pageTab]} panelRef={panelRef} />);
    fireEvent(view.container.querySelector('webview')!, new Event('dom-ready'));
    fireEvent.click(screen.getByRole('button', { name: 'Record actions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pause recording' }));
    await screen.findByRole('button', { name: 'Resume recording' });
    let acceptTransfer: () => void = () => {};
    recordingNetwork.mockImplementationOnce(command => new Promise(resolve => {
      acceptTransfer = () => resolve({
        status: 'transferReady', recordingId: command.lease.recordingId, sequence: command.sequence,
      });
    }));
    unregisterAgentTab.mockClear();
    act(() => { panel!.promoteRecordingSession('__home__', 'temp-1'); });
    view.rerender(<BrowserPanelHarness draftKey="temp-1" initialTabs={[pageTab]} panelRef={panelRef} />);
    expect(recordingNetwork).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'transferTarget', toSessionId: 'temp-1',
      from: { resourceSessionId: '__home__', targetId: pageTab.targetId, expectedWebContentsId: 7 },
    }));
    expect(unregisterAgentTab).not.toHaveBeenCalled();

    await act(async () => { acceptTransfer(); });
    expect(unregisterAgentTab).toHaveBeenCalledWith({ sessionId: '__home__', targetId: pageTab.targetId });
    expect(registerAgentTab).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'temp-1' }));
    expect(screen.getByRole('button', { name: 'Resume recording' })).toBeTruthy();
    expect(recordingNetwork).toHaveBeenCalledTimes(3);
  });

  it('loads an accepted address in its original tab when the user switches during network preparation', async () => {
    const secondTab = { ...pageTab, id: 'second', targetId: 'second', customTitle: 'Second' };
    const view = render(<BrowserPanelHarness draftKey="recording-address-switch" initialTabs={[pageTab, secondTab]} />);
    const [first, second] = [...view.container.querySelectorAll<HTMLElement>('webview')];
    defineWebviewMethod('getWebContentsId', function (this: HTMLElement) { return this === first ? 7 : 8; });
    recordingNetwork.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent(first!, new Event('dom-ready'));
    fireEvent(second!, new Event('dom-ready'));
    fireEvent.click(screen.getByRole('button', { name: 'Record actions' }));
    await screen.findByRole('button', { name: 'Pause recording' });

    const address = screen.getByRole('combobox', { name: 'Browser address' });
    fireEvent.change(address, { target: { value: 'https://example.com/accepted' } });
    fireEvent.submit(address.closest('form')!);
    expect(loadUrl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Second' }));

    await waitFor(() => expect(loadUrl).toHaveBeenCalledOnce());
    expect(loadUrl).toHaveBeenCalledWith('https://example.com/accepted');
    expect(loadUrl.mock.contexts[0]).toBe(first);
    expect((screen.getByRole('combobox', { name: 'Browser address' }) as HTMLInputElement).title).toBe('https://example.com');
  });

  it('leaves network collection untouched when a stale resource-scoped tab close is rejected', async () => {
    let panel: BrowserPanelHandle | null = null;
    const view = render(<BrowserPanelHarness draftKey="recording-stale-close" initialTabs={[pageTab]}
      panelRef={value => { panel = value; }} />);
    fireEvent(view.container.querySelector('webview')!, new Event('dom-ready'));
    fireEvent.click(screen.getByRole('button', { name: 'Record actions' }));
    await screen.findByRole('button', { name: 'Pause recording' });

    await act(async () => { panel!.closeTab(pageTab.targetId, { resourceSessionId: 'other-resource' }); });

    expect(view.container.querySelectorAll('webview')).toHaveLength(1);
    expect(recordingNetwork.mock.calls.map(([command]) => command.action)).toEqual(['start']);
  });

  it('keeps the live guest mounted while the panel is hidden', () => {
    const view = render(<BrowserPanelHarness />);
    const webview = view.container.querySelector('webview');
    (webview as HTMLElement).focus();
    expect(document.activeElement).toBe(webview);

    view.rerender(<BrowserPanelHarness isOpen={false} />);
    expect(document.activeElement).not.toBe(webview);
    expect(view.container.querySelector('webview')).toBe(webview);
    const hiddenPanel = view.container.querySelector('aside');
    expect(hiddenPanel?.style.display).toBe('flex');
    expect(hiddenPanel?.style.opacity).toBe('0');
    expect(hiddenPanel?.style.pointerEvents).toBe('none');
    expect(hiddenPanel?.hasAttribute('inert')).toBe(true);
    expect((webview as HTMLElement | null)?.style.opacity).toBe('0');

    view.rerender(<BrowserPanelHarness />);
    expect(view.container.querySelector('webview')).toBe(webview);
    expect(view.container.querySelector('aside')?.style.display).toBe('flex');
    expect(view.container.querySelector('aside')?.style.opacity).toBe('1');
    expect(view.container.querySelector('aside')?.hasAttribute('inert')).toBe(false);
    expect((webview as HTMLElement | null)?.style.opacity).toBe('1');
  });

  it.each(['about:blank', 'https://example.com'])(
    'preserves an address draft across parent updates on %s',
    url => {
      const props: ComponentProps<typeof BrowserPanel> = {
        draftKey: `address-parent-updates-${nextId}`,
        isOpen: true,
        embedded: true,
        width: 520,
        initialTabs: [{ ...pageTab, url }],
        activeTargetId: pageTab.targetId,
        onClose: vi.fn(),
        onWidthChange: vi.fn(),
        onActiveTargetChange: vi.fn(),
        onAddAnnotation: () => true,
      };
      const view = render(<BrowserPanel {...props} />);
      const address = screen.getByLabelText('Browser address');
      fireEvent.change(address, { target: { value: 'typed.example/path' } });

      view.rerender(<BrowserPanel {...props} onActiveTargetChange={vi.fn()} />);
      expect(address).toHaveProperty('value', 'typed.example/path');

      const onActiveTargetChange = vi.fn();
      view.rerender(
        <BrowserPanel
          {...props}
          activeTargetId={null}
          onActiveTargetChange={onActiveTargetChange}
        />,
      );
      expect(onActiveTargetChange).toHaveBeenCalledWith(pageTab.targetId);
      expect(address).toHaveProperty('value', 'typed.example/path');

      fireEvent(view.container.querySelector('webview')!, new Event('did-stop-loading'));
      expect(address).toHaveProperty('value', 'typed.example/path');
      fireEvent.submit(address.closest('form')!);
      expect(loadUrl).toHaveBeenCalledWith('https://typed.example/path');
    },
  );

  it('resets the address draft when switching to another browser tab', () => {
    const otherTab: BrowserPanelTab = {
      id: 'other-address-tab',
      targetId: 'other-address-tab',
      title: '',
      url: 'https://other.example/',
    };
    const props: ComponentProps<typeof BrowserPanel> = {
      draftKey: `address-tab-switch-${nextId}`,
      isOpen: true,
      embedded: true,
      width: 520,
      initialTabs: [pageTab, otherTab],
      activeTargetId: pageTab.targetId,
      onClose: vi.fn(),
      onWidthChange: vi.fn(),
      onActiveTargetChange: vi.fn(),
      onAddAnnotation: () => true,
    };
    const view = render(<BrowserPanel {...props} />);
    const address = screen.getByLabelText('Browser address');
    fireEvent.change(address, { target: { value: 'typed.example/path' } });

    view.rerender(<BrowserPanel {...props} activeTargetId={otherTab.targetId} />);
    expect(address).toHaveProperty('value', 'other.example');
    expect(address).toHaveProperty('title', otherTab.url);

    const webview = view.container.querySelectorAll('webview')[1]!;
    webview.setAttribute('src', 'https://other.example/loaded');
    fireEvent(webview, new Event('did-stop-loading'));
    expect(address).toHaveProperty('title', 'https://other.example/loaded');
  });

  it('does not overwrite an address being edited when page metadata changes', async () => {
    const { container } = render(<BrowserPanelHarness />);
    const address = screen.getByLabelText('Browser address');
    fireEvent.change(address, { target: { value: 'typed.example/path' } });

    const webview = container.querySelector('webview')!;
    const titleEvent = new Event('page-title-updated');
    Object.assign(titleEvent, { title: 'Late title' });
    webview.dispatchEvent(titleEvent);
    act(() => {
      panelFaviconUpdatedListener?.({
        guestId: 7,
        url: webview.getAttribute('src')!,
        faviconUrl: 'data:image/png;base64,aWNvbg==',
      });
    });

    expect((address as HTMLInputElement).value).toBe('typed.example/path');

    const navigationEvent = new Event('did-navigate');
    Object.assign(navigationEvent, { url: 'https://clicked.example/page' });
    webview.dispatchEvent(navigationEvent);
    await waitFor(() =>
      expect((address as HTMLInputElement).title).toBe('https://clicked.example/page'),
    );
  });

  it('retains a tab load error through did-stop-loading and clears it on retry', async () => {
    const { container } = render(<BrowserPanelHarness />);
    const webview = container.querySelector('webview')!;
    const failed = new Event('did-fail-load');
    Object.assign(failed, {
      errorCode: -105,
      errorDescription: 'Name not resolved',
      isMainFrame: true,
    });
    webview.dispatchEvent(failed);
    webview.dispatchEvent(new Event('did-stop-loading'));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Website not found. Check that the address is correct.');
    expect(screen.getByText('ERR_NAME_NOT_RESOLVED')).not.toBeNull();

    webview.dispatchEvent(new Event('did-start-loading'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it.each([
    {
      url: 'file:///C:/reports/missing.pdf', errorCode: -6,
      expected: '找不到本地文件，文件可能已被移动或删除',
    },
    {
      url: 'file:///C:/reports/report.pdf', errorCode: -2,
      expected: '无法打开本地文件，请检查文件是否存在且可访问',
    },
    {
      url: 'https://huawei.coms/', errorCode: -105,
      expected: '找不到此网站，请检查网址是否正确',
    },
    {
      url: 'https://example.com/', errorCode: -2,
      expected: '网页加载失败，请检查网址或稍后重试',
    },
  ])('explains a native load failure for $url (error $errorCode)', async ({ url, errorCode, expected }) => {
    i18nService.setLanguage('zh', { persist: false });
    const { container } = render(<BrowserPanelHarness initialTabs={[pageTab]} />);
    // The failed destination can differ from the guest's still-current document.
    fireEvent(container.querySelector('webview')!, Object.assign(new Event('did-fail-load'), {
      errorCode, validatedURL: url, isMainFrame: true,
    }));

    expect((await screen.findByRole('alert')).textContent).toContain(expected);
    expect(screen.getByRole('heading', {
      name: url.startsWith('file:') ? '无法打开此文件' : '无法访问此网页',
    })).not.toBeNull();
  });

  it.each([
    { code: 'ERR_NAME_NOT_RESOLVED', errno: -105 },
    runInNewContext('new Error("ERR_NAME_NOT_RESOLVED (-105) loading https://huawei.coms/")'),
    { message: "Error invoking remote method 'GUEST_VIEW_MANAGER_CALL': Error: ERR_NAME_NOT_RESOLVED" },
  ])('explains address load failures passed across Electron boundaries (%#)', async rejection => {
    loadUrl.mockRejectedValueOnce(rejection);
    render(<BrowserPanelHarness initialTabs={[pageTab]} />);
    const address = screen.getByRole('combobox', { name: 'Browser address' });
    fireEvent.change(address, { target: { value: 'huawei.coms' } });
    fireEvent.submit(address.closest('form')!);

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Website not found. Check that the address is correct.');
    expect(screen.getByText('ERR_NAME_NOT_RESOLVED')).not.toBeNull();
  });

  it('keeps the native file failure when the address load later rejects without details', async () => {
    let rejectLoad!: () => void;
    loadUrl.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
      rejectLoad = () => reject({});
    }));
    const url = 'file:///C:/reports/missing.pdf';
    const { container } = render(<BrowserPanelHarness initialTabs={[{ ...pageTab, url }]} />);
    const address = screen.getByRole('combobox', { name: 'Browser address' });
    fireEvent.submit(address.closest('form')!);
    fireEvent(container.querySelector('webview')!, Object.assign(new Event('did-fail-load'), {
      errorCode: -6, errorDescription: 'ERR_FILE_NOT_FOUND', validatedURL: url, isMainFrame: true,
    }));
    await act(async () => rejectLoad());

    expect(screen.getByRole('alert').textContent).toContain(
      'Local file not found. It may have been moved or deleted.');
    expect(screen.getByText('ERR_FILE_NOT_FOUND')).not.toBeNull();
  });

  it.each([true, false])('retries the failed destination in the same guest (address bar: %s)', async navigationBarVisible => {
    const url = 'file:///C:/reports/missing.pdf';
    const { container } = render(<BrowserPanelHarness initialTabs={[pageTab]} navigationBarVisible={navigationBarVisible} />);
    const guest = container.querySelector('webview')!;
    fireEvent(guest, Object.assign(new Event('did-fail-load'), {
      errorCode: -6, validatedURL: url, isMainFrame: true,
    }));
    const errorPage = await screen.findByRole('alert');
    expect(guest.parentElement?.contains(errorPage)).toBe(true);
    expect(guest.style.opacity).toBe('0');
    expect(guest.style.pointerEvents).toBe('none');
    expect(guest.getAttribute('aria-hidden')).toBe('true');
    expect(guest.tabIndex).toBe(-1);
    expect(guest.hasAttribute('inert')).toBe(true);
    guest.focus();
    expect(document.activeElement).not.toBe(guest);

    // This failed first load never reached dom-ready; retry must still work.
    fireEvent.click(screen.getByRole('button', { name: 'Reload', exact: true }));

    await waitFor(() => expect(loadUrl).toHaveBeenCalledWith(url));
    expect(container.querySelectorAll('webview')).toHaveLength(1);
    expect(container.querySelector('webview')).toBe(guest);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(guest.style.opacity).toBe('1');
    expect(guest.hasAttribute('inert')).toBe(false);
    expect(guest.tabIndex).toBe(0);
  });

  it('retries a failed destination from a local preview without opening a new tab', async () => {
    const tab: BrowserPanelTab = {
      ...pageTab, url: 'file:///C:/reports/report.html',
      sourceFilePath: 'C:\\reports\\report.html',
      sourcePreviewUrl: 'file:///C:/reports/report.html',
    };
    const { container } = render(<BrowserPanelHarness initialTabs={[tab]} />);
    const guest = container.querySelector('webview')!;
    const url = 'https://missing.example/';
    fireEvent(guest, Object.assign(new Event('did-fail-load'), {
      errorCode: -105, validatedURL: url, isMainFrame: true,
    }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reload', exact: true }));

    await waitFor(() => expect(loadUrl).toHaveBeenCalledWith(url));
    expect(container.querySelectorAll('webview')).toHaveLength(1);
    expect(container.querySelector('webview')).toBe(guest);
  });

  it('ignores aborted address loads wrapped by Electron IPC', async () => {
    loadUrl.mockRejectedValueOnce({
      message: "Error invoking remote method 'GUEST_VIEW_MANAGER_CALL': Error: ERR_ABORTED (-3)",
    });
    render(<BrowserPanelHarness initialTabs={[pageTab]} />);
    const address = screen.getByRole('combobox', { name: 'Browser address' });
    fireEvent.change(address, { target: { value: 'https://stopped.example/' } });
    await act(async () => fireEvent.submit(address.closest('form')!));

    expect(loadUrl).toHaveBeenCalledWith('https://stopped.example/');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('enables popup events and routes target=_blank into a managed panel tab', async () => {
    const { container } = render(<BrowserPanelHarness />);
    expect(container.querySelectorAll('webview')).toHaveLength(1);

    fireEvent.click(screen.getByLabelText('New tab'));
    await waitFor(() => expect(container.querySelectorAll('webview')).toHaveLength(2));

    expect(panelOpenTabListener).not.toBeNull();
    panelOpenTabListener?.({ url: 'https://popup.example/path' });
    await waitFor(() => expect(container.querySelectorAll('webview')).toHaveLength(3));

    const webviews = [...container.querySelectorAll<HTMLElement>('webview')];
    expect(
      webviews.some(webview => webview.getAttribute('src') === 'https://popup.example/path'),
    ).toBe(true);
    for (const webview of webviews) {
      expect(webview.getAttribute('allowpopups')).toBe('true');
      expect(webview.getAttribute('partition')).toBe('persist:justdo-browser');
    }
  });

  it('uses a separate persistent partition for imported-profile tabs', async () => {
    const importedTab: BrowserPanelTab = {
      id: 'imported-tab',
      targetId: 'imported-tab',
      title: '',
      url: 'about:blank',
      profile: 'imported',
    };
    const { container } = render(<BrowserPanelHarness initialTabs={[importedTab]} />);

    expect(container.querySelector('webview')?.getAttribute('partition')).toBe(
      'persist:justdo-browser-imported',
    );
    await waitFor(() =>
      expect(registerAgentTab).toHaveBeenCalledWith(
        expect.objectContaining({ targetId: 'imported-tab', profile: 'imported' }),
      ),
    );
  });

  it('temporarily blocks user interaction while the agent controls the active tab', async () => {
    const tab: BrowserPanelTab = {
      id: 'agent-tab',
      targetId: 'agent-tab',
      title: '',
      url: 'about:blank',
      profile: 'embedded',
    };
    const { container } = render(<BrowserPanelHarness draftKey="session-1" initialTabs={[tab]} />);
    const webview = container.querySelector('webview') as HTMLElement;
    webview.tabIndex = 0;
    webview.focus();
    const blur = vi.spyOn(webview, 'blur');

    await waitFor(() => expect(agentInteractionListener).not.toBeNull());
    act(() =>
      agentInteractionListener?.({
        sessionId: 'session-1',
        targetId: 'agent-tab',
        busy: true,
        operationId: 'operation-1',
      }),
    );
    expect(screen.getByTestId('browser-agent-interaction-lock')).not.toBeNull();
    expect(blur).toHaveBeenCalled();
    expect(document.activeElement).not.toBe(webview);
    expect(acknowledgeAgentInteraction).toHaveBeenCalledWith({
      sessionId: 'session-1',
      targetId: 'agent-tab',
      operationId: 'operation-1',
    });

    act(() =>
      agentInteractionListener?.({ sessionId: 'session-1', targetId: 'agent-tab', busy: false }),
    );
    expect(screen.queryByTestId('browser-agent-interaction-lock')).toBeNull();
  });

  it('registers hidden initial guests without selecting their workspace tab', async () => {
    const select = vi.fn();
    const { container } = render(
      <BrowserPanel
        draftKey="unselected-background-owner"
        isOpen={false}
        width={520}
        activeTargetId={null}
        onClose={vi.fn()}
        onWidthChange={vi.fn()}
        onActiveTargetChange={select}
        onAddAnnotation={() => true}
        initialTabs={[pageTab]}
        embedded
      />,
    );
    await waitFor(() =>
      expect(registerAgentTab).toHaveBeenCalledWith(expect.objectContaining({ targetId: 'page' })),
    );
    expect(container.querySelector('webview')).not.toBeNull();
    expect(select).not.toHaveBeenCalled();
  });

  it('creates delegated background tabs without changing the viewed page or input focus', async () => {
    let panel: BrowserPanelHandle | null = null;
    const view = render(
      <BrowserPanelHarness
        draftKey="background-open-owner"
        initialTabs={[pageTab]}
        panelRef={value => {
          panel = value;
        }}
      />,
    );
    const address = screen.getByLabelText('Browser address') as HTMLInputElement;
    Object.defineProperty(address, 'getClientRects', {
      value: () => [new DOMRect(0, 0, 300, 24)],
    });
    address.focus();
    const focus = vi.spyOn(address, 'focus');
    act(() => {
      panel!.openTab('about:blank', {
        targetId: 'background-b',
        resourceSessionId: 'child-b',
        preserveSelection: true,
      });
      panel!.openTab('https://c.example', {
        targetId: 'background-c',
        resourceSessionId: 'child-c',
        preserveSelection: true,
      });
    });
    await waitFor(() =>
      expect(registerAgentTab).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'child-c', targetId: 'background-c' }),
      ),
    );
    const guests = [...view.container.querySelectorAll('webview')] as HTMLElement[];
    expect(guests).toHaveLength(3);
    expect(guests[0].style.opacity).toBe('1');
    expect(guests.slice(1).every(guest => guest.style.opacity === '0')).toBe(true);
    expect(address.value).toBe('https://example.com');
    expect(document.activeElement).toBe(address);
    expect(focus).not.toHaveBeenCalled();
    // Native guest focus is separate from tab selection. The component must
    // install the production guard for newly attached background webviews.
    act(() => guests[2].focus());
    expect(document.activeElement).toBe(address);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it.each([
    { scenario: 'visible user page', isOpen: true, resource: undefined, busy: 'none', select: true },
    { scenario: 'visible idle member page', isOpen: true, resource: 'popup-child', busy: 'none', select: true },
    { scenario: 'hidden member page', isOpen: false, resource: 'popup-child', busy: 'none', select: false },
    { scenario: 'Agent-controlled page', isOpen: true, resource: 'popup-child', busy: 'target', select: false },
    { scenario: 'Agent-controlled panel', isOpen: true, resource: 'popup-child', busy: 'panel', select: false },
  ])(
    'routes a popup from a $scenario with selection=$select',
    async ({ isOpen, resource, busy, select }) => {
      const onTabsChange = vi.fn();
      const tab: BrowserPanelTab = { ...pageTab, resourceSessionId: resource };
      const view = render(
        <BrowserPanelHarness
          draftKey="popup-background-owner"
          isOpen={isOpen}
          initialTabs={[tab]}
          onTabsChange={onTabsChange}
          agentInteractionStates={busy === 'panel' ? [{
            sessionId: resource!,
            ownerSessionId: 'popup-background-owner',
            targetId: BROWSER_AGENT_PANEL_TARGET_ID,
            busy: true,
            operationId: 'popup-panel-operation',
          }] : []}
          embedded
        />,
      );
      if (busy === 'target') {
        act(() => agentInteractionListener?.({
          sessionId: resource!,
          ownerSessionId: 'popup-background-owner',
          targetId: 'page',
          busy: true,
          operationId: 'popup-target-operation',
        }));
      }
      act(() => panelOpenTabListener?.({ url: 'https://popup.example', openerGuestId: 7 }));
      await waitFor(() => expect(view.container.querySelectorAll('webview')).toHaveLength(2));
      expect(onTabsChange).toHaveBeenLastCalledWith([
        expect.objectContaining({ targetId: 'page' }),
        expect.objectContaining({
          url: 'https://popup.example/',
          ...(resource ? { resourceSessionId: resource } : {}),
        }),
      ]);
      const guests = [...view.container.querySelectorAll('webview')] as HTMLElement[];
      expect(guests[0].style.opacity).toBe(isOpen && !select ? '1' : '0');
      expect(guests[1].style.opacity).toBe(select ? '1' : '0');
    },
  );

  it('appends a popup from an inactive sibling without switching the visible page', () => {
    const { container } = render(<BrowserPanelHarness initialTabs={[
      pageTab,
      { ...pageTab, id: 'member', targetId: 'member', resourceSessionId: 'member-resource' },
    ]} />);
    const guests = [...container.querySelectorAll('webview')];
    Object.defineProperty(guests[1], 'getWebContentsId', { value: () => 8 });
    const address = screen.getByLabelText('Browser address') as HTMLInputElement;
    const previousAddress = address.value;
    act(() => panelOpenTabListener?.({ url: 'https://member.example/popup', openerGuestId: 8 }));
    const nextGuests = [...container.querySelectorAll('webview')] as HTMLElement[];
    expect(nextGuests).toHaveLength(3);
    expect(nextGuests[0].style.opacity).toBe('1');
    expect(nextGuests.slice(1).every(guest => guest.style.opacity === '0')).toBe(true);
    expect(address).toHaveProperty('value', previousAddress);
    expect(registerAgentTab).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'member-resource',
      targetId: expect.stringContaining('browser-tab-'),
    }));
  });

  it('honors a captured background popup hint after Agent control ends and presents a later foreground popup', () => {
    const view = render(<BrowserPanelHarness draftKey="delayed-popup-presentation" initialTabs={[pageTab]} />);
    act(() => agentInteractionListener?.({
      sessionId: 'delayed-popup-presentation', targetId: pageTab.targetId,
      busy: true, operationId: 'popup-creating-operation',
    }));
    act(() => agentInteractionListener?.({
      sessionId: 'delayed-popup-presentation', targetId: pageTab.targetId,
      busy: false, operationId: 'popup-creating-operation',
    }));
    expect(screen.queryByTestId('browser-agent-interaction-lock')).toBeNull();
    act(() => panelOpenTabListener?.({
      url: 'https://background.example/', openerGuestId: 7,
      presentation: BrowserTabPresentation.Background,
    }));
    const guests = [...view.container.querySelectorAll('webview')] as HTMLElement[];
    expect(guests).toHaveLength(2);
    expect(guests[0].style.opacity).toBe('1');
    expect(guests[1].style.opacity).toBe('0');
    act(() => panelOpenTabListener?.({
      url: 'https://foreground.example/', openerGuestId: 7,
      presentation: BrowserTabPresentation.Foreground,
    }));
    const updatedGuests = [...view.container.querySelectorAll('webview')] as HTMLElement[];
    expect(updatedGuests).toHaveLength(3);
    expect(updatedGuests.slice(0, 2).every(guest => guest.style.opacity === '0')).toBe(true);
    expect(updatedGuests[2].style.opacity).toBe('1');
  });

  it.each(['inactive', 'Agent-controlled'])(
    'keeps an unsupported POST popup from an %s source out of the current page notices',
    source => {
      const view = render(<BrowserPanelHarness draftKey="post-popup-owner" initialTabs={[
        pageTab, { ...pageTab, id: 'member', targetId: 'member', resourceSessionId: 'member-resource' },
      ]} />);
      const guests = [...view.container.querySelectorAll('webview')];
      Object.defineProperty(guests[1], 'getWebContentsId', { value: () => 8 });
      if (source === 'Agent-controlled') act(() => agentInteractionListener?.({
        sessionId: 'post-popup-owner', targetId: pageTab.targetId,
        busy: true, operationId: 'blocked-post-operation',
      }));
      act(() => panelOpenTabListener?.({
        url: 'https://submit.example/', openerGuestId: source === 'inactive' ? 8 : 7,
        errorCode: 'post-navigation-blocked',
      }));
      expect(screen.queryByRole('status')).toBeNull();
      expect(view.container.querySelectorAll('webview')).toHaveLength(2);
      expect((guests[0] as HTMLElement).style.opacity).toBe('1');
    },
  );

  it('allows a visible user popup while a different execution resource owns a panel operation', () => {
    const onTabsChange = vi.fn();
    const view = render(<BrowserPanelHarness draftKey="unrelated-popup-operation"
      initialTabs={[pageTab]} onTabsChange={onTabsChange}
      agentInteractionStates={[{
        sessionId: 'background-member-resource', ownerSessionId: 'unrelated-popup-operation',
        targetId: BROWSER_AGENT_PANEL_TARGET_ID, busy: true, operationId: 'other-member-operation',
      }]} />);
    expect(screen.queryByTestId('browser-agent-interaction-lock')).toBeNull();
    act(() => panelOpenTabListener?.({
      url: 'https://user-popup.example/', openerGuestId: 7,
      presentation: BrowserTabPresentation.Foreground,
    }));
    const guests = [...view.container.querySelectorAll('webview')] as HTMLElement[];
    expect(guests).toHaveLength(2);
    expect(guests[0].style.opacity).toBe('0');
    expect(guests[1].style.opacity).toBe('1');
    expect((onTabsChange.mock.lastCall![0] as BrowserPanelTab[])[1].resourceSessionId).toBeUndefined();
  });

  it('ignores shell shortcuts from inactive guests and from an Agent controlling the visible guest', () => {
    const tabs: BrowserPanelTab[] = ['b', 'c'].map(id => ({
      id,
      targetId: id,
      url: `https://${id}.example`,
      title: id,
    }));
    const view = render(<BrowserPanelHarness draftKey="shortcut-owner" initialTabs={tabs} />);
    const [visible, hidden] = [...view.container.querySelectorAll('webview')];
    const shortcut = (guest: Element, command: string) =>
      act(() =>
        guest.dispatchEvent(
          Object.assign(new Event('ipc-message'), {
            channel: BROWSER_GUEST_COMMAND_CHANNEL,
            args: [command],
          }),
        ),
      );
    shortcut(hidden, 'new-tab');
    shortcut(hidden, 'next-tab');
    expect(view.container.querySelectorAll('webview')).toHaveLength(2);
    expect((visible as HTMLElement).style.opacity).toBe('1');
    act(() =>
      agentInteractionListener?.({
        sessionId: 'shortcut-owner',
        targetId: 'b',
        busy: true,
        operationId: 'agent-typing',
      }),
    );
    shortcut(visible, 'new-tab');
    shortcut(visible, 'next-tab');
    expect(view.container.querySelectorAll('webview')).toHaveLength(2);
    expect((visible as HTMLElement).style.opacity).toBe('1');
    act(() =>
      agentInteractionListener?.({ sessionId: 'shortcut-owner', targetId: 'b', busy: false }),
    );
    shortcut(visible, 'next-tab');
    expect((hidden as HTMLElement).style.opacity).toBe('1');
  });

  it('does not run a delayed guest focus after the user hides its browser panel', async () => {
    let panel: BrowserPanelHandle | null = null;
    const tabs: BrowserPanelTab[] = ['b', 'c'].map(id => ({
      id,
      targetId: id,
      url: `https://${id}.example`,
      title: id,
    }));
    const view = render(
      <BrowserPanelHarness
        draftKey="deferred-focus-owner"
        initialTabs={tabs}
        panelRef={value => {
          panel = value;
        }}
      />,
    );
    const second = view.container.querySelectorAll('webview')[1] as HTMLElement;
    const focus = vi.spyOn(second, 'focus');
    act(() => panel!.closeTab('b'));
    view.rerender(
      <BrowserPanelHarness draftKey="deferred-focus-owner" initialTabs={tabs} isOpen={false} />,
    );
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(focus).not.toHaveBeenCalled();
    expect(second.style.opacity).toBe('0');
  });

  it('preserves composer focus when an Agent closes the selected browser page', async () => {
    let panel: BrowserPanelHandle | null = null;
    const tabs: BrowserPanelTab[] = ['b', 'c'].map(id => ({
      id,
      targetId: id,
      url: `https://${id}.example`,
      title: id,
    }));
    const view = render(
      <>
        <input aria-label="User composer" />
        <BrowserPanelHarness
          draftKey="agent-close-focus-owner"
          initialTabs={tabs}
          panelRef={value => {
            panel = value;
          }}
        />
      </>,
    );
    const composer = screen.getByLabelText('User composer');
    composer.focus();
    const nextGuest = view.container.querySelectorAll('webview')[1] as HTMLElement;
    const focus = vi.spyOn(nextGuest, 'focus');
    act(() => panel!.closeTab('b', { preserveFocus: true }));
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(view.container.querySelectorAll('webview')).toHaveLength(1);
    expect(nextGuest.style.opacity).toBe('1');
    expect(document.activeElement).toBe(composer);
    expect(focus).not.toHaveBeenCalled();
  });

  it('acknowledges a hidden sibling while retaining the visible page annotation lock', async () => {
    const tabs: BrowserPanelTab[] = ['b', 'c'].map(id => ({
      id,
      targetId: id,
      url: `https://${id}.example`,
      title: id,
      resourceSessionId: `child-${id}`,
      profile: 'embedded',
    }));
    render(<BrowserPanelHarness draftKey="background-ack-owner" initialTabs={tabs} />);
    fireEvent.click(screen.getByLabelText('Add comment'));
    acknowledgeAgentInteraction.mockClear();
    act(() => {
      agentInteractionListener?.({
        sessionId: 'child-c',
        ownerSessionId: 'background-ack-owner',
        targetId: 'c',
        profile: 'embedded',
        busy: true,
        operationId: 'hidden-c',
      });
      agentInteractionListener?.({
        sessionId: 'child-b',
        ownerSessionId: 'background-ack-owner',
        targetId: 'b',
        profile: 'embedded',
        busy: true,
        operationId: 'annotating-b',
      });
      agentInteractionListener?.({
        sessionId: 'child-c',
        ownerSessionId: 'background-ack-owner',
        targetId: 'missing',
        busy: true,
        operationId: 'unknown-target',
      });
      agentInteractionListener?.({
        sessionId: 'child-c',
        ownerSessionId: 'background-ack-owner',
        targetId: 'c',
        profile: 'imported',
        busy: true,
        operationId: 'wrong-profile',
      });
    });
    expect(acknowledgeAgentInteraction).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'child-c',
      targetId: 'c',
      profile: 'embedded',
      operationId: 'hidden-c',
    });
    expect(screen.queryByTestId('browser-agent-interaction-lock')).toBeNull();
    expect(screen.getByLabelText('Stop adding comments')).not.toBeNull();
    fireEvent.click(screen.getByLabelText('Stop adding comments'));
    await waitFor(() =>
      expect(acknowledgeAgentInteraction).toHaveBeenCalledWith({
        sessionId: 'child-b',
        targetId: 'b',
        profile: 'embedded',
        operationId: 'annotating-b',
      }),
    );
    expect(screen.getByTestId('browser-agent-interaction-lock')).not.toBeNull();
  });

  it('keeps a sibling panel operation from blocking the visible resource annotations', () => {
    const tabs: BrowserPanelTab[] = ['b', 'c'].map(id => ({
      id,
      targetId: id,
      url: `https://${id}.example`,
      title: id,
      resourceSessionId: `child-${id}`,
      profile: 'embedded',
    }));
    const view = render(<BrowserPanelHarness draftKey="panel-ack-owner" initialTabs={tabs} />);
    fireEvent.click(screen.getByLabelText('Add comment'));
    acknowledgeAgentInteraction.mockClear();
    const interactions: BrowserAgentInteractionState[] = ['b', 'c'].map(id => ({
      sessionId: `child-${id}`,
      ownerSessionId: 'panel-ack-owner',
      targetId: BROWSER_AGENT_PANEL_TARGET_ID,
      profile: 'embedded',
      busy: true,
      operationId: `panel-${id}`,
    }));
    view.rerender(
      <BrowserPanelHarness
        draftKey="panel-ack-owner"
        initialTabs={tabs}
        agentInteractionStates={interactions}
      />,
    );
    expect(acknowledgeAgentInteraction).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'child-c',
      targetId: BROWSER_AGENT_PANEL_TARGET_ID,
      profile: 'embedded',
      operationId: 'panel-c',
    });
    expect(screen.queryByTestId('browser-agent-interaction-lock')).toBeNull();
    fireEvent.click(screen.getByLabelText('Stop adding comments'));
    expect(acknowledgeAgentInteraction).toHaveBeenCalledWith({
      sessionId: 'child-b',
      targetId: BROWSER_AGENT_PANEL_TARGET_ID,
      profile: 'embedded',
      operationId: 'panel-b',
    });
  });

  it('cleans up a hidden selected browser page without selecting a sibling workspace tab', async () => {
    let panel: BrowserPanelHandle | null = null;
    const select = vi.fn();
    const tabs: BrowserPanelTab[] = ['b', 'c'].map(id => ({
      id,
      targetId: id,
      url: `https://${id}.example`,
      title: id,
    }));
    const view = render(
      <BrowserPanel
        draftKey="hidden-close-owner"
        isOpen={false}
        width={520}
        activeTargetId="b"
        onClose={vi.fn()}
        onWidthChange={vi.fn()}
        onActiveTargetChange={select}
        onAddAnnotation={() => true}
        initialTabs={tabs}
        ref={value => {
          panel = value;
        }}
        embedded
      />,
    );
    act(() => panel!.closeTab('b'));
    await waitFor(() => expect(view.container.querySelectorAll('webview')).toHaveLength(1));
    expect(select).not.toHaveBeenCalled();
  });

  it.each(['unacknowledged', 'already acknowledged'])(
    'keeps an empty panel locked for an %s panel operation',
    acknowledgement => {
      const interaction: BrowserAgentInteractionState = {
        sessionId: 'session-1',
        targetId: BROWSER_AGENT_PANEL_TARGET_ID,
        profile: 'imported',
        busy: true,
        operationId: 'panel-operation-1',
      };
      const acknowledgedPanelInteractions = new WeakSet<BrowserAgentInteractionState>();
      if (acknowledgement === 'already acknowledged') acknowledgedPanelInteractions.add(interaction);
      const { container } = render(
        <BrowserPanelHarness
          draftKey="session-1"
          embedded
          isOpen={false}
          initialTabs={[]}
          agentInteractionStates={[interaction]}
          acknowledgedPanelInteractions={acknowledgedPanelInteractions}
        />,
      );

      expect(container.querySelector('webview')).toBeNull();
      expect(screen.getByTestId('browser-agent-interaction-lock')).not.toBeNull();
      expect(acknowledgedPanelInteractions.has(interaction)).toBe(true);
      if (acknowledgement === 'already acknowledged') {
        expect(acknowledgeAgentInteraction).not.toHaveBeenCalled();
      } else {
        expect(acknowledgeAgentInteraction).toHaveBeenCalledExactlyOnceWith({
          sessionId: 'session-1',
          targetId: BROWSER_AGENT_PANEL_TARGET_ID,
          profile: 'imported',
          operationId: 'panel-operation-1',
        });
      }
    },
  );

  it('keeps two delegated resources separate inside one owner panel, including acknowledgements and close', async () => {
    let panel: BrowserPanelHandle | null = null;
    const onTabsChange = vi.fn();
    const tabs: BrowserPanelTab[] = ['first', 'second'].map(id => ({
      id,
      targetId: id,
      title: id,
      url: `https://${id}.example`,
      resourceSessionId: `resource-${id}`,
      profile: 'embedded',
    }));
    render(
      <BrowserPanelHarness
        draftKey="delegated-owner"
        initialTabs={tabs}
        panelRef={value => {
          panel = value;
        }}
        onTabsChange={onTabsChange}
        onStopTask={vi.fn()}
        onContinueTask={vi.fn()}
      />,
    );
    await waitFor(() =>
      expect(registerAgentTab).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'resource-first',
          targetId: 'first',
        }),
      ),
    );
    expect(registerAgentTab).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'resource-second', targetId: 'second' }),
    );
    expect(
      registerAgentTab.mock.calls.some(([value]) => value.sessionId === 'delegated-owner'),
    ).toBe(false);
    acknowledgeAgentInteraction.mockClear();
    act(() =>
      agentInteractionListener?.({
        sessionId: 'resource-second',
        ownerSessionId: 'delegated-owner',
        targetId: 'first',
        busy: true,
        operationId: 'wrong-resource',
      }),
    );
    expect(acknowledgeAgentInteraction).not.toHaveBeenCalled();
    act(() =>
      agentInteractionListener?.({
        sessionId: 'resource-first',
        ownerSessionId: 'delegated-owner',
        targetId: 'first',
        busy: true,
        operationId: 'first-operation',
      }),
    );
    await waitFor(() =>
      expect(acknowledgeAgentInteraction).toHaveBeenCalledWith({
        sessionId: 'resource-first',
        targetId: 'first',
        operationId: 'first-operation',
      }),
    );
    act(() => panel!.closeTab('first', { resourceSessionId: 'resource-second' }));
    expect(onTabsChange.mock.lastCall?.[0]).toHaveLength(2);
    act(() => panel!.closeTab('first', { resourceSessionId: 'resource-first' }));
    await waitFor(() =>
      expect(onTabsChange.mock.lastCall?.[0]).toEqual([
        expect.objectContaining({
          targetId: 'second',
          resourceSessionId: 'resource-second',
        }),
      ]),
    );
    expect(unregisterAgentTab).toHaveBeenCalledWith({
      sessionId: 'resource-first',
      targetId: 'first',
    });
    expect(unregisterAgentTab).not.toHaveBeenCalledWith({
      sessionId: 'resource-second',
      targetId: 'first',
    });
  });

  it('locks agent mutations while the user is annotating the live page', async () => {
    const tab: BrowserPanelTab = {
      id: 'annotation-tab',
      targetId: 'annotation-tab',
      title: '',
      url: 'https://example.com',
      profile: 'embedded',
    };
    render(<BrowserPanelHarness draftKey="session-1" initialTabs={[tab]} />);

    fireEvent.click(screen.getByLabelText('Add comment'));
    await waitFor(() =>
      expect(setUserInteractionState).toHaveBeenCalledWith({
        sessionId: 'session-1',
        targetId: 'annotation-tab',
        busy: true,
      }),
    );

    fireEvent.click(screen.getByLabelText('Stop adding comments'));
    await waitFor(() =>
      expect(setUserInteractionState).toHaveBeenCalledWith({
        sessionId: 'session-1',
        targetId: 'annotation-tab',
        busy: false,
      }),
    );
  });

  it('keeps annotation controls usable when a cross-profile panel lock arrives', async () => {
    const tab: BrowserPanelTab = {
      id: 'annotation-tab',
      targetId: 'annotation-tab',
      title: '',
      url: 'https://example.com',
      profile: 'embedded',
    };
    const interaction: BrowserAgentInteractionState = {
      sessionId: 'session-1',
      targetId: BROWSER_AGENT_PANEL_TARGET_ID,
      profile: 'imported',
      busy: true,
      operationId: 'imported-operation',
    };
    const { rerender } = render(<BrowserPanelHarness draftKey="session-1" initialTabs={[tab]} />);
    fireEvent.click(screen.getByLabelText('Add comment'));
    await waitFor(() =>
      expect(setUserInteractionState).toHaveBeenCalledWith(
        expect.objectContaining({ targetId: 'annotation-tab', busy: true }),
      ),
    );
    acknowledgeAgentInteraction.mockClear();

    rerender(
      <BrowserPanelHarness
        draftKey="session-1"
        initialTabs={[tab]}
        agentInteractionStates={[interaction]}
      />,
    );
    expect(screen.queryByTestId('browser-agent-interaction-lock')).toBeNull();
    expect(acknowledgeAgentInteraction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('Stop adding comments'));
    await waitFor(() =>
      expect(screen.getByTestId('browser-agent-interaction-lock')).not.toBeNull(),
    );
    expect(acknowledgeAgentInteraction).toHaveBeenCalledWith({
      sessionId: 'session-1',
      targetId: BROWSER_AGENT_PANEL_TARGET_ID,
      profile: 'imported',
      operationId: 'imported-operation',
    });
  });

  it('keeps popups opened by an imported-profile tab in that profile', async () => {
    const importedTab: BrowserPanelTab = {
      id: 'imported-popup-opener',
      targetId: 'imported-popup-opener',
      title: '',
      url: 'https://signed-in.example',
      profile: 'imported',
    };
    const { container } = render(<BrowserPanelHarness initialTabs={[importedTab]} />);

    panelOpenTabListener?.({
      url: 'https://popup.example/path',
      openerGuestId: 7,
    });

    await waitFor(() => expect(container.querySelectorAll('webview')).toHaveLength(2));
    const popup = [...container.querySelectorAll('webview')].find(
      webview => webview.getAttribute('src') === 'https://popup.example/path',
    );
    expect(popup?.getAttribute('partition')).toBe('persist:justdo-browser-imported');
  });

  it('keeps the active named profile in browser annotation context', async () => {
    const onAddAnnotation = vi.fn((_annotation: BrowserAnnotationDraft) => true);
    const namedProfileTab: BrowserPanelTab = {
      id: 'named-profile-tab',
      targetId: 'named-profile-tab',
      title: 'Signed in',
      url: 'https://signed-in.example',
      profile: '1-work',
    };
    defineWebviewMethod(
      'capturePage',
      vi.fn().mockResolvedValue({
        getSize: () => ({ width: 100, height: 100 }),
        toDataURL: () => 'data:image/png;base64,AAAA',
      }),
    );
    vi.stubGlobal(
      'Image',
      class Image {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;

        set src(_value: string) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({
      beginPath: vi.fn(),
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      lineTo: vi.fn(),
      moveTo: vi.fn(),
      restore: vi.fn(),
      save: vi.fn(),
      setLineDash: vi.fn(),
      setTransform: vi.fn(),
      stroke: vi.fn(),
      strokeRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/png;base64,BBBB',
    );
    const { container } = render(
      <BrowserPanelHarness initialTabs={[namedProfileTab]} onAddAnnotation={onAddAnnotation} />,
    );

    fireEvent.click(screen.getByLabelText('Switch annotation tool'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Add comment' }));
    fireEvent.click(container.querySelector('canvas')!, { clientX: 24, clientY: 24 });
    const comment = await screen.findByRole('textbox', { name: 'Add a comment…' });
    fireEvent.change(comment, { target: { value: 'Check this control' } });
    fireEvent.click(screen.getByLabelText('Add annotation and comment to chat'));

    await waitFor(() => expect(onAddAnnotation).toHaveBeenCalledOnce());
    expect(onAddAnnotation.mock.calls[0]?.[0].modelContext).toContain('"profile":"1-work"');
  });

  it('ignores popup events emitted by a webview owned by another retained panel', async () => {
    const { container } = render(<BrowserPanelHarness draftKey="popup-routing-isolation" />);
    expect(container.querySelectorAll('webview')).toHaveLength(1);

    panelOpenTabListener?.({ url: 'https://foreign-popup.example', openerGuestId: 99 });

    await waitFor(() => expect(container.querySelectorAll('webview')).toHaveLength(1));
  });

  it('reports a blocked target=_blank form submission without opening a GET tab', async () => {
    const { container } = render(<BrowserPanelHarness />);
    const initialTabCount = container.querySelectorAll('webview').length;

    panelOpenTabListener?.({
      url: 'https://example.com/submit',
      errorCode: 'post-navigation-blocked',
    });

    expect(await screen.findByRole('status')).toHaveProperty(
      'textContent',
      'This page tried to submit a form in a new tab. The unsupported request was blocked.',
    );
    expect(container.querySelectorAll('webview')).toHaveLength(initialTabCount);
  });

  it('collects website authentication credentials for the owning guest', async () => {
    render(<BrowserPanelHarness />);

    panelHttpAuthListener?.({
      id: 'auth-1',
      guestId: 7,
      host: 'private.example.com',
      port: 443,
      realm: 'Members',
      scheme: 'basic',
    });

    fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(respondToPanelHttpAuth).toHaveBeenCalledWith({
      id: 'auth-1',
      guestId: 7,
      username: 'alice',
      password: 'secret',
    });
  });

  it('keeps authentication input usable during agent control and parent updates', async () => {
    const { container } = render(
      <BrowserPanelHarness
        draftKey="auth-locked"
        agentInteractionStates={[
          {
            sessionId: 'auth-locked',
            targetId: BROWSER_AGENT_PANEL_TARGET_ID,
            profile: 'embedded',
            busy: true,
          },
        ]}
      />,
    );
    act(() =>
      panelHttpAuthListener?.({
        id: 'locked-auth',
        guestId: 7,
        host: 'private.example',
        port: 443,
        realm: '',
        scheme: 'basic',
      }),
    );
    const password = await screen.findByLabelText('Password');
    password.focus();
    expect(fireEvent.keyDown(password, { key: 's' })).toBe(true);
    fireEvent.change(password, { target: { value: 'secret' } });
    act(() => container.querySelector('webview')?.dispatchEvent(new Event('page-title-updated')));
    expect(document.activeElement).toBe(password);
    act(() => panelHttpAuthDismissedListener?.({ id: 'locked-auth', guestId: 7 }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('defers hidden-panel authentication and cancels pending requests on unmount', () => {
    const view = render(<BrowserPanelHarness isOpen={false} draftKey="hidden-auth" />);
    act(() =>
      panelHttpAuthListener?.({
        id: 'hidden-auth',
        guestId: 7,
        host: 'private.example',
        port: 443,
        realm: '',
        scheme: 'basic',
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    view.rerender(<BrowserPanelHarness isOpen draftKey="hidden-auth" />);
    expect(screen.getByRole('dialog')).toBeTruthy();
    view.unmount();
    expect(respondToPanelHttpAuth).toHaveBeenCalledWith({ id: 'hidden-auth', guestId: 7 });
  });

  it('ignores authentication notifications while a guest is detached', () => {
    render(<BrowserPanelHarness draftKey="detached-auth" />);
    defineWebviewMethod('getWebContentsId', () => {
      throw new Error('detached');
    });
    expect(() =>
      act(() =>
        panelHttpAuthListener?.({
          id: 'detached-auth',
          guestId: 7,
          host: 'private.example',
          port: 443,
          realm: '',
          scheme: 'basic',
        }),
      ),
    ).not.toThrow();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['Add comment', 'Draw annotation', 'Rectangle annotation'])(
    'forwards wheel input to the page while using %s',
    tool => {
      const { container } = render(<BrowserPanelHarness initialTabs={[pageTab]} />);
      const guest = container.querySelector('webview')!;
      const sendInputEvent = vi.fn().mockResolvedValue(undefined);
      Object.assign(guest, { sendInputEvent });
      fireEvent(guest, new Event('dom-ready'));
      fireEvent.click(screen.getByLabelText('Switch annotation tool'));
      fireEvent.click(screen.getByRole('menuitemradio', { name: tool }));
      const canvas = container.querySelector('canvas')!;
      const wheel = new WheelEvent('wheel', {
        clientX: 24,
        clientY: 32,
        deltaX: 5,
        deltaY: 120,
        cancelable: true,
      });
      fireEvent(canvas, wheel);
      expect(wheel.defaultPrevented).toBe(true);
      expect(sendInputEvent).toHaveBeenCalledWith({
        type: 'mouseWheel',
        x: 24,
        y: 32,
        deltaX: -5,
        deltaY: -120,
        canScroll: true,
      });
      fireEvent.wheel(canvas, { deltaY: 3, deltaMode: 1 });
      expect(sendInputEvent).toHaveBeenLastCalledWith(expect.objectContaining({ deltaY: -48 }));
    },
  );

  it('invalidates viewport selection on scroll while retaining the comment draft', async () => {
    const { container } = render(<BrowserPanelHarness initialTabs={[pageTab]} />);
    const guest = container.querySelector('webview')!;
    Object.assign(guest, { sendInputEvent: vi.fn().mockResolvedValue(undefined) });
    fireEvent(guest, new Event('dom-ready'));
    fireEvent.click(screen.getByLabelText('Add comment'));
    const canvas = container.querySelector('canvas')!;
    fireEvent.click(canvas, { clientX: 24, clientY: 24 });
    fireEvent.change(await screen.findByRole('textbox', { name: 'Add a comment…' }), {
      target: { value: 'Keep my comment' },
    });
    fireEvent.wheel(canvas, { deltaY: 120 });
    fireEvent(
      guest,
      Object.assign(new Event('ipc-message'), {
        channel: 'justdo-browser-viewport-changed',
        args: [],
      }),
    );
    expect(screen.queryByTestId('browser-annotation-composer')).toBeNull();
    expect(screen.getByLabelText('Stop adding comments')).toBeTruthy();
    fireEvent.click(canvas, { clientX: 24, clientY: 24 });
    expect(
      ((await screen.findByRole('textbox', { name: 'Add a comment…' })) as HTMLInputElement).value,
    ).toBe('Keep my comment');
  });

  it('opens an editable comment box after locking an inspected element', async () => {
    const { container } = render(<BrowserPanelHarness initialTabs={[pageTab]} />);
    fireEvent.click(screen.getByLabelText('Switch annotation tool'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Add comment' }));
    const canvas = container.querySelector('canvas');
    expect(canvas).not.toBeNull();
    expect(canvas?.className).toContain('browser-element-annotation-cursor');
    fireEvent.click(canvas!, { clientX: 24, clientY: 24 });

    expect(await screen.findByRole('textbox', { name: 'Add a comment…' })).toBeTruthy();
    expect(screen.queryByText('a#docs.link')).toBeNull();
    expect(screen.getByRole('button', { name: 'Expand HTML element details' })).toBeTruthy();
    const composer = screen.getByTestId('browser-annotation-composer');
    expect(composer.style.top).toBe('54px');
    expect(composer.style.bottom).toBe('');
  });

  it.each(['Escape', 'tool'])('clears an inspected annotation with %s', async action => {
    const { container } = render(<BrowserPanelHarness initialTabs={[pageTab]} />);
    fireEvent.click(screen.getByLabelText('Switch annotation tool'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Add comment' }));
    fireEvent.click(container.querySelector('canvas')!, { clientX: 24, clientY: 24 });
    const input = await screen.findByRole('textbox', { name: 'Add a comment…' });
    fireEvent.change(input, { target: { value: 'Discard this comment' } });

    if (action === 'Escape') fireEvent.keyDown(input, { key: 'Escape' });
    else fireEvent.click(screen.getByLabelText('Stop adding comments'));

    expect(screen.queryByTestId('browser-annotation-composer')).toBeNull();
    const tool = screen.getByLabelText(
      action === 'Escape' ? 'Stop adding comments' : 'Add comment',
    );
    expect(tool.getAttribute('aria-pressed')).toBe(String(action === 'Escape'));
    if (action === 'tool') fireEvent.click(tool);
    fireEvent.click(container.querySelector('canvas')!, { clientX: 24, clientY: 24 });
    expect(
      ((await screen.findByRole('textbox', { name: 'Add a comment…' })) as HTMLInputElement).value,
    ).toBe('');
  });

  it.each([
    ['Draw annotation', 'Stop drawing', 'Escape'],
    ['Draw annotation', 'Stop drawing', 'tool'],
    ['Rectangle annotation', 'Stop rectangle annotation', 'Escape'],
    ['Rectangle annotation', 'Stop rectangle annotation', 'tool'],
  ])('clears %s using %s (%s)', async (label, activeLabel, action) => {
    const context = {
      beginPath: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      lineTo: vi.fn(),
      moveTo: vi.fn(),
      restore: vi.fn(),
      save: vi.fn(),
      setLineDash: vi.fn(),
      setTransform: vi.fn(),
      stroke: vi.fn(),
      strokeRect: vi.fn(),
    };
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 200,
      bottom: 200,
      width: 200,
      height: 200,
      toJSON: () => ({}),
    });
    const { container } = render(<BrowserPanelHarness initialTabs={[pageTab]} />);
    fireEvent.click(screen.getByLabelText('Switch annotation tool'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: label }));
    const canvas = container.querySelector('canvas')!;
    canvas.setPointerCapture = vi.fn();
    const pointer = (type: string, x: number) =>
      fireEvent(
        canvas,
        Object.assign(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: x }), {
          pointerId: 1,
        }),
      );
    pointer('pointerdown', 20);
    pointer('pointermove', 80);
    pointer('pointerup', 80);
    await screen.findByTestId('browser-annotation-composer');
    const draw = label === 'Draw annotation' ? context.stroke : context.strokeRect;
    expect(draw).toHaveBeenCalled();
    draw.mockClear();

    if (action === 'Escape')
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Add a comment…' }), { key: 'Escape' });
    else fireEvent.click(screen.getByLabelText(activeLabel));

    expect(screen.queryByTestId('browser-annotation-composer')).toBeNull();
    expect(draw).not.toHaveBeenCalled();
    expect(
      screen.getByLabelText(action === 'Escape' ? activeLabel : label).getAttribute('aria-pressed'),
    ).toBe(String(action === 'Escape'));
  });

  it('dismisses the tool menu with Escape before clearing the active annotation', async () => {
    const { container } = render(<BrowserPanelHarness initialTabs={[pageTab]} />);
    fireEvent.click(screen.getByLabelText('Switch annotation tool'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Add comment' }));
    fireEvent.click(container.querySelector('canvas')!, { clientX: 24, clientY: 24 });
    const input = await screen.findByRole('textbox', { name: 'Add a comment…' });
    fireEvent.change(input, { target: { value: 'Keep this comment' } });
    fireEvent.click(screen.getByLabelText('Switch annotation tool'));

    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'Add comment' }), {
      key: 'Escape',
    });

    expect(screen.queryByRole('menu', { name: 'Choose annotation tool' })).toBeNull();
    expect(
      (screen.getByRole('textbox', { name: 'Add a comment…' }) as HTMLInputElement).value,
    ).toBe('Keep this comment');
    expect(screen.getByLabelText('Stop adding comments').getAttribute('aria-pressed')).toBe('true');
  });

  it('describes icon-only tools on hover', async () => {
    render(<BrowserPanelHarness initialTabs={[pageTab]} />);
    const inspectButton = screen.getByLabelText('Add comment');

    expect(screen.queryByLabelText('Interact with page')).toBeNull();
    expect(inspectButton.className).toContain('bg-transparent');
    expect(inspectButton.className).not.toContain('bg-primary-muted');

    fireEvent.mouseEnter(inspectButton.parentElement!);

    expect((await screen.findByRole('tooltip')).textContent).toBe('Add comment');

    fireEvent.click(inspectButton);

    expect(inspectButton.getAttribute('aria-pressed')).toBe('true');
    expect(inspectButton.getAttribute('aria-label')).toBe('Stop adding comments');
    expect(inspectButton.className).toContain('ring-primary/55');
    expect(inspectButton.className).not.toContain('bg-primary-muted');
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.click(inspectButton);

    expect(inspectButton.getAttribute('aria-pressed')).toBe('false');
    expect(inspectButton.getAttribute('aria-label')).toBe('Add comment');
    expect(inspectButton.className).not.toContain('ring-primary/55');
  });

  it('keeps annotation tools in the address row without a redundant title bar', () => {
    render(<BrowserPanelHarness initialTabs={[pageTab]} />);
    const address = screen.getByLabelText('Browser address');
    const inspectButton = screen.getByLabelText('Add comment');
    const toolGroup = screen.getByTestId('browser-annotation-tool-group');

    expect(inspectButton.closest('form')).toBe(address.closest('form'));
    expect(toolGroup.className).toContain('border-border/70');
    expect(toolGroup.querySelectorAll('button')).toHaveLength(2);
    expect(screen.queryByLabelText('Undo')).toBeNull();
    expect(screen.queryByLabelText('Clear annotations')).toBeNull();
    expect(toolGroup.querySelector('.h-px, .w-px')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Browser' })).toBeNull();
    expect(screen.getByLabelText('Close browser panel')).toBeTruthy();
  });

  it('opens a browser-style overflow menu and wires supported page actions', async () => {
    const onRequestBrowserSettings = vi.fn();
    const { container } = render(
      <BrowserPanelHarness onRequestBrowserSettings={onRequestBrowserSettings} />,
    );
    fireEvent(container.querySelector('webview')!, new Event('dom-ready'));

    fireEvent.click(screen.getByLabelText('More browser options'));
    const menu = screen.getByRole('menu', { name: 'Browser menu' });
    expect(menu).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Find in page' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Print' })).toBeTruthy();
    expect(screen.getByText('Zoom')).toBeTruthy();
    expect(
      screen
        .getByRole('menuitem', { name: 'Import cookies and passwords' })
        .hasAttribute('disabled'),
    ).toBe(false);
    expect(screen.getByRole('menuitem', { name: 'History' }).hasAttribute('disabled')).toBe(false);
    expect(screen.getByRole('menuitem', { name: 'Downloads' }).hasAttribute('disabled')).toBe(
      false,
    );
    expect(screen.queryByRole('menuitem', { name: 'Passwords and autofill' })).toBeNull();

    fireEvent.click(screen.getByLabelText('Zoom in'));
    expect(setZoomFactor).toHaveBeenCalledWith(1.1);
    expect(screen.getByText('110%')).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Find in page' }));
    const findInput = screen.getByLabelText('Find in page');
    fireEvent.change(findInput, { target: { value: 'docs' } });
    await waitFor(() => expect(findInPage).toHaveBeenCalledWith('docs', expect.any(Object)));
    fireEvent.click(screen.getByLabelText('Close find'));
    expect(stopFind).toHaveBeenCalledWith('clearSelection');

    fireEvent.click(screen.getByLabelText('More browser options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Developer tools' }));
    expect(openDevTools).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByLabelText('More browser options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'History' }));
    expect(onRequestBrowserSettings).toHaveBeenCalledWith('history');

    fireEvent.click(screen.getByLabelText('More browser options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Downloads' }));
    expect(onRequestBrowserSettings).toHaveBeenCalledWith('downloads');

    fireEvent.click(screen.getByLabelText('More browser options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Browser settings' }));
    expect(onRequestBrowserSettings).toHaveBeenLastCalledWith();
  });

  it('refreshes an open find bar and ignores results from the previous document', () => {
    const { container } = render(<BrowserPanelHarness draftKey="find-after-navigation" initialTabs={[pageTab]} />);
    const guest = container.querySelector('webview')!;
    findInPage.mockReturnValueOnce(10).mockReturnValueOnce(11);
    fireEvent.click(screen.getByLabelText('More browser options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Find in page' }));
    fireEvent.change(screen.getByLabelText('Find in page'), { target: { value: 'docs' } });
    const reportMatches = (requestId: number, matches: number) =>
      fireEvent(guest, Object.assign(new Event('found-in-page'), {
        result: { requestId, activeMatchOrdinal: 1, matches },
      }));
    reportMatches(10, 3);
    expect(screen.getByText('1/3')).toBeTruthy();

    fireEvent(guest, Object.assign(new Event('did-navigate'), {
      url: 'https://example.com/next', isMainFrame: true,
    }));
    reportMatches(10, 3);
    expect(screen.queryByText('1/3')).toBeNull();
    fireEvent(guest, new Event('dom-ready'));
    reportMatches(11, 2);
    expect(screen.getByText('1/2')).toBeTruthy();
  });

  it('prints the current page through the asynchronous webview API', async () => {
    const { container } = render(<BrowserPanelHarness />);
    fireEvent(container.querySelector('webview')!, new Event('dom-ready'));

    fireEvent.click(screen.getByLabelText('More browser options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Print' }));

    await waitFor(() => expect(printPage).toHaveBeenCalledWith({ silent: false }));
  });

  it('shows a localized error when webview printing rejects', async () => {
    printPage.mockRejectedValueOnce(new Error('Printer unavailable'));
    const { container } = render(<BrowserPanelHarness />);
    fireEvent(container.querySelector('webview')!, new Event('dom-ready'));

    fireEvent.click(screen.getByLabelText('More browser options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Print' }));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(i18nService.t('browserMenuPrintFailed')),
    );
  });

  it('opens a guarded Chrome data import dialog from the overflow menu', async () => {
    const { container } = render(<BrowserPanelHarness />);
    fireEvent(container.querySelector('webview')!, new Event('dom-ready'));

    fireEvent.click(screen.getByLabelText('More browser options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Import cookies and passwords' }));

    expect(screen.getByRole('dialog', { name: 'Import from browser' })).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByLabelText('Import source') as HTMLSelectElement).value).toBe('Default'),
    );
    expect(
      screen.getByRole('switch', { name: 'Saved passwords' }).getAttribute('aria-checked'),
    ).toBe('true');
    const cookieSwitch = screen.getByRole('switch', { name: 'Cookies' });
    expect(cookieSwitch.getAttribute('aria-checked')).toBe('false');
    expect(
      screen.getByText(
        'Sign-in cookies from recent Chrome versions are usually protected, so this is off by default',
      ),
    ).toBeTruthy();
    const importButton = screen.getByRole('button', { name: 'Import' });
    expect(importButton.hasAttribute('disabled')).toBe(true);

    fireEvent.click(cookieSwitch);
    fireEvent.click(
      screen.getByLabelText(
        'I understand and allow the app to read and import the selected Chrome data locally',
      ),
    );
    expect(importButton.hasAttribute('disabled')).toBe(false);
    fireEvent.click(importButton);
    await waitFor(() => expect(importData).toHaveBeenCalledOnce());
    expect(importData).toHaveBeenCalledWith({
      sourceId: 'Default',
      passwords: true,
      cookies: true,
      history: true,
      approved: true,
    });
    expect(reload).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Import from browser' })).toBeNull(),
    );
    expect(screen.getByRole('status').textContent).toContain(
      'Imported: 2 passwords, 3 cookies, and 4 history entries.',
    );
    fireEvent.click(screen.getByLabelText('Dismiss browser notification'));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('recovers when Chrome profile discovery rejects', async () => {
    listImportSources.mockRejectedValueOnce(new Error('native path SHOULD_NOT_RENDER'));
    render(<BrowserPanelHarness />);

    fireEvent.click(screen.getByLabelText('More browser options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Import cookies and passwords' }));

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Unable to read the Chrome profile',
    );
    expect(screen.queryByText(/SHOULD_NOT_RENDER/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Import' }).hasAttribute('disabled')).toBe(true);
  });

  it('requires confirmation in trusted host UI before filling a saved credential', async () => {
    const { container } = render(<BrowserPanelHarness />);
    const webview = container.querySelector('webview')!;
    const offer = new Event('ipc-message');
    Object.assign(offer, { channel: 'justdo-browser-credentials:offer', args: ['credential-offer-id'] });

    fireEvent(webview, offer);

    expect(
      await screen.findByText('Use the sign-in information saved for this site?'),
    ).toBeTruthy();
    expect(guestSend).not.toHaveBeenCalledWith('justdo-browser-credentials:fill', expect.anything(), true);
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }));
    expect(guestSend).toHaveBeenCalledWith('justdo-browser-credentials:fill', 'credential-offer-id', true);
    expect(screen.queryByText('Use the sign-in information saved for this site?')).toBeNull();
  });

  it('clears selected browser data through the privileged browser service', async () => {
    const { container } = render(<BrowserPanelHarness />);
    fireEvent(container.querySelector('webview')!, new Event('dom-ready'));

    fireEvent.click(screen.getByLabelText('More browser options'));
    const clearMenuItem = screen.getByRole('menuitem', { name: 'Clear browsing data' });
    expect(clearMenuItem.hasAttribute('disabled')).toBe(false);
    fireEvent.click(clearMenuItem);

    expect(screen.getByRole('dialog', { name: 'Clear browsing data' })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByText('12 entries, most recently from example.com')).toBeTruthy(),
    );
    expect(screen.getByText('Sites currently storing cookies: 3')).toBeTruthy();
    expect(screen.getByText(/Chromium can only clear all cookies/)).toBeTruthy();
    expect(screen.queryByLabelText('Site settings')).toBeNull();

    vi.useFakeTimers();
    try {
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Delete data' })));

      expect(clearBrowsingData).toHaveBeenCalledOnce();
      expect(clearBrowsingData).toHaveBeenCalledWith({
        range: 'hour',
        selection: {
          history: true,
          cookiesAndSiteData: true,
          cache: true,
          downloads: true,
          autofill: false,
        },
      });
      expect(reload).not.toHaveBeenCalled();
      const notice = screen.getByRole('status');
      expect(notice.textContent).toContain('Selected browsing data cleared');
      expect(notice.parentElement?.classList.contains('absolute')).toBe(true);

      act(() => vi.advanceTimersByTime(3_500));
      expect(screen.queryByRole('status')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('states clearly when protected Chrome cookies did not transfer sign-in state', async () => {
    importData.mockResolvedValueOnce({
      success: true,
      imported: { passwords: 4, cookies: 0, history: 4897 },
      skippedAppBound: { passwords: 0, cookies: 3120 },
    });
    render(<BrowserPanelHarness />);

    fireEvent.click(screen.getByLabelText('More browser options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Import cookies and passwords' }));
    await waitFor(() => expect(screen.getByLabelText('Import source')).toBeTruthy());
    fireEvent.click(screen.getByRole('switch', { name: 'Cookies' }));
    fireEvent.click(
      screen.getByLabelText(
        'I understand and allow the app to read and import the selected Chrome data locally',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    const notice = await screen.findByRole('status');
    expect(notice.textContent).toContain(
      'Imported: 4 passwords, 0 cookies, and 4897 history entries.',
    );
    expect(notice.textContent).toContain('Chrome sign-in state was not transferred.');
    expect(notice.textContent).toContain(
      '3120 cookies protected by Chrome app-bound encryption could not be transferred.',
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it('keeps import failures bounded and does not render native command details', async () => {
    importData.mockResolvedValueOnce({
      success: false,
      errorCode: 'decrypt-failed',
      error: 'Command failed with encrypted payload SHOULD_NOT_RENDER',
    });
    render(<BrowserPanelHarness />);

    fireEvent.click(screen.getByLabelText('More browser options'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Import cookies and passwords' }));
    const dialog = screen.getByRole('dialog', { name: 'Import from browser' });
    await waitFor(() => expect(screen.getByLabelText('Import source')).toBeTruthy());
    fireEvent.click(
      screen.getByLabelText(
        'I understand and allow the app to read and import the selected Chrome data locally',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Unable to decrypt Chrome data. Make sure Chrome belongs to the current Windows user.',
    );
    expect(screen.queryByText(/SHOULD_NOT_RENDER/)).toBeNull();
    expect(dialog.className).toContain('max-h-[calc(100vh-2rem)]');
    expect(dialog.querySelector('.overflow-y-auto')).toBeTruthy();
  });

  it('combines drawing modes into a remembered annotation tool picker', () => {
    render(<BrowserPanelHarness initialTabs={[pageTab]} />);
    const defaultTool = screen.getByLabelText('Add comment');
    expect(defaultTool).toBeTruthy();
    expect(screen.queryByLabelText('Rectangle annotation')).toBeNull();

    fireEvent.click(defaultTool);
    expect(defaultTool.getAttribute('aria-pressed')).toBe('true');
    expect(defaultTool.getAttribute('aria-label')).toBe('Stop adding comments');
    expect(defaultTool.className).toContain('ring-primary/55');

    fireEvent.click(defaultTool);
    expect(defaultTool.getAttribute('aria-pressed')).toBe('false');
    expect(defaultTool.getAttribute('aria-label')).toBe('Add comment');

    fireEvent.click(screen.getByLabelText('Switch annotation tool'));
    const rectangleOption = screen.getByRole('menuitemradio', {
      name: 'Rectangle annotation',
    });
    fireEvent.click(rectangleOption);

    const rectangleTool = screen.getByLabelText('Stop rectangle annotation');
    expect(rectangleTool.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('menu', { name: 'Choose annotation tool' })).toBeNull();
    fireEvent.click(screen.getByLabelText('Switch annotation tool'));
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(3);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Add comment' }));
    const commentTool = screen.getByLabelText('Stop adding comments');
    expect(commentTool.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(commentTool);
    expect(screen.getByLabelText('Add comment').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByLabelText('Switch annotation tool'));
    expect(
      screen.getByRole('menuitemradio', { name: 'Add comment' }).getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('shows the browser-session favicon next to its tab title', async () => {
    const { container } = render(<BrowserPanelHarness />);
    const webview = container.querySelector('webview')!;
    const titleEvent = new Event('page-title-updated');
    Object.assign(titleEvent, { title: 'Example Docs' });
    webview.dispatchEvent(titleEvent);
    const faviconUrl = 'data:image/png;base64,aWNvbg==';
    act(() => {
      panelFaviconUpdatedListener?.({ guestId: 7, url: webview.getAttribute('src')!, faviconUrl });
    });

    const tab = container.querySelector('[data-browser-tab-id]')!;
    await waitFor(() => expect(tab.querySelector('img')?.getAttribute('src')).toBe(faviconUrl));
    expect(tab.textContent).toContain('Example Docs');
  });

  it('ignores favicon updates for another guest or an earlier page and clears on navigation', async () => {
    const { container } = render(<BrowserPanelHarness draftKey="favicon-ownership" />);
    const webview = container.querySelector('webview')!;
    const url = webview.getAttribute('src')!;
    const faviconUrl = 'data:image/png;base64,aWNvbg==';
    const tab = container.querySelector('[data-browser-tab-id]')!;
    act(() => {
      panelFaviconUpdatedListener?.({ guestId: 8, url, faviconUrl });
      panelFaviconUpdatedListener?.({ guestId: 7, url: 'https://earlier.example/', faviconUrl });
    });
    expect(tab.querySelector('img')).toBeNull();
    act(() => panelFaviconUpdatedListener?.({ guestId: 7, url, faviconUrl }));
    await waitFor(() => expect(tab.querySelector('img')).not.toBeNull());
    act(() => panelFaviconUpdatedListener?.({ guestId: 7, url }));
    await waitFor(() => expect(tab.querySelector('img')).toBeNull());
    expect(tab.querySelector('svg')).not.toBeNull();
  });

  it('publishes page tabs to the shared display bar when embedded', async () => {
    const onTabsChange = vi.fn();
    render(<BrowserPanelHarness embedded onTabsChange={onTabsChange} />);

    await waitFor(() => expect(onTabsChange).toHaveBeenCalled());
    const lastCall = onTabsChange.mock.calls[onTabsChange.mock.calls.length - 1];
    expect(lastCall?.[0].length).toBeGreaterThan(0);
    expect(screen.queryByRole('tablist', { name: 'Browser tabs' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Browser address' })).toBeTruthy();
  });

  it('shows and copies the source path for a local HTML preview', async () => {
    let panelHandle: BrowserPanelHandle | null = null;
    const onTabsChange = vi.fn();
    render(
      <BrowserPanelHarness
        embedded
        panelRef={instance => {
          panelHandle = instance;
        }}
        onTabsChange={onTabsChange}
      />,
    );
    const previewUrl = 'http://127.0.0.1:43128/token/report.html';
    const sourceFilePath = 'C:\\reports\\report.html';

    act(() => panelHandle?.openTab(previewUrl, { sourceFilePath }));

    expect(
      (screen.getByRole('combobox', { name: 'Browser address' }) as HTMLInputElement).value,
    ).toBe(sourceFilePath);
    await waitFor(() => expect(onTabsChange).toHaveBeenCalled());
    const latestCall = onTabsChange.mock.calls[onTabsChange.mock.calls.length - 1];
    const tabs = latestCall?.[0] as BrowserPanelTab[];
    act(() => panelHandle?.openTabContextMenu(tabs[tabs.length - 1]!.targetId, 40, 40));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy file path' }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(sourceFilePath));
  });

  it('preserves the source path when reopening a closed local HTML tab', async () => {
    let panelHandle: BrowserPanelHandle | null = null;
    const onTabsChange = vi.fn();
    const { container } = render(
      <BrowserPanelHarness
        embedded
        panelRef={instance => {
          panelHandle = instance;
        }}
        onTabsChange={onTabsChange}
      />,
    );
    await waitFor(() => expect(onTabsChange).toHaveBeenCalled());
    let tabs = onTabsChange.mock.calls[
      onTabsChange.mock.calls.length - 1
    ]?.[0] as BrowserPanelTab[];
    act(() => tabs.forEach(tab => panelHandle?.closeTab(tab.targetId)));
    act(() => panelHandle?.openTab());
    act(() =>
      panelHandle?.openTab('http://127.0.0.1:43128/token/report.html', {
        sourceFilePath: 'C:\\reports\\report.html',
        sourcePreviewUrl: 'http://127.0.0.1:43128/token/report.html',
        sourceRootPath: 'C:\\reports',
        sourcePreviewRootUrl: 'http://127.0.0.1:43128/token/',
      }),
    );
    await waitFor(() => {
      const latest = onTabsChange.mock.calls[onTabsChange.mock.calls.length - 1]?.[0];
      expect(latest).toHaveLength(2);
    });
    tabs = onTabsChange.mock.calls[onTabsChange.mock.calls.length - 1]?.[0] as BrowserPanelTab[];
    act(() => panelHandle?.closeTab(tabs[1]!.targetId));
    const command = new Event('ipc-message');
    Object.assign(command, { channel: 'justdo-browser-command', args: ['reopen-tab'] });
    fireEvent(container.querySelector('webview')!, command);

    await waitFor(() =>
      expect((screen.getByLabelText('Browser address') as HTMLInputElement).value).toBe(
        'C:\\reports\\report.html',
      ),
    );
  });

  it('opens the original tab menu from the shared display bar when embedded', async () => {
    let panelHandle: BrowserPanelHandle | null = null;
    const onTabsChange = vi.fn();
    render(
      <BrowserPanelHarness
        embedded
        panelRef={instance => {
          panelHandle = instance;
        }}
        onTabsChange={onTabsChange}
      />,
    );

    await waitFor(() => expect(onTabsChange).toHaveBeenCalled());
    const latestTabs = onTabsChange.mock.calls[onTabsChange.mock.calls.length - 1]?.[0];
    const targetId = latestTabs?.[0]?.targetId;
    expect(targetId).toBeTruthy();
    act(() => panelHandle?.openTabContextMenu(targetId, 40, 40));

    expect(screen.getByRole('menu', { name: 'Tab menu' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    expect(screen.getByRole('textbox', { name: 'Rename tab' })).toBeTruthy();
  });

  it('delegates shared display-bar close actions to the full tab strip', async () => {
    let panelHandle: BrowserPanelHandle | null = null;
    const onTabsChange = vi.fn();
    const close = vi.fn();
    const closeOthers = vi.fn();
    const closeRight = vi.fn();
    const restoreFocus = vi.fn();
    render(
      <BrowserPanelHarness
        embedded
        panelRef={instance => {
          panelHandle = instance;
        }}
        onTabsChange={onTabsChange}
      />,
    );

    await waitFor(() => expect(onTabsChange).toHaveBeenCalled());
    const latestTabs = onTabsChange.mock.calls[onTabsChange.mock.calls.length - 1]?.[0];
    const targetId = latestTabs?.[0]?.targetId;
    const closeActions = {
      canCloseOthers: true,
      canCloseRight: true,
      close,
      closeOthers,
      closeRight,
      restoreFocus,
    };

    act(() => panelHandle?.openTabContextMenu(targetId, 40, 40, closeActions));
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Tab menu' }), { key: 'Tab' });
    expect(screen.queryByRole('menu', { name: 'Tab menu' })).toBeNull();
    await waitFor(() => expect(restoreFocus).toHaveBeenCalledTimes(1));

    act(() => panelHandle?.openTabContextMenu(targetId, 40, 40, closeActions));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close tabs to the right' }));
    expect(closeRight).toHaveBeenCalledTimes(1);

    act(() => panelHandle?.openTabContextMenu(targetId, 40, 40, closeActions));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close other tabs' }));
    expect(closeOthers).toHaveBeenCalledTimes(1);

    act(() => panelHandle?.openTabContextMenu(targetId, 40, 40, closeActions));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close tab' }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('offers tab management actions from the tab context menu', async () => {
    const { container } = render(<BrowserPanelHarness />);
    const tab = container.querySelector('[data-browser-tab-id]')!;
    const initialTabCount = container.querySelectorAll('webview').length;

    fireEvent.contextMenu(tab, { clientX: 40, clientY: 40 });
    expect(screen.getByRole('menu', { name: 'Tab menu' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate tab' }));
    await waitFor(() =>
      expect(container.querySelectorAll('webview')).toHaveLength(initialTabCount + 1),
    );

    fireEvent.contextMenu(tab, { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const renameInput = screen.getByLabelText('Rename tab');
    fireEvent.change(renameInput, { target: { value: 'Research' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    expect(tab.textContent).toContain('Research');

    fireEvent.contextMenu(tab, { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mute tab' }));
    expect(setAudioMuted).toHaveBeenCalledWith(true);
  });

  it('keeps the browser empty after closing every tab and remounting the panel', async () => {
    let panelHandle: BrowserPanelHandle | null = null;
    const onTabsChange = vi.fn();
    const firstView = render(
      <BrowserPanelHarness
        embedded
        panelRef={instance => {
          panelHandle = instance;
        }}
        onTabsChange={onTabsChange}
      />,
    );

    await waitFor(() => expect(onTabsChange).toHaveBeenCalled());
    const publishedTabs = (onTabsChange.mock.calls[onTabsChange.mock.calls.length - 1]?.[0] ??
      []) as BrowserPanelTab[];
    expect(publishedTabs.length).toBeGreaterThan(0);
    act(() => publishedTabs.forEach(tab => panelHandle?.closeTab(tab.targetId)));
    await waitFor(() =>
      expect(onTabsChange.mock.calls[onTabsChange.mock.calls.length - 1]?.[0]).toEqual([]),
    );
    expect(firstView.container.querySelectorAll('webview')).toHaveLength(0);

    firstView.unmount();
    const remountTabsChange = vi.fn();
    const secondView = render(<BrowserPanelHarness embedded onTabsChange={remountTabsChange} />);
    await waitFor(() => expect(remountTabsChange).toHaveBeenCalledWith([]));
    expect(secondView.container.querySelectorAll('webview')).toHaveLength(0);
  });

  it.each([
    { transition: 'switch', success: true },
    { transition: 'hide', success: true },
    { transition: 'switch', success: false },
  ])('retires a delayed local preview after $transition (success=$success)', async ({ transition, success }) => {
    let complete!: (value: BrowserLocalHtmlPreviewResult) => void;
    createLocalHtmlPreview.mockReturnValue(new Promise<BrowserLocalHtmlPreviewResult>(resolve => {
      complete = resolve;
    }));
    const source: BrowserPanelTab = {
      id: 'source', targetId: 'source', title: 'Report',
      url: 'http://127.0.0.1:43128/old/report.html',
      sourceFilePath: 'C:\\reports\\report.html',
      sourcePreviewUrl: 'http://127.0.0.1:43128/old/report.html',
      sourceRootPath: 'C:\\reports',
      sourcePreviewRootUrl: 'http://127.0.0.1:43128/old/',
    };
    const props = {
      draftKey: `preview-scope-${transition}-${success}`,
      isOpen: true, width: 520, activeTargetId: 'source',
      initialTabs: [source, pageTab],
      onClose: vi.fn(), onWidthChange: vi.fn(), onActiveTargetChange: vi.fn(),
      onAddAnnotation: () => true,
    };
    const view = render(<BrowserPanel {...props} embedded />);
    const address = screen.getByLabelText('Browser address');
    fireEvent.change(address, { target: { value: 'C:\\reports\\next.html' } });
    fireEvent.submit(address.closest('form')!);
    expect(createLocalHtmlPreview).toHaveBeenCalledWith('C:\\reports\\next.html');
    view.rerender(<BrowserPanel {...props} embedded
      activeTargetId={transition === 'switch' ? 'page' : 'source'}
      isOpen={transition !== 'hide'} />);
    props.onActiveTargetChange.mockClear();
    await act(async () => complete(success ? {
      success: true,
      url: 'http://127.0.0.1:43128/new/next.html',
      filePath: 'C:\\reports\\next.html', rootPath: 'C:\\reports',
      previewRootUrl: 'http://127.0.0.1:43128/new/',
    } : { success: false, errorCode: 'not_found' }));
    expect(view.container.querySelectorAll('webview')).toHaveLength(2);
    expect(loadUrl).not.toHaveBeenCalled();
    expect(props.onActiveTargetChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    if (transition === 'switch') {
      expect((view.container.querySelectorAll('webview')[1] as HTMLElement).style.opacity).toBe('1');
    }
  });

  it('retires a local preview when its same selected guest navigates to a newer document', async () => {
    let complete!: (value: BrowserLocalHtmlPreviewResult) => void;
    createLocalHtmlPreview.mockReturnValue(new Promise<BrowserLocalHtmlPreviewResult>(resolve => {
      complete = resolve;
    }));
    const onTabsChange = vi.fn();
    const view = render(<BrowserPanelHarness draftKey="same-guest-preview-navigation"
      initialTabs={[pageTab]} onTabsChange={onTabsChange} />);
    const guest = view.container.querySelector('webview')!;
    fireEvent(guest, new Event('dom-ready'));
    const address = screen.getByLabelText('Browser address');
    fireEvent.change(address, { target: { value: 'C:\\reports\\slow.html' } });
    fireEvent.submit(address.closest('form')!);
    expect(createLocalHtmlPreview).toHaveBeenCalledWith('C:\\reports\\slow.html');

    const newerUrl = 'https://newer-document.example/report';
    guest.setAttribute('src', newerUrl);
    fireEvent(guest, new Event('did-start-loading'));
    const navigation = new Event('did-navigate');
    Object.assign(navigation, { url: newerUrl, isMainFrame: true });
    fireEvent(guest, navigation);
    await act(async () => complete({
      success: true,
      url: 'http://127.0.0.1:43128/slow/slow.html',
      filePath: 'C:\\reports\\slow.html', rootPath: 'C:\\reports',
      previewRootUrl: 'http://127.0.0.1:43128/slow/',
    }));

    expect(loadUrl).not.toHaveBeenCalled();
    expect(view.container.querySelectorAll('webview')).toHaveLength(1);
    expect(view.container.querySelector('webview')).toBe(guest);
    expect(onTabsChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ targetId: pageTab.targetId, url: newerUrl }),
    ]);
    expect(address.getAttribute('title')).toBe(newerUrl);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('uses live native handlers and the current retention key after session promotion', () => {
    const previousSelect = vi.fn();
    const currentSelect = vi.fn();
    const props = {
      draftKey: 'native-handler-before', isOpen: true, width: 520,
      activeTargetId: pageTab.targetId, initialTabs: [pageTab],
      onClose: vi.fn(), onWidthChange: vi.fn(), onAddAnnotation: () => true,
    };
    const view = render(<BrowserPanel {...props} onActiveTargetChange={previousSelect} embedded />);
    const guest = view.container.querySelector('webview')!;
    promoteBrowserPanelTabs(props.draftKey, 'native-handler-after');
    view.rerender(<BrowserPanel {...props} draftKey="native-handler-after"
      onActiveTargetChange={currentSelect} embedded />);
    previousSelect.mockClear();
    currentSelect.mockClear();
    const command = new Event('ipc-message');
    Object.assign(command, { channel: BROWSER_GUEST_COMMAND_CHANNEL, args: ['new-tab'] });
    fireEvent(guest, command);
    expect(currentSelect).toHaveBeenCalled();
    expect(previousSelect).not.toHaveBeenCalled();
    const title = new Event('page-title-updated');
    Object.assign(title, { title: 'Promoted page' });
    fireEvent(guest, title);
    expect(getRetainedBrowserPanelTabs('native-handler-before')).toBeUndefined();
    expect(getRetainedBrowserPanelTabs('native-handler-after')?.[0].title).toBe('Promoted page');
  });

  it('ignores bootstrap blank events but accepts an intentional blank navigation on a ready guest', () => {
    const onTabsChange = vi.fn();
    const view = render(<BrowserPanelHarness draftKey="blank-navigation-boundary"
      initialTabs={[pageTab]} onTabsChange={onTabsChange} />);
    const guest = view.container.querySelector('webview')!;
    guest.setAttribute('src', 'about:blank');
    const navigate = () => {
      const event = new Event('did-navigate');
      Object.assign(event, { url: 'about:blank', isMainFrame: true });
      fireEvent(guest, event);
    };
    navigate();
    expect(onTabsChange).toHaveBeenLastCalledWith([expect.objectContaining({ url: pageTab.url })]);
    fireEvent(guest, new Event('dom-ready'));
    expect(onTabsChange).toHaveBeenLastCalledWith([expect.objectContaining({ url: pageTab.url })]);
    navigate();
    expect(onTabsChange).toHaveBeenLastCalledWith([expect.objectContaining({ url: 'about:blank' })]);
  });

  it('closes a retained tab even when its native URL getter is unavailable', () => {
    let panel: BrowserPanelHandle | null = null;
    const view = render(<BrowserPanelHarness draftKey="unavailable-close"
      initialTabs={[pageTab]} panelRef={value => { panel = value; }} />);
    const guest = view.container.querySelector('webview')!;
    Object.defineProperty(guest, 'getURL', { value: () => { throw new Error('guest detached'); } });
    expect(() => act(() => panel!.closeTab(pageTab.targetId))).not.toThrow();
    expect(view.container.querySelectorAll('webview')).toHaveLength(0);
  });

  it('continues popup routing past an unrelated guest with an unavailable native ID', () => {
    const view = render(<BrowserPanelHarness draftKey="unavailable-popup-id" initialTabs={[
      pageTab, { ...pageTab, id: 'member', targetId: 'member', resourceSessionId: 'member-resource' },
    ]} />);
    const [first, second] = [...view.container.querySelectorAll('webview')];
    Object.defineProperty(first, 'getWebContentsId', { value: () => { throw new Error('guest detached'); } });
    Object.defineProperty(second, 'getWebContentsId', { value: () => 8 });
    expect(() => act(() => panelOpenTabListener?.({
      url: 'https://member.example/popup', openerGuestId: 8,
    }))).not.toThrow();
    expect(view.container.querySelectorAll('webview')).toHaveLength(3);
    expect((view.container.querySelectorAll('webview')[0] as HTMLElement).style.opacity).toBe('1');
  });

  it('ignores late native events from a removed guest after the same target is reopened', () => {
    let panel: BrowserPanelHandle | null = null;
    const onTabsChange = vi.fn();
    const view = render(<BrowserPanelHarness draftKey="native-instance-boundary"
      initialTabs={[pageTab]} onTabsChange={onTabsChange}
      panelRef={value => { panel = value; }} />);
    const oldGuest = view.container.querySelector('webview')!;
    act(() => { void panel!.closeTab(pageTab.targetId, { preserveFocus: true }); });
    act(() => panel!.openTab('https://replacement.example/', { targetId: pageTab.targetId }));
    const replacement = view.container.querySelector('webview')!;
    expect(replacement).not.toBe(oldGuest);
    const title = new Event('page-title-updated');
    Object.assign(title, { title: 'Stale title' });
    fireEvent(oldGuest, title);
    const failure = new Event('did-fail-load');
    Object.assign(failure, { errorCode: -105, errorDescription: 'Stale failure', isMainFrame: true });
    fireEvent(oldGuest, failure);
    fireEvent(oldGuest, new Event('close'));
    expect(view.container.querySelector('webview')).toBe(replacement);
    expect(onTabsChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ url: 'https://replacement.example/', title: '' }),
    ]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not run delayed blank-address focus after Agent control begins', () => {
    const callbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      callbacks.push(callback);
      return callbacks.length;
    });
    let panel: BrowserPanelHandle | null = null;
    const onTabsChange = vi.fn();
    render(<><input aria-label="Retained user draft" />
      <BrowserPanelHarness draftKey="deferred-address-owner" initialTabs={[pageTab]}
        onTabsChange={onTabsChange} panelRef={value => { panel = value; }} /></>);
    act(() => panel!.openTab());
    const newTarget = (onTabsChange.mock.lastCall![0] as BrowserPanelTab[]).at(-1)!.targetId;
    const draft = screen.getByLabelText('Retained user draft');
    draft.focus();
    const address = screen.getByLabelText('Browser address');
    const focus = vi.spyOn(address, 'focus');
    act(() => agentInteractionListener?.({
      sessionId: 'deferred-address-owner', targetId: newTarget,
      busy: true, operationId: 'new-agent-operation',
    }));
    act(() => callbacks.forEach(callback => callback(0)));
    expect(document.activeElement).toBe(draft);
    expect(focus).not.toHaveBeenCalled();
  });

  it('uses the promoted session selection callback when a recorded close finishes draining', async () => {
    let panel: BrowserPanelHandle | null = null;
    const previousSelect = vi.fn();
    const currentSelect = vi.fn();
    const props = {
      draftKey: 'recorded-close-before', isOpen: true, width: 520,
      activeTargetId: pageTab.targetId,
      initialTabs: [pageTab, { id: 'next', targetId: 'next', title: 'Next', url: 'https://next.example/' }],
      onClose: vi.fn(), onWidthChange: vi.fn(), onAddAnnotation: () => true,
    };
    const assignPanel = (value: BrowserPanelHandle | null) => { panel = value; };
    const view = render(<BrowserPanel {...props} ref={assignPanel}
      onActiveTargetChange={previousSelect} />);
    const guest = view.container.querySelector('webview')!;
    fireEvent(guest, new Event('dom-ready'));
    fireEvent.click(screen.getByRole('button', { name: 'Record actions' }));
    await screen.findByRole('button', { name: 'Pause recording' });

    let pendingControl: { recordingId: string; requestId: string } | undefined;
    Object.defineProperty(guest, 'send', { value: function (
      this: HTMLElement,
      channel: string,
      control: { active?: boolean; recordingId: string; requestId?: string },
    ) {
      if (channel === BrowserRecordingChannel.Control && control.active === false && control.requestId) {
        pendingControl = { recordingId: control.recordingId, requestId: control.requestId };
        return;
      }
      guestSend.call(this, channel, control);
    } });
    let closing!: boolean | Promise<boolean>;
    act(() => { closing = panel!.closeTab(pageTab.targetId, { preserveFocus: true }); });
    expect(pendingControl).toBeDefined();
    expect(view.container.querySelectorAll('webview')).toHaveLength(2);

    act(() => panel!.promoteRecordingSession(props.draftKey, 'recorded-close-after'));
    promoteBrowserPanelTabs(props.draftKey, 'recorded-close-after');
    view.rerender(<BrowserPanel {...props} draftKey="recorded-close-after" ref={assignPanel}
      onActiveTargetChange={currentSelect} />);
    previousSelect.mockClear();
    currentSelect.mockClear();
    await act(async () => {
      const ready = new Event('ipc-message');
      Object.assign(ready, {
        channel: BrowserRecordingChannel.Ready,
        args: [{ ...pendingControl!, documentId: 'recording-document', active: false }],
      });
      fireEvent(guest, ready);
      expect(await closing).toBe(true);
    });

    expect(view.container.querySelectorAll('webview')).toHaveLength(1);
    expect(currentSelect).toHaveBeenCalledWith('next');
    expect(previousSelect).not.toHaveBeenCalled();
    expect(view.container.querySelector('webview')?.getAttribute('src')).toBe('https://next.example/');
  });

  it('isolates retained tabs by session and moves them when a session is promoted', async () => {
    const homeKey = `home-${crypto.randomUUID()}`;
    const sessionKey = `session-${crypto.randomUUID()}`;
    let panelHandle: BrowserPanelHandle | null = null;
    const homeTabsChange = vi.fn();
    const homeView = render(
      <BrowserPanelHarness
        draftKey={homeKey}
        embedded
        panelRef={instance => {
          panelHandle = instance;
        }}
        onTabsChange={homeTabsChange}
      />,
    );

    act(() => panelHandle?.openTab('https://example.com/session-tab'));
    await waitFor(() => {
      const tabs = homeTabsChange.mock.calls[homeTabsChange.mock.calls.length - 1]?.[0] as
        BrowserPanelTab[] | undefined;
      expect(tabs).toHaveLength(1);
    });
    homeView.unmount();

    const unrelatedTabsChange = vi.fn();
    const unrelatedView = render(
      <BrowserPanelHarness
        draftKey={`other-${crypto.randomUUID()}`}
        embedded
        onTabsChange={unrelatedTabsChange}
      />,
    );
    await waitFor(() => expect(unrelatedTabsChange).toHaveBeenCalledWith([]));
    unrelatedView.unmount();

    promoteBrowserPanelTabs(homeKey, sessionKey);
    const promotedTabsChange = vi.fn();
    render(
      <BrowserPanelHarness draftKey={sessionKey} embedded onTabsChange={promotedTabsChange} />,
    );
    await waitFor(() => {
      const tabs = promotedTabsChange.mock.calls[promotedTabsChange.mock.calls.length - 1]?.[0] as
        BrowserPanelTab[] | undefined;
      expect(tabs?.[0]?.url).toBe('https://example.com/session-tab');
    });
  });
});
