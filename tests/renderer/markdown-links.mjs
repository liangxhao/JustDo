import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const entry = await build({
  stdin: {
    contents: [
      "export * from './src/renderer/features/cowork/components/chat/markdown-file-paths.ts';",
      "export * from './src/renderer/features/cowork/components/chat/markdown-file-links.ts';",
      "export * from './src/shared/network/browser-link.ts';",
    ].join('\n'),
    resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
  },
  bundle: true, packages: 'external', write: false, format: 'esm', platform: 'node',
});
const url = new URL('?markdown-links', import.meta.url).href;
const hook = registerHooks({
  load(id, context, next) {
    return id === url ? { source: entry.outputFiles[0].text, shortCircuit: true, format: 'module' } : next(id, context);
  },
});
const { findBareMessageFilePaths, localHtmlNavigationSuffix, mailLinkAddress,
  parseMessageFileDestination, parseMessageFileUrl, workspaceMarkdownPath } = await import(url);
hook.deregister();

test('links preserve a workspace HTML destination and keep its navigation suffix separate', () => {
  const workspace = 'C:\\workspace';
  const link = parseMessageFileDestination('./report%20name.xhtml?q=%2Fguide#chapter', './report%20name.xhtml?q=%2Fguide#chapter');
  assert.equal(workspaceMarkdownPath(workspace, link), 'report name.xhtml');
  assert.equal(localHtmlNavigationSuffix(link.navigationSuffix), '?q=%2Fguide#chapter');
  assert.equal(workspaceMarkdownPath(workspace, parseMessageFileUrl('file:///C:/workspace/%2520.md')), '%20.md');
  assert.equal(workspaceMarkdownPath(workspace, parseMessageFileUrl('file:///C:/private/report.md')), undefined);
  assert.equal(localHtmlNavigationSuffix('//example.com/other'), undefined);
});

test('automatic native file links wait for a definite right boundary', () => {
  const text = '文件：C:/workspace/report.pdf';
  assert.equal(findBareMessageFilePaths(text, { sourceComplete: false }).length, 0);
  assert.equal(findBareMessageFilePaths(text + ' backup.pdf').length, 0);
  assert.equal(findBareMessageFilePaths(text + '，下一句')[0].reference.target, 'C:/workspace/report.pdf');
});

test('document mail links admit an address and discard encoded controls', () => {
  const link = 'mailto:reader@example.com?subject=Report';
  assert.equal(mailLinkAddress(link), link);
  assert.equal(mailLinkAddress('mailto:reader%0A@example.com'), undefined);
  assert.equal(mailLinkAddress('file:///C:/workspace/report.html'), undefined);
});
