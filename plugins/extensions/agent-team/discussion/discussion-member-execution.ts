import { AgentExecutionRuntimeId, AgentExecutionUseCase,   type ExecutionBindingConfirmation,parseAgentExecutionSelectionShape } from '@app-plugin/sdk/agent-execution';
import type { OpenClawConfig, OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { parseAgentSessionKey } from 'openclaw/plugin-sdk/routing';
import { getSessionEntryAsync, prepareSessionEntryPatch, type SessionEntry } from 'openclaw/plugin-sdk/session-store-runtime';

import type { DiscussionMemberExecution } from '../contracts/discussionExecution';
import { assertTeamRuntimeUseCase, resolveTeamRuntimeSelection } from '../contracts/runtimeAdmission';
import { type TeamDiscussionRoom,teamDiscussionSessionKey } from '../contracts/teamDiscussion';
import type { PreparedDiscussionMember } from './discussion-execution';
import { captureDiscussionSourcePolicy, composeDiscussionAuthority, discussionExecutionPolicyFingerprint,
  discussionSessionPolicy, discussionSessionPolicyFingerprint, resolveDiscussionMemberSecurity } from './discussion-source-policy';

type SourcePolicy = Awaited<ReturnType<typeof captureDiscussionSourcePolicy>>;
type MemberPreparation = {
  room: TeamDiscussionRoom;
  selection: DiscussionMemberExecution;
  source: SourcePolicy;
  permissionMode: string;
  /** Revalidate the active request and its captured source policy. */
  assertCurrent(): void;
};
type MemberCreation = {
  key?: string;
  sessionId?: string;
  entry?: { lifecycleRevision?: string };
  resolved?: { modelProvider?: string; model?: string };
};
const modelRef = (entry: SessionEntry) => entry.providerOverride && entry.modelOverride
  ? `${entry.providerOverride}/${entry.modelOverride}` : undefined;
const rpc = <T>(api: OpenClawPluginApi, method: string, params: Record<string, unknown>) =>
  api.runtime.gateway.request<T>(method, params, { scopes: ['operator.admin', 'operator.read'] });

/** A reservation must guard the same key that native routing will execute. */
export function assertCanonicalDiscussionSessionKey(sessionKey: string): void {
  const parsed = parseAgentSessionKey(sessionKey);
  if (!parsed || `agent:${parsed.agentId}:${parsed.rest}` !== sessionKey)
    throw new Error('teamDiscussionSessionChanged');
}

/** No prompt or group subject creation. Defaults resolve once in the owning native catalog. */
export async function resolveDiscussionExecution(api: OpenClawPluginApi, input: {
  agentId: string; selection: unknown; permissionMode: string;
}): Promise<{ runtimeId: string; modelRef: string }> {
  const selection = parseAgentExecutionSelectionShape(input.selection);
  const cfg = api.runtime.config.current() as OpenClawConfig;
  if (!cfg.agents?.entries?.[input.agentId] || selection.authProfileRef)
    throw new Error('teamExecutionRuntimeNotVerified');
  if (selection.runtimeId === AgentExecutionRuntimeId.OpenClaw) {
    if (selection.model.kind === 'native') throw new Error('teamExecutionSelectionInvalid');
    if (selection.model.kind === 'provider') return { runtimeId: selection.runtimeId, modelRef: selection.model.ref };
    const { resolveDefaultModelForAgent } = await import('openclaw/plugin-sdk/agent-runtime');
    const resolved = resolveDefaultModelForAgent({ cfg, agentId: input.agentId });
    if (!resolved?.provider || !resolved.model) throw new Error('teamExecutionSelectionInvalid');
    return { runtimeId: selection.runtimeId, modelRef: `${resolved.provider}/${resolved.model}` };
  }
  const { runtimeId, modelRef } = await resolveTeamRuntimeSelection({ selection, useCase: AgentExecutionUseCase.Discussion,
    permissionMode: input.permissionMode, resolve: params => rpc(api, 'acpx.agentRuntimes.resolve', params) });
  return { runtimeId, modelRef };
}

const productPermissionModes: Readonly<Record<string, string>> = { guarded: 'ask', workspace: 'auto', full: 'full' };

function nativeModelId(runtimeId: string, ref: string): string {
  if (typeof ref !== 'string' || !ref.startsWith(`${runtimeId}/`) || ref.length > 1024 ||
      !/^[^\s/\0]+\/[^\s\0]+$/u.test(ref))
    throw new Error('teamExecutionSelectionInvalid');
  return ref.slice(runtimeId.length + 1);
}

function hasCurrentDiscussionModel(inventory: unknown, runtimeId: string, modelId: string, permissionMode: string): boolean {
  const rows = (inventory as { runtimes?: unknown } | null)?.runtimes;
  if (!Array.isArray(rows) || rows.length > 32) return false;
  const matches = rows.filter(row => row && typeof row === 'object' && row.runtimeId === runtimeId);
  if (matches.length !== 1) return false;
  const models = matches[0].verifiedDiscussionModelIds;
  if (!Array.isArray(models) || !models.includes(modelId)) return false;
  assertTeamRuntimeUseCase(inventory, runtimeId, AgentExecutionUseCase.Discussion, permissionMode);
  return true;
}

export async function verifyDiscussionMemberRuntime(
  api: OpenClawPluginApi, runtimeId: string, expectedModelRef: string, permissionMode: string,
  assertCurrent: () => void,
): Promise<void> {
  if (runtimeId === AgentExecutionRuntimeId.OpenClaw) return;
  const modelId = nativeModelId(runtimeId, expectedModelRef);
  const productMode = productPermissionModes[permissionMode] ?? '';
  assertCurrent();
  await resolveTeamRuntimeSelection({
    selection: { runtimeId, model: { kind: 'native', id: modelId } },
    expectedModelRef, useCase: AgentExecutionUseCase.Discussion,
    permissionMode: productMode,
    resolve: params => rpc(api, 'acpx.agentRuntimes.resolve', params) });
  assertCurrent();
}

/** Read-only check at dispatch. The run factory still attests the live CLI and exact active model. */
export async function assertDiscussionMemberRuntimeAvailable(
  api: OpenClawPluginApi, runtimeId: string, expectedModelRef: string, permissionMode: string,
): Promise<void> {
  if (runtimeId === AgentExecutionRuntimeId.OpenClaw) return;
  const modelId = nativeModelId(runtimeId, expectedModelRef);
  const inventory = await rpc(api, 'acpx.agentRuntimes.list', {});
  if (!hasCurrentDiscussionModel(inventory, runtimeId, modelId, productPermissionModes[permissionMode] ?? ''))
    throw new Error('teamExecutionRuntimeNotVerified');
}

export async function managedDiscussionSecurity(
  cfg: OpenClawConfig, room: Pick<TeamDiscussionRoom, 'summarySource'>, source: SourcePolicy, agentId: string, entry: SessionEntry,
): Promise<{ patch: Partial<SessionEntry>; allowsTool(name: string): boolean }> {
  if (!source || !room.summarySource) return { patch: {}, allowsTool: () => true };
  const { toolPolicy } = await import('openclaw/plugin-sdk/agent-harness-runtime');
  return resolveDiscussionMemberSecurity(cfg, room.summarySource.agentId, source.entry, agentId, entry,
    toolPolicy.createToolPolicyMatcher);
}

function isDefaultModel(entry: SessionEntry): boolean {
  return entry.modelOverrideSource === 'default' &&
    entry.providerOverride === undefined && entry.modelOverride === undefined;
}

async function createDiscussionMember(
  api: OpenClawPluginApi,
  input: MemberPreparation,
  key: string,
  read: () => Promise<SessionEntry | undefined>,
): Promise<SessionEntry> {
  const { room, selection } = input;
  input.assertCurrent();
  const created = await rpc<MemberCreation>(api, 'sessions.create', {
    key, agentId: selection.agentId, cwd: room.cwd, permissionMode: input.permissionMode,
    model: selection.modelRef, agentRuntime: selection.selection.runtimeId,
  });
  input.assertCurrent();
  const entry = await read();
  input.assertCurrent();
  const sessionId = created?.sessionId;
  if (created?.key !== key.toLowerCase() || !sessionId || entry?.sessionId !== sessionId)
    throw new Error('teamDiscussionSessionChanged');
  if (selection.selection.runtimeId !== AgentExecutionRuntimeId.OpenClaw ||
      !isDefaultModel(entry)) return entry;

  // Native creation represents a selection equal to the configured default as
  // an unpinned session. Fix the model proved by this exact create receipt.
  const { modelProvider, model } = created.resolved ?? {};
  const revision = created.entry?.lifecycleRevision;
  if (!revision || !modelProvider || !model || `${modelProvider}/${model}` !== selection.modelRef)
    throw new Error('teamDiscussionSessionChanged');
  const matchesIdentity = (current: SessionEntry | undefined): current is SessionEntry =>
    current?.sessionId === sessionId && current.lifecycleRevision === revision &&
    current.sessionRoot === room.cwd && current.archivedAt === undefined &&
    current.agentRuntimeOverride === AgentExecutionRuntimeId.OpenClaw;
  if (!matchesIdentity(entry)) throw new Error('teamDiscussionSessionChanged');

  input.assertCurrent();
  const pinned = await prepareSessionEntryPatch({
    agentId: selection.agentId,
    sessionKey: key,
    preserveActivity: true,
    requireWriteSuccess: true,
    authority: { kind: 'source', source: composeDiscussionAuthority([input.source?.assertCurrent], input.assertCurrent) },
    prepare(current) {
      input.assertCurrent();
      if (!matchesIdentity(current) || !isDefaultModel(current))
        throw new Error('teamDiscussionSessionChanged');
      return {
        providerOverride: modelProvider,
        modelOverride: model,
        modelOverrideSource: 'user',
        modelOverrideRouteResolution: 'resolved',
      };
    },
  });
  input.assertCurrent();
  const current = await read();
  input.assertCurrent();
  if (!pinned || !matchesIdentity(current)) throw new Error('teamDiscussionSessionChanged');
  return current;
}

/** One exact Team-owned subject. Creation is permitted only by this original reserved intent. */
export async function prepareDiscussionMemberExecution(api: OpenClawPluginApi, input: MemberPreparation & {
  beforeCreate?(sessionKey: string): Promise<void>;
}): Promise<PreparedDiscussionMember & { runtimeId: string; modelRef: string; executionBinding: ExecutionBindingConfirmation }> {
  const { room, selection } = input;
  const key = teamDiscussionSessionKey(room.id, selection.agentId);
  assertCanonicalDiscussionSessionKey(key);
  const read = () => getSessionEntryAsync({ agentId: selection.agentId, sessionKey: key, readConsistency: 'latest' });
  input.assertCurrent();
  if (selection.selection.authProfileRef || room.members?.some(member => member.agentId === selection.agentId && member.ownership === 'source'))
    throw new Error('teamExecutionSelectionInvalid');
  let entry = await read();
  await verifyDiscussionMemberRuntime(api, selection.selection.runtimeId, selection.modelRef, input.permissionMode, input.assertCurrent);
  input.assertCurrent();
  if (!entry && selection.create) {
    await input.beforeCreate?.(key);
    input.assertCurrent();
    if (await read()) throw new Error('teamDiscussionSessionChanged');
    entry = await createDiscussionMember(api, input, key, read);
  }
  if (!entry?.sessionId || !entry.lifecycleRevision || entry.sessionRoot !== room.cwd || entry.archivedAt !== undefined ||
      entry.agentRuntimeOverride !== selection.selection.runtimeId || modelRef(entry) !== selection.modelRef ||
      (selection.confirmation && (selection.confirmation.sessionKey !== key ||
        selection.confirmation.sessionId !== entry.sessionId || selection.confirmation.lifecycleRevision !== entry.lifecycleRevision)))
    throw new Error('teamDiscussionSessionChanged');
  const original = structuredClone(entry);
  const cfg = api.runtime.config.current() as OpenClawConfig;
  const security = await managedDiscussionSecurity(cfg, room, input.source, selection.agentId, entry);
  input.assertCurrent();
  if (selection.selection.runtimeId !== AgentExecutionRuntimeId.OpenClaw &&
      (security.patch.permissionMode ?? entry.permissionMode) !== 'full') throw new Error('teamExecutionRuntimeNotVerified');
  const assertCurrent = (current: SessionEntry | undefined) => {
    if (!current || current.sessionId !== original.sessionId || current.lifecycleRevision !== original.lifecycleRevision ||
        current.sessionRoot !== room.cwd || current.agentRuntimeOverride !== selection.selection.runtimeId ||
        modelRef(current) !== selection.modelRef) throw new Error('teamDiscussionSessionChanged');
  };
  if (Object.entries(security.patch).some(([name, value]) => JSON.stringify(entry![name as keyof SessionEntry]) !== JSON.stringify(value)))
    await prepareSessionEntryPatch({ agentId: selection.agentId, sessionKey: key, preserveActivity: true,
      requireWriteSuccess: true, authority: { kind: 'source', source: composeDiscussionAuthority([input.source?.assertCurrent], input.assertCurrent) }, prepare(current) {
        input.assertCurrent();
        assertCurrent(current);
        if (discussionSessionPolicyFingerprint(current) !== discussionSessionPolicyFingerprint(original))
          throw new Error('teamDiscussionSessionChanged');
        return structuredClone(security.patch);
      } });
  input.assertCurrent();
  entry = (await read())!;
  input.assertCurrent();
  assertCurrent(entry);
  const confirmation = { sessionKey: key, sessionId: entry.sessionId, lifecycleRevision: entry.lifecycleRevision!,
    runtimeId: selection.selection.runtimeId, modelRef: selection.modelRef };
  return { agentId: selection.agentId, sessionId: entry.sessionId, lifecycleRevision: entry.lifecycleRevision!,
    sessionRoot: entry.sessionRoot!, permissionMode: entry.permissionMode!,
    runtimeId: selection.selection.runtimeId, modelRef: selection.modelRef,
    policyFingerprint: fixedDiscussionMemberPolicy(entry), executionBinding: confirmation };
}

export function fixedDiscussionMemberPolicy(entry: SessionEntry): string {
  return JSON.stringify([entry.agentRuntimeOverride, modelRef(entry), entry.authProfileOverride,
    discussionExecutionPolicyFingerprint(entry)]);
}

/** Preserve the proven builtin source inheritance path while pinning its original model intent. */
export async function prepareFrozenBuiltinDiscussionMemberExecution(
  api: OpenClawPluginApi, input: MemberPreparation,
): Promise<PreparedDiscussionMember & { executionBinding: ExecutionBindingConfirmation }> {
  const { room, selection } = input;
  if (selection.selection.runtimeId !== AgentExecutionRuntimeId.OpenClaw || selection.selection.model.kind === 'native' || selection.selection.authProfileRef)
    throw new Error('teamExecutionSelectionInvalid');
  const key = teamDiscussionSessionKey(room.id, selection.agentId);
  const read = () => getSessionEntryAsync({ agentId: selection.agentId, sessionKey: key, readConsistency: 'latest' });
  input.assertCurrent();
  let entry = await read();
  if (!entry && selection.create) entry = await createDiscussionMember(api, input, key, read);
  if (!entry?.sessionId || !entry.lifecycleRevision || entry.sessionRoot !== room.cwd || entry.archivedAt !== undefined ||
      entry.agentRuntimeOverride !== AgentExecutionRuntimeId.OpenClaw || modelRef(entry) !== selection.modelRef ||
      (selection.confirmation && (selection.confirmation.sessionKey !== key ||
        selection.confirmation.sessionId !== entry.sessionId || selection.confirmation.lifecycleRevision !== entry.lifecycleRevision)))
    throw new Error('teamDiscussionSessionChanged');
  const original = structuredClone(entry);
  const policy: Partial<SessionEntry> = input.source ? discussionSessionPolicy(input.source.entry)
    : { permissionMode: input.permissionMode as SessionEntry['permissionMode'] };
  for (const name of ['agentRuntimeOverride', 'providerOverride', 'modelOverride', 'modelOverrideSource',
    'modelOverrideRouteResolution', 'modelOverrideFallbackOriginProvider', 'modelOverrideFallbackOriginModel',
    'authProfileOverride', 'authProfileOverrideSource', 'authProfileOverrideCompactionCount'] as const) delete policy[name];
  const assertCurrent = (current: SessionEntry | undefined) => {
    if (!current || current.sessionId !== original.sessionId || current.lifecycleRevision !== original.lifecycleRevision ||
        current.sessionRoot !== room.cwd || current.agentRuntimeOverride !== AgentExecutionRuntimeId.OpenClaw ||
        modelRef(current) !== selection.modelRef) throw new Error('teamDiscussionSessionChanged');
  };
  if (input.source && entry.sandbox === 'required') throw new Error('teamDiscussionSourcePolicyUnsupported');
  if (Object.entries(policy).some(([name, value]) => JSON.stringify(entry![name as keyof SessionEntry]) !== JSON.stringify(value)))
    await prepareSessionEntryPatch({ agentId: selection.agentId, sessionKey: key, preserveActivity: true,
      requireWriteSuccess: true, authority: { kind: 'source', source: composeDiscussionAuthority([input.source?.assertCurrent], input.assertCurrent) }, prepare(current) {
        input.assertCurrent();
        assertCurrent(current);
        if (discussionSessionPolicyFingerprint(current) !== discussionSessionPolicyFingerprint(original))
          throw new Error('teamDiscussionSessionChanged');
        return structuredClone(policy);
      } });
  input.assertCurrent();
  entry = (await read())!;
  input.assertCurrent();
  assertCurrent(entry);
  return { agentId: selection.agentId, sessionId: entry.sessionId, lifecycleRevision: entry.lifecycleRevision!,
    sessionRoot: entry.sessionRoot!, permissionMode: entry.permissionMode!, frozenBuiltinModelRef: selection.modelRef,
    executionBinding: { sessionKey: key, sessionId: entry.sessionId, lifecycleRevision: entry.lifecycleRevision!,
      runtimeId: AgentExecutionRuntimeId.OpenClaw, modelRef: selection.modelRef } };
}
