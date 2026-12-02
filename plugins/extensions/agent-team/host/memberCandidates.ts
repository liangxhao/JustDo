import {
  AgentExecutionRuntimeId,
  AgentExecutionUseCase,
  parseAgentExecutionSelectionShape,
  RuntimeModelKind,
} from '@app-plugin/sdk/agent-execution';
import { PermissionMode } from '@runtime-services/sdk/permissions';

import type { TeamHostAgent, TeamHostGatewayRequest, TeamHostStore } from './ports';

const TEAM_MEMBER_USE_CASES = [
  AgentExecutionUseCase.Collaboration,
  AgentExecutionUseCase.Discussion,
] as const;

export type TeamMemberUseCase = (typeof TEAM_MEMBER_USE_CASES)[number];

interface TeamMemberIdentity {
  id: string;
  name: string;
  runtimeTargetId?: string;
}

export interface TeamMemberCandidate extends TeamMemberIdentity {
  description: string;
  useCases?: TeamMemberUseCase[];
  discussionDefaultModelId?: string;
}

type TeamMemberUnavailableReason =
  | 'team-runtime-unregistered'
  | 'team-use-case-unsupported'
  | 'team-permission-unsupported'
  | 'team-runtime-unverified'
  | 'runtime-inventory-unavailable';

interface TeamMemberUnavailable extends TeamMemberIdentity {
  runtimeTargetId: string;
  reasons: Partial<Record<TeamMemberUseCase, TeamMemberUnavailableReason>>;
}

export function teamMemberUnavailableDetails(members: readonly TeamMemberUnavailable[]) {
  return members.slice(0, 16).map(({ name, runtimeTargetId, reasons }) => ({
    name: name.slice(0, 80),
    target: runtimeTargetId.slice(0, 80),
    reasons,
  }));
}

export class TeamMembersUnavailableError extends Error {
  readonly unavailable: ReturnType<typeof teamMemberUnavailableDetails>;

  constructor(code: string, members: readonly TeamMemberUnavailable[]) {
    super(code);
    this.unavailable = teamMemberUnavailableDetails(members);
  }
}

export function parseTeamMemberCandidateQuery(input: unknown): {
  useCase: TeamMemberUseCase;
  permissionMode: PermissionMode;
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('collaborationInvalidMembers');
  const { useCase, permissionMode } = input as Record<string, unknown>;
  if (Object.keys(input).sort().join(',') !== 'permissionMode,useCase' ||
      !TEAM_MEMBER_USE_CASES.includes(useCase as TeamMemberUseCase) ||
      !Object.values(PermissionMode).includes(permissionMode as PermissionMode))
    throw new Error('collaborationInvalidMembers');
  return { useCase: useCase as TeamMemberUseCase, permissionMode: permissionMode as PermissionMode };
}

function runtimeCapabilities(
  rows: unknown[] | undefined,
  runtimeId: string,
  permissionMode: PermissionMode,
  targetId?: string,
): {
  useCases: TeamMemberUseCase[];
  permissionAllowed: boolean;
  discussionDefaultModelId?: string;
} | TeamMemberUnavailableReason {
  if (!rows) return 'runtime-inventory-unavailable';
  const matches = rows.filter(row => (row as Record<string, unknown> | null)?.runtimeId === runtimeId);
  if (!matches.length) return rows.every(row =>
    row && typeof row === 'object' && typeof (row as Record<string, unknown>).runtimeId === 'string')
    ? 'team-runtime-unregistered' : 'runtime-inventory-unavailable';
  if (matches.length !== 1) return 'runtime-inventory-unavailable';
  const runtime = matches[0] as Record<string, unknown>;
  if (targetId !== undefined && runtime.target !== targetId) return 'runtime-inventory-unavailable';
  if (runtime.registered === false) return 'team-runtime-unregistered';
  if (runtime.registered !== true) return 'runtime-inventory-unavailable';
  if (runtime.reason === 'target-permission-restriction') return 'team-permission-unsupported';
  const deferred = runtime.reason === 'runtime-policy-check-required';
  const cases = deferred ? runtime.potentialUseCases : runtime.verifiedUseCases;
  const modes = deferred ? runtime.potentialPermissionModes : runtime.permissionModes;
  if (!Array.isArray(cases) || cases.some(value => typeof value !== 'string') ||
      !Array.isArray(modes) || modes.some(value => typeof value !== 'string'))
    return 'runtime-inventory-unavailable';
  if (!cases.includes(AgentExecutionUseCase.Conversation)) return 'team-runtime-unverified';
  const useCases = TEAM_MEMBER_USE_CASES.filter(useCase => cases.includes(useCase));
  let discussionDefaultModelId: string | undefined;
  if (targetId !== undefined && useCases.includes(AgentExecutionUseCase.Discussion) &&
      typeof runtime.discussionDefaultModelId === 'string') {
    try {
      const { model } = parseAgentExecutionSelectionShape({
        runtimeId,
        model: { kind: RuntimeModelKind.Native, id: runtime.discussionDefaultModelId },
      });
      if (model.kind === RuntimeModelKind.Native) discussionDefaultModelId = model.id;
    } catch {
      // Ignore malformed recommendations and leave the existing default resolution in place.
    }
  }
  return { useCases, permissionAllowed: modes.includes(permissionMode), discussionDefaultModelId };
}

function pickBuiltinMembers(agents: readonly TeamHostAgent[], ids: ReadonlySet<unknown>): TeamMemberCandidate[] | null {
  const builtin = agents.filter(agent => ids.has(agent.id) &&
    (!agent.executionSelection || agent.executionSelection.runtimeId === AgentExecutionRuntimeId.OpenClaw));
  return builtin.length === ids.size ? builtin.map(({ id, name, description }) => ({ id, name, description })) : null;
}

/** Candidate discovery reads configuration and inventory. Creation owns active qualification. */
export async function discoverTeamMembers(
  store: Pick<TeamHostStore, 'listAgents' | 'listRuntimeAgents'>,
  request: TeamHostGatewayRequest,
  permissionMode: PermissionMode,
  useCase?: TeamMemberUseCase,
  selectors?: readonly unknown[],
): Promise<{ available: TeamMemberCandidate[]; unavailable: TeamMemberUnavailable[] }> {
  const profiles = store.listAgents();
  const isEligible = (agent: TeamHostAgent) => agent.enabled && agent.deletedAt == null && !agent.executionSelection?.authProfileRef;
  const eligibleProfiles = profiles.filter(isEligible);
  const exactIds = selectors && new Set(selectors);
  if (exactIds?.size) {
    const builtin = pickBuiltinMembers(eligibleProfiles, exactIds);
    if (builtin) return { available: builtin, unavailable: [] };
  }
  const profileIds = new Set(profiles.map(agent => agent.id));
  const agents = [
    ...eligibleProfiles,
    ...(store.listRuntimeAgents?.() ?? []).filter(agent => !profileIds.has(agent.id) && isEligible(agent)),
  ];
  if (selectors?.length) {
    const resolvedIds = new Set(selectors.map(value => resolveTeamMemberId(agents, value)));
    const builtin = pickBuiltinMembers(agents, resolvedIds);
    if (builtin) return { available: builtin, unavailable: [] };
  }
  const external = agents.some(agent =>
    agent.executionSelection && agent.executionSelection.runtimeId !== AgentExecutionRuntimeId.OpenClaw);
  let rows: unknown[] | undefined;
  if (external) {
    try {
      const inventory = await request<{ runtimes?: unknown }>('acpx.agentRuntimes.list', {});
      if (Array.isArray(inventory?.runtimes) && inventory.runtimes.length <= 32) rows = inventory.runtimes;
    } catch {
      // Local profiles remain visible when optional runtime inventory is unavailable.
    }
  }
  const available: TeamMemberCandidate[] = [];
  const unavailable: TeamMemberUnavailable[] = [];
  for (const agent of agents) {
    const { id, name, description, runtimeTargetId } = agent;
    const runtimeId = agent.executionSelection?.runtimeId;
    if (!runtimeId || runtimeId === AgentExecutionRuntimeId.OpenClaw) {
      available.push({ id, name, description });
      continue;
    }
    const capabilities = runtimeCapabilities(rows, runtimeId, permissionMode, runtimeTargetId);
    if (typeof capabilities !== 'string' && capabilities.permissionAllowed && capabilities.useCases.length &&
        (!useCase || capabilities.useCases.includes(useCase))) {
      available.push({ id, name, description, runtimeTargetId, useCases: capabilities.useCases,
        discussionDefaultModelId: capabilities.discussionDefaultModelId });
    }
    if (!runtimeTargetId) continue;
    const reasons: TeamMemberUnavailable['reasons'] = {};
    for (const kind of useCase ? [useCase] : TEAM_MEMBER_USE_CASES) {
      if (typeof capabilities === 'string') reasons[kind] = capabilities;
      else if (!capabilities.useCases.includes(kind)) reasons[kind] = 'team-use-case-unsupported';
      else if (!capabilities.permissionAllowed) reasons[kind] = 'team-permission-unsupported';
    }
    if (Object.keys(reasons).length) unavailable.push({ id, name, runtimeTargetId, reasons });
  }
  return { available, unavailable };
}

export async function listTeamMemberCandidates(
  ...args: Parameters<typeof discoverTeamMembers>
): Promise<TeamMemberCandidate[]> {
  return (await discoverTeamMembers(...args)).available;
}

const normalizeAlias = (value: string) => value.trim().normalize('NFKC').toLowerCase();

/** Canonical IDs take precedence. Normalization is only for full display names and target aliases. */
export function resolveTeamMemberId(
  candidates: readonly TeamMemberIdentity[],
  value: unknown,
): string | undefined {
  if (typeof value !== 'string' || value.length > 80) return undefined;
  const alias = normalizeAlias(value);
  if (!alias) return undefined;
  const exact = candidates.filter(candidate => candidate.id === value);
  const matches = exact.length ? exact : candidates.filter(candidate =>
    normalizeAlias(candidate.name) === alias ||
    (candidate.runtimeTargetId && normalizeAlias(candidate.runtimeTargetId) === alias));
  return matches.length === 1 ? matches[0].id : undefined;
}
