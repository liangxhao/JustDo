import {
  constants, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync, unlinkSync,
  type BigIntStats,
} from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

import { previewAssetMime } from '../../../shared/preview/file-preview.js';
import { sameFileVersion, type PreviewFileLease } from '../../storage/preview-file.js';

interface DirectoryIdentity { path: string; info: BigIntStats }

export interface BrowserWorkspaceStage {
  file: string;
  publish(): void;
  dispose(): void;
}

export interface BrowserWorkspaceOutput {
  path: string;
  stage(): BrowserWorkspaceStage;
}

export interface BrowserWorkspaceInputs {
  paths: string[];
  resolve(): string[];
}

export interface BrowserWorkspacePage {
  path: string;
  mime: 'text/html' | 'application/xhtml+xml';
  document: PreviewFileLease;
  admit(): void;
  resource(path: string): PreviewFileLease | undefined;
}

type BrowserWorkspaceErrorCode = 'BROWSER_FILE_UNAVAILABLE' | 'BROWSER_FILE_CONTEXT_CHANGED' |
  'BROWSER_FILE_EXISTS' | 'BROWSER_FILE_READ_ONLY' | 'BROWSER_FILE_BAD_PATH';

class BrowserWorkspaceError extends Error {
  constructor(readonly code: BrowserWorkspaceErrorCode, message: string) { super(message); }
}

interface WorkspaceOptions {
  workspace: string;
  current(): boolean;
  workspaceCurrent?(): boolean;
  canWrite: boolean;
}

function destinationExists() {
  return new BrowserWorkspaceError('BROWSER_FILE_EXISTS', 'The output file already exists. Choose a new workspace path.');
}

function changed() {
  return new BrowserWorkspaceError('BROWSER_FILE_CONTEXT_CHANGED', 'The browser task, workspace path or approved file changed.');
}

function pathError() {
  return new BrowserWorkspaceError('BROWSER_FILE_BAD_PATH', 'Use a relative file path inside the current task workspace.');
}

function fileOperation<T>(operation: () => T) {
  try { return operation(); }
  catch (error) {
    if (error instanceof BrowserWorkspaceError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw destinationExists();
    throw new BrowserWorkspaceError('BROWSER_FILE_UNAVAILABLE', 'The workspace file is unavailable.');
  }
}

function pathParts(value: string) {
  if (typeof value !== 'string' || !value || value.length > 4096) throw pathError();
  const parts = value.split(/[\\/]/u);
  for (const name of parts) {
    if (!name || name.length > 255 || /[. ]$/u.test(name) ||
        /[\p{Cc}\u202a-\u202e\u2066-\u2069<>:"|?*]/u.test(name) ||
        /^(?:con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/iu.test(name)) {
      throw pathError();
    }
  }
  return parts;
}

function existing(path: string): BigIntStats | undefined {
  try { return lstatSync(path, { bigint: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function sameFile(first: BigIntStats, second: BigIntStats) {
  return first.dev === second.dev && first.ino === second.ino;
}

function canonical(path: string) {
  return !relative(path, realpathSync.native(path));
}

function directory(path: string, info = lstatSync(path, { bigint: true })): DirectoryIdentity {
  if (!info.isDirectory() || !canonical(path)) throw changed();
  return { path, info };
}

function checkDirectory(previous: DirectoryIdentity) {
  const current = directory(previous.path);
  if (!sameFile(current.info, previous.info)) throw changed();
}

function regular(path: string) {
  const info = lstatSync(path, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n || !canonical(path)) throw changed();
  return info;
}

function sameVersion(previous: BigIntStats, current: BigIntStats) {
  return sameFile(previous, current) && previous.size === current.size &&
    previous.mtimeNs === current.mtimeNs && previous.ctimeNs === current.ctimeNs;
}

/** Create a path authority scoped to the current approved browser operation. */
export function createBrowserWorkspaceFiles(options: WorkspaceOptions) {
  function checkCurrent() {
    if (!options.current()) throw changed();
  }

  function workspaceRoot() {
    checkCurrent();
    if (!isAbsolute(options.workspace)) throw pathError();
    return directory(options.workspace);
  }

  function directories(root: DirectoryIdentity, parts: string[], create = false) {
    const result = [root];
    for (const part of parts.slice(0, -1)) {
      const parent = result.at(-1)!;
      const path = join(parent.path, part);
      let info = existing(path);
      if (!info) {
        if (!create) break;
        checkCurrent();
        checkDirectory(parent);
        mkdirSync(path);
        info = lstatSync(path, { bigint: true });
      }
      result.push(directory(path, info));
    }
    return result;
  }

  function checkDirectories(known: DirectoryIdentity[]) {
    checkCurrent();
    for (const previous of known) checkDirectory(previous);
  }

  function prepareInputs(paths: string[]): BrowserWorkspaceInputs {
    return fileOperation(() => {
      if (!Array.isArray(paths) || !paths.length || paths.length > 20) throw pathError();
      const root = workspaceRoot();
      const inputs = paths.map(rawPath => {
        const parts = pathParts(rawPath);
        const path = join(root.path, ...parts);
        const parents = directories(root, parts);
        return { path, name: parts.join('/'), parents, info: regular(path) };
      });
      return {
        paths: inputs.map(input => input.name),
        resolve: () => fileOperation(() => inputs.map(input => {
          checkDirectories(input.parents);
          if (!sameVersion(input.info, regular(input.path))) throw changed();
          return input.path;
        })),
      };
    });
  }

  function preparePage(path: string) {
    return fileOperation(() => {
      const parts = pathParts(path);
      const name = parts.join('/');
      const mime = previewAssetMime(name);
      const workspaceCurrent = options.workspaceCurrent;
      if (!workspaceCurrent || (mime !== 'text/html' && mime !== 'application/xhtml+xml')) {
        throw new BrowserWorkspaceError('BROWSER_FILE_BAD_PATH', 'Choose an HTML file in the current workspace.');
      }
      const connected: () => boolean = workspaceCurrent;
      const root = workspaceRoot();
      function lease(components: string[]): PreviewFileLease {
        checkDirectory(root);
        const file = join(root.path, ...components);
        const parents = directories(root, components);
        const info = regular(file);
        return {
          file, info, connected,
          current() {
            if (!connected()) return false;
            try {
              for (const parent of parents) checkDirectory(parent);
              return sameFileVersion(info, regular(file));
            } catch { return false; }
          },
        };
      }
      const document = lease(parts);
      function admit() {
        checkCurrent();
        if (!document.current()) throw changed();
      }
      return {
        path: name,
        authorize(): BrowserWorkspacePage {
          admit();
          return {
            path: name, mime, document, admit,
            resource(relativePath) {
              if (!connected()) return;
              try { return lease(pathParts(relativePath)); }
              catch { return; }
            },
          };
        },
      };
    });
  }

  function prepareOutput(path: string | undefined, defaultName: string): BrowserWorkspaceOutput {
    return fileOperation(() => {
      if (!options.canWrite) {
        throw new BrowserWorkspaceError('BROWSER_FILE_READ_ONLY', 'The browser output requires workspace write access.');
      }
      const root = workspaceRoot();
      const parts = pathParts(path ?? '.agent-tasks/browser-artifacts/' + defaultName);
      const destination = join(root.path, ...parts);
      const originalParents = directories(root, parts);
      if (existing(destination)) throw destinationExists();
      return {
        path: parts.join('/'),
        stage: () => fileOperation(() => {
          checkDirectories(originalParents);
          if (existing(destination)) throw destinationExists();
          // Staging under the nearest known parent keeps unpublished directory
          // trees out of the workspace if the operation is revoked.
          const folder = directory(mkdtempSync(join(originalParents.at(-1)!.path, '.browser-artifact-')));
          const file = join(folder.path, 'content');
          let disposed = false;
          let published = false;
          let finalParents: DirectoryIdentity[] | undefined;

          function checkPublish() {
            checkDirectories(originalParents);
            checkDirectory(folder);
            const info = regular(file);
            finalParents ??= directories(root, parts, true);
            checkDirectories(finalParents);
            if (existing(destination)) throw destinationExists();
            return info;
          }

          return {
            file,
            publish() {
              fileOperation(() => {
                if (disposed || published) throw changed();
                const info = checkPublish();
                try { linkSync(file, destination); }
                catch (error) {
                  const { code } = error as NodeJS.ErrnoException;
                  // Some workspace filesystems do not support hard links.
                  if (!['EACCES', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(code ?? '')) throw error;
                  if (!sameVersion(info, checkPublish())) throw changed();
                  copyFileSync(file, destination, constants.COPYFILE_EXCL);
                }
                published = true;
              });
            },
            dispose() {
              if (disposed) return;
              disposed = true;
              try { checkDirectory(folder); }
              catch { return; }
              for (const path of [file, file + '.crdownload']) {
                try { unlinkSync(path); } catch { /* Chromium may not have created this file. */ }
              }
              try { rmdirSync(folder.path); } catch { /* Only remove the owned directory if it is empty. */ }
            },
          };
        }),
      };
    });
  }

  function reserveOutputDirectory(path: string) {
    return fileOperation(() => {
      if (!options.canWrite) {
        throw new BrowserWorkspaceError('BROWSER_FILE_READ_ONLY', 'The browser output requires workspace write access.');
      }
      const root = workspaceRoot();
      const parts = pathParts(path);
      const parents = directories(root, parts, true);
      checkDirectories(parents);
      const destination = join(root.path, ...parts);
      mkdirSync(destination);
      const reserved = directory(destination);
      return {
        prepare(name: string) {
          return fileOperation(() => {
            checkDirectory(reserved);
            return prepareOutput(parts.join('/') + '/' + name, name);
          });
        },
        discardIfEmpty() {
          try {
            checkDirectory(reserved);
            rmdirSync(reserved.path);
          } catch { /* Keep a replaced directory or any files already published. */ }
        },
      };
    });
  }

  return { prepareInputs, prepareOutput, preparePage, reserveOutputDirectory };
}
