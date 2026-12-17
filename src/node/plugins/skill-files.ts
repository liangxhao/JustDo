import { closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync,
  realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { isSkillName } from '@deepseek-ai/dsh-skill';
import { parseDocument } from 'yaml';

import type { ExtensionInfo } from '../../shared/protocol.js';
import { readBundle } from './bundle.js';

const installedPrefix = 'imported-skill-';
const maxSkillFileBytes = 128 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });

export function installedSkillId(name: string): string | undefined {
  if (isSkillName(name)) return installedPrefix + name;
}

export function installedSkillName(id: unknown): string | undefined {
  if (typeof id !== 'string' || !id.startsWith(installedPrefix)) return;
  const name = id.slice(installedPrefix.length);
  if (isSkillName(name)) return name;
}

export function skillSource(source: string) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  const document = front && parseDocument(front[1], { uniqueKeys: true });
  if (document && (document.errors.length || document.warnings.length)) throw new Error('Invalid skill metadata');
  return { metadata: document?.toJS({ maxAliasCount: 0 }), content: (front ? source.slice(front[0].length) : source).trim() };
}

function readSkillFile(file: string) {
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > maxSkillFileBytes) throw new Error('Invalid skill file');
  const fd = openSync(file, 'r');
  try {
    const opened = fstatSync(fd);
    if (opened.dev !== info.dev || opened.ino !== info.ino || opened.size !== info.size || opened.nlink !== 1)
      throw new Error('Skill file changed');
    const bytes = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length !== info.size) throw new Error('Skill file changed');
    return utf8.decode(bytes.subarray(0, length));
  } finally { closeSync(fd); }
}

function canonicalRoot(root: string) {
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid skill directory');
  return realpathSync.native(root);
}

function existingSkill(root: string, name: string) {
  const path = join(root, name);
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync.native(path) !== path)
    throw new Error('Invalid installed skill');
  const { metadata } = skillSource(readSkillFile(join(path, 'SKILL.md')));
  if (metadata?.name !== name) throw new Error('Installed skill changed');
  return { path, metadata };
}

export function listInstalledSkills(root: string): ExtensionInfo[] {
  let directory: string;
  try { directory = canonicalRoot(root); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return readdirSync(directory, { withFileTypes: true }).flatMap<ExtensionInfo>(entry => {
    const id = entry.isDirectory() ? installedSkillId(entry.name) : undefined;
    if (!id) return [];
    try {
      const { metadata } = existingSkill(directory, entry.name);
      const description = typeof metadata.description === 'string' ? metadata.description.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
      return [{ id, kind: 'skill', name: entry.name, description, enabled: true, canOpenFolder: true }];
    } catch { return []; }
  });
}

export function installedSkillFolder(root: string, id: unknown): string | undefined {
  const name = installedSkillName(id);
  if (name) return existingSkill(canonicalRoot(root), name).path;
}

export function importSkill(root: string, sourcePath: string, directory: boolean, replacing?: string) {
  const bundle = directory ? readBundle(sourcePath, true) : undefined;
  if (bundle && bundle.kind !== 'skill') throw new Error('Invalid skill bundle');
  const source = bundle?.source ?? readSkillFile(sourcePath);
  const { metadata, content } = skillSource(source);
  const { name, description } = metadata ?? {};
  if (typeof name !== 'string' || !isSkillName(name) || typeof description !== 'string' || !description.trim() || !content)
    throw new Error('Skill requires a valid name, description and instructions');
  // Reject invocation metadata that the native filesystem provider would ignore after installation.
  if (['disableModelInvocation', 'modelInvocable', 'userInvocable'].some(key => Object.hasOwn(metadata, key)) ||
      ['disable-model-invocation', 'user-invocable'].some(key => {
        if (!Object.hasOwn(metadata, key)) return false;
        const value: unknown = metadata[key];
        return typeof value !== 'boolean' && value !== 0 && value !== 1 &&
          (typeof value !== 'string' || !/^(?:true|false|yes|no|on|off|0|1)$/i.test(value));
      })) throw new Error('Invalid skill invocation metadata');
  if (replacing !== undefined && installedSkillName(replacing) !== name) throw new Error('Updated skill must keep its name');

  mkdirSync(root, { recursive: true, mode: 0o700 });
  const skillRoot = canonicalRoot(root);
  const destination = replacing === undefined ? join(skillRoot, name) : existingSkill(skillRoot, name).path;
  if (replacing === undefined && lstatSync(destination, { throwIfNoEntry: false })) throw new Error('Skill already installed');

  // Stage complete contents beside the scan root so Harness cannot discover a partial bundle.
  const staging = mkdtempSync(join(dirname(skillRoot), '.skill-'));
  const pending = join(staging, 'pending');
  const previous = join(staging, 'previous');
  let retainPrevious = false;
  try {
    mkdirSync(pending, { mode: 0o700 });
    writeFileSync(join(pending, 'SKILL.md'), source, { flag: 'wx', mode: 0o600 });
    for (const [relative, content] of Object.entries(bundle?.materials ?? {})) {
      const file = resolve(pending, relative);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
    }
    if (replacing !== undefined) renameSync(destination, previous);
    try { renameSync(pending, destination); }
    catch (error) {
      if (replacing !== undefined) {
        retainPrevious = true;
        renameSync(previous, destination);
        retainPrevious = false;
      }
      throw error;
    }
  } finally {
    if (!retainPrevious) rmSync(staging, { force: true, recursive: true });
  }
}

export function removeSkill(root: string, id: string) {
  const folder = installedSkillFolder(root, id);
  if (!folder) throw new Error('Unknown installed skill');
  const staging = mkdtempSync(join(dirname(dirname(folder)), '.skill-'));
  try { renameSync(folder, join(staging, 'removed')); }
  finally { rmSync(staging, { force: true, recursive: true }); }
}
