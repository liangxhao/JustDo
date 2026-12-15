import assert from 'node:assert/strict';

import { app, BrowserWindow } from 'electron';

import { clickBrowserCoordinates, dragBrowserPointer } from '../../src/main/browser/agent/browser-pointer.js';

const markup = `<!doctype html><style>
  body { margin: 0; }
  button { position: absolute; width: 80px; height: 50px; user-select: none; }
  #source { top: 20px; left: 20px; }
  #target { top: 160px; left: 220px; }
  #drag-source, #drop-target { position: absolute; top: 240px; width: 80px; height: 40px; }
  #drag-source { left: 20px; }
  #drop-target { left: 220px; }
</style>
<button id="source">Source</button><button id="target">Target</button>
<div draggable="true" id="drag-source">Drag source</div><div id="drop-target">Drop target</div>
<script>
  window.pointerEvents = [];
  document.getElementById('drag-source').addEventListener('dragstart', e => e.dataTransfer.setData('text/plain', 'source data'));
  document.getElementById('drop-target').addEventListener('dragover', e => e.preventDefault());
  document.getElementById('drop-target').addEventListener('drop', e => {
    e.preventDefault();
    window.dropValue = e.dataTransfer.getData('text/plain');
  });
  for (const name of ['pointerdown', 'pointermove', 'pointerup', 'click', 'dblclick', 'auxclick', 'dragstart', 'dragenter', 'dragover', 'drop', 'dragend']) {
    document.addEventListener(name, e => {
      window.pointerEvents.push({
        type: name, id: e.target.id, x: e.clientX, y: e.clientY, button: e.button,
        buttons: e.buttons, shift: e.shiftKey, trusted: e.isTrusted,
      });
      if (name === 'pointerdown' && window.revokePointer) console.log('revoke-pointer');
    });
  }
  document.addEventListener('contextmenu', e => e.preventDefault());
</script>`;

type PointerEventRecord = {
  type: string;
  id: string;
  x: number;
  y: number;
  button: number;
  buttons: number;
  shift: boolean;
  trusted: boolean;
};

async function verify() {
  await app.whenReady();
  const window = new BrowserWindow({ width: 520, height: 360, show: false, webPreferences: {
    offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false,
  } });
  const page = window.webContents;
  try {
    await page.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(markup));
    const context = { page, current: () => true };
    const start = { x: 60, y: 45 };
    const end = { x: 260, y: 185 };
    const events = (): Promise<PointerEventRecord[]> => page.executeJavaScript('window.pointerEvents.splice(0)');

    await assert.rejects(clickBrowserCoordinates(context, { x: 2000, y: 2000 }), { code: 'BROWSER_NOT_DISPATCHED' });
    await assert.rejects(clickBrowserCoordinates({ page, current: () => false }, start), { code: 'BROWSER_NOT_DISPATCHED' });
    assert.deepEqual(await events(), []);

    assert.deepEqual(await clickBrowserCoordinates(context, { ...start, doubleClick: true, modifiers: ['shift'] }),
      { clicked: start });
    const clicks = (await events()).filter(({ type }) => type === 'click' || type === 'dblclick');
    assert.deepEqual(clicks.map(({ type }) => type), ['click', 'click', 'dblclick']);
    assert.ok(clicks.every(e => e.id === 'source' && e.x === start.x && e.y === start.y && e.trusted && e.shift));

    await clickBrowserCoordinates(context, { ...end, button: 'right' });
    const right = (await events()).find(({ type }) => type === 'auxclick');
    assert.ok(right?.trusted && right.id === 'target' && right.button === 2);

    assert.deepEqual(await dragBrowserPointer(context, { start, end }), { dragged: { start, end } });
    const dragged = await events();
    assert.ok(dragged.some(e => e.type === 'pointerdown' && e.id === 'source' && e.buttons === 1 && e.trusted));
    assert.ok(dragged.some(e => e.type === 'pointermove' && e.x > start.x && e.x < end.x && e.buttons === 1 && e.trusted));
    assert.ok(dragged.some(e => e.type === 'pointerup' && e.id === 'target' && e.buttons === 0 && e.trusted));

    await dragBrowserPointer(context, { start: { x: 60, y: 255 }, end: { x: 260, y: 255 } });
    assert.equal(await page.executeJavaScript('window.dropValue'), 'source data', JSON.stringify(await events()));

    const abort = new AbortController();
    page.on('console-message', event => { if (event.message === 'revoke-pointer') abort.abort(); });
    await page.executeJavaScript('window.revokePointer = true');
    await assert.rejects(clickBrowserCoordinates({ ...context, signal: abort.signal }, { ...start, delayMs: 1000 }),
      { code: 'TOOL_OUTCOME_UNKNOWN' });
    const revoked = (await events()).filter(({ type }) => type !== 'pointermove');
    assert.deepEqual(revoked.map(({ type }) => type), ['pointerdown']);
  } finally {
    window.destroy();
  }
}

app.on('window-all-closed', () => {});
void verify().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
