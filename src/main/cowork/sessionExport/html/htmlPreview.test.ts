// @vitest-environment jsdom
import { expect, test } from 'vitest';

import { renderSessionExportHtmlFrame } from './htmlPreview';

test('retains the hosted document and height inside the sandboxed frame', () => {
  const preview = {
    htmlOpen: '<html lang="zh-CN" class="report">',
    head: '<style>.report p { color: blue; }</style>',
    body: '<body><p>Saved report</p></body>',
  };
  const source = renderSessionExportHtmlFrame(preview, 'Example "report"', { widget: false, height: 510 });
  const parser = new DOMParser();
  const document = parser.parseFromString(source, 'text/html');
  const frame = document.querySelector('iframe')!;
  const child = parser.parseFromString(frame.srcdoc, 'text/html');
  expect(frame.title).toBe('Example "report"');
  expect(frame.height).toBe('510');
  expect(frame.getAttribute('sandbox')).toBe('');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(child.documentElement.lang).toBe('zh-CN');
  expect(child.documentElement.className).toBe('report');
  expect(child.querySelectorAll('style')).toHaveLength(1);
  expect(child.querySelector('style')?.outerHTML).toBe(preview.head);
  expect(child.body.textContent).toBe('Saved report');
  expect(child.querySelector('meta[http-equiv]')?.getAttribute('content')).toContain("default-src 'none'");
  expect(renderSessionExportHtmlFrame(preview, 'Widget', { widget: true })).toContain('--accent-fill: var(--accent);');
});
