import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { createSessionExportAttachments } from './attachments';
import * as workspaceAttachments from './workspaceAttachments';

let directory: string;
let workspace: string;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'session-export-attachment-test-'));
  workspace = path.join(directory, 'source');
  await fs.mkdir(workspace);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(directory, { recursive: true, force: true });
});

test.each([false, true])('omits a changed workspace file without losing other attachments (%s)', async hasSavedAttachment => {
  const filename = 'report.txt';
  const original = path.join(workspace, filename);
  await fs.writeFile(original, 'original content');
  const createWorkspaceFiles = workspaceAttachments.createSessionExportWorkspaceFiles;
  vi.spyOn(workspaceAttachments, 'createSessionExportWorkspaceFiles').mockImplementationOnce(cwd => {
    const files = createWorkspaceFiles(cwd);
    return {
      async open(source, sourceType) {
        const opened = await files.open(source, sourceType);
        return opened && {
          ...opened,
          async assertCurrent() {
            await fs.writeFile(original, 'new local version of report');
            return opened.assertCurrent();
          },
        };
      },
    };
  });
  const attachments = await createSessionExportAttachments({
    destination: path.join(directory, 'chat.html'),
    cwd: workspace,
    signal: new AbortController().signal,
    assertCurrent: () => {},
  });
  const saved = hasSavedAttachment
    ? await attachments.resolve('data:text/plain;base64,b2xk', { sourceType: 'attachment', filename: 'saved.txt' })
    : undefined;

  expect(await attachments.resolve(filename, { sourceType: 'attachment' })).toBeUndefined();
  const entries = await fs.readdir(directory);
  const sidecars = entries.filter(entry => entry.startsWith('chat_files-'));
  if (hasSavedAttachment) {
    expect(sidecars).toHaveLength(1);
    expect(await fs.readdir(path.join(directory, sidecars[0]))).toEqual(['attachments']);
    expect(await fs.readFile(path.join(directory, decodeURIComponent(saved!.href)), 'utf8')).toBe('old');
  } else {
    expect(sidecars).toEqual([]);
  }
});

test('checks the saved workspace only when reading or publishing workspace bytes', async () => {
  await fs.writeFile(path.join(workspace, 'report.txt'), 'workspace report');
  const isWorkspaceCurrent = vi.fn<() => boolean>().mockReturnValue(true);
  const attachments = await createSessionExportAttachments({
    destination: path.join(directory, 'chat.html'),
    cwd: workspace,
    signal: new AbortController().signal,
    assertCurrent: () => {},
    isWorkspaceCurrent,
  });

  await attachments.resolve('data:text/plain;base64,b2xk', { sourceType: 'attachment', filename: 'saved.txt' });
  attachments.assertDestination();
  expect(isWorkspaceCurrent).not.toHaveBeenCalled();

  expect(await attachments.resolve('report.txt', { sourceType: 'attachment' })).toBeDefined();
  isWorkspaceCurrent.mockReturnValue(false);

  expect(() => attachments.assertDestination()).toThrow('history_changed');
});

test('continues if the workspace changes during the first workspace copy', async () => {
  await fs.writeFile(path.join(workspace, 'report.txt'), 'workspace report');
  const isWorkspaceCurrent = vi.fn<() => boolean>().mockReturnValueOnce(true).mockReturnValue(false);
  const attachments = await createSessionExportAttachments({
    destination: path.join(directory, 'chat.html'),
    cwd: workspace,
    signal: new AbortController().signal,
    assertCurrent: () => {},
    isWorkspaceCurrent,
  });

  expect(await attachments.resolve('report.txt', { sourceType: 'attachment' })).toBeUndefined();
  expect(() => attachments.assertDestination()).not.toThrow();
  expect(await fs.readdir(directory)).toEqual(['source']);
});

test('reuses a staged workspace snapshot when another alias resolves after a normal file save', async () => {
  const filename = 'report.txt';
  const original = path.join(workspace, filename);
  await fs.writeFile(original, 'First version');
  const attachments = await createSessionExportAttachments({
    destination: path.join(directory, 'chat.html'),
    cwd: workspace,
    signal: new AbortController().signal,
    assertCurrent: () => {},
  });

  const first = await attachments.resolve(filename, { sourceType: 'attachment' });
  await fs.writeFile(original, 'A newer version saved midway');
  const alias = await attachments.resolve(pathToFileURL(original).href, { sourceType: 'markdown' });

  expect(first?.identity).toBeTruthy();
  expect(alias).toEqual(first);
  const saved = path.join(directory, decodeURIComponent(first!.href));
  expect(await fs.readFile(saved, 'utf8')).toBe('First version');
  expect(await fs.readdir(path.dirname(saved))).toEqual([filename]);
  expect(() => attachments.assertDestination()).not.toThrow();
});

test('deduplicates storage without merging independently admitted attachment identities', async () => {
  const filename = 'preview.png';
  const mimeType = 'image/png';
  const bytes = Buffer.from('image bytes');
  const media = { bytes, filename, mimeType };
  const attachments = await createSessionExportAttachments({
    destination: path.join(directory, 'chat.html'),
    cwd: workspace,
    signal: new AbortController().signal,
    assertCurrent: () => {},
    readAttachment: async () => media,
    readToolImage: async () => media,
  });
  const route = (suffix: number) => `/api/chat/media/outgoing/cowork/123e4567-e89b-42d3-a456-42661417400${suffix}/full`;
  const artifactId = 'artifact_transcript_image_fixture';

  const managed = await attachments.resolve(route(0), { sourceType: 'attachment' });
  const sameManaged = await attachments.resolve(route(0), { sourceType: 'markdown' });
  const second = await attachments.resolve(route(1), { sourceType: 'attachment' });
  const inbound = await attachments.resolve('media://inbound/preview.png', { sourceType: 'inbound' });
  const inline = await attachments.resolve(`data:${mimeType};base64,${bytes.toString('base64')}`, {
    sourceType: 'attachment', filename,
  });
  const image = await attachments.resolve(artifactId, { sourceType: 'tool-image', messageSeq: 42, mimeType });
  const repeatedImage = await attachments.resolve(artifactId, { sourceType: 'tool-image', messageSeq: 42 });
  const otherImage = await attachments.resolve(artifactId, { sourceType: 'tool-image', messageSeq: 43, mimeType });
  await fs.writeFile(path.join(workspace, filename), bytes);
  const workspaceAttachment = await attachments.resolve(filename, { sourceType: 'attachment' });

  const distinct = [managed, second, inbound, inline, image, otherImage, workspaceAttachment];
  expect(distinct.every(link => link?.identity)).toBe(true);
  expect(new Set(distinct.map(link => link?.identity)).size).toBe(distinct.length);
  expect(new Set(distinct.map(link => link?.href))).toEqual(new Set([managed?.href]));
  expect(sameManaged?.identity).toBe(managed?.identity);
  expect(repeatedImage?.identity).toBe(image?.identity);
  const saved = path.join(directory, decodeURIComponent(managed!.href));
  expect(await fs.readdir(path.dirname(saved))).toEqual([filename]);
  expect(await fs.readFile(saved)).toEqual(bytes);
});

test.each(['directory', 'file'] as const)('refuses to publish a replaced attachment %s and preserves its replacement', async what => {
  const attachments = await createSessionExportAttachments({
    destination: path.join(directory, 'chat.html'),
    signal: new AbortController().signal,
    assertCurrent: () => {},
  });
  const saved = await attachments.resolve('data:text/plain;base64,b2xk', { sourceType: 'attachment', filename: 'saved.txt' });
  const copy = path.join(directory, decodeURIComponent(saved!.href));
  const changed = what === 'directory' ? path.dirname(copy) : copy;
  const moved = path.join(directory, 'moved');
  await fs.rename(changed, moved);
  if (what === 'directory') await fs.mkdir(changed);
  await fs.writeFile(copy, 'Preserve the replacement');

  expect(() => attachments.assertDestination()).toThrow(/Session export attachment.*changed/u);
  await attachments.discard();

  expect(await fs.readFile(copy, 'utf8')).toBe('Preserve the replacement');
  expect(await fs.readFile(what === 'directory' ? path.join(moved, 'saved.txt') : moved, 'utf8')).toBe('old');
});

test('cleans only staged files and leaves unrelated directory contents alone', async () => {
  const attachments = await createSessionExportAttachments({
    destination: path.join(directory, 'chat.html'),
    signal: new AbortController().signal,
    assertCurrent: () => {},
  });
  const saved = await attachments.resolve('data:text/plain;base64,b2xk', { sourceType: 'attachment', filename: 'saved.txt' });
  const copy = path.join(directory, decodeURIComponent(saved!.href));
  const unrelated = path.join(path.dirname(copy), 'other.txt');
  await fs.writeFile(unrelated, 'An unrelated file');

  expect(() => attachments.assertDestination()).not.toThrow();
  await attachments.discard();

  await expect(fs.access(copy)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(unrelated, 'utf8')).toBe('An unrelated file');
});

test('preserves workspace attachment writes on a destination without hard-link support', async () => {
  await fs.writeFile(path.join(workspace, 'report.txt'), 'Workspace content');
  vi.spyOn(fs, 'link').mockRejectedValueOnce(Object.assign(new Error('Hard links unavailable'), { code: 'ENOTSUP' }));
  const attachments = await createSessionExportAttachments({
    destination: path.join(directory, 'chat.html'), cwd: workspace,
    signal: new AbortController().signal, assertCurrent: () => {},
  });

  const saved = await attachments.resolve('report.txt', { sourceType: 'attachment' });

  const copy = path.join(directory, decodeURIComponent(saved!.href));
  expect(await fs.readFile(copy, 'utf8')).toBe('Workspace content');
  expect(() => attachments.assertDestination()).not.toThrow();
  await attachments.discard();
  expect(await fs.readdir(directory)).toEqual(['source']);
});
