import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { ChatGroup } from '../protocol.js';
import { withJsonFile } from './replace-file.js';

export function sessionGroups(directory: string, input: unknown, known: Set<string>): Promise<ChatGroup[]> {
  const file = resolve(directory, 'groups.json');
  return withJsonFile(file, async save => {
    if (input === undefined) {
      try { return validated(JSON.parse(await readFile(file, 'utf8')), known); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
    }
    const groups = validated(input, known);
    await save(groups);
    return groups;
  });
}

function validated(groups: unknown, known: Set<string>): ChatGroup[] {
  const members = new Set<string>();
  const ids = new Set<string>();
  if (!Array.isArray(groups)) throw new Error('Invalid group list');
  return groups.map(({ id, name, color, members: items }) => {
    if (typeof id !== 'string' || !id || ids.has(id) || typeof name !== 'string' || !name.trim() ||
        name.length > 60 || typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color) || !Array.isArray(items)) {
      throw new Error('Invalid group');
    }
    ids.add(id);
    for (const item of items) {
      if (!known.has(item) || members.has(item)) throw new Error('Invalid membership');
      members.add(item);
    }
    return { id, name, color, members: items };
  });
}
