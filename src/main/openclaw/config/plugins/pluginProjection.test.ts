import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { inspectOpenClawExtensionDirectory } from '../../../plugins/extensions/openclawLocalExtensions';
import { projectManagedOpenClawBrowserConfig } from '../configCompatibility';
import {
  applyDefaultOpenClawPluginEntries,
  buildDefaultOpenClawPluginEntries,
  mergeOpenClawPluginConfig,
  mergeOpenClawSkillConfig,
  migrateLegacyPluginPromptPermissions,
  projectManagedSkillWorkshopConfig,
} from './pluginProjection';

test('preserves native policy keys for an installed mixed-case plugin during config sync', () => {
  const installedId = 'SampleExtension';
  const entry = { enabled: false, config: { limit: 4 } };
  const install = { source: 'archive' };
  const plugins = {
    entries: { sampleextension: entry, removed: { enabled: true }, 'Runtime-Services': { enabled: false } },
    installs: { [installedId]: install, Removed: { source: 'archive' } },
    allow: ['sampleextension', 'removed'],
    deny: ['SAMPLEEXTENSION', 'removed', 'OPENAI'],
  };

  const managedEntries = { 'runtime-services': { enabled: true }, openai: { enabled: true } };
  expect(mergeOpenClawPluginConfig(plugins, managedEntries, [], [installedId])).toEqual({
    enabled: true,
    entries: {
      sampleextension: entry,
      'runtime-services': { enabled: true, hooks: { allowConversationAccess: true } },
      openai: { enabled: true },
    },
    installs: { [installedId]: install },
    allow: ['sampleextension', 'runtime-services', 'openai'],
    deny: ['SAMPLEEXTENSION'],
  });
});

test('removes an absent optional app plugin without changing other plugin choices or permissions', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'optional-plugin-config-'));
  try {
    for (const id of ['runtime-services', 'swarm-workflow', 'private-plugin']) {
      const directory = path.join(root, id);
      mkdirSync(directory);
      writeFileSync(path.join(directory, 'openclaw.plugin.json'), JSON.stringify({ id }));
    }
    const inventory = inspectOpenClawExtensionDirectory(root);
    expect(inventory.complete).toBe(true);
    expect(inventory.ids).not.toContain('agent-team');
    const existing = {
      plugins: {
        enabled: true,
        load: { paths: [root] },
        entries: {
          'agent-team': { enabled: true, config: { availableAgentIds: ['retired'] } },
          'runtime-services': {
            enabled: true,
            hooks: { allowConversationAccess: true, allowPromptInjection: false },
          },
          'swarm-workflow': { enabled: false, config: { limit: 4 } },
          'private-plugin': { enabled: false, config: { endpoint: 'http://internal.example' } },
        },
        installs: { 'agent-team': { source: 'path' }, 'private-plugin': { source: 'path' } },
        allow: ['agent-team', 'runtime-services', 'swarm-workflow', 'private-plugin'],
        deny: ['agent-team', 'private-plugin'],
        slots: { contextEngine: 'legacy' },
      },
      skills: {
        entries: { 'agent-team': { enabled: false }, 'private-skill': { enabled: false } },
        workshop: { autonomous: { mode: 'off' } },
      },
      tools: { deny: ['web_search'], fs: { workspaceOnly: true } },
    };
    const before = structuredClone(existing);
    const defaults = buildDefaultOpenClawPluginEntries(id => inventory.ids.includes(id), {
      'agent-team': { defaultEnabled: true, userToggleable: true },
      'swarm-workflow': { defaultEnabled: false, userToggleable: true },
    });
    expect(defaults).not.toHaveProperty('agent-team');

    const projected = {
      ...existing,
      plugins: mergeOpenClawPluginConfig(
        applyDefaultOpenClawPluginEntries(existing.plugins, defaults),
        { 'runtime-services': { enabled: true }, 'swarm-workflow': { config: { limit: 4 } } },
        Object.keys(defaults),
        inventory.ids,
        ['swarm-workflow'],
      ),
      skills: mergeOpenClawSkillConfig(existing.skills, {}),
    };

    expect(projected.plugins).toEqual({
      ...existing.plugins,
      entries: {
        'runtime-services': existing.plugins.entries['runtime-services'],
        'swarm-workflow': existing.plugins.entries['swarm-workflow'],
        'private-plugin': existing.plugins.entries['private-plugin'],
      },
      installs: { 'private-plugin': { source: 'path' } },
      allow: ['runtime-services', 'swarm-workflow', 'private-plugin'],
      deny: ['private-plugin'],
    });
    expect(projected.skills).toEqual(existing.skills);
    expect(projected.tools).toBe(existing.tools);
    expect(existing).toEqual(before);
  } finally {
    expect(path.dirname(root)).toBe(path.resolve(tmpdir()));
    expect(path.basename(root)).toMatch(/^optional-plugin-config-/u);
    rmSync(root, { recursive: true, force: true });
  }
});

describe('bundled memory defaults', () => {
  const bundledPolicies = {
    knowledge: { defaultEnabled: true, userToggleable: true },
    'memory-wiki': { defaultEnabled: true, userToggleable: true },
  };
  const available = ['memory-core', 'knowledge', 'memory-wiki', 'custom-memory'];
  const sync = (plugins: Record<string, unknown>, inventory: readonly string[] | null = available) => {
    const defaults = buildDefaultOpenClawPluginEntries(id => available.includes(id), bundledPolicies, { plugins });
    return mergeOpenClawPluginConfig(
      applyDefaultOpenClawPluginEntries(plugins, defaults), {}, Object.keys(defaults), inventory,
    );
  };

  test('defaults a legacy profile to Knowledge and enables Wiki, then honors a switch back to Memory Core', () => {
    const plugins = sync({
      allow: ['memory-core'],
      slots: { contextEngine: 'legacy' },
      entries: {
        'memory-core': { enabled: true },
        'memory-wiki': { config: { vault: { scope: 'agent' } } },
      },
    });
    expect(plugins).toEqual({
      allow: ['memory-core', 'knowledge', 'memory-wiki'],
      slots: { contextEngine: 'legacy', memory: 'knowledge' },
      entries: {
        'memory-core': { enabled: true },
        knowledge: { enabled: true },
        'memory-wiki': { enabled: true, config: { vault: { scope: 'agent' } } },
      },
    });

    // OpenClaw removes the explicit slot when the user selects its default provider.
    const afterCoreSelection = { ...plugins, slots: { contextEngine: 'legacy' } };
    expect(sync(afterCoreSelection)).toEqual(afterCoreSelection);
  });

  test('preserves a selected provider, explicit disablement and deny policies', () => {
    const plugins = sync({
      slots: { memory: 'custom-memory' },
      entries: { knowledge: { enabled: false }, 'memory-wiki': { enabled: false } },
      deny: ['memory-wiki'],
    });
    expect(plugins).toMatchObject({
      slots: { memory: 'custom-memory' },
      entries: { knowledge: { enabled: false }, 'memory-wiki': { enabled: false } },
      deny: ['memory-wiki'],
    });
  });

  test('leaves the memory slot to its included config and defaults independently configured Wiki', () => {
    const slots = { $include: './memory-slots.json5' };
    const plugins = sync({ slots });
    expect(plugins.slots).toEqual(slots);
    expect(plugins.entries).toEqual({
      'memory-core': { enabled: true }, 'memory-wiki': { enabled: true },
    });
  });

  test('leaves default admission to an included plugin allowlist', () => {
    const allow = { $include: './plugin-allow.json5' };
    const plugins = sync({ allow });
    expect(plugins.allow).toEqual(allow);
    expect(plugins.entries).toEqual({ 'memory-core': { enabled: true } });
  });

  test('preserves an authored disablement when a later entry alias supplies configuration only', () => {
    const config = { operatorRead: false };
    const plugins = sync({ entries: { KNOWLEDGE: { enabled: false }, knowledge: { config } } });
    expect(plugins.entries).toMatchObject({ knowledge: { enabled: false, config } });
    expect(plugins).not.toHaveProperty('slots');
  });

  test('keeps the final explicit toggle when native inventory is incomplete', () => {
    const plugins = sync({ entries: { KNOWLEDGE: { enabled: true }, knowledge: { enabled: false } } }, null);
    expect(plugins.entries).toMatchObject({ knowledge: { enabled: false } });
    expect(plugins.entries).not.toHaveProperty('KNOWLEDGE');
  });

  test('keeps an existing Memory Core opt-out and an included Knowledge policy', () => {
    const knowledge = { $include: './knowledge-policy.json5' };
    const plugins = sync({ entries: { 'MEMORY-CORE': { enabled: false }, KNOWLEDGE: knowledge } });
    expect(plugins.entries).toEqual({
      'memory-core': { enabled: false }, 'memory-wiki': { enabled: true }, KNOWLEDGE: knowledge,
    });
    expect(plugins).not.toHaveProperty('slots');
  });
});

describe('current Workshop config projection', () => {
  test.each(['auto', 'off'])('preserves explicit %s mode and current skill preferences', mode => {
    const workshop = Object.freeze({
      maxSkillBytes: 60_000,
      autonomous: Object.freeze({ mode }),
    });
    const skills = Object.freeze({
      workshop,
      entries: Object.freeze({ 'private-skill': Object.freeze({ enabled: false }) }),
      load: Object.freeze({ extraDirs: ['C:/private-skills'], watch: false }),
    });

    expect(mergeOpenClawSkillConfig(skills, {})).toEqual(skills);
    expect(projectManagedOpenClawBrowserConfig({ skills }).skills).toBe(skills);
  });

  test('defaults an absent automation mode off without losing current preferences', () => {
    const projected = projectManagedSkillWorkshopConfig(
      { skills: { workshop: { maxSkillBytes: 45_000 } } },
      id => id === 'skill-workshop',
    );
    expect(projected.skills).not.toHaveProperty('workshop');
    expect(projected.plugins).toMatchObject({
      entries: { 'skill-workshop': { config: { autonomous: { mode: 'off' }, maxSkillBytes: 45_000 } } },
    });
  });

  test('leaves invalid modes and unknown operator fields visible to native validation', () => {
    const workshop = { autonomous: { mode: 'invalid' }, operatorOption: true };
    expect(mergeOpenClawSkillConfig({ workshop }, {})).toEqual({ workshop });
    expect(projectManagedOpenClawBrowserConfig({ skills: { workshop } }).skills)
      .toEqual({ workshop });
  });

  test.each([null, 'invalid', []])('does not change unrelated malformed config: %j', workshop => {
    expect(projectManagedOpenClawBrowserConfig({ skills: { workshop } }).skills)
      .toEqual({ workshop });
  });

  test('preserves unrelated preferences, plugin switches and permissions and is idempotent', () => {
    const config = {
      skills: { workshop: { autonomous: { mode: 'off' } },
        entries: { 'private-skill': { enabled: false } } },
      plugins: { entries: { 'agent-team': { enabled: false }, 'swarm-workflow': { enabled: false } } },
      tools: { deny: ['web_search'], fs: { workspaceOnly: true } },
      cron: { skipMissedJobs: false },
    };
    const projected = projectManagedOpenClawBrowserConfig(config);
    expect(projected.skills).toBe(config.skills);
    expect(projected.plugins).toBe(config.plugins);
    expect(projected.tools).toBe(config.tools);
    expect(projected.cron).toBe(config.cron);
    expect(projectManagedOpenClawBrowserConfig(projected)).toEqual(projected);
  });
});

test.each([true, false])('migrates the explicit plugin prompt grant %s once', grant => {
  const previous = { plugins: { entries: { sample: { enabled: false,
    hooks: { allowPromptInjection: grant, allowConversationAccess: false } } } } };
  const next = migrateLegacyPluginPromptPermissions(previous);
  expect(next.plugins).toEqual({ entries: { sample: { enabled: false,
    hooks: { allowPromptModification: grant, allowConversationAccess: false } } } });
  expect(migrateLegacyPluginPromptPermissions(next)).toBe(next);
});

test('preserves authored plugin permissions when old and current values conflict', () => {
  const hooks = { allowPromptInjection: false, allowPromptModification: true };
  const previous = { plugins: { entries: { sample: { hooks } } } };
  expect(() => migrateLegacyPluginPromptPermissions(previous)).toThrow();
  expect(previous.plugins.entries.sample.hooks).toEqual({
    allowPromptInjection: false, allowPromptModification: true,
  });
});
