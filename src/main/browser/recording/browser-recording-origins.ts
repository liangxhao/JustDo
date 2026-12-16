import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { lstat, mkdir, readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

import { browserRecordingReference, devBrowserRecordingReference } from '../../../shared/browser/recording-reference.js';
import { withJsonFile } from '../../storage/replace-file.js';

type RecordingOriginKey = { profile: string; sessionId: string; reference: string };
type RecordingRoot = { workspace: string; device: string; inode: string };

export function browserRecordingRoot(workspace: string): RecordingRoot | undefined {
  if (!isAbsolute(workspace)) return;
  try {
    const info = lstatSync(workspace, { bigint: true });
    if (!info.isDirectory() || relative(workspace, realpathSync.native(workspace))) return;
    return { workspace, device: String(info.dev), inode: String(info.ino) };
  } catch { return; }
}

function sameRoot(expected: RecordingRoot) {
  const actual = browserRecordingRoot(expected.workspace);
  return actual?.device === expected.device && actual.inode === expected.inode;
}

/** Derive the workspace only from the exact revision file selected in the native picker. */
export function selectedBrowserRecording(path: string, current: () => boolean) {
  if (!isAbsolute(path) || !current()) return;
  const workspace = resolve(path, '../../../../..');
  const reference = relative(workspace, path).split(sep).join('/');
  if (!browserRecordingReference(reference) && !devBrowserRecordingReference(reference)) return;
  const root = browserRecordingRoot(workspace);
  if (root) return { workspace, reference, current: () => current() && sameRoot(root) };
}

/** Keep native recording provenance in user data, outside editable workspace documents. */
export function browserRecordingOrigins(browserDirectory: string) {
  const directory = resolve(browserDirectory, 'recording-origins');
  function entry({ profile, sessionId, reference }: RecordingOriginKey) {
    if (!profile || !sessionId || !browserRecordingReference(reference)) return;
    const key = createHash('sha256').update(JSON.stringify([profile, sessionId, reference])).digest('hex');
    return resolve(directory, key + '.json');
  }

  return {
    async remember(key: RecordingOriginKey, root: RecordingRoot, current: () => boolean) {
      const file = entry(key);
      if (!file || !current() || !sameRoot(root)) return;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await withJsonFile(file, async save => {
        try { await lstat(file); return; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        await save(root, () => current() && sameRoot(root));
      });
    },
    async original(key: RecordingOriginKey, current: () => boolean, admitted: () => Promise<boolean>) {
      const file = entry(key);
      if (!file || !current()) return null;
      let root: Partial<RecordingRoot>;
      try { root = JSON.parse(await readFile(file, 'utf8')); }
      catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null; }
      if (typeof root?.workspace !== 'string' || typeof root.device !== 'string' || typeof root.inode !== 'string' ||
          !current() || !await admitted() || !current()) return null;
      const origin = root as RecordingRoot;
      return sameRoot(origin) ? { workspace: origin.workspace, current: () => current() && sameRoot(origin) } : null;
    },
  };
}
