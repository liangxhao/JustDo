import path from 'node:path';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DRAWIO_FILE_MAX_BYTES } from '../file-contracts.mjs';
import { openDiagramFile } from '../file-open';

const sdk = vi.hoisted(() => ({
  dispatch: vi.fn(), entry: vi.fn(), access: vi.fn(), sandbox: vi.fn(),
}));
vi.mock('openclaw/plugin-sdk/gateway-method-runtime', () => ({ dispatchGatewayMethod: sdk.dispatch }));
vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({ getSessionEntryAsync: sdk.entry }));
vi.mock('openclaw/plugin-sdk/agent-workspace-runtime', () => ({ getAgentWorkspaceAccess: sdk.access }));
vi.mock('openclaw/plugin-sdk/sandbox', () => ({ resolveSandboxRuntimeStatusAsync: sdk.sandbox }));

type Handler = Parameters<OpenClawPluginApi['registerGatewayMethod']>[1];
const scope = { sessionKey: 'agent:main:file-test', sessionId: 'file-test', agentId: 'main' };
const workspace = path.resolve('fixture-workspace');
const diagram = path.join(workspace, '流程.drawio');
const descriptor = {
  serverName: 'drawio', uiResourceUri: 'ui://drawio/editor', toolName: 'open_editor',
  viewId: 'mcp-app-test', originSessionKey: scope.sessionKey,
};
const launch = { viewId: descriptor.viewId, preview: { mcpApp: descriptor } };

async function openFile(filePath = diagram) {
  const respond = vi.fn();
  const config = { mcp: { apps: { enabled: true } } };
  const api = {
    runtime: { config: { current: () => config } },
  } as unknown as OpenClawPluginApi;
  await openDiagramFile(api, {
    params: { ...scope, serverName: 'drawio', toolName: 'open_file', entrypointType: 'file', filePath },
    client: { connId: 'file-test-connection' },
    respond,
  } as unknown as Parameters<Handler>[0]);
  return respond;
}

beforeEach(() => {
  vi.resetAllMocks();
  sdk.entry.mockResolvedValue({ sessionId: scope.sessionId, lifecycleRevision: 'revision-1' });
  sdk.dispatch.mockImplementation(async (method: string) => {
    switch (method) {
      case 'mcp.app.discover': return { ok: true, payload: { servers: [{
        serverName: 'drawio', pluginId: 'drawio',
      }] } };
      case 'sessions.files.list': return { ok: true, payload: { root: workspace } };
      case 'mcp.app.launch': return { ok: true, payload: launch };
      default: throw new Error(`Unexpected method ${method}`);
    }
  });
});

describe('Draw.io file entrypoint', () => {
  it('authorizes desktop file delivery to the native global editor without staging bytes', async () => {
    const respond = await openFile();
    expect(respond).toHaveBeenCalledWith(true, {
      ...launch,
      openedFile: {
        version: 1,
        maxBytes: DRAWIO_FILE_MAX_BYTES,
        lifecycleRevision: 'revision-1',
        workspace: {
          sessionRoot: null, spawnedCwd: null, spawnedWorkspaceDir: null, worktreeId: null, sandboxMode: null,
        },
      },
    });
    const nativeScope = { sessionKey: scope.sessionKey, agentId: scope.agentId };
    expect(sdk.dispatch).toHaveBeenCalledWith('mcp.app.launch', {
      ...nativeScope, entrypointType: 'global', serverName: 'drawio', toolName: 'open_editor', deepLink: '/opened-file',
    });
    expect(sdk.dispatch.mock.calls.map(([method]) => method)).toEqual([
      'sessions.files.list', 'mcp.app.discover', 'mcp.app.launch',
    ]);
    expect(sdk.entry).toHaveBeenCalledWith({
      ...nativeScope, readConsistency: 'latest', hydrateSkillPromptRefs: false,
    });
  });

  it('rejects a file outside the authorized workspace without reading it', async () => {
    const respond = await openFile(path.resolve('other-workspace', 'outside.drawio'));
    expect(respond).toHaveBeenCalledWith(false, undefined, expect.objectContaining({ code: 'UNAVAILABLE' }));
    expect(sdk.dispatch.mock.calls.map(([method]) => method)).not.toContain('mcp.app.launch');
  });

  it('avoids launching an editor when the workspace changed during discovery', async () => {
    const normalDispatch = sdk.dispatch.getMockImplementation()!;
    sdk.dispatch.mockImplementation(async (method, params) => {
      if (method === 'mcp.app.discover')
        sdk.entry.mockResolvedValue({ sessionId: scope.sessionId, lifecycleRevision: 'revision-2' });
      return normalDispatch(method, params);
    });
    const respond = await openFile();
    expect(respond).toHaveBeenCalledWith(false, undefined, expect.objectContaining({ code: 'UNAVAILABLE' }));
    expect(sdk.dispatch.mock.calls.map(([method]) => method)).not.toContain('mcp.app.launch');
  });

  it('rejects a changed session while launching the editor', async () => {
    const normalDispatch = sdk.dispatch.getMockImplementation()!;
    sdk.dispatch.mockImplementation(async (method, params) => {
      if (method === 'mcp.app.launch')
        sdk.entry.mockResolvedValue({ sessionId: scope.sessionId, lifecycleRevision: 'revision-2' });
      return normalDispatch(method, params);
    });
    const respond = await openFile();
    expect(respond).toHaveBeenCalledWith(false, undefined, expect.objectContaining({ code: 'UNAVAILABLE' }));
  });

  it('rejects a view receipt from a different editor resource', async () => {
    const normalDispatch = sdk.dispatch.getMockImplementation()!;
    sdk.dispatch.mockImplementation((method, params) => method === 'mcp.app.launch'
      ? { ok: true, payload: { ...launch, preview: { mcpApp: { ...descriptor, uiResourceUri: 'ui://other/editor' } } } }
      : normalDispatch(method, params));
    const respond = await openFile();
    expect(respond).toHaveBeenCalledWith(false, undefined, expect.objectContaining({
      code: 'UNAVAILABLE',
    }));
  });

  it('does not prepare a workspace source for an unowned server with the Draw.io name', async () => {
    const normalDispatch = sdk.dispatch.getMockImplementation()!;
    sdk.dispatch.mockImplementation((method, params) => method === 'mcp.app.discover'
      ? { ok: true, payload: { servers: [{ serverName: 'drawio' }] } }
      : normalDispatch(method, params));
    const respond = await openFile();
    expect(respond).toHaveBeenCalledWith(false, undefined, expect.objectContaining({ code: 'UNAVAILABLE' }));
    expect(sdk.dispatch.mock.calls.map(([method]) => method)).not.toContain('mcp.app.launch');
  });

  it('leaves sandboxed checkout mappings to the native workspace', async () => {
    sdk.entry.mockResolvedValue({ sessionId: scope.sessionId, lifecycleRevision: 'revision-1', worktree: { id: 'checkout' } });
    sdk.sandbox.mockResolvedValue({ sandboxed: true });
    const respond = await openFile();
    expect(respond).toHaveBeenCalledWith(false, undefined, expect.objectContaining({ code: 'UNAVAILABLE' }));
    expect(sdk.dispatch.mock.calls.map(([method]) => method)).not.toContain('mcp.app.launch');
  });
});
