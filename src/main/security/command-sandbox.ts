import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { CommandMode, isCommandMode } from '../../shared/security/command-sandbox.js';

export async function loadCommandSandboxMode(root: string): Promise<CommandMode> {
  try {
    const settings = JSON.parse(await readFile(resolve(root, 'sandbox.json'), 'utf8'));
    return isCommandMode(settings?.mode) ? settings.mode : CommandMode.Sandbox;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? CommandMode.Local : CommandMode.Sandbox;
  }
}
