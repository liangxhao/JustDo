import { type BrowserWindow, dialog } from 'electron';

import type { Reply } from '../protocol.js';
import { writeDocument } from './replace-file.js';

function filename(title: string) {
  const base = title.replace(/[<>:"/\\|?*\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '_')
    .trim().slice(0, 90).replace(/[. ]+$/g, '');
  return 'Chat - ' + (base || 'Conversation') + '.md';
}

export async function saveConversation(win: BrowserWindow, document: NonNullable<Reply['document']>,
  current: () => boolean) {
  if (!current()) throw new Error('Conversation changed');
  const path = (await dialog.showSaveDialog(win, {
    defaultPath: filename(document.title),
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  })).filePath;
  if (!path) return false;
  if (!/\.md$/i.test(path)) throw new Error('Invalid export destination');
  await writeDocument(path, document.markdown, current);
  return true;
}
