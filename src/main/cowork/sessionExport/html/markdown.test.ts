// @vitest-environment jsdom
import { expect, test } from 'vitest';

import { renderSessionExportMarkdown, renderSessionExportMarkdownWithDiagrams } from './markdown';

function render(source: string): HTMLElement {
  const output = renderSessionExportMarkdown(source, '图片', '查看详情');
  return new DOMParser().parseFromString(output, 'text/html').body;
}

test('recognizes bare web addresses with the same boundaries as desktop messages', () => {
  const nested = 'http://example.com/a(b(c)d)e?q=(x(y))#section';
  const query = 'https://example.com/guide?mode=plain&lang=zh';
  const source = `查看（${nested}）后续正文，参考 ${query}；另有 example.com/ref。`;
  const html = render(source);

  expect([...html.querySelectorAll('a')].map(link => [link.getAttribute('href'), link.textContent])).toEqual([
    [nested, nested],
    [query, query],
  ]);
  expect(html.textContent?.trim()).toBe(source);
});

test('renders nested Markdown disclosures with native open state and a localized fallback', () => {
  const html = render([
    '<details>',
    '<summary>查看 **结果**</summary>',
    '',
    '外层正文',
    '',
    '<details open>',
    '<summary></summary>',
    '',
    '内层 *正文*',
    '</details>',
    '</details>',
  ].join('\n'));

  const outer = html.querySelector<HTMLDetailsElement>('details.markdown-disclosure')!;
  const inner = outer.querySelector<HTMLDetailsElement>('details.markdown-disclosure')!;
  expect(outer.open).toBe(false);
  expect(outer.querySelector(':scope > summary strong')?.textContent).toBe('结果');
  expect(inner.open).toBe(true);
  expect(inner.querySelector(':scope > summary')?.textContent).toBe('查看详情');
  expect(inner.querySelector('em')?.textContent).toBe('正文');
});

test('keeps unrelated HTML, disclosure attributes, and code examples inert', () => {
  const html = render([
    '<details><summary>安全内容</summary>',
    '',
    '<script>shareTestMarker</script>',
    '<img src="https://example.test/private.png">',
    '',
    '```html',
    '<details><summary>代码</summary></details>',
    '```',
    '',
    '</details>',
    '',
    '<details open onclick="shareTestMarker">不支持的属性</details>',
  ].join('\n'));

  expect(html.querySelectorAll('details')).toHaveLength(1);
  expect(html.querySelector('script, img, [onclick]')).toBeNull();
  expect(html.querySelector('details code')?.textContent).toContain('<details><summary>代码</summary></details>');
  expect(html.textContent).toContain('<script>shareTestMarker</script>');
  expect(html.textContent).toContain('<details open onclick="shareTestMarker">不支持的属性</details>');
});

test('keeps disclosure offsets after Unicode text and raw HTML boundaries', () => {
  const html = render([
    'İ'.repeat(32), '',
    '<!-- comment -->', '',
    '<details><summary>Continue</summary>', 'Content', '</details>',
  ].join('\n'));

  expect(html.querySelector('details > summary')?.textContent).toBe('Continue');
  expect(html.querySelector('details p')?.textContent).toBe('Content');
});

test('renders actual nested Mermaid fences as inline SVG with expandable source', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">' +
    '<text aria-label="Plain onload=zero">Example src="config.ts"</text></svg>';
  const sources: string[] = [];
  const output = await renderSessionExportMarkdownWithDiagrams([
    '> ```Mermaid',
    '> flowchart LR; A-->B',
    '> ```',
    '',
    '````text',
    '```mermaid',
    'literal fence',
    '```',
    '````',
    '',
    '```mermaid',
    'sequenceDiagram',
    'A->>B: Hello',
    '```',
  ].join('\n'), '图片', '图表源码', async source => {
    sources.push(source);
    return svg;
  });
  const body = new DOMParser().parseFromString(output, 'text/html').body;

  expect(sources).toEqual(['flowchart LR; A-->B\n', 'sequenceDiagram\nA->>B: Hello\n']);
  expect(body.querySelectorAll('.diagram-svg > svg')).toHaveLength(2);
  expect(body.querySelector('img, script')).toBeNull();
  expect(body.querySelector('blockquote .diagram-svg')?.getAttribute('aria-label')).toBe('图片');
  expect(body.querySelector('blockquote .diagram-svg text')?.textContent).toBe('Example src="config.ts"');
  expect(body.querySelector('blockquote .diagram-source summary')?.textContent).toBe('图表源码');
  expect(body.querySelector('blockquote .diagram-source code')?.textContent).toContain('flowchart LR; A-->B');
  expect(body.textContent).toContain('literal fence');
});

test('keeps local marker references and leaves SVG markup outside the inline profile in image mode', async () => {
  const graph = (id: string, content: string) => `<svg xmlns="http://www.w3.org/2000/svg" id="${id}">${content}</svg>`;
  const sources = ['flowchart LR; A-->B', 'flowchart LR; C-->D', 'flowchart TD; E-->F'];
  const diagrams = [
    graph('first', '<defs><marker id="first-arrow"><path d="M0 0 9 4 0 8"/></marker></defs>' +
      '<path d="M0 0 50 20" marker-end="url(#first-arrow)"/>'),
    graph('second', '<path d="M0 0 50 20" marker-end="url(#first-arrow)"/>'),
    graph('third', '<style>.node{fill:pink}</style><foreignObject width="10" height="10">' +
      '<div xmlns="http://www.w3.org/1999/xhtml">Rich label</div></foreignObject>'),
  ];
  const output = await renderSessionExportMarkdownWithDiagrams(
    sources.map(source => `\`\`\`mermaid\n${source}\n\`\`\``).join('\n\n'), '图片', '图表源码',
    async source => diagrams[sources.indexOf(source.trim())],
  );
  const body = new DOMParser().parseFromString(output, 'text/html').body;

  expect(body.querySelectorAll('.diagram-svg > svg')).toHaveLength(1);
  expect(body.querySelector('#first [marker-end]')?.getAttribute('marker-end')).toBe('url(#first-arrow)');
  expect(body.querySelector('#first marker')?.id).toBe('first-arrow');
  expect(body.querySelectorAll('.diagram-image')).toHaveLength(2);
  expect(body.querySelector('#second, #third, style, foreignObject')).toBeNull();
});

test('retains readable source when diagram rendering fails or returns an unsafe or oversized image', async () => {
  const svg = (content: string) => `<svg xmlns="http://www.w3.org/2000/svg">${content}</svg>`;
  const sources = ['failure', 'active', 'external', 'handler', 'oversized'];
  const output = await renderSessionExportMarkdownWithDiagrams(
    sources.map(source => `\`\`\`mermaid\n${source}\n\`\`\``).join('\n\n'), '图片', '图表源码',
    async source => {
      if (source.startsWith('failure')) throw new Error('invalid diagram');
      if (source.startsWith('active')) return svg('<script>active</script>');
      if (source.startsWith('external')) return svg('<image href="https://example.test/asset"/>');
      if (source.startsWith('handler')) return svg('<text onload="active">label</text>');
      return svg('x'.repeat(2 * 1024 * 1024));
    },
  );
  const body = new DOMParser().parseFromString(output, 'text/html').body;

  expect(body.querySelector('img, svg, script')).toBeNull();
  expect([...body.querySelectorAll('pre code')].map(code => code.textContent?.trim())).toEqual(sources);
});
