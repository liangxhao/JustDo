import { isAcpSessionKey, normalizeAgentId, resolveAgentIdFromSessionKey } from 'openclaw/plugin-sdk/routing';
import { captureSessionEntryCurrentCheckAsync } from 'openclaw/plugin-sdk/session-binding-runtime';
import { resolveStorePath } from 'openclaw/plugin-sdk/session-store-paths';

import type { OpenClawPluginApi } from '../runtime-api.js';
import type { ActiveHarnessRun } from './harness/managed-harness.js';
import {
  createRunToolProgress,
  findRetiredRunToolProgress,
  forgetRetiredRunToolProgress,
  matchesRunToolProgressRequest,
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
  lifecycleRevision: string | null;
  lifecycleGeneration: string;
  startSeq: number;
  progress: ReturnType<typeof createRunToolProgress>;
  transport?: { agent: string; signal?: AbortSignal };
}

type ActiveProgress = Pick<StandaloneRun, 'identity' | 'progress'>;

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
  findManaged: (request: RunToolProgressRequest) => Iterable<ActiveHarnessRun>,
  isManagedProgressEnabled: (runtimeId: string) => boolean,
): CaptureAcpTurnProgress {
  const standalone = new Map<string, StandaloneRun>();
  const source: RunToolProgressSource = { active: true, signal: api.lifecycle.signal };
  const isAgentAllowed = (agent: string, config = api.runtime.config.current()) => {
    const allowedAgents = config.acp?.allowedAgents;
    return config.plugins?.enabled !== false && config.plugins?.entries?.acpx?.enabled !== false &&
      config.acp?.enabled === true && (!allowedAgents?.length ||
        allowedAgents.some(candidate => normalizeAgentId(candidate) === agent));
  };
  function* findActive(
    owner: object,
    request: RunToolProgressRequest,
    revision?: string | null,
  ): Generator<ActiveProgress, void> {
    const runs = request.runId ? [standalone.get(request.runId)] : standalone.values();
    let config: ReturnType<typeof api.runtime.config.current> | undefined;
    for (const run of runs) {
      if (!run || run.owner !== owner || !run.transport || run.transport.signal?.aborted ||
        !matchesRunToolProgressRequest(run.identity, request)) continue;
      config ??= api.runtime.config.current();
      if (!isAgentAllowed(run.transport.agent, config)) standalone.delete(run.identity.runId);
      else if (revision === undefined || run.lifecycleRevision === revision) yield run;
    }
    for (const run of findManaged(request)) {
      if (revision === undefined || run.lifecycleRevision === revision)
        yield { identity: run, progress: run.toolProgress };
    }
  }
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
      if (!owner || !source.active || known?.owner === owner) return;
      // The start frame has no entry revision. Read in the same frame so a
      // delayed worker result cannot bind this run to a successor revision.
      const entry = api.runtime.agent.session.getSessionEntry({ sessionKey, readConsistency: 'latest' });
      if (entry?.sessionId !== sessionId) return;
      if (!known && standalone.size === MAX_STANDALONE_RUNS) {
        const oldest = standalone.keys().next().value;
        if (oldest !== undefined) standalone.delete(oldest);
      }
      standalone.set(runId, {
        owner,
        identity: { sessionKey, sessionId, runId },
        lifecycleRevision: entry.lifecycleRevision ?? null,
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
    const transport = known.transport;
    if (known.owner === backendOwner() && transport && !transport.signal?.aborted &&
      isAgentAllowed(transport.agent)) {
      retainRunToolProgress(known.owner, source, known.lifecycleRevision,
        known.progress.retired(known.identity), transport.agent);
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
  api.registerGatewayMethod(METHOD, async ({ params, respond, signal, hasCurrentClientAuthority }) => {
    const request = parseRequest(params);
    if (!request) {
      respond(false, undefined, { code: 'INVALID_REQUEST', message: 'An exact session identity is required.' });
      return;
    }
    let snapshot: RunToolProgressSnapshot | null = null;
    let retired: RetiredRunToolProgress | undefined;
    let selected: Awaited<ReturnType<typeof captureSessionEntryCurrentCheckAsync>> | undefined;
    try {
      const owner = backendOwner();
      const callerCurrent = () => source.active && !source.signal?.aborted && !signal?.aborted &&
        hasCurrentClientAuthority?.() !== false;
      if (owner && callerCurrent()) {
        const findRetired = () => request.includeRetired && request.runId
          ? findRetiredRunToolProgress(owner, { ...request, runId: request.runId },
            (receiptSource, standaloneAgent) => receiptSource.runtimeId
              ? isManagedProgressEnabled(receiptSource.runtimeId)
              : Boolean(standaloneAgent && isAgentAllowed(standaloneAgent)))
          : undefined;
        // Empty observations need no native read. Reselect live candidates after
        // the one worker read so starts, retirement and revocations are visible.
        if (!findActive(owner, request).next().done || findRetired()) {
          selected = await captureSessionEntryCurrentCheckAsync({
            agentId: resolveAgentIdFromSessionKey(request.sessionKey),
            sessionKey: request.sessionKey,
          });
          if (selected.entry?.sessionId === request.sessionId && backendOwner() === owner && callerCurrent()) {
            const revision = selected.entry.lifecycleRevision ?? null;
            const active = findActive(owner, request, revision);
            const result = active.next();
            if (result.done) {
              const receipt = findRetired();
              if (receipt?.revision === revision) {
                selected.source();
                retired = receipt.view;
              }
            } else if (active.next().done) {
              selected.source();
              snapshot = result.value.progress.snapshot(result.value.identity);
            }
          }
        }
      }
    } catch {
      // A missing or unverifiable source has no snapshot.
      snapshot = null;
      retired = undefined;
    }
    try {
      respond(true, { snapshot, ...(retired ? { retired } : {}) });
    } finally {
      selected?.release();
    }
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
        const { appendRunToolHistory } = await import('./run-tool-history.js');
        if (!isActive()) return;
        const { sessionKey, sessionId } = run.identity;
        const agentId = resolveAgentIdFromSessionKey(sessionKey);
        const storePath = resolveStorePath(config.session?.store, { agentId });
        const current = await captureSessionEntryCurrentCheckAsync({ agentId, sessionKey, storePath, isActive });
        try {
          if (current.entry?.sessionId !== sessionId || (current.entry.lifecycleRevision ?? null) !== run.lifecycleRevision) return;
          current.source();
          await appendRunToolHistory({ ...run.identity, agentId, storePath, config,
            source: current.source, tools });
        } finally {
          current.release();
        }
      },
    };
  };
}
