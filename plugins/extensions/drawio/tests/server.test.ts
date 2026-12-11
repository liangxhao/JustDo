import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { createEditorResource } from '../editor-resource.mjs';

const { packPublicAssets } = require('../scripts/prepare.cjs');
const editorUri = 'ui://drawio/editor';
const editorResult = {
  contents: [{ uri: editorUri, mimeType: 'text/html;profile=mcp-app', text: '<html></html>' }],
};
const openEditor = async () => ({
  read: async () => editorResult,
  close: () => {},
});
let server: typeof import('../server.mjs');
beforeAll(async () => {
  process.env.DIAGRAM_SERVER_TEST = '1';
  server = await import('../server.mjs');
  delete process.env.DIAGRAM_SERVER_TEST;
});
describe('offline diagram MCP service', () => {
  it('publishes manual entry metadata without starting the asset server and starts it once on read', async () => {
    const open = vi.fn(openEditor);
    const native = server.createDiagramServer(open);
    const client = new Client({ name: 'manual-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await native.connect(serverTransport);
    try {
      await client.connect(clientTransport);
      const tools = await client.listTools();
      const manual = tools.tools.find(tool => tool.name === 'open_editor');
      expect(client.getServerVersion()?.icons).toEqual(manual?.icons);
      expect(manual?.icons?.[0]).toMatchObject({
        src: expect.stringMatching(/^data:image\/svg\+xml,/),
        mimeType: 'image/svg+xml',
      });
      expect(manual?._meta?.ui).toEqual({ resourceUri: 'ui://drawio/editor', visibility: ['app'] });
      expect(manual?._meta?.['openai/ui']).toEqual({ entrypoints: [{ type: 'global' }] });
      expect(tools.tools.find(tool => tool.name === 'open_file')?._meta).toEqual({
        ui: { resourceUri: 'ui://drawio/editor', visibility: ['app'] },
        'openai/ui': { entrypoints: [{ type: 'file', extensions: ['.drawio'] }] },
      });
      expect((await client.callTool({ name: 'open_file' })).isError).toBe(true);
      const opened = await client.callTool({ name: 'open_editor', arguments: {} });
      expect(opened.isError).not.toBe(true);
      expect(opened.structuredContent).toMatchObject({ emptyEditor: true });
      const diagram = server.validateDiagram(opened.structuredContent);
      expect(diagram.xml).toContain('<mxCell id="1" parent="0"/>');
      expect(diagram.xml).not.toContain('vertex=');
      const missing = await client.callTool({ name: 'create_diagram', arguments: {} });
      expect(missing.isError).toBe(true);
      expect((await client.listResources()).resources.map(resource => resource.uri)).toEqual([editorUri]);
      expect(open).not.toHaveBeenCalled();
      open.mockRejectedValueOnce(new Error('Editor startup failed'));
      await expect(client.readResource({ uri: editorUri })).rejects.toThrow('Editor startup failed');
      expect(await Promise.all([
        client.readResource({ uri: editorUri }),
        client.readResource({ uri: editorUri }),
      ])).toEqual([editorResult, editorResult]);
      expect(open).toHaveBeenCalledTimes(2);
    } finally {
      await client.close();
      await native.close();
    }
  });
  it('closes a late editor asset server when its MCP transport has already closed', async () => {
    const opened = Promise.withResolvers<Awaited<ReturnType<typeof openEditor>>>();
    const starting = Promise.withResolvers<void>();
    const native = server.createDiagramServer(() => {
      starting.resolve();
      return opened.promise;
    });
    const client = new Client({ name: 'manual-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await native.connect(serverTransport);
    await client.connect(clientTransport);
    const reading = expect(client.readResource({ uri: editorUri })).rejects.toThrow('Connection closed');
    await starting.promise;
    await native.close();
    const editor = { read: vi.fn(), close: vi.fn() };
    opened.resolve(editor);
    await reading;
    await vi.waitFor(() => expect(editor.close).toHaveBeenCalledTimes(1));
    expect(editor.read).not.toHaveBeenCalled();
  });
  it('admits positioned Unicode diagrams and rejects malformed XML, DTD and oversized input', async () => {
    const xml = await readFile(path.join(__dirname, 'fixture.xml'), 'utf8');
    expect(server.validateDiagram({ xml, title: '采购流程' })).toEqual({ xml, title: '采购流程' });
    for (const invalid of [
      '<html/>',
      '<mxfile><diagram></mxfile>',
      '<!DOCTYPE mxfile><mxfile/>',
      '<mxfile>&unknown;</mxfile>',
      '<mxfile>' + 'x'.repeat(1024 * 1024) + '</mxfile>',
    ]) {
      expect(() => server.validateDiagram({ xml: invalid })).toThrow();
    }
  });
  it('serves verified archive members under a loopback capability URL with local-only CSP', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'diagram-assets-'));
    const content = '<html>offline</html>';
    const archivePath = path.join(directory, 'public.pack');
    let resource: Awaited<ReturnType<typeof createEditorResource>> | undefined;
    try {
      const publicSource = path.join(directory, 'public-source');
      await mkdir(publicSource);
      await writeFile(path.join(directory, 'private.txt'), 'private');
      await writeFile(path.join(publicSource, '启动.html'), content);
      const publicFiles = await packPublicAssets(publicSource, archivePath);
      await rm(publicSource, { recursive: true });
      await Promise.all([
        writeFile(path.join(directory, 'app.css'), ''),
        writeFile(path.join(directory, 'app.js'), ''),
        writeFile(path.join(directory, 'integrity.json'), JSON.stringify({ publicFiles })),
      ]);

      resource = await createEditorResource(directory);
      const html = (await resource.read()).contents[0].text;
      const base = JSON.parse(html.match(/window\.DIAGRAM_ASSET_BASE=("[^"]+");/)![1]) as string;
      const assetUrl = base + encodeURIComponent('启动.html');
      const response = await fetch(assetUrl);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(content);
      const head = await fetch(assetUrl, { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(head.headers.get('Content-Length')).toBe(String(Buffer.byteLength(content)));
      expect(await head.text()).toBe('');
      const csp = response.headers.get('Content-Security-Policy')!;
      expect(csp).toContain("connect-src 'self'");
      expect(csp).toContain("form-action 'none'");
      expect(csp).not.toContain('https:');
      expect((await fetch(new URL('/启动.html', base))).status).toBe(404);
      expect((await fetch(base + '%2e%2e%2fprivate.txt')).status).toBe(404);
      expect((await fetch(base + 'public.pack')).status).toBe(404);
      expect((await fetch(assetUrl, { method: 'POST' })).status).toBe(403);

      await using archive = await open(archivePath, 'r+');
      await archive.write(Buffer.from('!'), 0, 1, publicFiles['启动.html'].offset);
      expect((await fetch(assetUrl)).status).toBe(404);
    } finally {
      resource?.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
