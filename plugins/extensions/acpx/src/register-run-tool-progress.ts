import { isAcpSessionKey, normalizeAgentId, resolveAgentIdFromSessionKey } from 'openclaw/plugin-sdk/routing';

import type { OpenClawPluginApi } from '../runtime-api.js';
import {
  createRunToolProgress,
  forgetRetiredRunToolProgress,
  matchesRunToolProgressRequest,
  readRetiredRunToolProgress,
  retainRunToolProgress,
  type RetiredRunToolProgress,
  type RunToolProgressIdentity,
  type RunToolProgressRequest,
  type RunToolProgressSnapshot,
  type RunToolProgressSource,
} from './run-tool-progress.js';
import type { CaptureAcpTurnProgress } from './runtime-proxy.js';

const METHOD = 'acpx.runProgress.read';
const MAX_STANDALONE_RUNS = 128;

type AgentEvent = Parameters<Parameters<OpenClawPluginApi['runtime']['events']['onAgentEvent']>[0]>[0];

interface StandaloneRun {
  owner: object;
  identity: RunToolProgressIdentity;
  lifecycleRevision: string | undefined;
  lifecycleGeneration: string;
  startSeq: number;
  progress: ReturnType<typeof createRunToolProgress>;
  transport?: { agent: string; signal?: AbortSignal };
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && value === value.trim();
}

function parseRequest(params: unknown): RunToolProgressRequest | null {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null;
  const { sessionKey, sessionId, runId, includeRetired } = params as Record<string, unknown>;
  if (
    Object.keys(params).some(key => key !== 'sessionKey' && key !== 'sessionId' && key !== 'runId' && key !== 'includeRetired') ||
    !isIdentifier(sessionKey) || !isIdentifier(sessionId) ||
    (runId !== undefined && !isIdentifier(runId)) ||
    (includeRetired !== undefined && (includeRetired !== true || runId === undefined))
  ) return null;
  return { sessionKey, sessionId, ...(runId !== undefined ? { runId } : {}),
    ...(includeRetired === true ? { includeRetired } : {}) };
}

/** Observes the current transport. Reads do not activate it or settle a native run. */
export function registerRunToolProgress(
  api: OpenClawPluginApi,
  backendOwner: () => object | undefined,
  readManaged: (
    request: RunToolProgressRequest,
    readCurrentRevision: () => string | null | undefined,
  ) => RunToolProgressSnapshot[],
  isManagedProgressEnabled: (runtimeId: string) => boolean,
): CaptureAcpTurnProgress {
  const standalone = new Map<string, StandaloneRun>();
  const source: RunToolProgressSource = { active: true, signal: api.lifecycle.signal };
  // Lifecycle start and its native revision must be observed in the same frame.
  const readEntry = (sessionKey: string) => api.runtime.agent.session.getSessionEntry({
    sessionKey,
    readConsistency: 'latest',
  });
  const isAgentAllowed = (agent: string, config = api.runtime.config.current()) => {
    const allowedAgents = (config.acp?.allowedAgents ?? []).map(normalizeAgentId).filter(Boolean);
    return config.plugins?.enabled !== false && config.plugins?.entries?.acpx?.enabled !== false &&
      config.acp?.enabled === true && (allowedAgents.length === 0 || allowedAgents.includes(agent));
  };
  const observe = (event: AgentEvent) => {
    if (
      event.stream !== 'lifecycle' || 'pluginId' in event.data ||
      !isIdentifier(event.runId) || !isIdentifier(event.lifecycleGeneration) ||
      !Number.isSafeInteger(event.seq) || event.seq < 0
    ) return;
    const known = standalone.get(event.runId);
    if (event.data.phase === 'start') {
      const { sessionKey, sessionId, runId } = event;
      if (
        ('controlUiVisible' in event && event.controlUiVisible === false) ||
        ('projectSessionMessages' in event && event.projectSessionMessages === false) ||
        !isIdentifier(sessionKey) || !isIdentifier(sessionId) || !isAcpSessionKey(sessionKey)
      ) return;
      const owner = backendOwner();
      if (!owner || known?.owner === owner) return;
      const entry = readEntry(sessionKey);
      if (entry?.sessionId !== sessionId) return;
      if (!known && standalone.size === MAX_STANDALONE_RUNS) {
        const oldest = standalone.keys().next().value;
        if (oldest !== undefined) standalone.delete(oldest);
      }
      standalone.set(runId, {
        owner,
        identity: { sessionKey, sessionId, runId },
        lifecycleRevision: entry.lifecycleRevision,
        lifecycleGeneration: event.lifecycleGeneration,
        startSeq: event.seq,
        progress: createRunToolProgress(runId),
      });
      return;
    }
    if (
      !known || known.lifecycleGeneration !== event.lifecycleGeneration || event.seq <= known.startSeq ||
      known.identity.sessionKey !== event.sessionKey || known.identity.sessionId !== event.sessionId ||
      event.data.executionSettled !== true || (event.data.phase !== 'end' && event.data.phase !== 'error')
    ) return;
    standalone.delete(event.runId);
    if (known.owner === backendOwner() && known.transport && !known.transport.signal?.aborted &&
      isAgentAllowed(known.transport.agent)) {
      retainRunToolProgress(known.owner, source, known.lifecycleRevision ?? null,
        known.progress.retired(known.identity), known.transport.agent);
    }
  };
  if (api.lifecycle.onDispose) {
    // The callback keeps the native generation stamped on the in-process event.
    // The corresponding WebSocket frame omits this ownership field.
    const stop = api.runtime.events.onAgentEvent(event => {
      try {
        observe(event);
      } catch {
        // Unavailable presentation metadata must not interrupt native execution.
      }
    });
    api.lifecycle.onDispose(() => {
      source.active = false;
      stop();
      standalone.clear();
    });
  }
  api.registerGatewayMethod(METHOD, ({ params, respond }) => {
    const request = parseRequest(params);
    if (!request) {
      respond(false, undefined, { code: 'INVALID_REQUEST', message: 'An exact session identity is required.' });
      return;
    }
    let snapshot: RunToolProgressSnapshot | null = null;
    let retired: RetiredRunToolProgress | undefined;
    try {
      if (!api.lifecycle.signal?.aborted) {
        // Validate the current row only when a matching active observation exists.
        let currentEntry: ReturnType<typeof readEntry> | null = null;
        const readCurrentEntry = () => {
          if (currentEntry === null) {
            currentEntry = readEntry(request.sessionKey);
          }
          return currentEntry?.sessionId === request.sessionId ? currentEntry : undefined;
        };
        const readCurrentRevision = () => {
          const entry = readCurrentEntry();
          return entry ? entry.lifecycleRevision ?? null : undefined;
        };
        const candidates = readManaged(request, readCurrentRevision);
        const owner = backendOwner();
        const runs = request.runId ? [standalone.get(request.runId)] : standalone.values();
        const currentStandalone: StandaloneRun[] = [];
        let config: ReturnType<typeof api.runtime.config.current> | undefined;
        for (const run of runs) {
          if (!run || run.owner !== owner || !run.transport || run.transport.signal?.aborted ||
            !matchesRunToolProgressRequest(run.identity, request)) continue;
          if (!isAgentAllowed(run.transport.agent, config ??= api.runtime.config.current())) {
            standalone.delete(run.identity.runId);
            continue;
          }
          if (readCurrentRevision() === (run.lifecycleRevision ?? null)) currentStandalone.push(run);
        }
        if (currentStandalone.length <= 1) {
          const [run] = currentStandalone;
          if (run) candidates.push(run.progress.snapshot(run.identity));
          if (candidates.length === 1) snapshot = candidates[0];
        }
        if (owner && candidates.length === 0 && currentStandalone.length === 0 && request.includeRetired && request.runId) {
          retired = readRetiredRunToolProgress(owner, { ...request, runId: request.runId },
            (receiptSource, standaloneAgent) => receiptSource.runtimeId
              ? isManagedProgressEnabled(receiptSource.runtimeId)
              : Boolean(standaloneAgent && isAgentAllowed(standaloneAgent)),
            readCurrentRevision);
        }
      }
    } catch {
      // A missing or unverifiable source has no snapshot.
    }
    respond(true, { snapshot, ...(retired ? { retired } : {}) });
  }, { scope: 'operator.admin', profileAccess: 'required' });
  return (owner, { handle, requestId, signal }, agent) => {
    const run = standalone.get(requestId);
    // Native ACP dispatch establishes admission before calling the published transport.
    if (!run || signal?.aborted || api.lifecycle.signal?.aborted ||
      owner !== run.owner || owner !== backendOwner() ||
      handle.backend !== 'acpx' || handle.sessionKey !== run.identity.sessionKey)
      return undefined;
    const target = isIdentifier(agent) ? normalizeAgentId(agent) : undefined;
    if (!target || !isAgentAllowed(target)) {
      standalone.delete(requestId);
      return undefined;
    }
    forgetRetiredRunToolProgress(owner, run.identity);
    if (run.transport) run.progress = createRunToolProgress(requestId);
    const observation = { agent: target, signal };
    run.transport = observation;
    const isCurrent = () => !signal?.aborted && !api.lifecycle.signal?.aborted &&
      owner === backendOwner() && standalone.get(requestId) === run && run.transport === observation;
    let closed = false;
    return {
      observe(event) {
        if (closed || !isCurrent()) return;
        if (event.type === 'tool_call') {
          run.progress.observe(event);
        } else if (event.type === 'text_delta' && event.stream === 'thought') {
          run.progress.observeThinking(event.text);
        } else if (event.type === 'text_delta' && (!event.stream || event.stream === 'output') && event.text.trim()) {
          run.progress.observeOutput();
        } else if (event.type === 'done') {
          run.progress.finishThinking();
        }
      },
      async close() {
        if (closed || !isCurrent()) return;
        closed = true;
        run.progress.finishThinking();
        const tools = run.progress.history();
        if (!tools.length) return;

        const isActive = (config = api.runtime.config.current()) => {
          if (!isCurrent()) return false;
          if (isAgentAllowed(target, config)) return true;
          standalone.delete(requestId);
          return false;
        };
        const config = api.runtime.config.current();
        if (!isActive(config)) return;
        const [{ captureSessionEntryCurrentCheck }, { resolveStorePath }, { appendRunToolHistory }] =
          await Promise.all([
            import('openclaw/plugin-sdk/session-binding-runtime'),
            import('openclaw/plugin-sdk/session-store-runtime'),
            import('./run-tool-history.js'),
          ]);
        if (!isActive()) return;
        const { sessionKey, sessionId } = run.identity;
        const agentId = resolveAgentIdFromSessionKey(sessionKey);
        const storePath = resolveStorePath(config.session?.store, { agentId });
        const current = await captureSessionEntryCurrentCheck({ agentId, sessionKey, storePath, isActive });
        const entry = api.runtime.agent.session.getSessionEntry({ agentId, sessionKey, storePath,
          readConsistency: 'latest' });
        if (entry?.sessionId !== sessionId || entry.lifecycleRevision !== run.lifecycleRevision) return;
        await appendRunToolHistory({ ...run.identity, agentId, storePath, config,
          source: current.assertCurrent, tools });
      },
    };
  };
}
