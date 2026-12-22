import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import { BROWSER_PANEL_PARTITION } from '../../shared/browser/browser';
import type { RelocationManifest, RelocationPhysicalIdentity } from './relocationFiles';
import {
  captureExcludedBrowserCaches,
  retainedSourceConfigPaths,
  selectCopiedSourceCleanupEntries,
} from './relocationSourceCleanupSelection';

const physical: RelocationPhysicalIdentity = {
  dev: '1', ino: '2', birthtimeNs: '3', size: 4, mtimeNs: '5', ctimeNs: '6',
};

test('selects known copies outside the separately retired OpenClaw directory', () => {
  const sourceRoot = path.resolve('old-storage');
  const archived = 'a'.repeat(64) + '.jsonl.zst';
  const oldFiles = [
    'logs/old.log',
    'local-speech-models/project/result.pdf',
    'Partitions/justdo-browser/Local Storage/old.ldb',
    'Partitions/unknown/profile.ldb',
    'openclaw/state/agents/main/sessions/cold/' + archived,
    'openclaw/state/agents/other/sessions/cold/' + archived,
    'openclaw/state/agents/main/sessions/cold/notes.md',
    'openclaw/state/media/outgoing/originals/report.pdf',
    'openclaw/state/plugin-data/optional/result.sqlite',
    'logs/../login/credentials',
  ];
  const manifest: RelocationManifest = {
    sourceRoot,
    targetRoot: path.resolve('target-storage'),
    sourcePhysical: physical,
    targetPhysical: physical,
    entries: oldFiles.map(relativePath => ({ relativePath, kind: 'file', size: 4, physical })),
    skippedBrowserCaches: [],
  };

  const selected = selectCopiedSourceCleanupEntries(manifest, [path.join(sourceRoot, 'local-speech-models/project')]);

  expect(selected.map(entry => entry.relativePath)).toEqual([oldFiles[0], oldFiles[2]]);
});

test('inventories only regenerated browser caches for optional old-copy cleanup', async () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-cleanup-caches-'));
  const sourceRoot = path.join(fixture, 'source');
  const partition = `Partitions/${BROWSER_PANEL_PARTITION.slice('persist:'.length)}`;
  const managed = `${partition}/Code Cache/compiled`;
  const unmanaged = 'Partitions/unknown/Code Cache/unknown';
  const siteStorage = `${partition}/Service Worker/CacheStorage/site`;
  try {
    for (const relative of ['GPUCache/shader', managed, unmanaged, siteStorage]) {
      const filename = path.join(sourceRoot, relative);
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      fs.writeFileSync(filename, 'fixture');
    }
    const manifest: RelocationManifest = {
      sourceRoot,
      targetRoot: path.join(fixture, 'target'),
      sourcePhysical: physical,
      targetPhysical: physical,
      entries: [partition, 'Partitions/unknown'].map(relativePath => ({
        relativePath, kind: 'directory', size: 0, physical,
      })),
      skippedBrowserCaches: ['GPUCache', `${partition}/Code Cache`],
    };

    const entries = await captureExcludedBrowserCaches(manifest, [], new AbortController().signal);

    expect(entries.filter(entry => entry.kind === 'file').map(entry => entry.relativePath).sort())
      .toEqual(['GPUCache/shader', managed].sort());
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test('keeps lexical and real old config references without claiming their external parent', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-cleanup-config-'));
  try {
    const sourceRoot = path.join(fixture, 'source');
    const project = path.join(sourceRoot, 'local-speech-models', 'project');
    const alias = path.join(fixture, 'project-alias');
    fs.mkdirSync(project, { recursive: true });
    fs.symlinkSync(project, alias, 'junction');
    const missingSecret = path.join(sourceRoot, 'logs', 'explicit-secret.json');
    const config = {
      agents: { defaults: { cwd: alias, workspace: fixture } },
      secrets: { providers: { custom: { source: 'file', path: missingSecret } } },
    };

    expect(retainedSourceConfigPaths(config, sourceRoot)).toEqual([project, missingSecret]);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
