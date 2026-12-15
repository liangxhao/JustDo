import { realpathSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as nodePath from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import SkillRegistry, { isModelInvocable, type SkillSummary } from '@deepseek-ai/dsh-skill';
import * as SkillFilesystem from '@deepseek-ai/dsh-skill-filesystem';
import { fileOperation, fileOperationError, fileOperations, type FileOperationRunner } from '@deepseek-ai/dsh-util-file-operations';

import { readBundle } from '../../node/plugins/bundle.js';
import type { DiscoveredSkill } from '../../shared/protocol.js';

export interface LocalSkills {
  list(): Promise<DiscoveredSkill[]>;
  refresh(): Promise<void>;
  load(name: string, file: string | undefined, signal: AbortSignal): Promise<string | undefined>;
}

const maxSkillFileBytes = 128 * 1024;

const runFileOperation: FileOperationRunner = async (request, signal) => {
  try {
    return await fileOperation(request, { fs, path: nodePath, platform: process.platform, cwd: process.cwd(), signal });
  } catch (error) {
    throw fileOperationError(error);
  }
};

export async function installLocalSkills(ctx: Context, userSkills: string, workspace?: string): Promise<LocalSkills> {
  const roots = workspace
    ? [nodePath.join(workspace, '.dsh', 'skills'), nodePath.join(workspace, '.agents', 'skills'), userSkills]
    : [userSkills];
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
    async load(name, file, signal) {
      const lookup = { signal };
      const summary = (await ctx.skills.list(lookup)).find(entry => entry.name === name);
      if (!summary || !available(summary)) return;
      const skill = await ctx.skills.get(name, lookup);
      if (!skill || !available(skill)) return;
      if (file === undefined || file === 'SKILL.md') return skill.content;

      // Only directory bundles have materials. A flat skill shares its root with other skills.
      const directory = realpathSync.native(nodePath.dirname(skill.path));
      if (nodePath.basename(skill.path) !== 'SKILL.md' || !insideRoot(directory, true)) throw new Error('Unknown skill file');
      const snapshot = readBundle(directory, true);
      if (snapshot.kind !== 'skill' || !Object.hasOwn(snapshot.materials, file)) throw new Error('Unknown skill file');
      return snapshot.materials[file];
    },
  };
}
