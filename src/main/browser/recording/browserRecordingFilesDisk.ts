import { randomInt, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  BROWSER_RECORDING_FILES_DIRECTORY,
  isRecordingFileId,
} from '../../../shared/browser/browserRecordingFiles';
import { TASK_WORKSPACE_DIRECTORY } from '../../../shared/cowork/taskWorkspace';
import { resolveExistingTaskWorkingDirectory } from '../../core/filesystem/taskWorkspace';

const RECORDING_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const FILE_COMPONENT = /^[a-z0-9][a-z0-9.-]*$/;

export type BrowserRecordingDirectory = {
  id: string;
  workspace: string;
  directory: string;
};

function isFileError(error: unknown, code: string): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === code;
}

function insideDirectory(root: string, destination: string): boolean {
  const relative = path.relative(root, destination);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative);
}

export async function resolveRecordingWorkspace(workspace: string): Promise<string> {
  return resolveExistingTaskWorkingDirectory(workspace);
}

async function checkedDirectory(
  parent: string,
  component: string,
  create: boolean,
): Promise<string> {
  if (!FILE_COMPONENT.test(component) && component !== TASK_WORKSPACE_DIRECTORY)
    throw new Error('Invalid recording directory name');
  const destination = path.join(parent, component);
  if (create) {
    try {
      await fs.mkdir(destination);
    } catch (error) {
      if (!isFileError(error, 'EEXIST')) throw error;
    }
  }
  // Recording readers only resolve their generated layout. In particular, a
  // workspace member cannot redirect that layout into a different package.
  if (!(await fs.lstat(destination)).isDirectory())
    throw new Error('Invalid recording directory');
  const canonical = await fs.realpath(destination);
  if (!insideDirectory(parent, canonical)) throw new Error('Recording path escapes its directory');
  return canonical;
}

async function recordingsDirectory(workspace: string, create: boolean): Promise<string> {
  const taskDirectory = await checkedDirectory(workspace, TASK_WORKSPACE_DIRECTORY, create);
  return checkedDirectory(taskDirectory, BROWSER_RECORDING_FILES_DIRECTORY, create);
}

export async function reserveRecordingDirectory(
  workspace: string,
  generateId = () => `rec-${Array.from({ length: 10 }, () =>
    RECORDING_ALPHABET[randomInt(RECORDING_ALPHABET.length)],
  ).join('')}`,
  alreadyBound?: (recordingId: string) => boolean,
): Promise<BrowserRecordingDirectory> {
  const canonical = await resolveRecordingWorkspace(workspace);
  const root = await recordingsDirectory(canonical, true);
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const id = generateId();
    if (!isRecordingFileId(id)) throw new Error('Invalid recording ID');
    if (alreadyBound?.(id)) continue;
    try {
      await fs.mkdir(path.join(root, id));
    } catch (error) {
      if (isFileError(error, 'EEXIST')) continue;
      throw error;
    }
    return { id, workspace: canonical, directory: await checkedDirectory(root, id, false) };
  }
  throw new Error('Could not reserve browser recording directory');
}

export async function removeRecordingStaging(recording: BrowserRecordingDirectory): Promise<void> {
  const current = await locateRecordingDirectory(recording.workspace, recording.id);
  if (current.directory !== recording.directory) throw new Error('Recording directory changed');
  const staging = await checkedDirectory(current.directory, 'staging', false);
  await fs.rm(staging, { recursive: true });
}

export async function locateRecordingDirectory(
  workspace: string,
  id: string,
): Promise<BrowserRecordingDirectory> {
  if (!isRecordingFileId(id)) throw new Error('Invalid recording ID');
  const canonical = await resolveRecordingWorkspace(workspace);
  const root = await recordingsDirectory(canonical, false);
  const directory = await checkedDirectory(root, id, false);
  return { id, workspace: canonical, directory };
}

async function recordingFile(
  recording: BrowserRecordingDirectory,
  components: readonly string[],
  create: boolean,
): Promise<string> {
  const { directory } = await locateRecordingDirectory(recording.workspace, recording.id);
  if (directory !== recording.directory) throw new Error('Recording directory changed');
  if (!components.length || components.some(component => !FILE_COMPONENT.test(component)))
    throw new Error('Invalid recording filename');
  let parent = directory;
  for (const component of components.slice(0, -1)) {
    parent = await checkedDirectory(parent, component, create);
  }
  return path.join(parent, components[components.length - 1]);
}

export async function writeRecordingFile(
  recording: BrowserRecordingDirectory,
  components: readonly string[],
  contents: string | Buffer,
): Promise<void> {
  const destination = await recordingFile(recording, components, true);
  const temporary = path.join(path.dirname(destination), `writing-${randomUUID()}.tmp`);
  const file = await fs.open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(contents);
      await file.sync();
    } finally {
      await file.close();
    }
    if (await recordingFile(recording, components, false) !== destination)
      throw new Error('Recording directory changed');
    await fs.rename(temporary, destination);
  } finally {
    await fs.unlink(temporary).catch(error => {
      if (!isFileError(error, 'ENOENT')) throw error;
    });
  }
}

export async function appendRecordingFile(
  recording: BrowserRecordingDirectory,
  components: readonly string[],
  contents: string,
): Promise<void> {
  const destination = await recordingFile(recording, components, true);
  try {
    if (!(await fs.lstat(destination)).isFile()) throw new Error('Invalid recording file');
  } catch (error) {
    if (!isFileError(error, 'ENOENT')) throw error;
  }
  const file = await fs.open(destination, 'a', 0o600);
  try {
    await file.writeFile(contents);
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function readRecordingFile(
  recording: BrowserRecordingDirectory,
  components: readonly string[],
  limit: number,
  range?: { offset: number; length: number },
): Promise<Buffer> {
  const source = await recordingFile(recording, components, false);
  if (!(await fs.lstat(source)).isFile()) throw new Error('Invalid recording file');
  const file = await fs.open(source, 'r');
  try {
    const info = await file.stat();
    const offset = range?.offset ?? 0;
    const length = range?.length ?? info.size;
    if (!info.isFile() || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
        offset < 0 || length < 0 || length > limit || length > info.size - offset) {
      throw new Error('Recording file is unavailable or exceeds its read limit');
    }
    const contents = Buffer.alloc(length);
    let copied = 0;
    while (copied < length) {
      const result = await file.read(contents, copied, length - copied, offset + copied);
      if (!result.bytesRead) throw new Error('Recording file changed during reading');
      copied += result.bytesRead;
    }
    return contents;
  } finally {
    await file.close();
  }
}
