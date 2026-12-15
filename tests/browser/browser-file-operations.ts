import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { app, BrowserWindow, session } from 'electron';

import {
  claimBrowserFileDownload, downloadBrowserFile, printBrowserPdf, runArmedBrowserUpload, uploadBrowserFiles,
} from '../../src/main/browser/agent/browser-file-operations.js';
import { createBrowserWorkspaceFiles } from '../../src/main/browser/agent/browser-workspace-files.js';
import { pageTask, type PageTask } from '../../src/main/browser/agent/browser-page.js';

async function verify() {
  await app.whenReady();
  const server = createServer((req, res) => {
    if (req.url === '/download') {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename=fixture.txt',
      }).end('managed download fixture');
      return;
    }
    if (req.url === '/slow') {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename=slow.txt',
      }).write(Buffer.alloc(16_384, 65));
      const timer = setTimeout(() => res.end('late bytes'), 5000);
      res.once('close', () => clearTimeout(timer));
      return;
    }
    if (req.url === '/frame') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<input id="frame-file" type="file">');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(
      '<h1>Printable page fixture</h1><input hidden id="direct" type="file"><iframe src="/frame"></iframe>' +
      '<button id="chooser" onclick="openChooser()">Choose</button><button id="export" onclick="saveBlob()">Export</button>' +
      '<script>function openChooser() {' +
      'document.getElementById("chosen")?.remove();' +
      'const input = Object.assign(document.createElement("input"), {id:"chosen",type:"file",hidden:true});' +
      'document.body.append(input);input.click();} function saveBlob() {' +
      'const blob = new Blob(["client export fixture"], {type:"text/plain"});' +
      'const link = Object.assign(document.createElement("a"), {href:URL.createObjectURL(blob),download:"export.txt"});' +
      'document.body.append(link);link.click();}</script>',
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port;
  const profile = session.fromPartition('browser-file-operations-probe');
  const win = new BrowserWindow({ show: false, webPreferences: { session: profile, sandbox: true } });
  const another = new BrowserWindow({ show: false, webPreferences: { session: profile, sandbox: true } });
  const page = win.webContents;
  const root = app.getPath('userData');
  let current = true;
  const accepted = new Set<number>();
  let blockedWrongSource!: () => void;
  const blocked = new Promise<void>(resolve => { blockedWrongSource = resolve; });
  profile.on('will-download', (event, item, source) => {
    if (claimBrowserFileDownload(event, item, source)) {
      assert.equal(claimBrowserFileDownload(event, item, source), true);
      accepted.add(source.id);
    } else {
      event.preventDefault();
      if (source === another.webContents) blockedWrongSource();
    }
  });
  try {
    await page.loadURL(url);
    await another.webContents.loadURL(url);
    const files = createBrowserWorkspaceFiles({ workspace: root, current: () => current, canWrite: true });
    const context = { page, current: () => current && !page.isDestroyed() && page.getURL() === url + '/' };
    const click = (selector: string) => () => page.executeJavaScriptInIsolatedWorld(1002, [{
      code: 'document.querySelector(' + JSON.stringify(selector) + ').click()',
    }], true).then(() => {});

    const pdf = await printBrowserPdf(context, files.prepareOutput('page.pdf', 'page.pdf'));
    assert.equal(pdf.path, 'page.pdf');
    assert.equal(readFileSync(join(root, pdf.path)).subarray(0, 5).toString(), '%PDF-');

    const direct = await downloadBrowserFile(context, files.prepareOutput('explicit.txt', 'download.txt'),
      { url: url + '/download', timeoutMs: 5000 });
    assert.equal(direct.state, 'completed');
    assert.equal(direct.path, 'explicit.txt');
    assert.equal(readFileSync(join(root, 'explicit.txt'), 'utf8'), 'managed download fixture');

    const download = downloadBrowserFile(context, files.prepareOutput(undefined, 'future.txt'), { timeoutMs: 5000 });
    another.webContents.downloadURL(url + '/download');
    await blocked;
    page.downloadURL(url + '/download');
    const waited = await download;
    assert.equal(waited.state, 'completed');
    assert.equal(waited.path, '.agent-tasks/browser-artifacts/future.txt');
    assert.deepEqual([...accepted], [page.id]);

    await assert.rejects(downloadBrowserFile(context, files.prepareOutput('invalid.txt', 'download.txt'),
      { url: 'http://169.254.169.254/', timeoutMs: 100 }), { code: 'BROWSER_FILE_UNAVAILABLE' });
    assert.equal(existsSync(join(root, 'invalid.txt')), false);

    const controller = new AbortController();
    const claimed = once(profile, 'will-download');
    const slow = downloadBrowserFile({ ...context, signal: controller.signal }, files.prepareOutput('slow.txt', 'download.txt'),
      { url: url + '/slow', timeoutMs: 5000 });
    const [, item] = await claimed;
    const stopped = once(item, 'done');
    controller.abort();
    await assert.rejects(slow, { code: 'TOOL_OUTCOME_UNKNOWN' });
    assert.equal((await stopped)[1], 'cancelled');
    assert.equal(existsSync(join(root, 'slow.txt')), false);
    assert.equal(readdirSync(root).some(name => name.startsWith('.browser-artifact-')), false);

    const blob = await downloadBrowserFile(context, files.prepareOutput('blob.txt', 'download.txt'),
      { trigger: click('#export'), timeoutMs: 5000 });
    assert.equal(blob.state, 'completed');
    assert.equal(readFileSync(join(root, 'blob.txt'), 'utf8'), 'client export fixture');

    writeFileSync(join(root, 'upload.txt'), 'approved upload fixture');
    const inputs = files.prepareInputs(['upload.txt']);
    const directUpload = await uploadBrowserFiles(context, inputs, { element: '#direct' });
    assert.equal(directUpload.completed, true);
    assert.equal(await page.executeJavaScript('document.querySelector("#direct").files[0].text()'), 'approved upload fixture');

    writeFileSync(join(root, 'another.txt'), 'second upload fixture');
    const multiple = files.prepareInputs(['upload.txt', 'another.txt']);
    await assert.rejects(uploadBrowserFiles(context, multiple, { element: '#direct' }), { code: 'BROWSER_FILE_UNAVAILABLE' });
    assert.equal(await page.executeJavaScript('document.querySelector("#direct").files[0].name'), 'upload.txt');

    const frameUpload = await uploadBrowserFiles(context, inputs, { element: '#frame-file', frame: 'iframe' });
    assert.equal(frameUpload.completed, true);
    assert.equal(await page.executeJavaScript('document.querySelector("iframe").contentDocument.querySelector("#frame-file").files[0].name'), 'upload.txt');

    const chooser = await uploadBrowserFiles(context, inputs, { trigger: click('#chooser') });
    assert.equal(chooser.completed, true);
    assert.equal(await page.executeJavaScript('document.querySelector("#chosen").files[0].text()'), 'approved upload fixture');

    const armed = await uploadBrowserFiles(context, inputs, {});
    assert.equal(armed.armed, true);
    assert.equal(armed.completed, false);
    assert.equal(page.debugger.isAttached(), false);
    assert.equal((await runArmedBrowserUpload(context, click('#chooser')))?.completed, true);
    assert.equal(await runArmedBrowserUpload(context, click('#chooser')), undefined);

    const scope = new AbortController();
    await uploadBrowserFiles({ ...context, signal: scope.signal }, inputs, {});
    scope.abort();
    let dispatched = false;
    assert.equal(await runArmedBrowserUpload(context, async () => { dispatched = true; }), undefined);
    assert.equal(dispatched, false);

    await page.executeJavaScript('Object.assign(document.querySelector("#direct"), { hidden: false }).setAttribute("aria-label", "Snapshot file fixture")');
    const task: PageTask = {
      id: randomUUID(), scope: randomUUID(), url: page.getURL(), request: { action: 'snapshot' },
      approved: false, testing: true, workspaceFiles: true, expires: Date.now() + 5000,
    };
    const snapshot = (approved: boolean) => page.executeJavaScriptInIsolatedWorld(1002, [{
      code: '(' + pageTask.toString() + ')(' + JSON.stringify({ ...task, approved }) + ')',
    }]);
    await snapshot(false);
    const { controls } = JSON.parse(await snapshot(true)) as {
      controls: { kind: string; label: string; ref: string }[];
    };
    const snapshotInput = controls.find(control => control.kind === 'file' && control.label === 'Snapshot file fixture');
    assert.ok(snapshotInput);
    const selected = await uploadBrowserFiles(context, inputs, {
      fileInputRef: { scope: task.scope, ref: snapshotInput.ref, url: task.url, testing: true },
    });
    assert.equal(selected.completed, true);
    assert.equal(await page.executeJavaScript('document.querySelector("#direct").files[0].name'), 'upload.txt');
    await page.executeJavaScript('document.querySelector("#direct").replaceWith(document.querySelector("#direct").cloneNode())');
    await assert.rejects(uploadBrowserFiles(context, inputs, {
      fileInputRef: { scope: task.scope, ref: snapshotInput.ref, url: task.url, testing: true },
    }), { code: 'BROWSER_NOT_DISPATCHED' });

    await uploadBrowserFiles(context, inputs, {});
    writeFileSync(join(root, 'upload.txt'), 'the original approved file has been replaced');
    await assert.rejects(runArmedBrowserUpload(context, async () => { dispatched = true; }), {
      code: 'BROWSER_FILE_CONTEXT_CHANGED',
    });
    assert.equal(dispatched, false);

    const expired = files.prepareOutput('expired.pdf', 'page.pdf');
    current = false;
    await assert.rejects(printBrowserPdf(context, expired), { code: 'BROWSER_NOT_DISPATCHED' });
    await assert.rejects(uploadBrowserFiles(context, inputs, { element: '#direct' }), { code: 'BROWSER_NOT_DISPATCHED' });
  } finally {
    win.destroy();
    another.destroy();
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

app.on('window-all-closed', () => {});
void verify().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
