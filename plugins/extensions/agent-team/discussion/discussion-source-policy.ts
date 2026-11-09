import type { OpenClawConfig } from 'openclaw/plugin-sdk/core';
import { getSessionEntry, type SessionEntry } from 'openclaw/plugin-sdk/session-store-runtime';

import type { TeamDiscussionRoom } from '../contracts/teamDiscussion';

/** Creation-owned isolation cannot be added to an existing independent member. */
export function hasUnsupportedDiscussionSourcePolicy(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return entry.sandbox === 'required';
}

const executionPolicyKeys = [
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
  ...executionPolicyKeys,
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

const memberPreferenceKeys = [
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
  'nativeRuntimeConsent',
] as const satisfies readonly (keyof SessionEntry)[];

const inheritedSecurityKeys = [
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
  'sandbox',
] as const satisfies readonly (keyof SessionEntry)[];

export interface DiscussionMemberPolicyLayers {
  sourceUpperBound: Partial<SessionEntry>;
  memberRestrictions: Partial<SessionEntry>;
  memberSessionPreferences: Partial<SessionEntry>;
  sourceAgentUpperBound: { tools: unknown; sandbox: unknown };
  memberAgentConfig: unknown;
  securityFingerprint: string;
}

/**
 * Inputs to a trusted runtime policy resolver, not an effective policy or grant.
 * Keep allow/deny layers separate: group names and wildcard policies cannot be
 * safely intersected by comparing strings. Legacy unbound rooms retain their
 * existing source inheritance until the resolver proves the member's boundary.
 */
export function discussionMemberPolicyLayers(
  cfg: OpenClawConfig,
  sourceAgentId: string,
  source: SessionEntry,
  memberAgentId: string,
  member: SessionEntry,
): DiscussionMemberPolicyLayers {
  if (sourceAgentId === memberAgentId || !cfg.agents?.entries?.[sourceAgentId] ||
      !cfg.agents?.entries?.[memberAgentId] || hasUnsupportedDiscussionSourcePolicy(source) ||
      hasUnsupportedDiscussionSourcePolicy(member))
    throw new Error('teamDiscussionSourcePolicyUnsupported');
  const select = (entry: SessionEntry, keys: readonly (keyof SessionEntry)[]) =>
    Object.fromEntries(keys.map(key => [key, structuredClone(entry[key])])) as Partial<SessionEntry>;
  const sourceUpperBound = select(source, inheritedSecurityKeys);
  const memberRestrictions = select(member, inheritedSecurityKeys);
  const sourceAgent = cfg.agents.entries[sourceAgentId];
  const sourceAgentUpperBound = {
    tools: structuredClone(sourceAgent.tools),
    sandbox: structuredClone(sourceAgent.sandbox),
  };
  return {
    sourceUpperBound,
    memberRestrictions,
    memberSessionPreferences: select(member, memberPreferenceKeys),
    sourceAgentUpperBound,
    memberAgentConfig: structuredClone(cfg.agents.entries[memberAgentId]),
    securityFingerprint: JSON.stringify([sourceUpperBound, memberRestrictions, sourceAgentUpperBound]),
  };
}

/** Supported source ceiling algebra; unfamiliar routing/profile policy stays closed. */
export function resolveDiscussionMemberSecurity(
  cfg: OpenClawConfig, sourceAgentId: string, source: SessionEntry,
  memberAgentId: string, member: SessionEntry,
  createMatcher: (policy: { allow?: string[]; deny?: string[] }) => (name: string) => boolean,
): { patch: Partial<SessionEntry>; allowsTool(name: string): boolean } {
  discussionMemberPolicyLayers(cfg, sourceAgentId, source, memberAgentId, member);
  const unsupported = (): never => { throw new Error('teamDiscussionSourcePolicyUnsupported'); };
  const sourceTools = cfg.agents?.entries?.[sourceAgentId]?.tools;
  const sourceModelPolicy = cfg.agents?.entries?.[sourceAgentId]?.modelPolicy;
  if (sourceModelPolicy !== undefined && JSON.stringify(sourceModelPolicy) !== '{}') return unsupported();
  if ((cfg.tools?.profile && cfg.tools.profile !== 'full') ||
      Object.keys(cfg.tools?.byProvider ?? {}).length ||
      (sourceTools && Object.keys(sourceTools).some(key => !['allow', 'deny', 'alsoAllow', 'profile'].includes(key))) ||
      (sourceTools?.profile && sourceTools.profile !== 'full') ||
      (cfg.agents?.entries?.[sourceAgentId]?.sandbox?.mode && cfg.agents.entries[sourceAgentId].sandbox!.mode !== 'off'))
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
  return JSON.stringify(Object.fromEntries(executionPolicyKeys.map(key => [key, entry[key]])));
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

/** Source settings can change without rotating the native lifecycle revision. */
export function captureDiscussionSourcePolicy(
  cfg: OpenClawConfig,
  room: Pick<TeamDiscussionRoom, 'cwd' | 'sourceSessionId' | 'summarySource'>,
  currentConfig: () => OpenClawConfig = () => cfg,
):
  | { entry: SessionEntry; assertCurrent: () => void; assertExecutionCurrent: () => void }
  | undefined {
  const source = room.summarySource;
  if (!source) return undefined;
  if (
    !room.sourceSessionId ||
    source.sessionKey !== `agent:${source.agentId}:justdo:${room.sourceSessionId}` ||
    !cfg.agents?.entries?.[source.agentId]
  )
    throw new Error('teamDiscussionSessionChanged');
  const read = () => {
    const entry = getSessionEntry({
      agentId: source.agentId,
      sessionKey: source.sessionKey,
      readConsistency: 'latest',
    });
    if (
      !entry ||
      entry.sessionId !== source.sessionId ||
      entry.lifecycleRevision !== source.lifecycleRevision ||
      entry.sessionRoot !== room.cwd ||
      entry.archivedAt !== undefined
    )
      throw new Error('teamDiscussionSessionChanged');
    assertDiscussionRuntime(currentConfig(), source.agentId, entry);
    if (hasUnsupportedDiscussionSourcePolicy(entry))
      throw new Error('teamDiscussionSourcePolicyUnsupported');
    return entry;
  };
  const fingerprint = (entry: SessionEntry, executing = false) => {
    const config = currentConfig();
    // The source and member sessions already have an explicit room root.
    const { cwd: _cwd, ...defaults } = config.agents?.defaults ?? {};
    return JSON.stringify([
      executing ? discussionExecutionPolicyFingerprint(entry) : discussionSessionPolicy(entry),
      sourceConfigPolicy(config, source.agentId),
      defaults,
      config.tools,
    ]);
  };
  const entry = structuredClone(read());
  const policy = fingerprint(entry);
  const executionPolicy = fingerprint(entry, true);
  return {
    entry,
    assertCurrent: () => {
      if (fingerprint(read()) !== policy) throw new Error('teamDiscussionSessionChanged');
    },
    assertExecutionCurrent: () => {
      if (fingerprint(read(), true) !== executionPolicy)
        throw new Error('teamDiscussionSessionChanged');
    },
  };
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
