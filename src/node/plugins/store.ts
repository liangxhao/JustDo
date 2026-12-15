import { existsSync, readFileSync } from 'node:fs';
import type { ExtensionInfo } from '../../shared/protocol.js';

export interface Installed extends ExtensionInfo {
  source: string;
  bundle?: string;
  outboundHeaderPolicyHash?: string;
  materials?: Record<string, string>;
  encrypted?: string;
  grant?: string;
}

export function readExtensions(filename?: string): Installed[] {
  if (!filename || !existsSync(filename)) return [];
  const items: Installed[] = JSON.parse(readFileSync(filename, 'utf8'));
  if (!Array.isArray(items)) throw new Error('Invalid plugin list');
  return items;
}
