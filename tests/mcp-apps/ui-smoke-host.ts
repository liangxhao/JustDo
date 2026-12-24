import { MCP_APP_HISTORY_DOCUMENT_METHOD_PREFIX, McpAppEvent, McpAppMethod } from '../../src/shared/plugins/mcpApps';
import { McpAppView } from '../../src/renderer/libs/openclaw-chat/components/mcp-app/view';
import type { GatewayEventFrame } from '../../src/renderer/libs/openclaw-chat/gateway/client';
import { McpAppSession } from '../../src/renderer/libs/openclaw-chat/gateway/mcp-app/mcp-app-session';
import { decodeMcpAppLaunch } from '../../src/renderer/libs/openclaw-chat/pipeline/native-mcp-app';

const fixture = window as unknown as {
  fixturePayload: Record<string, unknown>;
  fixtureCalls: Array<{ method: string; params: unknown }>;
  fixtureReady: boolean;
  fixtureView: McpAppView;
  fixtureReleaseViewRead: () => boolean;
  fixtureReleaseHistoryChunk: () => boolean;
  fixtureSwitchSession: (active: boolean) => void;
  fixturePresentationChecked?: boolean;
  fixtureSetPresentation: (visible: boolean) => void;
  fixtureNotifyResourceUpdated: (uri: string) => void;
};
Object.defineProperty(window, 'electron', {
  value: { shell: { openExternal: async () => ({ success: true }) } },
});
fixture.fixtureCalls = [];
const presentation = new URLSearchParams(location.search);
const readOnlyHistory = presentation.has('history-document');
const sessionKey = 'agent:a:fixture';
let releaseViewRead: (() => void) | undefined;
let releaseHistoryChunk: (() => void) | undefined;
let historyChunkStarted = false;
fixture.fixtureReleaseViewRead = () => {
  if (!releaseViewRead) return false;
  const release = releaseViewRead;
  releaseViewRead = undefined;
  release();
  return true;
};
fixture.fixtureReleaseHistoryChunk = () => {
  if (!releaseHistoryChunk) return false;
  const release = releaseHistoryChunk;
  releaseHistoryChunk = undefined;
  release();
  return true;
};
const identity = {
  viewId: 'mcp-app-fixture',
  serverName: 'fixture',
  toolName: 'show',
  uiResourceUri: 'ui://fixture/app',
  toolCallId: 'fixture-call',
  originSessionKey: sessionKey,
};
const eventListeners = new Set<(event: GatewayEventFrame) => void>();
fixture.fixtureNotifyResourceUpdated = uri => {
  const event: GatewayEventFrame = {
    type: 'event',
    event: McpAppEvent.ResourceUpdated,
    payload: { uri, viewId: identity.viewId },
  };
  for (const listener of eventListeners) listener(event);
};
const client = {
  generation: 1,
  gatewayUrl: 'ws://127.0.0.1:18789',
  subscribeEvents: (listener: (event: GatewayEventFrame) => void) => {
    eventListeners.add(listener);
    return () => eventListeners.delete(listener);
  },
  request: async (method: string, params: unknown) => {
    fixture.fixtureCalls.push({ method, params });
    if (method === McpAppMethod.View) {
      await new Promise<void>(resolve => {
        releaseViewRead = resolve;
      });
      return {
        ...fixture.fixturePayload,
        messageSupported: !readOnlyHistory,
        updateModelContextSupported: !readOnlyHistory,
        richModelContextSupported: !readOnlyHistory,
        fileResourcesSupported: !readOnlyHistory,
        toolInput: {},
        toolResult: { content: [{ type: 'text', text: 'initial' }] },
      };
    }
    if (method === `${MCP_APP_HISTORY_DOCUMENT_METHOD_PREFIX}${identity.serverName}`) {
      const { offset } = params as { offset?: number };
      if (offset === 0 && !historyChunkStarted) {
        historyChunkStarted = true;
        await new Promise<void>(resolve => { releaseHistoryChunk = resolve; });
        return { offset, blob: 'b2xk' };
      }
      return offset === undefined
        ? { status: 'available', document: {
            id: 'saved-document', kind: 'fixture', title: 'Saved document', revision: 1,
            updatedAt: '2026-12-22T00:00:00.000Z', dataBytes: 3,
          } }
        : { offset, blob: 'YWJj' };
    }
    if (method === McpAppMethod.CallTool) {
      const input = params as { arguments: { value: string } };
      return { content: [{ type: 'text', text: `echo:${input.arguments.value}` }] };
    }
    if (method === McpAppMethod.ReadResource) {
      const { uri } = params as { uri: string };
      return { contents: [{ uri, text: 'updated fixture resource' }] };
    }
    if (method === McpAppMethod.ModelContext) throw new Error('Test context projection unavailable');
    return {};
  },
};
let active = true;
const apps = new McpAppSession(() =>
  active
    ? {
        client: client as never,
        generation: 1,
        sessionKey,
        sessionId: 'incarnation',
        agentId: 'a',
        isCurrent: () => active,
      }
    : undefined,
);
const view = new McpAppView();
view.preview = decodeMcpAppLaunch({
  viewId: identity.viewId,
  preview: {
    kind: 'canvas',
    mcpApp: identity,
    view: { id: identity.viewId, title: 'MCP App smoke' },
    presentation: { target: 'assistant_message', sandbox: 'scripts' },
  },
});
const context = () => {
  const binding = apps.bind();
  return {
    apps,
    sessionKey,
    isCurrent: () => binding.isCurrent(),
    canDraft: () => active && !readOnlyHistory,
    addDraft: async () => {
      fixture.fixtureCalls.push({ method: 'draft', params: {} });
      return true;
    },
    resume: () => (active ? context() : undefined),
  };
};
view.context = context();
fixture.fixtureSwitchSession = value => {
  apps.invalidate(true);
  active = value;
  apps.refreshBinding();
  if (active) view.resume();
};
if (presentation.has('workspace')) {
  const workspace = document.createElement('iframe');
  workspace.style.cssText = 'width:100%;height:720px;border:0';
  workspace.src = '/workspace';
  const loaded = new Promise<void>(resolve => {
    workspace.onload = () => resolve();
  });
  document.body.append(workspace);
  await loaded;
  const panel = workspace.contentDocument!.createElement('div');
  panel.hidden = true;
  workspace.contentDocument!.body.append(panel);
  const clientRects = view.getClientRects.bind(view);
  view.getClientRects = () => {
    if (panel.hidden) fixture.fixturePresentationChecked = true;
    return clientRects();
  };
  fixture.fixtureSetPresentation = visible => {
    fixture.fixturePresentationChecked = false;
    panel.hidden = !visible;
  };
  panel.append(view);
} else {
  let presented = false;
  view.presentationVisible = () => {
    fixture.fixturePresentationChecked = true;
    return presented;
  };
  fixture.fixtureSetPresentation = visible => {
    presented = visible;
    view.refreshPresentation();
    fixture.fixturePresentationChecked = false;
  };
  document.body.append(view);
}
fixture.fixtureView = view;
fixture.fixtureReady = true;
