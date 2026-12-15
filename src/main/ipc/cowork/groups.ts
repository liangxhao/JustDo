import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { ChatGroup } from '../../../shared/protocol.js';
import { withJsonFile } from '../../storage/replace-file.js';

export function sessionGroups(directory: string, input: unknown, known: Set<string>): Promise<ChatGroup[]> {
  const file = resolve(directory, 'groups.json');
  return withJsonFile(file, async save => {
    if (input === undefined) {
      try {
        const groups = validated(JSON.parse(await readFile(file, 'utf8')));
        return groups.map(group => ({ ...group, members: group.members.filter(id => known.has(id)) }));
      }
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

function validated(groups: unknown, known?: Set<string>): ChatGroup[] {
  const members = new Set<string>();
  const ids = new Set<string>();
  if (!Array.isArray(groups)) throw new Error('Invalid group list');
  return groups.map(group => {
    if (!group || typeof group !== 'object') throw new Error('Invalid group');
    const { id, name, color, members: items } = group;
    if (typeof id !== 'string' || !id || ids.has(id) || typeof name !== 'string' || !name.trim() ||
        name.length > 60 || typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color) || !Array.isArray(items)) {
      throw new Error('Invalid group');
    }
    ids.add(id);
    for (const item of items) {
      if (typeof item !== 'string' || !item || members.has(item) || (known && !known.has(item))) {
        throw new Error('Invalid membership');
      }
      members.add(item);
    }
    return { id, name, color, members: items };
  });
}
