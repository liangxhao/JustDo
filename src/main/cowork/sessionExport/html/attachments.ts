import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { readTranscriptImageArtifactId, type TranscriptImageArtifact } from '../../../../shared/openclaw/artifacts';
import { unwrapAssistantDeliverableSource } from '../../../../shared/openclaw/assistantDeliverables';
import { parseManagedOutgoingMediaSource } from '../../../../shared/openclaw/assistantMedia';
import { isWorkspaceFileName } from '../../../../shared/preview/workspaceFiles';
import { SessionExportHistoryError } from '../history';
import {
  entryIdentity,
  type ExportOutputFileSnapshot,
  fileSnapshot,
  matchesFile,
  readOutputFileSnapshot,
} from '../outputIdentity';
import { createSessionExportWorkspaceFiles } from './workspaceAttachments';

type AttachmentReference = {
  filename?: string;
  mimeType?: string;
} & (
  | { sourceType: 'attachment' | 'markdown' | 'inbound' }
  | { sourceType: 'tool-image'; messageSeq?: number }
);

type StoredAttachmentLink = { href: string; filename: string; mimeType?: string };
export type AttachmentLink = StoredAttachmentLink & { identity?: string; workspaceCopyIdentity?: string };
type AttachmentBytes = { bytes: Buffer; filename?: string; mimeType?: string };
type CheckedAttachment = { link: StoredAttachmentLink; workspace: boolean };

export type SessionExportAttachmentResolver = (
  source: string,
  options: AttachmentReference,
) => Promise<AttachmentLink | undefined>;

export type SessionExportManagedMediaReader = (source: string) => Promise<AttachmentBytes | undefined>;
export type SessionExportToolImageReader = (image: TranscriptImageArtifact) => Promise<AttachmentBytes | undefined>;

const inboundSource = /^media:\/\/inbound\/[^/?#\\\x00-\x20\x7f]+$/u;

function decodeAttachment(source: string): AttachmentBytes | undefined {
  const header = /^data:([a-z\d.+-]+\/[a-z\d.+-]+);base64,/iu.exec(source);
  if (!header) return;
  const encoded = source.slice(header[0].length);
  if (encoded.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(encoded)) return;
  return { bytes: Buffer.from(encoded, 'base64'), mimeType: header[1].toLowerCase() };
}

function cleanName(value: string): string {
  return value.replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}\p{Surrogate}]/gu, '_')
    .trim().slice(0, 120).replace(/[. \p{Surrogate}]+$/gu, '');
}

function attachmentName(filename: string | undefined, mimeType: string | undefined): string {
  const name = cleanName(filename?.split(/[\\/]/u).at(-1) ?? '');
  const subtype = mimeType?.split('/', 2)[1];
  const extensions: Readonly<Record<string, string>> = { jpeg: 'jpg', mpeg: 'mp3', plain: 'txt', quicktime: 'mov' };
  const extension = path.extname(name) || '.' + (subtype && /^[a-z0-9]{1,10}$/u.test(subtype)
    ? extensions[subtype] ?? subtype : 'bin');
  const candidate = path.extname(name) ? name : name + extension;
  return name && isWorkspaceFileName(candidate) ? candidate : `attachment${extension}`;
}

function isAtOrWithin(directory: string, file: string): boolean {
  const relative = path.relative(directory, file);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

function directoryIdentity(directory: string): string | undefined {
  const stats = lstatSync(directory, { bigint: true, throwIfNoEntry: false });
  return stats?.isDirectory() ? entryIdentity(stats) : undefined;
}

/** Each HTML save owns a new sidecar. The HTML rename is the publication point. */
export async function createSessionExportAttachments(options: {
  destination: string;
  cwd?: string;
  assertCurrent: () => void;
  isWorkspaceCurrent?: () => boolean;
  signal: AbortSignal;
  readAttachment?: SessionExportManagedMediaReader;
  readToolImage?: SessionExportToolImageReader;
}) {
  const { cwd, assertCurrent, isWorkspaceCurrent = () => true, signal, readAttachment, readToolImage } = options;
  const pickedDirectory = path.dirname(options.destination);
  const parent = await fs.realpath(pickedDirectory);
  const parentIdentity = directoryIdentity(parent);
  if (!parentIdentity) throw new Error('Session export destination is unavailable');
  const destination = path.join(parent, path.basename(options.destination));
  const workspace = createSessionExportWorkspaceFiles(cwd);
  const resolvedFiles = new Map<string, AttachmentLink>();
  const workspaceSnapshots = new Map<string, AttachmentLink>();
  const workspaceIdentitiesByHref = new Map<string, string>();
  const resolvedReferences = new Map<string, AttachmentLink | undefined>();
  const copiedContents = new Map<string, CheckedAttachment>();
  const deliveryNames = new Set<string>();
  const outputDirectories = new Map<string, string>();
  const outputFiles = new Map<string, ExportOutputFileSnapshot>();
  let sidecar: { path: string; identity: string } | undefined;
  let copiedWorkspaceAssets = false;

  function assertOutputDirectory() {
    if (path.relative(parent, realpathSync(pickedDirectory)) || directoryIdentity(parent) !== parentIdentity ||
        (sidecar && directoryIdentity(sidecar.path) !== sidecar.identity)) {
      throw new Error('Session export destination changed');
    }
  }

  async function getDirectory(): Promise<string> {
    assertOutputDirectory();
    if (!sidecar) {
      const stem = cleanName(path.parse(destination).name).slice(0, 72).replace(/\p{Surrogate}$/u, '') || 'conversation';
      const directory = await fs.mkdtemp(path.join(parent, `${stem}_files-`));
      const identity = directoryIdentity(directory);
      if (!identity) throw new Error('Session export sidecar is unavailable');
      sidecar = { path: directory, identity };
    }
    return sidecar.path;
  }

  async function prepareAssetDirectory(root: string, parts: readonly string[]): Promise<string> {
    let directory = root;
    for (const part of parts) {
      directory = path.join(directory, part);
      const stored = outputDirectories.get(directory);
      if (!stored) await fs.mkdir(directory);
      const identity = directoryIdentity(directory);
      if (!identity || (stored ? stored !== identity : path.relative(directory, realpathSync(directory)))) {
        throw new Error('Session export attachment directory changed');
      }
      if (!stored) outputDirectories.set(directory, identity);
    }
    return directory;
  }

  async function writeOutputFile(output: string, write: (file: FileHandle) => Promise<void>): Promise<ExportOutputFileSnapshot> {
    const file = await fs.open(output, 'wx', 0o600);
    let snapshot: ExportOutputFileSnapshot;
    try {
      snapshot = { identity: entryIdentity(await file.stat({ bigint: true })) };
      outputFiles.set(output, snapshot);
      await write(file);
    } finally {
      await file.close();
    }
    const written = readOutputFileSnapshot(output);
    if (!written || !matchesFile(written, snapshot)) throw new Error('Session export attachment changed');
    outputFiles.set(output, written);
    return written;
  }

  async function removeStagedFile(staged: string, expected: ExportOutputFileSnapshot): Promise<void> {
    if (!matchesFile(readOutputFileSnapshot(staged), expected)) throw new Error('Session export attachment changed');
    await fs.unlink(staged);
    outputFiles.delete(staged);
  }

  async function placeWorkspaceFile(staged: string, output: string, expected: ExportOutputFileSnapshot): Promise<void> {
    if (!matchesFile(readOutputFileSnapshot(staged), expected)) throw new Error('Session export attachment changed');
    try {
      await fs.link(staged, output);
    } catch {
      // Some supported destination file systems cannot create hard links.
      const input = await fs.open(staged, 'r');
      try {
        if (!matchesFile(fileSnapshot(await input.stat({ bigint: true })), expected))
          throw new Error('Session export attachment changed');
        await writeOutputFile(output, file => pipeline(input.createReadStream({ autoClose: false }), file.createWriteStream(), { signal }));
      } finally {
        await input.close();
      }
      return;
    }
    outputFiles.set(output, expected);
  }

  function hasOwnedAncestors(entry: string): boolean {
    if (!sidecar || directoryIdentity(parent) !== parentIdentity || directoryIdentity(sidecar.path) !== sidecar.identity)
      return false;
    const ancestors: Array<[string, string]> = [];
    for (let directory = path.dirname(entry); directory !== sidecar.path; directory = path.dirname(directory)) {
      const expected = outputDirectories.get(directory);
      if (!expected) return false;
      ancestors.push([directory, expected]);
    }
    return ancestors.reverse().every(([directory, expected]) => directoryIdentity(directory) === expected);
  }

  const makeLink = (root: string, parts: string[], mimeType?: string): StoredAttachmentLink => ({
    href: [path.basename(root), ...parts].map(segment => encodeURIComponent(segment)).join('/'),
    filename: parts[parts.length - 1],
    mimeType,
  });

  async function saveBytes(
    data: AttachmentBytes,
    reference: AttachmentReference,
    sourceIdentity?: string,
  ): Promise<AttachmentLink> {
    const mimeType = data.mimeType ?? reference.mimeType;
    const name = attachmentName(data.filename ?? reference.filename, mimeType);
    const digest = createHash('sha256').update(data.bytes).digest('hex');
    const key = `${name.toLowerCase()}\0${digest}`;
    const identity = sourceIdentity ?? JSON.stringify(['inline', mimeType, digest]);
    const existing = copiedContents.get(key);
    if (existing) return { ...existing.link, mimeType: mimeType ?? existing.link.mimeType, identity };

    const root = await getDirectory();
    const parts = ['attachments', name];
    const extension = path.extname(name);
    const stem = name.slice(0, -extension.length);
    for (let suffix = 2; deliveryNames.has(parts[1].toLowerCase()); suffix++) {
      parts[1] = `${stem} (${suffix})${extension}`;
    }
    const output = await prepareAssetDirectory(root, ['attachments']);
    await writeOutputFile(path.join(output, parts[1]), file => file.writeFile(data.bytes, { signal }));
    deliveryNames.add(parts[1].toLowerCase());
    const link = makeLink(root, parts, mimeType);
    copiedContents.set(key, { link, workspace: false });
    return { ...link, identity };
  }

  async function copyWorkspaceFile(source: string, reference: AttachmentReference): Promise<AttachmentLink | undefined> {
    if (reference.sourceType !== 'attachment' && reference.sourceType !== 'markdown') return;
    if (!isWorkspaceCurrent()) return;
    const opened = await workspace.open(source, reference.sourceType);
    if (!opened) return;
    try {
      if (sidecar && isAtOrWithin(sidecar.path, opened.path)) return;
      // Alias resolution still validates the current source. Once admitted, use
      // the already staged copy of that path even if the file was saved again.
      const existing = workspaceSnapshots.get(opened.path) ?? resolvedFiles.get(opened.identity);
      if (existing) {
        workspaceSnapshots.set(opened.path, existing);
        return existing;
      }

      const parts = ['workspace', ...opened.relativePath.split('/')];
      const root = await getDirectory();
      const staged = path.join(root, `.attachment-${randomUUID()}.tmp`);
      const hash = createHash('sha256');
      const stagedFile = await writeOutputFile(staged, file => pipeline(
        opened.file.createReadStream({ autoClose: false }),
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            hash.update(chunk);
            yield chunk;
          }
        },
        file.createWriteStream(),
        { signal },
      ));
      const sourceCurrent = await opened.assertCurrent();
      signal.throwIfAborted();
      assertOutputDirectory();
      if (!sourceCurrent || !isWorkspaceCurrent()) {
        await removeStagedFile(staged, stagedFile);
        if (!copiedContents.size) {
          // The rejected file was the only entry. Keep the export a single
          // document until another attachment actually needs a sidecar.
          assertOutputDirectory();
          await fs.rmdir(root).catch(() => {});
          sidecar = undefined;
        }
        return;
      }

      const key = `${parts[parts.length - 1].toLowerCase()}\0${hash.digest('hex')}`;
      const alternative = copiedContents.get(key);
      let link: StoredAttachmentLink;
      if (alternative && !alternative.workspace) {
        await removeStagedFile(staged, stagedFile);
        link = { ...alternative.link, mimeType: reference.mimeType ?? alternative.link.mimeType };
      } else {
        const outputDirectory = await prepareAssetDirectory(root, parts.slice(0, -1));
        const output = path.join(outputDirectory, parts[parts.length - 1]);
        await placeWorkspaceFile(staged, output, stagedFile);
        await removeStagedFile(staged, stagedFile);
        copiedWorkspaceAssets = true;
        link = makeLink(root, parts, reference.mimeType);
      }
      const identity = JSON.stringify(['workspace', opened.identity]);
      if (!alternative?.workspace) copiedContents.set(key, { link, workspace: true });
      const resolved = { ...link, identity };
      workspaceIdentitiesByHref.set(link.href, identity);
      resolvedFiles.set(opened.identity, resolved);
      workspaceSnapshots.set(opened.path, resolved);
      return resolved;
    } finally {
      await opened.file.close();
    }
  }

  function withWorkspaceCopy(link: AttachmentLink | undefined): AttachmentLink | undefined {
    const workspaceCopyIdentity = link && workspaceIdentitiesByHref.get(link.href);
    return link && workspaceCopyIdentity && workspaceCopyIdentity !== link.identity
      ? { ...link, workspaceCopyIdentity } : link;
  }

  const resolve: SessionExportAttachmentResolver = async (input, reference) => {
    assertCurrent();
    signal.throwIfAborted();
    const source = unwrapAssistantDeliverableSource(input);
    const toolImage = reference.sourceType === 'tool-image';
    if (!toolImage && reference.sourceType !== 'inbound' && /^data:/iu.test(source)) {
      const data = decodeAttachment(source);
      return data && saveBytes(data, reference);
    }

    const key = toolImage
      ? JSON.stringify([reference.sourceType, source, reference.messageSeq, reference.mimeType])
      : `${reference.sourceType}\0${source}`;
    if (resolvedReferences.has(key)) return withWorkspaceCopy(resolvedReferences.get(key));
    const managed = parseManagedOutgoingMediaSource(source);
    const inbound = reference.sourceType === 'inbound' && inboundSource.test(source);
    let link: AttachmentLink | undefined;
    if (toolImage || managed || inbound) {
      const id = toolImage ? readTranscriptImageArtifactId(source) : undefined;
      const data = toolImage
        ? id && await readToolImage?.({ id, messageSeq: reference.messageSeq, mimeType: reference.mimeType })
        : await readAttachment?.(source);
      assertCurrent();
      if (data) {
        const identity = toolImage
          ? JSON.stringify(['tool-image', source, reference.messageSeq])
          : JSON.stringify([inbound ? 'inbound' : 'managed', source]);
        link = await saveBytes(data, reference, identity);
      }
    } else {
      link = await copyWorkspaceFile(source, reference);
    }
    assertCurrent();
    resolvedReferences.set(key, link);
    return withWorkspaceCopy(link);
  };

  return {
    destination,
    assertDestination() {
      assertOutputDirectory();
      for (const [directory, expected] of outputDirectories) {
        if (directoryIdentity(directory) !== expected) throw new Error('Session export attachment directory changed');
      }
      for (const [file, expected] of outputFiles) {
        if (!matchesFile(readOutputFileSnapshot(file), expected)) throw new Error('Session export attachment changed');
      }
      if (copiedWorkspaceAssets && !isWorkspaceCurrent())
        throw new SessionExportHistoryError('history_changed');
    },
    resolve,
    async discard() {
      if (!sidecar || directoryIdentity(parent) !== parentIdentity || directoryIdentity(sidecar.path) !== sidecar.identity)
        return;
      for (const [file, expected] of outputFiles) {
        try {
          if (hasOwnedAncestors(file) && matchesFile(readOutputFileSnapshot(file), expected)) await fs.unlink(file);
        } catch { /* Continue cleaning other owned output. */ }
      }
      for (const [directory, expected] of [...outputDirectories].reverse()) {
        try {
          if (hasOwnedAncestors(directory) && directoryIdentity(directory) === expected) await fs.rmdir(directory);
        } catch { /* An occupied or inaccessible directory is left alone. */ }
      }
      if (directoryIdentity(parent) === parentIdentity && directoryIdentity(sidecar.path) === sidecar.identity) {
        await fs.rmdir(sidecar.path).catch(() => {});
      }
    },
  };
}
