import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { registerCustody } from '../../custody/service';
import { CUSTODY_RPC as RPC, INERT_CUSTODY_HARNESS } from '../../sdk/custody';
import { CUSTODY_PROVIDER_KEY, custodyResourceId } from '../../sdk/custody-client';

const sdk = vi.hoisted(() => ({ append: vi.fn(), patch: vi.fn(), read: vi.fn(), dispatch: vi.fn() }));
vi.mock('openclaw/plugin-sdk/session-transcript-runtime', () => ({ appendSessionTranscriptMessageByIdentity: sdk.append, readSessionTranscriptRawDelta: sdk.read }));
vi.mock('openclaw/plugin-sdk/session-binding-runtime', () => ({
  captureSessionEntryCurrentCheckAsync: async ({ isActive }) => ({ source: isActive, release() {} }),
}));
vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({ prepareSessionEntryPatch: sdk.patch }));
vi.mock('openclaw/plugin-sdk/gateway-method-runtime', () => ({ dispatchGatewayMethod: sdk.dispatch }));
const roots: string[] = [];
const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const root of roots.splice(0)) {
    expect(path.dirname(root)).toBe(os.tmpdir());
    expect(path.basename(root)).toMatch(/^custody-test-/u);
    rmSync(root, { recursive: true, force: true });
  }
});
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const barrier = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };
function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'custody-test-')); roots.push(root);
  const lifecycle = new AbortController();
  const methods = new Map<string, (request: any) => Promise<void>>();
  const entries = new Map<string, any>();
  const rows = new Map<string, any[]>();
  const scope = randomUUID(); let active = true; let sequence = 0;
  let before: ReturnType<typeof barrier> | undefined; let after: ReturnType<typeof barrier> | undefined; let creating: ReturnType<typeof barrier> | undefined;
  let event: (value: any) => void = () => undefined;
  let service!: { start(context: unknown): void; stop(): void };
  const owner = { pluginId: 'example', registrationId: randomUUID(), isCurrent: () => active,
    assertCurrent: () => { if (!active) throw new Error('Retired writer'); }, onRetire: () => () => undefined };
  sdk.append.mockReset().mockImplementation(async params => {
    await before?.promise;
    const events = rows.get(params.sessionKey) ?? [];
    const previous = events.find(row => row.message.idempotencyKey === params.message.idempotencyKey);
    if (previous) return { appended: false, messageId: previous.id, message: previous.message };
    await params.preparation.prepareMessage(params.message);
    params.preparation.source();
    const id = 'entry-' + ++sequence;
    events.push({ type: 'message', id, message: structuredClone(params.message) }); rows.set(params.sessionKey, events);
    await after?.promise; return { appended: true, messageId: id, message: params.message };
  });
  sdk.read.mockReset().mockImplementation(async params => ({ kind: 'page', events: (rows.get(params.sessionKey) ?? []).map((value, seq) => ({ event: value, seq })), cursor: 'end', hasMore: false, serializedBytes: 1 }));
  sdk.dispatch.mockReset().mockResolvedValue({ ok: true, payload: { status: 'aborted' } });
  sdk.patch.mockReset().mockImplementation(async params => {
    const current = entries.get(params.sessionKey);
    const patch = await params.prepare(current);
    params.authority.assertCurrent();
    Object.assign(current, patch);
    current.lifecycleRevision += '-unlock';
    return { ...current };
  });
  const createSessionEntry = vi.fn(async (params: any) => {
    await creating?.promise;
    entries.set(params.key, { ...params.initialEntry, sessionId: 'native-' + ++sequence, lifecycleRevision: 'revision-' + sequence, sessionRoot: params.sessionRoot, permissionMode: params.permissionMode });
  });
  const readNative = vi.fn(async ({ sessionKey }: { sessionKey: string }) => entries.get(sessionKey));
  const harness = vi.fn(); const hooks = new Map<string, any>();
  registerCustody({
    id: 'runtime-services', lifecycle: { signal: lifecycle.signal, runInBackgroundContext: (run: () => unknown) => run() },
    logger: { error: vi.fn() }, runtime: { config: { current: () => ({}) }, events: { onAgentEvent: (listener: typeof event) => { event = listener; return () => { event = () => undefined; }; } },
      agent: { session: {
        getSessionEntryAsync: readNative,
        createSessionEntry,
      } },
    }, registerAgentHarness: harness, on: (name: string, listener: any) => hooks.set(name, listener),
    registerService: (value: typeof service) => { service = value; }, registerGatewayMethod: (name: string, callback: any) => methods.set(name, callback),
  } as never, { scope, resolve: token => token === 'writer' && active ? owner : undefined, dispose() {} });
  service.start({ stateDir: root }); stops.push(() => { service.stop(); lifecycle.abort(); });
  const call = (method: string, params: any, options: { authority?: boolean; signal?: AbortSignal; noAuthority?: boolean } = {}) => new Promise<any>((resolve, reject) => {
    void methods.get(method)!({ params, signal: options.signal, client: { connect: { client: { mode: 'backend' } } },
      hasCurrentClientAuthority: options.noAuthority ? undefined : () => options.authority !== false,
      respond: (ok: boolean, value: unknown, error: any) => ok ? resolve(value) : reject(new Error(error.message)) });
  });
  const resourceId = custodyResourceId('example', 'scope');
  const writer = { ownerToken: 'writer', providerScope: scope };
  const prepare = (epoch = 1) => call(RPC.prepare, { ...writer, scopeId: 'scope', epoch, agentId: 'main', cwd: path.resolve('.') }, { noAuthority: true });
  const append = (identity: any, payload = 'PRIVATE_OPAQUE_BODY', operationId = 'input') => call(RPC.append, { ...writer, identity, payload, operationId, sha256: sha(payload) }, { noAuthority: true });
  const locator = (identity: any, payload = 'PRIVATE_OPAQUE_BODY', operationId = 'input') => ({ identity, resourceId, epoch: identity.epoch, operationId, sha256: sha(payload) });
  const port = () => (Reflect.get(globalThis, Symbol.for(CUSTODY_PROVIDER_KEY)) as Map<string, any>).get(scope);
  return { root, scope, resourceId, writer, prepare, createSessionEntry, append, locator, call, entries, rows, readNative, service, harness, hooks, owner, port, emit: (value: any) => event(value),
    retire: () => { active = false; }, before: (value: ReturnType<typeof barrier>) => { before = value; }, after: (value: ReturnType<typeof barrier>) => { after = value; }, creating: (value: ReturnType<typeof barrier>) => { creating = value; } };
}

test('stores opaque body only in native inert storage and checks exact readback without a second append', async () => {
  const f = fixture(); const identity = await f.prepare();
  f.readNative.mockClear();
  expect(await f.prepare()).toEqual(identity);
  expect(f.readNative).toHaveBeenCalledOnce();
  const receipt = await f.append(identity);
  expect(receipt.state).toBe('saved');
  f.readNative.mockClear();
  const saved = await f.call(RPC.read, { ...f.writer, ...f.locator(identity) }, { noAuthority: true });
  expect(saved.payload).toBe('PRIVATE_OPAQUE_BODY');
  expect(f.readNative).toHaveBeenCalledTimes(2);
  const harness = f.harness.mock.calls[0][0];
  expect(harness.id).toBe(INERT_CUSTODY_HARNESS);
  expect(harness.supports({})).toEqual({ supported: false, reason: 'Inert storage cannot execute.' });
  await expect(harness.runAttempt({})).rejects.toThrow('Inert storage cannot execute.');
  expect(f.entries.get(identity.sessionKey)).toMatchObject({
    agentHarnessId: INERT_CUSTODY_HARNESS, modelSelectionLocked: true, permissionMode: 'read-only',
  });
  expect(f.hooks.has('before_agent_run')).toBe(false);
  const contents = (directory: string): string => readdirSync(directory, { withFileTypes: true }).map(entry => entry.isDirectory() ? contents(path.join(directory, entry.name)) : readFileSync(path.join(directory, entry.name), 'utf8')).join('');
  expect(contents(f.root)).not.toContain('PRIVATE_OPAQUE_BODY');
  expect(await f.append(identity)).toEqual(receipt); expect(sdk.append).toHaveBeenCalledOnce();
  expect(await f.call(RPC.inspect, { ...f.writer, ...f.locator(identity) }, { noAuthority: true })).toMatchObject({ state: 'saved' });
  await expect(f.call(RPC.inspect, f.locator(identity), { noAuthority: true })).rejects.toThrow();
});

test('a receiving duplicate and lost acknowledgement remain unknown and reconcile only from exact native evidence', async () => {
  const f = fixture(); const identity = await f.prepare(); const wait = barrier(); f.after(wait);
  const first = f.append(identity); await vi.waitFor(() => expect(f.rows.get(identity.sessionKey)).toHaveLength(1));
  expect(await f.append(identity)).toMatchObject({ state: 'unknown' });
  f.retire(); wait.release(); await expect(first).rejects.toThrow('unavailable');
  expect(await f.call(RPC.inspect, f.locator(identity))).toMatchObject({ state: 'saved' });
  expect(sdk.append).toHaveBeenCalledOnce();
});

test('cancellation wins the native commit fence and a late ACK never revives a cancelled receipt', async () => {
  const f = fixture(); const identity = await f.prepare(); const wait = barrier(); f.before(wait);
  const pending = f.append(identity); await vi.waitFor(() => expect(sdk.append).toHaveBeenCalledOnce());
  await f.call(RPC.cancel, { resourceId: f.resourceId, epoch: 1, operationIds: ['input'] }); wait.release();
  expect(await pending).toMatchObject({ state: 'cancelled' }); expect(f.rows.size).toBe(0);
});

test('epoch advance is monotonic and replay does not cancel later work in the new epoch', async () => {
  const f = fixture(); const first = await f.prepare(); await f.append(first);
  await f.call(RPC.cancel, { resourceId: f.resourceId, epoch: 2 });
  const second = await f.prepare(2); await f.append(second);
  await f.call(RPC.cancel, { resourceId: f.resourceId, epoch: 2 });
  expect(await f.call(RPC.inspect, f.locator(first))).toMatchObject({ state: 'cancelled' });
  expect(await f.call(RPC.inspect, f.locator(second))).toMatchObject({ state: 'saved' });
  await expect(f.prepare(1)).rejects.toThrow();
});

test('borrowed and replacement native identities cannot be read or unlocked', async () => {
  const f = fixture(); const identity = await f.prepare(); await f.append(identity);
  await expect(f.call(RPC.read, { ...f.writer, ...f.locator({ ...identity, sessionKey: 'agent:main:source' }) })).rejects.toThrow();
  f.entries.get(identity.sessionKey).sessionId = 'replacement';
  await expect(f.call(RPC.inspect, f.locator(identity))).rejects.toThrow();
  await expect(f.call(RPC.unlock, { identity })).rejects.toThrow();
});

test('close waits for late native preparation and only unlocks its exact archived incarnation', async () => {
  const f = fixture(); const wait = barrier(); f.creating(wait);
  const pending = f.prepare(); await vi.waitFor(() => expect(f.createSessionEntry).toHaveBeenCalledOnce());
  const closing = f.call(RPC.close, { resourceId: f.resourceId }); wait.release();
  await expect(pending).rejects.toThrow(); const closed = await closing;
  expect(closed.identities).toHaveLength(1); const value = closed.identities[0];
  await expect(f.call(RPC.unlock, { identity: value })).rejects.toThrow();
  f.entries.get(value.sessionKey).archivedAt = 1;
  const unlocked = await f.call(RPC.unlock, { identity: value }); expect(unlocked.identity.lifecycleRevision).toContain('unlock');
  f.readNative.mockClear();
  await expect(f.call(RPC.unlock, unlocked)).resolves.toEqual(unlocked);
  expect(f.readNative).toHaveBeenCalledOnce();
  expect(sdk.patch).toHaveBeenCalledOnce();
  await expect(f.prepare(2)).rejects.toThrow();
});

test('request retirement fences an in-flight native append independently of owner liveness', async () => {
  const f = fixture(); const identity = await f.prepare(); const wait = barrier(); f.before(wait); const caller = new AbortController();
  const pending = f.call(RPC.append, { ...f.writer, identity, payload: 'opaque', operationId: 'input', sha256: sha('opaque') }, { signal: caller.signal, noAuthority: true });
  await vi.waitFor(() => expect(sdk.append).toHaveBeenCalledOnce()); caller.abort(); wait.release();
  await expect(pending).rejects.toThrow(); expect(f.rows.size).toBe(0);
});

test('execution facts require exact whole-run terminal, current incarnation and separate cleanup', async () => {
  const f = fixture(); const operationId = sha('operation'); const subject = { agentId: 'main', sessionKey: 'agent:main:source', sessionId: 'source-native', lifecycleRevision: 'r1', runId: 'run' };
  f.entries.set(subject.sessionKey, { sessionId: subject.sessionId, lifecycleRevision: subject.lifecycleRevision });
  const write = (cleanupComplete: boolean, subjects = [subject]) => f.port().writeExecutionReceipt('writer', { operationId, inputSha256: sha('input'), subjects, cleanupComplete });
  await write(false);
  f.emit({ seq: -1, stream: 'lifecycle', runId: 'run', sessionKey: subject.sessionKey, sessionId: subject.sessionId, data: { phase: 'end', executionSettled: true } });
  expect((await f.call(RPC.receiptInspect, { ownerId: 'example', operationId })).receipt.settledRunIds).toEqual([]);
  f.readNative.mockClear();
  const terminal = { seq: 1, stream: 'lifecycle', ...subject, data: { phase: 'end', executionSettled: true } };
  f.emit(terminal);
  f.emit(terminal);
  expect((await f.call(RPC.receiptInspect, { ownerId: 'example', operationId })).receipt.state).toBe('open');
  expect(f.readNative).toHaveBeenCalledOnce();
  await write(true); expect((await f.call(RPC.receiptInspect, { ownerId: 'example', operationId })).receipt).toMatchObject({ state: 'settled', subjects: [{ outcome: 'completed' }] });
  await expect(write(true, [subject, { ...subject, runId: 'other' }])).rejects.toThrow('cannot be extended');
});

test('reconciles exact terminal events while a receipt is being validated or waiting behind another write', async () => {
  const f = fixture();
  const operationId = sha('enrollment-ordering');
  const first = { agentId: 'main', sessionKey: 'agent:main:first', sessionId: 'first', lifecycleRevision: 'r1', runId: 'first-run' };
  const second = { agentId: 'main', sessionKey: 'agent:main:second', sessionId: 'second', lifecycleRevision: 'r2', runId: 'second-run' };
  f.entries.set(first.sessionKey, first);
  f.entries.set(second.sessionKey, second);
  const validationStarted = Promise.withResolvers<void>();
  const resumeValidation = Promise.withResolvers<void>();
  f.readNative.mockImplementationOnce(async () => {
    validationStarted.resolve();
    await resumeValidation.promise;
    return first;
  });
  const write = (subjects: typeof first[], cleanupComplete: boolean) => f.port().writeExecutionReceipt('writer', {
    operationId, inputSha256: sha('enrollment-input'), subjects, cleanupComplete,
  });
  const writing = write([first], false);
  await validationStarted.promise;
  const queued = write([first, second], true);
  const emit = (subject: typeof first, phase: 'end' | 'error', executionSettled = true) => {
    f.emit({ ...subject, seq: 1, stream: 'lifecycle', data: { phase, executionSettled } });
  };
  emit({ ...second, sessionId: 'other-incarnation' }, 'end');
  emit(second, 'end', false);
  emit(second, 'error');
  emit(first, 'end');
  const inspecting = f.call(RPC.receiptInspect, { ownerId: 'example', operationId });
  resumeValidation.resolve();
  await Promise.all([writing, queued]);
  expect((await inspecting).receipt)
    .toMatchObject({
      state: 'settled',
      settledRunIds: [first.runId, second.runId],
      subjects: [{ ...first, outcome: 'completed' }, { ...second, outcome: 'failed' }],
    });
});

test('a rejected receipt writer leaves the next valid submission eligible', async () => {
  const f = fixture();
  const operationId = sha('queued-after-refusal');
  const subject = { agentId: 'main', sessionKey: 'agent:main:source', sessionId: 'native', lifecycleRevision: 'r1', runId: 'run' };
  f.entries.set(subject.sessionKey, subject);
  const check = barrier();
  f.readNative.mockImplementationOnce(async () => { await check.promise; return subject; });
  const write = (subjects: typeof subject[]) => f.port().writeExecutionReceipt('writer', {
    operationId, inputSha256: sha('input'), subjects, cleanupComplete: false,
  });
  const refused = expect(write([{ ...subject, lifecycleRevision: 'stale' }])).rejects.toThrow('incarnation changed');
  const others = [subject, { ...subject, runId: 'next' }];
  const queued = write(others);
  check.release();
  await refused;
  await queued;
  const result = await f.call(RPC.receiptInspect, { ownerId: 'example', operationId });
  expect(result.receipt.subjects).toEqual(others);
  expect(f.readNative).toHaveBeenCalledTimes(2);
});

test('maintenance cancellation uses enrolled exact native runs under the original operator and never fabricates settlement', async () => {
  const f = fixture(); const operationId = sha('cancel'); const subject = { agentId: 'main', sessionKey: 'agent:main:source', sessionId: 'native', lifecycleRevision: 'r1', runId: 'exact-run' };
  f.entries.set(subject.sessionKey, { sessionId: 'native', lifecycleRevision: 'r1' });
  await f.port().writeExecutionReceipt('writer', { operationId, inputSha256: sha('input'), subjects: [subject], cleanupComplete: false });
  f.retire(); const result = await f.call(RPC.receiptCancel, { ownerId: 'example', operationId });
  expect(sdk.dispatch).toHaveBeenCalledExactlyOnceWith('sessions.abort', { key: subject.sessionKey, runId: 'exact-run' });
  expect(result.receipt).toMatchObject({ state: 'unknown', cancelRequested: true, settledRunIds: [], cleanupComplete: false });
  f.entries.get(subject.sessionKey).lifecycleRevision = 'replacement'; sdk.dispatch.mockClear();
  await expect(f.call(RPC.receiptCancel, { ownerId: 'example', operationId })).rejects.toThrow(); expect(sdk.dispatch).not.toHaveBeenCalled();
});
