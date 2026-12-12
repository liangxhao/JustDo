import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

import { AgentExecutionRuntimeId, AgentExecutionUseCase } from '@app-plugin/sdk/agent-execution';
import { createCustodyClient } from '@runtime-services/sdk/custody-client';
import { toOpenClawSessionPermissionMode } from '@runtime-services/sdk/permissions';
import { createSessionPolicyOwnerClient } from '@runtime-services/sdk/session-policy-owner-client';
import type { OpenClawConfig, OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import type { ReplyPayload } from 'openclaw/plugin-sdk/reply-payload';
import type { SessionEntry } from 'openclaw/plugin-sdk/session-store-runtime';
import { getSessionEntryAsync, prepareSessionEntryPatch } from 'openclaw/plugin-sdk/session-store-runtime';

import { assertNativeTeamRuntime } from '../collaboration/runtime-admission';
import { parseDiscussionResources } from '../contracts/agentTeamSettings';
import { parseDiscussionMemberExecutions } from '../contracts/discussionExecution';
import {
  assertTeamDiscussionRecipients,
  DISCUSSION_HOST_PREPARATION_TIMEOUT_MS,
  discussionMemberSessionKey,
  isTeamDiscussionId,
  parseTeamDiscussionAgentIds,
  parseTeamDiscussionInitiator,
  parseTeamDiscussionSend,
  parseTeamDiscussionSessionKey,
  TEAM_DISCUSSION_CHANNEL,
  type TeamDiscussionExecution,
  TeamDiscussionGateway,
  type TeamDiscussionRoom,
  teamDiscussionSessionKey,
} from '../contracts/teamDiscussion';
import { agentTeamDataDirectory } from '../runtime/data-directory';
import { DiscussionLedger } from '../runtime/discussion/ledger';
import { discussionReceiptWriter } from '../runtime/discussion/receipt-runtime';
import { bindDiscussionTransport, discussionChannel } from './discussion-channel';
import { executeGroupDiscussion, type PreparedDiscussionMember } from './discussion-execution';
import { assertCanonicalDiscussionSessionKey, assertDiscussionMemberRuntimeAvailable, fixedDiscussionMemberPolicy, managedDiscussionSecurity, prepareDiscussionMemberExecution, prepareFrozenBuiltinDiscussionMemberExecution,
  resolveDiscussionExecution, verifyDiscussionMemberRuntime } from './discussion-member-execution';
import { type DiscussionIngressIdentity,DiscussionMemberIngress } from './discussion-member-ingress';
import {
  assertDiscussionRuntime,
  captureDiscussionSession,
  captureDiscussionSourcePolicy,
  composeDiscussionAuthority,
  discussionExecutionPolicyFields,
  discussionExecutionPolicyFingerprint,
  discussionSessionPolicy,
  discussionSessionPolicyFingerprint,
  inheritDiscussionConfig,
} from './discussion-source-policy';
import { type DiscussionSubject,DiscussionSubjects } from './discussion-subjects';
import { registerDiscussionSummary } from './discussion-summary';

const DiscussionMemberGateway = {
  CaptureIngress: 'teamDiscussion.captureMemberIngress',
  CheckRun: 'teamDiscussion.checkMemberRun',
  ReconcileSubjects: 'teamDiscussion.reconcileSubjects',
} as const;

/** The originating request bounds admission only. It cannot authorize it or truncate an admitted run. */
function assertOrganizerRequestActive(expiresAt: unknown): void {
  if (expiresAt === undefined) return;
  const now = Date.now();
  if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now || expiresAt > now + DISCUSSION_HOST_PREPARATION_TIMEOUT_MS)
    throw new Error('teamDiscussionSessionChanged');
}

/** A fresh source ceiling cannot silently run against an older member overlay. */
function assertMemberSecurityApplied(entry: SessionEntry, patch: Partial<SessionEntry>): void {
  if (Object.entries(patch).some(([key, value]) => JSON.stringify(entry[key as keyof SessionEntry]) !== JSON.stringify(value)))
    throw new Error('teamDiscussionSourcePolicyUnsupported');
}

/** Caller projections cannot replace the immutable source of an owned subject. */
function assertSubjectRoom(subject: DiscussionSubject,
  room: Pick<TeamDiscussionRoom, 'id' | 'cwd' | 'sourceSessionId' | 'summarySource'>): void {
  if (room.id !== subject.roomId || room.cwd !== subject.sessionRoot) throw new Error('teamDiscussionSessionChanged');
  const source = subject.source;
  if (!source) {
    if (room.summarySource !== undefined || room.sourceSessionId !== undefined) throw new Error('teamDiscussionSessionChanged');
    return;
  }
  if (room.sourceSessionId !== source.sourceSessionId || !room.summarySource ||
      room.summarySource.agentId !== source.agentId || room.summarySource.sessionKey !== source.sessionKey ||
      room.summarySource.sessionId !== source.sessionId || room.summarySource.lifecycleRevision !== source.lifecycleRevision)
    throw new Error('teamDiscussionSessionChanged');
}

interface ActiveDiscussion {
  roomId: string;
  discussionId: string;
  fingerprint: string;
  state: 'running' | 'unknown' | 'completed' | 'failed' | 'cancelled';
  controller: AbortController;
  promise: Promise<void>;
  executions: TeamDiscussionExecution[];
  settledRunIds: string[];
  cleanupComplete: boolean;
  publicReferences: { agentId: string; sessionId: string; entryId: string }[];
  memberPolicies?: Map<string, {
    assertCurrent(): void;
    allowsTool(name: string): boolean;
    runtimeId: string;
    sessionId: string;
    lifecycleRevision: string;
  }>;
  participantEpochs?: Map<string, string>;
  provenanceSourceKey?: string;
}

interface StartingDiscussion {
  discussionId: string;
  revision: number;
  controller: AbortController;
  promise: Promise<void>;
  release(): void;
}

/** Native group work is owned by the existing optional Agent Team extension. */
export function registerDiscussionService(api: OpenClawPluginApi): void {
  registerDiscussionSummary(api);
  const custody = createCustodyClient(api);
  const policyOwner = createSessionPolicyOwnerClient(api);
  let ledger: DiscussionLedger | undefined;
  let subjects: DiscussionSubjects | undefined;
  const readSubject = (sessionKey: string) => {
    const identity = parseTeamDiscussionSessionKey(sessionKey);
    if (!identity || !subjects || !ledger) throw new Error('teamDiscussionSessionChanged');
    const binding = subjects.read(sessionKey);
    const marked = ledger.isManagedRoom(identity.roomId);
    if (!!binding !== marked) throw new Error('teamDiscussionSessionChanged');
    return binding;
  };
  const assertLegacySubject = async (sessionKey: string, sessionId: string, agentId: string, observed?: SessionEntry) => {
    // Missing optional metadata cannot classify a previously guarded subject as
    // legacy. Ask the Required authority, including after a fresh hook instance.
    const read = () => getSessionEntryAsync({ agentId, sessionKey, readConsistency: 'latest' });
    const entry = observed ?? await read();
    if (!entry || entry.sessionId !== sessionId || !entry.lifecycleRevision ||
        entry.agentRuntimeOverride && entry.agentRuntimeOverride !== AgentExecutionRuntimeId.OpenClaw)
      throw new Error('teamDiscussionSessionChanged');
    assertDiscussionRuntime(api.runtime.config.current(), agentId, entry);
    if (!policyOwner.isCurrent() && !await policyOwner.bind()) throw new Error('teamDiscussionDisabled');
    const ownership = await policyOwner.inspect({ sessionKey, sessionId, lifecycleRevision: entry.lifecycleRevision });
    if (ownership.state !== 'unmanaged') throw new Error('teamDiscussionSessionChanged');
    const current = await read();
    if (readSubject(sessionKey) || !current || current.sessionId !== sessionId ||
        current.lifecycleRevision !== entry.lifecycleRevision || current.agentRuntimeOverride !== entry.agentRuntimeOverride)
      throw new Error('teamDiscussionSessionChanged');
    assertDiscussionRuntime(api.runtime.config.current(), agentId, current);
  };
  const preparing = new Map<string, Promise<void>>();
  const starting = new Map<string, StartingDiscussion>();
  const runs = new Map<string, ActiveDiscussion>();
  const outbound = new Map<string, (payload: ReplyPayload) => Promise<{ messageId: string }>>();
  const memberIngress = new DiscussionMemberIngress();
  let stopped = true;
  let serviceRevision = 0;
  const ownerPreparations = new Map<string, Promise<void>>();
  const ownerReceipts = new Map<string, { id: string; generation: number }>();
  let removeRunEvents: (() => void) | undefined;
  const prepareSubject = async (
    subject: DiscussionSubject,
    sourcePolicy?: Awaited<ReturnType<typeof captureDiscussionSourcePolicy>>,
  ) => {
    assertCanonicalDiscussionSessionKey(subject.sessionKey);
    const revision = serviceRevision;
    const agentId = parseTeamDiscussionSessionKey(subject.sessionKey)!.agentId;
    const binding = JSON.stringify(subject);
    const assertLocal = () => {
      if (stopped || !ledger?.isManagedRoom(subject.roomId) || ledger.isRoomClosed(subject.roomId) ||
          JSON.stringify(subjects?.read(subject.sessionKey)) !== binding ||
          api.lifecycle.signal?.aborted !== false) throw new Error('teamDiscussionSessionChanged');
      const config = api.runtime.config.current();
      if (revision !== serviceRevision || !config.agents?.entries?.[agentId] ||
          config.plugins?.entries?.['agent-team']?.enabled !== true)
        throw new Error('teamDiscussionSessionChanged');
    };
    assertLocal();
    const selected = await captureDiscussionSession({ agentId, sessionKey: subject.sessionKey }, [
      ...discussionExecutionPolicyFields, 'sessionRoot', 'archivedAt', 'agentRuntimeOverride',
      'providerOverride', 'modelOverride', 'authProfileOverride',
    ]);
    let source: Awaited<ReturnType<typeof captureDiscussionSourcePolicy>>;
    const release = () => {
      selected.release();
      if (!sourcePolicy) source?.release();
    };
    try {
      const entry = selected.entry;
      if (!entry || entry.sessionId !== subject.sessionId || entry.lifecycleRevision !== subject.lifecycleRevision ||
          entry.sessionRoot !== subject.sessionRoot || entry.permissionMode !== 'full' || entry.archivedAt !== undefined ||
          entry.agentRuntimeOverride !== subject.runtimeId || String(entry.providerOverride) + '/' + String(entry.modelOverride) !== subject.modelRef)
        throw new Error('teamDiscussionSessionChanged');
      const room: Pick<TeamDiscussionRoom, 'cwd' | 'sourceSessionId' | 'summarySource'> = {
        cwd: subject.sessionRoot, sourceSessionId: subject.source?.sourceSessionId, summarySource: subject.source };
      source = sourcePolicy ?? await captureDiscussionSourcePolicy(api.runtime.config.current() as OpenClawConfig, room,
        () => api.runtime.config.current() as OpenClawConfig, 'execute');
      const assertCurrent = () => {
        assertLocal();
        selected.source();
        source?.assertCurrent();
      };
      assertCurrent();
      return { subject, entry, room, source, memberSource: selected.source, assertCurrent, release };
    } catch (error) {
      release();
      throw error;
    }
  };
  type PreparedSubject = Awaited<ReturnType<typeof prepareSubject>>;
  /** Policy ownership is metadata readiness, never runtime/model qualification. */
  const enrollSubjectOwner = async (
    subject: DiscussionSubject,
    initial = false,
    assertAdmissionCurrent?: () => void,
    prepared?: PreparedSubject,
  ) => {
    const operationKey = JSON.stringify(subject);
    const previous = ownerPreparations.get(operationKey);
    if (previous) return previous;
    const revision = serviceRevision;
    const assertAdmission = () => {
      assertAdmissionCurrent?.();
      if (revision !== serviceRevision) throw new Error('teamDiscussionDisabled');
    };
    const operation = (async () => {
      assertAdmission();
      const before = prepared ?? await prepareSubject(subject);
      const assertCurrent = () => { assertAdmission(); before.assertCurrent(); };
      try {
        if (!policyOwner.isCurrent() && !await policyOwner.bind()) throw new Error('teamDiscussionDisabled');
        const identity = { sessionKey: subject.sessionKey, sessionId: subject.sessionId, lifecycleRevision: subject.lifecycleRevision };
        const snapshot = initial ? undefined : await policyOwner.inspect(identity);
        assertCurrent();
        if (snapshot && (snapshot.state === 'unmanaged' || snapshot.state === 'unknown' || snapshot.receipt.owner.pluginId !== api.id))
          throw new Error('teamDiscussionSessionChanged');
        const security = await managedDiscussionSecurity(api.runtime.config.current() as OpenClawConfig,
          before.room, before.source, parseTeamDiscussionSessionKey(subject.sessionKey)!.agentId, before.entry);
        assertCurrent();
        assertMemberSecurityApplied(before.entry, security.patch);
        if ((security.patch.permissionMode ?? before.entry.permissionMode) !== 'full')
          throw new Error('teamDiscussionSourcePolicyUnsupported');
        const cached = ownerReceipts.get(subject.sessionKey);
        if (snapshot?.state === 'active' && snapshot.receipt.id === cached?.id && snapshot.generation === cached.generation) return;
        const receipt = await policyOwner.enroll({ ...identity,
          expectedGeneration: snapshot && 'generation' in snapshot ? snapshot.generation : 0,
          ...(initial ? { reservationId: subject.reservationId } : {}) });
        assertCurrent();
        if (receipt.owner.pluginId !== api.id || receipt.sessionKey !== subject.sessionKey ||
            receipt.sessionId !== subject.sessionId || receipt.lifecycleRevision !== subject.lifecycleRevision)
          throw new Error('teamDiscussionSessionChanged');
        ownerReceipts.set(subject.sessionKey, { id: receipt.id, generation: receipt.generation });
      } finally { if (!prepared) before.release(); }
    })();
    ownerPreparations.set(operationKey, operation);
    try { await operation; }
    finally { if (ownerPreparations.get(operationKey) === operation) ownerPreparations.delete(operationKey); }
  };
  type GatewayRequest = Parameters<Parameters<OpenClawPluginApi['registerGatewayMethod']>[1]>[0];
  const captureRequestGuards = (request: GatewayRequest) => {
    const revision = serviceRevision;
    const assertServiceCurrent = () => {
      if (stopped || revision !== serviceRevision || api.lifecycle.signal?.aborted !== false)
        throw new Error('teamDiscussionDisabled');
    };
    const assertRequestCurrent = () => {
      assertServiceCurrent();
      if (
        request.signal?.aborted ||
        request.client?.connect.client.mode !== 'backend' ||
        request.hasCurrentClientAuthority?.() !== true
      )
        throw new Error('teamDiscussionDisabled');
    };
    return { assertServiceCurrent, assertRequestCurrent };
  };
  const bindCustody = async (request: GatewayRequest) => {
    const guards = captureRequestGuards(request);
    guards.assertRequestCurrent();
    if (!(await custody.bind())) throw new Error('teamDiscussionDisabled');
    guards.assertRequestCurrent();
    if (!custody.isCurrent()) throw new Error('teamDiscussionDisabled');
    return guards;
  };
  /** Metadata requests can also originate in the bound native background context. */
  const captureMetadataGuard = (request: GatewayRequest) => {
    const revision = serviceRevision;
    return () => {
      if (stopped || revision !== serviceRevision || api.lifecycle.signal?.aborted !== false ||
          request.signal?.aborted || request.hasCurrentClientAuthority?.() === false)
        throw new Error('teamDiscussionDisabled');
    };
  };
  const bindMetadataCustody = async (request: GatewayRequest) => {
    const assertRequestCurrent = captureMetadataGuard(request);
    assertRequestCurrent();
    if (!await custody.bind()) throw new Error('teamDiscussionDisabled');
    assertRequestCurrent();
    if (!custody.isCurrent()) throw new Error('teamDiscussionDisabled');
    return { assertRequestCurrent };
  };
  const sourcePolicy = (cfg: OpenClawConfig, room: TeamDiscussionRoom, phase?: 'prepare' | 'execute') =>
    captureDiscussionSourcePolicy(cfg, room, () => api.runtime.config.current() as OpenClawConfig, phase);
  const assertPreparedMembers = async (
    room: TeamDiscussionRoom,
    source: Awaited<ReturnType<typeof sourcePolicy>>,
    prepared: PreparedDiscussionMember[] | undefined,
    retained: Map<string, PreparedSubject>,
  ) => {
    const owned = room.members.filter(item => item.ownership !== 'source');
    const marked = ledger?.isManagedRoom(room.id) === true;
    const anchored = owned.some(member => !!subjects?.read(teamDiscussionSessionKey(room.id, member.agentId)));
    if (marked || anchored || prepared?.some(member => member.runtimeId))
      for (const member of owned) assertCanonicalDiscussionSessionKey(teamDiscussionSessionKey(room.id, member.agentId));
    if (anchored && !marked) throw new Error('teamDiscussionSessionChanged');
    for (const member of room.members) {
      const { agentId } = member;
      const sessionKey = discussionMemberSessionKey(room, agentId);
      const fixed = prepared?.find(item => item.agentId === agentId);
      const managed = fixed?.runtimeId ? fixed : undefined;
      const frozenBuiltin = fixed?.frozenBuiltinModelRef ? fixed : undefined;
      let entry: SessionEntry | undefined;
      if (marked && member.ownership !== 'source') {
        const subject = subjects?.read(sessionKey);
        if (!subject || (prepared !== undefined &&
            (!managed || managed.runtimeId !== subject.runtimeId || managed.modelRef !== subject.modelRef ||
             managed.sessionId !== subject.sessionId || managed.lifecycleRevision !== subject.lifecycleRevision)))
          throw new Error('teamDiscussionSessionChanged');
        assertSubjectRoom(subject, room);
        const policy = await prepareSubject(subject, source);
        retained.set(sessionKey, policy);
        entry = policy.entry;
      } else {
        entry = member.ownership === 'source' && source
          ? source.entry
          : await getSessionEntryAsync({ agentId, sessionKey, readConsistency: 'latest' });
      }
      if (
        !entry ||
        entry.sessionId !== member.sessionId ||
        entry.lifecycleRevision !== member.lifecycleRevision ||
        entry.sessionRoot !== room.cwd ||
        entry.archivedAt !== undefined ||
        (managed && (managed.sessionId !== entry.sessionId || managed.lifecycleRevision !== entry.lifecycleRevision ||
          managed.sessionRoot !== entry.sessionRoot || managed.permissionMode !== entry.permissionMode ||
          managed.runtimeId !== entry.agentRuntimeOverride ||
          managed.modelRef !== `${entry.providerOverride}/${entry.modelOverride}` ||
          managed.policyFingerprint !== fixedDiscussionMemberPolicy(entry))) ||
        (frozenBuiltin && (entry.agentRuntimeOverride !== AgentExecutionRuntimeId.OpenClaw ||
          `${entry.providerOverride}/${entry.modelOverride}` !== frozenBuiltin.frozenBuiltinModelRef)) ||
        (member.ownership !== 'source' &&
          !marked &&
          !managed &&
          (entry.permissionMode !==
            (source?.entry.permissionMode ??
              toOpenClawSessionPermissionMode(room.permissionMode)) ||
            (source && (frozenBuiltin || prepared === undefined
              ? discussionExecutionPolicyFingerprint(entry) !== discussionExecutionPolicyFingerprint(source.entry)
              : discussionSessionPolicyFingerprint(entry) !== discussionSessionPolicyFingerprint(source.entry)))))
      )
        throw new Error('teamDiscussionSessionChanged');
    }
  };
  api.registerTrustedToolPolicy({
    id: 'discussion-member-ceiling',
    description: 'Bind each independent discussion tool to its live run and source safety ceiling.',
    async evaluate(event, ctx) {
      if (!parseTeamDiscussionSessionKey(ctx.sessionKey)) return;
      const deny = { allow: false, reason: 'The discussion member execution or source policy is no longer current.' };
      try {
        const result = await api.runtime.gateway.request<{ managed?: boolean }>(DiscussionMemberGateway.CheckRun, {
          sessionKey: ctx.sessionKey, sessionId: ctx.sessionId, runId: ctx.runId, toolName: event.toolName,
        }, { scopes: ['operator.read'] });
        if (typeof result?.managed !== 'boolean') return deny;
      } catch {
        return deny;
      }
    },
  });
  api.on('before_prompt_build', async (_event, ctx) => {
    const subject = parseTeamDiscussionSessionKey(ctx.sessionKey);
    if (!subject || !ctx.runId || !ctx.sessionId) return;
    const provenance = ctx.inputProvenance;
    const origin = provenance?.kind === 'inter_session' && parseTeamDiscussionSessionKey(provenance.sourceSessionKey);
    if (!origin || origin.roomId !== subject.roomId || provenance?.kind !== 'inter_session' ||
        provenance.sourceChannel !== TEAM_DISCUSSION_CHANNEL || provenance.sourceTool !== 'team_discussion') return;
    const { getGroupThreadDeliverySession } = await import('openclaw/plugin-sdk/channel-inbound');
    const delivery = getGroupThreadDeliverySession();
    if (!delivery || delivery.agentId !== subject.agentId || delivery.sessionKey !== ctx.sessionKey) return;
    // Gateway methods own run state. A materialized hook may be a different
    // registration instance, and prompt preparation can precede run-start ACK.
    const result = await api.runtime.gateway.request<{ managed?: boolean }>(DiscussionMemberGateway.CaptureIngress, {
      sessionKey: ctx.sessionKey, sessionId: ctx.sessionId, runId: ctx.runId,
      sourceSessionKey: provenance.sourceSessionKey,
    }, { scopes: ['operator.admin'] });
    if (typeof result?.managed !== 'boolean') throw new Error('teamDiscussionSessionChanged');
  }, { priority: 1000 });
  const deliver = async (to: string, payload: ReplyPayload) => {
    const roomId = to.replace(/^(?:agent-team:)?(?:group:)?/, '');
    const revision = serviceRevision;
    const send = outbound.get(roomId);
    const { getGroupThreadDeliverySession } = await import('openclaw/plugin-sdk/channel-inbound');
    const identity = getGroupThreadDeliverySession();
    if (
      stopped ||
      revision !== serviceRevision ||
      !identity ||
      !send ||
      outbound.get(roomId) !== send ||
      identity.sessionKey !== teamDiscussionSessionKey(roomId, identity.agentId)
    )
      throw new Error('teamDiscussionInvalidMembers');
    return { channel: TEAM_DISCUSSION_CHANNEL, ...(await send(payload)) } as const;
  };
  api.registerChannel({ plugin: discussionChannel });
  let unbindTransport: (() => void) | undefined;
  const persist = (run: ActiveDiscussion, localOnly = false) => {
    if (!ledger) throw new Error('teamDiscussionUnavailable');
    const receipt = {
      roomId: run.roomId,
      discussionId: run.discussionId,
      fingerprint: run.fingerprint,
      owner: ledger.owner,
      state: run.state,
      executions: run.executions,
      settledRunIds: run.settledRunIds,
      cleanupComplete: run.cleanupComplete,
      publicReferences: run.publicReferences,
    };
    if (localOnly) { ledger.writeLocal(receipt); return; }
    const write = ledger.write(receipt);
    void write?.catch(() => run.controller.abort());
    return write;
  };
  const snapshot = (
    run: Pick<ActiveDiscussion, 'roomId' | 'discussionId' | 'state' | 'executions'>,
  ) => ({
    roomId: run.roomId,
    discussionId: run.discussionId,
    state: run.state,
    executions: run.executions,
  });
  api.registerService({
    id: 'agent-team-discussions',
    async start(context) {
      serviceRevision++;
      if (api.lifecycle.signal?.aborted !== false) throw new Error('teamDiscussionDisabled');
      ledger = new DiscussionLedger(
        path.join(agentTeamDataDirectory(context.stateDir), 'discussion-receipts'),
        false,
        discussionReceiptWriter(api, 'discussion'),
      );
      subjects = new DiscussionSubjects(path.join(agentTeamDataDirectory(context.stateDir), 'discussion-subjects'));
      stopped = false;
      removeRunEvents = api.runtime.events.onAgentEvent(event => {
        if (event.stream !== 'lifecycle' || event.data.executionSettled !== true ||
            !['end', 'error'].includes(String(event.data.phase)) || !event.sessionKey || !event.sessionId) return;
        memberIngress.retireRun(event.sessionKey, event.sessionId, event.runId);
      });
      unbindTransport = bindDiscussionTransport(deliver);
    },
    async stop() {
      stopped = true;
      serviceRevision++;
      memberIngress.stop();
      removeRunEvents?.();
      removeRunEvents = undefined;
      ownerReceipts.clear();
      unbindTransport?.();
      for (const run of runs.values())
        if (run.state === 'running' || run.state === 'unknown') run.controller.abort();
      for (const candidate of starting.values()) candidate.controller.abort();
      await Promise.allSettled([...starting.values()].map(candidate => candidate.promise));
      await Promise.allSettled([...runs.values()].map(run => run.promise));
      await Promise.allSettled(preparing.values());
    },
  });
  api.registerGatewayMethod(
    DiscussionMemberGateway.ReconcileSubjects,
    async request => {
      try {
        const { assertRequestCurrent } = await bindMetadataCustody(request);
        if (!subjects) throw new Error('teamDiscussionDisabled');
        const key = request.params.sessionKey;
        const bindings = key === undefined ? subjects.list() : [subjects.read(String(key))].filter((item): item is DiscussionSubject => !!item);
        for (const binding of bindings) {
          assertRequestCurrent();
          try { await enrollSubjectOwner(binding); }
          catch { api.logger.warn('[AgentTeam] Existing discussion subject remains fenced after reconciliation.'); }
        }
        assertRequestCurrent();
        request.respond(true, { ok: true });
      } catch {
        request.respond(false, undefined, { code: 'invalid_request', message: 'teamDiscussionSessionChanged' });
      }
    },
    { scope: 'operator.admin', profileAccess: 'independent' },
  );
  api.on('gateway_start', async () => {
    try {
      if (api.lifecycle.signal?.aborted !== false || !api.lifecycle.runInBackgroundContext) return;
      await api.lifecycle.runInBackgroundContext(() => api.runtime.gateway.request(
        DiscussionMemberGateway.ReconcileSubjects, {}, { scopes: ['operator.admin', 'operator.read'] }));
    } catch { api.logger.warn('[AgentTeam] Prior discussion subjects remain fenced after startup.'); }
  });
  api.registerGatewayMethod(
    DiscussionMemberGateway.CaptureIngress,
    async request => {
      let stage = 'service';
      try {
        const { assertRequestCurrent } = captureRequestGuards(request);
        assertRequestCurrent();
        const { params, respond } = request;
        const { sessionKey, sessionId, runId } = params;
        const subject = parseTeamDiscussionSessionKey(sessionKey);
        if (!subject || !ledger || typeof sessionKey !== 'string' ||
            typeof sessionId !== 'string' || typeof runId !== 'string') throw new Error('teamDiscussionSessionChanged');
        stage = 'classification';
        if (!readSubject(sessionKey)) {
          await assertLegacySubject(sessionKey, sessionId, subject.agentId);
          assertRequestCurrent(); respond(true, { managed: false }); return;
        }
        const run = [...runs.values()].find(candidate => candidate.roomId === subject.roomId &&
          candidate.participantEpochs?.has(sessionKey));
        const policy = run?.memberPolicies?.get(sessionKey);
        const epoch = run?.participantEpochs?.get(sessionKey);
        if (!run || !policy || !epoch || policy.sessionId !== sessionId ||
            run.provenanceSourceKey !== params.sourceSessionKey) throw new Error('teamDiscussionSessionChanged');
        const { getGroupThreadDeliverySession } = await import('openclaw/plugin-sdk/channel-inbound');
        assertRequestCurrent();
        const delivery = getGroupThreadDeliverySession();
        stage = 'native-group-scope';
        if (!policyOwner.isCurrent() || !delivery || delivery.agentId !== subject.agentId || delivery.sessionKey !== sessionKey)
          throw new Error('teamDiscussionSessionChanged');
        stage = 'participant-epoch';
        if (run.controller.signal.aborted || run.cleanupComplete || run.participantEpochs?.get(sessionKey) !== epoch)
          throw new Error('teamDiscussionSessionChanged');
        stage = 'source-policy';
        policy.assertCurrent();
        memberIngress.capture({ sessionKey, sessionId, lifecycleRevision: policy.lifecycleRevision, runId }, epoch);
        respond(true, { managed: true });
      } catch {
        api.logger?.warn(`[AgentTeam] Discussion ingress rejected stage=${stage}`);
        request.respond(false, undefined, { code: 'invalid_request', message: 'teamDiscussionSessionChanged' });
      }
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod(
    DiscussionMemberGateway.CheckRun,
    async request => {
      let run: ActiveDiscussion | undefined;
      let attemptedIdentity: DiscussionIngressIdentity | undefined;
      let attemptedEpoch: string | undefined;
      let stage = 'service';
      try {
        const { assertRequestCurrent } = captureRequestGuards(request);
        assertRequestCurrent();
        const { params, respond } = request;
        const { sessionKey, sessionId, runId } = params;
        const subject = parseTeamDiscussionSessionKey(sessionKey);
        if (!subject || !ledger || typeof sessionKey !== 'string' ||
            typeof sessionId !== 'string' || typeof runId !== 'string') throw new Error('teamDiscussionSessionChanged');
        stage = 'classification';
        if (!readSubject(sessionKey)) {
          await assertLegacySubject(sessionKey, sessionId, subject.agentId);
          assertRequestCurrent(); respond(true, { managed: false }); return;
        }
        if (!policyOwner.isCurrent()) throw new Error('teamDiscussionSessionChanged');
        run = [...runs.values()].find(candidate => candidate.participantEpochs?.has(sessionKey) &&
          candidate.executions.some(execution => execution.sessionKey === sessionKey &&
            execution.sessionId === sessionId && execution.runId === runId));
        const policy = run?.memberPolicies?.get(sessionKey);
        const epoch = run?.participantEpochs?.get(sessionKey);
        if (!run || !policy || !epoch || policy.sessionId !== sessionId) throw new Error('teamDiscussionSessionChanged');
        const identity = { sessionKey, sessionId, lifecycleRevision: policy.lifecycleRevision, runId };
        attemptedIdentity = identity;
        attemptedEpoch = epoch;
        const assertCurrent = () => {
          assertRequestCurrent();
          if (run!.controller.signal.aborted || run!.cleanupComplete || run!.participantEpochs?.get(sessionKey) !== epoch ||
              !memberIngress.allows(identity, epoch)) throw new Error('teamDiscussionSessionChanged');
          policy.assertCurrent();
        };
        stage = 'native-ingress-and-execution';
        assertCurrent();
        stage = 'runtime-producer';
        if (policy.runtimeId !== AgentExecutionRuntimeId.OpenClaw) {
          await assertNativeTeamRuntime(api, identity, AgentExecutionUseCase.Discussion);
          assertCurrent();
        }
        stage = 'tool-ceiling';
        if (typeof params.toolName !== 'string' || !policy.allowsTool(params.toolName))
          throw new Error('teamDiscussionSourcePolicyUnsupported');
        respond(true, { managed: true });
      } catch {
        api.logger?.warn(`[AgentTeam] Discussion tool rejected stage=${stage}`);
        if (attemptedIdentity && attemptedEpoch) {
          const live = memberIngress.allows(attemptedIdentity, attemptedEpoch);
          memberIngress.retire(attemptedIdentity, attemptedEpoch);
          if (live) run?.controller.abort();
        }
        request.respond(false, undefined, { code: 'invalid_request', message: 'teamDiscussionSessionChanged' });
      }
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    TeamDiscussionGateway.Health,
    ({ respond }) => {
      respond(true, { available: !stopped, version: 1 });
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    TeamDiscussionGateway.ResolveExecution,
    async request => {
      const { params, respond } = request;
      try {
        const { assertRequestCurrent } = await bindCustody(request);
        const result = await resolveDiscussionExecution(api, {
          agentId: String(params.agentId), selection: params.selection, permissionMode: String(params.permissionMode),
        });
        assertRequestCurrent();
        respond(true, result);
      } catch (error) {
        respond(false, undefined, { code: 'invalid_request', message: error instanceof Error ? error.message : 'teamExecutionSelectionInvalid' });
      }
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod(
    TeamDiscussionGateway.Prepare,
    async request => {
      const { params, respond } = request;
      let release: (() => void) | undefined;
      let source: Awaited<ReturnType<typeof sourcePolicy>>;
      const roomId = params.roomId;
      if (!isTeamDiscussionId(roomId) || ledger?.isRoomClosed(roomId)) {
        respond(false, undefined, { code: 'invalid_request', message: 'teamDiscussionNotFound' });
        return;
      }
      if (preparing.has(roomId)) {
        respond(false, undefined, { code: 'invalid_request', message: 'teamDiscussionBusy' });
        return;
      }
      preparing.set(
        roomId,
        new Promise<void>(resolve => {
          release = resolve;
        }),
      );
      try {
        assertOrganizerRequestActive(params.organizerExpiresAt);
        const { assertRequestCurrent } = await bindCustody(request);
        const assertActive = () => {
          assertRequestCurrent();
          assertOrganizerRequestActive(params.organizerExpiresAt);
        };
        assertActive();
        if (
          stopped ||
          api.runtime.config.current().plugins?.entries?.['agent-team']?.enabled !== true
        )
          throw new Error('teamDiscussionDisabled');
        if (
          !isTeamDiscussionId(params.roomId) ||
          typeof params.cwd !== 'string' ||
          !['ask', 'auto', 'full'].includes(String(params.permissionMode))
        )
          throw new Error('teamDiscussionInvalidInput');
        const ids = parseTeamDiscussionAgentIds(params.agentIds, 1);
        const cfg = structuredClone(api.runtime.config.current()) as OpenClawConfig;
        const room = {
          id: params.roomId,
          cwd: params.cwd,
          sourceSessionId: params.sourceSessionId,
          summarySource: params.summarySource,
          permissionMode: params.permissionMode,
        } as TeamDiscussionRoom;
        source = await sourcePolicy(cfg, room);
        const executions = params.executionSelections === undefined ? undefined : parseDiscussionMemberExecutions(params.executionSelections);
        if (executions && (executions.length !== ids.length || executions.some(member => !ids.includes(member.agentId)) ||
            (room.summarySource && ids.includes(room.summarySource.agentId))))
          throw new Error('teamExecutionSelectionInvalid');
        const heterogeneous = executions?.some(member => member.selection.runtimeId !== AgentExecutionRuntimeId.OpenClaw) === true;
        if (heterogeneous)
          for (const agentId of ids) assertCanonicalDiscussionSessionKey(teamDiscussionSessionKey(roomId, agentId));
        const previouslyManaged = ledger?.isManagedRoom(roomId) === true;
        const previousSubjects = ids.map(agentId => subjects?.read(teamDiscussionSessionKey(roomId, agentId)));
        if ((previouslyManaged || previousSubjects.some(Boolean)) && (!previouslyManaged || !heterogeneous || !executions))
          throw new Error('teamDiscussionSessionChanged');
        for (const subject of previousSubjects) if (subject) assertSubjectRoom(subject, room);
        if (!previouslyManaged) {
          for (const agentId of ids) {
            const key = teamDiscussionSessionKey(roomId, agentId);
            const entry = await getSessionEntryAsync({ agentId, sessionKey: key, readConsistency: 'latest' });
            if (entry?.sessionId && entry.lifecycleRevision) {
              await assertLegacySubject(key, entry.sessionId, agentId, entry);
              assertActive(); source?.assertCurrent();
            }
          }
        }
        if (heterogeneous) {
          if (!ledger || !subjects) throw new Error('teamDiscussionDisabled');
          if (!ledger.isManagedRoom(roomId)) {
            for (const member of executions!) {
              const key = teamDiscussionSessionKey(roomId, member.agentId);
              if (!member.create || subjects.read(key) ||
                  await getSessionEntryAsync({ agentId: member.agentId, sessionKey: key, readConsistency: 'latest' }))
                throw new Error('teamDiscussionSessionChanged');
            }
            assertActive();
            source?.assertCurrent();
            if (ledger.isRoomClosed(roomId)) throw new Error('teamDiscussionDisabled');
            ledger.markManagedRoom(roomId);
          }
        }
        const expected = params.members as PreparedDiscussionMember[] | undefined;
        if (
          expected !== undefined &&
          (!Array.isArray(expected) ||
            expected.length !== ids.length ||
            new Set(expected.map(member => member.agentId)).size !== ids.length ||
            expected.some(
              member =>
                !ids.includes(member.agentId) || !member.sessionId || !member.lifecycleRevision,
            ))
        )
          throw new Error('teamDiscussionInvalidMembers');
        if (
          [...runs.values()].some(
            run =>
              run.roomId === params.roomId && (run.state === 'running' || run.state === 'unknown'),
          )
        )
          throw new Error('teamDiscussionBusy');
        const members: PreparedDiscussionMember[] = [];
        for (const agentId of ids) {
          assertActive();
          if (
            stopped ||
            ledger?.isRoomClosed(roomId) ||
            !api.runtime.config.current().agents?.entries?.[agentId]
          )
            throw new Error('teamDiscussionInvalidMembers');
          const key = teamDiscussionSessionKey(params.roomId, agentId);
          source?.assertCurrent();
          const permissionMode =
            source?.entry.permissionMode ??
            toOpenClawSessionPermissionMode(params.permissionMode as 'ask' | 'auto' | 'full');
          const identity = expected?.find(member => member.agentId === agentId);
          const execution = executions?.find(member => member.agentId === agentId);
          if (execution) {
            const previousSubject = subjects?.read(key);
            if (previousSubject) assertSubjectRoom(previousSubject, room);
            if (heterogeneous && (!subjects || (!previousSubject && (!execution.create ||
                await getSessionEntryAsync({ agentId, sessionKey: key, readConsistency: 'latest' })))))
              throw new Error('teamDiscussionSessionChanged');
            let reservationId = previousSubject?.reservationId;
            const prepare = heterogeneous ? prepareDiscussionMemberExecution : prepareFrozenBuiltinDiscussionMemberExecution;
            const prepared = await prepare(api, { room, selection: execution, source,
              permissionMode, assertCurrent: () => {
                assertActive();
                source?.assertCurrent();
                if (stopped || ledger?.isRoomClosed(roomId)) throw new Error('teamDiscussionDisabled');
              }, ...(heterogeneous ? { beforeCreate: async (sessionKey: string) => {
                assertActive(); source?.assertCurrent();
                if (previousSubject || reservationId || !policyOwner.isCurrent() && !await policyOwner.bind())
                  throw new Error('teamDiscussionSessionChanged');
                assertActive(); source?.assertCurrent();
                const reservation = await policyOwner.reserve({ sessionKey });
                assertActive(); source?.assertCurrent();
                reservationId = reservation.id;
              } } : {}) });
            assertActive();
            source?.assertCurrent();
            if (identity && (identity.sessionId !== prepared.sessionId || identity.lifecycleRevision !== prepared.lifecycleRevision))
              throw new Error('teamDiscussionSessionChanged');
            if (heterogeneous) {
              if (!subjects || !reservationId || !prepared.executionBinding) throw new Error('teamDiscussionSessionChanged');
              const subject: DiscussionSubject = { version: 1, roomId, sessionKey: key,
                sessionId: prepared.sessionId, lifecycleRevision: prepared.lifecycleRevision,
                sessionRoot: prepared.sessionRoot, runtimeId: prepared.executionBinding.runtimeId,
                modelRef: prepared.executionBinding.modelRef, reservationId,
                ...(room.summarySource ? { source: { ...room.summarySource, sourceSessionId: room.sourceSessionId! } } : {}) };
              const initial = subjects.reserve(subject);
              const retainedSubject = await prepareSubject(subject, source);
              try { await enrollSubjectOwner(subject, initial, assertActive, retainedSubject); }
              finally { retainedSubject.release(); }
              assertActive(); source?.assertCurrent();
            }
            members.push(prepared);
            continue;
          }
          if (!expected)
            await api.runtime.gateway.request(
              'sessions.create',
              {
                key,
                cwd: params.cwd,
                permissionMode,
              },
              { scopes: ['operator.admin'] },
            );
          assertActive();
          source?.assertCurrent();
          let entry = await getSessionEntryAsync({ agentId, sessionKey: key, readConsistency: 'latest' });
          if (
            !entry?.sessionId ||
            !entry.lifecycleRevision ||
            entry.sessionRoot !== params.cwd ||
            entry.archivedAt !== undefined ||
            (identity &&
              (entry.sessionId !== identity.sessionId ||
                entry.lifecycleRevision !== identity.lifecycleRevision))
          )
            throw new Error('teamDiscussionSessionChanged');
          const original = entry;
          const policy = source ? discussionSessionPolicy(source.entry) : { permissionMode };
          if (source && entry.sandbox === 'required')
            throw new Error('teamDiscussionSourcePolicyUnsupported');
          const assertCurrent = () => {
            assertActive();
            if (stopped || ledger?.isRoomClosed(roomId) ||
                api.runtime.config.current().plugins?.entries?.['agent-team']?.enabled !== true)
              throw new Error('teamDiscussionSessionChanged');
          };
          if (
            Object.entries(policy).some(
              ([name, value]) =>
                JSON.stringify(entry![name as keyof typeof entry]) !== JSON.stringify(value),
            )
          ) {
            const originalPolicy = discussionSessionPolicyFingerprint(original);
            entry = await prepareSessionEntryPatch({
              agentId,
              sessionKey: key,
              preserveActivity: true,
              requireWriteSuccess: true,
              authority: { kind: 'source', source: composeDiscussionAuthority([source?.assertCurrent], assertCurrent) },
              prepare: current => {
                if (
                  current.sessionId !== original.sessionId ||
                  current.lifecycleRevision !== original.lifecycleRevision ||
                  discussionSessionPolicyFingerprint(current) !== originalPolicy
                )
                  throw new Error('teamDiscussionSessionChanged');
                return structuredClone(policy);
              },
            }) ?? undefined;
          }
          assertCurrent();
          source?.assertCurrent();
          if (
            !entry?.sessionId ||
            entry.sessionId !== original.sessionId ||
            !entry.lifecycleRevision ||
            entry.lifecycleRevision !== original.lifecycleRevision ||
            entry.archivedAt !== undefined ||
            entry.permissionMode !== permissionMode ||
            entry.sessionRoot !== params.cwd ||
            Object.entries(policy).some(
              ([name, value]) =>
                JSON.stringify(entry![name as keyof typeof entry]) !== JSON.stringify(value),
            )
          )
            throw new Error('teamDiscussionSessionChanged');
          members.push({
            agentId,
            sessionId: entry.sessionId,
            lifecycleRevision: entry.lifecycleRevision,
            sessionRoot: entry.sessionRoot,
            permissionMode,
          });
        }
        assertActive();
        respond(true, { members });
      } catch (error) {
        respond(false, undefined, {
          code: 'invalid_request',
          message: error instanceof Error ? error.message : 'teamDiscussionInvalidInput',
        });
      } finally {
        source?.release();
        release?.();
        preparing.delete(roomId);
      }
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod(
    TeamDiscussionGateway.Close,
    async request => {
      const { params, respond } = request;
      try {
        const { assertRequestCurrent: assertActive } = await bindCustody(request);
        assertActive();
        if (!ledger || !isTeamDiscussionId(params.roomId))
          throw new Error('teamDiscussionInvalidInput');
        const ids = parseTeamDiscussionAgentIds(params.agentIds, 1);
        ledger.closeRoom(params.roomId);
        const candidate = starting.get(params.roomId);
        candidate?.controller.abort();
        const active = [...runs.values()].filter(run => run.roomId === params.roomId);
        for (const run of active) run.controller.abort();
        await Promise.allSettled(active.map(run => run.promise));
        await candidate?.promise;
        await preparing.get(params.roomId);
        assertActive();
        const members = await Promise.all(ids.map(async agentId => {
          const entry = await getSessionEntryAsync({
            agentId,
            sessionKey: teamDiscussionSessionKey(params.roomId as string, agentId),
          });
          return {
            agentId,
            sessionId: entry?.sessionId,
            lifecycleRevision: entry?.lifecycleRevision,
          };
        }));
        assertActive();
        respond(true, { members });
      } catch (error) {
        respond(false, undefined, {
          code: 'invalid_request',
          message: error instanceof Error ? error.message : 'teamDiscussionUnavailable',
        });
      }
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod(
    TeamDiscussionGateway.Validate,
    async ({ params, respond }) => {
      const revision = serviceRevision;
      let source: Awaited<ReturnType<typeof sourcePolicy>>;
      const retained = new Map<string, PreparedSubject>();
      try {
        const cfg = structuredClone(api.runtime.config.current()) as OpenClawConfig;
        if (stopped || cfg.plugins?.entries?.['agent-team']?.enabled !== true)
          throw new Error('teamDiscussionDisabled');
        const send = parseTeamDiscussionSend(params.send);
        const room = params.room as TeamDiscussionRoom;
        if (!room || !Array.isArray(room.members)) throw new Error('teamDiscussionInvalidMembers');
        if (ledger?.isRoomClosed(room.id)) throw new Error('teamDiscussionNotFound');
        assertTeamDiscussionRecipients(room, send);
        const ids = parseTeamDiscussionAgentIds(
          room.members.map(member => member.agentId),
          2,
        );
        if (ids.some(id => !cfg.agents?.entries?.[id]))
          throw new Error('teamDiscussionInvalidMembers');
        source = await sourcePolicy(cfg, room);
        if (api.runtime.channel.commands.isControlCommandMessage(send.message, cfg))
          throw new Error('teamDiscussionCommandsUnavailable');
        await assertPreparedMembers(room, source, params.members as PreparedDiscussionMember[] | undefined, retained);
        if (stopped || revision !== serviceRevision || ledger?.isRoomClosed(room.id)) throw new Error('teamDiscussionDisabled');
        source?.assertCurrent();
        for (const policy of retained.values()) policy.assertCurrent();
        respond(true, { valid: true });
      } catch (error) {
        respond(true, {
          valid: false,
          error: error instanceof Error ? error.message : 'teamDiscussionInvalidInput',
        });
      } finally {
        for (const policy of retained.values()) policy.release();
        source?.release();
      }
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod(
    TeamDiscussionGateway.Start,
    async request => {
      const { params, respond } = request;
      let candidate: StartingDiscussion | undefined;
      let candidateRoomId: string | undefined;
      let source: Awaited<ReturnType<typeof sourcePolicy>>;
      const retained = new Map<string, PreparedSubject>();
      let admitted: ActiveDiscussion | undefined;
      const releaseCandidate = () => {
        if (!candidate) return;
        if (candidateRoomId && starting.get(candidateRoomId) === candidate) starting.delete(candidateRoomId);
        candidate.release();
      };
      try {
        assertOrganizerRequestActive(params.organizerExpiresAt);
        const requestedRoom = params.room as { id?: unknown } | undefined;
        if (isTeamDiscussionId(requestedRoom?.id) && isTeamDiscussionId(params.discussionId)) {
          candidateRoomId = requestedRoom.id;
          if (starting.has(candidateRoomId) || starting.size >= 256) throw new Error('teamDiscussionBusy');
          let release!: () => void;
          const promise = new Promise<void>(resolve => { release = resolve; });
          candidate = { discussionId: params.discussionId, revision: serviceRevision,
            controller: new AbortController(), promise, release };
          starting.set(candidateRoomId, candidate);
        }
        const { assertServiceCurrent, assertRequestCurrent: assertBackendCurrent } = await bindCustody(request);
        const assertRequestCurrent = () => {
          assertBackendCurrent();
          assertOrganizerRequestActive(params.organizerExpiresAt);
          if (candidate && (candidate.revision !== serviceRevision || candidate.controller.signal.aborted ||
              starting.get(candidateRoomId!) !== candidate || ledger?.isRoomClosed(candidateRoomId!)))
            throw new Error('teamDiscussionDisabled');
        };
        assertRequestCurrent();
        const cfg = structuredClone(api.runtime.config.current()) as OpenClawConfig;
        if (stopped || cfg.plugins?.entries?.['agent-team']?.enabled !== true)
          throw new Error('teamDiscussionDisabled');
        if (!isTeamDiscussionId(params.discussionId)) throw new Error('teamDiscussionInvalidInput');
        const send = parseTeamDiscussionSend(params.send);
        const initiator = parseTeamDiscussionInitiator(params.initiator);
        if (initiator.kind === 'organizer' && !cfg.agents?.entries?.[initiator.agentId])
          throw new Error('teamDiscussionInvalidMembers');
        const room = params.room as TeamDiscussionRoom;
        if (!room || room.id !== send.roomId || !Array.isArray(room.members))
          throw new Error('teamDiscussionInvalidMembers');
        const ids = parseTeamDiscussionAgentIds(
          room.members.map(member => member.agentId),
          2,
        );
        if (ids.some(id => !cfg.agents?.entries?.[id]))
          throw new Error('teamDiscussionInvalidMembers');
        if (ledger?.isRoomClosed(room.id)) throw new Error('teamDiscussionNotFound');
        const previous = runs.get(params.discussionId) ?? ledger?.read(params.discussionId);
        const fingerprint = createHash('sha256')
          .update(
            JSON.stringify([
              send.roomId,
              send.requestId,
              send.expectedRevision,
              send.message,
              [...send.selectedAgentIds].sort(),
              send.rounds,
              send.attachmentPaths ?? [],
              initiator,
              params.members,
              ...(params.resources === undefined
                ? []
                : [parseDiscussionResources(params.resources)]),
            ]),
          )
          .digest('hex');
        if (previous) {
          if (
            previous.roomId !== room.id ||
            (previous.fingerprint !== fingerprint &&
              previous.fingerprint !== 'cancelled-before-admission')
          )
            throw new Error('teamDiscussionRequestConflict');
          respond(true, snapshot(previous));
          return;
        }
        if (!Array.isArray(params.members)) throw new Error('teamDiscussionInvalidMembers');
        const preparedMembers = params.members as PreparedDiscussionMember[];
        source = await sourcePolicy(cfg, room, 'execute');
        const managedRoom = ledger?.isManagedRoom(room.id) === true;
        if (managedRoom || room.members.some(member => member.ownership !== 'source' &&
            !!subjects?.read(teamDiscussionSessionKey(room.id, member.agentId))) ||
            source || preparedMembers.some(member => member.runtimeId))
          await assertPreparedMembers(room, source, preparedMembers, retained);
        for (const member of room.members.filter(item => !managedRoom && item.ownership !== 'source')) {
          const key = teamDiscussionSessionKey(room.id, member.agentId);
          const entry = await getSessionEntryAsync({ agentId: member.agentId, sessionKey: key, readConsistency: 'latest' });
          // An absent native row cannot execute at the dispatcher boundary. An
          // existing guarded identity must never be downgraded by absent files
          // or by removing execution fields from the caller's projection.
          if (entry?.sessionId && entry.lifecycleRevision) {
            await assertLegacySubject(key, entry.sessionId, member.agentId, entry);
            assertRequestCurrent();
          }
        }
        if (
          [...runs.values()].some(
            run => run.roomId === room.id && (run.state === 'running' || run.state === 'unknown'),
          )
        )
          throw new Error('teamDiscussionBusy');
        if (runs.size >= 256) {
          for (const [id, entry] of runs) {
            if (entry.state !== 'running' && entry.state !== 'unknown') runs.delete(id);
            if (runs.size < 256) break;
          }
          if (runs.size >= 256) throw new Error('teamDiscussionBusy');
        }
        const run: ActiveDiscussion = {
          roomId: room.id,
          discussionId: params.discussionId,
          fingerprint,
          state: 'running',
          controller: new AbortController(),
          executions: [],
          settledRunIds: [],
          cleanupComplete: false,
          publicReferences: [],
          promise: Promise.resolve(),
        };
        const managed = preparedMembers.filter(member => member.runtimeId);
        if (managed.length && managed.length !== room.members.filter(member => member.ownership !== 'source').length)
          throw new Error('teamExecutionSelectionInvalid');
        if (managed.length) {
          if (!ledger?.isManagedRoom(room.id)) throw new Error('teamExecutionSelectionInvalid');
          run.memberPolicies = new Map();
          run.participantEpochs = new Map();
          run.provenanceSourceKey = teamDiscussionSessionKey(room.id, room.members.find(member => member.ownership !== 'source')!.agentId);
          for (const member of managed) {
            await verifyDiscussionMemberRuntime(api, member.runtimeId!, member.modelRef!, member.permissionMode, assertRequestCurrent);
            assertRequestCurrent();
            const key = teamDiscussionSessionKey(room.id, member.agentId);
            const anchored = retained.get(key);
            if (!anchored) throw new Error('teamDiscussionSessionChanged');
            const { subject } = anchored;
            await enrollSubjectOwner(subject, false, assertRequestCurrent, anchored);
            const security = await managedDiscussionSecurity(cfg, anchored.room, anchored.source, member.agentId, anchored.entry);
            assertRequestCurrent();
            assertMemberSecurityApplied(anchored.entry, security.patch);
            const configPolicy = (config: ReturnType<typeof api.runtime.config.current>) => JSON.stringify([
              config.tools, config.agents?.entries?.[member.agentId]?.tools, config.agents?.entries?.[member.agentId]?.sandbox,
            ]);
            const expectedConfig = configPolicy(cfg);
            const assertCurrent = () => {
              assertServiceCurrent();
              anchored.assertCurrent();
              if (configPolicy(api.runtime.config.current()) !== expectedConfig)
                throw new Error('teamDiscussionSessionChanged');
            };
            assertCurrent();
            run.memberPolicies.set(key, {
              assertCurrent, allowsTool: security.allowsTool, runtimeId: member.runtimeId!,
              sessionId: subject.sessionId, lifecycleRevision: subject.lifecycleRevision,
            });
          }
        }
        assertRequestCurrent();
        let dispatchFailed = false;
        let unknownExecutionBoundary = false;
        let enrollment: Promise<void> | undefined;
        const finish = (publishCleanup = false) => {
          if (unknownExecutionBoundary) {
            run.state = 'unknown';
            run.cleanupComplete = false;
            return persist(run, true);
          }
          if (!run.cleanupComplete) return;
          run.state = run.executions.some(execution => !run.settledRunIds.includes(execution.runId))
            ? 'unknown'
            : run.controller.signal.aborted
              ? 'cancelled'
              : dispatchFailed ||
                  run.executions.some(execution => execution.outcome !== 'completed')
                ? 'failed'
                : 'completed';
          return persist(run, !publishCleanup);
        };
        try {
          await persist(run);
          assertRequestCurrent();
        } catch (error) {
          run.state = 'unknown';
          persist(run, true);
          throw error;
        }
        runs.set(run.discussionId, run);
        admitted = run;
        releaseCandidate();
        run.promise = executeGroupDiscussion({
          cfg: inheritDiscussionConfig(cfg, room, preparedMembers),
          room,
          send,
          resources:
            params.resources === undefined ? undefined : parseDiscussionResources(params.resources),
          initiator,
          discussionId: run.discussionId,
          members: preparedMembers,
          memberProofs: retained,
          channelRuntime: api.runtime.channel,
          onAgentEvent: api.runtime.events.onAgentEvent,
          signal: run.controller.signal,
          assertSourceCurrent: composeDiscussionAuthority([source?.assertCurrent], assertServiceCurrent),
          sourceSessionPolicy: source
            ? discussionExecutionPolicyFingerprint(source.entry)
            : undefined,
          beforeParticipant: managed.length ? async agentId => {
            const member = managed.find(item => item.agentId === agentId);
            if (!member) return; // Borrowed source keeps its original native binding and policy.
            const policy = run.memberPolicies!.get(teamDiscussionSessionKey(room.id, agentId))!;
            policy.assertCurrent();
            await assertDiscussionMemberRuntimeAvailable(api, member.runtimeId!, member.modelRef!, member.permissionMode);
            policy.assertCurrent();
            const key = teamDiscussionSessionKey(room.id, agentId);
            const epoch = randomUUID();
            memberIngress.open({ sessionKey: key, sessionId: policy.sessionId, lifecycleRevision: policy.lifecycleRevision }, epoch);
            run.participantEpochs!.set(key, epoch);
          } : undefined,
          afterParticipant: managed.length ? agentId => {
            const key = teamDiscussionSessionKey(room.id, agentId);
            const epoch = run.participantEpochs!.get(key);
            if (epoch) {
              memberIngress.close(key, epoch);
              run.participantEpochs!.delete(key);
            }
          } : undefined,
          requireNativeRunIdentity: managed.length > 0,
          onUnobservedExecution: managed.length ? () => {
            if (unknownExecutionBoundary) return;
            unknownExecutionBoundary = true;
            finish();
          } : undefined,
          assertMemberCurrent: managed.length ? agentId => {
            run.memberPolicies!.get(teamDiscussionSessionKey(room.id, agentId))?.assertCurrent();
          } : undefined,
          onExecution: execution => {
            run.executions.push(execution);
            enrollment = persist(run);
            const epoch = run.participantEpochs?.get(execution.sessionKey);
            if (run.memberPolicies?.has(execution.sessionKey)) {
              const identity = { sessionKey: execution.sessionKey, sessionId: execution.sessionId,
                lifecycleRevision: execution.lifecycleRevision!, runId: execution.runId };
              if (epoch) memberIngress.start(identity, epoch);
            }
          },
          onOutcome: (agentId, outcome, runId) => {
            const execution = run.executions.find(item => item.agentId === agentId && item.runId === runId);
            if (execution) {
              memberIngress.retireRun(execution.sessionKey, execution.sessionId, execution.runId);
              execution.outcome = outcome;
              if (!run.settledRunIds.includes(execution.runId))
                run.settledRunIds.push(execution.runId);
              if (run.cleanupComplete || unknownExecutionBoundary) finish();
              else persist(run, true);
            }
          },
          onReference: ({ agentId, sessionId, entryId }) => {
            run.publicReferences.push({ agentId, sessionId, entryId });
            persist(run, true);
          },
          registerOutbound: send => {
            outbound.set(room.id, send);
            return () => {
              if (outbound.get(room.id) === send) outbound.delete(room.id);
            };
          },
        })
          .catch(() => {
            dispatchFailed = true;
          })
          .then(async () => {
            run.cleanupComplete = !unknownExecutionBoundary;
            try {
              if (unknownExecutionBoundary) await enrollment;
              else await finish(true);
            } catch {
              run.state = 'unknown';
              run.cleanupComplete = false;
              persist(run, true);
            }
          });
        // Keep the Gateway admission scope alive after the accepted response.
        // Detached work would inherit a closed scope and be rejected as draining.
        try { respond(true, snapshot(run)); }
        finally { await run.promise; }
      } catch (error) {
        respond(false, undefined, {
          code: 'invalid_request',
          message: error instanceof Error ? error.message : 'teamDiscussionInvalidInput',
        });
      } finally {
        admitted?.memberPolicies?.clear();
        for (const [key, epoch] of admitted?.participantEpochs ?? []) memberIngress.close(key, epoch);
        admitted?.participantEpochs?.clear();
        for (const policy of retained.values()) policy.release();
        source?.release();
        releaseCandidate();
      }
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod(
    TeamDiscussionGateway.Status,
    ({ params, respond }) => {
      const run = isTeamDiscussionId(params.discussionId)
        ? (runs.get(params.discussionId) ?? ledger?.snapshot(params.discussionId))
        : undefined;
      respond(true, run && run.roomId === params.roomId ? snapshot(run) : { state: 'unknown' });
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    TeamDiscussionGateway.Stop,
    async request => {
      const { params, respond } = request;
      try {
        const requestGuards = captureRequestGuards(request);
        requestGuards.assertRequestCurrent();
        const candidate = isTeamDiscussionId(params.roomId) && isTeamDiscussionId(params.discussionId)
          ? starting.get(params.roomId) : undefined;
        if (candidate && candidate.discussionId === params.discussionId) candidate.controller.abort();
        const { assertRequestCurrent: assertActive } = await bindCustody(request);
        requestGuards.assertRequestCurrent();
        assertActive();
        if (candidate && candidate.discussionId === params.discussionId) {
          await candidate.promise;
          assertActive();
        }
        const run =
          typeof params.discussionId === 'string' ? runs.get(params.discussionId) : undefined;
        if (!run || run.roomId !== params.roomId) {
          if (
            !ledger ||
            !isTeamDiscussionId(params.discussionId) ||
            !isTeamDiscussionId(params.roomId)
          ) {
            respond(false, undefined, {
              code: 'invalid_request',
              message: 'teamDiscussionInvalidInput',
            });
            return;
          }
          const previous = ledger.read(params.discussionId);
          if (previous && previous.roomId !== params.roomId) {
            respond(false, undefined, {
              code: 'invalid_request',
              message: 'teamDiscussionInvalidInput',
            });
            return;
          }
          const receipt = previous ?? {
            roomId: params.roomId,
            discussionId: params.discussionId,
            fingerprint: 'cancelled-before-admission',
            owner: ledger.owner,
            state: 'cancelled' as const,
            executions: [],
          };
          await ledger.write(receipt);
          respond(true, snapshot(receipt));
          return;
        }
        run.controller.abort();
        await run.promise;
        assertActive();
        respond(true, snapshot(run));
      } catch (error) {
        respond(false, undefined, {
          code: 'invalid_request',
          message: error instanceof Error ? error.message : 'teamDiscussionUnavailable',
        });
      }
    },
    { scope: 'operator.admin' },
  );
}
