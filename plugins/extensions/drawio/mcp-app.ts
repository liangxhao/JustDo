import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

import {
  McpUiSharedHeader, OpenedFileMethod, isMcpAppReadOnly, mcpAppHeaderCapability, readMcpAppSharedHeader,
} from '../../sdk/app-plugin-sdk/mcp-app.js';
import {
  drawioApplyTool, drawioInspectTool, drawioOpenFileMethod, drawioSnapshotTool, drawioStateNotification,
} from './contracts.js';
import { DRAWIO_FILE_MAX_BYTES, DRAWIO_XML_MAX_BYTES } from './file-contracts.mjs';

declare global {
  interface Window {
    DIAGRAM_ASSET_BASE: string;
  }
}

const blank = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
const openedFile = z.object({
  version: z.literal(1), name: z.string().max(255).regex(/^[^/\\\p{Cc}]+\.drawio$/iu),
  byteLength: z.int().positive().max(DRAWIO_FILE_MAX_BYTES), maxChunkBytes: z.int().positive().max(DRAWIO_FILE_MAX_BYTES),
});
const openedChunk = z.object({ bytes: z.instanceof(Uint8Array) });
const manualFile = openedFile.nullable();
const diagramResult = z.object({
  title: z.string().optional(), xml: z.string().optional(), diagramId: z.string().max(128).optional(),
});
const viewSchema = z.object({
  canvasId: z.string(), revision: z.int().nonnegative(), title: z.string(), diagramId: z.string().max(128).optional(),
}).strict();
const requestSchema = z.object({
  id: z.string().min(1).max(128), version: z.string().min(1).max(64), expiresAt: z.number().finite(), view: viewSchema,
}).strict();
const applySchema = z.discriminatedUnion('phase', [
  requestSchema.extend({ phase: z.literal('check') }),
  requestSchema.extend({ phase: z.literal('replace'), xml: z.string().min(1).max(DRAWIO_XML_MAX_BYTES) }),
]);

const base = new URL(window.DIAGRAM_ASSET_BASE);
const editor = document.querySelector<HTMLIFrameElement>('#editor')!;
const titleNode = document.querySelector<HTMLElement>('#title')!;
const status = document.querySelector<HTMLElement>('#status')!;
const saveButton = document.querySelector<HTMLButtonElement>('#save')!;
const openButton = document.querySelector<HTMLButtonElement>('#open')!;
const undoButton = document.querySelector<HTMLButtonElement>('#undo')!;
const undoDialog = document.querySelector<HTMLDialogElement>('#restore')!;
const restoreButton = document.querySelector<HTMLButtonElement>('#restore-diagram')!;
const cancelRestore = document.querySelector<HTMLButtonElement>('#restore-cancel')!;
const toolbar = document.querySelector<HTMLElement>('#toolbar')!;
const app = new App({ name: 'draw.io', version: '1.0.0' },
  { experimental: { [McpUiSharedHeader]: mcpAppHeaderCapability } }, { autoResize: false });
function identifier() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
}
const canvasId = identifier();
const copy = {
  zh: {
    untitled: '未命名图表', open: '打开', save: '保存', undo: '还原', loading: '正在加载离线编辑器…',
    opening: '正在打开图表…', openFailed: '无法打开图表。请关闭标签页，再重新打开文件。',
    dirty: '未保存', exporting: '正在导出…', saved: '已保存', failed: '操作失败，请重试。',
    updated: '助手已更新画布，尚未保存。', uncertain: '请确认画布是否已更新。必要时可还原。',
    restore: '还原到助手修改前的图表？之后的编辑将被替换。', confirm: '还原', cancel: '取消',
  },
  en: {
    untitled: 'Untitled diagram', open: 'Open', save: 'Save', undo: 'Restore', loading: 'Loading offline editor…',
    opening: 'Opening diagram…', openFailed: 'Could not open diagram. Close this tab and reopen the file.',
    dirty: 'Unsaved', exporting: 'Exporting…', saved: 'Saved', failed: 'The operation failed. Try again.',
    updated: 'Assistant changes are unsaved.', uncertain: 'Check the canvas for changes. You can restore the previous version.',
    restore: 'Restore the diagram from before the assistant edit? Subsequent edits will be replaced.',
    confirm: 'Restore', cancel: 'Cancel',
  },
};

let xml = blank;
let title = '';
let ready = false;
let loaded = false;
let connected = false;
let dirty = false;
let busy = false;
let disposed = false;
let appReadOnly = false;
let revision = 0;
let diagramId: string | undefined;
let lastState = '';
let backup: string | undefined;
let fileRead: AbortController | undefined;
let checked: { id: string; version: string; previous: string } | undefined;
let frameLoadDeadline: number | undefined;
let applyingReplacement = false;
let sourceFileStarted = false;
let sourceFileLoaded = false;

type InternalReply = Record<string, unknown>;
type EditorRequest = { id: string; events: string[]; finish(value?: InternalReply): void };
let frameRequest: EditorRequest | undefined;
type ExportFormat = 'drawio' | 'png' | 'svg';
const formats: Record<ExportFormat, string> = { drawio: 'application/vnd.jgraph.mxfile', png: 'image/png', svg: 'image/svg+xml' };

const language = () => (app.getHostContext()?.locale ?? navigator.language).startsWith('zh') ? 'zh' : 'en';
const label = (key: keyof typeof copy.en) => copy[language()][key];
const liveTitle = () => title || label('untitled');
const view = () => ({ canvasId, revision, title: liveTitle(), ...(diagramId && { diagramId }) });
const post = (data: object) => editor.contentWindow?.postMessage(JSON.stringify(data), '*');

function validXml(value: string, maxBytes: number): boolean {
  if (!value || value.length > maxBytes || /<!DOCTYPE|<!ENTITY/i.test(value) || new TextEncoder().encode(value).length > maxBytes) return false;
  const parsed = new DOMParser().parseFromString(value, 'application/xml');
  const root = parsed.documentElement;
  if (parsed.querySelector('parsererror') || !['mxfile', 'mxGraphModel'].includes(root.localName)) return false;
  const stack: { element: Element; depth: number }[] = [{ element: root, depth: 1 }];
  while (stack.length) {
    const { element, depth } = stack.pop()!;
    if (depth > 256) return false;
    for (let child = element.firstElementChild; child; child = child.nextElementSibling) stack.push({ element: child, depth: depth + 1 });
  }
  return true;
}

function syncState() {
  titleNode.textContent = liveTitle();
  const disabled = !loaded || busy || appReadOnly;
  for (const button of toolbar.querySelectorAll<HTMLButtonElement>('button')) button.disabled = disabled;
  undoButton.hidden = !backup;
  const next = { ready: loaded, dirty, busy, title: liveTitle(), revision };
  const key = JSON.stringify(next);
  if (connected && !disposed && key !== lastState) {
    lastState = key;
    void app.notification({ method: drawioStateNotification, params: next }).catch(() => undefined);
  }
}

function change(value: string, name: string, isDirty: boolean) {
  xml = value;
  title = name.replace(/\.drawio$/i, '').slice(0, 160);
  dirty = isDirty;
  revision++;
  checked = undefined;
  loaded = false;
  if (ready) load();
  syncState();
}

function load() {
  post({ action: 'load', xml, title: liveTitle(), autosave: 1, saveAndExit: '0' });
}

function requestEditor(
  payload: object, id: string, events: string[], timeout: number, accepts?: (value: InternalReply) => boolean,
) {
  if (frameRequest || !ready || disposed || timeout <= 0) return Promise.reject(new Error('Drawing canvas unavailable'));
  return new Promise<InternalReply>((resolve, reject) => {
    const timer = window.setTimeout(() => finish(), timeout);
    function finish(value?: InternalReply) {
      if (frameRequest !== active) return;
      clearTimeout(timer);
      frameRequest = undefined;
      if (value) resolve(value);
      else reject(new Error('Drawing response unknown'));
    }
    const active: EditorRequest = { id, events, finish(value) { if (!value || !accepts || accepts(value)) finish(value); } };
    frameRequest = active;
    post(payload);
  });
}

function canvasReady(expected?: z.infer<typeof viewSchema>) {
  if (disposed || appReadOnly || !loaded || busy || (expected &&
      (expected.canvasId !== canvasId || expected.revision !== revision || expected.title !== liveTitle() ||
        (expected.diagramId !== undefined && expected.diagramId !== diagramId))))
    throw new Error('Drawing canvas changed or unavailable');
}

function action(input: z.infer<typeof requestSchema>, canvasAction: 'read' | 'check' | 'replace', newXml?: string) {
  return requestEditor({ canvasAction, id: input.id, version: input.version, expiresAt: input.expiresAt, xml: newXml },
    input.id, canvasAction === 'check' ? ['diagram-checked', 'diagram-result'] : ['diagram-result'],
    Math.min(10_000, input.expiresAt - Date.now()));
}

app.registerTool(drawioInspectTool, { description: 'Read the current canvas title and revision.' }, async () => {
  canvasReady();
  return { content: [], structuredContent: view() };
});
app.registerTool(drawioSnapshotTool, {
  description: 'Read the current approved drawing snapshot.', inputSchema: requestSchema,
}, async input => {
  canvasReady(input.view);
  busy = true;
  syncState();
  try {
    const result = await action(input, 'read');
    if (result.ok !== true || typeof result.xml !== 'string' || !validXml(result.xml, DRAWIO_XML_MAX_BYTES))
      throw new Error('Invalid drawing snapshot');
    xml = result.xml;
    return { content: [], structuredContent: { ...view(), xml } };
  } finally {
    busy = false;
    syncState();
  }
});
app.registerTool(drawioApplyTool, {
  description: 'Check or commit an approved exact replacement of the current canvas.', inputSchema: applySchema,
}, async input => {
  canvasReady(input.view);
  busy = true;
  syncState();
  try {
    if (input.phase === 'check') {
      checked = undefined;
      const result = await action(input, 'check');
      if (result.event !== 'diagram-checked' || typeof result.previous !== 'string' ||
          !validXml(result.previous, DRAWIO_XML_MAX_BYTES)) throw new Error('Drawing canvas changed');
      checked = { id: input.id, version: input.version, previous: result.previous };
      return { content: [], structuredContent: view() };
    }
    const previous = checked;
    checked = undefined;
    if (!previous || previous.id !== input.id || previous.version !== input.version ||
        !validXml(input.xml, DRAWIO_XML_MAX_BYTES)) throw new Error('Drawing replacement not prepared');
    backup = previous.previous;
    status.textContent = label('uncertain');
    applyingReplacement = true;
    const result = await action(input, 'replace', input.xml);
    if (result.ok !== true) throw new Error('Drawing canvas changed');
    xml = input.xml;
    dirty = true;
    revision++;
    status.textContent = label('updated');
    return { content: [], structuredContent: view() };
  } finally {
    applyingReplacement = false;
    busy = false;
    syncState();
  }
});

function encode(data: Uint8Array) {
  const chunks: string[] = [];
  for (let offset = 0; offset < data.length; offset += 8192)
    chunks.push(String.fromCharCode(...data.subarray(offset, offset + 8192)));
  return btoa(chunks.join(''));
}

async function save(format: ExportFormat) {
  if (!loaded || busy || appReadOnly) return;
  busy = true;
  status.textContent = label('exporting');
  syncState();
  try {
    const id = identifier();
    await requestEditor({ action: 'diagram-commit', requestId: id }, id, ['diagram-committed'], 20_000);
    const savedRevision = revision;
    const editorFormat = format === 'drawio' ? 'xml' : format;
    const exported = await requestEditor({
      action: 'export', format: editorFormat, requestId: id, currentPage: true, embedImages: true,
      embedFonts: false, border: 16, scale: 2,
    }, id, ['export'], 20_000, value => value.format === editorFormat);
    const mimeType = formats[format];
    const proposed = liveTitle().replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_').slice(0, 100).trim().replace(/[. ]+$/g, '');
    const filename = proposed && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(proposed) ? proposed : 'Diagram';
    const uri = 'file:///' + encodeURIComponent(filename) + '.' + format;
    let blob: string;
    if (format === 'drawio' && typeof exported.xml === 'string' && validXml(exported.xml, DRAWIO_FILE_MAX_BYTES)) {
      blob = encode(new TextEncoder().encode(exported.xml));
    } else if (format !== 'drawio' && typeof exported.data === 'string' && exported.data.startsWith('data:' + mimeType + ';base64,')) {
      blob = exported.data.slice(('data:' + mimeType + ';base64,').length);
    } else throw new Error('Invalid drawing export');
    if (blob.length > Math.ceil(DRAWIO_FILE_MAX_BYTES / 3) * 4) throw new Error('Drawing export too large');
    const result = await app.downloadFile({ contents: [{ type: 'resource', resource: { uri, mimeType, blob } }] });
    if (result.isError) {
      const metadata = result._meta;
      if (!metadata || typeof metadata !== 'object' || !('canceled' in metadata) || metadata.canceled !== true)
        throw new Error('Drawing save failed');
      status.textContent = dirty ? label('dirty') : '';
      return;
    }
    if (format === 'drawio' && savedRevision === revision) {
      dirty = false;
      post({ action: 'status', message: '', modified: false });
    }
    status.textContent = dirty ? label('dirty') : label('saved');
  } catch {
    if (!disposed) status.textContent = label('failed');
  } finally {
    busy = false;
    syncState();
  }
}

function reportEdit(value?: string) {
  if (applyingReplacement || value !== undefined && value === xml) return;
  if (value !== undefined) xml = value;
  dirty = true;
  revision++;
  checked = undefined;
  status.textContent = label('dirty');
  syncState();
}

window.addEventListener('message', event => {
  if (event.source !== editor.contentWindow || event.origin !== 'null' || typeof event.data !== 'string' ||
      event.data.length > DRAWIO_FILE_MAX_BYTES * 2) return;
  let data: InternalReply;
  try { data = JSON.parse(event.data); } catch { return; }
  if (!data || typeof data !== 'object') return;
  const request = frameRequest;
  if (request && typeof data.event === 'string' && request.events.includes(data.event)) {
    let id = data.requestId;
    if (data.event === 'export') {
      try { id = (typeof data.message === 'string' ? JSON.parse(data.message) : data.message)?.requestId; }
      catch { return; }
    }
    if (id === request.id) request.finish(data);
    return;
  }
  if (data.event === 'init') {
    ready = true;
    if (!sourceFileStarted || sourceFileLoaded) load();
  } else if (data.event === 'load') {
    window.clearTimeout(frameLoadDeadline);
    loaded = !data.error;
    status.textContent = loaded ? (dirty ? label('dirty') : '') : label('failed');
    post({ action: 'diagram-readonly', readOnly: appReadOnly });
    syncState();
  } else if (loaded && data.event === 'diagram-editing') {
    reportEdit();
  } else if (loaded && (data.event === 'autosave' || data.event === 'save') && typeof data.xml === 'string') {
    reportEdit(data.xml);
    if (data.event === 'save') void save('drawio');
  } else if (data.event === 'diagram-export' && (data.format === 'drawio' || data.format === 'png' || data.format === 'svg')) {
    void save(data.format);
  }
});

async function readOpenedFile(info: unknown, initial: boolean) {
  if (!info || fileRead || disposed || appReadOnly) return;
  const controller = new AbortController();
  fileRead = controller;
  busy = true;
  status.textContent = label('opening');
  syncState();
  try {
    const file = openedFile.parse(info);
    const bytes = new Uint8Array(file.byteLength);
    for (let offset = 0; offset < bytes.length;) {
      const length = Math.min(file.maxChunkBytes, bytes.length - offset);
      const chunk = await app.request({ method: OpenedFileMethod, params: { offset, length } }, openedChunk, {
        signal: controller.signal,
      });
      controller.signal.throwIfAborted();
      if (chunk.bytes.byteLength !== length) throw new Error('Incomplete drawing file');
      bytes.set(chunk.bytes, offset);
      offset += length;
    }
    const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!validXml(value, DRAWIO_FILE_MAX_BYTES)) throw new Error('Invalid drawing file');
    if (!disposed) {
      backup = undefined;
      if (!initial || !diagramId) diagramId = 'diagram-' + identifier();
      sourceFileLoaded = true;
      change(value, file.name, false);
    }
  } catch {
    if (!disposed) {
      if (initial) loaded = false;
      status.textContent = label('openFailed');
    }
  } finally {
    if (fileRead === controller) fileRead = undefined;
    busy = false;
    syncState();
  }
}

function beginFile() {
  const info = app.getHostCapabilities()?.experimental?.[OpenedFileMethod];
  if (!sourceFileStarted && info) {
    sourceFileStarted = true;
    void readOpenedFile(info, true);
  }
}

app.ontoolresult = result => {
  const diagram = diagramResult.safeParse(result.structuredContent);
  if (diagram.success) diagramId = diagram.data.diagramId;
  if (app.getHostCapabilities()?.experimental?.[OpenedFileMethod]) { beginFile(); return; }
  if (diagram.success && diagram.data.xml && validXml(diagram.data.xml, DRAWIO_XML_MAX_BYTES))
    change(diagram.data.xml, diagram.data.title ?? '', false);
};

app.onteardown = async () => {
  disposed = true;
  fileRead?.abort();
  frameRequest?.finish();
  window.clearTimeout(frameLoadDeadline);
  editor.removeAttribute('src');
  return {};
};

function syncHost() {
  const context = app.getHostContext();
  const theme = context?.theme ?? 'light';
  applyDocumentTheme(theme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
  const layout = readMcpAppSharedHeader(context);
  const size = context?.containerDimensions;
  document.documentElement.toggleAttribute('data-shared-header', !!layout);
  document.documentElement.toggleAttribute('data-compact-header',
    !!layout && !!size && 'width' in size && size.width - layout.left - layout.right < 150);
  for (const [side, size] of Object.entries({ height: layout?.height, left: layout?.left, right: layout?.right })) {
    if (size === undefined) document.documentElement.style.removeProperty('--app-header-' + side);
    else document.documentElement.style.setProperty('--app-header-' + side, size + 'px');
  }
  const readOnly = isMcpAppReadOnly(context);
  if (readOnly !== appReadOnly) {
    appReadOnly = readOnly;
    if (readOnly) fileRead?.abort();
    if (ready) post({ action: 'diagram-readonly', readOnly });
  }
  if (ready) post({ action: 'diagram-theme', dark: theme === 'dark' });
  document.documentElement.lang = language();
  openButton.textContent = label('open');
  saveButton.textContent = label('save');
  undoButton.textContent = label('undo');
  restoreButton.textContent = label('confirm');
  cancelRestore.textContent = label('cancel');
  document.querySelector('#restore-message')!.textContent = label('restore');
  syncState();
}

openButton.addEventListener('click', () => {
  if (!loaded || busy || appReadOnly) return;
  const revisionAtOpen = revision;
  busy = true;
  syncState();
  void app.request({ method: drawioOpenFileMethod, params: { dirty } }, manualFile).then(async file => {
    if (!file || disposed || appReadOnly || revision !== revisionAtOpen) return;
    await readOpenedFile(file, false);
  }).catch(() => {
    if (!disposed) status.textContent = label('failed');
  }).finally(() => {
    busy = false;
    syncState();
  });
});
undoButton.addEventListener('click', () => {
  if (backup && !busy && !appReadOnly) undoDialog.showModal();
});
restoreButton.addEventListener('click', () => {
  undoDialog.close();
  if (!backup || busy || appReadOnly) return;
  const previous = backup;
  backup = undefined;
  change(previous, liveTitle(), true);
});
cancelRestore.addEventListener('click', () => undoDialog.close());
for (const format of ['drawio', 'png', 'svg'] as const)
  document.querySelector('#' + (format === 'drawio' ? 'save' : format))!.addEventListener('click', () => void save(format));

app.onhostcontextchanged = syncHost;
void app.connect().then(() => {
  if (disposed) return;
  connected = true;
  syncHost();
  const url = new URL('editor/index.html', base);
  url.search = new URLSearchParams({
    embed: '1', proto: 'json', offline: '1', stealth: '1', lockdown: '1', local: '1', plugins: '0', ui: 'min',
    spin: '1', libraries: '1', noSaveBtn: '1', noExitBtn: '1', saveAndExit: '0', modified: 'unsavedChanges',
    lang: language(), dark: app.getHostContext()?.theme === 'dark' ? '1' : '0',
  }).toString();
  editor.src = url.href;
  frameLoadDeadline = window.setTimeout(() => {
    if (!loaded) status.textContent = label('failed');
  }, 20_000);
  status.textContent = label('loading');
  beginFile();
}).catch(() => { if (!disposed) status.textContent = label('failed'); });
