import { existsSync, readFileSync } from 'node:fs';
import type { ExtensionInfo } from '../protocol.js';

export interface Installed extends ExtensionInfo {
  source: string;
}

export function readExtensions(filename?: string): Installed[] {
  if (!filename || !existsSync(filename)) return [];
  const items: Installed[] = JSON.parse(readFileSync(filename, 'utf8'));
  if (!Array.isArray(items)) throw new Error('Invalid plugin list');
  return items;
}
