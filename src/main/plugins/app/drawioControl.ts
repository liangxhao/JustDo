import { randomUUID } from 'node:crypto';

import {
  drawioApplyTool, drawioInspectTool, drawioSnapshotTool, type CanvasView,
} from '../../../../plugins/extensions/drawio/contracts.js';
import { validateDiagram } from '../../../../plugins/extensions/drawio/editor-resource.mjs';
import { type CanvasAction, checkUpdate } from '../../../../plugins/extensions/drawio/editing.js';
import type { BrowserToolResult } from '../../../shared/protocol.js';

type Owner = { sessionId: string; runId: string };
type Read = Owner & { view: CanvasView; version: string };
type Proposal = Read & { id: string; action: CanvasAction };
type Call = (owner: Owner, name: string, args: object, deadline: number, signal: AbortSignal) => Promise<unknown>;

const invalid = () => new Error('Unavailable or changed diagram');

function canvas(value: unknown) {
  const result = value as Partial<CanvasView> & { xml?: unknown } | undefined;
  if (typeof result?.canvasId !== 'string' || !result.canvasId || result.canvasId.length > 128 ||
      typeof result.title !== 'string' || result.title.length > 160 || typeof result.revision !== 'number' ||
      !Number.isSafeInteger(result.revision) || result.revision < 0 ||
      (result.diagramId !== undefined && (typeof result.diagramId !== 'string' || result.diagramId.length > 128))) throw invalid();
  const view: CanvasView = { canvasId: result.canvasId, revision: result.revision, title: result.title, diagramId: result.diagramId };
  return { view, xml: result.xml };
}

function sameIdentity(a: CanvasView, b: CanvasView) {
  return a.canvasId === b.canvasId && a.diagramId === b.diagramId && a.title === b.title;
}

function same(a: CanvasView, b: CanvasView) {
  return sameIdentity(a, b) && a.revision === b.revision;
}

// Only metadata crosses before consent. Both phases of replacement stay bound
// to the same editor, revision, run, and one-use approval.
export function drawingControl(call: Call, language: () => string) {
  let read: Read | undefined;
  let proposal: Proposal | undefined;
  let operation: AbortController | undefined;

  function reset() {
    operation?.abort();
    operation = undefined;
    proposal = undefined;
    read = undefined;
  }

  async function prepare(raw: unknown, owner: Owner) {
    if (operation || proposal) throw invalid();
    const action: CanvasAction = (raw as CanvasAction)?.action === 'read' ? { action: 'read' } : checkUpdate(raw);
    const saved = read;
    if (action.action === 'replace' && (!saved || saved.version !== action.version ||
        owner.runId !== saved.runId || owner.sessionId !== saved.sessionId)) throw invalid();
    const controller = new AbortController();
    operation = controller;
    try {
      const { view } = canvas(await call(owner, drawioInspectTool, saved && action.action === 'replace' ?
        { view: saved.view } : {}, Date.now() + 7000, controller.signal));
      if (controller.signal.aborted || action.action === 'replace' && (!saved || !same(view, saved.view))) throw invalid();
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
    } finally {
      if (operation === controller) operation = undefined;
    }
  }

  async function execute(id: string): Promise<BrowserToolResult> {
    if (!proposal || proposal.id !== id || operation) throw invalid();
    const approved = proposal;
    const { action, view, version, sessionId, runId } = approved;
    proposal = undefined;
    read = undefined;
    const controller = new AbortController();
    operation = controller;
    const expiresAt = Date.now() + 7000;
    const input = { id, view, version, expiresAt };
    try {
      if (action.action === 'read') {
        const result = canvas(await call(approved, drawioSnapshotTool, input, expiresAt, controller.signal));
        // The editor checks the exact starting revision and commits any active label edit before serializing.
        if (controller.signal.aborted || !sameIdentity(view, result.view) || result.view.revision < view.revision) throw invalid();
        const { xml } = validateDiagram({ xml: result.xml });
        read = { version, sessionId, runId, view: result.view };
        return { text: JSON.stringify({ version, xml }) };
      }
      const checked = canvas(await call(approved, drawioApplyTool, { ...input, phase: 'check' }, expiresAt, controller.signal));
      if (controller.signal.aborted || !same(view, checked.view)) throw invalid();
      const commit = Math.min(expiresAt, Date.now() + 750);
      const result = canvas(await call(approved, drawioApplyTool, { ...input, phase: 'replace', expiresAt: commit,
        xml: action.xml }, expiresAt, controller.signal));
      if (controller.signal.aborted || !sameIdentity(result.view, view) || result.view.revision !== view.revision + 1) throw invalid();
      const { diagramId, title, revision } = result.view;
      return { text: language() === 'zh' ? '已更新画布 · 未保存' : 'Canvas updated · Unsaved',
        ...(diagramId && { diagram: { diagramId, title, revision } }) };
    } finally {
      if (operation === controller) operation = undefined;
    }
  }

  function cancel(id: string) {
    if (proposal?.id === id) reset();
  }
  return { prepare, execute, reset, cancel };
}
