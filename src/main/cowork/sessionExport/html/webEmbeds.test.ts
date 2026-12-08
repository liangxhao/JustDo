import { expect, test } from 'vitest';

import { readSessionExportCanvasEmbed, shareableSessionExportEmbedLink, splitSessionExportWebEmbeds } from './webEmbeds';

test('keeps authored side text and separates the ordinary webpage from its fallback', () => {
  const url = 'https://example.test/summary?team=design#chart';
  expect(splitSessionExportWebEmbeds(`Before [embed url="${url}" title="Report"]Open the report[/embed] after`)).toEqual([
    { type: 'text', text: 'Before ' },
    { type: 'embed', embed: { kind: 'webpage', title: 'Report', url, fallbackText: 'Open the report' } },
    { type: 'text', text: ' after' },
  ]);
});

test('retains code and malformed shortcodes as plain input', () => {
  const code = '```text\n[embed ref="literal" /]\n```\n`[embed ref="inline" /]`';
  const malformed = '[embed ref="first" ref="second" /]';
  expect(splitSessionExportWebEmbeds(`${code}\n\n${malformed}`)).toEqual([
    { type: 'text', text: `${code}\n\n${malformed}` },
  ]);
});

test('preserves hosted locators for Main and redacts locators from display text', () => {
  const route = '/__openclaw__/canvas/documents/report_private/index.html';
  const source = `[embed ref="report_private" title="Report"]Preview at ${route}[/embed]\n` +
    '[embed ref="report_private" url="file:///report.html" /]';
  expect(splitSessionExportWebEmbeds(source)).toEqual([
    { type: 'embed', embed: { kind: 'hosted', target: { url: route }, title: 'Report', fallbackText: 'Preview at …' } },
    { type: 'text', text: '\n' },
    { type: 'embed', embed: { kind: 'unavailable' } },
  ]);
  const absolute = `http://127.0.0.1:18789${route}`;
  expect(splitSessionExportWebEmbeds(`[embed url="${absolute}" height="500" /]`)).toEqual([
    { type: 'embed', embed: { kind: 'hosted', target: { url: absolute }, preferredHeight: 500 } },
  ]);
  const escapedRoute = route.replaceAll('_', '%5F');
  expect(splitSessionExportWebEmbeds(`[embed url="http://127.0.0.1:18789${escapedRoute}" /]`)).toEqual([
    { type: 'embed', embed: { kind: 'unavailable' } },
  ]);
});

test('reads the structured Canvas preview and keeps MCP App previews independent', () => {
  const preview = { kind: 'canvas', render: 'url', ref: 'report_private', title: 'Report', fallbackText: 'Report contents' };
  expect(readSessionExportCanvasEmbed({ type: 'canvas', preview })).toEqual({
    kind: 'hosted', target: { ref: 'report_private' }, title: 'Report', fallbackText: 'Report contents',
  });
  expect(readSessionExportCanvasEmbed({ type: 'canvas', preview: { ...preview, mcpApp: {} } })).toBeUndefined();
  expect(readSessionExportCanvasEmbed({ type: 'canvas', preview: { ...preview, surface: 'tool_card' } })).toBeUndefined();
});

test('keeps ordinary public and enterprise webpage links without copying local targets or credentials', () => {
  for (const source of ['https://example.test/report?team=design#chart', 'https://10.20.30.40/report']) {
    expect(shareableSessionExportEmbedLink(source)).toBe(source);
  }
  for (const source of [
    'http://[::ffff:127.0.0.1]/', 'http://169.254.1.1/', 'http://[fe80::1]/',
    'http://metadata.google.internal/', 'https://gateway.example.test/mcp-app-sandbox',
    'https://example.test/report?accessToken=private', 'https://example.test/report#/view?ticket=private',
    'https://example.test/report?X-Amz-Signature=private',
  ]) {
    expect(shareableSessionExportEmbedLink(source)).toBeUndefined();
  }
});
