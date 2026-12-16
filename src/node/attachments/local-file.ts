import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { basename, isAbsolute, relative } from 'node:path';

import { LOCAL_FILE_ATTACHMENT, type LocalFileUpload } from '../../shared/protocol.js';

export function localFileIdentity(info: BigIntStats): LocalFileUpload['identity'] {
  return { device: String(info.dev), inode: String(info.ino), birth: String(info.birthtimeNs) };
}

export async function identifyLocalFile(path: string): Promise<LocalFileUpload> {
  if (!isAbsolute(path)) throw new Error('A native file path is required');
  const canonical = await realpath(path);
  const info = await lstat(canonical, { bigint: true });
  if (!info.isFile() || info.ino === 0n) throw new Error('Cannot identify this local file');
  return { name: basename(path), mediaType: LOCAL_FILE_ATTACHMENT, path: canonical, identity: localFileIdentity(info) };
}

export async function openLocalFile(file: LocalFileUpload): Promise<FileHandle> {
  if (!isAbsolute(file.path) || relative(file.path, await realpath(file.path)))
    throw new Error('The selected file path changed');
  const handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat({ bigint: true });
    const current = localFileIdentity(info);
    if (!info.isFile() || info.ino === 0n ||
        current.device !== file.identity.device || current.inode !== file.identity.inode || current.birth !== file.identity.birth)
      throw new Error('The selected file changed');
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}
