import { ipcRenderer, webUtils } from 'electron';

import { ATTACHMENT_CHUNK_BYTES, type AttachmentCapture, Channel, type SelectedAttachment } from '../../shared/protocol.js';

function capture(action: AttachmentCapture) {
  return ipcRenderer.invoke(Channel.CaptureAttachment, action);
}

async function captureFile(sessionId: string, name: string, source: Blob): Promise<SelectedAttachment> {
  const id = await capture({ type: 'begin', sessionId, name, size: source.size }) as string;
  try {
    for (let offset = 0; offset < source.size; offset += ATTACHMENT_CHUNK_BYTES) {
      const bytes = await source.slice(offset, offset + ATTACHMENT_CHUNK_BYTES).arrayBuffer();
      await capture({ type: 'chunk', id, bytes });
    }
    return await capture({ type: 'finish', id }) as SelectedAttachment;
  } catch (error) {
    await capture({ type: 'cancel', id }).catch(() => {});
    throw error;
  }
}

async function release(files: readonly SelectedAttachment[]) {
  await Promise.allSettled(files.map(file => ipcRenderer.invoke(Channel.Detach, file.token)));
}

export async function importAttachmentFiles(sessionId: string, files: File[]) {
  const paths = files.map(file => webUtils.getPathForFile(file));
  const originals = paths.some(Boolean) ? await ipcRenderer.invoke(Channel.ImportAttachments, sessionId, paths.filter(Boolean)) as
    SelectedAttachment[] : [];
  const captured: SelectedAttachment[] = [];
  try {
    const selected: SelectedAttachment[] = [];
    let originalIndex = 0;
    for (let index = 0; index < files.length; index++) {
      if (paths[index]) selected.push(originals[originalIndex++]);
      else {
        const file = await captureFile(sessionId, files[index].name, files[index]);
        captured.push(file);
        selected.push(file);
      }
    }
    return selected;
  } catch (error) {
    await release(originals.concat(captured));
    throw error;
  }
}

// Browser recording and annotation already supply exported bytes, without a File.
export async function importAttachments(sessionId: string, files: { name: string; bytes: ArrayBuffer }[]) {
  const selected: SelectedAttachment[] = [];
  try {
    for (const { name, bytes } of files) {
      if (typeof name !== 'string' || /[\\/]/u.test(name) || !(bytes instanceof ArrayBuffer))
        throw new Error('Invalid attachment bytes');
      selected.push(await captureFile(sessionId, name, new Blob([bytes])));
    }
    return selected;
  } catch (error) {
    await release(selected);
    throw error;
  }
}
