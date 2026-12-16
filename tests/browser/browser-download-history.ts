import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { app, BrowserWindow } from 'electron';

import { connectBrowser } from '../../src/main/browser/browser.js';
import { readBrowserDownloadHistory } from '../../src/main/browser/downloads/browser-download-history.js';
import { BrowserChannel, type BrowserState } from '../../src/shared/browser/browser.js';

const contents = 'download survives a browser restart';
async function verify() {
  await app.whenReady();
  const directory = resolve(app.getPath('userData'), 'browser');
  mkdirSync(directory, { recursive: true });
  const historyFile = resolve(directory, 'browser-download-history.json');
  const host = new BrowserWindow({ show: false });
  const handlers = new Map<string, (value: unknown, extra: unknown) => unknown>();
  const browser = connectBrowser(host, (channel, handler) => { handlers.set(channel, handler); },
    directory, true, () => 'en', () => 3, async () => undefined, () => {});
  browser.sync('download-history-fixture');
  const snapshot = () => handlers.get(BrowserChannel.State)?.(undefined, undefined) as BrowserState;

  try {
    if (process.argv.includes('--check-download-history')) {
      const [download] = snapshot().downloads;
      assert.ok(download && download.status === 'completed' && download.fileAvailable);
      assert.equal(download.filename, 'survives.txt');
      const stored = readBrowserDownloadHistory(historyFile).get(download.id);
      assert.ok(stored?.path);
      assert.equal(await handlers.get(BrowserChannel.Download)?.(download.id, 'delete'), true);
      assert.deepEqual(snapshot().downloads, []);
      assert.equal(readBrowserDownloadHistory(historyFile).size, 0);
      assert.equal(readFileSync(stored.path, 'utf8'), contents);
      return;
    }

    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename=survives.txt' }).end(contents);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      assert.ok(await handlers.get(BrowserChannel.Open)?.('http://127.0.0.1:' + address.port + '/download', undefined));
      const deadline = Date.now() + 4500;
      do {
        const saved = [...readBrowserDownloadHistory(historyFile).values()][0];
        if (saved?.view.status === 'completed' && saved.path) return;
        await delay(30);
      } while (Date.now() < deadline);
      assert.fail('the browser did not commit its completed download');
    } finally {
      server.closeAllConnections();
      server.close();
    }
  } finally {
    host.destroy();
  }
}

void verify().then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
