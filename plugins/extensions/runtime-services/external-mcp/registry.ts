import { createHash } from 'node:crypto';

import type {
  ExternalMcpCloseRequest,
  ExternalMcpOpenRequest,
  ExternalMcpOpenResult,
} from '../contracts/external-mcp';
import type { ExternalMcpCatalogTool, ExternalMcpConnection } from './transport';
import {
  canonicalDirectory,
  MAX_ARGUMENT_BYTES,
  MAX_CATALOG_BYTES,
  MAX_RESULT_BYTES,
  MAX_TOOLS,
  parseCloseRequest,
  parseOpenRequest,
  record,
  type RecordValue,
  stableJson,
  STARTUP_TIMEOUT_MS,
} from './validation';

export type NativeEntry = RecordValue & { sessionId?: string };
export interface ToolContext {
  sessionKey?: string;
  sessionId?: string;
  runId?: string;
  toolCallId?: string;
  abortSignal?: AbortSignal;
  assertInvocationCurrent?: () => void;
}
interface CatalogTool extends ExternalMcpCatalogTool {
  server: string;
  validate: (value: unknown) => { valid: boolean };
}
interface Lease {
  request: ExternalMcpOpenRequest;
  fingerprint: string;
  nativeFingerprint?: string;
  abort: AbortController;
  state: 'opening' | 'ready' | 'revoked';
  connections: Map<string, ExternalMcpConnection>;
  catalog: CatalogTool[];
  approvals: Map<
    string,
    {
      runId: string;
      inputHash: string;
      expiresAt: number;
      approved: boolean;
      consumed: boolean;
      isCurrent: () => boolean;
    }
  >;
  preparation: Promise<ExternalMcpOpenResult>;
  assertOwner: () => void;
  ownerSignal?: AbortSignal;
  removeOwnerListener?: () => void;
  ownerCheck?: ReturnType<typeof setInterval>;
}
interface Dependencies {
  getEntry: (sessionKey: string) => Promise<NativeEntry | undefined>;
  loadConnect: () => Promise<typeof import('./transport').connectExternalMcpServer>;
}

const hash = (value: unknown): string =>
  createHash('sha256').update(stableJson(value)).digest('hex');
const identityMatches = (request: ExternalMcpCloseRequest, other: ExternalMcpCloseRequest) =>
  request.leaseId === other.leaseId &&
  request.sessionKey === other.sessionKey &&
  request.sessionId === other.sessionId;
const withNativeReadDeadline = (signal: AbortSignal): AbortSignal =>
  AbortSignal.any([signal, AbortSignal.timeout(STARTUP_TIMEOUT_MS)]);
const APPROVAL_TIMEOUT_MS = 120_000;

async function awaitWhileCurrent<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const cancelled = Promise.withResolvers<never>();
  const onAbort = () => cancelled.reject(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([operation(), cancelled.promise]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** Configuration, process handles, and one-use grants only. No messages or tool-result cache. */
export class ExternalMcpRegistry {
  private readonly leases = new Map<string, Lease>();
  private readonly sessions = new Map<string, string>();

  constructor(private readonly deps: Dependencies) {}

  private nativeFingerprint(lease: Lease, entry: NativeEntry | undefined): string | undefined {
    if (
      !entry ||
      entry.sessionId !== lease.request.sessionId ||
      !['guarded', 'workspace', 'full'].includes(String(entry.permissionMode)) ||
      typeof entry.sessionRoot !== 'string'
    ) return;
    const fingerprint = hash({
      sessionId: entry.sessionId,
      lifecycleRevision: entry.lifecycleRevision ?? null,
      sessionRoot: entry.sessionRoot,
      permissionMode: entry.permissionMode,
      sandboxMode: entry.sandboxMode ?? null,
      toolOverrides: entry.toolOverrides ?? null,
      execNode: entry.execNode ?? null,
      repositoryWorkspaceId: entry.repositoryWorkspaceId ?? null,
    });
    if (lease.nativeFingerprint !== undefined && fingerprint !== lease.nativeFingerprint) return;
    try {
      if (canonicalDirectory(entry.sessionRoot) === lease.request.cwd) return fingerprint;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return;
      throw new Error('External MCP workspace authority is unavailable.');
    }
  }

  private assertCurrent(lease: Lease): void {
    try {
      lease.assertOwner();
      if (
        lease.state === 'revoked' ||
        lease.abort.signal.aborted ||
        lease.ownerSignal?.aborted ||
        this.leases.get(lease.request.leaseId) !== lease
      )
        throw new Error('External MCP session changed.');
    } catch {
      this.retire(lease);
      throw new Error('External MCP session changed.');
    }
  }

  private async checkNative(lease: Lease, signal = lease.abort.signal): Promise<string> {
    this.assertCurrent(lease);
    let entry: NativeEntry | undefined;
    try {
      entry = await awaitWhileCurrent(signal, () => this.deps.getEntry(lease.request.sessionKey));
    } catch {
      this.assertCurrent(lease);
      signal.throwIfAborted();
      // A failed read denies this operation without retiring a ready lease.
      throw new Error('External MCP session authority is unavailable.');
    }
    this.assertCurrent(lease);
    signal.throwIfAborted();
    const fingerprint = this.nativeFingerprint(lease, entry);
    if (fingerprint === undefined) {
      this.retire(lease);
      throw new Error('External MCP session changed.');
    }
    return fingerprint;
  }

  private retire(lease: Lease): void {
    if (lease.state === 'revoked' || this.leases.get(lease.request.leaseId) !== lease) return;
    // Closing revokes admission synchronously and then drains the owned processes.
    void this.close(lease.request).catch(() => {});
  }

  async open(
    value: unknown,
    signal?: AbortSignal,
    assertOwner = () => {},
    ownerSignal?: AbortSignal,
  ): Promise<ExternalMcpOpenResult> {
    const request = parseOpenRequest(value);
    assertOwner();
    if (signal?.aborted || ownerSignal?.aborted) throw new Error('External MCP preparation was cancelled.');
    const fingerprint = hash(request);
    const existing = this.leases.get(request.leaseId);
    if (existing) {
      if (!identityMatches(existing.request, request) || existing.fingerprint !== fingerprint)
        throw new Error('External MCP lease has conflicting ownership.');
      this.assertCurrent(existing);
      const joinSignal = AbortSignal.any([
        existing.abort.signal,
        AbortSignal.timeout(STARTUP_TIMEOUT_MS),
        ...(signal ? [signal] : []),
        ...(ownerSignal ? [ownerSignal] : []),
      ]);
      if (existing.state === 'ready') {
        await this.checkNative(existing, joinSignal);
      }
      const result = await awaitWhileCurrent(joinSignal, () => existing.preparation);
      this.assertCurrent(existing);
      assertOwner();
      joinSignal.throwIfAborted();
      return result;
    }
    if (this.sessions.has(request.sessionKey))
      throw new Error('External MCP session already has a lease.');
    const lease: Lease = {
      request,
      fingerprint,
      abort: new AbortController(),
      state: 'opening',
      connections: new Map(),
      catalog: [],
      approvals: new Map(),
      preparation: undefined as unknown as Promise<ExternalMcpOpenResult>,
      assertOwner,
      ownerSignal,
    };
    this.leases.set(request.leaseId, lease);
    this.sessions.set(request.sessionKey, request.leaseId);
    const startupSignal = AbortSignal.any([
      lease.abort.signal,
      AbortSignal.timeout(STARTUP_TIMEOUT_MS),
      ...(signal ? [signal] : []),
      ...(ownerSignal ? [ownerSignal] : []),
    ]);
    lease.preparation = (async () => {
      try {
        lease.nativeFingerprint = await this.checkNative(lease, startupSignal);
        const { AjvJsonSchemaValidator } = await awaitWhileCurrent(startupSignal,
          () => import('@modelcontextprotocol/client/validators/ajv'));
        let connect: Awaited<ReturnType<Dependencies['loadConnect']>> | undefined;
        for (const server of request.servers) {
          connect ??= await awaitWhileCurrent(startupSignal, () => this.deps.loadConnect());
          await this.checkNative(lease, startupSignal);
          this.assertCurrent(lease);
          startupSignal.throwIfAborted();
          const connection = await connect(server, request.cwd, startupSignal);
          lease.connections.set(server.name, connection);
          for (const tool of connection.tools) {
            if (lease.catalog.length >= MAX_TOOLS)
              throw new Error('External MCP catalog has too many tools.');
            lease.catalog.push({
              ...tool,
              server: server.name,
              // Independent tool schemas may reuse $id. Keep their registries
              // separate so one server's schema cannot validate another's input.
              validate: new AjvJsonSchemaValidator().getValidator(tool.inputSchema as never),
            });
          }
          if (Buffer.byteLength(JSON.stringify(this.catalog(lease))) > MAX_CATALOG_BYTES)
            throw new Error('External MCP catalog is too large.');
        }
        await this.checkNative(lease, startupSignal);
        this.assertCurrent(lease);
        startupSignal.throwIfAborted();
        lease.state = 'ready';
        const disconnected = () => {
          void this.close(request).catch(() => {});
        };
        ownerSignal?.addEventListener('abort', disconnected, { once: true });
        lease.removeOwnerListener = () => ownerSignal?.removeEventListener('abort', disconnected);
        // Access can be revoked without closing the socket. Poll only these
        // bounded authority/identity facts; never renew a lease or read history.
        // Leave the worker's own deadline intact so idle reads cannot overlap.
        let checking = false;
        lease.ownerCheck = setInterval(() => {
          if (checking) {
            try { this.assertCurrent(lease); } catch { /* Already retired. */ }
            return;
          }
          checking = true;
          void this.checkNative(lease).catch(() => {}).finally(() => { checking = false; });
        }, 1000);
        lease.ownerCheck.unref?.();
        return {
          ok: true,
          leaseId: request.leaseId,
          serverCount: request.servers.length,
          toolCount: lease.catalog.length,
        } as const;
      } catch {
        this.revoke(lease);
        await this.dispose(lease);
        throw new Error('External MCP servers could not be prepared.');
      }
    })();
    return lease.preparation;
  }

  private catalog(lease: Lease) {
    return lease.catalog.map(({ server, name, description, inputSchema }) => ({
      server,
      name,
      ...(description ? { description } : {}),
      inputSchema,
    }));
  }

  private forContext(context: ToolContext): Lease {
    const id = context.sessionKey && this.sessions.get(context.sessionKey);
    const lease = id ? this.leases.get(id) : undefined;
    if (
      !lease ||
      lease.state !== 'ready' ||
      lease.request.sessionId !== context.sessionId
    )
      throw new Error('External MCP tools are unavailable for this session.');
    this.assertContextCurrent(lease, context);
    return lease;
  }

  private assertContextCurrent(lease: Lease, context: ToolContext): void {
    if (context.abortSignal?.aborted) throw new Error('External MCP tools are unavailable for this session.');
    context.assertInvocationCurrent?.();
    this.assertCurrent(lease);
  }

  hasTools(context: ToolContext): boolean {
    try {
      return this.forContext(context).catalog.length > 0;
    } catch {
      return false;
    }
  }

  parameters(): RecordValue {
    // The guarded catalog returns exact names and original schemas with local references.
    return {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'call'] },
        server: { type: 'string' },
        tool: { type: 'string' },
        arguments: { type: 'object', additionalProperties: true },
      },
      required: ['action'],
      additionalProperties: false,
    };
  }

  private call(lease: Lease, value: unknown) {
    if (
      !record(value) ||
      value.action !== 'call' ||
      typeof value.server !== 'string' ||
      typeof value.tool !== 'string' ||
      !record(value.arguments) ||
      Object.keys(value).some(key => !['action', 'server', 'tool', 'arguments'].includes(key)) ||
      Buffer.byteLength(stableJson(value)) > MAX_ARGUMENT_BYTES
    )
      throw new Error('Invalid external MCP call.');
    const tool = lease.catalog.find(
      tool => tool.server === value.server && tool.name === value.tool,
    );
    if (!tool || !tool.validate(value.arguments).valid)
      throw new Error('External MCP arguments do not match the selected tool.');
    return {
      server: value.server,
      tool: value.tool,
      args: value.arguments,
      inputHash: hash(value),
    };
  }

  async approval(context: ToolContext, value: unknown) {
    const lease = this.forContext(context);
    if (record(value) && value.action === 'list') return;
    const call = this.call(lease, value);
    const id = context.toolCallId;
    if (!id || !context.runId) throw new Error('Missing native external MCP call identity.');
    // Untrusted server annotations never grant read-only or auto-approval status.
    for (const [key, entry] of lease.approvals)
      if (entry.expiresAt <= Date.now() || !entry.isCurrent()) lease.approvals.delete(key);
    if (lease.approvals.size >= 64 && !lease.approvals.has(id))
      throw new Error('Too many pending external MCP approvals.');
    // Object identity is the generation token. Reusing a tool-call ID for a
    // new native policy evaluation retires both the old grant and its callback.
    const admission = {
      runId: context.runId,
      inputHash: call.inputHash,
      expiresAt: Date.now() + STARTUP_TIMEOUT_MS,
      approved: false,
      consumed: false,
      isCurrent: () => context.abortSignal?.aborted !== true,
    };
    lease.approvals.set(id, admission);
    const signal = AbortSignal.any([lease.abort.signal, ...(context.abortSignal ? [context.abortSignal] : [])]);
    try {
      await this.checkNative(lease, withNativeReadDeadline(signal));
      this.assertContextCurrent(lease, context);
      if (lease.approvals.get(id) !== admission) throw new Error('External MCP approval was replaced.');
    } catch (error) {
      if (lease.approvals.get(id) === admission) lease.approvals.delete(id);
      throw error;
    }
    admission.expiresAt = Date.now() + APPROVAL_TIMEOUT_MS;
    let resolved = false;
    return {
      title: 'Allow external MCP tool?',
      description: `Run ${call.server}/${call.tool} from the connected external client.`,
      severity: 'warning' as const,
      allowedDecisions: ['allow-once', 'deny'] as Array<'allow-once' | 'deny'>,
      timeoutMs: APPROVAL_TIMEOUT_MS,
      onResolution: (decision: string) => {
        if (resolved) return;
        resolved = true;
        if (decision !== 'allow-once' || context.abortSignal?.aborted) return;
        try {
          this.assertCurrent(lease);
          if (lease.approvals.get(id) !== admission || admission.consumed || admission.expiresAt <= Date.now()) return;
          admission.approved = true;
          admission.expiresAt = Date.now() + 30_000;
        } catch {
          /* A late approval cannot resurrect a revoked lease. */
        }
      },
    };
  }

  async execute(context: ToolContext, toolCallId: string, value: unknown, signal?: AbortSignal) {
    const lease = this.forContext(context);
    const callSignal = AbortSignal.any([
      lease.abort.signal,
      ...(signal ? [signal] : []),
      ...(context.abortSignal ? [context.abortSignal] : []),
    ]);
    if (record(value) && value.action === 'list') {
      if (Object.keys(value).length !== 1) throw new Error('Invalid external MCP catalog request.');
      await this.checkNative(lease, withNativeReadDeadline(callSignal));
      callSignal.throwIfAborted();
      this.assertContextCurrent(lease, context);
      const catalog = this.catalog(lease);
      return {
        content: [{ type: 'text' as const, text: JSON.stringify({ tools: catalog }) }],
        details: { tools: catalog },
      };
    }
    const call = this.call(lease, value);
    const grant = lease.approvals.get(toolCallId);
    const approvalRequired = () => new Error('External MCP call requires a current one-use approval.');
    if (!grant || grant.consumed) throw approvalRequired();
    // Claim once before the worker read. Keep the claim identity until dispatch so
    // a newer policy evaluation for the same tool-call ID can invalidate it.
    grant.consumed = true;
    let invocation: Promise<RecordValue>;
    try {
      if (
        !grant.approved || grant.expiresAt <= Date.now() || !grant.isCurrent() ||
        grant.inputHash !== call.inputHash || (context.runId && context.runId !== grant.runId)
      ) throw approvalRequired();
      const args = structuredClone(call.args);
      await this.checkNative(lease, withNativeReadDeadline(callSignal));
      callSignal.throwIfAborted();
      this.assertContextCurrent(lease, context);
      if (
        lease.approvals.get(toolCallId) !== grant || grant.expiresAt <= Date.now() || !grant.isCurrent()
      ) throw approvalRequired();
      invocation = lease.connections.get(call.server)!.invoke(call.tool, args, callSignal);
    } finally {
      if (lease.approvals.get(toolCallId) === grant) lease.approvals.delete(toolCallId);
    }
    const result = await invocation;
    await this.checkNative(lease, withNativeReadDeadline(callSignal));
    callSignal.throwIfAborted();
    this.assertContextCurrent(lease, context);
    // Preserve the original MCP result in details, including structured content,
    // resource links, and errors. Non-text blocks also remain visible as JSON.
    if (Buffer.byteLength(JSON.stringify(result)) > MAX_RESULT_BYTES)
      throw new Error('External MCP result is too large.');
    const content =
      Array.isArray(result.content) &&
      result.content.every(
        item => record(item) && item.type === 'text' && typeof item.text === 'string',
      )
        ? result.content
        : [{ type: 'text', text: JSON.stringify(result) }];
    return { content, details: result, isError: result.isError === true };
  }

  async close(value: unknown): Promise<void> {
    const request = parseCloseRequest(value);
    const lease = this.leases.get(request.leaseId);
    if (!lease) return;
    if (!identityMatches(lease.request, request))
      throw new Error('External MCP lease has conflicting ownership.');
    this.revoke(lease);
    await lease.preparation.catch(() => {});
    await this.dispose(lease);
  }

  async closeSession(sessionKey?: string): Promise<void> {
    const leases = [...this.leases.values()].filter(
      lease => !sessionKey || lease.request.sessionKey === sessionKey,
    );
    const results = await Promise.allSettled(leases.map(lease => this.close(lease.request)));
    if (results.some(result => result.status === 'rejected'))
      throw new Error('External MCP process cleanup could not be confirmed.');
  }

  private async dispose(lease: Lease): Promise<void> {
    const results = await Promise.allSettled(
      [...lease.connections].map(async ([name, connection]) => {
        await connection.close();
        lease.connections.delete(name);
      }),
    );
    if (results.some(result => result.status === 'rejected'))
      throw new Error('External MCP process cleanup could not be confirmed.');
    if (this.leases.get(lease.request.leaseId) === lease) {
      this.leases.delete(lease.request.leaseId);
      if (this.sessions.get(lease.request.sessionKey) === lease.request.leaseId)
        this.sessions.delete(lease.request.sessionKey);
    }
  }

  private revoke(lease: Lease): void {
    lease.state = 'revoked';
    lease.approvals.clear();
    lease.abort.abort();
    if (lease.ownerCheck) clearInterval(lease.ownerCheck);
    lease.ownerCheck = undefined;
    lease.removeOwnerListener?.();
    lease.removeOwnerListener = undefined;
  }
}
