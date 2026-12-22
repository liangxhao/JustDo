import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { AppPluginSnapshot } from '../../../../plugins/sdk/app-plugin-sdk/contracts';
import {
  CoworkSessionExportFormat,
  CoworkSessionExportIpc,
  CoworkSessionExportStage,
} from '../../../shared/cowork/sessionExport';
import type { SessionExportHtmlResource } from '../../../shared/cowork/sessionExportHtmlPreview';
import type { SessionRunTiming } from '../../../shared/cowork/sessionRun';
import { ArtifactRpcMethod } from '../../../shared/openclaw/artifacts';
import type { WebpageEmbedConnection } from '../../chat/embed/webpageEmbedMounts';
import { createSessionExportGatewayAttachmentReader } from '../../cowork/sessionExport/html/readGatewayAttachment';
import type { CoworkSession } from '../../data/coworkStore';
import { MAX_MANAGED_DOCUMENT_BYTES } from '../../openclaw/media/readManagedAssistantDelivery';

const mocks = vi.hoisted(() => ({
  handle: vi.fn(), save: vi.fn(), hiddenMessages: vi.fn(), startPresentation: vi.fn(), closePresentation: vi.fn(),
  collectHtmlResources: vi.fn(), prepareHtmlPreview: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getPath: () => 'C:/downloads' },
  dialog: { showSaveDialog: mocks.save },
  ipcMain: { handle: mocks.handle },
}));
vi.mock('../../core/i18n', () => ({ t: (key: string) => key, getLanguage: () => 'en' }));
vi.mock('../../core/window/workspaceWindowManager', () => ({ getWorkspaceDialogOwner: () => undefined }));
vi.mock('../../cowork/sessionExport/html/renderer', () => ({
  createSessionExportDiagramRenderer: () => ({
    close: () => {}, collectHtmlResources: mocks.collectHtmlResources, prepareHtmlPreview: mocks.prepareHtmlPreview,
  }),
  createSessionExportHistoryRenderer: mocks.startPresentation,
}));

import { registerCoworkSessionExport } from './sessionExport';

const session = {
  id: 'product-session',
  title: 'Saved conversation',
  agentId: 'main',
  cwd: 'C:/workspace',
  createdAt: 1,
  updatedAt: 2,
  nativeSessionKey: 'agent:main:worktree:source',
  historyBinding: {
    sessionKey: 'agent:main:worktree:source',
    nativeSessionId: 'physical-id',
    availability: 'native',
  },
} as CoworkSession;

let directory: string;
let destination: string;

beforeEach(async () => {
  mocks.handle.mockClear();
  mocks.save.mockReset();
  mocks.hiddenMessages.mockReset();
  mocks.collectHtmlResources.mockReset();
  mocks.prepareHtmlPreview.mockReset();
  mocks.closePresentation.mockClear();
  mocks.startPresentation.mockReset().mockReturnValue({
    hiddenMessages: mocks.hiddenMessages, close: mocks.closePresentation,
  });
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'session-export-ipc-test-'));
  destination = path.join(directory, 'conversation.json');
  mocks.save.mockResolvedValue({ canceled: false, filePath: destination });
});

afterEach(async () => fs.rm(directory, { recursive: true, force: true }));

function register(
  visibleHistory?: unknown[][],
  readAttachment?: Parameters<typeof registerCoworkSessionExport>[0]['readAttachment'],
  downloadArtifact?: (params: Record<string, unknown>) => unknown,
  hostedCanvas?: (client: WebpageEmbedConnection['client']) => WebpageEmbedConnection,
) {
  let generation = 1;
  const getAppPluginSnapshots = vi.fn<() => readonly AppPluginSnapshot[]>(() => []);
  const getSession = vi.fn(() => session);
  const getSessionRuns = vi.fn<(sessionId: string) => readonly SessionRunTiming[]>(() => []);
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === ArtifactRpcMethod.DOWNLOAD && downloadArtifact) return downloadArtifact(params);
    if (method !== 'chat.history') throw new Error('Unexpected method');
    if (params.cursor) return {
      kind: 'delta', deltaCursor: 'verified', messages: [],
      sessionInfo: { key: session.nativeSessionKey, sessionId: 'physical-id' },
    };
    const first = params.offset === 0;
    return {
      sessionKey: session.nativeSessionKey,
      sessionId: 'physical-id',
      totalMessages: visibleHistory?.reduce((count, page) => count + page.length, 0) ?? 2,
      hasMore: first,
      ...(first ? { nextOffset: visibleHistory?.[0].length ?? 1, deltaCursor: 'snapshot' } : {}),
      messages: visibleHistory?.[first ? 0 : 1] ?? [
        first ? { role: 'assistant', content: 'latest page' } : { role: 'user', content: 'older page' },
      ],
    };
  });
  const client = { start: vi.fn(), stop: vi.fn(), request };
  const runtime = {
    getGatewayClient: () => client,
    getGatewayClientGeneration: () => generation,
    getAutomaticErrorRetryActivity: () => ({ revision: 0, sessionIds: [] }),
  };
  const isAllowedSender = vi.fn(() => true);
  registerCoworkSessionExport({
    getSession,
    getSessionRuns,
    isAllowedSender,
    getRuntime: (() => runtime) as Parameters<typeof registerCoworkSessionExport>[0]['getRuntime'],
    getAppPluginSnapshots,
    readAttachment,
    getHostedCanvas: hostedCanvas && (() => hostedCanvas(client as unknown as WebpageEmbedConnection['client'])),
    isExternalSessionExecuting: () => false,
  });
  expect(mocks.handle).toHaveBeenCalledWith(CoworkSessionExportIpc.Export, expect.any(Function));
  const sendProgress = vi.fn();
  const event = {
    sender: { id: 1, once: vi.fn(), removeListener: vi.fn(), isDestroyed: () => false },
    senderFrame: { url: 'http://127.0.0.1:24127/', send: sendProgress },
  };
  const invoke = (input: unknown = { sessionId: session.id, includeRawData: true }) =>
    mocks.handle.mock.calls[0][1](event, input);
  return {
    invoke, isAllowedSender, getSession, getSessionRuns, getAppPluginSnapshots, request, sendProgress,
    changeGeneration: () => generation++,
  };
}

const hash = 'a'.repeat(64);
const disabledPresentation: AppPluginSnapshot = {
  id: 'sample', version: '1.0.0', hash, epoch: 'inactive', state: 'prepared', installed: true,
  presentationEntry: `/assets/app-plugins/${hash}/presentation/presentation.js`,
};

test.each(['physical-id', 'another-incarnation'])('exports branding only for the native history incarnation (%s)', async nativeSessionId => {
  const title = 'Saved planner result';
  const resourceUri = 'ui://planner/report';
  const icon = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#f08705"/></svg>',
  );
  const app = {
    role: 'toolResult', toolName: 'planner__show', toolCallId: 'call', content: [{ type: 'text', text: 'Ready' }],
    details: {
      mcpServer: 'planner', mcpTool: 'show',
      mcpAppPreview: {
        kind: 'canvas', view: { id: 'mcp-app-view', title },
        presentation: { target: 'assistant_message', sandbox: 'scripts' },
        mcpApp: { viewId: 'mcp-app-view', serverName: 'planner', toolName: 'show', toolCallId: 'call',
          uiResourceUri: resourceUri, originSessionKey: session.nativeSessionKey },
      },
    },
  };
  destination = path.join(directory, 'conversation.html');
  mocks.save.mockResolvedValue({ canceled: false, filePath: destination });
  const { invoke, request, getSession } = register([[app], [{ role: 'user', content: 'Show the report.' }]]);
  getSession.mockReturnValue({ ...session, historyBinding: undefined });

  expect(await invoke({
    sessionId: session.id, format: CoworkSessionExportFormat.Html,
    mcpAppBranding: {
      sessionKey: session.nativeSessionKey, nativeSessionId,
      servers: [{ serverName: 'planner', entrypoints: [{ toolName: 'show', resourceUri, icons: [{ src: icon }] }] }],
    },
  })).toEqual({ success: true, canceled: false });
  const exported = await fs.readFile(destination, 'utf8');
  expect(exported).toContain(title);
  expect(exported.includes(icon)).toBe(nativeSessionId === 'physical-id');
  expect(exported).not.toContain(resourceUri);
  expect(request.mock.calls.map(([method]) => method)).toEqual(['chat.history', 'chat.history', 'chat.history']);
}, 15_000);

test('uses the saved native identity and publishes both pages from a single IPC request', async () => {
  const { invoke, request, sendProgress } = register();

  expect(await invoke()).toEqual({ success: true, canceled: false });

  expect(mocks.save).toHaveBeenCalledExactlyOnceWith({
    title: 'sessionExportMain',
    defaultPath: path.join('C:/downloads', `${session.title}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  expect(request.mock.calls.map(([, params]) => [params.sessionKey, params.offset, params.cursor])).toEqual([
    [session.nativeSessionKey, 0, undefined],
    [session.nativeSessionKey, 1, undefined],
    [session.nativeSessionKey, undefined, 'snapshot'],
  ]);
  const exported = JSON.parse(await fs.readFile(destination, 'utf8'));
  expect(exported.messages.map((message: { content: string }) => message.content)).toEqual([
    'older page', 'latest page',
  ]);
  expect(exported.extensions.justdo.session_key).toBe(session.nativeSessionKey);
  expect(sendProgress).not.toHaveBeenCalled();
});

test('reports actual history progress and writing on the invoking frame', async () => {
  const { invoke, request, sendProgress } = register();
  const read = request.getMockImplementation()!;
  let releaseFirst!: () => void;
  const waitForFirstPage = new Promise<void>(resolve => { releaseFirst = resolve; });
  request.mockImplementationOnce(async (method, params) => {
    await waitForFirstPage;
    return read(method, params);
  });
  const requestId = 'observed-export';
  const pending = invoke({ sessionId: session.id, includeRawData: false, requestId });
  await vi.waitFor(() => {
    expect(sendProgress).toHaveBeenCalledExactlyOnceWith(CoworkSessionExportIpc.Progress, {
      requestId, stage: CoworkSessionExportStage.ReadingHistory,
    });
    expect(request).toHaveBeenCalledOnce();
  });
  releaseFirst();
  expect(await pending).toEqual({ success: true, canceled: false });

  const updates = sendProgress.mock.calls.map(([channel, progress]) => ({ channel, ...progress }));
  expect(updates).toEqual(expect.arrayContaining([
    {
      channel: CoworkSessionExportIpc.Progress, requestId, stage: CoworkSessionExportStage.ReadingHistory,
      completed: 0, total: 2,
    },
    {
      channel: CoworkSessionExportIpc.Progress, requestId, stage: CoworkSessionExportStage.ReadingHistory,
      completed: 2, total: 2,
    },
  ]));
  expect(updates.at(-1)).toEqual({
    channel: CoworkSessionExportIpc.Progress, requestId, stage: CoworkSessionExportStage.WritingFile,
  });
});

test('canceling the save dialog starts no progress, and an invalid observer does not block export', async () => {
  const { invoke, request, sendProgress } = register();
  mocks.save.mockResolvedValueOnce({ canceled: true });
  expect(await invoke({ sessionId: session.id, includeRawData: true, requestId: 'valid-request' }))
    .toEqual({ success: true, canceled: true });
  expect(request).not.toHaveBeenCalled();
  expect(await invoke({ sessionId: session.id, includeRawData: true, requestId: ['not a request ID'] }))
    .toEqual({ success: true, canceled: false });
  expect(sendProgress).not.toHaveBeenCalled();
});

test('losing the progress event target does not fail publication', async () => {
  const { invoke, sendProgress } = register();
  sendProgress.mockImplementation(() => { throw new Error('Progress target closed'); });
  expect(await invoke({ sessionId: session.id, includeRawData: true, requestId: 'valid-request' }))
    .toEqual({ success: true, canceled: false });
  expect(sendProgress).toHaveBeenCalled();
  expect(JSON.parse(await fs.readFile(destination, 'utf8')).messages).toHaveLength(2);
});

test('offers an HTML filename and saves a standalone document through the same IPC', async () => {
  const widgetCode = '<h2>Saved report</h2><script>secret()</script>';
  const widgetReceipt = {
    kind: 'canvas', view: { id: 'internal-report' }, presentation: { target: 'assistant_message', sandbox: 'scripts' },
  };
  const { invoke, request, sendProgress } = register([
    [
      { role: 'toolResult', toolCallId: 'widget-call', toolName: 'show_widget',
        content: [{ type: 'text', text: JSON.stringify(widgetReceipt) }] },
      { role: 'assistant', content: 'latest page' },
    ],
    [
      { role: 'user', content: 'older page' },
      { role: 'toolUse', id: 'widget-call', name: 'show_widget', arguments: { title: 'Report', widget_code: widgetCode } },
    ],
  ]);
  mocks.prepareHtmlPreview.mockResolvedValue({ htmlOpen: '<html>', head: '', body: '<body><h2>Saved report</h2></body>' });
  destination = path.join(directory, 'conversation.html');
  mocks.save.mockResolvedValue({ canceled: false, filePath: destination });

  const requestId = 'sample-html-export';
  expect(await invoke({ sessionId: session.id, format: CoworkSessionExportFormat.Html, requestId }))
    .toEqual({ success: true, canceled: false });

  expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
    defaultPath: path.join('C:/downloads', `${session.title}.html`),
    filters: [{ name: 'HTML', extensions: ['html'] }],
  }));
  expect(request).toHaveBeenCalledWith('chat.history', expect.objectContaining({
    sessionKey: session.nativeSessionKey,
  }), expect.anything());
  const exported = await fs.readFile(destination, 'utf8');
  expect(exported).toMatch(/^<!doctype html>/i);
  expect(exported).toContain(session.title);
  expect(exported).toContain('older page');
  expect(exported).toContain('latest page');
  expect(mocks.prepareHtmlPreview).toHaveBeenCalledExactlyOnceWith(widgetCode);
  expect(exported).toContain('<iframe class="surface-card-html" title="Report" sandbox=""');
  expect(exported).toContain('Saved report');
  expect(exported).not.toMatch(/secret\(\)|internal-report/u);
  expect(exported).not.toContain(session.historyBinding!.nativeSessionId);
  expect(mocks.startPresentation).not.toHaveBeenCalled();
  expect(sendProgress).toHaveBeenCalledWith(CoworkSessionExportIpc.Progress, {
    requestId, stage: CoworkSessionExportStage.WritingFile, completed: 0, total: 4,
  });
  expect(sendProgress).toHaveBeenLastCalledWith(CoworkSessionExportIpc.Progress, {
    requestId, stage: CoworkSessionExportStage.WritingFile, completed: 4, total: 4,
  });
});

test('exports the selected session’s verified process duration across history pages', async () => {
  const rootRunId = 'native-run-for-export';
  const { invoke, getSessionRuns } = register([
    [{ role: 'assistant', content: 'Final response', __openclaw: { id: 'reply', runId: rootRunId } }],
    [
      { role: 'user', content: 'Review the report' },
      { role: 'assistant', phase: 'commentary', content: 'Checking the report',
        __openclaw: { id: 'process', runId: rootRunId } },
    ],
  ]);
  getSessionRuns.mockReturnValue([{
    id: 'run-receipt', sessionId: session.id, clientTurnId: 'client-run', rootRunId,
    startedAt: 500, endedAt: 31_500, state: 'completed', executionOutcome: 'completed',
    executionTiming: { startedAt: 1_000, endedAt: 31_000 },
  }]);
  mocks.save.mockResolvedValue({ canceled: false, filePath: destination });

  expect(await invoke({ sessionId: session.id, format: CoworkSessionExportFormat.Html }))
    .toEqual({ success: true, canceled: false });
  expect(getSessionRuns).toHaveBeenCalledExactlyOnceWith(session.id);
  const exported = await fs.readFile(destination, 'utf8');
  expect(exported).toContain('Completed in 30 s');
  expect(exported).toContain('Final response');
  expect(exported).not.toContain(rootRunId);

  expect(await invoke()).toEqual({ success: true, canceled: false });
  expect(getSessionRuns).toHaveBeenCalledTimes(1);
  expect(JSON.parse(await fs.readFile(destination, 'utf8')).messages).toHaveLength(3);
});

test('embeds a published Canvas page and its local assets through the normal HTML export only', async () => {
  const capability = '/__openclaw__/cap/synthetic_lease_capability';
  const root = '/__openclaw__/canvas/documents/weekly';
  const entry = root + '/index.html';
  const css = '.report { background-image: url("../chart.png"); }';
  const source = '<link rel="stylesheet" href="styles/site.css"><main class="report">Weekly report</main>';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXbUAAAAASUVORK5CYII=', 'base64');
  const resources = new Map<string, [string, string | Buffer]>([
    [entry, ['text/html', source]],
    [root + '/styles/site.css', ['text/css', css]],
    [root + '/chart.png', ['image/png', png]],
  ]);
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    const route = request.url ?? '';
    requests.push(route);
    const item = route.startsWith(capability) ? resources.get(route.slice(capability.length)) : undefined;
    if (item) response.writeHead(200, { 'content-type': item[0] }).end(item[1]);
    else response.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server did not bind an HTTP port.');
    const gatewayOrigin = `http://127.0.0.1:${address.port}`;
    const getHostedCanvas = vi.fn((client: WebpageEmbedConnection['client']): WebpageEmbedConnection => ({
      client, gatewayOrigin, isCurrent: () => true,
      canvas: {
        gatewayOrigin, generation: 1, profileId: 'test-profile', isCurrent: () => true,
        onRetired: () => () => {},
        getResourceUrl: async resource => new URL(capability + resource, gatewayOrigin),
      },
    }));
    const { invoke } = register([[
      { role: 'assistant', content: `[embed url="${gatewayOrigin}${entry}" title="Online report" height="480" /]\n\n` +
        '[embed ref="missing" title="Missing report"]Saved description[/embed]\n\n' +
        '[embed url="https://example.test/report" /]' },
    ], [{ role: 'user', content: 'Show the report.' }]], undefined, undefined, getHostedCanvas);
    mocks.collectHtmlResources.mockImplementation((_html: string, styles: readonly SessionExportHtmlResource[] = []) =>
      styles.length ? [{ kind: 'asset', reference: '../chart.png', stylesheet: 'styles/site.css' }]
        : [{ kind: 'stylesheet', reference: 'styles/site.css' }],
    );
    mocks.prepareHtmlPreview.mockResolvedValue({
      htmlOpen: '<html>', head: '', body: '<body><main>Saved hosted report</main></body>',
    });

    expect(await invoke()).toEqual({ success: true, canceled: false });
    expect(getHostedCanvas).not.toHaveBeenCalled();
    expect(requests).toEqual([]);

    destination = path.join(directory, 'conversation.html');
    mocks.save.mockResolvedValue({ canceled: false, filePath: destination });
    expect(await invoke({ sessionId: session.id, format: CoworkSessionExportFormat.Html })).toEqual({ success: true, canceled: false });
    expect(requests).toEqual([
      capability + entry, capability + root + '/styles/site.css', capability + root + '/chart.png',
      capability + '/__openclaw__/canvas/documents/missing/index.html',
    ]);
    expect(mocks.prepareHtmlPreview).toHaveBeenCalledExactlyOnceWith(source, [
      { kind: 'stylesheet', reference: 'styles/site.css', value: css },
      { kind: 'asset', reference: '../chart.png', stylesheet: 'styles/site.css', value: `data:image/png;base64,${png.toString("base64")}` },
    ]);
    const exported = await fs.readFile(destination, 'utf8');
    expect(exported).toContain('loading="lazy" height="480" srcdoc=');
    expect(exported).toContain('Saved hosted report');
    expect(exported).toContain('Saved description');
    expect(exported).toContain('href="https://example.test/report"');
    expect(exported).not.toContain(capability);
    expect(exported).not.toContain(gatewayOrigin);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test.each(['unavailable', 'workspace changed', 'Gateway changed'] as const)('handles a managed HTML attachment when %s', async situation => {
  const source = `/api/chat/media/outgoing/${encodeURIComponent(session.nativeSessionKey!)}/12345678-1234-4abc-8abc-123456789abc/full`;
  const answer = {
    role: 'assistant',
    content: [{ type: 'attachment', attachment: { url: source, kind: 'document', label: 'report.pdf' } }],
  };
  const readManagedDelivery = vi.fn(async () => {
    if (situation === 'unavailable') throw new Error('Gateway media is unavailable');
    if (situation === 'workspace changed') updateSession();
    if (situation === 'Gateway changed') changeGeneration();
    return {
      bytes: Buffer.from('managed document'),
      mimeType: 'application/pdf',
      filename: 'report.pdf',
      assertCurrent: () => {},
    };
  });
  const readAttachment = createSessionExportGatewayAttachmentReader({
    readManagedDelivery,
    readAssistantMedia: async () => ({ success: false, error: 'Gateway media is unavailable' }),
  });
  const { invoke, getSession, changeGeneration } = register(
    [[answer], [{ role: 'user', content: 'hello' }]], readAttachment,
  );
  const updateSession = () => getSession.mockReturnValue({ ...session, cwd: 'C:/another-workspace' });
  const htmlDestination = path.join(directory, 'conversation.html');
  mocks.save.mockResolvedValueOnce({ canceled: false, filePath: htmlDestination });

  const result = await invoke({ sessionId: session.id, format: CoworkSessionExportFormat.Html });
  if (situation === 'Gateway changed') {
    expect(result).toEqual({ success: false, reason: 'changed' });
    await expect(fs.access(htmlDestination)).rejects.toMatchObject({ code: 'ENOENT' });
  } else {
    expect(result).toEqual({ success: true, canceled: false });
    const html = await fs.readFile(htmlDestination, 'utf8');
    expect(html).toContain('report.pdf');
    expect(html).not.toContain(source);
    if (situation === 'workspace changed') {
      const href = /href="([^"]+\/attachments\/report\.pdf)"/u.exec(html)?.[1];
      expect(href).toBeTruthy();
      expect(await fs.readFile(path.join(directory, decodeURIComponent(href!)), 'utf8')).toBe('managed document');
    }
  }
  expect(readManagedDelivery).toHaveBeenCalledExactlyOnceWith({
    source,
    sessionKey: session.nativeSessionKey,
    signal: expect.any(AbortSignal),
    maxBytes: MAX_MANAGED_DOCUMENT_BYTES,
  });
  expect(await invoke()).toEqual({ success: true, canceled: false });
  expect(readManagedDelivery).toHaveBeenCalledOnce();
});

test('includes only tool images with exact native identity in HTML and never downloads them for JSON', async () => {
  const chart = 'artifact_transcript_image_chart';
  const stale = 'artifact_transcript_image_stale';
  const noSeq = 'artifact_transcript_image_no_seq';
  const mimeType = 'image/png';
  const bytes = Buffer.from('verified image bytes');
  const blocks = [chart, stale].map(artifactId => ({
    type: 'image', artifactId, mimeType, fileName: artifactId === chart ? 'chart.png' : 'stale.png',
  }));
  const download = vi.fn(({ artifactId }: Record<string, unknown>) => ({
    artifact: {
      id: artifactId,
      sessionKey: session.nativeSessionKey,
      messageSeq: artifactId === chart ? 7 : 8,
      type: 'image',
      mimeType,
    },
    encoding: 'base64',
    data: bytes.toString('base64'),
  }));
  const { invoke } = register([[
    { role: 'toolResult', toolName: 'read', content: blocks, __openclaw: { seq: 7 } },
    { role: 'toolResult', toolName: 'read', content: [{ type: 'image', artifactId: noSeq, mimeType }] },
  ], [{ role: 'user', content: 'hello' }]], undefined, download);
  const htmlDestination = path.join(directory, 'conversation.html');
  mocks.save.mockResolvedValueOnce({ canceled: false, filePath: htmlDestination });

  expect(await invoke({ sessionId: session.id, format: CoworkSessionExportFormat.Html }))
    .toEqual({ success: true, canceled: false });
  expect(download.mock.calls.map(([params]) => params)).toEqual([
    { sessionKey: session.nativeSessionKey, artifactId: chart },
    { sessionKey: session.nativeSessionKey, artifactId: stale },
  ]);
  const html = await fs.readFile(htmlDestination, 'utf8');
  const href = /<a\b[^>]*\bhref="([^"]+\/attachments\/chart\.png)"[^>]*\sdownload(?=[\s>])/u.exec(html)?.[1];
  expect(href).toBeTruthy();
  const pathToChart = path.join(directory, decodeURIComponent(href!));
  expect(await fs.readFile(pathToChart)).toEqual(bytes);
  expect(await fs.readdir(path.dirname(pathToChart))).toEqual(['chart.png']);
  expect(html).not.toContain('artifact_transcript_image_');

  expect(await invoke()).toEqual({ success: true, canceled: false });
  expect(download).toHaveBeenCalledTimes(2);
});

test('applies installed presentation rules before HTML staging and preserves the same JSON history', async () => {
  const hiddenInput = { role: 'user', content: 'Internal handoff', __openclaw: { kind: 'reset' } };
  const answer = { role: 'assistant', content: 'Public follow-up' };
  const question = { role: 'user', content: 'Public question' };
  const { invoke, getAppPluginSnapshots } = register([[hiddenInput, answer], [question]]);
  getAppPluginSnapshots.mockReturnValue([disabledPresentation]);
  mocks.hiddenMessages.mockResolvedValueOnce([true, false]).mockResolvedValueOnce([false]);
  const htmlDestination = path.join(directory, 'conversation.html');
  mocks.save.mockResolvedValueOnce({ canceled: false, filePath: htmlDestination });

  expect(await invoke({ sessionId: session.id, format: CoworkSessionExportFormat.Html }))
    .toEqual({ success: true, canceled: false });

  const html = await fs.readFile(htmlDestination, 'utf8');
  expect(html).not.toContain('Internal handoff');
  expect(html).toMatch(/Public question[\s\S]*Public follow-up/);
  expect(mocks.startPresentation).toHaveBeenCalledWith(expect.objectContaining({
    presentations: [{ hash, entry: disabledPresentation.presentationEntry }],
  }));
  expect(mocks.hiddenMessages.mock.calls.map(([page]) => JSON.parse(page)))
    .toEqual([[hiddenInput, answer], [question]]);
  expect(mocks.closePresentation).toHaveBeenCalledOnce();

  getAppPluginSnapshots.mockClear();
  expect(await invoke()).toEqual({ success: true, canceled: false });

  const json = JSON.parse(await fs.readFile(destination, 'utf8'));
  expect(json.messages.map((message: { content: string }) => message.content)).toEqual([
    question.content, hiddenInput.content, answer.content,
  ]);
  expect(json.extensions.justdo.messages).toEqual([
    question,
    { role: 'user', content: hiddenInput.content, __justdo_runtime: hiddenInput.__openclaw },
    answer,
  ]);
  expect(getAppPluginSnapshots).not.toHaveBeenCalled();
  expect(mocks.startPresentation).toHaveBeenCalledOnce();
});

test('does not replace HTML when a previously admitted presentation is removed during export', async () => {
  const { invoke, getAppPluginSnapshots } = register();
  getAppPluginSnapshots.mockReturnValue([disabledPresentation]);
  mocks.hiddenMessages.mockResolvedValueOnce([false]).mockImplementationOnce(async () => {
    getAppPluginSnapshots.mockReturnValue([]);
    return [false];
  });
  await fs.writeFile(destination, 'existing export');

  expect(await invoke({ sessionId: session.id, format: CoworkSessionExportFormat.Html }))
    .toEqual({ success: false, reason: 'changed' });
  expect(await fs.readFile(destination, 'utf8')).toBe('existing export');
  expect(mocks.closePresentation).toHaveBeenCalledOnce();
});

test('refuses an incomplete visibility result without affecting the normal JSON export', async () => {
  const { invoke, getAppPluginSnapshots } = register();
  getAppPluginSnapshots.mockReturnValue([disabledPresentation]);
  mocks.hiddenMessages.mockResolvedValue([]);

  expect(await invoke({ sessionId: session.id, format: CoworkSessionExportFormat.Html }))
    .toEqual({ success: false, reason: 'failed' });
  await expect(fs.stat(destination)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await invoke()).toEqual({ success: true, canceled: false });
  const exported = JSON.parse(await fs.readFile(destination, 'utf8'));
  expect(exported.messages).toHaveLength(2);
  expect(mocks.startPresentation).toHaveBeenCalledTimes(1);
});

test('rejects a non-owning sender or invalid options before resolving the session', async () => {
  const { invoke, isAllowedSender, getSession } = register();
  isAllowedSender.mockReturnValueOnce(false);

  expect(await invoke()).toMatchObject({ success: false });
  expect(await invoke({ sessionId: session.id, includeRawData: 'true' })).toMatchObject({ success: false });
  expect(await invoke({ sessionId: session.id, format: 'txt', includeRawData: true })).toMatchObject({ success: false });
  expect(getSession).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});

test('leaves an existing file untouched when the selected connection changes', async () => {
  const { invoke, request, changeGeneration } = register();
  const reply = request.getMockImplementation()!;
  request.mockImplementationOnce(async (method, params) => {
    const result = await reply(method, params);
    changeGeneration();
    return result;
  });
  await fs.writeFile(destination, 'existing export');

  expect(await invoke()).toEqual({ success: false, reason: 'changed' });
  expect(await fs.readFile(destination, 'utf8')).toBe('existing export');
});

test('keeps the existing HTML and discards its staged attachments if the native revision changes during rendering', async () => {
  const source = `/api/chat/media/outgoing/${encodeURIComponent(session.nativeSessionKey!)}/12345678-1234-4abc-8abc-123456789abc/full`;
  const answer = {
    role: 'assistant',
    content: [{ type: 'attachment', attachment: { url: source, kind: 'document', label: 'report.pdf' } }],
  };
  let lifecycleRevision = 1;
  const readAttachment = vi.fn(async () => {
    lifecycleRevision = 2;
    return { bytes: Buffer.from('managed document'), filename: 'report.pdf', mimeType: 'application/pdf' };
  });
  const { invoke, request } = register([[answer], [{ role: 'user', content: 'hello' }]], readAttachment);
  const reply = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => ({
    ...await reply(method, params) as Record<string, unknown>,
    sessionInfo: { key: session.nativeSessionKey, sessionId: 'physical-id', lifecycleRevision },
  }));
  const htmlDestination = path.join(directory, 'conversation.html');
  mocks.save.mockResolvedValueOnce({ canceled: false, filePath: htmlDestination });
  await fs.writeFile(htmlDestination, 'existing export');

  expect(await invoke({ sessionId: session.id, format: CoworkSessionExportFormat.Html }))
    .toEqual({ success: false, reason: 'changed' });
  expect(readAttachment).toHaveBeenCalledOnce();
  expect(request.mock.calls.filter(([, params]) => params.cursor === 'snapshot')).toHaveLength(1);
  expect(await fs.readFile(htmlDestination, 'utf8')).toBe('existing export');
  expect(await fs.readdir(directory)).toEqual(['conversation.html']);
});
