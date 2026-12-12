import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { buildSync } from 'esbuild';
import { afterEach, expect, it, vi } from 'vitest';

import {
  SESSION_POLICY_OWNER_CAPTURE_PRIORITY,
  SESSION_POLICY_OWNER_METHOD,
  SESSION_POLICY_OWNER_READY_TIMEOUT_MS,
  SESSION_POLICY_OWNER_READY_WAIT_CAPACITY,
} from '../sdk/session-policy-owner';
import { SessionPolicyReservationStore, SessionPolicyRunStore } from '../session-policy-owner/store';

const require = createRequire(import.meta.url);
const code = buildSync({
  entryPoints: [path.resolve(import.meta.dirname, '../session-policy-owner/index.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  external: ['openclaw/plugin-sdk/*'],
}).outputFiles[0].text;
const roots = new Set<string>();
const controllers = new Set<AbortController>();
afterEach(() => {
  controllers.forEach(controller => controller.abort());
  controllers.clear();
  vi.useRealTimers();
  for (const root of roots) {
    if (
      path.dirname(root) !== path.resolve(os.tmpdir()) ||
      !path.basename(root).startsWith('session-owner-test-')
    )
      throw new Error('Invalid cleanup target.');
    fs.rmSync(root, { recursive: true, force: true });
  }
  roots.clear();
});
const subject = {
  sessionKey: 'agent:example:chat:owned',
  sessionId: 'native-one',
  lifecycleRevision: 'revision-one',
};
const ctx = (runId = 'run-one') => ({ ...subject, runId });
// Public routing API outputs, independently checked against the locked SDK below.
const nativeKeyCases = [
  ['agent:example:chat:Owned', 'agent:example:chat:owned'],
  ['AGENT:EXAMPLE:chat:owned', 'agent:example:chat:owned'],
  ['agent:example:agent-team:group:RoomABC', 'agent:example:agent-team:group:roomabc'],
  ['agent:example:signal:group:AbC123=', 'agent:example:signal:group:AbC123='],
  ['AGENT:EXAMPLE:SIGNAL:GROUP:AbC123=:THREAD:UPPER', 'agent:example:signal:group:AbC123=:thread:upper'],
  ['agent:example:matrix:group:!RoomAbC:example.org:thread:$EvEntAbC',
    'agent:example:matrix:group:!RoomAbC:example.org:thread:$EvEntAbC'],
  ['AGENT:OUTER:AGENT:INNER:MATRIX:GROUP:!RoomAbC:EXAMPLE.ORG:THREAD:$EvEntAbC',
    'agent:outer:agent:inner:matrix:group:!RoomAbC:EXAMPLE.ORG:thread:$EvEntAbC'],
] as const;
const routingFixture = {
  parseAgentSessionKey(sessionKey: string) {
    const canonical = nativeKeyCases.find(([raw]) => raw === sessionKey)?.[1] ?? sessionKey;
    const parsed = /^agent:([^:]+):(.+)$/u.exec(canonical);
    return parsed ? { agentId: parsed[1], rest: parsed[2] } : null;
  },
};

function fixture(
  existingRoot?: string,
  realm = vm.createContext({ structuredClone, setTimeout, clearTimeout }),
) {
  const directory = existingRoot ?? fs.mkdtempSync(path.join(os.tmpdir(), 'session-owner-test-'));
  roots.add(directory);
  const controller = new AbortController();
  controllers.add(controller);
  const scope = 'provider-' + Math.random();
  let ownerSequence = 0;
  let readFailure: NodeJS.ErrnoException | undefined;
  let writeFailure = false;
  let runWriteFailure = false;
  let reservationWriteFailure = false;
  let nativePresent = true;
  let observeRunPublication: ((phase: string) => void) | undefined;
  let observeReservationPublication: ((phase: string) => void) | undefined;
  const descriptors = new Map<number, string>();
  const owners = new Map<string, any>();
  const native: Record<string, unknown> = {
    sessionId: subject.sessionId,
    lifecycleRevision: subject.lifecycleRevision,
  };
  const readNative = vi.fn(async () => nativePresent ? { ...native } : undefined);
  const methods = new Map<string, any>();
  const hooks = new Map<string, any>();
  const hookOptions = new Map<string, any>();
  let policy!: (event: unknown, context: unknown) => any;
  let onEvent!: (event: unknown) => void;
  let onDispose!: () => void;
  const output = { exports: {} as Record<string, any> };
  const loadRegistration = vm.compileFunction(code, ['module', 'exports', 'require'], {
    parsingContext: realm,
  });
  loadRegistration(output, output.exports, (name: string) =>
      name === 'openclaw/plugin-sdk/session-store-runtime'
        ? { getSessionEntryAsync: readNative }
        : name === 'openclaw/plugin-sdk/routing'
          ? routingFixture
        : name === 'node:fs'
          ? {
              ...fs,
              readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
                if (readFailure) throw readFailure;
                return fs.readFileSync(...args);
              },
              renameSync: (...args: Parameters<typeof fs.renameSync>) => {
                if (writeFailure) throw new Error('Synthetic write failure.');
                return fs.renameSync(...args);
              },
              openSync: (...args: Parameters<typeof fs.openSync>) => {
                if (runWriteFailure && String(args[0]).includes('session-policy-owner-runs'))
                  throw Object.assign(new Error('Synthetic run write failure.'), {
                    code: 'EACCES',
                  });
                const descriptor = fs.openSync(...args);
                descriptors.set(descriptor, String(args[0]));
                return descriptor;
              },
              fsyncSync: (descriptor: number) => {
                const isRun = descriptors.get(descriptor)?.includes('session-policy-owner-runs');
                const isReservation = descriptors.get(descriptor)?.includes('session-policy-owner-reservations');
                if (isRun) observeRunPublication?.('before-fsync');
                if (isReservation) observeReservationPublication?.('before-fsync');
                fs.fsyncSync(descriptor);
                if (isRun) observeRunPublication?.('after-fsync');
                if (isReservation) observeReservationPublication?.('after-fsync');
              },
              linkSync: (...args: Parameters<typeof fs.linkSync>) => {
                if (reservationWriteFailure && String(args[1]).includes('session-policy-owner-reservations'))
                  throw new Error('Synthetic reservation write failure.');
                const isReservation = String(args[1]).includes('session-policy-owner-reservations');
                if (isReservation) observeReservationPublication?.('before-link');
                observeRunPublication?.('before-link');
                fs.linkSync(...args);
                observeRunPublication?.('after-link');
                if (isReservation) observeReservationPublication?.('after-link');
              },
            }
          : require(name),
  );
  const service = output.exports.registerSessionPolicyOwner(
    {
      lifecycle: {
        signal: controller.signal,
        onDispose: (callback: typeof onDispose) => {
          onDispose = callback;
          return () => undefined;
        },
      },
      runtime: {
        state: { resolveStateDir: () => directory },
        events: {
          onAgentEvent: (callback: typeof onEvent) => {
            onEvent = callback;
            return () => undefined;
          },
        },
      },
      registerGatewayMethod: (name: string, handler: unknown) => methods.set(name, handler),
      registerTrustedToolPolicy: (value: { evaluate: typeof policy }) => {
        policy = value.evaluate;
      },
      on: (name: string, handler: unknown, options: unknown) => {
        hooks.set(name, handler);
        hookOptions.set(name, options);
      },
    },
    {
      scope,
      resolve: (token: string) => (owners.get(token)?.isCurrent() ? owners.get(token) : undefined),
    },
  );
  const newOwner = (pluginId = 'example-owner', registrationId?: string) => {
    const listeners: Array<() => void> = [];
    let active = true;
    const token = `token-${++ownerSequence}`;
    const owner = {
      pluginId,
      registrationId: registrationId ?? `registration-${ownerSequence}`,
      isCurrent: () => active,
      assertCurrent() {
        if (!active) throw new Error('Retired owner.');
      },
      onRetire(callback: () => void) {
        listeners.push(callback);
      },
    };
    owners.set(token, owner);
    return {
      owner,
      token,
      retire: () => {
        active = false;
        listeners.forEach(callback => callback());
      },
    };
  };
  const initial = newOwner();
  const call = async (
    operation: string,
    params: Record<string, unknown> = {},
    options: {
      authority?: boolean;
      backend?: boolean;
      noAuthority?: boolean;
      signal?: AbortSignal;
    } = {},
  ) => {
    let result: any;
    await methods.get(SESSION_POLICY_OWNER_METHOD)!({
      params: { ...(operation === 'reserve' ? { sessionKey: subject.sessionKey } : subject),
        operation, providerScope: scope, ownerToken: initial.token, ...params },
      signal: options.signal,
      client: { connect: { client: { mode: options.backend === false ? 'ui' : 'backend' } } },
      hasCurrentClientAuthority: options.noAuthority
        ? undefined
        : () => options.authority !== false,
      respond: (ok: boolean, payload: unknown, error: unknown) => {
        result = { ok, payload, error };
      },
    });
    return result;
  };
  return {
    directory,
    realm,
    native,
    readNative,
    setNativePresent: (value: boolean) => { nativePresent = value; },
    service,
    initial,
    newOwner,
    call,
    stop: () => controller.abort(),
    dispose: () => onDispose(),
    scope,
    hooks,
    hookOptions,
    capture: (run = 'run-one', extra = {}) =>
      hooks.get('before_prompt_build')({}, { ...ctx(run), ...extra }),
    policy: (run = 'run-one', extra = {}) => policy({}, { ...ctx(run), ...extra }),
    event: (run = 'run-one', data = { phase: 'end', executionSettled: true }) =>
      onEvent({ ...ctx(run), stream: 'lifecycle', data }),
    failRead: (code: string) => {
      readFailure = Object.assign(new Error('Synthetic read failure.'), { code });
    },
    failWrite: () => {
      writeFailure = true;
    },
    setRunWriteFailure: (value: boolean) => { runWriteFailure = value; },
    failReservationWrite: () => { reservationWriteFailure = true; },
    observeRunPublication: (callback: (phase: string) => void) => {
      observeRunPublication = callback;
    },
    observeReservationPublication: (callback: (phase: string) => void) => {
      observeReservationPublication = callback;
    },
    runFile: (runId: string, retired = false) =>
      path.join(
        directory,
        'runtime-services/session-policy-owner-runs',
        createHash('sha256')
          .update(JSON.stringify([subject.sessionKey, subject.sessionId, runId]))
          .digest('hex') + (retired ? '.retired.json' : '.json'),
      ),
    receiptFile: () =>
      path.join(
        directory,
        'runtime-services/session-policy-owners',
        fs
          .readdirSync(path.join(directory, 'runtime-services/session-policy-owners'))
          .find(name => name.endsWith('.json'))!,
      ),
    reservationFile: () => path.join(directory, 'runtime-services/session-policy-owner-reservations',
      createHash('sha256').update(subject.sessionKey).digest('hex') + '.json'),
  };
}

it('leaves unenrolled native sessions untouched without allocating storage', async () => {
  const f = fixture();
  expect((await f.call('inspect')).payload).toEqual({ state: 'unmanaged', generation: 0 });
  await f.capture();
  expect(await f.policy()).toBeUndefined();
  expect(fs.readdirSync(f.directory)).toEqual([]);
});

it('does not publish a new capture after its prompt hook expires during the native read', async () => {
  const f = fixture();
  await f.call('enroll', { expectedGeneration: 0 });
  const nativeRead = Promise.withResolvers<typeof f.native>();
  f.readNative.mockReturnValueOnce(nativeRead.promise);
  let active = true;
  const capturing = f.capture('expired-hook', {
    hookInvocation: { assertActive: () => { if (!active) throw new Error('Hook expired.'); } },
  });
  active = false;
  nativeRead.resolve({ ...f.native });
  await expect(capturing).rejects.toThrow('Hook expired.');
  expect(fs.existsSync(f.runFile('expired-hook'))).toBe(false);
  expect(await f.policy('expired-hook')).toMatchObject({ allow: false });
});

it('retires a captured tool run when its native revision changes', async () => {
  const f = fixture();
  await f.call('enroll', { expectedGeneration: 0 });
  await f.capture('changed-revision');
  f.native.lifecycleRevision = 'replacement';
  expect(await f.policy('changed-revision')).toMatchObject({ allow: false });
  f.native.lifecycleRevision = subject.lifecycleRevision;
  expect(await f.policy('changed-revision')).toMatchObject({ allow: false });
});

it.each(['agent:example:chat:Owned', 'AGENT:EXAMPLE:chat:owned', 'agent:example:agent-team:group:RoomABC', 'main'])(
  'rejects noncanonical reservation target %s without native reads or persistent side effects', async sessionKey => {
    const f = fixture(); f.setNativePresent(false);
    expect((await f.call('reserve', { sessionKey })).ok).toBe(false);
    expect(f.readNative).not.toHaveBeenCalled();
    expect(fs.readdirSync(f.directory)).toEqual([]);
  },
);

it('finds a canonical reservation through native aliases only to deny them', async () => {
  const f = fixture(); f.setNativePresent(false);
  const reservation = (await f.call('reserve')).payload;
  f.setNativePresent(true);
  const alias = 'agent:example:chat:Owned';
  expect((await f.call('inspect', { sessionKey: alias })).payload).toEqual({ state: 'unknown' });
  expect((await f.call('enroll', { sessionKey: alias, expectedGeneration: 0 })).ok).toBe(false);
  expect((await f.call('enroll', { sessionKey: alias, expectedGeneration: 0, reservationId: reservation.id })).ok).toBe(false);
  await f.capture('pending-alias', { sessionKey: alias });
  expect(await f.policy('pending-alias', { sessionKey: alias })).toMatchObject({ allow: false });
  expect((await f.call('enroll', { expectedGeneration: 0, reservationId: reservation.id })).ok).toBe(true);
  await f.capture('canonical-active');
  expect(await f.policy('canonical-active')).toBeUndefined();
  await f.capture('active-alias', { sessionKey: alias });
  expect(await f.policy('active-alias', { sessionKey: alias })).toMatchObject({ allow: false });
  f.initial.retire();
  expect(await f.policy('canonical-active')).toMatchObject({ allow: false });
  const restarted = fixture(f.directory);
  await restarted.capture('after-restart');
  await restarted.capture('alias-after-restart', { sessionKey: alias });
  expect(await restarted.policy('after-restart')).toMatchObject({ allow: false });
  expect(await restarted.policy('alias-after-restart', { sessionKey: alias })).toMatchObject({ allow: false });
});

it.each([
  'agent:example:signal:group:AbC123=',
  'agent:example:matrix:group:!RoomAbC:example.org:thread:$EvEntAbC',
])('preserves distinct provider-owned opaque bytes in %s', async sessionKey => {
  const f = fixture(); f.setNativePresent(false);
  const otherKey = sessionKey.replace('AbC', 'abc');
  const first = await f.call('reserve', { sessionKey });
  const other = await f.call('reserve', { sessionKey: otherKey });
  expect(first.ok).toBe(true); expect(other.ok).toBe(true);
  expect(first.payload.sessionKey).toBe(sessionKey);
  expect(other.payload.sessionKey).toBe(otherKey);
  expect(first.payload.id).not.toBe(other.payload.id);
  expect(fs.readdirSync(path.join(f.directory, 'runtime-services/session-policy-owner-reservations'))).toHaveLength(2);
  f.setNativePresent(true);
  expect(await f.policy('opaque-first', { sessionKey })).toMatchObject({ allow: false });
  expect(await f.policy('opaque-other', { sessionKey: otherKey })).toMatchObject({ allow: false });
});

it('keeps existing raw-key enrollment semantics when no reservation exists', async () => {
  const f = fixture();
  const sessionKey = 'agent:example:chat:Owned';
  expect((await f.call('enroll', { sessionKey, expectedGeneration: 0 })).ok).toBe(true);
  expect((await f.call('inspect', { sessionKey })).payload).toMatchObject({ state: 'active', receipt: { sessionKey } });
  expect((await f.call('inspect')).payload).toEqual({ state: 'unmanaged', generation: 0 });
  await f.capture('legacy-raw', { sessionKey });
  expect(await f.policy('legacy-raw', { sessionKey })).toBeUndefined();
});

it('reserves an absent key before creation and requires the creator proof for its first exact enrollment', async () => {
  const f = fixture();
  expect((await f.call('reserve')).ok).toBe(false); // Existing native sessions cannot be claimed through reserve.
  f.setNativePresent(false);
  expect((await f.call('reserve', { ownerToken: 'forged' })).ok).toBe(false);
  expect((await f.call('reserve', {}, { backend: false })).ok).toBe(false);
  expect((await f.call('reserve', {}, { authority: false })).ok).toBe(false);
  expect((await f.call('reserve', { sessionId: subject.sessionId })).ok).toBe(false);
  const reservation = (await f.call('reserve')).payload;
  expect(reservation).toMatchObject({ version: 1, sessionKey: subject.sessionKey,
    owner: { pluginId: 'example-owner', registrationId: f.initial.owner.registrationId, providerScope: f.scope } });
  expect(reservation).not.toHaveProperty('sessionId');
  expect(JSON.stringify(reservation)).not.toContain('token-');
  expect((await f.call('reserve')).ok).toBe(false); // Lost ACK does not authorize retry or a second create.
  expect((await f.call('inspect')).payload).toEqual({ state: 'unknown' });
  f.setNativePresent(true);
  expect(await f.policy('created-before-enroll')).toMatchObject({ allow: false });
  expect((await f.call('enroll', { expectedGeneration: 0 })).ok).toBe(false);
  expect((await f.call('enroll', { expectedGeneration: 0, reservationId: 'forged' })).ok).toBe(false);
  const sibling = f.newOwner();
  expect((await f.call('enroll', { expectedGeneration: 0, reservationId: reservation.id, ownerToken: sibling.token })).ok).toBe(false);
  expect((await f.call('enroll', { expectedGeneration: 0, reservationId: reservation.id, sessionId: 'replacement' })).ok).toBe(false);
  expect((await f.call('enroll', { expectedGeneration: 0, reservationId: reservation.id })).payload)
    .toMatchObject({ ...subject, generation: 1 });
  await f.capture('new-explicit-turn');
  expect(await f.policy('new-explicit-turn')).toBeUndefined();
  expect(await f.policy('created-before-enroll')).toMatchObject({ allow: false });
});

it('does not adopt a pending reservation after creator disable, re-registration or Gateway restart', async () => {
  const f = fixture();
  f.setNativePresent(false);
  const reservation = (await f.call('reserve')).payload;
  f.setNativePresent(true);
  await f.capture('pending-captured');
  f.initial.retire();
  const next = f.newOwner();
  expect((await f.call('enroll', { expectedGeneration: 0, reservationId: reservation.id, ownerToken: next.token })).ok).toBe(false);
  expect(await f.policy('pending-captured')).toMatchObject({ allow: false });
  const restarted = fixture(f.directory);
  restarted.setNativePresent(false);
  expect((await restarted.call('reserve')).ok).toBe(false);
  restarted.setNativePresent(true);
  expect((await restarted.call('enroll', { expectedGeneration: 0, reservationId: reservation.id })).ok).toBe(false);
  await restarted.capture('new-after-restart');
  expect(await restarted.policy('new-after-restart')).toMatchObject({ allow: false });
  expect((await restarted.call('inspect')).payload).toEqual({ state: 'unknown' });
});

it('publishes only complete fsynced reservations and never ACKs a retired or revoked creator', async () => {
  const f = fixture();
  f.setNativePresent(false);
  const observations: Array<[string, boolean]> = [];
  f.observeReservationPublication(phase => {
    const reader = new SessionPolicyReservationStore(f.directory);
    const state = reader.read(subject.sessionKey);
    observations.push([phase, state.present]);
    if (phase === 'after-link') {
      expect(state.reservation).toMatchObject({ sessionKey: subject.sessionKey });
      f.initial.retire();
    }
  });
  const result = await f.call('reserve');
  expect(result.ok).toBe(false);
  expect(result.payload).toBeUndefined();
  expect(observations).toEqual([
    ['before-fsync', false], ['after-fsync', false], ['before-link', false], ['after-link', true],
  ]);
  f.setNativePresent(true);
  expect((await f.call('inspect', { ownerToken: undefined, providerScope: undefined })).payload.state).toBe('unknown');
  expect(await f.policy('retired')).toMatchObject({ allow: false });
  const revoked = fixture();
  revoked.setNativePresent(false);
  const options = { authority: true };
  revoked.observeReservationPublication(phase => { if (phase === 'after-link') options.authority = false; });
  expect((await revoked.call('reserve', {}, options)).ok).toBe(false);
  expect((await revoked.call('reserve')).ok).toBe(false);
});

it('restores only a previously exact enrollment while keeping pending and old captured runs inert', async () => {
  const f = fixture();
  f.setNativePresent(false);
  const reservation = (await f.call('reserve')).payload;
  f.setNativePresent(true);
  await f.capture('pending-before-first-bind');
  expect((await f.call('enroll', { expectedGeneration: 0, reservationId: reservation.id })).ok).toBe(true);
  await f.capture('old-active');
  f.initial.retire();
  const restarted = fixture(f.directory);
  expect((await restarted.call('inspect')).payload.state).toBe('retired');
  expect((await restarted.call('enroll', { expectedGeneration: 1 })).payload.generation).toBe(2);
  await restarted.capture('old-active');
  await restarted.capture('pending-before-first-bind');
  expect(await restarted.policy('old-active')).toMatchObject({ allow: false });
  expect(await restarted.policy('pending-before-first-bind')).toMatchObject({ allow: false });
  await restarted.capture('fresh');
  expect(await restarted.policy('fresh')).toBeUndefined();
  expect(fs.existsSync(restarted.reservationFile())).toBe(true);
});

it('keeps corrupt, missing-after-observation, conflicting and failed reservation writes negative', async () => {
  const f = fixture();
  f.setNativePresent(false);
  const reservation = (await f.call('reserve')).payload;
  f.setNativePresent(true);
  fs.writeFileSync(f.reservationFile(), '{bad-json');
  expect((await f.call('enroll', { expectedGeneration: 0, reservationId: reservation.id })).ok).toBe(false);
  expect((await f.call('inspect')).payload.state).toBe('unknown');
  await f.capture('bad');
  expect(await f.policy('bad')).toMatchObject({ allow: false });
  fs.rmSync(f.reservationFile());
  expect((await f.call('inspect')).payload.state).toBe('unknown');
  expect(await f.policy('unrelated', { sessionKey: 'agent:other:chat:ordinary' })).toBeUndefined();
  const conflict = fixture();
  await conflict.call('enroll', { expectedGeneration: 0 });
  conflict.setNativePresent(false);
  expect((await conflict.call('reserve')).ok).toBe(false);
  const failed = fixture();
  failed.setNativePresent(false);
  failed.failReservationWrite();
  expect((await failed.call('reserve')).ok).toBe(false);
  expect((await failed.call('inspect')).payload.state).toBe('unknown');
  expect((await failed.call('reserve')).ok).toBe(false);
  failed.setNativePresent(true);
  await failed.capture('failed');
  expect(await failed.policy('failed')).toMatchObject({ allow: false });
});

it('requires the original proven owner scope, exact native incarnation and revision CAS', async () => {
  const f = fixture();
  expect((await f.call('enroll', { expectedGeneration: 0, ownerToken: 'forged' })).ok).toBe(false);
  expect((await f.call('enroll', { expectedGeneration: 0, providerScope: 'other' })).ok).toBe(false);
  expect((await f.call('enroll', { expectedGeneration: 0 }, { authority: false })).ok).toBe(false);
  expect((await f.call('enroll', { expectedGeneration: 0 }, { backend: false })).ok).toBe(false);
  expect((await f.call('enroll', { expectedGeneration: 0, sessionId: 'replacement' })).ok).toBe(false);
  const first = (await f.call('enroll', { expectedGeneration: 0 }, { noAuthority: true })).payload;
  expect(first).toMatchObject({ ...subject, generation: 1, owner: { pluginId: 'example-owner' } });
  expect(JSON.stringify(first)).not.toContain('token-');
  expect((await f.call('enroll', { expectedGeneration: 0 })).ok).toBe(false);
  expect((await f.call('enroll', { expectedGeneration: 1 })).payload).toEqual(first);
  const other = f.newOwner('foreign-owner');
  expect((await f.call('inspect', { ownerToken: other.token })).payload.receipt.owner.pluginId).toBe(
    'example-owner',
  );
  expect((await f.call('enroll', { expectedGeneration: 1, ownerToken: other.token })).ok).toBe(false);
});

it('allows an exact member turn observed by a different registration in the same Gateway state', async () => {
  const gateway = fixture();
  gateway.setNativePresent(false);
  const reservation = (await gateway.call('reserve')).payload;
  gateway.setNativePresent(true);
  const enrollment = await gateway.call('enroll', {
    expectedGeneration: 0,
    reservationId: reservation.id,
  });
  expect(enrollment.ok).toBe(true);
  const observer = fixture(gateway.directory, gateway.realm);
  expect(observer.scope).not.toBe(gateway.scope);

  await observer.capture('member-turn');

  expect(await observer.policy('member-turn')).toBeUndefined();
  expect((await observer.call('enroll', {
    expectedGeneration: 1,
    ownerToken: gateway.initial.token,
    providerScope: gateway.scope,
  })).ok).toBe(false);
});

it('keeps previous observations and uncaptured turns fenced after an owner retirement and rebind', async () => {
  const gateway = fixture();
  expect((await gateway.call('enroll', { expectedGeneration: 0 })).ok).toBe(true);
  const observer = fixture(gateway.directory, gateway.realm);
  await observer.capture('admitted-turn');
  expect(await observer.policy('admitted-turn')).toBeUndefined();
  expect(await observer.policy('uncaptured-turn')).toMatchObject({ allow: false });

  gateway.initial.retire();
  expect(fs.existsSync(observer.runFile('admitted-turn', true))).toBe(true);
  expect(await observer.policy('admitted-turn')).toMatchObject({ allow: false });
  const next = gateway.newOwner();
  expect((await gateway.call('enroll', { expectedGeneration: 1, ownerToken: next.token })).payload.generation)
    .toBe(2);

  const nextObserver = fixture(gateway.directory, gateway.realm);
  for (const runId of ['admitted-turn', 'uncaptured-turn']) {
    await nextObserver.capture(runId);
    expect(await nextObserver.policy(runId)).toMatchObject({ allow: false });
  }
  await nextObserver.capture('fresh-turn');
  expect(await nextObserver.policy('fresh-turn')).toBeUndefined();
});

it('requires the original live lease object when a writer replaces it under the same receipt', async () => {
  const gateway = fixture();
  const first = (await gateway.call('enroll', { expectedGeneration: 0 })).payload;
  const observer = fixture(gateway.directory, gateway.realm);
  await observer.capture('first-lease-turn');
  expect(await observer.policy('first-lease-turn')).toBeUndefined();

  const { pluginId, registrationId } = gateway.initial.owner;
  const replacement = gateway.newOwner(pluginId, registrationId);
  expect((await gateway.call('enroll', { expectedGeneration: 1, ownerToken: replacement.token })).payload)
    .toEqual(first);
  expect(gateway.initial.owner.isCurrent()).toBe(true);

  expect(await observer.policy('first-lease-turn')).toMatchObject({ allow: false });
  await observer.capture('replacement-lease-turn');
  expect(await observer.policy('replacement-lease-turn')).toBeUndefined();
  gateway.initial.retire();
  expect(await observer.policy('replacement-lease-turn')).toBeUndefined();
});

it('rejects an exact-looking receipt copied into a different native state directory', async () => {
  const gateway = fixture();
  gateway.setNativePresent(false);
  const reservation = (await gateway.call('reserve')).payload;
  gateway.setNativePresent(true);
  expect((await gateway.call('enroll', { expectedGeneration: 0, reservationId: reservation.id })).ok)
    .toBe(true);
  const otherState = fixture(undefined, gateway.realm);
  for (const file of [gateway.receiptFile(), gateway.reservationFile()]) {
    const copy = path.join(otherState.directory, path.relative(gateway.directory, file));
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(file, copy);
  }

  await otherState.capture('copied-state-turn');

  expect(await otherState.policy('copied-state-turn')).toMatchObject({ allow: false });
});

it('does not let another observer adopt an existing run capture while the same owner is active', async () => {
  const gateway = fixture();
  expect((await gateway.call('enroll', { expectedGeneration: 0 })).ok).toBe(true);
  const first = fixture(gateway.directory, gateway.realm);
  const other = fixture(gateway.directory, gateway.realm);
  await first.capture('existing-turn');
  expect(await first.policy('existing-turn')).toBeUndefined();
  const captured = fs.readFileSync(first.runFile('existing-turn'));

  await other.capture('existing-turn');

  expect(fs.readFileSync(first.runFile('existing-turn'))).toEqual(captured);
  expect(await other.policy('existing-turn')).toMatchObject({ allow: false });
});

it('retires the observed run when its observer is disposed while the writer stays active', async () => {
  const gateway = fixture();
  expect((await gateway.call('enroll', { expectedGeneration: 0 })).ok).toBe(true);
  const observer = fixture(gateway.directory, gateway.realm);
  await observer.capture('observer-turn');
  expect(await observer.policy('observer-turn')).toBeUndefined();
  const captured = fs.readFileSync(observer.runFile('observer-turn'));

  observer.dispose();

  expect(fs.existsSync(observer.runFile('observer-turn', true))).toBe(true);
  expect(fs.readFileSync(observer.runFile('observer-turn'))).toEqual(captured);
  expect((await gateway.call('inspect')).payload).toMatchObject({ state: 'active', generation: 1 });
  const nextObserver = fixture(gateway.directory, gateway.realm);
  await nextObserver.capture('observer-turn');
  expect(await nextObserver.policy('observer-turn')).toMatchObject({ allow: false });
  await nextObserver.capture('fresh-turn');
  expect(await nextObserver.policy('fresh-turn')).toBeUndefined();
});

it('keeps all new runs inert after disable and permits only a newly captured run after fresh same-owner CAS rebind', async () => {
  const f = fixture();
  await f.call('enroll', { expectedGeneration: 0 });
  expect(await f.policy('never-captured')).toMatchObject({ allow: false });
  await f.capture();
  expect(await f.policy()).toBeUndefined();
  expect(f.hookOptions.get('before_prompt_build')).toEqual({
    priority: SESSION_POLICY_OWNER_CAPTURE_PRIORITY,
  });
  f.initial.retire();
  expect(await f.policy()).toMatchObject({ allow: false });
  await f.capture('disabled-run');
  expect(await f.policy('disabled-run')).toMatchObject({ allow: false });
  const next = f.newOwner();
  expect((await f.call('inspect', { ownerToken: next.token })).payload.state).toBe('retired');
  expect(
    (await f.call('enroll', { ownerToken: next.token, expectedGeneration: 1 })).payload.generation,
  ).toBe(2);
  await f.capture();
  await f.capture('disabled-run');
  expect(await f.policy()).toMatchObject({ allow: false });
  expect(await f.policy('disabled-run')).toMatchObject({ allow: false });
  await f.capture('new-human-run');
  expect(await f.policy('new-human-run')).toBeUndefined();
});

it('retains the exact subject after restart and refuses to borrow a replacement SID or revision', async () => {
  const f = fixture();
  await f.call('enroll', { expectedGeneration: 0 });
  const restarted = fixture(f.directory);
  expect((await restarted.call('inspect')).payload.state).toBe('retired');
  await restarted.capture('before-rebind');
  expect(await restarted.policy('before-rebind')).toMatchObject({ allow: false });
  expect((await restarted.call('enroll', { expectedGeneration: 1 })).payload.generation).toBe(2);
  await restarted.capture('fresh');
  expect(await restarted.policy('fresh')).toBeUndefined();
  restarted.native.sessionId = 'replacement';
  expect((await restarted.call('inspect', { sessionId: 'replacement' })).payload.state).toBe('unknown');
  expect((await restarted.call('enroll', { sessionId: 'replacement', expectedGeneration: 2 })).ok).toBe(
    false,
  );
  await restarted.capture('replacement', { sessionId: 'replacement' });
  expect(await restarted.policy('replacement', { sessionId: 'replacement' })).toMatchObject({
    allow: false,
  });
  restarted.native.sessionId = subject.sessionId;
  restarted.native.lifecycleRevision = 'replacement-revision';
  expect(
    (await restarted.call('enroll', { lifecycleRevision: 'replacement-revision', expectedGeneration: 2 }))
      .ok,
  ).toBe(false);
});

it('never recaptures an old logical run under a fresh owner after Required restart', async () => {
  const first = fixture();
  await first.call('enroll', { expectedGeneration: 0 });
  await first.capture('old-logical-run');
  expect(await first.policy('old-logical-run')).toBeUndefined();
  first.stop();
  const restarted = fixture(first.directory);
  expect((await restarted.call('enroll', { expectedGeneration: 1 })).payload.generation).toBe(2);
  await restarted.capture('old-logical-run');
  expect(await restarted.policy('old-logical-run')).toMatchObject({ allow: false });
  await restarted.capture('new-logical-run');
  expect(await restarted.policy('new-logical-run')).toBeUndefined();
});

it('publishes first capture to another materialized reader only after complete fsync and never overwrites it', async () => {
  const f = fixture();
  await f.call('enroll', { expectedGeneration: 0 });
  const observer = new SessionPolicyRunStore(f.directory);
  const identity = {
    sessionKey: subject.sessionKey,
    sessionId: subject.sessionId,
    runId: 'atomic-first-capture',
  };
  const phases: string[] = [];
  f.observeRunPublication(phase => {
    phases.push(phase);
    const value = observer.read(identity);
    if (phase === 'after-link') expect(value.capture).toMatchObject({ ...identity, generation: 1 });
    else expect(value.present).toBe(false);
  });
  await f.capture(identity.runId);
  expect(phases).toEqual(['before-fsync', 'after-fsync', 'before-link', 'after-link']);
  f.observeRunPublication(() => undefined);
  const original = fs.readFileSync(f.runFile(identity.runId), 'utf8');
  const oldCapture = observer.read(identity).capture!;
  observer.capture({
    ...oldCapture,
    generation: 2,
    owner: { ...oldCapture.owner!, registrationId: 'other-registration' },
  });
  expect(fs.readFileSync(f.runFile(identity.runId), 'utf8')).toBe(original);
});

it('persists exact terminal-before-capture and denied-run tombstones across restart without rewriting first capture', async () => {
  const first = fixture();
  await first.call('enroll', { expectedGeneration: 0 });
  await first.capture('settled');
  const initialCapture = fs.readFileSync(first.runFile('settled'), 'utf8');
  first.event('settled');
  first.event('early-terminal');
  expect(await first.policy('tool-before-capture')).toMatchObject({ allow: false });
  first.initial.retire();
  expect(fs.readFileSync(first.runFile('settled'), 'utf8')).toBe(initialCapture);
  const restarted = fixture(first.directory);
  await restarted.call('enroll', { expectedGeneration: 1 });
  for (const run of ['settled', 'early-terminal', 'tool-before-capture']) {
    await restarted.capture(run);
    expect(await restarted.policy(run)).toMatchObject({ allow: false });
  }
  expect(fs.readFileSync(first.runFile('settled'), 'utf8')).toBe(initialCapture);
});

it('does not fsync an existing retirement marker again on repeated terminal or owner retirement', async () => {
  const f = fixture();
  await f.call('enroll', { expectedGeneration: 0 });
  await f.capture('settled-once');
  const phases: string[] = [];
  f.observeRunPublication(phase => phases.push(phase));
  f.event('settled-once');
  expect(phases).toEqual(['before-fsync', 'after-fsync', 'before-link', 'after-link']);
  phases.length = 0;
  f.event('settled-once');
  f.initial.retire();
  expect(phases).toEqual([]);
  expect(await f.policy('settled-once')).toMatchObject({ allow: false });
});

it('fails closed for corrupt or disappearing run metadata and capture writes', async () => {
  const first = fixture();
  await first.call('enroll', { expectedGeneration: 0 });
  await first.capture('corrupt');
  fs.writeFileSync(first.runFile('corrupt'), '{bad-json');
  const restarted = fixture(first.directory);
  await restarted.call('enroll', { expectedGeneration: 1 });
  await restarted.capture('corrupt');
  expect(await restarted.policy('corrupt')).toMatchObject({ allow: false });
  await restarted.capture('disappearing');
  fs.rmSync(restarted.runFile('disappearing'));
  expect(await restarted.policy('disappearing')).toMatchObject({ allow: false });
  await restarted.capture('bad-terminal');
  fs.writeFileSync(restarted.runFile('bad-terminal', true), '{bad-json');
  expect(await restarted.policy('bad-terminal')).toMatchObject({ allow: false });
  const failed = fixture();
  await failed.call('enroll', { expectedGeneration: 0 });
  failed.setRunWriteFailure(true);
  await failed.capture('failed-write');
  expect(await failed.policy('failed-write')).toMatchObject({ allow: false });
});

it('fences corrupt, disappearing, unreadable and failed writes without applying a fence to unrelated keys', async () => {
  const f = fixture();
  await f.call('enroll', { expectedGeneration: 0 });
  await f.capture();
  const file = f.receiptFile();
  fs.writeFileSync(file, '{bad-json');
  expect((await f.call('inspect')).payload.state).toBe('unknown');
  expect(await f.policy()).toMatchObject({ allow: false });
  fs.rmSync(file);
  expect((await f.call('inspect')).payload.state).toBe('unknown');
  expect(await f.policy('unrelated', { sessionKey: 'agent:other:chat:ordinary' })).toBeUndefined();
  const read = fixture();
  await read.call('enroll', { expectedGeneration: 0 });
  read.failRead('ENOENT');
  expect((await read.call('inspect')).payload.state).toBe('unknown');
  const io = fixture();
  await io.call('enroll', { expectedGeneration: 0 });
  io.failRead('EACCES');
  expect((await io.call('inspect')).payload.state).toBe('unknown');
  const inconsistent = fixture();
  const captured = (await inconsistent.call('enroll', { expectedGeneration: 0 })).payload;
  fs.writeFileSync(
    inconsistent.receiptFile(),
    JSON.stringify({ ...captured, owner: { ...captured.owner, pluginId: 'other-owner' } }),
  );
  expect((await inconsistent.call('inspect')).payload.state).toBe('retired');
  await inconsistent.capture();
  expect(await inconsistent.policy()).toMatchObject({ allow: false });
  const write = fixture();
  write.failWrite();
  expect((await write.call('enroll', { expectedGeneration: 0 })).ok).toBe(false);
  expect((await write.call('inspect')).payload.state).toBe('unknown');
});

it('uses only exact settled lifecycle terminals and never revives a terminal that precedes prompt capture', async () => {
  const f = fixture();
  await f.call('enroll', { expectedGeneration: 0 });
  await f.capture();
  f.event('run-one', { phase: 'end', executionSettled: false });
  expect(await f.policy()).toBeUndefined();
  f.event();
  expect(await f.policy()).toMatchObject({ allow: false });
  await f.capture();
  expect(await f.policy()).toMatchObject({ allow: false });
  f.event('early-terminal');
  await f.capture('early-terminal');
  expect(await f.policy('early-terminal')).toMatchObject({ allow: false });
  // Management/cleanup requests remain available after writer retirement.
  f.initial.retire();
  expect((await f.call('inspect', { ownerToken: undefined, providerScope: undefined })).ok).toBe(true);
});

it('frees a durably retired run slot while preserving the deny fence if both files disappear', async () => {
  const f = fixture();
  expect((await f.call('enroll', { expectedGeneration: 0 })).ok).toBe(true);
  const capacity = 4096;
  await f.capture('first');
  // Unconfirmed writes still occupy slots. Keep real disk writes at the boundary.
  f.setRunWriteFailure(true);
  for (let i = 1; i < capacity - 1; i++) await f.capture(`retired-${i}`);
  f.setRunWriteFailure(false);
  await f.capture('last');
  await f.capture('overflow');
  expect(await f.policy('overflow')).toMatchObject({
    allow: false, reason: expect.stringContaining('run registry is full'),
  });
  expect(await f.policy('first')).toBeUndefined();
  expect(await f.policy('last')).toBeUndefined();
  f.event('first');
  fs.unlinkSync(f.runFile('first'));
  fs.unlinkSync(f.runFile('first', true));
  await f.capture('first');
  expect(await f.policy('first')).toMatchObject({ allow: false });
  await f.capture('overflow');
  expect(await f.policy('overflow')).toMatchObject({ allow: false });
  await f.capture('new-run');
  expect(await f.policy('new-run')).toBeUndefined();
}, 35_000);

const waitForOwner = { waitForActive: true, ownerToken: undefined, providerScope: undefined };

it('resolves a read-only readiness barrier only after the exact subject is enrolled with a live lease', async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.call('enroll', { expectedGeneration: 0 });
  f.initial.retire();
  const pending = f.call('inspect', waitForOwner);
  let replied = false;
  void pending.then(() => {
    replied = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(replied).toBe(false);
  expect(vi.getTimerCount()).toBe(1);
  expect((await f.call('inspect', { ownerToken: undefined, providerScope: undefined })).payload.state).toBe(
    'retired',
  );
  const next = f.newOwner();
  f.readNative.mockClear();
  expect((await f.call('enroll', { expectedGeneration: 1, ownerToken: next.token })).ok).toBe(true);
  expect(await pending).toMatchObject({
    ok: true,
    payload: { state: 'active', generation: 2, receipt: subject },
  });
  expect(f.readNative).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
  expect(await f.policy('never-started')).toMatchObject({ allow: false });
});

it('does not wait for missing, unknown or mismatched subjects or accept writer-side wait flags', async () => {
  vi.useFakeTimers();
  const absent = fixture();
  expect((await absent.call('inspect', waitForOwner)).ok).toBe(false);
  const f = fixture();
  await f.call('enroll', { expectedGeneration: 0 });
  f.initial.retire();
  expect((await f.call('inspect', { ...waitForOwner, sessionId: 'replacement' })).ok).toBe(
    false,
  );
  expect(
    (await f.call('inspect', { ...waitForOwner, lifecycleRevision: 'replacement' })).ok,
  ).toBe(false);
  const current = f.newOwner();
  expect(
    (await f.call('inspect', { waitForActive: true, ownerToken: current.token })).ok,
  ).toBe(false);
  fs.writeFileSync(f.receiptFile(), '{bad');
  expect((await f.call('inspect', waitForOwner)).ok).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it('bounds disabled-owner waits and removes timed-out or disconnected waiters without reactivating input', async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.call('enroll', { expectedGeneration: 0 });
  f.initial.retire();
  const timeout = f.call('inspect', waitForOwner);
  await vi.advanceTimersByTimeAsync(SESSION_POLICY_OWNER_READY_TIMEOUT_MS);
  expect((await timeout).ok).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  const disconnected = new AbortController();
  const cancelled = f.call('inspect', waitForOwner, { signal: disconnected.signal });
  disconnected.abort();
  expect((await cancelled).ok).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  const lifetime = f.call('inspect', waitForOwner);
  f.stop();
  expect((await lifetime).ok).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it('rechecks backend authority when an enrollment wakes a waiter and bounds concurrent waits', async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.call('enroll', { expectedGeneration: 0 });
  f.initial.retire();
  const options = { authority: true };
  const revoked = f.call('inspect', waitForOwner, options);
  options.authority = false;
  const next = f.newOwner();
  await f.call('enroll', { expectedGeneration: 1, ownerToken: next.token });
  expect((await revoked).ok).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  next.retire();
  const waiting = Array.from({ length: SESSION_POLICY_OWNER_READY_WAIT_CAPACITY }, () =>
    f.call('inspect', waitForOwner),
  );
  expect((await f.call('inspect', waitForOwner)).ok).toBe(false);
  f.stop();
  expect((await Promise.all(waiting)).every(result => result.ok === false)).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it.skipIf(!process.env.OPENCLAW_RUNTIME)(
  'matches canonical and opaque reservation identities against the actual locked public routing API',
  () => {
    const cases = [...nativeKeyCases,
      ...nativeKeyCases.map(([, canonical]) => [canonical, canonical]),
      ['agent:example:signal:group:abc123=', 'agent:example:signal:group:abc123='],
      ['agent:example:matrix:group:!Roomabc:example.org:thread:$EvEntAbC',
        'agent:example:matrix:group:!Roomabc:example.org:thread:$EvEntAbC'],
    ];
    const probe = `
      import assert from 'node:assert/strict';
      import { pathToFileURL } from 'node:url';
      const { parseAgentSessionKey } = await import(pathToFileURL(${JSON.stringify(path.join(process.env.OPENCLAW_RUNTIME!, 'dist/plugin-sdk/routing.js'))}));
      for (const [raw, expected] of ${JSON.stringify(cases)}) {
        const parsed = parseAgentSessionKey(raw);
        assert.ok(parsed);
        assert.equal('agent:' + parsed.agentId + ':' + parsed.rest, expected);
      }
      assert.equal(parseAgentSessionKey('main'), null);
      process.stdout.write('canonical-opaque-identities-verified');
    `;
    const env = Object.fromEntries(
      ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP'].flatMap(key =>
        process.env[key] === undefined ? [] : [[key, process.env[key]]]),
    );
    expect(execFileSync(process.execPath, ['--input-type=module', '-e', probe], {
      env, windowsHide: true, encoding: 'utf8', timeout: 30_000,
    })).toBe('canonical-opaque-identities-verified');
  },
  35_000,
);

it.skipIf(!process.env.OPENCLAW_RUNTIME)(
  'awaits source reconciliation before capture in the actual locked public prompt-hook runner',
  () => {
    const sdk = path.join(process.env.OPENCLAW_RUNTIME!, 'dist/plugin-sdk');
    const probe = `
    import assert from 'node:assert/strict';
    import { pathToFileURL } from 'node:url';
    const root = ${JSON.stringify(sdk)};
    const hooks = await import(pathToFileURL(root + '/hook-runtime.js'));
    const runtime = await import(pathToFileURL(root + '/agent-harness-runtime.js'));
    let generation = 0, observed, release, entered;
    const barrier = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { entered = resolve; });
    hooks.initializeGlobalHookRunner({ hooks: [], plugins: [{id:'consumer',status:'loaded'},{id:'required',status:'loaded'}], typedHooks: [
      {pluginId:'required',hookName:'before_prompt_build',priority:${SESSION_POLICY_OWNER_CAPTURE_PRIORITY},handler:()=>{observed=generation;}},
      {pluginId:'consumer',hookName:'before_prompt_build',priority:0,handler:async()=>{entered();await barrier;generation=1;}},
    ]});
    try {
      const pending = runtime.resolveAgentHarnessBeforePromptBuildResult({prompt:'synthetic',messages:[],developerInstructions:'',
        ctx:{runId:'synthetic-run',sessionKey:'agent:synthetic:chat:ordinary',sessionId:'synthetic-native'}});
      await started; assert.equal(observed,undefined); release(); await pending;
      assert.equal(observed,1); process.stdout.write('sequential-capture-verified');
    } finally { hooks.resetGlobalHookRunner(); }
  `;
    const env = Object.fromEntries(
      ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP'].flatMap(key =>
        process.env[key] === undefined ? [] : [[key, process.env[key]]],
      ),
    );
    expect(
      execFileSync(process.execPath, ['--input-type=module', '-e', probe], {
        env,
        windowsHide: true,
        encoding: 'utf8',
        timeout: 30_000,
      }),
    ).toBe('sequential-capture-verified');
  },
  35_000,
);
