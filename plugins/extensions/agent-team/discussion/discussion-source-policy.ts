import type { OpenClawConfig } from 'openclaw/plugin-sdk/core';
import { captureSessionEntryCurrentCheckAsync, composeSessionEntryCommitGuards } from 'openclaw/plugin-sdk/session-binding-runtime';
import type { SessionEntry, SessionEntrySourceAuthority } from 'openclaw/plugin-sdk/session-store-runtime';

import type { TeamDiscussionRoom } from '../contracts/teamDiscussion';

/** Creation-owned isolation cannot be added to an existing independent member. */
export function hasUnsupportedDiscussionSourcePolicy(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return entry.sandbox === 'required';
}

export const discussionExecutionPolicyFields = [
  'permissionMode',
  'toolOverrides',
  'inheritedToolPolicyVersion',
  'inheritedToolPolicySource',
  'inheritedToolAllow',
  'inheritedToolDeny',
  'execHost',
  'execNode',
  'execCwd',
  'elevatedLevel',
  'sandboxMode',
  'nativeRuntimeConsent',
] as const satisfies readonly (keyof SessionEntry)[];

const sessionPolicyKeys = [
  ...discussionExecutionPolicyFields,
  'providerOverride',
  'modelOverride',
  'modelOverrideSource',
  'modelOverrideRouteResolution',
  'modelOverrideFallbackOriginProvider',
  'modelOverrideFallbackOriginModel',
  'agentRuntimeOverride',
  'contextWindow',
  'thinkingLevel',
  'fastMode',
  'verboseLevel',
  'traceLevel',
  'reasoningLevel',
  'authProfileOverride',
  'authProfileOverrideSource',
  'authProfileOverrideCompactionCount',
] as const satisfies readonly (keyof SessionEntry)[];

const agentPolicyKeys = [
  'model',
  'utilityModel',
  'decisionModel',
  'models',
  'modelPolicy',
  'thinkingDefault',
  'verboseDefault',
  'toolProgressDetail',
  'reasoningDefault',
  'fastModeDefault',
  'skills',
  'subagents',
  'embeddedAgent',
  'params',
  'runtime',
  'sandbox',
  'tools',
  'skillsLimits',
  'contextLimits',
] as const;

/** Supported source ceiling algebra; unfamiliar routing/profile policy stays closed. */
export function resolveDiscussionMemberSecurity(
  cfg: OpenClawConfig, sourceAgentId: string, source: SessionEntry,
  memberAgentId: string, member: SessionEntry,
  createMatcher: (policy: { allow?: string[]; deny?: string[] }) => (name: string) => boolean,
): { patch: Partial<SessionEntry>; allowsTool(name: string): boolean } {
  const unsupported = (): never => { throw new Error('teamDiscussionSourcePolicyUnsupported'); };
  const agents = cfg.agents?.entries;
  const sourceAgent = agents?.[sourceAgentId];
  if (sourceAgentId === memberAgentId || !sourceAgent || !agents?.[memberAgentId] ||
      hasUnsupportedDiscussionSourcePolicy(source) || hasUnsupportedDiscussionSourcePolicy(member))
    return unsupported();
  const sourceTools = sourceAgent.tools;
  const sourceModelPolicy = sourceAgent.modelPolicy;
  if (sourceModelPolicy !== undefined && JSON.stringify(sourceModelPolicy) !== '{}') return unsupported();
  if ((cfg.tools?.profile && cfg.tools.profile !== 'full') ||
      Object.keys(cfg.tools?.byProvider ?? {}).length ||
      (sourceTools && Object.keys(sourceTools).some(key => !['allow', 'deny', 'alsoAllow', 'profile'].includes(key))) ||
      (sourceTools?.profile && sourceTools.profile !== 'full') ||
      (sourceAgent.sandbox?.mode && sourceAgent.sandbox.mode !== 'off'))
    return unsupported();
  const list = (value: unknown): string[] | undefined => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length > 256 || value.some(item => typeof item !== 'string' || !item || item.length > 256))
      return unsupported();
    return value as string[];
  };
  const allow = list(sourceTools?.allow);
  const sourceMatcher = createMatcher({
    ...(allow ? { allow: [...allow, ...(list(sourceTools?.alsoAllow) ?? [])] } : {}),
    deny: list(sourceTools?.deny),
  });
  const inheritedMatcher = createMatcher({
    allow: list(source.inheritedToolAllow), deny: list(source.inheritedToolDeny),
  });
  const permissionRank: Record<string, number> = { guarded: 0, workspace: 1, full: 2 };
  if (permissionRank[source.permissionMode ?? ''] === undefined || permissionRank[member.permissionMode ?? ''] === undefined)
    return unsupported();
  const permissionMode = permissionRank[source.permissionMode!] < permissionRank[member.permissionMode!]
    ? source.permissionMode : member.permissionMode;
  const patch: Partial<SessionEntry> = { permissionMode, elevatedLevel: 'off' };
  for (const name of ['execHost', 'execNode', 'execCwd'] as const) {
    if (source[name] !== member[name]) return unsupported();
  }
  if ((source.sandboxMode !== undefined && source.sandboxMode !== 'off') ||
      (member.sandboxMode !== undefined && member.sandboxMode !== 'off')) return unsupported();
  const left = source.toolOverrides;
  const right = member.toolOverrides;
  for (const overrides of [left, right]) {
    if (!overrides) continue;
    if (typeof overrides !== 'object' || Array.isArray(overrides) ||
        Object.keys(overrides).some(key => !['mcpServers', 'skills', 'mcpToolsDeny', 'webSearch'].includes(key)) ||
        (overrides.webSearch !== undefined && typeof overrides.webSearch !== 'boolean')) return unsupported();
    for (const map of [overrides.mcpServers, overrides.skills])
      if (map !== undefined && (typeof map !== 'object' || !map || Array.isArray(map) ||
          Object.values(map).some(value => typeof value !== 'boolean'))) return unsupported();
    if (overrides.mcpToolsDeny !== undefined &&
        (typeof overrides.mcpToolsDeny !== 'object' || !overrides.mcpToolsDeny || Array.isArray(overrides.mcpToolsDeny))) return unsupported();
    for (const names of Object.values(overrides.mcpToolsDeny ?? {})) list(names);
  }
  const booleanMeet = (a: Record<string, boolean> = {}, b: Record<string, boolean> = {}) =>
    Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(key =>
      a[key] === false || b[key] === false ? [[key, false]] : a[key] === true && b[key] === true ? [[key, true]] : []));
  if (left || right) patch.toolOverrides = {
    mcpServers: booleanMeet(left?.mcpServers, right?.mcpServers),
    skills: booleanMeet(left?.skills, right?.skills),
    mcpToolsDeny: Object.fromEntries([...new Set([
      ...Object.keys(left?.mcpToolsDeny ?? {}), ...Object.keys(right?.mcpToolsDeny ?? {}),
    ])].map(key => [key, [...new Set([...(left?.mcpToolsDeny?.[key] ?? []), ...(right?.mcpToolsDeny?.[key] ?? [])])]])),
    ...(left?.webSearch === false || right?.webSearch === false ? { webSearch: false } : {}),
  };
  return { patch, allowsTool: name => sourceMatcher(name) && inheritedMatcher(name) };
}

/** Explicit undefined values clear a member's stale settings when the source clears them. */
export function discussionSessionPolicy(entry: SessionEntry): Partial<SessionEntry> {
  return Object.fromEntries(
    sessionPolicyKeys.map(key => [key, structuredClone(entry[key])]),
  ) as Partial<SessionEntry>;
}

export function discussionSessionPolicyFingerprint(entry: SessionEntry): string {
  return JSON.stringify(discussionSessionPolicy(entry));
}

/** Native auth rotation and model fallback may update selection while a run executes. */
export function discussionExecutionPolicyFingerprint(entry: SessionEntry): string {
  return JSON.stringify(Object.fromEntries(discussionExecutionPolicyFields.map(key => [key, entry[key]])));
}

function sourceConfigPolicy(cfg: OpenClawConfig, agentId: string) {
  const agent = cfg.agents?.entries?.[agentId] as Record<string, unknown> | undefined;
  return Object.fromEntries(agentPolicyKeys.map(key => [key, agent?.[key]]));
}

/** Per-dispatch projection keeps each member's own role files and canonical workspace. */
export function inheritDiscussionConfig(
  cfg: OpenClawConfig,
  room: TeamDiscussionRoom,
  memberSelections?: readonly { agentId: string; runtimeId?: string; modelRef?: string; frozenBuiltinModelRef?: string }[],
): OpenClawConfig {
  if (memberSelections?.some(member => member.runtimeId)) {
    const entries = { ...cfg.agents?.entries };
    for (const member of memberSelections.filter(item => item.runtimeId)) {
      if (!member.modelRef || !entries[member.agentId]) throw new Error('teamExecutionSelectionInvalid');
      entries[member.agentId] = { ...entries[member.agentId], model: { primary: member.modelRef, fallbacks: [] } };
    }
    return { ...cfg, agents: { ...cfg.agents, entries } };
  }
  if (!room.summarySource && !memberSelections?.some(member => member.frozenBuiltinModelRef)) return cfg;
  const entries = { ...cfg.agents?.entries };
  if (room.summarySource) {
    const policy = sourceConfigPolicy(cfg, room.summarySource.agentId);
    for (const member of room.members) {
      if (member.ownership === 'source') continue;
      entries[member.agentId] = { ...entries[member.agentId], ...structuredClone(policy) };
    }
  }
  for (const member of memberSelections ?? []) {
    if (member.frozenBuiltinModelRef) entries[member.agentId] = { ...entries[member.agentId],
      model: { primary: member.frozenBuiltinModelRef, fallbacks: [] } };
  }
  return { ...cfg, agents: { ...cfg.agents, entries } };
}

/** Keep the host check and the worker's prepared row predicates in one authority. */
export function composeDiscussionAuthority(
  sources: readonly ((() => void) | undefined)[],
  assertHost: () => void,
): SessionEntrySourceAuthority {
  // The locked bundled JS facade infers its scoped (possibly empty) preparation
  // in the general method's return type, although the unscoped preparation is total.
  return composeSessionEntryCommitGuards(sources, (assertSources: () => void) => {
    assertHost();
    assertSources();
  }) as SessionEntrySourceAuthority;
}

/** Retain full session-entry fields on the source checked by the mutation worker. */
export function captureDiscussionSession(
  coordinates: { agentId: string; sessionKey: string },
  fields: readonly (keyof SessionEntry)[],
) {
  // The bundled SDK's entry-current type is shared with the narrower
  // admission projection. This source uses the owner's full entry.
  return captureSessionEntryCurrentCheckAsync({
    ...coordinates,
    fields: fields as Parameters<typeof captureSessionEntryCurrentCheckAsync>[0]['fields'],
    errorMessage: 'teamDiscussionSessionChanged',
  });
}

export async function captureDiscussionSourcePolicy(
  cfg: OpenClawConfig,
  room: Pick<TeamDiscussionRoom, 'cwd' | 'sourceSessionId' | 'summarySource'>,
  currentConfig: () => OpenClawConfig = () => cfg,
  phase: 'prepare' | 'execute' = 'prepare',
) {
  const source = room.summarySource;
  if (!source) return undefined;
  if (
    !room.sourceSessionId ||
    source.sessionKey !== `agent:${source.agentId}:justdo:${room.sourceSessionId}` ||
    !cfg.agents?.entries?.[source.agentId]
  )
    throw new Error('teamDiscussionSessionChanged');
  const coordinates = { agentId: source.agentId, sessionKey: source.sessionKey };
  const runtimeFields = [
    'sessionRoot', 'archivedAt', 'agentRuntimeOverride', 'acp', 'sandbox',
  ] as const satisfies readonly (keyof SessionEntry)[];
  const policyConfig = () => {
    const config = currentConfig();
    // The source and member sessions already have an explicit room root.
    const { cwd: _cwd, ...defaults } = config.agents?.defaults ?? {};
    return JSON.stringify([sourceConfigPolicy(config, source.agentId), defaults, config.tools]);
  };
  const expectedConfig = policyConfig();
  const assertConfig = () => {
    if (policyConfig() !== expectedConfig) throw new Error('teamDiscussionSessionChanged');
  };
  const fields = phase === 'execute'
    ? [...runtimeFields, ...discussionExecutionPolicyFields]
    : [...runtimeFields, 'agentHarnessId', ...sessionPolicyKeys] as const;
  const selected = await captureDiscussionSession(coordinates, fields);
  try {
    const entry = selected.entry;
    if (
      !entry ||
      entry.sessionId !== source.sessionId ||
      entry.lifecycleRevision !== source.lifecycleRevision ||
      entry.sessionRoot !== room.cwd ||
      entry.archivedAt !== undefined
    )
      throw new Error('teamDiscussionSessionChanged');
    assertDiscussionRuntime(currentConfig(), source.agentId, entry);
    if (hasUnsupportedDiscussionSourcePolicy(entry)) throw new Error('teamDiscussionSourcePolicyUnsupported');
    const assertCurrent = composeDiscussionAuthority([selected.source], assertConfig);
    assertCurrent();
    return { entry, assertCurrent, release: selected.release };
  } catch (error) {
    selected.release();
    throw error;
  }
}

/** Only the embedded OpenClaw runtime has a verified per-turn tool boundary. */
export function assertDiscussionRuntime(config: unknown, agentId: string, value?: unknown): void {
  const cfg = config as {
    agents?: {
      defaults?: { models?: Record<string, { agentRuntime?: { id?: string } }> };
      entries?: Record<
        string,
        { runtime?: { type?: string }; models?: Record<string, { agentRuntime?: { id?: string } }> }
      >;
    };
  };
  const agent = cfg.agents?.entries?.[agentId];
  const entry = (value ?? {}) as {
    acp?: unknown;
    agentRuntimeOverride?: string;
    agentHarnessId?: string;
  };
  const alternative = (id?: string) => !!id && !['openclaw', 'auto', 'default'].includes(id);
  if (
    agent?.runtime?.type === 'acp' ||
    entry.acp ||
    alternative(entry.agentRuntimeOverride) ||
    alternative(entry.agentHarnessId) ||
    (entry.agentRuntimeOverride !== 'openclaw' && Object.values({ ...cfg.agents?.defaults?.models, ...agent?.models }).some(model =>
      alternative(model.agentRuntime?.id),
    ))
  )
    throw new Error('teamDiscussionSourcePolicyUnsupported');
}
