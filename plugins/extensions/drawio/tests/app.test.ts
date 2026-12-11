// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { DRAWIO_FILE_LAUNCH_HINT, DRAWIO_FILE_MAX_BYTES } from '../file-contracts.mjs';

const fixture = vi.hoisted(() => ({
  read: vi.fn(),
  openedFile: undefined as undefined | { version: number; name: string; byteLength: number; maxChunkBytes: number },
  download: vi.fn().mockResolvedValue({}),
  update: vi.fn().mockResolvedValue({}),
  prepare: undefined as undefined | (() => Promise<unknown>),
  tools: new Map<string, (input?: unknown) => Promise<any>>(),
  capabilities: {} as Record<string, unknown>,
  hostContext: { locale: 'en', theme: 'light' } as Record<string, unknown>,
  app: {} as {
    ontoolresult: (result: { structuredContent: Record<string, unknown> }) => Promise<void>;
    onteardown: () => Promise<unknown>;
    onhostcontextchanged: () => void;
  },
}));
vi.mock('@modelcontextprotocol/ext-apps', () => ({
  App: class {
    constructor(_info: unknown, capabilities: Record<string, unknown>) {
      fixture.capabilities = capabilities;
      fixture.app = this as unknown as typeof fixture.app;
    }
    request = fixture.read;
    downloadFile = fixture.download;
    updateModelContext = fixture.update;
    registerTool = (name: string, _config: unknown, callback: () => Promise<unknown>) => {
      if (name === 'prepare_context') fixture.prepare = callback;
      fixture.tools.set(name, callback);
    };
    connect = async () => {};
    getHostContext = () => fixture.hostContext;
    getHostCapabilities = () => ({
      updateModelContext: { text: {} },
      experimental: { 'ui/read-opened-file': fixture.openedFile },
    });
  },
  applyDocumentTheme: vi.fn(),
  applyHostStyleVariables: vi.fn(),
}));

const fileName = '采购流程.drawio';
const openFile = () => {
  fixture.hostContext['openai/deepLink'] = { url: DRAWIO_FILE_LAUNCH_HINT };
  return fixture.app.ontoolresult({
    structuredContent: { diagramId: 'diagram-open-editor', emptyEditor: true },
  });
};
const original = readFileSync(path.join(__dirname, 'fixture.xml'), 'utf8');
let message: (event: MessageEvent) => void;
let posted: string[];
function provideFile(content: string | Uint8Array, maxChunkBytes = 4 * 1024 * 1024) {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  fixture.openedFile = { version: 1, name: fileName, byteLength: bytes.length, maxChunkBytes };
  fixture.read.mockImplementation(async ({ params: { offset, length } }) => ({
    bytes: bytes.subarray(offset, offset + length),
  }));
}
const loaded = () =>
  posted
    .map(data => JSON.parse(data) as { action: string; xml?: string; title?: string })
    .filter(data => data.action === 'load');

test('keeps unchanged canvas stamps across preparations but refreshes them for edits and new results', async () => {
  const result = { xml: original, title: 'Current', diagramId: 'diagram-current' };
  await fixture.app.ontoolresult({ structuredContent: result });
  const frame = document.querySelector<HTMLIFrameElement>('#editor')!.contentWindow!;
  const read = async (xml: string, generation: number) => {
    const pending = fixture.tools.get('diagram_snapshot')!();
    const request = JSON.parse(posted.at(-1)!);
    message(new MessageEvent('message', {
      source: frame, origin: 'null',
      data: JSON.stringify({ event: 'diagram-snapshot', requestId: request.requestId, xml, generation }),
    }));
    return (await pending).structuredContent;
  };
  const first = await read(original, 5);
  expect((await read(original, 5)).contentStamp).toBe(first.contentStamp);
  const afterUndo = await read(original, 6);
  expect(afterUndo.contentStamp).not.toBe(first.contentStamp);
  const changed = await read(original.replace('提交申请', 'Manual edit'), 6);
  expect(changed.contentStamp).not.toBe(afterUndo.contentStamp);
  await fixture.app.ontoolresult({ structuredContent: result });
  const reloaded = await read(original, 5);
  expect(reloaded.contentStamp).not.toBe(first.contentStamp);
  expect((await fixture.tools.get('diagram_apply')!({
    operationId: 'stale-editor-operation', diagramId: first.diagramId,
    baseContentStamp: first.contentStamp, xml: changed.xml, title: 'Updated',
  })).isError).toBe(true);
});

test('prepared browser snapshots commit all pages and apply by exact generation without reloading the iframe', async () => {
  await fixture.app.ontoolresult({
    structuredContent: { xml: original, title: 'Prepared', diagramId: 'diagram-current' },
  });
  const frame = document.querySelector<HTMLIFrameElement>('#editor')!.contentWindow!;
  const emit = (data: unknown) =>
    message(
      new MessageEvent('message', { source: frame, origin: 'null', data: JSON.stringify(data) }),
    );
  const reading = fixture.tools.get('diagram_snapshot')!();
  const request = JSON.parse(posted.at(-1)!);
  expect(request.action).toBe('diagram-snapshot');
  emit({ event: 'diagram-snapshot', requestId: request.requestId, xml: original, generation: 5 });
  const current = (await reading).structuredContent;
  expect(current.diagramId).toBe('diagram-current');
  const operation = {
    operationId: 'operation',
    diagramId: current.diagramId,
    baseContentStamp: current.contentStamp,
    xml: original.replace('提交申请', 'AI 修改'),
    title: 'Updated',
  };
  const before = loaded().length;
  const applying = fixture.tools.get('diagram_apply')!(operation);
  const apply = JSON.parse(posted.at(-1)!);
  expect(apply).toMatchObject({ action: 'diagram-apply', expectedXml: original, generation: 5 });
  emit({
    event: 'diagram-applied',
    requestId: apply.requestId,
    status: 'applied',
    xml: operation.xml,
    generation: 6,
  });
  expect((await applying).structuredContent).toMatchObject({
    operationId: 'operation',
    status: 'applied',
    snapshot: { xml: operation.xml },
  });
  expect(loaded()).toHaveLength(before);
  expect((await fixture.tools.get('diagram_apply')!(operation)).isError).toBe(true);
});

beforeEach(async () => {
  vi.resetModules();
  fixture.read.mockReset();
  fixture.openedFile = undefined;
  fixture.download.mockReset().mockResolvedValue({});
  fixture.update.mockReset().mockResolvedValue({});
  fixture.tools.clear();
  fixture.hostContext = { locale: 'en', theme: 'light' };
  document.body.innerHTML =
    '<span id="title"></span><span id="status"></span><button id="save"></button>' +
    '<button id="png"></button><button id="svg"></button><iframe id="editor"></iframe>';
  window.DIAGRAM_ASSET_BASE = 'http://127.0.0.1:4000/assets/';
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener) => {
    if (type === 'message') message = listener as (event: MessageEvent) => void;
  });
  await import('../app');
  await Promise.resolve();
  const frame = document.querySelector<HTMLIFrameElement>('#editor')!.contentWindow!;
  posted = [];
  vi.spyOn(frame, 'postMessage').mockImplementation(data => {
    posted.push(data as string);
  });
  message(new MessageEvent('message', { source: frame, origin: 'null', data: '{"event":"init"}' }));
});

test('shares only its toolbar layout and restores its title without replacing the editor', () => {
  expect(fixture.capabilities).toEqual({ experimental: { 'ui/shared-header': { version: 1 } } });
  const frame = document.querySelector('#editor');
  const save = document.querySelector('#save');
  fixture.hostContext['ui/shared-header'] = { height: 44, left: 120, right: 96 };
  fixture.app.onhostcontextchanged();
  expect(document.documentElement.hasAttribute('data-shared-header')).toBe(true);
  expect(document.documentElement.style.getPropertyValue('--app-header-left')).toBe('120px');
  expect(document.documentElement.style.getPropertyValue('--app-header-right')).toBe('96px');
  expect(document.documentElement.style.getPropertyValue('--app-header-height')).toBe('44px');
  fixture.hostContext['ui/shared-header'] = null;
  fixture.app.onhostcontextchanged();
  expect(document.documentElement.hasAttribute('data-shared-header')).toBe(false);
  expect(document.documentElement.style.getPropertyValue('--app-header-left')).toBe('12px');
  expect(document.querySelector('#editor')).toBe(frame);
  expect(document.querySelector('#save')).toBe(save);
});

test('ignores malformed shared-header sizes and keeps the standalone toolbar', () => {
  for (const layout of [
    { height: 44, left: '120px', right: 96 },
    { height: 80, left: 120, right: 96 },
    { height: 44, left: 120, right: Infinity },
    { height: 44, left: -1, right: 96 },
  ]) {
    fixture.hostContext['ui/shared-header'] = layout;
    fixture.app.onhostcontextchanged();
    expect(document.documentElement.hasAttribute('data-shared-header')).toBe(false);
  }
});
afterEach(async () => {
  await fixture.app.onteardown();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

test('loads the selected file through successive host byte ranges', async () => {
  const largeDiagram = original + ' '.repeat(513 * 1024 - Buffer.byteLength(original));
  provideFile(largeDiagram, 256 * 1024);
  await openFile();

  expect(fixture.read.mock.calls.map(([request]) => request)).toEqual([
    { method: 'ui/read-opened-file', params: { offset: 0, length: 256 * 1024 } },
    { method: 'ui/read-opened-file', params: { offset: 256 * 1024, length: 256 * 1024 } },
    { method: 'ui/read-opened-file', params: { offset: 512 * 1024, length: 1024 } },
  ]);
  expect(loaded()).toEqual([expect.objectContaining({ xml: largeDiagram, title: '采购流程' })]);
  expect(document.querySelector('#title')?.textContent).toBe(fileName);
  expect(document.querySelector<HTMLButtonElement>('#save')?.disabled).toBe(false);
});

test('saves edits to a file over 1 MiB while keeping that XML out of the model context', async () => {
  const largeDiagram = original + ' '.repeat(2 * 1024 * 1024 - Buffer.byteLength(original));
  provideFile(largeDiagram);
  await openFile();
  const xml = largeDiagram.replace('提交申请', 'Updated file');
  const frame = document.querySelector<HTMLIFrameElement>('#editor')!.contentWindow!;
  message(new MessageEvent('message', {
    source: frame, origin: 'null', data: JSON.stringify({ event: 'save', xml }),
  }));
  expect(fixture.download).toHaveBeenCalledExactlyOnceWith({
    contents: [{ type: 'resource', resource: {
      uri: `file:///${encodeURIComponent('采购流程')}.drawio`,
      mimeType: 'application/vnd.jgraph.mxfile',
      text: xml,
    } }],
  });
  expect(fixture.update).not.toHaveBeenCalled();
});

test('restores toolbar controls when a large edited diagram fails to save', async () => {
  await fixture.app.ontoolresult({ structuredContent: { xml: original, title: 'Edited' } });
  const xml = original.padEnd(8 * 1024 * 1024, ' ');
  const save = document.querySelector<HTMLButtonElement>('#save')!;
  const frame = document.querySelector<HTMLIFrameElement>('#editor')!.contentWindow!;
  const emit = (data: unknown) =>
    message(new MessageEvent('message', { source: frame, origin: 'null', data: JSON.stringify(data) }));
  const exportDiagram = () => {
    save.click();
    expect(save.disabled).toBe(true);
    const commit = JSON.parse(posted.at(-1)!);
    emit({ event: 'diagram-committed', requestId: commit.requestId });
    emit({ event: 'export', message: { requestId: commit.requestId }, format: 'xml', xml });
  };
  fixture.download.mockResolvedValueOnce({ isError: true });
  exportDiagram();
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  expect(document.querySelector('#status')?.textContent).toBe('Could not save. Try again.');

  exportDiagram();
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  expect(fixture.download).toHaveBeenLastCalledWith({
    contents: [{ type: 'resource', resource: {
      uri: 'file:///Edited.drawio', mimeType: 'application/vnd.jgraph.mxfile', text: xml,
    } }],
  });
  expect(fixture.update).not.toHaveBeenCalled();
});

test('passes compressed mxfile diagrams intact to draw.io for decoding', async () => {
  const compressed = '<mxfile><diagram id="page">encoded-compressed-diagram</diagram></mxfile>';
  provideFile(compressed);
  await openFile();
  expect(loaded()[0].xml).toBe(compressed);
});

test('rejects a host descriptor outside the editor file budget before reading', async () => {
  fixture.openedFile = { version: 1, name: fileName, byteLength: DRAWIO_FILE_MAX_BYTES + 1, maxChunkBytes: 4096 };
  await openFile();
  expect(fixture.read).not.toHaveBeenCalled();
  expect(loaded()).toEqual([]);
  expect(document.querySelector('#status')?.textContent).toContain('Could not open diagram');
  expect(document.querySelector<HTMLButtonElement>('#save')?.disabled).toBe(true);
});

test.each([
  new Uint8Array([0xff]),
  '<!DOCTYPE mxfile><mxfile/>',
  '<mxfile><diagram></mxfile>',
  '<mxfile>' + '<node>'.repeat(256) + '</node>'.repeat(256) + '</mxfile>',
])('rejects invalid workspace XML or encoding', async bytes => {
  provideFile(bytes);
  await openFile();
  expect(loaded()).toEqual([]);
  expect(document.querySelector('#status')?.textContent).toContain('Could not open diagram');
});

test('does not treat a failed host read as a blank diagram', async () => {
  provideFile(original);
  fixture.read.mockRejectedValue(new Error('File authority expired'));
  await openFile();
  expect(loaded()).toEqual([]);
  expect(document.querySelector('#status')?.textContent).toContain('Could not open diagram');
});

test('rejects a truncated range response', async () => {
  provideFile(original);
  fixture.read.mockResolvedValue({ bytes: new Uint8Array(1) });
  await openFile();
  expect(loaded()).toEqual([]);
  expect(document.querySelector('#status')?.textContent).toContain('Could not open diagram');
});

test('does not treat a file launch without the host capability as a blank diagram', async () => {
  await openFile();
  expect(fixture.read).not.toHaveBeenCalled();
  expect(loaded()).toEqual([]);
  expect(document.querySelector('#status')?.textContent).toContain('Could not open diagram');
});

test('shows confirmed edits without rereading a file that the view can still access', async () => {
  fixture.hostContext['openai/deepLink'] = { url: DRAWIO_FILE_LAUNCH_HINT };
  provideFile(original);
  const xml = original.replace('提交申请', 'Confirmed edit');
  await fixture.app.ontoolresult({
    structuredContent: { diagramId: 'diagram-open-editor', title: 'Edited', xml },
  });
  expect(fixture.read).not.toHaveBeenCalled();
  expect(loaded()).toEqual([expect.objectContaining({ xml, title: 'Edited' })]);
});

test.each(['new result', 'teardown'])('ignores a file read completed after %s', async reason => {
  provideFile(original);
  let resolve!: (value: { bytes: Uint8Array }) => void;
  fixture.read.mockReturnValue(new Promise(value => (resolve = value)));
  const pending = openFile();
  if (reason === 'teardown') await fixture.app.onteardown();
  else await fixture.app.ontoolresult({ structuredContent: { xml: original, title: 'Newer' } });
  expect(fixture.read.mock.calls[0][2].signal.aborted).toBe(true);
  const before = loaded();
  resolve({ bytes: new TextEncoder().encode(original) });
  await pending;
  expect(loaded()).toEqual(before);
});

test('first-send preparation commits current cell editing and waits for the native context update', async () => {
  await fixture.app.ontoolresult({
    structuredContent: { xml: original, title: 'Current drawing' },
  });
  let resolveUpdate!: () => void;
  fixture.update.mockImplementation(
    () =>
      new Promise<void>(resolve => {
        resolveUpdate = resolve;
      }),
  );
  let settled = false;
  const preparing = fixture.prepare!().then(() => {
    settled = true;
  });
  const commit = JSON.parse(posted.at(-1)!) as { action: string; requestId: string };
  expect(commit.action).toBe('diagram-commit');
  const frame = document.querySelector<HTMLIFrameElement>('#editor')!.contentWindow!;
  const emit = (data: unknown) =>
    message(
      new MessageEvent('message', { source: frame, origin: 'null', data: JSON.stringify(data) }),
    );
  emit({ event: 'diagram-committed', requestId: commit.requestId });
  const request = JSON.parse(posted.at(-1)!) as {
    action: string;
    requestId: string;
    format: string;
  };
  expect(request).toMatchObject({ action: 'export', format: 'xml', requestId: commit.requestId });
  const edited = original.replace('<root>', '<root><!-- 最后未提交文字 -->');
  emit({ event: 'export', format: 'xml', xml: edited, message: request });
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(fixture.update).toHaveBeenCalledExactlyOnceWith({
    content: [{ type: 'text', text: `Current draw.io diagram (Current drawing):\n${edited}` }],
  });
  resolveUpdate();
  await preparing;
  expect(settled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>('#save')!.disabled).toBe(false);
});

test('first-send preparation rejects a failed native context update without discarding the diagram', async () => {
  await fixture.app.ontoolresult({ structuredContent: { xml: original } });
  fixture.update.mockRejectedValue(new Error('native context unavailable'));
  const preparing = fixture.prepare!();
  const rejected = expect(preparing).rejects.toThrow('native context unavailable');
  const commit = JSON.parse(posted.at(-1)!) as { requestId: string };
  const frame = document.querySelector<HTMLIFrameElement>('#editor')!.contentWindow!;
  const emit = (data: unknown) =>
    message(
      new MessageEvent('message', { source: frame, origin: 'null', data: JSON.stringify(data) }),
    );
  emit({ event: 'diagram-committed', requestId: commit.requestId });
  emit({ event: 'export', format: 'xml', xml: original, message: { requestId: commit.requestId } });
  await rejected;
  expect(loaded()).toHaveLength(1);
});
