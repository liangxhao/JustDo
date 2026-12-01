import { randomUUID } from 'node:crypto';

export interface RunToolIdentity {
  runId: string;
  sessionKey: string;
  sessionId: string;
  lifecycleRevision: string | null;
  generation: string;
}

export interface RunToolDefinition {
  name: string;
  description?: string;
  inputSchema: Readonly<Record<string, unknown>>;
}

export interface RunToolInvocation {
  identity: Readonly<RunToolIdentity>;
  toolCallId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  signal: AbortSignal;
}

const MAX_CALLS = 512;
const MAX_ARGUMENT_BYTES = 64 * 1024;

/**
 * One transport grant owns one already-admitted run. The owning harness supplies
 * an invoker over its host-prepared tools; this class does not construct tools,
 * choose an active run, bypass hooks, or attest native tool policy.
 */
export function createRunToolGrant(options: {
  identity: RunToolIdentity;
  tools: readonly RunToolDefinition[];
  signal: AbortSignal;
  assertCurrent: () => void;
  invoke: (call: RunToolInvocation) => Promise<unknown>;
}) {
  const identity = Object.freeze({ ...options.identity });
  for (const key of ['runId', 'sessionKey', 'sessionId', 'generation'] as const) {
    if (!identity[key]?.trim()) throw new Error('A tool grant requires an exact admitted run.');
  }
  if (identity.lifecycleRevision !== null && !identity.lifecycleRevision?.trim()) {
    throw new Error('A tool grant requires an explicit lifecycle revision.');
  }
  const definitions = structuredClone(options.tools);
  const names = new Set<string>();
  for (const tool of definitions) {
    if (!tool.name || names.has(tool.name))
      throw new Error('A tool grant requires unique tool names.');
    names.add(tool.name);
  }
  const grantId = randomUUID();
  const revoked = new AbortController();
  const signal = AbortSignal.any([options.signal, revoked.signal]);
  const calls = new Map<string, { fingerprint: string; result: Promise<unknown> }>();
  let closed = false;
  const revoke = () => {
    closed = true;
    revoked.abort();
  };
  const assertActive = (providedGrant: string) => {
    if (providedGrant !== grantId || closed) throw new Error('The run tool grant is unavailable.');
    signal.throwIfAborted();
    try {
      options.assertCurrent();
    } catch (error) {
      revoke();
      throw error;
    }
  };
  return {
    grantId,
    identity,
    get aborted() {
      return signal.aborted;
    },
    isActive() {
      try {
        assertActive(grantId);
        return true;
      } catch {
        return false;
      }
    },
    listTools(providedGrant: string) {
      assertActive(providedGrant);
      return structuredClone(definitions);
    },
    call(request: {
      grantId: string;
      requestId: string;
      toolName: string;
      arguments: Record<string, unknown>;
    }): Promise<unknown> {
      assertActive(request.grantId);
      if (!request.requestId || request.requestId.length > 256 || !names.has(request.toolName)) {
        throw new Error('Invalid run tool invocation.');
      }
      if (
        !request.arguments ||
        typeof request.arguments !== 'object' ||
        Array.isArray(request.arguments)
      ) {
        throw new Error('Tool arguments must be an object.');
      }
      const encoded = JSON.stringify([request.toolName, request.arguments]);
      if (Buffer.byteLength(encoded, 'utf8') > MAX_ARGUMENT_BYTES)
        throw new Error('Tool arguments exceed the run limit.');
      const previous = calls.get(request.requestId);
      if (previous) {
        if (previous.fingerprint !== encoded)
          throw new Error('The tool request identity was reused with different input.');
        return previous.result;
      }
      if (calls.size >= MAX_CALLS) throw new Error('The run tool invocation limit was reached.');
      // The transport request ID is for duplicate reconciliation only. It never
      // supplies a native run ID or a host tool-call ID.
      const toolCallId = `runtime-tool-${randomUUID()}`;
      const args = structuredClone(request.arguments);
      const result = Promise.resolve().then(async () => {
        assertActive(request.grantId);
        const value = await options.invoke({
          identity,
          toolCallId,
          toolName: request.toolName,
          arguments: args,
          signal,
        });
        assertActive(request.grantId);
        return value;
      });
      calls.set(request.requestId, { fingerprint: encoded, result });
      // Keep ownership of rejected executions even if a transport disconnects
      // before it observes the response. drain() still joins every invocation.
      void result.catch(() => {});
      return result;
    },
    revoke,
    async drain() {
      revoke();
      await Promise.allSettled([...calls.values()].map(call => call.result));
    },
  };
}
