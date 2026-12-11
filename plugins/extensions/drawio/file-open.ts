import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import type { getSessionEntryAsync } from 'openclaw/plugin-sdk/session-store-runtime';

import { DRAWIO_OPEN_EDITOR_TOOL, DRAWIO_RESOURCE, DRAWIO_SERVER } from './contracts';
import { DRAWIO_FILE_LAUNCH_HINT, DRAWIO_FILE_MAX_BYTES, isDrawioFileName } from './file-contracts.mjs';

const FILE_ENTRY_TOOL = 'open_file';

type Session = NonNullable<Awaited<ReturnType<typeof getSessionEntryAsync>>>;
type FileOpenRequest = Parameters<Parameters<OpenClawPluginApi['registerGatewayMethod']>[1]>[0];

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function workspaceAuthority(entry: Session) {
  return {
    sessionId: entry.sessionId,
    lifecycleRevision: entry.lifecycleRevision,
    archivedAt: entry.archivedAt,
    execNode: entry.execNode,
    repositoryWorkspaceId: entry.repositoryWorkspaceId,
    deviceFolder: entry.deviceFolder,
    workspace: {
      sessionRoot: entry.sessionRoot ?? null,
      spawnedCwd: entry.spawnedCwd ?? null,
      spawnedWorkspaceDir: entry.spawnedWorkspaceDir ?? null,
      worktreeId: entry.worktree?.id ?? null,
      sandboxMode: entry.sandboxMode ?? null,
    },
    permissionMode: entry.permissionMode,
    sandbox: entry.sandbox,
    createdActor: entry.createdActor,
    toolOverrides: entry.toolOverrides,
    skillLibraries: entry.skillsSnapshot?.librarySelections ?? [],
  };
}

function filePolicy(cfg: ReturnType<OpenClawPluginApi['runtime']['config']['current']>) {
  return { agents: cfg.agents, session: cfg.session, mcp: cfg.mcp, plugins: cfg.plugins, tools: cfg.tools };
}

export async function openDiagramFile(api: OpenClawPluginApi, request: FileOpenRequest) {
  const { params, client, respond, signal, hasCurrentClientAuthority } = request;
  try {
    const { sessionKey, sessionId, agentId, filePath } = params;
    if (
      !client?.connId ||
      typeof sessionKey !== 'string' || sessionKey.length > 512 ||
      typeof sessionId !== 'string' || !sessionId || sessionId.length > 128 ||
      typeof agentId !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(agentId) ||
      !sessionKey.startsWith(`agent:${agentId}:`) ||
      typeof filePath !== 'string' || filePath.length > 4096 || filePath.includes('\0') ||
      !path.isAbsolute(filePath) || !isDrawioFileName(path.basename(filePath)) ||
      params.serverName !== DRAWIO_SERVER || params.toolName !== FILE_ENTRY_TOOL ||
      params.entrypointType !== 'file'
    ) throw new Error('Invalid diagram file request');

    const absolutePath = path.resolve(filePath);
    const scope = { sessionKey, agentId };
    const assertCaller = () => {
      signal?.throwIfAborted();
      if (client.connectionSignal?.aborted || hasCurrentClientAuthority?.() === false)
        throw new Error('Diagram file requester is unavailable');
    };
    assertCaller();
    const [gateway, sessions, workspace] = await Promise.all([
      import('openclaw/plugin-sdk/gateway-method-runtime'),
      import('openclaw/plugin-sdk/session-store-runtime'),
      import('openclaw/plugin-sdk/agent-workspace-runtime'),
    ]);
    assertCaller();
    // File admission compares session and library-selection metadata. Prompt
    // hydration would add disk reads and move unrelated skill text from worker.
    const readEntry = () => sessions.getSessionEntryAsync({
      ...scope,
      readConsistency: 'latest',
      hydrateSkillPromptRefs: false,
    });
    const initial = await readEntry();
    assertCaller();
    const config = api.runtime.config.current();
    if (
      initial?.sessionId !== sessionId || initial.execNode || initial.repositoryWorkspaceId || initial.deviceFolder ||
      config.mcp?.apps?.enabled !== true || config.plugins?.enabled === false ||
      config.plugins?.entries?.[DRAWIO_SERVER]?.enabled === false
    ) throw new Error('Diagram workspace access is unavailable or changed');
    const authority = workspaceAuthority(initial);
    const policy = structuredClone(filePolicy(config));
    // The SDK dispatches with the real caller's session authority. Check the
    // latest row before launching the editor and before returning its policy.
    const assertCurrent = async (directory: string) => {
      assertCaller();
      const entry = await readEntry();
      assertCaller();
      const cfg = api.runtime.config.current();
      if (
        !entry || workspace.getAgentWorkspaceAccess(directory) ||
        !isDeepStrictEqual(workspaceAuthority(entry), authority) ||
        !isDeepStrictEqual(filePolicy(cfg), policy)
      ) throw new Error('Diagram workspace access is unavailable or changed');
    };
    const dispatch = async (method: string, input: Record<string, unknown>) => {
      assertCaller();
      const result = await gateway.dispatchGatewayMethod(method, input);
      assertCaller();
      if (!result.ok) throw new Error('Diagram file request was rejected');
      return record(result.payload);
    };

    // The native download authorizes this exact reference. A sandboxed checkout can
    // map its public root to a different backing directory, so never read it directly.
    if (initial.worktree?.id) {
      const { resolveSandboxRuntimeStatusAsync } = await import('openclaw/plugin-sdk/sandbox');
      assertCaller();
      // Let the native resolver read execution identity. The public row is a display projection.
      const sandbox = await resolveSandboxRuntimeStatusAsync({
        ...scope,
        cfg: api.runtime.config.current({ clone: true }),
      });
      if (sandbox.sandboxed) throw new Error('A local diagram workspace is required');
    }
    const { root: directory } = await dispatch('sessions.files.list', scope);
    if (typeof directory !== 'string' || !path.isAbsolute(directory))
      throw new Error('A local diagram workspace is required');
    const relativePath = path.relative(directory, absolutePath);
    if (!relativePath || path.isAbsolute(relativePath) || relativePath === '..' ||
        relativePath.startsWith(`..${path.sep}`)) throw new Error('Diagram is outside the session workspace');

    // A configured MCP server can shadow the plugin's server name. Only the
    // plugin-owned editor may receive a file reference from the desktop.
    const { servers } = await dispatch('mcp.app.discover', scope);
    if (!Array.isArray(servers) || !servers.some(value => {
      const { serverName, pluginId } = record(value);
      return serverName === DRAWIO_SERVER && pluginId === DRAWIO_SERVER;
    })) throw new Error('The Draw.io editor is unavailable');

    await assertCurrent(directory);
    // Launch only the global editor. The native file launch uses the generic
    // 256 KiB preview budget and must never be used for this plugin's file entry.
    const opened = await dispatch('mcp.app.launch', {
      ...scope, serverName: DRAWIO_SERVER, toolName: DRAWIO_OPEN_EDITOR_TOOL,
      entrypointType: 'global', deepLink: DRAWIO_FILE_LAUNCH_HINT,
    });
    const descriptor = record(record(opened.preview).mcpApp);
    if (typeof opened.viewId !== 'string' || descriptor.viewId !== opened.viewId ||
        descriptor.originSessionKey !== sessionKey || descriptor.serverName !== DRAWIO_SERVER ||
        descriptor.toolName !== DRAWIO_OPEN_EDITOR_TOOL || descriptor.uiResourceUri !== DRAWIO_RESOURCE)
      throw new Error('The Draw.io editor is unavailable');

    await assertCurrent(directory);
    // The desktop requests the ticket on the original WebSocket because
    // native downloads bind to the live connection.
    respond(true, {
      ...opened,
      openedFile: {
        version: 1,
        maxBytes: DRAWIO_FILE_MAX_BYTES,
        lifecycleRevision: initial.lifecycleRevision ?? null,
        workspace: authority.workspace,
      },
    });
  } catch {
    respond(false, undefined, { code: 'UNAVAILABLE', message: 'The diagram could not be opened.' });
  }
}
