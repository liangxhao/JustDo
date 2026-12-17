import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { isPreviewableDotfile } from '../../shared/preview/file-preview.js';
import { sameFileVersion } from './preview-file.js';

export function isWorkspaceEntryVisible(name: string) {
  const lower = name.toLowerCase();
  return !!name && (!name.startsWith('.') || isPreviewableDotfile(name)) && !/[. ]$/.test(name) &&
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069<>:"/\\|?*]/u.test(name) &&
    !/^(?:con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name) &&
    (lower === '.env' || !/^(?:id_(?:rsa|dsa|ecdsa|ed25519)|credentials|secrets?)(?:\.|$)|\.(?:env|pem|key|pfx|p12)$/i.test(name));
}

export async function inspectWorkspaceEntry(path: string) {
  const info = await lstat(path, { bigint: true });
  if (!(info.isDirectory() || (info.isFile() && info.nlink === 1n)) || relative(path, await realpath(path)))
    throw new Error('Not a local file or directory');
  return info;
}

export async function readWorkspaceFile(path: string, original: BigIntStats) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const verify = (info: BigIntStats) => {
      if (!sameFileVersion(original, info) || info.nlink !== 1n) throw new Error('File changed during reading');
    };
    verify(await handle.stat({ bigint: true }));
    const bytes = Buffer.alloc(Number(original.size));
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) throw new Error('Unexpected end of file');
      offset += bytesRead;
    }
    verify(await inspectWorkspaceEntry(path));
    return bytes;
  } finally {
    await handle.close();
  }
}

export async function passiveWorkspaceFile(workspace: string, source: string) {
  if (!isAbsolute(workspace) || /^[\\/]{2}/u.test(workspace) || /^[\\/]{2}/u.test(source) ||
      /(^|[\\/])\.\.([\\/]|$)/u.test(source) || /\p{Cc}/u.test(source)) return;
  const root = resolve(workspace);
  const parts = relative(root, resolve(root, source)).split(sep);
  if (parts.length > 16 || !parts.every(name => !name.startsWith('.') && isWorkspaceEntryVisible(name))) return;
  const identity = await inspectWorkspaceEntry(root);
  if (!identity.isDirectory()) return;
  let parent = root;
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    if (!(await inspectWorkspaceEntry(parent)).isDirectory()) return;
  }
  const file = join(parent, parts.at(-1)!);
  const info = await inspectWorkspaceEntry(file);
  if (!info.isFile()) return;
  return { file, info, async current() {
    const location = await inspectWorkspaceEntry(root);
    return location.isDirectory() && location.dev === identity.dev && location.ino === identity.ino &&
      sameFileVersion(info, await inspectWorkspaceEntry(file));
  } };
}
