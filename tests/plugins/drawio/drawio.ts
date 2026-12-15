import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { checkUpdate } from '../../../plugins/extensions/drawio/editing.js';

export const diagramTools = ['create_diagram', 'read_diagram', 'update_diagram'];

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
  capture(name: string): Promise<void>;
  directory: string;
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
  await check('home composer available', "q('#composer-add:enabled') && !root");
  await click('#composer-add');
  await check('new diagram available from plus menu', "q('.composer-add-menu #draw-new:enabled')");
  await click('#draw-new');
  await check('idle drawing editor', "q('#drawio-canvas[data-ready=true]')", 30000);
  const open = async () => {
    await click('#drawio-open');
    await check('active local diagram', "q('#drawio-canvas[data-ready=true] strong')?.textContent.includes('diagram')");
  };
  await open();
  for (const [index, mode] of ['deny-read', 'stale', 'apply'].entries()) {
    await send('修改当前采购图');
    await check('consent to share diagram', "q('#approval-path')?.textContent.includes('读取画布') && " +
      "q('#drawio-canvas iframe')?.checkVisibility() && q('#allow-once:enabled')?.checkVisibility() && " +
      "q('#approval-label svg[data-app-icon=drawio]')");
    await click(mode === 'deny-read' ? '#deny-once' : '#allow-once');
    if (mode !== 'deny-read') {
      await check('separate replace consent', "q('#approval-path')?.textContent.includes('替换画布') && " +
        "q('#approval-content').textContent.includes('采购复核流程')");
      if (mode === 'stale') {
        // Replacing a document must invalidate the ticket even for the same file.
        await click('#drawio-close');
        await check('old canvas closed and Draw.io available in the workspace',
          "!q('#drawio-canvas') && q('#open-drawio:enabled')?.checkVisibility()");
        await click('#open-drawio');
        await check('new canvas mounted', "q('#drawio-canvas[data-ready=true]')", 30000);
        await open();
      } else await capture('desktop-drawio-approval.png');
      await click('#allow-once');
    }
    await reply(index + 1);
    const result = (await state()).messages.at(-2);
    assert.equal(result?.toolName, mode === 'deny-read' ? 'read_diagram' : 'update_diagram');
    assert.equal(!!result?.isError, mode !== 'apply');
    assert.equal(!!result?.diagramXml, mode === 'apply');
    assert.equal(diagram(), original);
  }
  await check('assistant revision unsaved', "q('#drawio-canvas[data-dirty=true] #drawio-revert') && q('[data-diagram-id]')");
  await capture('desktop-drawio-updated.png');
  await click('#drawio-save');
  await check('persist updated graph', "q('#drawio-canvas[data-dirty=false][data-drawio-saved=drawio]')");
  assert.ok(diagram().includes('采购复核流程'));
  await click('#drawio-close');
  await click('#new-session');
  await check('leave diagram session', "q('#prompt:enabled') && !root && !q('#drawio-canvas')");
}
