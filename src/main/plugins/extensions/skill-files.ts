import { resolve } from 'node:path';

import { type BrowserWindow, dialog, shell } from 'electron';

import { importSkill, installedSkillFolder, installedSkillName, listInstalledSkills, removeSkill } from '../../../node/plugins/skill-files.js';
import type { ExtensionChange } from '../../../shared/protocol.js';
import { mainLog } from '../../core/logging/logger.js';

export class SkillFiles {
  constructor(private readonly root: string, private readonly testFixturesRoot?: string) {}

  list() {
    try { return listInstalledSkills(this.root); }
    catch {
      mainLog.warn('Skills', 'Could not list installed skills');
      return [];
    }
  }

  async change(win: BrowserWindow, change: ExtensionChange): Promise<boolean | undefined> {
    if (!change) return;
    if (change.type === 'remove' && installedSkillName(change.id)) {
      removeSkill(this.root, change.id);
      return true;
    }
    if (change.type !== 'import' || change.kind !== 'skill') return;
    const directory = change.directory === true;
    const selected = this.testFixturesRoot
      ? resolve(this.testFixturesRoot, directory ? 'skill-package' : 'SKILL.md')
      : (await dialog.showOpenDialog(win, directory ? { properties: ['openDirectory'] }
        : { properties: ['openFile'], filters: [{ name: 'Markdown', extensions: ['md'] }] })).filePaths[0];
    if (!selected) return false;
    importSkill(this.root, selected, directory, change.id);
    return true;
  }

  async openFolder(id: unknown): Promise<boolean | undefined> {
    if (!installedSkillName(id)) return;
    try {
      const folder = installedSkillFolder(this.root, id);
      return folder !== undefined && await shell.openPath(folder) === '';
    } catch { return false; }
  }
}
