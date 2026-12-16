import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { app, dialog, type BrowserWindow } from 'electron';

import { exportConversation } from '../../src/host/session/session-export.js';
import { saveConversation } from '../../src/main/cowork/sessionExport/session-export.js';
import { SessionExportFormat } from '../../src/shared/cowork/session-export.js';
import { Phase } from '../../src/shared/protocol.js';

export async function verifySessionExportDiagram(owner: BrowserWindow, directory: string) {
  const text = '~~~mermaid\nflowchart TD\nA[Start] --> B[Done]\n~~~\n\n' +
    '~~~mermaid\ninvalid graph syntax\n~~~';
  const document = await exportConversation('Mermaid export', [
    { id: 'diagram-export', role: 'assistant', phase: Phase.Completed, text },
  ], 'en', SessionExportFormat.Html);
  assert.equal(document.diagrams?.length, 2);
  const workers: BrowserWindow[] = [];
  const created = (_event: Electron.Event, worker: BrowserWindow) => { workers.push(worker); };
  const originalPicker = dialog.showSaveDialog;
  app.on('browser-window-created', created);
  try {
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' });
    assert.equal(await saveConversation(owner, document, () => true), false);
    assert.equal(workers.length, 0, 'canceling should skip diagram rendering');

    const path = resolve(directory, 'mermaid-session-export.html');
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
    assert.equal(await saveConversation(owner, document, () => true), true);
    assert.equal(workers.length, 1);
    assert.equal(workers[0].isDestroyed(), true);
    const html = readFileSync(path, 'utf8');
    const data = html.match(/src="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)" alt="Mermaid"/u)?.[1];
    assert.ok(data, 'expected an offline static diagram image inside the document');
    const svg = Buffer.from(data, 'base64').toString('utf8');
    assert.ok(svg.startsWith('<svg') && svg.includes('Start') && svg.includes('Done'));
    assert.ok(!/<(?:script|foreignObject)\b/iu.test(svg));
    assert.ok(html.includes('<details class="diagram-source"><summary>View Mermaid source'));
    assert.ok(html.includes('<details class="diagram-source" open><summary>View Mermaid source'));
    assert.ok(html.replace(/<[^>]+>/gu, '').includes('invalid graph syntax'));
    assert.ok(!html.includes('data-export-diagram='));
  } finally {
    dialog.showSaveDialog = originalPicker;
    app.removeListener('browser-window-created', created);
  }
}
