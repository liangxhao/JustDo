import { type BrowserWindow, dialog } from 'electron';

import { type SessionExportDocument, SessionExportFormat } from '../session-export.js';
import { writeDocument } from './replace-file.js';

const filters = {
  [SessionExportFormat.Markdown]: { name: 'Markdown', extensions: ['md'] },
  [SessionExportFormat.Json]: { name: 'OpenAI JSON', extensions: ['json'] },
  [SessionExportFormat.Html]: { name: 'HTML', extensions: ['html'] },
};

function filename(title: string, extension: string) {
  const base = title.replace(/[<>:"/\\|?*\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '_')
    .trim().slice(0, 90).replace(/[. ]+$/g, '');
  return 'Chat - ' + (base || 'Conversation') + '.' + extension;
}

export async function saveConversation(win: BrowserWindow, document: SessionExportDocument,
  current: () => boolean) {
  if (!current()) throw new Error('Conversation changed');
  const filter = filters[document.format];
  const extension = filter.extensions[0];
  const path = (await dialog.showSaveDialog(win, {
    defaultPath: filename(document.title, extension),
    filters: [filter],
  })).filePath;
  if (!path) return false;
  if (!path.toLowerCase().endsWith('.' + extension)) throw new Error('Invalid export destination');
  await writeDocument(path, document.content, current);
  return true;
}
