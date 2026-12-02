import { getAgentExecutionRuntimeDefinition } from '@shared/agents/agentExecutionSelection';
import { isNativeAcpSessionKey } from '@shared/openclaw/acpSessionKey';

import { readAcpToolCallId } from '../../model/tools/acp-tool-activity';
import { asRecord, type ChatHistorySnapshot, type ChatState, readNonBlankString } from '../chat-controller-support';
import type { GatewayClient, GatewayEventFrame, GatewayHelloOk } from '../client';

const ACP_RUN_PROGRESS_METHOD = 'acpx.runProgress.read';
const READ_INTERVAL_MS = 650;
const START_READS = 4;
const ACTIVE_READ_RETRIES = 2;
const MAX_TOOLS = 128;
const MAX_TOOL_METADATA_LENGTH = 240;
const MAX_TOOL_INPUT_BYTES = 8_192;
const MAX_THINKING_LENGTH = 16_000;
const MAX_THINKING_SEGMENTS = 128;

const TOOL_STATUSES = ['pending', 'in_progress', 'completed', 'failed'] as const;

export interface AcpRunToolProgress {
  id: number;
  kind: string;
  status: (typeof TOOL_STATUSES)[number];
  title?: string;
  target?: string;
  toolCallId?: string;
  afterThinkingItemId?: string;
  input?: unknown;
  inputRevision?: number;
}

export interface AcpRunThinkingProgress {
  id: number;
  text: string;
  active: boolean;
}

export interface AcpRunProgressSnapshot {
  readonly runId: string;
  readonly clientRunId?: string;
  readonly thinking?: readonly AcpRunThinkingProgress[];
  readonly outputThroughId?: number;
  readonly tools: readonly AcpRunToolProgress[];
  readonly retired?: true;
}

interface ReadScope {
  client: GatewayClient;
  generation: number;
  hello: GatewayHelloOk;
  sessionKey: string;
  sessionId: string;
  historyGeneration: number;
}

interface RetiredRead {
  runId: string;
  exactTerminal: boolean;
  requested: boolean;
  observedTools?: readonly AcpRunToolProgress[];
}

function readDisplayText(value: unknown, limit: number): string | undefined {
  return typeof value === 'string' && value.length <= limit && value.trim() ? value : undefined;
}

function readToolInput(value: unknown): unknown {
  const input = readDisplayText(value, MAX_TOOL_INPUT_BYTES);
  if (!input || new TextEncoder().encode(input).length > MAX_TOOL_INPUT_BYTES) return undefined;
  try {
    return JSON.parse(input) as unknown;
  } catch {
    return undefined;
  }
}

function readSnapshot(value: unknown, scope: ReadScope, retired = false): AcpRunProgressSnapshot | null {
  const snapshot = asRecord(value);
  const runId = readNonBlankString(snapshot?.runId);
  if (
    !snapshot ||
    !runId ||
    snapshot.sessionKey !== scope.sessionKey ||
    snapshot.sessionId !== scope.sessionId ||
    !Array.isArray(snapshot.tools) ||
    snapshot.tools.length > MAX_TOOLS
  )
    return null;

  const tools: AcpRunToolProgress[] = [];
  const ids = new Set<number>();
  const callIds = new Set<string>();
  for (const item of snapshot.tools) {
    const row = asRecord(item);
    const toolCallId = readAcpToolCallId(row?.toolCallId);
    if (
      !row ||
      typeof row.id !== 'number' ||
      !Number.isSafeInteger(row.id) ||
      row.id < 0 ||
      ids.has(row.id) ||
      (row.toolCallId !== undefined && (!toolCallId || callIds.has(toolCallId))) ||
      typeof row.status !== 'string'
    ) {
      return null;
    }
    ids.add(row.id);
    if (toolCallId) callIds.add(toolCallId);
    const status = TOOL_STATUSES.find(value => value === row.status);
    if (!status) continue;
    const kind = readDisplayText(row.kind, MAX_TOOL_METADATA_LENGTH) ?? 'tool';
    const title = readDisplayText(row.title, MAX_TOOL_METADATA_LENGTH);
    const target = readDisplayText(row.target, MAX_TOOL_METADATA_LENGTH);
    const afterThinkingItemId = readDisplayText(row.afterThinkingItemId, MAX_TOOL_METADATA_LENGTH);
    const input = retired ? undefined : readToolInput(row.input);
    const inputRevision = row.inputRevision;
    tools.push({
      id: row.id,
      kind,
      status,
      ...(title ? { title } : {}),
      ...(target ? { target } : {}),
      ...(toolCallId ? { toolCallId } : {}),
      ...(afterThinkingItemId ? { afterThinkingItemId } : {}),
      ...(input !== undefined ? { input } : {}),
      ...(typeof inputRevision === 'number' && Number.isSafeInteger(inputRevision) && inputRevision > 0
        ? { inputRevision } : {}),
    });
  }
  if (retired) return { runId, tools, retired: true };
  const outputThroughId = snapshot.outputThroughId;
  if (
    outputThroughId !== undefined &&
    (typeof outputThroughId !== 'number' || !Number.isSafeInteger(outputThroughId) || outputThroughId < 0)
  ) return null;
  const thinking: AcpRunThinkingProgress[] = [];
  if (snapshot.thinking !== undefined) {
    if (!Array.isArray(snapshot.thinking) || snapshot.thinking.length > MAX_THINKING_SEGMENTS) return null;
    let remaining = MAX_THINKING_LENGTH;
    for (const segment of snapshot.thinking) {
      const row = asRecord(segment);
      const text = readDisplayText(row?.text, remaining);
      if (!row || !text || typeof row.id !== 'number' || !Number.isSafeInteger(row.id) ||
        row.id < 0 || ids.has(row.id) || typeof row.active !== 'boolean') return null;
      remaining -= text.length;
      ids.add(row.id);
      thinking.push({ id: row.id, text, active: row.active });
    }
  }
  return {
    runId,
    tools,
    ...(thinking.length ? { thinking } : {}),
    ...(outputThroughId !== undefined ? { outputThroughId } : {}),
  };
}

function sameThinking(
  previous: readonly AcpRunThinkingProgress[] | undefined,
  next: readonly AcpRunThinkingProgress[] | undefined,
): boolean {
  return previous === next || (previous !== undefined && next !== undefined &&
    previous.length === next.length && previous.every((part, index) =>
      part.id === next[index].id && part.text === next[index].text && part.active === next[index].active));
}

function sameScope(left: ReadScope | undefined, right: ReadScope | undefined): boolean {
  return (
    left === right ||
    Boolean(
      left &&
      right &&
      left.client === right.client &&
      left.generation === right.generation &&
      left.hello === right.hello &&
      left.sessionKey === right.sessionKey &&
      left.sessionId === right.sessionId &&
      left.historyGeneration === right.historyGeneration,
    )
  );
}

/** An observation for the selected live chat. It owns no transcript entries or run outcomes. */
export class AcpRunProgress {
  private readonly views = new Map<Document, Set<() => void>>();
  private binding?: ReadScope;
  private managedBinding?: ReadScope;
  private scope?: ReadScope;
  private snapshot: AcpRunProgressSnapshot | null = null;
  private runId?: string;
  private hiddenDisplayRunId?: string;
  private acknowledgedRunId?: string;
  private runLink?: { runId: string; clientRunId: string };
  private retiredRead?: RetiredRead;
  private readonly settledRuns = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private request?: { controller: AbortController; retired?: RetiredRead };
  private remainingReads = 0;
  private readFailures = 0;
  private nextReadAt = 0;

  constructor(
    private readonly getState: () => ChatState,
    private readonly getAcknowledgedRunId: () => string | null,
  ) {}

  observe(document: Document, changed: () => void): () => void {
    const views = this.views.get(document) ?? new Set();
    if (views.size === 0) document.addEventListener('visibilitychange', this.sync);
    views.add(changed);
    this.views.set(document, views);
    this.sync();
    return () => {
      if (!views.delete(changed)) return;
      if (views.size === 0) {
        this.views.delete(document);
        document.removeEventListener('visibilitychange', this.sync);
      }
      this.sync();
    };
  }

  get current(): AcpRunProgressSnapshot | null {
    return sameScope(this.scope, this.readScope()) ? this.snapshot : null;
  }

  setSessionInfo(sessionInfo: ChatHistorySnapshot['sessionInfo']): void {
    const binding = this.readBinding();
    const runtimeId = sessionInfo?.agentRuntime?.id;
    if (!binding || !runtimeId || sessionInfo?.key !== binding.sessionKey ||
      sessionInfo.sessionId !== binding.sessionId) return;
    this.managedBinding = getAgentExecutionRuntimeDefinition(runtimeId)?.kind === 'acp' ? binding : undefined;
  }

  private readBinding(): ReadScope | undefined {
    const state = this.getState();
    const { client, hello, sessionKey, currentSessionId, transcript } = state;
    const methods = hello?.features?.methods;
    if (
      !state.connected ||
      state.localPlaceholder ||
      !client ||
      !sessionKey ||
      !currentSessionId ||
      !hello ||
      !Array.isArray(methods) ||
      !methods.includes(ACP_RUN_PROGRESS_METHOD)
    ) {
      return undefined;
    }
    return {
      client,
      generation: client.generation,
      hello,
      sessionKey,
      sessionId: currentSessionId,
      historyGeneration: transcript.historyGeneration,
    };
  }

  private readAcpBinding(): ReadScope | undefined {
    const binding = this.readBinding();
    // The native ACP route identifies a child before its history has runtime metadata.
    if (binding && (isNativeAcpSessionKey(binding.sessionKey) || sameScope(this.managedBinding, binding)))
      return binding;
    return undefined;
  }

  private readScope(binding = this.readAcpBinding()): ReadScope | undefined {
    if (!binding) return undefined;
    return !this.getState().historyReadFailed && [...this.views.keys()].some(document => !document.hidden)
      ? binding
      : undefined;
  }

  readonly sync = (): void => {
    const binding = this.readAcpBinding();
    if (!sameScope(this.binding, binding)) {
      this.binding = binding;
      this.runLink = undefined;
      this.hiddenDisplayRunId = undefined;
      this.retiredRead = undefined;
      this.settledRuns.clear();
    }
    const next = this.readScope(this.binding);
    if (this.scope !== next) {
      if (!next && this.scope === this.binding) {
        this.hiddenDisplayRunId = this.getState().transcript.activeTurn?.runId ??
          this.runId ?? this.snapshot?.runId;
        const retired = this.retiredRead;
        if (retired) {
          retired.observedTools = undefined;
          if (this.request?.retired === retired ||
            (this.snapshot?.retired && this.snapshot.runId === retired.runId)) retired.requested = false;
        }
      } else this.hiddenDisplayRunId = undefined;
      this.scope = next;
      this.runId = undefined;
      this.acknowledgedRunId = undefined;
      this.remainingReads = next ? 1 : 0;
      this.readFailures = 0;
      this.nextReadAt = 0;
      clearTimeout(this.timer);
      this.timer = undefined;
      this.request?.controller.abort();
      this.setSnapshot(null);
    }
    if (!next) return;
    const acknowledged = this.getAcknowledgedRunId() ?? undefined;
    if (acknowledged !== this.acknowledgedRunId) {
      this.acknowledgedRunId = acknowledged;
      if (acknowledged) this.refreshForRun(acknowledged);
    }
    this.scheduleRead();
  };

  onGatewayEvent(event: GatewayEventFrame, previousDisplayRunId?: string): void {
    if (
      event.event !== 'agent' &&
      event.event !== 'sessions.changed' &&
      event.event !== 'session.message' &&
      event.event !== 'session.tool'
    )
      return;
    const payload = asRecord(event.payload);
    if (!payload) return;
    const data = asRecord(payload.data);
    const nativeLifecycle = event.event === 'agent' && payload.stream === 'lifecycle' && data;
    const nativeAcpActivity =
      event.event === 'agent' &&
      payload.stream === 'acp' &&
      data?.phase === 'runtime_event' &&
      !('pluginId' in data);
    const modelStarting =
      event.event === 'agent' &&
      payload.stream === 'run_status' &&
      data?.phase === 'starting_model' &&
      !('pluginId' in data);
    const toolStarting =
      (event.event === 'agent' || event.event === 'session.tool') &&
      payload.stream === 'tool' &&
      data?.phase === 'start';
    if (
      (event.event === 'agent' || event.event === 'session.tool') &&
      !nativeLifecycle &&
      !nativeAcpActivity &&
      !modelStarting &&
      !toolStarting
    )
      return;
    if (nativeLifecycle && 'pluginId' in nativeLifecycle) return;

    this.sync();
    const binding = this.binding;
    if (!binding) return;
    const session = asRecord(payload.session);
    const key = payload.sessionKey ?? session?.key;
    const sessionId = payload.sessionId ?? session?.sessionId;
    if (key !== binding.sessionKey || (sessionId != null && sessionId !== binding.sessionId))
      return;

    const runId = readNonBlankString(payload.runId);
    if (nativeAcpActivity) {
      // The standalone stream is observational. A scoped check may wake a read
      // but cannot replace the run identity admitted by a native lifecycle.
      if (this.scope && (sessionId === binding.sessionId || (runId && runId === this.runId))) {
        this.remainingReads = Math.max(this.remainingReads, 1);
        this.scheduleRead();
      }
      return;
    }
    const phase = nativeLifecycle ? nativeLifecycle.phase : payload.phase;
    const clientRunId = readNonBlankString(payload.clientRunId);
    if (
      event.event === 'sessions.changed' &&
      sessionId === binding.sessionId &&
      (phase === 'start' || phase === 'model') &&
      runId &&
      clientRunId &&
      runId !== clientRunId &&
      !this.settledRuns.has(runId)
    ) {
      // The native lifecycle publication supplies the exact wire alias.
      const terminalCarriedByAlias = this.retiredRead?.runId === clientRunId;
      this.runLink = { runId, clientRunId };
      if (this.runId === clientRunId) this.refreshForRun(runId);
      if (this.snapshot) this.setSnapshot(this.snapshot);
      if (terminalCarriedByAlias) {
        this.settledRuns.delete(clientRunId);
        if (this.matchesCurrentDisplay(runId)) this.queueRetiredRead(runId, false);
      }
    }
    if (
      runId &&
      sessionId === binding.sessionId &&
      nativeLifecycle &&
      nativeLifecycle.executionSettled === true &&
      (phase === 'end' || phase === 'error')
    ) {
      const nativeRunId = this.nativeRunId(runId);
      const exactTerminal = nativeRunId === runId;
      const displayRunId = previousDisplayRunId ?? this.getState().transcript.activeTurn?.runId;
      const knownRun = this.runId ?? this.snapshot?.runId;
      const hiddenDisplayMatches = this.hiddenDisplayRunId &&
        this.nativeRunId(this.hiddenDisplayRunId) === nativeRunId;
      const ownsTerminalDisplay = displayRunId
        ? this.nativeRunId(displayRunId) === nativeRunId
        : knownRun === nativeRunId || hiddenDisplayMatches;
      const shouldReadRetired = Boolean((this.scope || hiddenDisplayMatches) && ownsTerminalDisplay &&
        this.matchesCurrentDisplay(nativeRunId));
      if (shouldReadRetired) this.queueRetiredRead(nativeRunId, exactTerminal);
      if (exactTerminal) this.rememberSettledRun(nativeRunId, shouldReadRetired);
      if (shouldReadRetired) return;
    }
    if (
      runId &&
      sessionId === binding.sessionId &&
      !this.settledRuns.has(runId) &&
      phase === 'start' &&
      (event.event === 'sessions.changed' || nativeLifecycle)
    ) {
      if (this.scope) this.refreshForRun(runId);
      else {
        const nativeRunId = this.nativeRunId(runId);
        if (this.retiredRead?.runId !== nativeRunId) this.retiredRead = undefined;
        if (this.hiddenDisplayRunId && this.nativeRunId(this.hiddenDisplayRunId) !== nativeRunId)
          this.hiddenDisplayRunId = undefined;
      }
      return;
    }
    if (!this.scope) return;
    const messageActivity =
      event.event === 'session.message' ||
      (event.event === 'sessions.changed' && phase === 'message');
    if (
      messageActivity ||
      modelStarting ||
      toolStarting ||
      phase === 'start' ||
      phase === 'model' ||
      phase === 'end' ||
      phase === 'error'
    ) {
      const hasActiveRun = payload.hasActiveRun === true || session?.hasActiveRun === true;
      this.remainingReads = Math.max(
        this.remainingReads,
        hasActiveRun || modelStarting || toolStarting || phase === 'start' ? START_READS : 1,
      );
      this.scheduleRead();
    }
  }

  private refreshForRun(hint: string): void {
    const runId = this.nativeRunId(hint);
    if (this.settledRuns.has(runId) || (this.runId === runId && !this.snapshot?.retired)) return;
    const previouslyRetired = this.snapshot?.retired;
    this.runId = runId;
    if (previouslyRetired || this.retiredRead?.runId !== runId) this.retiredRead = undefined;
    this.readFailures = 0;
    if (this.snapshot && (previouslyRetired || this.snapshot.runId !== runId)) this.setSnapshot(null);
    this.remainingReads = START_READS;
    this.scheduleRead();
  }

  private nativeRunId(runId: string): string {
    return this.runLink?.clientRunId === runId ? this.runLink.runId : runId;
  }

  private matchesCurrentDisplay(runId: string): boolean {
    const active = this.getState().transcript.activeTurn;
    return (!active || this.nativeRunId(active.runId) === runId) &&
      (!this.runId || this.runId === runId) && (!this.snapshot || this.snapshot.runId === runId);
  }

  private rememberSettledRun(runId: string, keepVisible: boolean): void {
    this.settledRuns.add(runId);
    if (this.settledRuns.size > 16)
      this.settledRuns.delete(this.settledRuns.values().next().value!);
    if (this.runId === runId) this.runId = undefined;
    if (this.snapshot?.runId === runId && !this.snapshot.retired) {
      const tools = keepVisible ? this.snapshot.tools.filter(tool => tool.toolCallId && tool.inputRevision &&
        tool.input !== undefined && (tool.status === 'completed' || tool.status === 'failed')) : [];
      // Keep details already visible in this view until the exact compact receipt arrives.
      this.setSnapshot(tools.length ? { runId, tools, retired: true } : null);
    }
  }

  private queueRetiredRead(runId: string, exactTerminal: boolean): void {
    const previous = this.retiredRead;
    const hasRetiredTools = this.snapshot?.retired && this.snapshot.runId === runId;
    if (previous?.runId === runId &&
      (previous.exactTerminal || (!exactTerminal && (!previous.requested || hasRetiredTools)))) return;
    this.retiredRead = { runId, exactTerminal, requested: false,
      observedTools: this.snapshot?.runId === runId ? this.snapshot.tools : undefined };
    this.scheduleRead();
  }

  private scheduleRead(): void {
    if (
      !this.scope ||
      this.request ||
      this.timer !== undefined ||
      (this.remainingReads === 0 && (!this.snapshot || this.snapshot.retired) &&
        this.retiredRead?.requested !== false)
    )
      return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        const scope = this.scope;
        if (scope) void this.read(scope);
      },
      Math.max(0, this.nextReadAt - Date.now()),
    );
  }

  private async read(scope: ReadScope): Promise<void> {
    if (!sameScope(scope, this.readScope())) return;
    const terminal = this.retiredRead?.requested === false ? this.retiredRead : undefined;
    if (terminal && !this.matchesCurrentDisplay(terminal.runId)) {
      this.retiredRead = undefined;
      this.scheduleRead();
      return;
    }
    const runId = terminal?.runId ?? this.runId;
    const request = new AbortController();
    this.request = { controller: request, retired: terminal };
    const observedTools = terminal?.observedTools;
    if (terminal) {
      terminal.requested = true;
      terminal.observedTools = undefined;
    } else this.remainingReads = Math.max(this.remainingReads - 1, 0);
    this.nextReadAt = Date.now() + READ_INTERVAL_MS;
    try {
      const response = await scope.client.request(
        ACP_RUN_PROGRESS_METHOD,
        {
          sessionKey: scope.sessionKey,
          sessionId: scope.sessionId,
          ...(runId ? { runId } : {}),
          ...(terminal ? { includeRetired: true } : {}),
        },
        { signal: request.signal, timeoutMs: 3_000 },
      );
      if (request.signal.aborted || scope !== this.scope || !sameScope(scope, this.readScope()))
        return;
      this.readFailures = 0;
      const result = asRecord(response);
      if (terminal) {
        if (this.retiredRead !== terminal || !this.matchesCurrentDisplay(terminal.runId)) return;
        const retired = readSnapshot(result?.retired, scope, true);
        if (retired?.runId === terminal.runId && retired.tools.length) {
          this.remainingReads = 0;
          const tools = retired.tools.map(tool => {
            if (!tool.toolCallId || !tool.inputRevision) return tool;
            const observed = observedTools?.find(value => value.toolCallId === tool.toolCallId &&
              value.inputRevision === tool.inputRevision);
            return observed?.input !== undefined ? { ...tool, input: observed.input } : tool;
          });
          this.setSnapshot({ ...retired, tools });
          return;
        }
        if (terminal.exactTerminal) {
          this.setSnapshot(null);
          return;
        }
        // The wire alias can finish while the verified native producer runs.
        const live = readSnapshot(result?.snapshot, scope);
        if (live?.runId === terminal.runId && !this.settledRuns.has(live.runId)) this.setSnapshot(live);
        return;
      }
      const currentRunId = this.runId;
      if (runId && currentRunId && runId !== currentRunId) return;
      const next = readSnapshot(result?.snapshot, scope);
      if (
        next &&
        (this.settledRuns.has(next.runId) ||
          (currentRunId !== undefined && next.runId !== currentRunId))
      )
        return;
      if (!next && this.snapshot?.retired) return;
      if (!next && this.remainingReads === 0) {
        // A live Agent envelope can carry the remapped client run ID. Let the
        // Gateway reselect the unique current run on this exact session once.
        if (runId && runId === currentRunId) this.remainingReads = 1;
        this.runId = undefined;
      }
      this.setSnapshot(next);
    } catch (error) {
      if (scope !== this.scope || request.signal.aborted || !sameScope(scope, this.readScope()))
        return;
      if (terminal) {
        if (terminal.exactTerminal && this.retiredRead === terminal) this.setSnapshot(null);
        return;
      }
      if (this.snapshot?.retired) return;
      const code = asRecord(error)?.gatewayCode;
      if (
        this.snapshot &&
        ++this.readFailures <= ACTIVE_READ_RETRIES &&
        (code === undefined || code === 'UNAVAILABLE')
      )
        return;
      this.setSnapshot(null);
    } finally {
      this.request = undefined;
      this.scheduleRead();
    }
  }

  private setSnapshot(next: AcpRunProgressSnapshot | null): void {
    const clientRunId = next && this.runLink?.runId === next.runId ? this.runLink.clientRunId : undefined;
    if (next && next.clientRunId !== clientRunId) next = { ...next, clientRunId };
    const previous = this.snapshot;
    if (
      previous === next ||
      (previous &&
        next &&
        previous.runId === next.runId &&
        previous.clientRunId === next.clientRunId &&
        previous.retired === next.retired &&
        previous.outputThroughId === next.outputThroughId &&
        sameThinking(previous.thinking, next.thinking) &&
        previous.tools.length === next.tools.length &&
        previous.tools.every((tool, index) => {
          const current = next.tools[index];
          return (
            tool.id === current.id &&
            tool.kind === current.kind &&
            tool.status === current.status &&
            tool.title === current.title &&
            tool.target === current.target &&
            tool.toolCallId === current.toolCallId &&
            tool.afterThinkingItemId === current.afterThinkingItemId &&
            tool.inputRevision === current.inputRevision &&
            (tool.input === current.input || (tool.inputRevision !== undefined &&
              tool.input !== undefined && current.input !== undefined))
          );
        }))
    )
      return;
    this.snapshot = next;
    for (const views of this.views.values()) for (const view of views) view();
  }
}
