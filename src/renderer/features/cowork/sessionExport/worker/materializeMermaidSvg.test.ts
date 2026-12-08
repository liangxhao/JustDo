// @vitest-environment jsdom

import { INLINE_SVG_NAMESPACE } from '@shared/cowork/sessionExportSvg';
import { expect, test } from 'vitest';

import { materializeMermaidSvg } from './materializeMermaidSvg';

const svg = (body: string) =>
  `<svg xmlns="${INLINE_SVG_NAMESPACE}" xmlns:xlink="http://www.w3.org/1999/xlink" id="old" ` +
  `width="100%" viewBox="0 0 92 46">${body}</svg>`;

test('materializes one SVG with its own references and no authored stylesheet', () => {
  const source = svg('<style>#old rect{fill:green}</style><defs><rect id="shape" width="12" height="12"/></defs>' +
    '<use xlink:href="#shape"/><text>from &lt;code&gt;</text>');
  const markup = materializeMermaidSvg(source, 'diagram-one');
  expect(markup).toBeDefined();
  const result = new DOMParser().parseFromString(markup!, 'image/svg+xml');

  expect(result.documentElement.namespaceURI).toBe(INLINE_SVG_NAMESPACE);
  expect(result.documentElement.id).toBe('diagram-one');
  expect(result.documentElement.getAttribute('width')).toBe('92');
  expect(result.querySelector('style, [style]')).toBeNull();
  const shapeId = result.querySelector('rect')?.id;
  expect(shapeId).toMatch(/^diagram-one-/u);
  expect(result.querySelector('use')?.getAttribute('href')).toBe(`#${shapeId}`);
  expect(result.querySelector('use')?.getAttribute('xlink:href')).toBeNull();
  expect(result.querySelector('text')?.textContent).toBe('from <code>');
});

test('preserves CSS radii on the exported shapes without their inline styles', () => {
  const markup = materializeMermaidSvg(svg(
    '<rect rx="0" ry="0" width="40" height="40" style="rx:16px;ry:20px"/>' +
    '<ellipse rx="5" ry="5" style="ry:20%"/><circle r="4" style="r:10%"/>',
  ), 'diagram-rounded');
  expect(markup).toBeDefined();
  const result = new DOMParser().parseFromString(markup!, 'image/svg+xml');
  expect(result.querySelector('rect')?.getAttribute('rx')).toBe('16px');
  expect(result.querySelector('rect')?.getAttribute('ry')).toBe('20px');
  expect(result.querySelector('ellipse')?.getAttribute('ry')).toBe('20%');
  expect(result.querySelector('circle')?.getAttribute('r')).toBe('10%');
  expect(result.querySelector('[style]')).toBeNull();
});

test('preserves timeline paths that repeat a decorative ID', () => {
  const markup = materializeMermaidSvg(svg(
    '<path id="node-undefined" d="M0 0H20"/><path id="node-undefined" d="M0 10H20"/>',
  ), 'diagram-timeline');
  expect(markup).toBeDefined();
  const result = new DOMParser().parseFromString(markup!, 'image/svg+xml');
  expect([...result.querySelectorAll('path')].map(path => path.getAttribute('d')))
    .toEqual(['M0 0H20', 'M0 10H20']);
  expect(result.querySelector('path[id]')).toBeNull();
});

test.each([
  '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">HTML</div></foreignObject>',
  '<script>untrusted content</script>',
  '<g onclick="untrusted content"><circle r="4"/></g>',
  '<use href="file:///C:/asset.svg#shape"/>',
  '<use href="#outside"/>',
  '<g id="repeat"/><g id="repeat"/><use href="#repeat"/>',
  '<desc id="note">Details</desc><g id="repeat"/><g id="repeat" aria-describedby="note repeat"/>',
])('refuses a diagram that cannot be reconstructed as inert SVG (%s)', part => {
  expect(materializeMermaidSvg(svg(part), 'diagram-one')).toBeUndefined();
});
