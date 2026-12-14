import fs from 'fs';
import os from 'os';
import path from 'path';
import { expect, it } from 'vitest';

import { runtimeAgentId } from '../../../../shared/agents/runtimeAgents';
import { EXTERNAL_AGENT_CATALOG, getExternalAgentRuntimeDisplayName } from '../../../../shared/integrations/externalAgentCatalog';
import { createDefaultExternalAgentSettings } from '../../../../shared/integrations/externalAgents';
import { isProjectedRuntimeAgent, projectRuntimeAgentEntries } from './runtimeAgentProjection';

it('projects every enabled target as a distinct regular role owner without native ACP or model fallback configuration', () => {
  const settings = createDefaultExternalAgentSettings();
  for (const target of EXTERNAL_AGENT_CATALOG) settings.agents[target.id].enabled = true;
  const stateDir = path.resolve('build/运行目录 with spaces');
  const entries = projectRuntimeAgentEntries({ stateDir, settings, entries: { main: { workspace: '/main' } } });
  for (const target of EXTERNAL_AGENT_CATALOG) {
    const id = runtimeAgentId(target.id);
    expect(id).not.toBe(target.id);
    expect(entries[id]).toEqual({ identity: { name: getExternalAgentRuntimeDisplayName(target) }, workspace: path.join(stateDir, 'agent-workspaces', id) });
  }
  settings.agents.codex.enabled = false;
  const updated = projectRuntimeAgentEntries({ stateDir, settings, entries });
  expect(updated).not.toHaveProperty(runtimeAgentId('codex'));
  expect(updated.main).toEqual(entries.main);
});

it('checks the actual JSON5 role entry without exposing its config and rejects missing, invalid or foreign owners', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-role-guard-'));
  if (path.dirname(stateDir) !== path.resolve(os.tmpdir()) || !path.basename(stateDir).startsWith('runtime-role-guard-'))
    throw new Error('Invalid cleanup target.');
  try {
    const configPath = path.join(stateDir, 'openclaw.json'); const id = runtimeAgentId('codex');
    expect(isProjectedRuntimeAgent(configPath, stateDir, id)).toBe(false);
    const settings = createDefaultExternalAgentSettings(); settings.agents.codex.enabled = true;
    const entries = projectRuntimeAgentEntries({ stateDir, settings, entries: {} });
    fs.writeFileSync(configPath, `// Native configuration\n${JSON.stringify({ agents: { entries } })}`);
    expect(isProjectedRuntimeAgent(configPath, stateDir, id)).toBe(true);
    fs.writeFileSync(configPath, JSON.stringify({ agents: { entries: { ...entries,
      [id.toUpperCase()]: { workspace: '/foreign', identity: { name: 'Existing native owner' } } } } }));
    expect(isProjectedRuntimeAgent(configPath, stateDir, id)).toBe(false);
    fs.writeFileSync(configPath, JSON.stringify({ agents: { entries: { [id]: { ...(entries[id] as object), workspace: '/foreign' } } } }));
    expect(isProjectedRuntimeAgent(configPath, stateDir, id)).toBe(false);
    fs.writeFileSync(configPath, '{bad-json');
    expect(isProjectedRuntimeAgent(configPath, stateDir, id)).toBe(false);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

it('preserves native restrictions while reconciling managed role homes and removing stale model/cwd fields', () => {
  const settings = createDefaultExternalAgentSettings(); settings.agents.codex.enabled = true;
  const stateDir = '/state'; const id = runtimeAgentId('codex');
  const managed = projectRuntimeAgentEntries({ stateDir, settings, entries: {} });
  const previous = { ...managed, [id]: { ...(managed[id] as object), cwd: '/old-project',
    model: 'internal/old', tools: { deny: ['write'] } } };
  const updated = projectRuntimeAgentEntries({ stateDir, settings, entries: managed, previousEntries: previous });
  expect(updated[id]).toEqual({ ...(managed[id] as object), tools: { deny: ['write'] } });
});

it('preserves unrelated reserved-ID owners even when a newly projected row would hide the collision', () => {
  const settings = createDefaultExternalAgentSettings(); settings.agents.codex.enabled = true;
  const id = runtimeAgentId('codex');
  const managed = projectRuntimeAgentEntries({ stateDir: '/state', settings, entries: {} });
  const foreign = { workspace: '/user-role', identity: { name: 'User' } };
  expect(projectRuntimeAgentEntries({ stateDir: '/state', settings, entries: managed,
    previousEntries: { [id]: foreign } })[id]).toEqual(foreign);
  expect(projectRuntimeAgentEntries({ stateDir: '/state', settings, entries: managed,
    previousEntries: { [id.toUpperCase()]: foreign } })).toEqual({ [id.toUpperCase()]: foreign });
});

it('keeps a profile-owned ACP entry during partial sync even when it matches the old automatic shape', () => {
  const settings = createDefaultExternalAgentSettings();
  const workspace = '/project';
  const claude = { workspace, runtime: { type: 'acp', acp: { agent: 'claude', backend: 'acpx', cwd: workspace } } };
  const input = { stateDir: '/state', settings, entries: { claude } };
  expect(projectRuntimeAgentEntries(input)).toEqual({});
  expect(projectRuntimeAgentEntries({ ...input, protectedAgentIds: new Set(['claude']) })).toEqual({ claude });
});

it('keeps an existing user profile with exactly the managed display name and role home intact on disable', () => {
  const settings = createDefaultExternalAgentSettings();
  const id = runtimeAgentId('claude');
  const profile = { identity: { name: 'Claude Code' }, workspace: path.join('/state', 'agent-workspaces', id),
    model: { primary: 'internal/user-model' }, cwd: '/user-project', tools: { deny: ['write'] } };
  const result = projectRuntimeAgentEntries({ stateDir: '/state', settings, entries: { [id]: profile }, protectedAgentIds: new Set([id]) });
  expect(result[id]).toEqual(profile);
  settings.agents.claude.enabled = true;
  expect(projectRuntimeAgentEntries({ stateDir: '/state', settings, entries: result, protectedAgentIds: new Set([id]) })[id]).toEqual(profile);
});
