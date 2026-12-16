import { isAbsolute, join } from 'node:path';
import { type BrowserWindow, dialog } from 'electron';

import type { readMcpExport } from '../../../node/plugins/mcp-ui-export.js';
import { writeDocument } from '../../storage/replace-file.js';

/** Embedded data is written only to the destination the user selects in the owning window. */
export async function exportMcpAppFile(win: BrowserWindow, file: NonNullable<ReturnType<typeof readMcpExport>>,
  cwd: string | undefined, current: () => boolean) {
  const { name, extension, bytes } = file;
  const location = cwd && cwd.length <= 4096 && !cwd.includes('\0') && isAbsolute(cwd) ? join(cwd, name) : name;
  const choice = await dialog.showSaveDialog(win, {
    defaultPath: location,
    filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
  });
  if (choice.canceled || !choice.filePath) return { isError: true, _meta: { canceled: true } };
  await writeDocument(choice.filePath, bytes, () => !win.isDestroyed() && current());
  return {};
}
