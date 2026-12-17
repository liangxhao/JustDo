import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { runtimeSettingsDefaults, validateRuntimeSettings, type RuntimeSettings } from '../../../shared/agents/runtime-settings.js';
import { mainLog } from '../../core/logging/logger.js';
import { writeDocument } from '../../storage/replace-file.js';

export async function loadRuntimeSettings(root: string) {
  const filename = resolve(root, 'runtime-settings.json');
  let settings: RuntimeSettings = { ...runtimeSettingsDefaults };
  try {
    settings = validateRuntimeSettings(JSON.parse(await readFile(filename, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') mainLog.warn('RuntimeSettings', 'Could not read saved settings');
  }
  return {
    current: () => settings,
    async save(input: unknown) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid runtime settings');
      const next = validateRuntimeSettings({ ...settings, ...input });
      if (Object.keys(next).every(key => next[key as keyof RuntimeSettings] === settings[key as keyof RuntimeSettings]))
        return false;
      await writeDocument(filename, JSON.stringify(next));
      settings = next;
      return true;
    },
  };
}
