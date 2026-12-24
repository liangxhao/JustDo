import { randomUUID } from 'node:crypto';

import fs from 'fs';
import path from 'path';

import { resolveManagedAgentWorkspace } from './agentWorkspace';

const AGENT_RULES_FILE = 'AGENTS.md';
const MAIN_ROLE_MARKER = '.justdo-main-role-seeded';
// A separate role home cannot finish native onboarding from a project session.
// BOOTSTRAP.md remains opt-in; its presence would gate ordinary turns as limited.
const TEMPLATE_FILES = [AGENT_RULES_FILE, 'SOUL.md', 'IDENTITY.md', 'USER.md'] as const;

function readRoleTemplate(file: string): string {
  return fs.readFileSync(file, 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n\s*/, '');
}

function replaceRoleFile(file: string, content: string): void {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = fs.openSync(temporary, 'wx');
  try {
    try {
      fs.writeFileSync(handle, content, { encoding: 'utf8', flush: true });
    } finally {
      fs.closeSync(handle);
    }
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** Seed main from the same packaged templates OpenClaw uses for new workspaces. */
export function seedMainRoleFiles(stateDir: string, runtimeRoot: string | null): void {
  if (!runtimeRoot) return;
  const target = resolveManagedAgentWorkspace(stateDir, 'main');
  const marker = path.join(target, MAIN_ROLE_MARKER);
  if (fs.existsSync(marker)) return;
  const templateDir = path.join(runtimeRoot, 'docs', 'reference', 'templates');

  const sourceFiles = TEMPLATE_FILES.filter(name => {
    try {
      return fs.lstatSync(path.join(templateDir, name)).isFile();
    } catch {
      return false;
    }
  });
  if (sourceFiles.length === 0) return;

  fs.mkdirSync(target, { recursive: true });
  for (const name of sourceFiles) {
    const content = readRoleTemplate(path.join(templateDir, name));
    try {
      fs.writeFileSync(path.join(target, name), content, { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  fs.writeFileSync(marker, '', { flag: 'wx' });
}

/** Install the bundled main rules once per application version before Gateway startup. */
export function upgradeMainAgentRules(stateDir: string, runtimeRoot: string | null, appVersion: string): void {
  if (!runtimeRoot) return;
  const directory = resolveManagedAgentWorkspace(stateDir, 'main');
  const marker = path.join(directory, MAIN_ROLE_MARKER);
  const template = path.join(runtimeRoot, 'docs', 'reference', 'templates', AGENT_RULES_FILE);

  try {
    if (!fs.lstatSync(path.dirname(directory), { throwIfNoEntry: false })?.isDirectory() ||
        !fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return;
    if (!fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile() ||
        fs.readFileSync(marker, 'utf8') === appVersion) return;
    if (!fs.lstatSync(template, { throwIfNoEntry: false })?.isFile()) return;

    replaceRoleFile(path.join(directory, AGENT_RULES_FILE), readRoleTemplate(template));
    replaceRoleFile(marker, appVersion);
    console.info(`[MainRoleFiles] Updated main AGENTS.md for ${appVersion}`);
  } catch (error) {
    // A locked role file can be retried at the next launch without blocking startup.
    const details = JSON.stringify({ code: (error as NodeJS.ErrnoException).code ?? 'UNKNOWN' });
    console.warn(`[MainRoleFiles] Could not update main AGENTS.md ${details}`);
  }
}
