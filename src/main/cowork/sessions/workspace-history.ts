import { lstatSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';

import { mainLog } from '../../core/logging/logger.js';
import { writeDocument } from '../../storage/replace-file.js';

const limit = 8;

export async function loadWorkspaceHistory(root: string, defaultWorkspace?: string, filename = 'recent-workspaces.json') {
  const storage = resolve(root, filename);
  let paths: string[] = [];
  try {
    const saved: unknown = JSON.parse(await readFile(storage, 'utf8'));
    if (Array.isArray(saved)) {
      paths = [...new Set(saved.filter((path): path is string =>
        typeof path === 'string' && isAbsolute(path) && !path.includes('\0') && path !== defaultWorkspace))].slice(0, limit);
    }
  } catch { /* Recent folders are optional. */ }

  function save(next: string[]) {
    paths = next;
    // Recent selections are advisory. A persistence failure cannot undo a folder switch.
    void writeDocument(storage, JSON.stringify(next)).catch(() => mainLog.warn('Workspace', 'Could not save recent folders'));
  }

  return {
    list: () => paths.slice(),
    remember(path?: string) {
      if (!path || path === defaultWorkspace || path === paths[0]) return;
      save([path, ...paths.filter(item => item !== path)].slice(0, limit));
    },
    select(path: string) {
      if (!paths.includes(path)) throw new Error('Unknown recent workspace');
      try {
        if (lstatSync(path).isDirectory() && !relative(path, realpathSync.native(path))) return path;
      } catch { /* Unavailable since selection. */ }
      save(paths.filter(item => item !== path));
    },
  };
}
