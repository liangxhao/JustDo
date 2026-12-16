import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  isMcpAppReadOnly, mcpAppHeaderCapability, McpUiReadOnly, McpUiSharedHeader, readMcpAppSharedHeader,
} from '../../plugins/sdk/app-plugin-sdk/mcp-app.ts';
import { readMcpExport } from '../../src/node/plugins/mcp-ui-export.ts';

test('MCP App SDK reads shared toolbar lanes only when the host provides a complete layout', () => {
  assert.equal(mcpAppHeaderCapability.version, 1);
  const layout = { height: 44, left: 152, right: 96 };
  assert.deepEqual(readMcpAppSharedHeader({ [McpUiSharedHeader]: layout }), layout);
  assert.equal(readMcpAppSharedHeader({ [McpUiSharedHeader]: null }), undefined);
  assert.equal(readMcpAppSharedHeader({ [McpUiSharedHeader]: { ...layout, right: -1 } }), undefined);
  assert.equal(readMcpAppSharedHeader({ [McpUiSharedHeader]: { ...layout, height: Infinity } }), undefined);
  assert.equal(isMcpAppReadOnly({ [McpUiReadOnly]: true }), true);
  assert.equal(isMcpAppReadOnly({ [McpUiReadOnly]: 'true' }), false);
});

test('MCP App export derives a safe filename and preserves embedded bytes', () => {
  const payload = Buffer.from([80, 75, 3, 4]);
  const workbook = {
    uri: 'ui://sample/export/%E8%A1%A8%E6%A0%BC.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    blob: payload.toString('base64'),
  };
  const contents = resource => [{ type: 'resource', resource }];
  assert.deepEqual(readMcpExport(contents(workbook)), { name: '表格.xlsx', extension: 'xlsx', bytes: payload });
  assert.equal(readMcpExport(contents({ ...workbook, uri: 'ui://sample/export/report.xlsm' })), undefined);
  assert.equal(readMcpExport(contents({ ...workbook, uri: 'ui://sample/export/private%2Freport.xlsx' })), undefined);
  assert.equal(readMcpExport(contents({ ...workbook, uri: 'ui://sample/export/COM1.xlsx' })), undefined);
  assert.equal(readMcpExport([{ type: 'resource_link', uri: workbook.uri }]), undefined);
  assert.equal(readMcpExport(contents({ ...workbook, text: 'ambiguous' })), undefined);
});
