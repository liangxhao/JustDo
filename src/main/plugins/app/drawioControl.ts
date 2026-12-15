import { randomUUID } from 'node:crypto';
import type { BrowserWindow } from 'electron';

import { validateDiagram } from '../../../../plugins/extensions/drawio/editor-resource.mjs';
import type { CanvasReply, CanvasRequest, CanvasView } from '../../../../plugins/extensions/drawio/contracts.js';
import { type CanvasAction, checkUpdate } from '../../../../plugins/extensions/drawio/editing.js';
import { CanvasChannel } from '../../../shared/plugins/app/drawio-channels.js';

type Owner = { sessionId: string; runId: string };
type Read = Owner & { view: CanvasView; version: string };
type Proposal = Read & { id: string; action: CanvasAction };
type Listen = (channel: string, handler: (id: unknown, reply: unknown) => unknown) => void;

function same(view: CanvasView, expected: CanvasView) {
  return view.canvasId === expected.canvasId && view.revision === expected.revision && view.title === expected.title;
}

// Only the title and revision cross IPC before consent. The version is a
// single-use reference to the approved editor snapshot, not a file path.
export function drawingControl(win: BrowserWindow, listen: Listen, language: () => string) {
  let read: Read | undefined;
  let proposal: Proposal | undefined;
  let pending: { id: string; expiresAt: number; canCommit: boolean; finish(reply?: unknown): void } | undefined;
  const invalid = () => new Error('Unavailable or changed diagram');

  function reset() {
    pending?.finish();
    proposal = undefined;
    read = undefined;
  }

  listen(CanvasChannel.Reply, (id, value) => {
    if (pending && id === pending.id) pending.finish(value);
  });

  // The initial delivery only checks the frame. Issue one short-lived commit
  // grant after the editor acknowledges readiness, never after stop or reset.
  listen(CanvasChannel.Commit, id => {
    if (!pending?.canCommit || pending.id !== id || Date.now() >= pending.expiresAt) return 0;
    pending.canCommit = false;
    return Math.min(pending.expiresAt, Date.now() + 750);
  });

  function request(owner: Owner, action: { action: 'inspect' } |
    { action: 'read'; view: CanvasView; version: string } |
    { action: 'replace'; view: CanvasView; version: string; xml: string }) {
    if (pending || win.isDestroyed()) throw invalid();
    const id = randomUUID();
    return new Promise<CanvasReply>((resolve, reject) => {
      function finish(value?: unknown) {
        if (pending?.id !== id) return;
        const uncommitted = pending.canCommit;
        pending = undefined;
        clearTimeout(timer);
        const reply = value as CanvasReply;
        if (uncommitted || typeof reply?.canvasId !== 'string' || !reply.canvasId || !Number.isSafeInteger(reply.revision) ||
            typeof reply.title !== 'string' || ('view' in action && reply.canvasId !== action.view.canvasId))
          reject(invalid());
        else resolve(reply);
      }
      const timer = setTimeout(finish, 8000);
      const expiresAt = Date.now() + 7000;
      pending = { id, finish, expiresAt, canCommit: action.action === 'replace' };
      win.webContents.send(CanvasChannel.Request, {
        id, expiresAt, sessionId: owner.sessionId, runId: owner.runId, ...action,
      } satisfies CanvasRequest);
    });
  }

  async function prepare(raw: unknown, owner: Owner) {
    if (pending || proposal) throw invalid();
    const action: CanvasAction = (raw as CanvasAction)?.action === 'read' ? { action: 'read' } : checkUpdate(raw);
    if (action.action === 'replace' && (!read || action.version !== read.version ||
        owner.runId !== read.runId || owner.sessionId !== read.sessionId)) throw invalid();
    const view = await request(owner, { action: 'inspect' });
    if (action.action === 'replace' && (!read || !same(view, read.view))) throw invalid();
    const id = randomUUID();
    const zh = language() === 'zh';
    const path = (action.action === 'read' ? (zh ? '读取画布' : 'Read canvas') :
      (zh ? '替换画布' : 'Replace canvas')) + ' · ' + view.title;
    const content = action.action === 'read'
      ? (zh ? '读取所有页面，包括未保存的编辑。' : 'Read every page, including unsaved edits.')
      : action.summary + '\n\n' + action.xml;
    proposal = { sessionId: owner.sessionId, runId: owner.runId, id, view, action,
      version: action.action === 'read' ? randomUUID() : action.version };
    return { id, path, content };
  }

  async function execute(id: string) {
    if (!proposal || proposal.id !== id) throw invalid();
    const current = proposal;
    const { action, view, version, sessionId, runId } = current;
    proposal = undefined;
    read = undefined;
    if (action.action === 'read') {
      const result = await request(current, { action: 'read', view, version });
      const { xml } = validateDiagram({ xml: result.xml });
      read = { version, sessionId, runId, view: {
        canvasId: result.canvasId, title: result.title, revision: result.revision,
      } };
      return { text: JSON.stringify({ version, xml }) };
    }
    await request(current, { action: 'replace', view, version, xml: action.xml });
    return { text: language() === 'zh' ? '已更新画布 · 未保存' : 'Canvas updated · Unsaved' };
  }

  function cancel(id: string) {
    if (proposal?.id === id) reset();
  }
  return { prepare, execute, reset, cancel };
}
