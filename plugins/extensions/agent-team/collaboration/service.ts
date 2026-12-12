import { randomUUID } from 'node:crypto';

import { AgentExecutionUseCase } from '@app-plugin/sdk/agent-execution';
import { createSessionPolicyOwnerClient } from '@runtime-services/sdk/session-policy-owner-client';
import type { OpenClawPluginApi, OpenClawPluginGatewayEvents } from 'openclaw/plugin-sdk/core';
import { isAcpSessionKey, isSubagentSessionKey } from 'openclaw/plugin-sdk/routing';
import { captureSessionEntryCurrentCheckAsync } from 'openclaw/plugin-sdk/session-binding-runtime';
import { getSessionEntryAsync, type SessionEntry } from 'openclaw/plugin-sdk/session-store-runtime';
import { createSessionVisibilityChecker } from 'openclaw/plugin-sdk/session-visibility';
import { Type } from 'typebox';

import type { CollaborationHandoffRouting } from '../contracts/collaboration';
import { type CollaborationSourceSafety,parseCollaborationSourceSafety } from '../contracts/collaborationSourceSafety';
import { DISCUSSION_HOST_PREPARATION_TIMEOUT_MS } from '../contracts/teamDiscussion';
import { hasUnsupportedDiscussionSourcePolicy } from '../discussion/discussion-source-policy';
import { appendCollaborationHandoff, isCollaborationHandoffRouting } from '../prompt/collaborationHandoffPrompt';
import { CollaborationCallError, collaborationCallFailure } from './call-failure';
import { CollaborationRunSources } from './run-source-safety';
import { assertNativeTeamRuntime } from './runtime-admission';
import { assertSimpleCollaborationSourceSafety } from './source-safety';
import { type CollaborationSourceSubject,CollaborationSourceSubjects } from './source-subjects';

const managed = (key?: string): key is string => Boolean(key && /^agent:[^:]+:justdo:[^:]+$/.test(key));
const DISCUSSION = 'team_discussion';
const CREATE = 'assistants_create';
const ASSISTANTS = 'task_assistants';
const DISCUSSION_ACTIONS = ['create', 'send', 'read', 'stop', 'configure'];
const HOST_REQUEST_TIMEOUT_MS = 8000;
const HOST_PREPARATION_TIMEOUT_MS = 60000;
const GATEWAY_PREPARATION_TIMEOUT_MS = 75000;
const DISCUSSION_GATEWAY_PREPARATION_TIMEOUT_MS = 255000;
const PREPARATION_OPERATIONS = new Set(['create', 'discussion', 'ensure']);
const isDiscussionPreparation = (payload: Record<string, unknown>) => payload.operation === 'discussion' &&
  !!payload.input && typeof payload.input === 'object' && !Array.isArray(payload.input) &&
  ['create', 'send'].includes(String((payload.input as Record<string, unknown>).action));
// Native outcomes can arrive after recovery. This identity grants no access
// and outlives the 60-second send grant.
const NATIVE_RECEIPT_TTL_MS = 10 * 60 * 1000;
// The locked SDK reports an admission deadline as an error without sentBeforeError.
const NATIVE_SEND_ADMISSION_TIMEOUT =
  'sessions_send timed out; the message may have been accepted. Inspect the target before retrying.';
const targetPolicyFields = [
  'agentRuntimeOverride', 'modelOverride', 'providerOverride', 'authProfileOverride',
  'permissionMode', 'sessionRoot', 'acp',
] as const satisfies readonly (keyof SessionEntry)[];
const targetPolicy = (entry?: SessionEntry) => entry && JSON.stringify([
  entry.sessionId, entry.lifecycleRevision, ...targetPolicyFields.map(field => entry[field]),
]);

export function registerCollaborationService(api: OpenClawPluginApi): void {
  const assertGatewayCaller = (signal?: AbortSignal, hasCurrentClientAuthority?: () => boolean) => {
    signal?.throwIfAborted();
    if (hasCurrentClientAuthority?.() === false) throw new Error('Collaboration caller changed.');
  };
  const nativeCalls = new Map<
    string,
    {
      deliveryId: string;
      target: string;
      expectedSessionId: string;
      runId: string;
      expiresAt: number;
      sourceSafety?: CollaborationSourceSafety;
    }
  >();
  const delegatedSources = new CollaborationRunSources();
  const sourceSubjects = new CollaborationSourceSubjects(api.runtime.state.resolveStateDir());
  const policyOwner = createSessionPolicyOwnerClient(api);
  const ownerReceipts = new Map<string, { id: string; generation: number }>();
  const ownerPreparations = new Map<string, Promise<void>>();
  const assertSubjectCurrent = async (subject: CollaborationSourceSubject) => {
    const row = await getSessionEntryAsync({ sessionKey: subject.sessionKey, readConsistency: 'latest' });
    if (!row || row.sessionId !== subject.sessionId || row.lifecycleRevision !== subject.lifecycleRevision ||
        row.agentRuntimeOverride !== subject.runtimeId || `${row.providerOverride}/${row.modelOverride}` !== subject.modelRef ||
        row.sessionRoot !== subject.sessionRoot || row.permissionMode !== 'full' || row.archivedAt !== undefined)
      throw new Error('teamCollaborationSourcePolicyUnsupported');
  };
  const assertSubjectSource = async (subject: CollaborationSourceSubject) => {
    await assertSubjectCurrent(subject);
    const ceiling = await assertSimpleCollaborationSourceSafety(api, subject.source.sessionKey);
    if (ceiling.sessionId !== subject.source.sessionId || ceiling.lifecycleRevision !== subject.source.lifecycleRevision)
      throw new Error('teamCollaborationSourcePolicyUnsupported');
    return ceiling;
  };
  const enrollSubjectOwner = async (subject: CollaborationSourceSubject, allowInitialEnrollment = false) => {
    const key = JSON.stringify(subject);
    const existing = ownerPreparations.get(key);
    if (existing) return existing;
    const generation = serviceGeneration;
    const assertCurrent = async () => {
      if (!emit || generation !== serviceGeneration || api.lifecycle.signal?.aborted !== false)
        throw new Error('teamCollaborationSourcePolicyUnsupported');
      await assertSubjectSource(subject);
      if (!emit || generation !== serviceGeneration || api.lifecycle.signal?.aborted !== false)
        throw new Error('teamCollaborationSourcePolicyUnsupported');
    };
    const operation = (async () => {
      await assertCurrent();
      if (!policyOwner.isCurrent() && !await policyOwner.bind()) throw new Error('teamCollaborationSourcePolicyUnsupported');
      await assertCurrent();
      const snapshot = await policyOwner.inspect({ sessionKey: subject.sessionKey, sessionId: subject.sessionId,
        lifecycleRevision: subject.lifecycleRevision });
      await assertCurrent();
      if (snapshot.state === 'unknown' || (snapshot.state === 'unmanaged' && !allowInitialEnrollment) ||
          (snapshot.state !== 'unmanaged' && snapshot.receipt.owner.pluginId !== api.id))
        throw new Error('teamCollaborationSourcePolicyUnsupported');
      const cached = ownerReceipts.get(subject.sessionKey);
      if (snapshot.state === 'active' && cached?.id === snapshot.receipt.id && cached.generation === snapshot.generation) return;
      const receipt = await policyOwner.enroll({ sessionKey: subject.sessionKey, sessionId: subject.sessionId,
        lifecycleRevision: subject.lifecycleRevision, expectedGeneration: snapshot.generation });
      await assertCurrent();
      if (receipt.owner.pluginId !== api.id || receipt.sessionKey !== subject.sessionKey ||
          receipt.sessionId !== subject.sessionId || receipt.lifecycleRevision !== subject.lifecycleRevision)
        throw new Error('teamCollaborationSourcePolicyUnsupported');
      ownerReceipts.set(subject.sessionKey, { id: receipt.id, generation: receipt.generation });
    })();
    ownerPreparations.set(key, operation);
    try { await operation; }
    finally { if (ownerPreparations.get(key) === operation) ownerPreparations.delete(key); }
  };
  let removeRunEvents: (() => void) | undefined;
  const hookCalls: typeof nativeCalls = new Map();
  // Keep the admitted receipt identity after revoking send access so a native
  // outcome cannot name an unrelated delivery or regain a send grant.
  const admittedCalls = new Map<
    string,
    {
      deliveryId: string;
      runId: string;
      target: string;
      expiresAt: number;
      expectedSessionId: string;
      sourceSafety?: CollaborationSourceSafety;
      reporting?: true;
    }
  >();
  let serviceGeneration = 0;
  let removeAccess: (() => void) | undefined;
  const registerAccess = () =>
    createSessionVisibilityChecker.registerScopedAccessProvider((request: {
      action: string; requesterSessionKey: string; targetSessionKey: string;
    }) => {
      if (request.action !== 'send') return;
      const active = [...nativeCalls.entries()].find(
        ([key, call]) =>
          key.startsWith(`${request.requesterSessionKey}|`) &&
          call.target === request.targetSessionKey &&
          call.expiresAt > Date.now(),
      );
      if (!active) return;
      return { expectedSessionId: active[1].expectedSessionId };
    });
  let emit: OpenClawPluginGatewayEvents['emit'] | undefined;
  // Gateway methods own this state. Hook and tool factories may use different plugin instances.
  const calls = new Map<string, { runId: string; expiresAt: number }>();
  const pending = new Map<
    string,
    { resolve: (result: unknown) => void; timer: ReturnType<typeof setTimeout> }
  >();
  const requestHost = (payload: Record<string, unknown>): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (!emit) return reject(new Error('Collaboration service unavailable.'));
      const requestId = randomUUID();
      const timeoutMs = isDiscussionPreparation(payload) ? DISCUSSION_HOST_PREPARATION_TIMEOUT_MS : PREPARATION_OPERATIONS.has(String(payload.operation))
        ? HOST_PREPARATION_TIMEOUT_MS
        : HOST_REQUEST_TIMEOUT_MS;
      const expiresAt = Date.now() + timeoutMs;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error('Collaboration host did not respond.'));
      }, timeoutMs);
      pending.set(requestId, { resolve, timer });
      try {
        // The host must stop native preparation before this request expires; a late
        // completion must not dispatch work after the model has received a timeout.
        emit('requested', { ...payload, requestId, expiresAt }, { scope: 'operator.read' });
      } catch (error) {
        clearTimeout(timer);
        pending.delete(requestId);
        reject(error);
      }
    });
  const rpc = async (method: string, params: Record<string, unknown>) => {
    try {
      return await api.runtime.gateway.request(method, params, {
        scopes: ['operator.admin', 'operator.read', 'operator.write'],
        ...(PREPARATION_OPERATIONS.has(String(params.operation))
          ? { timeoutMs: isDiscussionPreparation(params) ? DISCUSSION_GATEWAY_PREPARATION_TIMEOUT_MS : GATEWAY_PREPARATION_TIMEOUT_MS }
          : {}),
      });
    } catch (error) {
      const failure = collaborationCallFailure(error);
      api.logger.warn(
        `[AgentTeam] native RPC failed method=${method} reason=${failure.reason} reference=${failure.reference}`,
      );
      throw new CollaborationCallError(method, error);
    }
  };
  api.registerService({
    id: 'agent-team',
    start(ctx) {
      if (!api.lifecycle.signal || api.lifecycle.signal.aborted)
        throw new Error('Agent Team registration is no longer current.');
      removeAccess ??= registerAccess();
      removeRunEvents ??= api.runtime.events.onAgentEvent(event => {
        if (event.stream === 'lifecycle' && event.data.executionSettled === true &&
            ['end', 'error'].includes(String(event.data.phase))) delegatedSources.retire(event);
      });
      emit = ctx.gatewayEvents?.emit;
    },
    stop() {
      serviceGeneration += 1;
      removeAccess?.();
      removeAccess = undefined;
      nativeCalls.clear();
      delegatedSources.stop();
      ownerReceipts.clear();
      ownerPreparations.clear();
      removeRunEvents?.();
      removeRunEvents = undefined;
      hookCalls.clear();
      admittedCalls.clear();
      emit = undefined;
      calls.clear();
      for (const item of pending.values()) {
        clearTimeout(item.timer);
        item.resolve({ error: 'Collaboration stopped.' });
      }
      pending.clear();
    },
  });
  api.registerGatewayMethod(
    'collaboration.resolve',
    ({ params, respond }) => {
      const item = typeof params.requestId === 'string' ? pending.get(params.requestId) : undefined;
      if (!item) {
        respond(true, { stale: true });
        return;
      }
      pending.delete(params.requestId as string);
      clearTimeout(item.timer);
      item.resolve(params.result);
      respond(true, { ok: true });
    },
    { scope: 'operator.write' },
  );
  api.registerGatewayMethod(
    'collaboration.health',
    ({ respond }) => respond(true, { version: 2 }),
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    'collaboration.reserveSubject',
    async ({ params, respond }) => {
      try {
        const generation = serviceGeneration;
        if (!emit || !managed(params.sessionKey as string) || typeof params.sessionId !== 'string' ||
            !(params.lifecycleRevision === null || typeof params.lifecycleRevision === 'string') ||
            typeof params.runtimeId !== 'string' || ['openclaw', 'auto', 'default'].includes(params.runtimeId) ||
            typeof params.modelRef !== 'string' || typeof params.sessionRoot !== 'string' ||
            typeof params.allowCreate !== 'boolean' ||
            Object.keys(params).some(key => !['sessionKey', 'sessionId', 'lifecycleRevision', 'runtimeId',
              'modelRef', 'sessionRoot', 'sourceSafety', 'allowCreate'].includes(key)))
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        const safety = parseCollaborationSourceSafety(params.sourceSafety);
        await assertSimpleCollaborationSourceSafety(api, safety.sessionKey, safety);
        const subject: CollaborationSourceSubject = { version: 1, sessionKey: params.sessionKey as string,
          sessionId: params.sessionId, lifecycleRevision: params.lifecycleRevision, runtimeId: params.runtimeId,
          modelRef: params.modelRef, sessionRoot: params.sessionRoot,
          source: { sessionKey: safety.sessionKey, sessionId: safety.sessionId, lifecycleRevision: safety.lifecycleRevision } };
        await assertSubjectCurrent(subject);
        const previous = sourceSubjects.read(subject.sessionKey);
        if ((!previous && !params.allowCreate) || (previous && JSON.stringify(previous) !== JSON.stringify(subject)))
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        if (!previous) {
          if (!policyOwner.isCurrent() && !await policyOwner.bind()) throw new Error('teamCollaborationSourcePolicyUnsupported');
          const priorOwner = await policyOwner.inspect({ sessionKey: subject.sessionKey, sessionId: subject.sessionId,
            lifecycleRevision: subject.lifecycleRevision });
          if (priorOwner.state !== 'unmanaged') throw new Error('teamCollaborationSourcePolicyUnsupported');
        }
        if (!emit || generation !== serviceGeneration || api.lifecycle.signal?.aborted !== false)
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        await assertSimpleCollaborationSourceSafety(api, safety.sessionKey, safety);
        if (!emit || generation !== serviceGeneration || api.lifecycle.signal?.aborted !== false)
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        const created = sourceSubjects.reserve(subject);
        await enrollSubjectOwner(subject, created);
        if (!emit || generation !== serviceGeneration || api.lifecycle.signal?.aborted !== false)
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        await assertSimpleCollaborationSourceSafety(api, safety.sessionKey, safety);
        await assertSubjectCurrent(subject);
        if (!emit || generation !== serviceGeneration || api.lifecycle.signal?.aborted !== false)
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        delegatedSources.reserveSubject(subject.sessionKey, subject.sessionId);
        respond(true, { sessionKey: subject.sessionKey, sessionId: subject.sessionId, lifecycleRevision: subject.lifecycleRevision });
      } catch { respond(false, undefined, { code: 'invalid_request', message: 'teamCollaborationSourcePolicyUnsupported' }); }
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod(
    'collaboration.reconcileSubject',
    async ({ params, respond }) => {
      try {
        const generation = serviceGeneration;
        if (!emit || !managed(params.sessionKey as string) || typeof params.sessionId !== 'string')
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        if (!policyOwner.isCurrent() && !await policyOwner.bind())
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        if (!emit || generation !== serviceGeneration || api.lifecycle.signal?.aborted !== false)
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        const native = await getSessionEntryAsync({ sessionKey: params.sessionKey as string, readConsistency: 'latest' });
        if (!native || native.sessionId !== params.sessionId) throw new Error('teamCollaborationSourcePolicyUnsupported');
        const subject = sourceSubjects.read(params.sessionKey as string);
        if (subject) await enrollSubjectOwner(subject);
        else {
          const snapshot = await policyOwner.inspect({ sessionKey: params.sessionKey as string, sessionId: params.sessionId,
            lifecycleRevision: native.lifecycleRevision ?? null });
          if (snapshot.state === 'unknown' || (snapshot.state !== 'unmanaged' && snapshot.receipt.owner.pluginId === api.id))
            throw new Error('teamCollaborationSourcePolicyUnsupported');
        }
        if (!emit || generation !== serviceGeneration || api.lifecycle.signal?.aborted !== false)
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        respond(true, { ok: true });
      } catch { respond(false, undefined, { code: 'invalid_request', message: 'teamCollaborationSourcePolicyUnsupported' }); }
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod('collaboration.reconcileSubjects', async ({ respond }) => {
    const generation = serviceGeneration;
    try {
      if (!emit || api.lifecycle.signal?.aborted !== false || !await policyOwner.bind())
        throw new Error('teamCollaborationSourcePolicyUnsupported');
      for (const subject of sourceSubjects.list()) {
        if (!emit || generation !== serviceGeneration || api.lifecycle.signal?.aborted !== false)
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        try { await enrollSubjectOwner(subject); }
        catch { api.logger.warn('[AgentTeam] Existing subject remains fenced after source reconciliation.'); }
      }
      if (!emit || generation !== serviceGeneration || api.lifecycle.signal?.aborted !== false)
        throw new Error('teamCollaborationSourcePolicyUnsupported');
      respond(true, { ok: true });
    } catch { respond(false, undefined, { code: 'invalid_request', message: 'teamCollaborationSourcePolicyUnsupported' }); }
  }, { scope: 'operator.admin', profileAccess: 'independent' });
  api.on('gateway_start', async () => {
    try {
      if (api.lifecycle.signal?.aborted !== false || !api.lifecycle.runInBackgroundContext) return;
      await api.lifecycle.runInBackgroundContext(() => rpc('collaboration.reconcileSubjects', {}));
    } catch { api.logger.warn('[AgentTeam] Subject classification is unavailable; prior subjects remain fenced.'); }
  });
  api.registerGatewayMethod(
    'collaboration.sourceSafety',
    async ({ params, respond, signal, hasCurrentClientAuthority }) => {
      const generation = serviceGeneration;
      try {
        assertGatewayCaller(signal, hasCurrentClientAuthority);
        if (!emit || typeof params.sessionKey !== 'string' ||
            Object.keys(params).some(key => !['sessionKey', 'expected'].includes(key)))
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        const expected = params.expected === undefined ? undefined : parseCollaborationSourceSafety(params.expected);
        const ceiling = await assertSimpleCollaborationSourceSafety(api, params.sessionKey, expected);
        assertGatewayCaller(signal, hasCurrentClientAuthority);
        if (!emit || generation !== serviceGeneration) throw new Error('teamCollaborationSourcePolicyUnsupported');
        respond(true, ceiling);
      } catch {
        respond(false, undefined, { code: 'invalid_request', message: 'teamCollaborationSourcePolicyUnsupported' });
      }
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    'collaboration.bindRunSource',
    async ({ params, respond, signal, hasCurrentClientAuthority }) => {
      if (!emit || !managed(params.sessionKey as string) || !managed(params.sourceSessionKey as string) ||
          typeof params.sessionId !== 'string' || !params.sessionId || params.sessionId.length > 256 ||
          typeof params.runId !== 'string' || !params.runId || params.runId.length > 256) {
        respond(false, undefined, { code: 'invalid_request', message: 'teamCollaborationSourcePolicyUnsupported' });
        return;
      }
      const external = async (key: string) => {
        const entry = await getSessionEntryAsync({ sessionKey: key, readConsistency: 'latest' });
        return !!entry?.agentRuntimeOverride && !['openclaw', 'auto', 'default'].includes(entry.agentRuntimeOverride);
      };
      const generation = serviceGeneration;
      try {
        assertGatewayCaller(signal, hasCurrentClientAuthority);
        const externalRun = await external(params.sessionKey as string) ||
          await external(params.sourceSessionKey as string);
        assertGatewayCaller(signal, hasCurrentClientAuthority);
        if (!emit || generation !== serviceGeneration || api.lifecycle.signal?.aborted !== false)
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        delegatedSources.bind({ sessionKey: params.sessionKey as string, sessionId: params.sessionId,
          runId: params.runId, sourceSessionKey: params.sourceSessionKey as string }, admittedCalls, externalRun);
        respond(true, { ok: true });
      } catch {
        respond(false, undefined, { code: 'invalid_request', message: 'teamCollaborationSourcePolicyUnsupported' });
      }
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod(
    'collaboration.checkRunSource',
    async ({ params, respond, signal, hasCurrentClientAuthority }) => {
      let stage = 'identity';
      const generation = serviceGeneration;
      const assertServiceCurrent = () => {
        assertGatewayCaller(signal, hasCurrentClientAuthority);
        if (!emit || generation !== serviceGeneration || api.lifecycle.signal?.aborted !== false)
          throw new Error('teamCollaborationSourcePolicyUnsupported');
      };
      try {
        assertServiceCurrent();
        if (!emit || !managed(params.sessionKey as string) || typeof params.sessionId !== 'string' ||
            typeof params.runId !== 'string') throw new Error('teamCollaborationSourcePolicyUnsupported');
        const identity = { sessionKey: params.sessionKey as string, sessionId: params.sessionId, runId: params.runId };
        const subject = sourceSubjects.read(identity.sessionKey);
        const native = await getSessionEntryAsync({ sessionKey: identity.sessionKey, readConsistency: 'latest' });
        assertServiceCurrent();
        if (!native || native.sessionId !== identity.sessionId)
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        if (!subject && !delegatedSources.has(identity) && !native.acp &&
            [native.agentRuntimeOverride, native.agentHarnessId].every(id =>
              !id || ['openclaw', 'auto', 'default'].includes(id))) {
          respond(true, { managed: false });
          return;
        }
        if (!policyOwner.isCurrent() && !await policyOwner.bind())
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        const ownership = await policyOwner.inspect({ sessionKey: identity.sessionKey, sessionId: identity.sessionId,
          lifecycleRevision: native.lifecycleRevision ?? null });
        assertServiceCurrent();
        if (!emit || ownership.state === 'unknown' ||
            JSON.stringify(sourceSubjects.read(identity.sessionKey)) !== JSON.stringify(subject) ||
            (!subject && ownership.state !== 'unmanaged' && ownership.receipt.owner.pluginId === api.id) ||
            (subject && (ownership.state !== 'active' || ownership.receipt.owner.pluginId !== api.id)))
          throw new Error('teamCollaborationSourcePolicyUnsupported');
        if (subject) {
          await assertSubjectCurrent(subject);
          assertServiceCurrent();
          if (subject.sessionId !== identity.sessionId) throw new Error('teamCollaborationSourcePolicyUnsupported');
          delegatedSources.reserveSubject(subject.sessionKey, subject.sessionId);
          if (delegatedSources.isRetired(identity)) throw new Error('teamCollaborationSourcePolicyUnsupported');
          if (!delegatedSources.read(identity).managed || !('sourceSafety' in delegatedSources.read(identity))) {
            const ceiling = await assertSubjectSource(subject);
            assertServiceCurrent();
            delegatedSources.bindCeiling(identity, ceiling);
          }
        } else if (!delegatedSources.has(identity)) { respond(true, { managed: false }); return; }
        const record = delegatedSources.read(identity);
        if (!record.managed) { respond(true, { managed: false }); return; }
        stage = 'incoming-claim';
        if (!record.sourceSafety) throw new Error('teamCollaborationSourcePolicyUnsupported');
        stage = 'current-producer';
        await assertNativeTeamRuntime(api, identity, delegatedSources.isDelegated(identity)
          ? AgentExecutionUseCase.Collaboration : AgentExecutionUseCase.Conversation);
        if (subject) {
          await assertSubjectCurrent(subject);
          if (JSON.stringify(sourceSubjects.read(identity.sessionKey)) !== JSON.stringify(subject))
            throw new Error('teamCollaborationSourcePolicyUnsupported');
        }
        stage = 'source-policy-after';
        await assertSimpleCollaborationSourceSafety(api, record.sourceSafety.sessionKey, record.sourceSafety);
        assertServiceCurrent();
        const current = delegatedSources.read(identity);
        if (!current.managed || !current.sourceSafety) throw new Error('teamCollaborationSourcePolicyUnsupported');
        respond(true, { managed: true, active: true });
      } catch {
        api.logger.warn(`[AgentTeam] delegated source safety rejected stage=${stage}`);
        delegatedSources.retire({ sessionKey: typeof params.sessionKey === 'string' ? params.sessionKey : undefined,
          sessionId: typeof params.sessionId === 'string' ? params.sessionId : undefined,
          runId: typeof params.runId === 'string' ? params.runId : undefined });
        respond(false, undefined, { code: 'invalid_request', message: 'teamCollaborationSourcePolicyUnsupported' });
      }
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    'collaboration.release',
    ({ params, respond }) => {
      const key = `${params.sessionKey}|${params.toolCallId}`;
      const call = nativeCalls.get(key);
      if (call?.runId === params.runId) nativeCalls.delete(key);
      const bindingKey = `${params.sessionKey}:${params.toolCallId}`;
      if (calls.get(bindingKey)?.runId === params.runId) calls.delete(bindingKey);
      respond(true, { ok: true });
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod(
    'collaboration.bind',
    ({ params, respond }) => {
      if (!emit) {
        respond(false, undefined, {
          code: 'invalid_request',
          message: 'Collaboration service unavailable.',
        });
        return;
      }
      if (
        typeof params.sessionKey !== 'string' ||
        !managed(params.sessionKey) ||
        typeof params.toolCallId !== 'string' ||
        !params.toolCallId ||
        params.toolCallId.length > 256 ||
        typeof params.runId !== 'string' ||
        !params.runId ||
        params.runId.length > 256
      ) {
        respond(false, undefined, {
          code: 'invalid_request',
          message: 'Missing native call identity.',
        });
        return;
      }
      for (const [key, call] of calls) if (call.expiresAt < Date.now()) calls.delete(key);
      const key = `${params.sessionKey}:${params.toolCallId}`;
      if (calls.has(key) || calls.size >= 512) {
        respond(false, undefined, {
          code: 'invalid_request',
          message: 'Native call identity is already bound.',
        });
        return;
      }
      calls.set(key, { runId: params.runId, expiresAt: Date.now() + 30000 });
      respond(true, { ok: true });
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod(
    'collaboration.dispatch',
    async ({ params, respond, signal, hasCurrentClientAuthority }) => {
      let targetProof: Awaited<ReturnType<typeof captureSessionEntryCurrentCheckAsync>> | undefined;
      try {
        if (typeof params.sessionKey !== 'string' || !managed(params.sessionKey))
          throw new Error('Invalid collaboration session.');
        if (params.operation === 'members') {
          respond(true, await requestHost({ operation: 'members', sessionKey: params.sessionKey }));
          return;
        }
        if (
          ![
            'create',
            'discussion',
            'ensure',
            'seal',
            'review',
            'native-send',
            'native-result',
          ].includes(String(params.operation)) ||
          typeof params.toolCallId !== 'string'
        )
          throw new Error('Invalid collaboration operation.');
        const key = `${params.sessionKey}:${params.toolCallId}`;
        const identity = calls.get(key);
        calls.delete(key);
        if (!identity || identity.expiresAt < Date.now())
          throw new Error('The native tool call is no longer active.');
        const generation = serviceGeneration;
        const assertCurrent = () => {
          assertGatewayCaller(signal, hasCurrentClientAuthority);
          if (!emit || generation !== serviceGeneration) throw new Error('Collaboration stopped.');
        };
        assertCurrent();
        const nativeResult = params.operation === 'native-result';
        const entry = nativeResult ? undefined : await getSessionEntryAsync({
          sessionKey: params.sessionKey,
          readConsistency: 'latest',
        });
        if (!entry && !nativeResult)
          throw new Error('The native tool call is no longer active.');
        if (!nativeResult) assertCurrent();
        const callKey = `${params.sessionKey}|${params.toolCallId}`;
        const input = params.input as Record<string, unknown> | undefined;
        const isCleanup = nativeResult ||
          (params.operation === 'discussion' && ['read', 'stop'].includes(String(input?.action)));
        const runtimeEvidence = isCleanup ? undefined : await assertNativeTeamRuntime(api, {
          sessionKey: params.sessionKey,
          sessionId: entry?.sessionId,
          runId: identity.runId,
        }, ['ensure', 'create', 'discussion'].includes(String(params.operation))
          ? AgentExecutionUseCase.Organizer : AgentExecutionUseCase.Collaboration, entry);
        if (
          params.operation === 'discussion' &&
          ['create', 'send', 'configure'].includes(String(input?.action)) &&
          hasUnsupportedDiscussionSourcePolicy(entry)
        )
          throw new Error('teamDiscussionSourcePolicyUnsupported');
        assertCurrent();
        if (nativeResult) {
          const admitted = admittedCalls.get(callKey);
          if (
            !admitted ||
            admitted.reporting ||
            admitted.expiresAt <= Date.now() ||
            admitted.runId !== identity.runId ||
            admitted.deliveryId !== input?.deliveryId ||
            admitted.target !== input?.targetSessionKey
          )
            throw new Error('The native collaboration receipt is no longer active.');
          nativeCalls.delete(callKey);
          // A recipient may enter its prompt while the result's target lookup
          // is pending. It can claim the receipt, while send access is closed.
          admitted.reporting = true;
          try {
            if (admitted.sourceSafety && typeof input?.runId === 'string' && input.runId &&
                ['accepted', 'ok', 'timeout', 'no_reply'].includes(String(input.status))) {
              let target: SessionEntry | undefined;
              try { target = await getSessionEntryAsync({ sessionKey: admitted.target, readConsistency: 'latest' }); }
              catch { /* The outcome receipt is independent of the new source binding. */ }
              assertCurrent();
              if (admittedCalls.get(callKey) === admitted && admitted.expiresAt > Date.now() &&
                  target?.sessionId === admitted.expectedSessionId)
                delegatedSources.bindAccepted({ sessionKey: admitted.target, sessionId: admitted.expectedSessionId,
                  runId: input.runId, sourceSessionKey: params.sessionKey }, admitted.sourceSafety);
            }
          } finally {
            if (admittedCalls.get(callKey) === admitted) admittedCalls.delete(callKey);
          }
        }
        // Admission and the scoped provider must share the Gateway-owned map:
        // execution hooks can be materialized in another plugin registration.
        const target =
          params.operation === 'native-send' && typeof input?.sessionKey === 'string'
            ? input.sessionKey
            : undefined;
        const targetEntry = target
          ? await getSessionEntryAsync({
              sessionKey: target,
              readConsistency: 'latest',
            })
          : undefined;
        const expectedTargetPolicy = targetPolicy(targetEntry);
        const expectedSessionId = targetEntry?.sessionId;
        if (params.operation === 'native-send' && !expectedSessionId)
          throw new Error('Collaboration target is unavailable.');
        assertCurrent();
        if (!nativeResult && identity.expiresAt < Date.now()) throw new Error('The native tool call is no longer active.');
        const result = (await requestHost({
          operation: params.operation,
          sessionKey: params.sessionKey,
          sourceRunId: identity.runId,
          toolCallId: params.toolCallId,
          input,
          ...(runtimeEvidence ? { runtimeEvidence } : {}),
        })) as { error?: string; deliveryId?: string; sessionKey?: string; routing?: unknown;
          sourceSafety?: CollaborationSourceSafety };
        assertCurrent();
        if (params.operation === 'native-send' && !result.error) {
          if (!target || !result.deliveryId || result.sessionKey !== target || !expectedSessionId)
            throw new Error('Invalid collaboration admission.');
          if (!isCollaborationHandoffRouting(result.routing, params.sessionKey, target))
            throw new Error('Invalid collaboration routing context.');
          targetProof = await captureSessionEntryCurrentCheckAsync({
            agentId: target.split(':')[1], sessionKey: target,
            // The SDK uses the full row when explicit fields are requested.
            fields: targetPolicyFields as Parameters<typeof captureSessionEntryCurrentCheckAsync>[0]['fields'],
            errorMessage: 'The collaboration recipient execution binding changed.',
          });
          if (targetPolicy(targetProof.entry) !== expectedTargetPolicy)
            throw new Error('The collaboration recipient execution binding changed.');
          assertCurrent();
          const safety = result.sourceSafety && parseCollaborationSourceSafety(result.sourceSafety);
          if (safety) {
            if (safety.sessionKey !== result.routing.organizerSessionKey) throw new Error('teamCollaborationSourcePolicyUnsupported');
            await assertSimpleCollaborationSourceSafety(api, safety.sessionKey, safety);
          } else if (runtimeEvidence?.runtimeId !== 'openclaw' ||
              (targetEntry?.agentRuntimeOverride && !['openclaw', 'auto', 'default'].includes(targetEntry.agentRuntimeOverride)))
            throw new Error('teamCollaborationSourcePolicyUnsupported');
          let externalSubject = false;
          if (targetEntry?.agentRuntimeOverride && !['openclaw', 'auto', 'default'].includes(targetEntry.agentRuntimeOverride)) {
            if (!safety || !(targetEntry.lifecycleRevision === null || typeof targetEntry.lifecycleRevision === 'string') || !targetEntry.sessionRoot)
              throw new Error('teamCollaborationSourcePolicyUnsupported');
            const subject: CollaborationSourceSubject = { version: 1, sessionKey: target, sessionId: expectedSessionId,
              lifecycleRevision: targetEntry.lifecycleRevision, runtimeId: targetEntry.agentRuntimeOverride,
              modelRef: `${targetEntry.providerOverride}/${targetEntry.modelOverride}`, sessionRoot: targetEntry.sessionRoot,
              source: { sessionKey: safety.sessionKey, sessionId: safety.sessionId, lifecycleRevision: safety.lifecycleRevision } };
            if (JSON.stringify(sourceSubjects.read(subject.sessionKey)) !== JSON.stringify(subject))
              throw new Error('teamCollaborationSourcePolicyUnsupported');
            assertCurrent();
            targetProof.source();
            await enrollSubjectOwner(subject);
            assertCurrent();
            await assertSimpleCollaborationSourceSafety(api, safety.sessionKey, safety);
            externalSubject = true;
          }
          targetProof.source();
          assertCurrent();
          if (externalSubject) delegatedSources.reserveSubject(target, expectedSessionId);
          for (const [key, call] of nativeCalls)
            if (call.expiresAt <= Date.now()) nativeCalls.delete(key);
          for (const [key, call] of admittedCalls)
            if (call.expiresAt <= Date.now()) admittedCalls.delete(key);
          if (admittedCalls.size >= 512) throw new Error('Too many active collaboration calls.');
          admittedCalls.set(callKey, {
            deliveryId: result.deliveryId,
            runId: identity.runId,
            target,
            expiresAt: Date.now() + NATIVE_RECEIPT_TTL_MS,
            expectedSessionId,
            ...(result.sourceSafety ? { sourceSafety: result.sourceSafety } : {}),
          });
          nativeCalls.set(callKey, {
            deliveryId: result.deliveryId,
            target,
            expectedSessionId,
            runId: identity.runId,
            expiresAt: Date.now() + 60000,
            ...(result.sourceSafety ? { sourceSafety: result.sourceSafety } : {}),
          });
        }
        respond(
          true,
          params.operation === 'native-send' && !result.error
            ? { ...result, expectedSessionId }
            : result,
        );
      } catch (error) {
        respond(false, undefined, {
          code: 'invalid_request',
          message: error instanceof Error ? error.message : 'Collaboration failed.',
        });
      } finally {
        targetProof?.release();
      }
    },
    { scope: 'operator.write' },
  );
  api.on('before_prompt_build', async (_event, ctx) => {
    if (!managed(ctx.sessionKey) || !ctx.sessionId || !ctx.runId) return;
    if (sourceSubjects.read(ctx.sessionKey))
      await rpc('collaboration.reconcileSubject', { sessionKey: ctx.sessionKey, sessionId: ctx.sessionId });
    if (ctx.inputProvenance?.kind !== 'inter_session' ||
        ctx.inputProvenance.sourceTool !== 'sessions_send' || !managed(ctx.inputProvenance.sourceSessionKey)) return;
    await rpc('collaboration.bindRunSource', { sessionKey: ctx.sessionKey, sessionId: ctx.sessionId,
      runId: ctx.runId, sourceSessionKey: ctx.inputProvenance.sourceSessionKey });
  }, { priority: 1000 });
  api.registerTrustedToolPolicy({
    id: 'collaboration-source-ceiling',
    description: 'Recheck the original source ceiling for each exact delegated Team run.',
    async evaluate(_event, ctx) {
      if (!managed(ctx.sessionKey)) return;
      if (!ctx.sessionId || !ctx.runId) {
        api.logger.warn(`[AgentTeam] delegated source safety rejected stage=tool-identity session=${!!ctx.sessionId} run=${!!ctx.runId}`);
        return { allow: false, reason: 'teamCollaborationSourcePolicyUnsupported' };
      }
      try {
        await rpc('collaboration.checkRunSource', { sessionKey: ctx.sessionKey, sessionId: ctx.sessionId, runId: ctx.runId });
        return;
      } catch (error) {
        const value = error as { name?: unknown; code?: unknown; reason?: unknown } | undefined;
        const token = (input: unknown) => typeof input === 'string' && /^[a-zA-Z0-9_-]{1,64}$/u.test(input) ? input : 'unavailable';
        api.logger.warn(`[AgentTeam] delegated source safety rejected stage=policy-rpc name=${token(value?.name)} code=${token(value?.code)} reason=${token(value?.reason)}`);
        return { allow: false, reason: 'teamCollaborationSourcePolicyUnsupported' };
      }
    },
  });
  api.on('before_tool_call', async (event, ctx) => {
    if (
      ![CREATE, ASSISTANTS, DISCUSSION, 'sessions_send'].includes(event.toolName) ||
      !managed(ctx.sessionKey)
    )
      return;
    // Native child-session messaging is not peer collaboration. OpenClaw
    // checks ownership and visibility for both native and ACP children.
    if (
      event.toolName === 'sessions_send' &&
      typeof event.params?.sessionKey === 'string' &&
      (isSubagentSessionKey(event.params.sessionKey) || isAcpSessionKey(event.params.sessionKey))
    )
      return;
    // Peer receipts identify a newly admitted turn. Steering keeps the active
    // owner run, notifications have no run, and resume belongs to native tasks.
    // Reject those modes before reserving a room delivery or scoped access.
    if (
      event.toolName === 'sessions_send' &&
      event.params?.mode !== undefined &&
      event.params.mode !== 'followup'
    )
      return {
        block: true,
        blockReason:
          'Task peers support sessions_send with mode=followup or no mode. Other modes require native child-session coordination.',
      };
    if (
      event.toolName === ASSISTANTS &&
      !event.params?.agentId &&
      event.params?.seal !== true &&
      !event.params?.review
    )
      return;
    if (!ctx.runId || !ctx.toolCallId)
      return { block: true, blockReason: 'Missing native call identity.' };
    if (ctx.abortSignal?.aborted)
      return { block: true, blockReason: 'The tool call was cancelled.' };
    if (event.toolName === 'sessions_send' && typeof event.params.sessionKey !== 'string')
      return {
        block: true,
        blockReason: 'Use task_assistants to prepare a task peer, then pass its exact sessionKey.',
      };
    try {
      await rpc('collaboration.bind', {
        sessionKey: ctx.sessionKey,
        runId: ctx.runId,
        toolCallId: ctx.toolCallId,
      });
      if (event.toolName === 'sessions_send') {
        const admission = (await rpc('collaboration.dispatch', {
          operation: 'native-send',
          sessionKey: ctx.sessionKey,
          toolCallId: ctx.toolCallId,
          input: event.params,
        })) as {
          error?: string;
          deliveryId: string;
          sessionKey: string;
          expectedSessionId: string;
          routing: CollaborationHandoffRouting;
        };
        if (admission.error) return { block: true, blockReason: admission.error };
        if (ctx.abortSignal?.aborted) {
          try {
            await rpc('collaboration.release', {
              sessionKey: ctx.sessionKey,
              toolCallId: ctx.toolCallId,
              runId: ctx.runId,
            });
          } catch {
            // The bound result also revokes access if eager release failed.
          }
          await rpc('collaboration.bind', {
            sessionKey: ctx.sessionKey,
            toolCallId: ctx.toolCallId,
            runId: ctx.runId,
          });
          await rpc('collaboration.dispatch', {
            operation: 'native-result',
            sessionKey: ctx.sessionKey,
            toolCallId: ctx.toolCallId,
            input: {
              deliveryId: admission.deliveryId,
              targetSessionKey: admission.sessionKey,
              status: 'cancelled',
            },
          });
          return { block: true, blockReason: 'The tool call was cancelled.' };
        }
        for (const [key, call] of hookCalls)
          if (call.expiresAt <= Date.now()) hookCalls.delete(key);
        hookCalls.set(`${ctx.sessionKey}|${ctx.toolCallId}`, {
          deliveryId: admission.deliveryId,
          target: admission.sessionKey,
          expectedSessionId: admission.expectedSessionId,
          runId: ctx.runId,
          expiresAt: Date.now() + NATIVE_RECEIPT_TTL_MS,
        });
        return {
          params: {
            sessionKey: admission.sessionKey,
            message: appendCollaborationHandoff(event.params.message as string, admission.routing),
            timeoutSeconds: 0,
            watch: false,
          },
        };
      }
    } catch (error) {
      return {
        block: true,
        blockReason:
          error instanceof CollaborationCallError
            ? error.message
            : 'Could not authorize the native collaboration call. Report this error and stop retrying within this run.',
      };
    }
  });
  api.on('after_tool_call', async (event, ctx) => {
    if (event.toolName !== 'sessions_send' || !ctx.sessionKey || !ctx.toolCallId) return;
    const key = `${ctx.sessionKey}|${ctx.toolCallId}`;
    const call = hookCalls.get(key);
    if (!call || call.runId !== ctx.runId) return;
    hookCalls.delete(key);
    try {
      await rpc('collaboration.release', {
        sessionKey: ctx.sessionKey,
        toolCallId: ctx.toolCallId,
        runId: call.runId,
      });
    } catch {
      // Report the native outcome even if eager revocation fails. The
      // native-result dispatcher also revokes this grant before host delivery.
    }
    const result = event.result as
      { details?: Record<string, unknown>; content?: Array<{ text?: string }> } | undefined;
    let outcome = result?.details;
    if (!outcome) {
      try {
        outcome = JSON.parse(result?.content?.find(item => item.text)?.text ?? '{}');
      } catch {
        /* Transport outcome remains unknown. */
      }
    }
    const status = outcome?.status === 'error' && outcome.error === NATIVE_SEND_ADMISSION_TIMEOUT
      ? 'unknown'
      : (outcome?.status ?? 'unknown');
    await rpc('collaboration.bind', {
      sessionKey: ctx.sessionKey,
      runId: call.runId,
      toolCallId: ctx.toolCallId,
    });
    await rpc('collaboration.dispatch', {
      operation: 'native-result',
      sessionKey: ctx.sessionKey,
      toolCallId: ctx.toolCallId,
      input: {
        deliveryId: call.deliveryId,
        targetSessionKey: call.target,
        status,
        ...(typeof outcome?.runId === 'string' ? { runId: outcome.runId } : {}),
        ...(typeof outcome?.sentBeforeError === 'boolean'
          ? { sentBeforeError: outcome.sentBeforeError }
          : {}),
      },
    });
  });
  api.registerTool(
    ctx => {
      if (!managed(ctx.sessionKey)) return null;
      return {
        name: DISCUSSION,
        label: 'Team discussion',
        description: 'Organize a group discussion from the main task. Use task_assistants to discover configured assistants and available external runtime members. Use their exact agentId values. An external member must list discussion in useCases. If a required named member is missing or rejected for eligibility, report the blocker and end setup. Do not start a partial group without user authorization, retry unchanged calls or use shell or legacy ACP as a workaround. create selects 2–6 participants (exclude this source assistant from agentIds; organizerParticipates:true counts the same source conversation as one participant, allowing 1–5 other assistants). When omitted, organizerParticipates uses the user’s Agent Team settings (factory default false); task_assistants returns current limits. configure changes organizerParticipates only while idle. Completed or partially failed discussions automatically hand their results back to this source conversation, which can use its normal tools to continue the user’s outstanding task. read accepts exact discussionIds for delayed summaries. create sends the initial topic, inheriting the source project, permissions and tool/execution configuration. Discussion and handoff turns add no tool restrictions; native permissions and approvals still apply. The user can participate directly in the team panel. send explicitly forwards context to an existing room; do not automatically broadcast every user message. read returns public replies; stop ends discussion. Omitted rounds use the user’s configured default. Respect task_assistants limits: rounds have a product ceiling of 4, but the user may set a lower maximum. Member, response and concurrency limits are enforced by the host. Accepted means started, not completed. Do not poll in a loop; return control after starting so the result handoff can resume the task. Existing collaboration uses task_assistants plus sessions_send, not this tool. teamDiscussionSourcePolicyUnsupported means the source has creation-owned isolation or a runtime that independent group sessions cannot safely inherit. Explain the limitation and remain in the current conversation; do not weaken those restrictions.',
        parameters: Type.Object(
          {
            action: Type.Union(DISCUSSION_ACTIONS.map(value => Type.Literal(value))),
            roomId: Type.Optional(Type.String({ minLength: 1 })),
            discussionIds: Type.Optional(
              Type.Array(Type.String({ minLength: 1, maxLength: 128 }), {
                minItems: 1,
                maxItems: 20,
              }),
            ),
            title: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
            organizerParticipates: Type.Optional(Type.Boolean()),
            agentIds: Type.Optional(
              Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { minItems: 1, maxItems: 6 }),
            ),
            message: Type.Optional(Type.String({ minLength: 1, maxLength: 16000 })),
            rounds: Type.Optional(Type.Integer({ minimum: 1, maximum: 4 })),
            selectedAgentIds: Type.Optional(
              Type.Array(Type.String({ minLength: 1 }), { maxItems: 6 }),
            ),
          },
          { additionalProperties: false },
        ),
        async execute(toolCallId: string, input: unknown, signal?: AbortSignal) {
          if (signal?.aborted) throw new Error('The tool call was cancelled.');
          const result = await rpc('collaboration.dispatch', {
            operation: 'discussion',
            sessionKey: ctx.sessionKey,
            toolCallId,
            input,
          });
          return {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            details: result,
            isError: Boolean((result as { error?: unknown })?.error),
          };
        },
      };
    },
    { name: DISCUSSION },
  );
  for (const operation of ['members', 'create'] as const) {
    api.registerTool(
      ctx => {
        if (!managed(ctx.sessionKey)) return null;
        return {
          name: operation === 'create' ? CREATE : ASSISTANTS,
          label: operation === 'create' ? 'Create assistant' : 'Collaboration members',
          description:
            operation === 'create'
              ? 'Create a persistent assistant when the user requests one. Native OpenClaw manages its workspace. Supply a name, description and AGENTS.md instructions; optionally choose an available provider/model. Omit model to use the configured default. This does not start a task or add the assistant to collaboration. Reusing a name returns the existing assistant without changing it. On incomplete creation, retry the same fields to resume; never claim success from an error.'
              : 'List task peers, the exact organizer identity, recent exact delivery/execution receipts, review reports and available assistant profiles and external runtime members. Use exact agentId values. An external peer must list collaboration in useCases. The unavailable entries explain why an enabled target cannot join. If a required named peer is missing or rejected for eligibility, report the blocker and end setup unless the user authorized a different roster. Do not retry unchanged calls or launch via shell or legacy ACP. With agentId, prepare a peer without starting it, then use native sessions_send. Handoffs must include bounded stages, next recipients and the final return to organizer.sessionKey; the immediate sender is not necessarily the organizer. Only the original source organizer can start a new graph or phase. Members need the exact incoming delivery grant to send peers; direct member-panel user turns cannot create or borrow a batch. The host enforces this regardless of prompt text. Sends are asynchronous: end the turn after dispatch, without polling. Honor explicit next or return recipients, including intermediate members. Only when the full team relay ends or no route can be resolved, send results or blockers to the organizer; a member final alone does not reach the user. Do not invent another stage or retry an unknown send. An independent reviewer invited by the organizer may report its final review with review:{deliveryIds:[exact worker receipt IDs],verdict:"passed"|"changes_requested"|"unverified"}; keep findings and evidence in native replies. Only completed worker runs in the same batch can be reviewed; never review your own work or the organizer. Report once per reviewer run, then send findings to the organizer and finish. A report is pending until the whole reviewer run settles. The organizer seals the batch with seal:true only after required results and reviews arrive; sealing is not proof of quality and does not stop accepted work. Do not combine agentId, seal and review.',
          parameters:
            operation === 'create'
              ? Type.Object(
                  {
                    name: Type.String({ minLength: 1, maxLength: 80 }),
                    description: Type.String({ maxLength: 2000 }),
                    instructions: Type.String({ minLength: 1, maxLength: 100000 }),
                    model: Type.Optional(Type.String({ maxLength: 256 })),
                  },
                  { additionalProperties: false },
                )
              : Type.Object(
                  {
                    agentId: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
                    seal: Type.Optional(Type.Boolean()),
                    review: Type.Optional(
                      Type.Object(
                        {
                          deliveryIds: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), {
                            minItems: 1,
                            maxItems: 16,
                            uniqueItems: true,
                          }),
                          verdict: Type.Union([
                            Type.Literal('passed'),
                            Type.Literal('changes_requested'),
                            Type.Literal('unverified'),
                          ]),
                        },
                        { additionalProperties: false },
                      ),
                    ),
                  },
                  { additionalProperties: false },
                ),
          async execute(toolCallId: string, input: unknown, signal?: AbortSignal) {
            if (signal?.aborted) throw new Error('The tool call was cancelled.');
            const result = await rpc('collaboration.dispatch', {
              operation:
                operation === 'members' && (input as { review?: unknown })?.review
                  ? 'review'
                  : operation === 'members' && (input as { seal?: boolean })?.seal === true
                    ? 'seal'
                    : operation === 'members' && (input as { agentId?: string })?.agentId
                      ? 'ensure'
                      : operation,
              sessionKey: ctx.sessionKey,
              toolCallId,
              input,
            });
            return {
              content: [{ type: 'text', text: JSON.stringify(result) }],
              details: result,
              isError: Boolean((result as { error?: unknown })?.error),
            };
          },
        };
      },
      { name: operation === 'create' ? CREATE : ASSISTANTS },
    );
  }
}
