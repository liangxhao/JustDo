import fs from 'node:fs/promises';
import path from 'node:path';

import {
  STORAGE_MEDIA_PATH,
  StorageDirectoryCategory,
  type StorageDirectoryCategoryId,
  StorageDirectoryError,
  type StorageDirectoryInfo,
  type StorageDirectoryResult,
  type StorageDirectoryScanProgress,
  type StorageDirectoryScanResult,
  type StorageDirectoryScanStatus,
  type StorageDirectoryUsage,
  UPGRADE_BACKUP_DIRECTORY,
} from '../../shared/storage/storageDirectory';
import { isBrowserCacheRelativePath } from './browserCachePaths';

const METADATA_BATCH_SIZE = 64;
const PLUGIN_DIRECTORIES = new Set(['extensions', 'skills', 'plugin-data']);

function classify(relativePath: string): StorageDirectoryCategoryId {
  const [name, state, directory] = relativePath.split(path.sep);
  if (name === STORAGE_MEDIA_PATH[0]) {
    if (state === STORAGE_MEDIA_PATH[1]) {
      if (directory === STORAGE_MEDIA_PATH[2]) return StorageDirectoryCategory.Media;
      if (PLUGIN_DIRECTORIES.has(directory)) return StorageDirectoryCategory.Plugins;
    }
    return StorageDirectoryCategory.Native;
  }
  const rootName = process.platform === 'win32' ? name.toLowerCase() : name;
  if (rootName === UPGRADE_BACKUP_DIRECTORY) return StorageDirectoryCategory.Backups;
  if (name === 'local-speech-models') return StorageDirectoryCategory.SpeechModels;
  if (isBrowserCacheRelativePath(relativePath)) return StorageDirectoryCategory.Cache;
  return StorageDirectoryCategory.Other;
}

type DirectoryScanOptions = {
  backupRoot?: string;
  onProgress?: (progress: StorageDirectoryScanProgress) => void;
};

/** Only reads file metadata. No database, transcript, credential or Gateway access. */
export async function scanStorageDirectory(
  root: string,
  options: DirectoryScanOptions = {},
): Promise<StorageDirectoryUsage> {
  const categories = Object.values(StorageDirectoryCategory).map(id => ({ id, bytes: 0 }));
  const categoryFor = (id: StorageDirectoryCategoryId) => categories.find(item => item.id === id)!;
  let fileCount = 0;
  let totalBytes = 0;
  let skippedEntries = 0;

  async function countFiles(files: string[], base: string): Promise<void> {
    await Promise.all(files.map(async filename => {
      try {
        const metadata = await fs.lstat(filename);
        if (!metadata.isFile() || !Number.isSafeInteger(metadata.size) || metadata.size < 0) {
          skippedEntries += 1;
          return;
        }
        categoryFor(classify(path.relative(base, filename))).bytes += metadata.size;
        totalBytes += metadata.size;
        fileCount += 1;
      } catch {
        skippedEntries += 1;
      }
    }));
    files.length = 0;
    options.onProgress?.({ fileCount, totalBytes });
  }

  async function scanScope(base: string, start: string): Promise<void> {
    const pending = [start];
    while (pending.length) {
      const current = pending.pop()!;
      const files: string[] = [];
      let checkingOptionalStart = current === start && start !== base;
      try {
        // The separate backup starts at a path that did not come from directory enumeration.
        if (checkingOptionalStart) {
          if ((await fs.lstat(current)).isSymbolicLink()) continue;
          checkingOptionalStart = false;
        }
        // Reject retargeted paths, including queued directories redirected inside the same root.
        if (current !== base && path.relative(current, await fs.realpath(current)) !== '') {
          skippedEntries += 1;
          continue;
        }
        const directory = await fs.opendir(current, { bufferSize: 128 });
        for await (const entry of directory) {
          if (entry.isDirectory()) {
            pending.push(path.join(current, entry.name));
          } else if (entry.isFile()) {
            files.push(path.join(current, entry.name));
            if (files.length === METADATA_BATCH_SIZE) await countFiles(files, base);
          }
        }
      } catch (error) {
        // An absent optional backup is empty. A directory disappearing during enumeration is partial.
        if (!checkingOptionalStart || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
          skippedEntries += 1;
        }
      }
      if (files.length) await countFiles(files, base);
    }
  }

  let realRoot: string | undefined;
  try {
    realRoot = await fs.realpath(root);
  } catch {
    skippedEntries += 1;
  }
  if (realRoot) await scanScope(realRoot, realRoot);
  if (options.backupRoot && path.relative(realRoot ?? root, options.backupRoot) !== '') {
    let fixedRoot: string | undefined;
    try {
      fixedRoot = await fs.realpath(options.backupRoot);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') skippedEntries += 1;
    }
    if (!fixedRoot || !realRoot || path.relative(realRoot, fixedRoot) !== '') {
      // Only the configured backup location owns the backup category after relocation.
      const backups = categoryFor(StorageDirectoryCategory.Backups);
      categoryFor(StorageDirectoryCategory.Other).bytes += backups.bytes;
      backups.bytes = 0;
      if (fixedRoot) await scanScope(fixedRoot, path.join(fixedRoot, UPGRADE_BACKUP_DIRECTORY));
    }
  }

  return {
    scannedAt: Date.now(),
    complete: skippedEntries === 0,
    totalBytes,
    categories,
    skippedEntries,
    fileCount,
  };
}

/** The current profile is resolved by Main for every operation, never supplied by Renderer. */
export class StorageDirectoryService {
  private currentScan: StorageDirectoryScanStatus | null = null;
  private lastMeasurement?: { directory: string; usage: StorageDirectoryUsage };

  constructor(
    private readonly dependencies: {
      getDirectory: () => string;
      getBootstrapDirectory?: () => string | undefined;
      backupRoot?: string;
      openDirectory: (directory: string) => Promise<string>;
      scan?: typeof scanStorageDirectory;
    },
  ) {}

  info(): StorageDirectoryResult<StorageDirectoryInfo> {
    try {
      const bootstrapPath = this.dependencies.getBootstrapDirectory?.();
      return {
        success: true,
        value: { path: this.dependencies.getDirectory(), ...(bootstrapPath ? { bootstrapPath } : {}) },
      };
    } catch {
      return { success: false, code: StorageDirectoryError.Unavailable };
    }
  }

  async scan(): Promise<StorageDirectoryScanResult> {
    if (this.currentScan && 'progress' in this.currentScan)
      return { success: false, code: StorageDirectoryError.Busy };
    let previousUsage: StorageDirectoryUsage | undefined;
    let result: StorageDirectoryScanResult;
    try {
      const directory = this.dependencies.getDirectory();
      if (this.lastMeasurement?.directory === directory) previousUsage = this.lastMeasurement.usage;
      else this.lastMeasurement = undefined;
      const reportProgress = (progress: StorageDirectoryScanProgress) => {
        this.currentScan = { progress, ...(previousUsage ? { previousUsage } : {}) };
      };
      reportProgress({ fileCount: 0, totalBytes: 0 });
      const value = await (this.dependencies.scan ?? scanStorageDirectory)(
        directory,
        {
          backupRoot: this.dependencies.backupRoot,
          onProgress: reportProgress,
        },
      );
      if (value.complete || value.fileCount > 0) {
        this.lastMeasurement = { directory, usage: value };
        previousUsage = undefined;
      }
      result = { success: true, value };
    } catch {
      result = { success: false, code: StorageDirectoryError.Unavailable };
    }
    if (previousUsage) result = { ...result, previousUsage };
    this.currentScan = { result };
    return result;
  }

  scanStatus(): StorageDirectoryResult<StorageDirectoryScanStatus | null> {
    return { success: true, value: this.currentScan };
  }

  open(): Promise<StorageDirectoryResult<null>> {
    return this.openLocation(this.dependencies.getDirectory);
  }

  openConfig(): Promise<StorageDirectoryResult<null>> {
    return this.openLocation(() => this.dependencies.getBootstrapDirectory?.());
  }

  private async openLocation(getDirectory: () => string | undefined): Promise<StorageDirectoryResult<null>> {
    try {
      const directory = getDirectory();
      if (!directory) return { success: false, code: StorageDirectoryError.Unavailable };
      const error = await this.dependencies.openDirectory(directory);
      return error
        ? { success: false, code: StorageDirectoryError.Unavailable }
        : { success: true, value: null };
    } catch {
      return { success: false, code: StorageDirectoryError.Unavailable };
    }
  }
}
