import { mcpAppAdapter } from '../../../plugins/extensions/drawio/browser/mcp-app-adapter';
import {
  DRAWIO_CANVAS_METHOD,
  DRAWIO_CURRENT_METHOD,
} from '../../../plugins/extensions/drawio/contracts';
import { McpAppAnchor } from '../../../src/renderer/libs/openclaw-chat/components/mcp-app/anchor';
import { getMcpAppPresentations } from '../../../src/renderer/libs/openclaw-chat/components/mcp-app/presentations';
import { McpAppView } from '../../../src/renderer/libs/openclaw-chat/components/mcp-app/view';
import { McpAppSession } from '../../../src/renderer/libs/openclaw-chat/gateway/mcp-app/mcp-app-session';
import { registerMcpAppAdapter } from '../../../src/renderer/libs/openclaw-chat/pipeline/mcp-app-adapters';
import { decodeMcpAppLaunch } from '../../../src/renderer/libs/openclaw-chat/pipeline/native-mcp-app';
import { type McpAppHostApi, McpAppMethod } from '../../../src/shared/plugins/mcpApps';
import { mountMcpList } from './list-host';
registerMcpAppAdapter(mcpAppAdapter);

const fixture = window as unknown as {
  fixturePayload: Record<string, unknown>;
  fixtureIcons: unknown[];
  fixtureFile: { version: 1; name: string; ticketPath: string; maxBytes: number } | null;
  fixtureOpenedFileBytes?: McpAppHostApi['openedFileBytes'];
  fixtureView: McpAppView;
  downloads: unknown[];
  fixtureModelContext: { updateId: string; content?: unknown } | null;
  fixtureSwitchSession: (active: boolean) => void;
  fixtureDisconnect: () => void;
  fixtureReconnect: () => void;
  fixtureReplaceOwner: () => void;
  fixtureHasNativeFile: () => boolean;
  fixtureSnapshot: Record<string, unknown>;
  fixturePrepareDiagram: () => Promise<unknown>;
  fixtureApplyDiagram: (xml: string) => Promise<unknown>;
  fixtureReference: (pinned: boolean) => void;
  fixtureViewReads: number;
};
fixture.downloads = [];
fixture.fixtureModelContext = null;
fixture.fixtureViewReads = 0;
window.electron = {
  mcpApps: {
    openedFileBytes: fixture.fixtureOpenedFileBytes ?? (async input => {
      const response = await fetch(input.ticketPath, input.operation === 'stat'
        ? { method: 'HEAD' }
        : { headers: { Range: `bytes=${input.offset}-${input.offset + input.length - 1}` } });
      if (!response.ok) return { success: false, error: 'Fixture file is unavailable' };
      return input.operation === 'stat'
        ? { success: true, value: { byteLength: Number(response.headers.get('content-length')) } }
        : { success: true, value: { byteLength: input.byteLength, bytes: new Uint8Array(await response.arrayBuffer()) } };
    }) satisfies NonNullable<McpAppHostApi['openedFileBytes']>,
    downloadFile: async (input: unknown) => {
      fixture.downloads.push(input);
      return { success: true, value: { canceled: false } };
    },
  },
} as never;
const identity = {
  viewId: 'mcp-app-drawio-offline',
  serverName: 'drawio',
  toolName: ['blank', 'file'].some(entry => new URLSearchParams(location.search).has(entry))
    ? 'open_editor' : 'create_diagram',
  uiResourceUri: 'ui://drawio/editor',
  toolCallId: 'offline-test',
  originSessionKey: 'agent:main:offline',
};
const launchReceipt = {
  viewId: identity.viewId,
  preview: {
    kind: 'canvas',
    mcpApp: identity,
    view: { id: identity.viewId, title: 'draw.io' },
    presentation: { target: 'assistant_message', sandbox: 'scripts' },
  },
  ...(fixture.fixtureFile ? { openedFile: {
    version: 1, maxBytes: fixture.fixtureFile.maxBytes, lifecycleRevision: null,
    workspace: { sessionRoot: null, spawnedCwd: null, spawnedWorkspaceDir: null, worktreeId: null, sandboxMode: null },
  } } : {}),
};
const listeners = new Set<(event: { event: string; payload: unknown }) => void>();
let operation: Record<string, unknown> | undefined;
let acknowledge: ((value: unknown) => void) | undefined;
const client = {
  generation: 1,
  gatewayUrl: `ws://${location.host}`,
  subscribeEvents: (listener: (event: { event: string; payload: unknown }) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  request: async (method: string, params: Record<string, unknown>) => {
    if (method === 'mcp-app-files.open.drawio') return launchReceipt;
    if (method === 'sessions.files.download' && fixture.fixtureFile) {
      return { filename: fixture.fixtureFile.name, url: fixture.fixtureFile.ticketPath,
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() };
    }
    if (method === 'sessions.describe') return { session: { sessionId: 'offline' } };
    if (method === McpAppMethod.Discover)
      return {
        servers: [
          { serverName: 'drawio', label: 'draw.io', icons: fixture.fixtureIcons, entrypoints: [] },
        ],
      };
    if (method === DRAWIO_CURRENT_METHOD) return {
      diagram: null,
      editorResource: fixture.fixturePayload,
    };
    if (method === DRAWIO_CANVAS_METHOD) {
      if (params.action === 'admit') return { admitted: true };
      if (params.action === 'prepare') {
        fixture.fixtureSnapshot = params.snapshot as Record<string, unknown>;
        return { token: 'fixture-canvas-token' };
      }
      if (params.action === 'next') {
        const pending = operation;
        operation = undefined;
        return { operation: pending ?? null };
      }
      if (params.action === 'ack') {
        acknowledge?.(params.result);
        acknowledge = undefined;
        return {};
      }
      return {};
    }
    if (method === McpAppMethod.View) {
      fixture.fixtureViewReads++;
      return {
        ...fixture.fixturePayload,
        messageSupported: true,
        updateModelContextSupported: true,
      };
    }
    if (method === McpAppMethod.UpdateModelContext) {
      fixture.fixtureModelContext = { updateId: crypto.randomUUID(), content: params.content };
      return {};
    }
    if (method === McpAppMethod.ModelContext) return { state: fixture.fixtureModelContext };
    if (method === McpAppMethod.RemoveModelContext) {
      if (fixture.fixtureModelContext?.updateId === params.updateId)
        fixture.fixtureModelContext = null;
      return {};
    }
    if (method === McpAppMethod.ReadResource) throw new Error('An opened file must use the native byte channel');
    return {};
  },
};
let active = true;
let localOwner = true;
const apps = new McpAppSession(() =>
  active
    ? {
        client: client as never,
        generation: client.generation,
        sessionKey: 'agent:main:offline',
        sessionId: 'offline',
        agentId: 'main',
        isCurrent: () => active,
      }
    : undefined,
);
const view = new McpAppView();
void apps.discover();
fixture.fixturePrepareDiagram = async () => {
  const { method, params } = await apps.prepareChatSend({
    sessionKey: 'agent:main:offline',
    presentationScope: 'conversation',
    sessionId: 'offline',
    idempotencyKey: crypto.randomUUID(),
    message: 'Edit diagram',
  });
  // Electron's inspection bridge cannot clone the host-local lifecycle callbacks.
  return { method, params };
};
fixture.fixtureApplyDiagram = xml =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Editor ACK timed out')), 30_000);
    acknowledge = result => {
      clearTimeout(timer);
      resolve(result);
    };
    operation = {
      operationId: crypto.randomUUID(),
      diagramId: fixture.fixtureSnapshot.diagramId,
      baseContentStamp: fixture.fixtureSnapshot.contentStamp,
      xml,
      title: 'Updated current diagram',
    };
    for (const listener of listeners)
      listener({ event: 'plugin.drawio.canvas-changed', payload: { viewId: identity.viewId } });
  });
const opened = fixture.fixtureFile ? await apps.launch({
  entrypointType: 'file', serverName: 'drawio', toolName: 'open_file', filePath: fixture.fixtureFile.name,
}) : launchReceipt;
view.preview = decodeMcpAppLaunch(opened);
if (fixture.fixtureFile && view.preview) apps.admitOpenedFile(opened, view.preview);
const context = () => {
  const binding = apps.bind();
  return {
    apps,
    sessionKey: 'agent:main:offline',
    isCurrent: () => binding.isCurrent(),
    canDraft: () => active,
    isLocalExportOwner: () => localOwner,
    addDraft: async () => false,
    resume: () => (active ? context() : undefined),
  };
};
view.context = context();
fixture.fixtureSwitchSession = value => {
  apps.invalidate(true);
  active = value;
  apps.refreshBinding();
  if (active) fixture.fixtureView?.resume();
};
fixture.fixtureDisconnect = () => {
  active = false;
  apps.invalidateTransport({ code: 1006, reason: '' });
};
fixture.fixtureReconnect = () => {
  client.generation++;
  active = true;
  apps.refreshBinding();
  view.resume();
};
fixture.fixtureReplaceOwner = () => {
  localOwner = false;
  apps.invalidate();
};
fixture.fixtureHasNativeFile = () => !!(view.preview && apps.openedFile(view.preview));
if (new URLSearchParams(location.search).has('list')) mountMcpList();
else if (new URLSearchParams(location.search).has('reference')) {
  const anchor = new McpAppAnchor();
  anchor.preview = view.preview;
  anchor.context = context();
  document.body.append(anchor);
  const manager = getMcpAppPresentations();
  const target = document.createElement('div');
  target.style.cssText =
    'position:fixed;top:60px;right:20px;bottom:40px;width:85vw;display:none;background:white';
  document.body.append(target);
  Object.defineProperty(fixture, 'fixtureView', { get: () => manager.entries[0]?.view });
  fixture.fixtureReference = pinned => {
    const entry = manager.entries[0];
    if (pinned) {
      target.style.display = 'block';
      manager.pin(entry);
      manager.setSidebar(entry, target);
    } else {
      manager.unpin(entry);
      target.style.display = 'none';
    }
  };
} else {
  document.body.append(view);
  fixture.fixtureView = view;
}
