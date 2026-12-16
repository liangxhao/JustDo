import { existsSync, readFileSync } from 'node:fs';
import type { ExtensionInfo } from '../../shared/protocol.js';

export interface Installed extends ExtensionInfo {
  source: string;
  bundle?: string;
  configuration?: Record<string, unknown>;
  outboundHeaderPolicyHash?: string;
  materials?: Record<string, string>;
  encrypted?: string;
  grant?: string;
}

export function parseExtensions(content: string): Installed[] {
  const items: Installed[] = JSON.parse(content);
  if (!Array.isArray(items)) throw new Error('Invalid plugin list');
  return items;
}

export function readExtensions(filename?: string): Installed[] {
  return filename && existsSync(filename) ? parseExtensions(readFileSync(filename, 'utf8')) : [];
}
