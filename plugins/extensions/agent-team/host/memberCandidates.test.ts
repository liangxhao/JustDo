import { describe, expect, it, vi } from 'vitest';

import {
  discoverTeamMembers,
  listTeamMemberCandidates,
  resolveTeamMemberId,
  teamMemberUnavailableDetails,
} from './memberCandidates';
import type { TeamHostAgent, TeamHostRuntimeAgent } from './ports';

const assistant = (id: string, name: string): TeamHostAgent => ({
  id, name, description: '', enabled: true, model: '',
});

const runtimeAgent = (target: string, name: string): TeamHostRuntimeAgent => ({
  ...assistant(`runtime-agent-${target}`, name),
  runtimeTargetId: target,
  executionSelection: { runtimeId: `acp-${target}`, model: { kind: 'runtime-default' } },
});

describe('Team member candidates', () => {
  it('discovers deferred enabled runtime candidates through read-only use-case and permission inventory', async () => {
    const store = {
      listAgents: () => [assistant('assistant-a', '助手 A')],
      listRuntimeAgents: () => [
        runtimeAgent('claude', 'Claude Code'),
        runtimeAgent('codex', 'Codex'),
        { ...runtimeAgent('opencode', 'OpenCode'), enabled: false },
      ],
    };
    const request = vi.fn().mockResolvedValue({
      runtimes: [
        // A growing catalog must not hide enabled members after the first 32 registrations.
        ...Array.from({ length: 32 }, (_, i) => ({
          runtimeId: `acp-other-${i}`, target: `other-${i}`, registered: false,
          verifiedUseCases: [], permissionModes: [],
        })),
        {
          runtimeId: 'acp-claude', target: 'claude', registered: true,
          reason: 'runtime-policy-check-required',
          potentialUseCases: ['conversation', 'discussion'],
          potentialPermissionModes: ['full'],
        },
        {
          runtimeId: 'acp-codex', target: 'codex', registered: true,
          verifiedUseCases: ['conversation', 'collaboration'],
          permissionModes: ['full'],
        },
      ],
    });

    const candidates = await listTeamMemberCandidates(store, request, 'full');
    expect(candidates.map(({ id, useCases }) => ({ id, useCases }))).toEqual([
      { id: 'assistant-a' },
      { id: 'runtime-agent-claude', useCases: ['discussion'] },
      { id: 'runtime-agent-codex', useCases: ['collaboration'] },
    ]);
    expect(resolveTeamMemberId(candidates, ' CLAUDE CODE ')).toBe('runtime-agent-claude');
    expect(resolveTeamMemberId(candidates, 'claude')).toBe('runtime-agent-claude');
    expect(request).toHaveBeenCalledExactlyOnceWith('acpx.agentRuntimes.list', {});

    expect((await listTeamMemberCandidates(store, request, 'ask', 'discussion')).map(row => row.id))
      .toEqual(['assistant-a']);
    expect((await listTeamMemberCandidates(store, request, 'full', 'discussion')).map(row => row.id))
      .toEqual(['assistant-a', 'runtime-agent-claude']);
  });

  it('supports older host stores and requires exact canonical or unambiguous normalized identities', async () => {
    const store = { listAgents: () => [
      assistant('reviewer', 'Review'),
      assistant('reviewer-two', 'REVIEW'),
      assistant('sibling', 'reviewer'),
      { ...assistant('deleted', 'Deleted'), deletedAt: 1 },
    ] };
    const request = vi.fn();

    const candidates = await listTeamMemberCandidates(store, request, 'full', 'collaboration');
    expect(request).not.toHaveBeenCalled();
    expect(resolveTeamMemberId(candidates, 'reviewer')).toBe('reviewer');
    expect(resolveTeamMemberId(candidates, ' review ')).toBeUndefined();
    expect(resolveTeamMemberId(candidates, 'rev')).toBeUndefined();
    expect(resolveTeamMemberId(candidates, 'deleted')).toBeUndefined();
  });

  it('resolves exact and unambiguous OpenClaw invitations without querying the external runtime catalog', async () => {
    const store = {
      listAgents: () => [assistant('reviewer', 'Review')],
      listRuntimeAgents: vi.fn(() => [runtimeAgent('claude', 'Claude Code')]),
    };
    const request = vi.fn().mockRejectedValue(new Error('ACPX unavailable'));

    const candidates = await listTeamMemberCandidates(store, request, 'full', 'collaboration', ['reviewer']);

    expect(resolveTeamMemberId(candidates, 'reviewer')).toBe('reviewer');
    expect(store.listRuntimeAgents).not.toHaveBeenCalled();
    const byName = await listTeamMemberCandidates(store, request, 'full', 'collaboration', [' Review ']);
    expect(resolveTeamMemberId(byName, ' Review ')).toBe('reviewer');
    expect(request).not.toHaveBeenCalled();

    store.listRuntimeAgents.mockReturnValueOnce([runtimeAgent('claude', 'Review')]);
    const ambiguous = await discoverTeamMembers(store, request, 'full', 'collaboration', [' Review ']);
    expect(resolveTeamMemberId([...ambiguous.available, ...ambiguous.unavailable], ' Review ')).toBeUndefined();
    expect(request).toHaveBeenCalledOnce();
  });

  it('distinguishes absent Team registration, incompatible use and permission, and unreadable inventory', async () => {
    const store = {
      listAgents: () => [assistant('assistant-a', '助手 A')],
      listRuntimeAgents: () => [
        runtimeAgent('opencode', 'OpenCode'),
        runtimeAgent('codex', 'Codex'),
        runtimeAgent('claude', 'Claude Code'),
        { ...runtimeAgent('disabled', 'Disabled'), enabled: false },
      ],
    };
    const request = vi.fn().mockResolvedValue({
      runtimes: [{
        runtimeId: 'acp-codex', target: 'codex', registered: true,
        verifiedUseCases: ['conversation', 'collaboration'], permissionModes: ['full'],
      }, {
        runtimeId: 'acp-claude', target: 'claude', registered: true,
        reason: 'target-permission-restriction', verifiedUseCases: [], permissionModes: [],
      }],
    });

    const discovery = await discoverTeamMembers(store, request, 'ask');
    expect(discovery.available.map(candidate => candidate.id)).toEqual(['assistant-a']);
    expect(teamMemberUnavailableDetails(discovery.unavailable)).toEqual([
      { name: 'OpenCode', target: 'opencode',
        reasons: { collaboration: 'team-runtime-unregistered', discussion: 'team-runtime-unregistered' } },
      { name: 'Codex', target: 'codex',
        reasons: { collaboration: 'team-permission-unsupported', discussion: 'team-use-case-unsupported' } },
      { name: 'Claude Code', target: 'claude',
        reasons: { collaboration: 'team-permission-unsupported', discussion: 'team-permission-unsupported' } },
    ]);

    request.mockRejectedValue(new Error('offline'));
    const offline = await discoverTeamMembers(store, request, 'ask', 'discussion');
    expect(offline.available.map(candidate => candidate.id)).toEqual(['assistant-a']);
    expect(teamMemberUnavailableDetails(offline.unavailable)).toMatchObject([
      { target: 'opencode', reasons: { discussion: 'runtime-inventory-unavailable' } },
      { target: 'codex', reasons: { discussion: 'runtime-inventory-unavailable' } },
      { target: 'claude', reasons: { discussion: 'runtime-inventory-unavailable' } },
    ]);
  });
});
