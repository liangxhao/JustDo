import { randomUUID } from 'node:crypto';
import type { Assistant, AssistantChange } from '../../shared/agents/assistants.js';

function validated(id: string, name: string, instructions: string, archived: boolean): Assistant {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id) || typeof archived !== 'boolean' ||
      typeof name !== 'string' || !name.trim() || name.length > 50 || /[\p{Cc}\p{Cf}]/u.test(name) ||
      typeof instructions !== 'string' || instructions.includes('\0') || !instructions.trim() ||
      instructions.length > 4000) throw new Error('Invalid assistant');
  return { id, name: name.trim(), instructions: instructions.trim(), archived };
}

export function readAssistants(rows: Assistant[] = []) {
  if (!Array.isArray(rows) || new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('Invalid library');
  return rows.map(row => validated(row.id, row.name, row.instructions, row.archived));
}

export function changeAssistants(rows: Assistant[], change: AssistantChange) {
  const existing = rows.find(row => row.id === change.target);
  if (change.action === 'select' && change.target === '') return rows;
  if (change.action === 'save') {
    if (change.target !== undefined && (!existing || existing.archived)) throw new Error('Unknown assistant');
    const updated = validated(existing?.id ?? randomUUID(), change.name, change.instructions, false);
    if (['默认助手', 'default assistant'].includes(updated.name.toLowerCase()) ||
        rows.some(row => row !== existing && row.name.toLowerCase() === updated.name.toLowerCase()))
      throw new Error('Duplicate assistant');
    return existing ? rows.map(row => row === existing ? updated : row) : [...rows, updated];
  }
  if (!existing || existing.archived !== (change.action === 'restore')) throw new Error('Unknown assistant');
  if (change.action === 'select') return rows;
  if (!['archive', 'restore'].includes(change.action)) throw new Error('Unknown operation');
  return rows.map(row => row === existing ? { ...row, archived: change.action === 'archive' } : row);
}
