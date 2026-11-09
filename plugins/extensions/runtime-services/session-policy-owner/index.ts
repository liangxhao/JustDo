import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { parseAgentSessionKey } from 'openclaw/plugin-sdk/routing';
import { getSessionEntry } from 'openclaw/plugin-sdk/session-store-runtime';

import type { OwnerProvider, VerifiedOwner } from '../sdk/owner-contract';
import {
  parseSessionPolicyKey,
  parseSessionPolicySubject,
  SESSION_POLICY_OWNER_CAPTURE_PRIORITY,
  SESSION_POLICY_OWNER_METHOD,
  SESSION_POLICY_OWNER_POLICY,
  SESSION_POLICY_OWNER_READY_TIMEOUT_MS,
  SESSION_POLICY_OWNER_READY_WAIT_CAPACITY,
  type SessionPolicyOwnerReceipt,
  type SessionPolicyOwnerReservation,
  type SessionPolicyOwnerSnapshot,
  type SessionPolicySubject,
} from '../sdk/session-policy-owner';
import { readSessionPolicyOwner, registerSessionPolicyOwnerReader } from './owner-readers';
import {
  SessionPolicyOwnerStore,
  SessionPolicyReservationStore,
  type SessionPolicyRunCapture,
  type SessionPolicyRunIdentity,
  SessionPolicyRunStore,
} from './store';

export const SESSION_POLICY_OWNER_RUN_CAPACITY = 4096;
const DENIED = 'The session policy owner or exact run is unavailable or retired.';
const canonicalAgentSessionKey = (sessionKey: string) => {
  const parsed = parseAgentSessionKey(sessionKey);
  return parsed ? `agent:${parsed.agentId}:${parsed.rest}` : undefined;
};
const sameSubject = (a: SessionPolicySubject, b: SessionPolicySubject) =>
  a.sessionKey === b.sessionKey &&
  a.sessionId === b.sessionId &&
  a.lifecycleRevision === b.lifecycleRevision;

type ObservedRun = SessionPolicyRunCapture & {
  lease?: VerifiedOwner;
  unsubscribeOwner?: () => void;
};

/** Required negative fence only. Consumers retain source rules, native runs and all tool policy. */
export function registerSessionPolicyOwner(api: OpenClawPluginApi, owners: OwnerProvider) {
  const stateDir = path.resolve(api.runtime.state.resolveStateDir());
  const store = new SessionPolicyOwnerStore(stateDir);
  const reservations = new SessionPolicyReservationStore(stateDir);
  const runStore = new SessionPolicyRunStore(stateDir);
  const leases = new Map<string, VerifiedOwner>();
  const readiness = new Map<string, Set<() => void>>();
  let readyWaiters = 0;
  let retired = false;
  const readReservation = (sessionKey: string) => {
    const canonical = canonicalAgentSessionKey(sessionKey) ?? sessionKey;
    const value = reservations.read(canonical);
    // Native aliases may locate a negative fence, never adopt its exact identity.
    return canonical !== sessionKey && value.present ? { present: true } : value;
  };
  const readPolicy = (sessionKey: string) => {
    const value = store.read(sessionKey);
    const pending = readReservation(sessionKey);
    if (!pending.present) return value;
    if (!pending.reservation || !value.receipt ||
        pending.reservation.owner.pluginId !== value.receipt.owner.pluginId) return { present: true };
    return value;
  };
  const runs = new Map<string, ObservedRun>();
  const runKey = (ctx: { sessionKey?: string; sessionId?: string; runId?: string }) =>
    ctx.sessionKey && ctx.sessionId && ctx.runId
      ? JSON.stringify([ctx.sessionKey, ctx.sessionId, ctx.runId])
      : undefined;
  const runIdentity = (ctx: {
    sessionKey?: string;
    sessionId?: string;
    runId?: string;
  }): SessionPolicyRunIdentity | undefined =>
    ctx.sessionKey && ctx.sessionId && ctx.runId
      ? { sessionKey: ctx.sessionKey, sessionId: ctx.sessionId, runId: ctx.runId }
      : undefined;
  const retireRun = (identity: SessionPolicyRunIdentity) => {
    const key = JSON.stringify([identity.sessionKey, identity.sessionId, identity.runId]);
    const run = runs.get(key);
    if (run) {
      run.retired = true;
      run.unsubscribeOwner?.();
      run.unsubscribeOwner = undefined;
      run.lease = undefined;
    } else if (runs.size < SESSION_POLICY_OWNER_RUN_CAPACITY)
      runs.set(key, {
        ...identity,
        version: 1,
        lifecycleRevision: null,
        generation: 0,
        owner: null,
        retired: true,
      });
    try {
      // Keep permanent disk tombstones past capacity without growing this
      // registration's bounded run/file observation caches.
      runStore.retire(identity, runs.has(key));
    } catch {
      /* Missing durable certainty never permits a tool. */
    }
  };
  const live = () => !retired && api.lifecycle.signal?.aborted === false;
  const localOwner = (receipt: SessionPolicyOwnerReceipt): VerifiedOwner | undefined => {
    const owner = leases.get(receipt.owner.registrationId);
    return (
      live() &&
      receipt.owner.providerScope === owners.scope &&
      owner?.pluginId === receipt.owner.pluginId &&
      owner.isCurrent()
    ) ? owner : undefined;
  };
  const readEnrolledOwner = (receipt: SessionPolicyOwnerReceipt): VerifiedOwner | undefined => {
    const current = readPolicy(receipt.sessionKey).receipt;
    if (!current || !sameSubject(current, receipt) || current.id !== receipt.id ||
        current.generation !== receipt.generation ||
        current.owner.pluginId !== receipt.owner.pluginId ||
        current.owner.registrationId !== receipt.owner.registrationId) return undefined;
    return localOwner(current);
  };
  const remember = (owner: VerifiedOwner) => {
    if (leases.get(owner.registrationId) === owner) return;
    leases.set(owner.registrationId, owner);
    owner.onRetire(() => {
      if (leases.get(owner.registrationId) === owner) leases.delete(owner.registrationId);
    });
  };
  const nativeExact = (subject: SessionPolicySubject) => {
    const entry = getSessionEntry({ sessionKey: subject.sessionKey, readConsistency: 'latest' });
    return (
      !!entry &&
      entry.archivedAt === undefined &&
      entry.sessionId === subject.sessionId &&
      (entry.lifecycleRevision ?? null) === subject.lifecycleRevision
    );
  };
  const inspect = (subject: SessionPolicySubject): SessionPolicyOwnerSnapshot => {
    const value = readPolicy(subject.sessionKey);
    if (!value.present) return { state: 'unmanaged', generation: 0 };
    const receipt = value.receipt;
    if (!receipt || !sameSubject(receipt, subject) || !nativeExact(subject))
      return { state: 'unknown' };
    return {
      state: localOwner(receipt) ? 'active' : 'retired',
      generation: receipt.generation,
      receipt,
    };
  };
  const notifyReady = (sessionKey: string) => {
    for (const check of [...(readiness.get(sessionKey) ?? [])]) check();
  };
  const awaitActive = (
    subject: SessionPolicySubject,
    assertRequest: () => void,
    signal?: AbortSignal,
  ) => {
    if (readyWaiters >= SESSION_POLICY_OWNER_READY_WAIT_CAPACITY) throw new Error(DENIED);
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const signals = [
        ...new Set([signal, api.lifecycle.signal].filter((value): value is AbortSignal => !!value)),
      ];
      const callbacks = readiness.get(subject.sessionKey) ?? new Set<() => void>();
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        signals.forEach(value => value.removeEventListener('abort', cancel));
        callbacks.delete(check);
        if (!callbacks.size && readiness.get(subject.sessionKey) === callbacks)
          readiness.delete(subject.sessionKey);
        readyWaiters--;
        if (error) reject(error);
        else resolve();
      };
      const cancel = () => finish(new Error(DENIED));
      const check = () => {
        try {
          assertRequest();
          const value = inspect(subject);
          if (value.state === 'active') finish();
          else if (value.state !== 'retired') cancel();
        } catch {
          cancel();
        }
      };
      readyWaiters++;
      callbacks.add(check);
      readiness.set(subject.sessionKey, callbacks);
      signals.forEach(value => value.addEventListener('abort', cancel, { once: true }));
      // This is a deadline, never a readiness guess or a polling interval.
      timer = setTimeout(cancel, SESSION_POLICY_OWNER_READY_TIMEOUT_MS);
      timer.unref?.();
      check();
    });
  };
  api.registerGatewayMethod(
    SESSION_POLICY_OWNER_METHOD,
    async request => {
      try {
        const params = request.params;
        const assertRequest = () => {
          request.signal?.throwIfAborted();
          const owner =
            params.providerScope === owners.scope && typeof params.ownerToken === 'string'
              ? owners.resolve(params.ownerToken)
              : undefined;
          if (
            !live() ||
            request.client?.connect.client.mode !== 'backend' ||
            request.hasCurrentClientAuthority?.() === false ||
            (request.hasCurrentClientAuthority?.() !== true && !owner) ||
            ((params.ownerToken !== undefined || params.providerScope !== undefined) && !owner)
          )
            throw new Error(DENIED);
        };
        assertRequest();
        if (params.operation === 'reserve') {
          if (Object.keys(params).some(key => !['operation', 'sessionKey', 'ownerToken', 'providerScope'].includes(key)))
            throw new Error(DENIED);
          const { sessionKey } = parseSessionPolicyKey(params);
          // Require the original native target; do not silently retarget creation.
          // The public parser preserves provider-owned Signal/Matrix opaque IDs.
          if (canonicalAgentSessionKey(sessionKey) !== sessionKey) throw new Error(DENIED);
          const owner = params.providerScope === owners.scope && typeof params.ownerToken === 'string'
            ? owners.resolve(params.ownerToken) : undefined;
          if (!owner || store.read(sessionKey).present || reservations.read(sessionKey).present ||
              getSessionEntry({ sessionKey, readConsistency: 'latest' })) throw new Error(DENIED);
          owner.assertCurrent();
          const reservation: SessionPolicyOwnerReservation = { version: 1, id: randomUUID(), sessionKey,
            owner: { pluginId: owner.pluginId, registrationId: owner.registrationId, providerScope: owners.scope } };
          reservations.create(reservation);
          owner.assertCurrent();
          assertRequest();
          request.respond(true, reservation);
          return;
        }
        const subject = parseSessionPolicySubject(params);
        if (
          !['inspect', 'enroll'].includes(String(params.operation)) ||
          Object.keys(params).some(
            key =>
              ![
                'operation',
                'sessionKey',
                'sessionId',
                'lifecycleRevision',
                'expectedGeneration',
                'ownerToken',
                'providerScope',
                'waitForActive',
                'reservationId',
              ].includes(key),
          )
        )
          throw new Error(DENIED);
        const owner =
          params.providerScope === owners.scope && typeof params.ownerToken === 'string'
            ? owners.resolve(params.ownerToken)
            : undefined;
        if (
          (params.waitForActive !== undefined && typeof params.waitForActive !== 'boolean') ||
          (params.operation !== 'inspect' && params.waitForActive !== undefined) ||
          (params.operation !== 'enroll' && params.reservationId !== undefined) ||
          (params.reservationId !== undefined && (typeof params.reservationId !== 'string' ||
            !params.reservationId || params.reservationId.length > 256 || /[\s\0]/u.test(params.reservationId)))
        )
          throw new Error(DENIED);
        if (params.operation === 'inspect') {
          let snapshot = inspect(subject);
          if (params.waitForActive === true) {
            // Writers inspect immediately while restoring themselves. Only a
            // current backend without an owner token can wait for that work.
            if (
              params.ownerToken !== undefined ||
              params.providerScope !== undefined ||
              request.hasCurrentClientAuthority?.() !== true
            )
              throw new Error(DENIED);
            if (snapshot.state !== 'active' && snapshot.state !== 'retired')
              throw new Error(DENIED);
            if (snapshot.state === 'retired') {
              await awaitActive(subject, assertRequest, request.signal);
              assertRequest();
              snapshot = inspect(subject);
              if (snapshot.state !== 'active') throw new Error(DENIED);
            }
          }
          assertRequest();
          request.respond(true, snapshot);
          return;
        }
        if (
          !owner ||
          !Number.isSafeInteger(params.expectedGeneration) ||
          Number(params.expectedGeneration) < 0 ||
          !nativeExact(subject)
        )
          throw new Error(DENIED);
        owner.assertCurrent();
        const previous = store.read(subject.sessionKey);
        const pending = readReservation(subject.sessionKey);
        if (previous.present && !previous.receipt) throw new Error(DENIED);
        const old = previous.receipt;
        if (pending.present && (!pending.reservation ||
            pending.reservation.owner.pluginId !== owner.pluginId ||
            (!old && (params.reservationId !== pending.reservation.id ||
              pending.reservation.owner.registrationId !== owner.registrationId ||
              pending.reservation.owner.providerScope !== owners.scope)) ||
            (params.reservationId !== undefined && params.reservationId !== pending.reservation.id)))
          throw new Error(DENIED);
        if (!pending.present && params.reservationId !== undefined) throw new Error(DENIED);
        if (
          (old?.generation ?? 0) !== params.expectedGeneration ||
          (old && (!sameSubject(old, subject) || old.owner.pluginId !== owner.pluginId))
        )
          throw new Error(DENIED);
        if (
          old &&
          old.owner.registrationId === owner.registrationId &&
          old.owner.providerScope === owners.scope
        ) {
          remember(owner);
          notifyReady(subject.sessionKey);
          request.respond(true, old);
          return;
        }
        if ((old?.generation ?? 0) >= Number.MAX_SAFE_INTEGER) throw new Error(DENIED);
        const next: SessionPolicyOwnerReceipt = {
          ...subject,
          version: 1,
          id: old?.id ?? randomUUID(),
          generation: (old?.generation ?? 0) + 1,
          owner: {
            pluginId: owner.pluginId,
            registrationId: owner.registrationId,
            providerScope: owners.scope,
          },
        };
        owner.assertCurrent();
        store.write(next);
        remember(owner);
        notifyReady(subject.sessionKey);
        request.respond(true, next);
      } catch {
        request.respond(false, undefined, { code: 'UNAVAILABLE', message: DENIED });
      }
    },
    { scope: 'operator.admin', profileAccess: 'independent' },
  );

  const capturedRunCurrent = (
    ctx: { sessionKey?: string; sessionId?: string; runId?: string },
    receipt: SessionPolicyOwnerReceipt | undefined,
  ) => {
    const key = runKey(ctx);
    const run = key && runs.get(key);
    if (!run || run.retired) return false;
    const persisted = runStore.read(run);
    return !!(
      persisted.capture &&
      !persisted.retired &&
      receipt &&
      live() &&
      run.lease &&
      run.lease === readSessionPolicyOwner(stateDir, receipt) &&
      ctx.sessionId === receipt.sessionId &&
      run.generation === receipt.generation &&
      run.lifecycleRevision === receipt.lifecycleRevision &&
      run.owner?.registrationId === receipt.owner.registrationId &&
      run.owner.pluginId === receipt.owner.pluginId &&
      run.owner.providerScope === receipt.owner.providerScope &&
      persisted.capture.generation === run.generation &&
      persisted.capture.lifecycleRevision === run.lifecycleRevision &&
      persisted.capture.owner?.registrationId === run.owner.registrationId &&
      persisted.capture.owner.pluginId === run.owner.pluginId &&
      persisted.capture.owner.providerScope === run.owner.providerScope &&
      nativeExact(receipt)
    );
  };
  // This public hook is an observation, never a grant. A missing observation
  // stays denied; rebinding a new policy owner cannot revive an older run.
  api.on(
    'before_prompt_build',
    (_event, ctx) => {
      if (!ctx.sessionKey) return;
      const value = readPolicy(ctx.sessionKey);
      if (!value.present) return;
      const key = runKey(ctx);
      if (!key || runs.has(key) || runs.size >= SESSION_POLICY_OWNER_RUN_CAPACITY) return;
      const identity = runIdentity(ctx)!;
      const receipt = value.receipt;
      const lease = receipt && live() && ctx.sessionId === receipt.sessionId && nativeExact(receipt)
        ? readSessionPolicyOwner(stateDir, receipt)
        : undefined;
      const capture: SessionPolicyRunCapture = {
        ...identity,
        version: 1,
        lifecycleRevision: receipt?.lifecycleRevision ?? null,
        generation: receipt?.generation ?? 0,
        owner: receipt?.owner ?? null,
        retired: !lease,
      };
      try {
        const persisted = runStore.capture(capture);
        // Only the registration which recorded the first observation owns its live lease.
        const observed: ObservedRun = {
          ...(persisted.capture ?? capture),
          retired: !lease || !persisted.recorded || persisted.retired,
        };
        runs.set(key, observed);
        if (!observed.retired && lease) {
          observed.lease = lease;
          observed.unsubscribeOwner = lease.onRetire(() => retireRun(identity));
        }
      } catch {
        runs.set(key, { ...capture, retired: true });
      }
    },
    { priority: SESSION_POLICY_OWNER_CAPTURE_PRIORITY },
  );
  api.on('before_agent_run', (_event, ctx) => {
    if (!ctx.sessionKey) return;
    const value = readPolicy(ctx.sessionKey);
    if (!value.present) return;
    const identity = runIdentity(ctx);
    try {
      // Read the prior observation only. Passing this negative gate grants
      // neither model submission nor tools and never records execution start.
      if (capturedRunCurrent(ctx, value.receipt)) return;
    } catch {
      // Native identity or durable capture uncertainty remains fail-closed.
    }
    if (identity) retireRun(identity);
    return { outcome: 'block', reason: DENIED };
  });
  api.registerTrustedToolPolicy({
    id: SESSION_POLICY_OWNER_POLICY,
    description: 'Keep enrolled native subjects inert without their current proven policy owner.',
    evaluate(_event, ctx) {
      if (!ctx.sessionKey) return;
      const value = readPolicy(ctx.sessionKey);
      if (!value.present) return;
      const key = runKey(ctx);
      const run = key && runs.get(key);
      const identity = runIdentity(ctx);
      if (capturedRunCurrent(ctx, value.receipt)) return;
      if (identity) retireRun(identity);
      return {
        allow: false,
        reason:
          !run && runs.size >= SESSION_POLICY_OWNER_RUN_CAPACITY
            ? 'The session policy run registry is full; restart the Gateway before new managed turns.'
            : DENIED,
      };
    },
  });
  const off = api.runtime.events.onAgentEvent(event => {
    if (
      event.stream !== 'lifecycle' ||
      event.data.executionSettled !== true ||
      !['end', 'error'].includes(String(event.data.phase))
    )
      return;
    const identity = runIdentity(event);
    if (identity && readPolicy(identity.sessionKey).present) retireRun(identity);
  });
  const unregisterReader = registerSessionPolicyOwnerReader(stateDir, owners.scope, readEnrolledOwner);
  api.lifecycle.onDispose?.(() => {
    retired = true;
    unregisterReader();
    for (const run of runs.values()) retireRun(run);
    for (const callbacks of [...readiness.values()]) for (const check of [...callbacks]) check();
    off();
  });
  return { inspect };
}
