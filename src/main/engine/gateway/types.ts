/**
 * Shared gateway types for the simplified v2026.5.22 adapter.
 *
 * Replaces the 22-field ActiveTurn with an 8-field SessionTurn,
 * aligned with openclaw webchat's ChatState pattern.
 */

// ─── Gateway Client ─────────────────────────────────────────────────────────

export type GatewayEventFrame = {
  event: string;
  seq?: number;
  payload?: unknown;
};

export type GatewayClientLike = {
  start: () => void;
  stop: () => void;
  request: <T = Record<string, unknown>>(
    method: string,
    params?: unknown,
    opts?: {
      expectFinal?: boolean;
      onAccepted?: (payload: unknown) => void;
      timeoutMs?: number;
      signal?: AbortSignal;
    },
  ) => Promise<T>;
};

export type GatewayClientCtor = new (options: Record<string, unknown>) => GatewayClientLike;

/** Read-only evidence from one already selected native transport incarnation. */
export type GatewayResponseContext = {
  isCurrent: () => boolean;
  isResponseError: (error: unknown) => boolean;
};

// ─── Chat Events ────────────────────────────────────────────────────────────

export type ChatEventState = 'delta' | 'final' | 'aborted' | 'error';

export type ChatEventPayload = {
  runId?: string;
  sessionKey?: string;
  state?: ChatEventState;
  message?: unknown;
  errorMessage?: string;
  stopReason?: string;
};

// ─── Agent Events ───────────────────────────────────────────────────────────

export type AgentEventPayload = {
  seq?: number;
  runId?: string;
  sessionKey?: string;
  session?: string;
  stream?: string;
  data?: unknown;
  tool?: string;
  call?: string;
  meta?: string;
  err?: boolean;
};

// ─── Tool Stream (aligned with openclaw webchat app-tool-stream.ts) ─────────

export type ToolStreamEntry = {
  toolCallId: string;
  runId: string;
  sessionKey?: string;
  name: string;
  args?: unknown;
  output?: string;
  message?: Record<string, unknown>;
  emitted?: boolean;
  startedAt: number;
  updatedAt: number;
};

// ─── Session Turn (replaces 22-field ActiveTurn) ────────────────────────────

/**
 * Per-session turn state, aligned with openclaw webchat's ChatState.
 * One SessionTurn per active session, not 25+ scattered Maps.
 */
export type SessionTurn = {
  sessionId: string;
  sessionKey: string;
  runId: string;
  /** Gateway transcript identity learned from admitted events. */
  gatewaySessionId: string | null;
  /** Native incarnation and connection captured before the original send. */
  preparedIdentity?: { lifecycleRevision: string; clientGeneration: number };
  /** Gateway lifecycle generation learned from admitted events. */
  lifecycleGeneration: string | null;
  /** Last admitted agent sequence for duplicate/out-of-order suppression. */
  lastAgentSeq: number;
  /** First native lifecycle start for this run, physical session and Gateway lifetime. */
  executionStart?: { runId: string; gatewaySessionId: string; gatewayLifecycleGeneration: number; startedAt: number };
  /** SessionTurn only exists while the Main-process run is active. */
  status: 'running';
  turnToken: number;
  /** Whether the user requested a stop. */
  stopRequested: boolean;
  /** Set of known runIds for this turn (main + announce). */
  knownRunIds: Set<string>;
};

/** Verified whole-run lifecycle metadata, never a transcript or display-final cache. */
export type NativeRunTerminalReceipt = {
  runId: string;
  sessionKey: string;
  sessionId: string;
  /** Private native metadata is absent from public wire events in OpenClaw 10.4. */
  lifecycleGeneration: string | null;
  clientGeneration: number;
  agentSeq: number;
  executionSettled: true;
  status: 'completed' | 'failed' | 'interrupted';
  endedAt: number;
  error?: string;
  observedFailureCode?: 'context_overflow' | 'session_transcript_projection_rebuilding' | 'reply_generation_exhausted';
};
