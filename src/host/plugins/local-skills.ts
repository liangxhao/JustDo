import { realpathSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import * as nodePath from 'node:path';

import type { Context, Fiber } from '@deepseek-ai/cordis';
import LocalFileSystem from '@deepseek-ai/dsh-fs-local';
import SkillRegistry, { isModelInvocable, isSkillName, type SkillCandidate, type SkillSummary } from '@deepseek-ai/dsh-skill';
import * as SkillFilesystem from '@deepseek-ai/dsh-skill-filesystem';
import * as SkillTool from '@deepseek-ai/dsh-tool-skill';
import { defineTool } from '@deepseek-ai/dsh-tools';
import WorkingDirectory from '@deepseek-ai/dsh-working-directory';
import { parseDocument } from 'yaml';
import { fileOperation, fileOperationError, fileOperations, type FileOperationRunner } from '@deepseek-ai/dsh-util-file-operations';

import type { Installed } from '../../node/plugins/store.js';
import { readBundle } from '../../node/plugins/bundle.js';
import type { DiscoveredSkill } from '../../shared/protocol.js';

export interface LocalSkills {
  list(): Promise<DiscoveredSkill[]>;
  refresh(): Promise<void>;
  readMaterial(name: string, file: string, signal: AbortSignal): Promise<string | undefined>;
}

export type BundledSkill = { name: string; description: string; content: string; materials?: Readonly<Record<string, string>> };

const maxSkillFileBytes = 128 * 1024;

const runFileOperation: FileOperationRunner = async (request, signal) => {
  try {
    return await fileOperation(request, { fs, path: nodePath, platform: process.platform, cwd: process.cwd(), signal });
  } catch (error) {
    throw fileOperationError(error);
  }
};

export async function installLocalSkills(ctx: Context, userSkills: string, workspace?: string,
  userDshSkills = nodePath.join(process.env.DSH_HOME || nodePath.join(homedir(), '.dsh'), 'skills')): Promise<LocalSkills> {
  const roots = [...new Set([
    ...(workspace ? [nodePath.join(workspace, '.dsh', 'skills'), nodePath.join(workspace, '.agents', 'skills')] : []),
    userDshSkills, userSkills,
  ])];
  await ctx.plugin(SkillRegistry).await();
  const providerName = 'desktop-filesystem';

  function insideRoot(path: string, direct = false) {
    return roots.some(root => {
      const location = nodePath.relative(root, path);
      return !!location && !nodePath.isAbsolute(location) && location !== '..' && !location.startsWith('..' + nodePath.sep) &&
        (!direct || !location.includes(nodePath.sep));
    });
  }

  const files = fileOperations(runFileOperation, {
    keyOf: real => real, pathOf: target => target.targetKey, cwd: undefined, basisMaxBytes: 0,
  });
  // Scope the read-only adapter to discovery. Oversized entries are skipped
  // individually, and the byte reader also covers growth after the size check.
  const discovery = ctx.isolate('fs');
  const discoveryFiles: Pick<Context['fs'], 'resolve' | 'processPath' | 'stat' | 'listDir' | 'readText'> = {
    resolve: files.resolve,
    processPath: files.processPath,
    stat: files.stat,
    listDir: files.listDir,
    async readText(target, signal) {
      if (!insideRoot(files.processPath(target))) {
        throw Object.assign(new Error('Skill is outside the configured roots'), { code: 'FS_NOT_FOUND' });
      }
      try {
        const bytes = await files.readBytes(target, signal, maxSkillFileBytes);
        const result = await runFileOperation({
          op: 'text', bytes, tail: new Uint8Array(), offset: 0, final: true, display: target.displayPath,
        }, signal);
        return result.text;
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'FS_TOO_LARGE') {
          throw Object.assign(new Error('Skill file exceeds size limit'), { code: 'FS_NOT_TEXT' });
        }
        throw error;
      }
    },
  };
  discovery.provide('fs', discoveryFiles);
  const provider = discovery.plugin(SkillFilesystem, {
    providerName, includeDefaultRoots: false, customSkillDirs: roots, watch: false,
  });
  await provider.await();

  function available(skill: SkillSummary): skill is SkillSummary & { path: string } {
    return skill.provider === providerName && isModelInvocable(skill) && skill.path !== undefined && insideRoot(skill.path);
  }

  return {
    async list() {
      const skills = await ctx.skills.list();
      return skills.filter(available).map(({ name, description }) =>
        ({ name, description: description.replace(/\s+/g, ' ').trim().slice(0, 300) }));
    },
    // Session selection is the refresh boundary. Restarting the provider invalidates its registry catalog.
    refresh: () => provider.restart(),
    async readMaterial(name, file, signal) {
      const lookup = { signal };
      const summary = (await ctx.skills.list(lookup)).find(entry => entry.name === name);
      if (!summary || !available(summary)) return;
      const skill = await ctx.skills.get(name, lookup);
      if (!skill || !available(skill)) return;

      // Only directory bundles have materials. A flat skill shares its root with other skills.
      const directory = realpathSync.native(nodePath.dirname(skill.path));
      if (nodePath.basename(skill.path) !== 'SKILL.md' || !insideRoot(directory, true)) throw new Error('Unknown skill file');
      const snapshot = readBundle(directory, true);
      if (snapshot.kind !== 'skill' || !Object.hasOwn(snapshot.materials, file)) throw new Error('Unknown skill file');
      return snapshot.materials[file];
    },
  };
}

function skillSource(source: string) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  const document = front && parseDocument(front[1], { uniqueKeys: true });
  if (document && (document.errors.length || document.warnings.length)) throw new Error('Invalid skill metadata');
  return { metadata: document?.toJS({ maxAliasCount: 0 }), content: (front ? source.slice(front[0].length) : source).trim() };
}

export function readBundledSkill(directory: string): BundledSkill {
  const snapshot = readBundle(directory, true);
  if (snapshot.kind !== 'skill') throw new Error('Invalid bundled skill snapshot');
  const { metadata, content } = skillSource(snapshot.source);
  const { name, description } = metadata ?? {};
  if (typeof name !== 'string' || !isSkillName(name) || typeof description !== 'string' || !description.trim() || !content)
    throw new Error('Invalid bundled skill metadata');
  return { name, description, content, materials: snapshot.materials };
}

function materialBase(references: readonly string[], materialTool = 'read_skill_file') {
  return references.length ? {
    kind: 'opaque' as const,
    description: 'Approved companion files. Use ' + materialTool + ' with the exact skill name and relative file path.',
  } : undefined;
}

function withMaterialNames(content: string, references: readonly string[]) {
  return references.length ? content + '\n\nAvailable companion files: ' + JSON.stringify(references) : content;
}

function readImportedSkill(entry: Installed) {
  const { metadata, content } = skillSource(entry.source);
  const references = Object.keys(entry.materials ?? {});
  const invocation = {
    modelInvocable: metadata?.['disable-model-invocation'] !== true,
    userInvocable: metadata?.['user-invocable'] !== false,
  };
  if (!isSkillName(entry.name) || !content) throw new Error('Invalid imported skill');
  const candidate: SkillCandidate = {
    name: entry.name, description: entry.description, invocation,
    source: 'desktop-import', provider: 'desktop-import', rank: 0, locator: entry.name,
    resourceBase: materialBase(references),
  };
  return { candidate, content: withMaterialNames(content, references), entry };
}

export async function installSkillTools(ctx: Context, entries: Installed[], localSkills?: LocalSkills,
  bundled: readonly BundledSkill[] = [], materialTool = 'read_skill_file') {
  const invalidSkills: string[] = [];
  if (!entries.length && !localSkills && !bundled.length) return { invalidSkills };
  if (!ctx.get('skills')) await ctx.plugin(SkillRegistry).await();
  const bundledByName = new Map(bundled.map(skill => [skill.name, skill]));
  const bundledSummary = bundled.map(({ name, description }): DiscoveredSkill => ({ name, description, bundled: true }));
  for (const { name, description, content, materials } of bundled) {
    const references = Object.keys(materials ?? {});
    ctx.skills.register({ name, description, source: 'bundled', content: withMaterialNames(content, references),
      resourceBase: materialBase(references, materialTool) });
  }
  const imported = new Map<string, ReturnType<typeof readImportedSkill>>();
  for (const entry of entries) {
    if (bundledByName.has(entry.name)) continue;
    try {
      imported.set(entry.name, readImportedSkill(entry));
    } catch {
      invalidSkills.push(entry.id);
    }
  }
  if (imported.size) {
    ctx.skills.registerProvider(() => ({
      name: 'desktop-import',
      list: async () => [...imported.values()].map(value => value.candidate),
      get: async candidate => {
        const found = imported.get(candidate.name);
        if (found) return { ...candidate, content: found.content };
      },
    }));
  }
  const hasImportedSkill = [...imported.values()].some(value => isModelInvocable(value.candidate));
  const hasImportedMaterials = [...imported.values()].some(value =>
    isModelInvocable(value.candidate) && Object.keys(value.entry.materials ?? {}).length);
  const hasBundledMaterials = bundled.some(skill => Object.keys(skill.materials ?? {}).length > 0);
  let skillTool: Fiber | undefined;
  let removeMaterialTool: (() => void) | undefined;
  async function updateTools(discovered: readonly DiscoveredSkill[]) {
    if (bundled.length || hasImportedSkill || discovered.length) {
      if (!skillTool) {
        if (!ctx.get('workingDirectory')) {
          if (!ctx.get('fs')) await ctx.plugin(LocalFileSystem).await();
          await ctx.plugin(WorkingDirectory).await();
        }
        skillTool = ctx.plugin(SkillTool, { catalogDescriptionMaxLength: 300 });
        await skillTool.await();
      }
    } else if (skillTool) {
      await skillTool.dispose();
      skillTool = undefined;
    }
    const canReadMaterial = hasBundledMaterials || hasImportedMaterials || discovered.length > 0;
    if (canReadMaterial && !removeMaterialTool) {
      removeMaterialTool = ctx.tools.register(defineTool({
        name: materialTool,
        description: 'Read one companion document by the skill name and exact relative file path. Use skill to load its main instructions first.',
        parameters: { name: { type: 'string', required: true }, file: { type: 'string', required: true } },
        output: { schema: { type: 'string' }, render: (_args, text: string) => [{ type: 'text', text }] },
        async execute({ name, file }, { signal }) {
          const bundledSkill = bundledByName.get(name);
          const skill = imported.get(name);
          if (bundledSkill) {
            const materials = bundledSkill.materials;
            if (materials && Object.hasOwn(materials, file)) return materials[file];
          } else if (skill) {
            const materials = skill.entry.materials;
            if (skill.candidate.invocation.modelInvocable && materials && Object.hasOwn(materials, file)) return materials[file];
          } else {
            const text = await localSkills?.readMaterial(name, file, signal);
            if (text !== undefined) return text;
          }
          throw new Error('Unknown skill file');
        },
      }));
    } else if (!canReadMaterial && removeMaterialTool) {
      removeMaterialTool();
      removeMaterialTool = undefined;
    }
  }
  await updateTools([]);
  return { invalidSkills, listDiscoveredSkills: localSkills || bundled.length ? async () => {
    if (!localSkills) return bundledSummary;
    await localSkills.refresh();
    const discovered = (await localSkills.list()).filter(skill => !bundledByName.has(skill.name));
    await updateTools(discovered);
    return [...bundledSummary, ...discovered];
  } : undefined };
}
