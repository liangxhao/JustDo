import { lstatSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface DataPaths {
  readonly root: string;
  readonly settings: string;
  readonly harness: string;
  readonly browser: string;
  readonly desktop: string;
  readonly plugins: string;
  readonly logs: string;
  readonly worktrees: string;
}

export function dataPaths(path: string): DataPaths {
  const root = resolve(path);
  return {
    root,
    settings: join(root, 'settings'),
    harness: join(root, 'harness'),
    browser: join(root, 'browser'),
    desktop: join(root, 'desktop'),
    plugins: join(root, 'plugins'),
    logs: join(root, 'logs'),
    worktrees: join(root, 'worktrees'),
  };
}

export class DataLayoutError extends Error {
  constructor(readonly path: string, cause: unknown) {
    super('Could not prepare the application data directory.', { cause });
    this.name = 'DataLayoutError';
  }
}

export function prepareDataLayout({ root, settings, harness, browser, desktop, plugins }: DataPaths) {
  for (const path of [root, settings, harness, browser, desktop, plugins]) {
    try {
      mkdirSync(path, { recursive: true, mode: 0o700 });
      if (!lstatSync(path).isDirectory()) throw new Error('Expected a local application data directory.');
    } catch (error) {
      throw new DataLayoutError(path, error);
    }
  }
}
