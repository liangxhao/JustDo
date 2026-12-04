import { isUtf8 } from 'node:buffer';

import crypto from 'crypto';
import { dialog, ipcMain, type IpcMainInvokeEvent, Menu, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

import {
  type FilePreviewEditAuthorizationRequest,
  type FilePreviewEditAuthorizationResult,
  FilePreviewIpc,
  type FilePreviewReadResult,
  type FilePreviewWriteRequest,
  type FilePreviewWriteResult,
  getBrowserFilePreviewKind,
  getPreviewableFileExtension,
  MAX_PREVIEW_FILE_BYTES,
  UNSUPPORTED_ENCODING_PREVIEW_KIND,
  type WorkspaceDirectoryListResult,
} from '../../../shared/preview/filePreview';
import {
  isWorkspaceFileClipboardWriteRequest,
  isWorkspaceFileMutationRequest,
  isWorkspaceFileMutationTarget,
  isWorkspaceFilePasteRequest,
  isWorkspaceFilePasteTarget,
  WorkspaceFilesIpc,
  WorkspaceFileTransferError,
} from '../../../shared/preview/workspaceFiles';
import {
  isLocalHtmlPreviewUrl,
  resolveLocalHtmlPreviewFilePath,
} from '../../browser/preview/localHtmlPreviewServer';
import { normalizeWindowsDrivePath } from '../../core/filesystem/windowsDrivePath';
import { showWindowsOpenWithDialog } from '../../core/filesystem/windowsOpenWith';
import { t } from '../../core/i18n';
import { getWorkspaceDialogOwner } from '../../core/window/workspaceWindowManager';
import { prepareMessageFileLink } from './messageFileLink';
import { WorkspaceFileOperations } from './workspaceFiles';

const AttachmentMenuAction = {
  OPEN: 'open',
  OPEN_WITH_SYSTEM: 'open-with-system',
  SHOW_IN_FOLDER: 'show-in-folder',
} as const;

const DOWNLOADABLE_IMAGE_PROTOCOLS = new Set([
  'blob:',
  'data:',
  'file:',
  'http:',
  'https:',
  'localfile:',
]);

export const isDownloadableImageUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    if (url.protocol === 'data:') return /^data:image\/[a-z0-9.+-]+[;,]/i.test(value);
    return DOWNLOADABLE_IMAGE_PROTOCOLS.has(url.protocol);
  } catch {
    return false;
  }
};

const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const normalizeWindowsShellPath = (inputPath: string): string => {
  if (process.platform !== 'win32') return inputPath;

  const trimmed = inputPath.trim();
  if (!trimmed) return inputPath;

  let normalized = trimmed;
  if (/^file:\/\//i.test(normalized)) {
    normalized = safeDecodeURIComponent(normalized.replace(/^file:\/\//i, ''));
  }

  return normalizeWindowsDrivePath(normalized);
};

export const resolveShellOpenPath = (filePath: string, workingDirectory?: string): string => {
  const normalizedPath = normalizeWindowsShellPath(filePath);
  if (path.isAbsolute(normalizedPath) || !workingDirectory?.trim()) {
    return normalizedPath;
  }

  const resolvedPath = path.resolve(
    normalizeWindowsShellPath(workingDirectory.trim()),
    normalizedPath,
  );
  return fs.existsSync(resolvedPath) ? resolvedPath : normalizedPath;
};

export const createPreviewFileVersion = (content: Buffer | string): string =>
  crypto.createHash('sha256').update(content).digest('hex');

const PREVIEW_EDIT_GRANT_TTL_MS = 30 * 60 * 1000;
const MAX_PREVIEW_EDIT_GRANTS = 128;
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

const hasUtf8Bom = (content: Buffer): boolean =>
  content.subarray(0, UTF8_BOM.length).equals(UTF8_BOM);

interface PreviewFileIdentity {
  dev: number;
  ino: number;
}

interface PreviewEditGrant {
  authorized: boolean;
  expiresAt: number;
  filePath: string;
  identity: PreviewFileIdentity;
  ownerId?: number;
  version: string;
  wasAuthorized: boolean;
}

interface InspectedPreviewFile {
  content: Buffer;
  identity: PreviewFileIdentity;
  mode: number;
  version: string;
}

type PreviewConflictDecision = 'cancel' | 'overwrite' | 'reload';

interface WritePreviewFileOptions {
  ownerId?: number;
  resolveConflict?: (filePath: string) => Promise<PreviewConflictDecision>;
}

interface AuthorizePreviewFileEditOptions {
  ownerId: number;
}

const previewEditGrants = new Map<string, PreviewEditGrant>();
const MAX_WORKSPACE_DIRECTORY_ENTRIES = 2_000;
const MAX_WORKSPACE_DIRECTORY_SCAN_ENTRIES = 10_000;

const isFileIdentityEqual = (left: PreviewFileIdentity, right: PreviewFileIdentity): boolean =>
  left.dev === right.dev && left.ino === right.ino;

const toFileIdentity = (stats: fs.Stats): PreviewFileIdentity => ({
  dev: stats.dev,
  ino: stats.ino,
});

const isMissingFileError = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

export const openPathWithSystemChooser = async (
  filePath: string,
  ownerHandle?: Buffer,
): Promise<{ success: boolean; error?: string; notFound?: boolean; unavailable?: boolean }> => {
  try {
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) {
      return { success: false, error: t('filePreviewOpenWithFailed') };
    }
    const normalizedPath = resolveShellOpenPath(filePath);
    if (!fs.existsSync(normalizedPath)) return { success: false, notFound: true };
    if (process.platform !== 'win32') return { success: false, unavailable: true };
    await showWindowsOpenWithDialog(normalizedPath, ownerHandle);
    return { success: true };
  } catch (error) {
    console.warn(
      `[FilePreview] System app chooser failed ${JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' })}`,
    );
    return { success: false, error: t('filePreviewOpenWithFailed') };
  }
};

const isPathWithinRoot = (rootPath: string, candidatePath: string): boolean => {
  const relativePath = path.relative(rootPath, candidatePath);
  return (
    relativePath === '' ||
    (relativePath !== '..' &&
      !relativePath.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativePath))
  );
};

export const listWorkspaceDirectory = async (
  rootPath: string,
  relativeDirectory = '',
): Promise<WorkspaceDirectoryListResult> => {
  try {
    if (typeof rootPath !== 'string' || !rootPath.trim()) {
      return { success: false, error: 'Workspace root is required' };
    }
    if (typeof relativeDirectory !== 'string') {
      return { success: false, error: 'Invalid workspace directory' };
    }

    const requestedRoot = path.resolve(normalizeWindowsShellPath(rootPath.trim()));
    const canonicalRoot = await fs.promises.realpath(requestedRoot);
    const rootStats = await fs.promises.stat(canonicalRoot);
    if (!rootStats.isDirectory()) {
      return { success: false, error: 'Workspace root must be a directory' };
    }
    const requestedDirectory = path.resolve(canonicalRoot, relativeDirectory);
    if (!isPathWithinRoot(canonicalRoot, requestedDirectory)) {
      return { success: false, error: 'Workspace directory is outside the workspace root' };
    }

    const directoryStats = await fs.promises.lstat(requestedDirectory);
    if (directoryStats.isSymbolicLink() || !directoryStats.isDirectory()) {
      return { success: false, error: 'Workspace path must be a directory' };
    }
    const canonicalDirectory = await fs.promises.realpath(requestedDirectory);
    if (!isPathWithinRoot(canonicalRoot, canonicalDirectory)) {
      return { success: false, error: 'Workspace directory is outside the workspace root' };
    }

    const visibleDirectoryEntries: fs.Dirent[] = [];
    const directoryHandle = await fs.promises.opendir(canonicalDirectory);
    let scannedEntries = 0;
    let scanTruncated = false;
    for await (const entry of directoryHandle) {
      scannedEntries += 1;
      if (scannedEntries > MAX_WORKSPACE_DIRECTORY_SCAN_ENTRIES) {
        scanTruncated = true;
        break;
      }
      if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) continue;
      visibleDirectoryEntries.push(entry);
      if (visibleDirectoryEntries.length > MAX_WORKSPACE_DIRECTORY_ENTRIES) {
        scanTruncated = true;
        break;
      }
    }

    const currentCanonicalDirectory = await fs.promises.realpath(requestedDirectory);
    const currentDirectoryStats = await fs.promises.stat(currentCanonicalDirectory);
    if (
      currentCanonicalDirectory !== canonicalDirectory ||
      !isFileIdentityEqual(toFileIdentity(directoryStats), toFileIdentity(currentDirectoryStats))
    ) {
      return { success: false, error: 'Workspace directory changed while reading' };
    }

    const truncated = scanTruncated;
    const entries = visibleDirectoryEntries
      .sort((left, right) => {
        if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1;
        return left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
      })
      .slice(0, MAX_WORKSPACE_DIRECTORY_ENTRIES)
      .map(entry => {
        const filePath = path.join(canonicalDirectory, entry.name);
        return {
          filePath,
          kind: entry.isDirectory() ? ('directory' as const) : ('file' as const),
          name: entry.name,
          relativePath: path.relative(canonicalRoot, filePath),
        };
      });

    return {
      success: true,
      entries,
      truncated,
    };
  } catch (error) {
    if (isMissingFileError(error)) return { success: false, notFound: true };
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
};

const pruneExpiredPreviewEditGrants = (): void => {
  const now = Date.now();
  for (const [token, grant] of previewEditGrants) {
    if (grant.expiresAt > now) continue;
    if (grant.wasAuthorized) {
      grant.authorized = false;
      grant.expiresAt = now + PREVIEW_EDIT_GRANT_TTL_MS;
    } else {
      previewEditGrants.delete(token);
    }
  }
};

const inspectPreviewFile = async (filePath: string): Promise<InspectedPreviewFile> => {
  const pathStats = await fs.promises.lstat(filePath);
  if (pathStats.isSymbolicLink() || !pathStats.isFile()) {
    throw new Error('Preview file must be a regular file');
  }
  if (pathStats.size > MAX_PREVIEW_FILE_BYTES) {
    const error = new Error('Preview file is too large');
    Object.assign(error, { code: 'EFBIG' });
    throw error;
  }

  const handle = await fs.promises.open(filePath, 'r');
  try {
    const before = await handle.stat();
    if (
      !before.isFile() ||
      !isFileIdentityEqual(toFileIdentity(pathStats), toFileIdentity(before))
    ) {
      throw new Error('Preview file changed while opening');
    }
    if (before.size > MAX_PREVIEW_FILE_BYTES) {
      const error = new Error('Preview file is too large');
      Object.assign(error, { code: 'EFBIG' });
      throw error;
    }
    const content = await handle.readFile();
    const after = await handle.stat();
    if (
      !isFileIdentityEqual(toFileIdentity(before), toFileIdentity(after)) ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs
    ) {
      throw new Error('Preview file changed while reading');
    }
    if (content.byteLength > MAX_PREVIEW_FILE_BYTES || after.size > MAX_PREVIEW_FILE_BYTES) {
      const error = new Error('Preview file is too large');
      Object.assign(error, { code: 'EFBIG' });
      throw error;
    }
    return {
      content,
      identity: toFileIdentity(after),
      mode: after.mode,
      version: createPreviewFileVersion(content),
    };
  } finally {
    await handle.close();
  }
};

const replacePreviewFileAtomically = async (
  filePath: string,
  content: Buffer,
  expected: InspectedPreviewFile,
): Promise<{ conflict: boolean; identity?: PreviewFileIdentity; version?: string }> => {
  const directory = path.dirname(filePath);
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`,
  );
  let temporaryCreated = false;

  try {
    const temporaryHandle = await fs.promises.open(temporaryPath, 'wx', expected.mode & 0o777);
    temporaryCreated = true;
    try {
      await temporaryHandle.writeFile(content);
      await temporaryHandle.sync();
    } finally {
      await temporaryHandle.close();
    }

    const latest = await inspectPreviewFile(filePath);
    if (
      !isFileIdentityEqual(latest.identity, expected.identity) ||
      latest.version !== expected.version
    ) {
      return { conflict: true };
    }

    await fs.promises.rename(temporaryPath, filePath);
    temporaryCreated = false;
    const replaced = await inspectPreviewFile(filePath);
    return { conflict: false, identity: replaced.identity, version: replaced.version };
  } finally {
    if (temporaryCreated) {
      await fs.promises.unlink(temporaryPath).catch((): undefined => undefined);
    }
  }
};

export const readPreviewFile = async (
  filePath: string,
  workingDirectory?: string,
  ownerId?: number,
): Promise<FilePreviewReadResult> => {
  try {
    const sourceUrl = /^file:/iu.test(filePath) ? new URL(filePath) : null;
    const normalizedPath = resolveShellOpenPath(
      sourceUrl ? fileURLToPath(sourceUrl) : filePath,
      workingDirectory,
    );
    if (
      !getPreviewableFileExtension(normalizedPath) &&
      !getBrowserFilePreviewKind(normalizedPath)
    ) {
      return { success: false, unsupportedType: true };
    }
    const requestedStats = await fs.promises.lstat(normalizedPath);
    if (requestedStats.isSymbolicLink() || !requestedStats.isFile()) {
      return { success: false, error: 'Preview file must be a regular file' };
    }
    const canonicalPath = await fs.promises.realpath(normalizedPath);
    const browserKind = getBrowserFilePreviewKind(canonicalPath);
    if (!getPreviewableFileExtension(canonicalPath) && !browserKind) {
      return { success: false, unsupportedType: true };
    }
    if (browserKind) {
      // Chromium reads the binary document itself; no text decoding or edit grant.
      const url = pathToFileURL(canonicalPath);
      if (sourceUrl) {
        url.search = sourceUrl.search;
        url.hash = sourceUrl.hash;
      }
      return { success: true, kind: browserKind, filePath: canonicalPath, url: url.href };
    }
    const inspected = await inspectPreviewFile(canonicalPath);
    if (!isFileIdentityEqual(toFileIdentity(requestedStats), inspected.identity)) {
      return { success: false, error: 'Preview file changed while opening' };
    }
    if (!isUtf8(inspected.content)) {
      return { success: true, kind: UNSUPPORTED_ENCODING_PREVIEW_KIND, filePath: canonicalPath };
    }
    pruneExpiredPreviewEditGrants();
    if (previewEditGrants.size >= MAX_PREVIEW_EDIT_GRANTS) {
      const disposableGrant = [...previewEditGrants].find(([, grant]) => !grant.wasAuthorized);
      if (disposableGrant) previewEditGrants.delete(disposableGrant[0]);
    }
    if (previewEditGrants.size >= MAX_PREVIEW_EDIT_GRANTS) {
      return { success: false, error: 'Too many active preview edit grants' };
    }
    const editToken = crypto.randomUUID();
    previewEditGrants.set(editToken, {
      authorized: ownerId === undefined,
      expiresAt: Date.now() + PREVIEW_EDIT_GRANT_TTL_MS,
      filePath: canonicalPath,
      identity: inspected.identity,
      ownerId,
      version: inspected.version,
      wasAuthorized: ownerId === undefined,
    });
    return {
      success: true,
      content: inspected.content.toString('utf8', hasUtf8Bom(inspected.content) ? UTF8_BOM.length : 0),
      editToken,
      filePath: canonicalPath,
      version: inspected.version,
    };
  } catch (error) {
    if (isMissingFileError(error)) return { success: false, notFound: true };
    if (error instanceof Error && 'code' in error && error.code === 'EFBIG') {
      return { success: false, tooLarge: true, error: error.message };
    }
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
};

export const authorizePreviewFileEdit = async (
  request: FilePreviewEditAuthorizationRequest,
  options: AuthorizePreviewFileEditOptions,
): Promise<FilePreviewEditAuthorizationResult> => {
  try {
    if (
      !request ||
      typeof request.editToken !== 'string' ||
      typeof request.expectedVersion !== 'string'
    ) {
      return { success: false, error: 'Invalid preview edit authorization request' };
    }

    pruneExpiredPreviewEditGrants();
    const grant = previewEditGrants.get(request.editToken);
    if (!grant || grant.expiresAt <= Date.now()) {
      previewEditGrants.delete(request.editToken);
      return {
        success: false,
        error: 'Preview edit grant is invalid or expired',
        reload: true,
      };
    }
    if (grant.ownerId !== options.ownerId) {
      return { success: false, error: 'Preview edit grant belongs to another renderer' };
    }
    if (request.expectedVersion !== grant.version) {
      return { success: false, conflict: true, reload: true };
    }

    const current = await inspectPreviewFile(grant.filePath);
    if (!isUtf8(current.content)) return { success: false, unsupportedEncoding: true };
    if (
      !isFileIdentityEqual(current.identity, grant.identity) ||
      current.version !== grant.version
    ) {
      return { success: false, conflict: true, reload: true };
    }
    grant.authorized = true;
    grant.expiresAt = Date.now() + PREVIEW_EDIT_GRANT_TTL_MS;
    grant.wasAuthorized = true;
    return { success: true };
  } catch (error) {
    if (isMissingFileError(error)) return { success: false, notFound: true };
    if (error instanceof Error && 'code' in error && error.code === 'EFBIG') {
      return { success: false, tooLarge: true, error: error.message };
    }
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
};

export const revokePreviewFileEdit = (editToken: string, ownerId: number): void => {
  if (typeof editToken !== 'string') return;
  const grant = previewEditGrants.get(editToken);
  if (grant?.ownerId === ownerId) previewEditGrants.delete(editToken);
};

export const writePreviewFile = async (
  request: FilePreviewWriteRequest,
  options: WritePreviewFileOptions = {},
): Promise<FilePreviewWriteResult> => {
  try {
    if (
      !request ||
      typeof request.content !== 'string' ||
      typeof request.editToken !== 'string' ||
      typeof request.expectedVersion !== 'string'
    ) {
      return { success: false, error: 'Invalid preview file write request' };
    }
    const draftBytes = Buffer.byteLength(request.content, 'utf8');
    if (draftBytes > MAX_PREVIEW_FILE_BYTES) {
      return { success: false, tooLarge: true, error: 'Preview file is too large' };
    }

    pruneExpiredPreviewEditGrants();
    const grant = previewEditGrants.get(request.editToken);
    if (!grant || grant.expiresAt <= Date.now()) {
      previewEditGrants.delete(request.editToken);
      return { success: false, error: 'Preview edit grant is invalid or expired' };
    }
    if (grant.ownerId !== undefined && grant.ownerId !== options.ownerId) {
      return { success: false, error: 'Preview edit grant belongs to another renderer' };
    }
    if (!grant.authorized) {
      return { success: false, unauthorized: true, error: 'Preview edit is not authorized' };
    }
    if (request.expectedVersion !== grant.version) {
      return { success: false, conflict: true };
    }

    const current = await inspectPreviewFile(grant.filePath);
    if (!isUtf8(current.content)) return { success: false, unsupportedEncoding: true };
    const changedExternally =
      !isFileIdentityEqual(current.identity, grant.identity) || current.version !== grant.version;
    if (changedExternally) {
      const decision = options.resolveConflict
        ? await options.resolveConflict(grant.filePath)
        : 'cancel';
      if (decision === 'reload') {
        return { success: false, conflict: true, reload: true };
      }
      if (decision !== 'overwrite') return { success: false, conflict: true };
    }

    const preserveBom = hasUtf8Bom(current.content);
    if (preserveBom && draftBytes + UTF8_BOM.length > MAX_PREVIEW_FILE_BYTES) {
      return { success: false, tooLarge: true, error: 'Preview file is too large' };
    }
    const draft = Buffer.from(request.content, 'utf8');
    const output = preserveBom ? Buffer.concat([UTF8_BOM, draft]) : draft;
    const replaced = await replacePreviewFileAtomically(grant.filePath, output, current);
    if (
      replaced.conflict ||
      !replaced.identity ||
      !replaced.version ||
      replaced.version !== createPreviewFileVersion(output)
    ) {
      return { success: false, conflict: true };
    }

    grant.expiresAt = Date.now() + PREVIEW_EDIT_GRANT_TTL_MS;
    grant.identity = replaced.identity;
    grant.version = replaced.version;
    return { success: true, version: replaced.version };
  } catch (error) {
    if (isMissingFileError(error)) return { success: false, notFound: true };
    if (error instanceof Error && 'code' in error && error.code === 'EFBIG') {
      return { success: false, tooLarge: true, error: error.message };
    }
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
};

const resolvePreviewFileConflict = async (
  event: IpcMainInvokeEvent,
  filePath: string,
): Promise<PreviewConflictDecision> => {
  const ownerWindow = getWorkspaceDialogOwner(event.sender);
  const options = {
    type: 'warning' as const,
    buttons: [
      t('filePreviewConflictOverwrite'),
      t('filePreviewConflictReload'),
      t('filePreviewConflictCancel'),
    ],
    defaultId: 2,
    cancelId: 2,
    title: t('filePreviewConflictTitle'),
    message: t('filePreviewConflictMessage'),
    detail: filePath,
    noLink: true,
  };
  const result = ownerWindow
    ? await dialog.showMessageBox(ownerWindow, options)
    : await dialog.showMessageBox(options);
  if (result.response === 0) return 'overwrite';
  if (result.response === 1) return 'reload';
  return 'cancel';
};

interface RegisterShellHandlersOptions {
  resolveWorkspaceRoot?: (sessionId: string) => string | null | undefined;
}

export const registerShellHandlers = (options: RegisterShellHandlersOptions = {}): void => {
  const workspaceFiles = new WorkspaceFileOperations(options.resolveWorkspaceRoot ?? (() => null));
  ipcMain.handle(FilePreviewIpc.PrepareMessageLink, (event, request: unknown) => {
    const frame = event.senderFrame;
    return prepareMessageFileLink(request, {
      resolveWorkspaceRoot: options.resolveWorkspaceRoot,
      isCurrent: () =>
        !event.sender.isDestroyed() &&
        event.sender.getType() === 'window' &&
        frame === event.sender.mainFrame,
    });
  });
  const fileClipboardCaller = (event: IpcMainInvokeEvent) => {
    const frame = event.senderFrame;
    return () =>
      !event.sender.isDestroyed() &&
      event.sender.getType() === 'window' &&
      frame === event.sender.mainFrame;
  };
  const denyFileClipboard = () => ({
    success: false,
    code: WorkspaceFileTransferError.Failed,
    error: 'Access denied or invalid file operation',
  });
  ipcMain.handle(WorkspaceFilesIpc.ReadClipboard, event => {
    if (!fileClipboardCaller(event)()) return denyFileClipboard();
    return workspaceFiles.read();
  });
  ipcMain.handle(WorkspaceFilesIpc.WriteClipboard, (event, request: unknown) => {
    const isCurrent = fileClipboardCaller(event);
    if (!isCurrent() || !isWorkspaceFileClipboardWriteRequest(request)) return denyFileClipboard();
    return workspaceFiles.write(request, isCurrent);
  });
  ipcMain.handle(WorkspaceFilesIpc.PreparePaste, (event, request: unknown) => {
    const isCurrent = fileClipboardCaller(event);
    if (!isCurrent() || !isWorkspaceFilePasteTarget(request)) return denyFileClipboard();
    return workspaceFiles.prepare(request, isCurrent);
  });
  ipcMain.handle(WorkspaceFilesIpc.Paste, (event, request: unknown) => {
    const isCurrent = fileClipboardCaller(event);
    if (!isCurrent() || !isWorkspaceFilePasteRequest(request)) return denyFileClipboard();
    const handle = getWorkspaceDialogOwner(event.sender)?.getNativeWindowHandle();
    const owner = !handle
      ? '0'
      : handle.length >= 8
        ? handle.readBigUInt64LE().toString()
        : handle.readUInt32LE().toString();
    return workspaceFiles.paste(request, owner, isCurrent);
  });
  ipcMain.handle(WorkspaceFilesIpc.PrepareMutation, (event, request: unknown) => {
    const isCurrent = fileClipboardCaller(event);
    if (!isCurrent() || !isWorkspaceFileMutationTarget(request)) return denyFileClipboard();
    return workspaceFiles.prepareMutation(request, isCurrent);
  });
  ipcMain.handle(WorkspaceFilesIpc.Mutate, (event, request: unknown) => {
    const isCurrent = fileClipboardCaller(event);
    if (!isCurrent() || !isWorkspaceFileMutationRequest(request)) return denyFileClipboard();
    return workspaceFiles.mutate(request, isCurrent);
  });

  ipcMain.handle('shell:showAttachmentContextMenu', event => {
    return new Promise<string | null>(resolve => {
      let selectedAction: string | null = null;
      const select = (action: string): void => {
        selectedAction = action;
      };
      const menu = Menu.buildFromTemplate([
        {
          label: t('attachmentMenuOpen'),
          click: () => select(AttachmentMenuAction.OPEN),
        },
        {
          label: t('attachmentMenuOpenWithSystem'),
          click: () => select(AttachmentMenuAction.OPEN_WITH_SYSTEM),
        },
        { type: 'separator' },
        {
          label: t('attachmentMenuShowInFolder'),
          click: () => select(AttachmentMenuAction.SHOW_IN_FOLDER),
        },
      ]);
      menu.popup({
        window: getWorkspaceDialogOwner(event.sender) ?? undefined,
        callback: () => resolve(selectedAction),
      });
    });
  });

  ipcMain.handle('shell:showImageContextMenu', (event, imageUrl: string) => {
    return new Promise<{ success: boolean; error?: string }>(resolve => {
      let result: { success: boolean; error?: string } = { success: true };
      const menu = Menu.buildFromTemplate([
        {
          label: t('imageMenuSaveAs'),
          enabled: typeof imageUrl === 'string' && isDownloadableImageUrl(imageUrl),
          click: () => {
            try {
              event.sender.downloadURL(imageUrl);
            } catch (error) {
              result = {
                success: false,
                error: error instanceof Error ? error.message : 'Failed to save image',
              };
            }
          },
        },
      ]);
      menu.popup({
        window: getWorkspaceDialogOwner(event.sender) ?? undefined,
        callback: () => resolve(result),
      });
    });
  });

  ipcMain.handle('shell:openPath', async (_event, filePath: string, workingDirectory?: string) => {
    try {
      const normalizedPath = resolveShellOpenPath(filePath, workingDirectory);
      if (!fs.existsSync(normalizedPath)) {
        return { success: false, notFound: true };
      }
      const result = await shell.openPath(normalizedPath);
      return result ? { success: false, error: result } : { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(FilePreviewIpc.OpenWith, (event, filePath: string) => {
    if (
      event.sender.getType() !== 'window' ||
      event.senderFrame !== event.sender.mainFrame ||
      event.sender.isDestroyed()
    ) {
      return { success: false, error: 'Access denied' };
    }
    return openPathWithSystemChooser(
      filePath,
      getWorkspaceDialogOwner(event.sender)?.getNativeWindowHandle(),
    );
  });

  ipcMain.handle(FilePreviewIpc.Read, (event, filePath: unknown, workingDirectory?: unknown) => {
    if (
      event.sender.getType() !== 'window' ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof filePath !== 'string' ||
      (workingDirectory !== undefined && typeof workingDirectory !== 'string')
    ) {
      return { success: false, error: 'Access denied' } satisfies FilePreviewReadResult;
    }
    return readPreviewFile(
      filePath,
      typeof workingDirectory === 'string' ? workingDirectory : undefined,
      event.sender.id,
    );
  });

  ipcMain.handle(
    FilePreviewIpc.ListDirectory,
    (event, sessionId: string, relativeDirectory?: string) => {
      if (event.sender.getType() !== 'window') {
        return { success: false, error: 'Access denied' } satisfies WorkspaceDirectoryListResult;
      }
      const rootPath = options.resolveWorkspaceRoot?.(sessionId);
      if (!rootPath) {
        return {
          success: false,
          error: 'Workspace session is unavailable',
        } satisfies WorkspaceDirectoryListResult;
      }
      return listWorkspaceDirectory(rootPath, relativeDirectory);
    },
  );

  ipcMain.handle(
    FilePreviewIpc.AuthorizeEdit,
    (event, request: FilePreviewEditAuthorizationRequest) =>
      authorizePreviewFileEdit(request, {
        ownerId: event.sender.id,
      }),
  );

  ipcMain.handle(FilePreviewIpc.RevokeEdit, (event, editToken: string) => {
    revokePreviewFileEdit(editToken, event.sender.id);
  });

  ipcMain.handle(FilePreviewIpc.Write, (event, request: FilePreviewWriteRequest) =>
    writePreviewFile(request, {
      ownerId: event.sender.id,
      resolveConflict: filePath => resolvePreviewFileConflict(event, filePath),
    }),
  );

  ipcMain.handle(
    'shell:showItemInFolder',
    async (_event, filePath: string, workingDirectory?: string) => {
      try {
        const normalizedPath = resolveShellOpenPath(filePath, workingDirectory);
        if (!fs.existsSync(normalizedPath)) {
          return { success: false, notFound: true };
        }
        shell.showItemInFolder(normalizedPath);
        return { success: true };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    },
  );

  ipcMain.handle('shell:openExternal', async (event, url: string) => {
    if (
      event.sender.getType() !== 'window' ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof url !== 'string' ||
      !/^https?:\/\//iu.test(url)
    ) {
      return { success: false, error: 'Access denied' };
    }
    try {
      await shell.openExternal(url);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle('shell:openLocalHtmlExternal', async (event, previewUrl: string) => {
    if (
      event.sender.getType() !== 'window' ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof previewUrl !== 'string' ||
      !isLocalHtmlPreviewUrl(previewUrl)
    ) {
      return { success: false, error: 'Access denied' };
    }
    try {
      const filePath = await resolveLocalHtmlPreviewFilePath(previewUrl);
      if (!filePath) return { success: false, error: 'Local HTML preview is unavailable' };
      const logicalUrl = new URL(previewUrl);
      const fileUrl = pathToFileURL(filePath);
      fileUrl.search = logicalUrl.search;
      fileUrl.hash = logicalUrl.hash;
      await shell.openExternal(fileUrl.toString());
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });
};
