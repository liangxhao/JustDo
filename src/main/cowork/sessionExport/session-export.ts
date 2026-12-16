import { type BrowserWindow, dialog } from 'electron';

import type { SessionDiagnostics } from '../../../shared/protocol.js';
import { type SessionExportDocument, SessionExportFormat } from '../../../shared/cowork/session-export.js';
import { writeDocument } from '../../storage/replace-file.js';
import { materializeSessionDiagrams } from './session-diagram.js';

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

async function saveDocument(win: BrowserWindow, defaultPath: string, filter: { name: string; extensions: string[] },
  content: string | (() => Promise<string>), current: () => boolean) {
  if (!current()) throw new Error('Conversation changed');
  const path = (await dialog.showSaveDialog(win, { defaultPath, filters: [filter] })).filePath;
  if (!path) return false;
  if (!path.toLowerCase().endsWith('.' + filter.extensions[0])) throw new Error('Invalid export destination');
  await writeDocument(path, typeof content === 'string' ? content : await content(), current);
  return true;
}

export function saveConversation(win: BrowserWindow, document: SessionExportDocument, current: () => boolean) {
  const filter = filters[document.format];
  const diagrams = document.format === SessionExportFormat.Html ? document.diagrams : undefined;
  const content = diagrams?.length ? () => materializeSessionDiagrams(win, document.content, diagrams, current) : document.content;
  return saveDocument(win, filename(document.displayTitle, filter.extensions[0]), filter, content, current);
}

export function diagnosticSummary(sessionId: string, data: SessionDiagnostics) {
  return { sessionId, status: data.status ?? 'inactive', permissionMode: data.permissionMode, awaiting: data.awaiting,
    inputs: data.inputs, replies: data.replies, toolCalls: data.toolCalls, toolFailures: data.toolFailures, lastTurn: data.lastTurn };
}

export function saveDiagnosticLog(win: BrowserWindow, sessionId: string, data: SessionDiagnostics, current: () => boolean) {
  if (!data.log) throw new Error('Runtime log unavailable');
  const content = JSON.stringify({
    schemaVersion: 1, capturedAt: new Date().toISOString(), ...diagnosticSummary(sessionId, data),
    eventsOmitted: data.log.omitted, events: data.log.events,
  }, null, 2) + '\n';
  const filename = 'Session diagnostics - ' + sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 90) + '.json';
  return saveDocument(win, filename, { name: 'JSON', extensions: ['json'] }, content, current);
}
