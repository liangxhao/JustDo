import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, it, vi } from 'vitest';

import { seedMainRoleFiles, upgradeMainAgentRules } from './mainRoleFiles';

const directories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

function prepareRoleUpgrade() {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-role-'));
  directories.push(state);
  const runtime = path.join(state, 'runtime');
  const templates = path.join(runtime, 'docs', 'reference', 'templates');
  const role = path.join(state, 'agent-workspaces', 'main');
  fs.mkdirSync(templates, { recursive: true });
  fs.mkdirSync(role, { recursive: true });
  const template = path.join(templates, 'AGENTS.md');
  fs.writeFileSync(template, 'New default rules');
  fs.writeFileSync(path.join(role, '.justdo-main-role-seeded'), '');
  return { state, runtime, role, target: path.join(role, 'AGENTS.md'), template };
}

it('restores a removed main rules file when the application version changes', () => {
  const { state, runtime, target, template } = prepareRoleUpgrade();
  upgradeMainAgentRules(state, runtime, 'v2026.12.25');
  fs.rmSync(target);
  fs.writeFileSync(template, 'Next default rules');

  upgradeMainAgentRules(state, runtime, 'v2026.12.25');
  expect(fs.existsSync(target)).toBe(false);

  upgradeMainAgentRules(state, runtime, 'v2027.1.1');
  expect(fs.readFileSync(target, 'utf8')).toBe('Next default rules');
});

it('retries a blocked replacement without losing the installed rules', () => {
  const { state, runtime, role, target } = prepareRoleUpgrade();
  const previous = 'Existing rules';
  fs.writeFileSync(target, previous);
  const replace = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
    throw Object.assign(new Error('file locked'), { code: 'EPERM' });
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  upgradeMainAgentRules(state, runtime, 'v2026.12.25');
  expect(fs.readFileSync(target, 'utf8')).toBe(previous);
  expect(fs.readdirSync(role).sort()).toEqual(['.justdo-main-role-seeded', 'AGENTS.md']);
  replace.mockRestore();

  upgradeMainAgentRules(state, runtime, 'v2026.12.25');
  expect(fs.readFileSync(target, 'utf8')).toBe('New default rules');
});

it('seeds main from runtime templates once while preserving existing edits', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-main-role-'));
  directories.push(state);
  const runtime = path.join(state, 'runtime');
  const templates = path.join(runtime, 'docs', 'reference', 'templates');
  const role = path.join(state, 'agent-workspaces', 'main');
  fs.mkdirSync(templates, { recursive: true });
  fs.mkdirSync(role, { recursive: true });
  fs.writeFileSync(path.join(templates, 'AGENTS.md'), '---\ntitle: Rules\n---\n\nTemplate rules');
  fs.writeFileSync(path.join(templates, 'SOUL.md'), 'Template soul');
  fs.writeFileSync(path.join(role, 'SOUL.md'), 'Edited soul');

  seedMainRoleFiles(state, runtime);
  expect(fs.readFileSync(path.join(role, 'AGENTS.md'), 'utf8')).toBe('Template rules');
  expect(fs.readFileSync(path.join(role, 'SOUL.md'), 'utf8')).toBe('Edited soul');

  fs.rmSync(path.join(role, 'AGENTS.md'));
  seedMainRoleFiles(state, runtime);
  expect(fs.existsSync(path.join(role, 'AGENTS.md'))).toBe(false);
});

it.each([false, true])(
  'does not seed native onboarding while preserving an existing bootstrap: %s',
  existingBootstrap => {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-role-'));
    directories.push(state);
    const runtime = path.join(state, 'runtime');
    const templates = path.join(runtime, 'docs', 'reference', 'templates');
    const role = path.join(state, 'agent-workspaces', 'main');
    fs.mkdirSync(templates, { recursive: true });
    for (const file of ['AGENTS.md', 'SOUL.md', 'IDENTITY.md', 'USER.md']) {
      fs.writeFileSync(path.join(templates, file), `Template ${file}`);
    }
    fs.writeFileSync(path.join(templates, 'BOOTSTRAP.md'), 'Native onboarding');
    if (existingBootstrap) {
      fs.mkdirSync(role, { recursive: true });
      fs.writeFileSync(path.join(role, 'BOOTSTRAP.md'), 'User onboarding');
    }

    seedMainRoleFiles(state, runtime);

    for (const file of ['AGENTS.md', 'SOUL.md', 'IDENTITY.md', 'USER.md']) {
      expect(fs.readFileSync(path.join(role, file), 'utf8')).toBe(`Template ${file}`);
    }
    const bootstrap = path.join(role, 'BOOTSTRAP.md');
    if (existingBootstrap) {
      expect(fs.readFileSync(bootstrap, 'utf8')).toBe('User onboarding');
    } else {
      expect(fs.existsSync(bootstrap)).toBe(false);
    }
  },
);
