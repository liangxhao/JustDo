import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, expect, test } from 'vitest';

import { createSessionExportWorkspaceFiles } from './workspaceAttachments';

let directory: string;
let workspace: string;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'session-export-workspace-test-'));
  workspace = path.join(directory, 'workspace');
  await fs.mkdir(workspace);
});

afterEach(async () => {
  await fs.rm(directory, { recursive: true, force: true });
});

test('opens exact workspace paths from Markdown and attachments with one stable identity', async () => {
  const name = '报告 100% #1.txt';
  const original = path.join(workspace, 'docs', name);
  await fs.mkdir(path.dirname(original));
  await fs.writeFile(original, 'original bytes');
  const workspaceFiles = createSessionExportWorkspaceFiles(workspace);
  const fileUrl = pathToFileURL(original).href;
  const references = [
    [`./docs/${encodeURIComponent(name)}#preview`, 'markdown'],
    [`docs/${name}`, 'attachment'],
    [original, 'attachment'],
    [fileUrl, 'attachment'],
    [fileUrl.replace(/^file:/u, 'localfile:').replace(/\/([A-Za-z]):\//u, '/$1%3A/'), 'attachment'],
  ] as const;
  const identities = new Set<string>();

  for (const [reference, kind] of references) {
    const opened = await workspaceFiles.open(reference, kind);
    try {
      expect(opened?.relativePath).toBe(`docs/${name}`);
      expect(opened?.path).toBe(await fs.realpath(original));
      expect(await opened?.file.readFile('utf8')).toBe('original bytes');
      expect(await opened?.assertCurrent()).toBe(true);
      identities.add(opened!.identity);
    } finally {
      await opened?.file.close();
    }
    expect(await opened?.assertCurrent()).toBe(true);
  }

  expect(identities.size).toBe(1);
});

test('rejects traversal, external paths, and junctions without following file aliases', async () => {
  const outside = path.join(directory, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'private.txt'), 'outside');
  await fs.symlink(outside, path.join(workspace, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  await fs.writeFile(path.join(workspace, 'public.txt'), 'inside');
  const workspaceFiles = createSessionExportWorkspaceFiles(workspace);
  const references = [
    ['../outside/private.txt', 'attachment'],
    ['%2e%2e/outside/private.txt', 'markdown'],
    ['alias/private.txt', 'attachment'],
    ['alias%2Fprivate.txt', 'markdown'],
    [path.join(outside, 'private.txt'), 'attachment'],
    [pathToFileURL(path.join(outside, 'private.txt')).href, 'markdown'],
    [`${pathToFileURL(workspace).href}/%2e%2e/workspace/public.txt`, 'attachment'],
    ['https://example.test/workspace/public.txt', 'markdown'],
    ['file://example.test/share/public.txt', 'attachment'],
    ['public.txt:stream', 'attachment'],
    ['CON.txt', 'attachment'],
  ] as const;

  for (const [reference, kind] of references) {
    const opened = await workspaceFiles.open(reference, kind);
    await opened?.file.close();
    expect(opened).toBeUndefined();
  }
});

test('invalidates changed files and refuses a replaced workspace root', async () => {
  const original = path.join(workspace, 'result.txt');
  await fs.writeFile(original, 'original');
  const workspaceFiles = createSessionExportWorkspaceFiles(workspace);
  const first = await workspaceFiles.open('result.txt', 'attachment');
  expect(first).toBeDefined();
  await first?.file.close();
  await fs.writeFile(original, 'replacement bytes');
  expect(await first?.assertCurrent()).toBe(false);

  const second = await workspaceFiles.open('result.txt', 'attachment');
  expect(second?.identity).toBeDefined();
  expect(second?.identity).not.toBe(first?.identity);
  await second?.file.close();
  await fs.rename(workspace, path.join(directory, 'previous'));
  await fs.mkdir(workspace);
  await fs.writeFile(original, 'different workspace');

  expect(await second?.assertCurrent()).toBe(false);
  const changed = await workspaceFiles.open('result.txt', 'attachment');
  await changed?.file.close();
  expect(changed).toBeUndefined();
});

test('honors an explicitly selected workspace junction and invalidates it when retargeted', async () => {
  const alternate = path.join(directory, 'alternate');
  const chosen = path.join(directory, 'selected-workspace');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await fs.mkdir(alternate);
  await fs.writeFile(path.join(workspace, 'report.txt'), 'original');
  await fs.writeFile(path.join(alternate, 'report.txt'), 'outside');
  await fs.symlink(workspace, chosen, linkType);
  await fs.symlink(alternate, path.join(workspace, 'descendant-link'), linkType);
  const files = createSessionExportWorkspaceFiles(chosen);

  const opened = await files.open(pathToFileURL(path.join(chosen, 'report.txt')).href, 'markdown');
  try {
    expect(await opened?.file.readFile('utf8')).toBe('original');
    expect(opened?.relativePath).toBe('report.txt');
    expect(await opened?.assertCurrent()).toBe(true);
  } finally {
    await opened?.file.close();
  }
  const escaped = await files.open('descendant-link/report.txt', 'attachment');
  await escaped?.file.close();
  expect(escaped).toBeUndefined();

  await fs.unlink(chosen);
  await fs.symlink(alternate, chosen, linkType);

  expect(await opened?.assertCurrent()).toBe(false);
  const retargeted = await files.open('report.txt', 'attachment');
  await retargeted?.file.close();
  expect(retargeted).toBeUndefined();
});
