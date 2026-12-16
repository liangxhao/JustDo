import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';

const { outputFiles } = await build({
  absWorkingDir: resolve(import.meta.dirname, '../..'),
  entryPoints: ['src/main/browser/agent/browser-frame-ax.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
});
const { projectBrowserFrameAx } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

const ax = (nodeId, role, name, options = {}) => ({ nodeId, role: { value: role }, name: { value: name }, ...options });
const tree = [
  ax('1', 'RootWebArea', 'Internal frame title', { frameId: 'child', childIds: ['2', '3', '4', '5', '6', '7', '8', '11'] }),
  ax('2', 'heading', 'Shipping details'),
  ax('3', 'button', 'Confirm delivery', { value: { value: 'raw field value' }, description: { value: 'unshared description' } }),
  ax('4', 'textbox', 'Password', { childIds: ['9'] }),
  ax('5', 'link', 'https://portal.example/orders?code=private#account'),
  ax('6', 'iframe', 'Nested payment window', { childIds: ['10'] }),
  ax('7', 'StaticText', 'Another origin text', { frameId: 'different' }),
  ax('8', 'StaticText', 'Your verification code is 123456'),
  ax('9', 'StaticText', 'private editor value'),
  ax('10', 'StaticText', 'nested child text'),
  ax('11', 'textbox', 'Delivery note', { childIds: ['12'], value: { value: 'typed but unread' } }),
  ax('12', 'StaticText', 'typed but unread'),
];

test('cross-origin accessibility projects only eligible labels in the exact document subtree', () => {
  assert.deepEqual(projectBrowserFrameAx(tree, 'child', {}), [
    { role: 'heading', name: 'Shipping details' },
    { role: 'button', name: 'Confirm delivery' },
    { role: 'link', name: 'https://portal.example/orders' },
    { role: 'textbox', name: 'Delivery note' },
  ]);
  assert.deepEqual(projectBrowserFrameAx(tree, 'another-frame', {}), []);
});

test('cross-origin accessibility filters and bounds approved output', () => {
  assert.deepEqual(projectBrowserFrameAx(tree, 'child', { interactive: true, query: 'delivery', maxChars: 7, limit: 1 }),
    [{ role: 'button', name: 'Confirm' }]);
});
