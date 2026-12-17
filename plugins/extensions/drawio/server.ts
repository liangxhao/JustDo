import { randomUUID } from 'node:crypto';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';

import { drawioAppId, drawioAppResource, drawioCreateTool } from './contracts.js';
import { validateDiagram } from './editor-resource.mjs';

export const drawioAppMime = 'text/html;profile=mcp-app';

const mark = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#f08705"/>' +
  '<g fill="none" stroke="#fff" stroke-width="2"><path d="M16 12v6M8 22v-4h16v4"/><rect x="12" y="5" width="8" height="7" rx="1"/>' +
  '<rect x="4" y="22" width="8" height="6" rx="1"/><rect x="20" y="22" width="8" height="6" rx="1"/></g></svg>';
export const drawioIconSource = 'data:image/svg+xml,' + encodeURIComponent(mark);
const icons = [{ src: drawioIconSource, mimeType: 'image/svg+xml', sizes: ['32x32'] }];
const title = 'Draw.io';
const empty = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
const attributes = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export const drawioCreateParameters = {
  xml: { type: 'string', required: true, description: 'A complete draw.io mxGraphModel or mxfile with vertices, geometry and edges, without Markdown fences.' },
  title: { type: 'string', description: 'Short diagram title' },
} as const;

const tools: Tool[] = [
  {
    name: drawioCreateTool, title, icons, annotations: attributes,
    description: 'Create an editable draw.io diagram in the conversation. Use complete XML with positioned vertices, geometry and edges. No file is written. Use labels in the user’s language.',
    inputSchema: {
      type: 'object', properties: {
        xml: { type: 'string', description: drawioCreateParameters.xml.description },
        title: { type: 'string', description: drawioCreateParameters.title.description },
      },
      required: ['xml'], additionalProperties: false,
    },
    _meta: { ui: { resourceUri: drawioAppResource } },
  },
  {
    name: 'open_editor', title, icons, annotations: attributes,
    description: 'Open a blank offline draw.io editor from the application menu.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: { ui: { resourceUri: drawioAppResource, visibility: ['app'] }, 'openai/ui': { entrypoints: [{ type: 'global' }] } },
  },
  {
    name: 'open_file', title, icons, annotations: attributes,
    description: 'Open a draw.io file through the authenticated desktop file entrypoint.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: {
      ui: { resourceUri: drawioAppResource, visibility: ['app'] },
      'openai/ui': { entrypoints: [{ type: 'file', extensions: ['.drawio'] }] },
    },
  },
];

export async function connectDrawioServer(loadHtml: () => Promise<string>) {
  const server = new Server({ name: drawioAppId, title, version: '1.0.0', icons }, {
    capabilities: { tools: {}, resources: {} },
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [{ uri: drawioAppResource, name: title, mimeType: drawioAppMime }],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
    if (params.uri !== drawioAppResource) throw new Error('Unknown draw.io resource');
    return { contents: [{ uri: drawioAppResource, mimeType: drawioAppMime, text: await loadHtml() }] };
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if (params.name === 'open_editor') return {
      content: [],
      structuredContent: { title, xml: empty, diagramId: 'diagram-' + randomUUID(), emptyEditor: true },
    };
    if (params.name === 'open_file') return {
      isError: true, content: [{ type: 'text', text: 'Use the authenticated Draw.io file entrypoint.' }],
    };
    if (params.name !== drawioCreateTool) throw new Error('Unknown draw.io tool');
    try {
      const diagram = validateDiagram(params.arguments);
      return {
        content: [{ type: 'text', text: diagram.title }],
        structuredContent: { ...diagram, diagramId: 'diagram-' + randomUUID() },
      };
    } catch {
      return { isError: true, content: [{ type: 'text', text: 'Expected valid uncompressed draw.io XML.' }] };
    }
  });
  const [client, local] = InMemoryTransport.createLinkedPair();
  await server.connect(local);
  return client;
}
