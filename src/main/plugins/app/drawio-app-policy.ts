import type { McpUiDocument, McpUiTarget } from '../../../shared/plugins/mcp-ui.js';
import { drawioAppId, drawioAppResource, drawioAppServer } from '../../../../plugins/extensions/drawio/contracts.js';

export function isDrawioDocument(source: McpUiTarget, doc: McpUiDocument) {
  return source.appId === drawioAppId && doc.server === drawioAppServer && doc.resourceUri === drawioAppResource;
}

export function sameEditor(a: McpUiTarget, b: McpUiTarget) {
  return a.appId === b.appId && a.sessionId === b.sessionId && a.tool === b.tool && a.seq === b.seq && a.resultId === b.resultId &&
    a.file?.workspace === b.file?.workspace && a.file?.path === b.file?.path;
}

export function drawioAssetPolicy(base: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/.test(base)) throw new Error('Invalid editor origin');
  const prefix = base + 'editor/';
  const entry = prefix + 'index.html';
  const navigation = (value: string) => value.split(/[?#]/, 1)[0] === entry;
  return {
    prefix,
    navigation,
    request(value: string, kind: string, method: string) {
      if (method !== 'GET' && method !== 'HEAD') return false;
      if (kind === 'subFrame') return navigation(value);
      return kind !== 'mainFrame' && value.startsWith(prefix) && !value.includes('\\');
    },
    bootstrap: `<script>window.DIAGRAM_ASSET_BASE = ${JSON.stringify(base)};</script>`,
  };
}
