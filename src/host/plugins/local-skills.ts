import { realpathSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import * as nodePath from 'node:path';

import type { Context, Fiber } from '@deepseek-ai/cordis';
import LocalFileSystem from '@deepseek-ai/dsh-fs-local';
import SkillRegistry, { isModelInvocable, isSkillName, type SkillSummary, type SkillViewOptions } from '@deepseek-ai/dsh-skill';
import * as SkillFilesystem from '@deepseek-ai/dsh-skill-filesystem';
import * as SkillTool from '@deepseek-ai/dsh-tool-skill';
import { defineTool } from '@deepseek-ai/dsh-tools';
import WorkingDirectory from '@deepseek-ai/dsh-working-directory';
import { fileOperation, fileOperationError, fileOperations, type FileOperationRunner } from '@deepseek-ai/dsh-util-file-operations';

import { readBundle } from '../../node/plugins/bundle.js';
import { installedSkillId, skillSource } from '../../node/plugins/skill-files.js';
import type { DiscoveredSkill } from '../../shared/protocol.js';

export interface LocalSkills {
  list(scope?: SkillViewOptions['scope']): Promise<DiscoveredSkill[]>;
  refresh(): Promise<void>;
  readMaterial(name: string, file: string, signal: AbortSignal, scope?: SkillViewOptions['scope']): Promise<string | undefined>;
}

export type BundledSkill = { name: string; description: string; content: string; materials?: Readonly<Record<string, string>> };

const maxSkillFileBytes = 128 * 1024;
const bundledProvider = 'desktop-bundled';

function summarizeSkill(skill: SkillSummary, managedId?: string): DiscoveredSkill[] {
  const invocable = isModelInvocable(skill);
  if (!invocable && !managedId) return [];
  return [{ name: skill.name, description: skill.description.replace(/\s+/g, ' ').trim().slice(0, 300),
    ...skill.source === 'bundled' && { bundled: true }, ...managedId && { managedId },
    ...!invocable && { modelInvocable: false } }];
}

const runFileOperation: FileOperationRunner = async (request, signal) => {
  try {
    return await fileOperation(request, { fs, path: nodePath, platform: process.platform, cwd: process.cwd(), signal });
  } catch (error) {
    throw fileOperationError(error);
  }
};

export async function installLocalSkills(ctx: Context, userSkills: string, workspace?: string,
  userDshSkills = nodePath.join(process.env.DSH_HOME || nodePath.join(homedir(), '.dsh'), 'skills'),
  managedSkills?: string): Promise<LocalSkills> {
  const roots = [...new Set([
    ...(workspace ? [nodePath.join(workspace, '.dsh', 'skills'), nodePath.join(workspace, '.agents', 'skills')] : []),
    ...(managedSkills ? [managedSkills] : []), userDshSkills, userSkills,
  ])];
  const registry = (await ctx.plugin(SkillRegistry)).ctx.skills;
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

  function local(skill: SkillSummary): skill is SkillSummary & { path: string } {
    return skill.provider === providerName && skill.path !== undefined && insideRoot(skill.path);
  }

  function summarize(skill: SkillSummary): DiscoveredSkill[] {
    if (skill.provider === providerName && !local(skill)) return [];
    const managedId = managedSkills && local(skill) &&
      nodePath.relative(managedSkills, skill.path) === nodePath.join(skill.name, 'SKILL.md')
      ? installedSkillId(skill.name) : undefined;
    return summarizeSkill(skill, managedId);
  }

  return {
    async list(scope) {
      const skills = await registry.list({ scope });
      return skills.flatMap(summarize);
    },
    // Session selection is the refresh boundary. Restarting the provider invalidates its registry catalog.
    refresh: () => provider.restart(),
    async readMaterial(name, file, signal, scope) {
      const skill = await registry.get(name, { signal, scope });
      if (!skill || !local(skill) || !isModelInvocable(skill)) return;

      // Only directory bundles have materials. A flat skill shares its root with other skills.
      const directory = realpathSync.native(nodePath.dirname(skill.path));
      if (nodePath.basename(skill.path) !== 'SKILL.md' || !insideRoot(directory, true)) throw new Error('Unknown skill file');
      const snapshot = readBundle(directory, true);
      if (snapshot.kind !== 'skill' || !Object.hasOwn(snapshot.materials, file)) throw new Error('Unknown skill file');
      return snapshot.materials[file];
    },
  };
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

export async function installSkillTools(ctx: Context, localSkills?: LocalSkills,
  bundled: readonly BundledSkill[] = [], materialTool = 'read_skill_file') {
  if (!ctx.get('skills') && !localSkills && !bundled.length) return {};
  if (!ctx.get('skills')) await ctx.plugin(SkillRegistry).await();
  const bundledByName = new Map(bundled.map(skill => [skill.name, skill]));
  for (const { name, description, content, materials } of bundled) {
    const references = Object.keys(materials ?? {});
    ctx.skills.register({ name, description, source: 'bundled', provider: bundledProvider, content: withMaterialNames(content, references),
      resourceBase: materialBase(references, materialTool) });
  }
  const hasBundledMaterials = bundled.some(skill => Object.keys(skill.materials ?? {}).length > 0);
  let skillTool: Fiber | undefined;
  let removeMaterialTool: (() => void) | undefined;
  async function updateTools(discovered: readonly DiscoveredSkill[]) {
    const hasDiscoveredSkill = discovered.some(skill => skill.modelInvocable !== false);
    if (bundled.length || hasDiscoveredSkill) {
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
    const canReadMaterial = hasBundledMaterials || hasDiscoveredSkill;
    if (canReadMaterial && !removeMaterialTool) {
      removeMaterialTool = ctx.tools.register(defineTool({
        name: materialTool,
        description: 'Read one companion document by the skill name and exact relative file path. Use skill to load its main instructions first.',
        parameters: { name: { type: 'string', required: true }, file: { type: 'string', required: true } },
        output: { schema: { type: 'string' }, render: (_args, text: string) => [{ type: 'text', text }] },
        async execute({ name, file }, { signal, agent }) {
          const materials = bundledByName.get(name)?.materials;
          if (materials && Object.hasOwn(materials, file) &&
              (await ctx.skills.get(name, { signal, scope: agent }))?.provider === bundledProvider) return materials[file];
          const text = await localSkills?.readMaterial(name, file, signal, agent);
          if (text !== undefined) return text;
          throw new Error('Unknown skill file');
        },
      }));
    } else if (!canReadMaterial && removeMaterialTool) {
      removeMaterialTool();
      removeMaterialTool = undefined;
    }
  }
  await updateTools([]);
  return { listDiscoveredSkills: async (scope?: SkillViewOptions['scope']) => {
    await localSkills?.refresh();
    const discovered = localSkills ? await localSkills.list(scope) : (await ctx.skills.list({ scope })).flatMap(skill => summarizeSkill(skill));
    await updateTools(discovered);
    return discovered;
  } };
}
