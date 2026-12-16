import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BrowserWindow, WebContentsView, webContents, type WebContents, type WebFrameMain } from 'electron';

import { checkUpdate } from '../../../plugins/extensions/drawio/editing.js';
import { showLauncher } from '../../workspace-window/panel.js';

export const diagramTools = ['create_diagram', 'read_diagram', 'update_diagram'];
export const largeDiagramName = '大型流程.drawio';
const initialLabel = '采购审批流程';
const updatedLabel = '采购复核流程';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  capture(name: string): Promise<void>;
  directory: string;
}

type NativeDrawing = { view: WebContentsView; page: WebContents; guest: WebFrameMain; canvas: WebFrameMain };

async function until<T>(step: string, observe: () => T | Promise<T>, timeout = 15000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await observe();
    if (value) return value;
    await delay(70);
  } while (Date.now() < deadline);
  throw new Error('Timeout during ' + step);
}

export function nativeDrawing(title: string, label?: string) {
  return until<NativeDrawing | undefined>('native Draw.io editor ' + title, async () => {
    const live = new Set(webContents.getAllWebContents().map(contents => contents.id));
    for (const win of BrowserWindow.getAllWindows()) {
      for (const view of win.contentView.children) {
        if (!(view instanceof WebContentsView) || !view.getVisible()) continue;
        const page = view.webContents;
        if (!page || page.isDestroyed() || !live.has(page.id)) continue;
        const guest = page.mainFrame.frames[0];
        const canvas = guest?.frames.find(frame => /\/editor\/index\.html(?:[?#]|$)/.test(frame.url));
        if (!guest || !canvas) continue;
        const ready = await guest.executeJavaScript(`
          document.querySelector('#title')?.textContent === ${JSON.stringify(title)} &&
            !!document.querySelector('#editor') && !!document.querySelector('#save:enabled')
        `).catch(() => false);
        if (ready && (!label || await canvas.executeJavaScript(
          `document.body?.textContent.includes(${JSON.stringify(label)})`,
        ).catch(() => false))) return { view, page, guest, canvas };
      }
    }
  }, 35000);
}

async function editorClick(editor: NativeDrawing, id: 'open' | 'save' | 'png' | 'svg') {
  const selector = '#' + id + ':enabled';
  await until('enabled Draw.io action ' + id, () => editor.guest.executeJavaScript(
    `document.querySelector(${JSON.stringify(selector)})?.checkVisibility() === true`,
  ));
  await editor.guest.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).click();void 0`, true);
}

export function writeLargeDrawingFixture(folder: string) {
  const path = resolve(folder, largeDiagramName);
  const xml = readFileSync(resolve(__dirname, '../plugins/extensions/drawio/tests/fixture.xml'), 'utf8')
    .replace('<root>', '<root><!--' + 'x'.repeat(4 * 1024 * 1024) + '-->')
    .replace(initialLabel, '大图编辑验证');
  assert.ok(Buffer.byteLength(xml) > 4 * 1024 * 1024);
  writeFileSync(path, xml);
}

export async function verifyLargeDrawingFile({ click, check }: Pick<Harness, 'click' | 'check'>) {
  const entry = '[data-file="' + largeDiagramName + '"]';
  await check('large Draw.io workspace file is visible', `q(${JSON.stringify(entry)})?.checkVisibility()`);
  await click(entry);
  const current = await nativeDrawing('大型流程', '大图编辑验证');
  assert.ok(current);
  assert.equal(await current.guest.executeJavaScript('self.origin'), 'null');
  assert.equal(await current.guest.executeJavaScript("typeof require + typeof window.harness"), 'undefinedundefined');
  const selected = '[data-file-tab="' + largeDiagramName + '"][data-selected=true]';
  await check('large Draw.io file tab remains selected and editable', `q(${JSON.stringify(selected)})?.checkVisibility()`);
}

export async function verifyCreatedDrawing({ run, click, check, capture, directory }: Harness) {
  await check('Draw.io opens inline after create_diagram', "q('[data-message-app]')?.checkVisibility()");
  await run("void q('[data-message-app]').scrollIntoView({block:'center'})");
  await check('Draw.io MCP view mounts in the tool result', "q('[data-message-app] .mcp-ui-viewport[data-status=ready]')?.checkVisibility()");
  const message = await nativeDrawing('采购', initialLabel);
  assert.ok(message);
  await capture('desktop-drawio.png');
  for (const [button, ext] of [['save', 'drawio'], ['svg', 'svg'], ['png', 'png']] as const) {
    const path = resolve(directory, 'diagram.' + ext);
    if (existsSync(path)) unlinkSync(path);
    await editorClick(message, button);
    await until('Draw.io export ' + ext, () => existsSync(path) && statSync(path).size > 0, 20000);
  }
  const diagram = resolve(directory, 'diagram.drawio');
  assert.ok(readFileSync(diagram, 'utf8').includes(initialLabel));
  await showLauncher({ run, click, check });
  await click('#open-drawio');
  const blank = await nativeDrawing('Draw.io');
  assert.ok(blank);
  assert.notEqual(blank.page, message.page);
  await editorClick(blank, 'open');
  const reopened = await nativeDrawing('diagram', initialLabel);
  assert.ok(reopened);
  assert.equal(reopened.guest, blank.guest);
  await editorClick(reopened, 'save');
  await until('save reopened Draw.io file', () => reopened.guest.executeJavaScript(
    "document.querySelector('#status')?.textContent === '已保存' && !!document.querySelector('#save:enabled')",
  ));
  assert.ok(readFileSync(diagram, 'utf8').includes(initialLabel));
  await click('#panel-close');
  await until('manual Draw.io tab closes its native page', () => reopened.page.isDestroyed());
}

export function reviseDiagram(content: unknown) {
  const raw = Array.isArray(content) ? content.find(part => part.type === 'text')?.text : content;
  if (typeof raw !== 'string') return;
  try {
    const { version, xml } = JSON.parse(raw);
    if (typeof version !== 'string' || typeof xml !== 'string' || !xml.includes('采购审批流程')) return;
    return { version, xml: xml.replace('采购审批流程', '采购复核流程'), summary: '将标题更改为采购复核流程' };
  } catch { /* A failed or declined read has no diagram. */ }
}

export async function verifyDrawing({ run, click, check, send, reply, capture, directory }: Harness) {
  const diagram = () => readFileSync(resolve(directory, 'diagram.drawio'), 'utf8');
  const original = diagram();
  const verifyXml = (xml: string) => checkUpdate({ version: 'existing-version', summary: 'Update label', xml });
  assert.equal(verifyXml(original).xml, original);
  assert.throws(() => verifyXml(original.replace('</root>', '</other>')), /Invalid diagram XML/);
  assert.throws(() => verifyXml('<mxfile><diagram>compressed page</diagram></mxfile>'), /complete uncompressed diagram/);
  assert.throws(() => verifyXml('<mxGraphModel><root><mxCell id="0"/></root></mxGraphModel>'), /complete uncompressed diagram/);
  const state = () => run<Snapshot>('window.harness.state()');
  await check('home composer available', "q('#prompt:enabled') && !root");
  await showLauncher({ run, click, check });
  await click('#open-drawio:enabled');
  const open = async () => {
    const blank = await nativeDrawing('Draw.io');
    assert.ok(blank);
    await editorClick(blank, 'open');
    const opened = await nativeDrawing('diagram', initialLabel);
    assert.ok(opened);
    return opened;
  };
  let current = await open();
  for (const [index, mode] of ['deny-read', 'stale', 'apply'].entries()) {
    await send('修改当前采购图');
    await check('consent to share diagram', "q('#approval-path')?.textContent.includes('读取画布') && " +
      "q('#mcp-ui-viewport[data-status=ready]')?.checkVisibility() && q('#allow-once:enabled')?.checkVisibility() && " +
      "q('#approval-label svg[data-app-icon=drawio]')");
    await click(mode === 'deny-read' ? '#deny-once' : '#allow-once');
    if (mode !== 'deny-read') {
      await check('separate replace consent', "q('#approval-path')?.textContent.includes('替换画布') && " +
        "q('#approval-content').textContent.includes('采购复核流程')");
      if (mode === 'stale') {
        // Replacing a document must invalidate the ticket even for the same file.
        const old = current;
        await click('#panel-close');
        await until('old canvas closed', () => old.page.isDestroyed());
        await showLauncher({ run, click, check });
        await click('#open-drawio:enabled');
        current = await open();
      } else await capture('desktop-drawio-approval.png');
      await click('#allow-once');
    }
    await reply(index + 1);
    const result = (await state()).messages.at(-2);
    assert.equal(result?.toolName, mode === 'deny-read' ? 'read_diagram' : 'update_diagram');
    assert.equal(!!result?.isError, mode !== 'apply');
    assert.equal(!!result?.mcpView, mode === 'apply');
    assert.equal(diagram(), original);
  }
  await until('assistant revision unsaved', async () => await current.guest.executeJavaScript(
    "document.querySelector('#status')?.textContent.includes('尚未保存') && document.querySelector('#undo')?.checkVisibility()",
  ) && await current.canvas.executeJavaScript(`document.body?.textContent.includes(${JSON.stringify(updatedLabel)})`));
  await capture('desktop-drawio-updated.png');
  await click('[data-testid=toggle-workspace]');
  await until('hide dirty native editor', () => !current.view.getVisible());
  assert.equal(current.page.isDestroyed(), false);
  await click('[data-testid=toggle-workspace]');
  const restored = await nativeDrawing('diagram', updatedLabel);
  assert.ok(restored);
  assert.equal(restored.view, current.view);
  assert.equal(restored.guest, current.guest);
  assert.equal(restored.canvas, current.canvas);
  assert.equal(diagram(), original);
  const owner = (await state()).sessionId;
  await click('#new-session');
  await check('leave the session with its dirty drawing kept open', `q('#prompt:enabled') && !root &&
    (await window.harness.state()).sessionId !== ${JSON.stringify(owner)}`);
  await until('dirty editor is hidden in another conversation', () => !restored.view.getVisible());
  assert.equal(restored.page.isDestroyed(), false);
  await click('[data-session-id="' + owner + '"]');
  await check('return to the drawing owner', `(await window.harness.state()).sessionId === ${JSON.stringify(owner)}`);
  const returned = await nativeDrawing('diagram', updatedLabel);
  assert.ok(returned);
  assert.equal(returned.view, restored.view);
  assert.equal(returned.guest, restored.guest);
  assert.equal(returned.canvas, restored.canvas);
  assert.equal(diagram(), original);
  await editorClick(returned, 'save');
  await until('persist updated Draw.io graph', async () => diagram().includes(updatedLabel) &&
    await returned.guest.executeJavaScript("document.querySelector('#status')?.textContent === '已保存'"));
  await click('#panel-close');
  await click('#new-session');
  await check('leave diagram session', "q('#prompt:enabled') && !root");
}
