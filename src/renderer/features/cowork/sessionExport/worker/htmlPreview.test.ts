// @vitest-environment jsdom
import { Buffer } from 'node:buffer';

import { SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT, type SessionExportHtmlResource } from '@shared/cowork/sessionExportHtmlPreview';
import { expect, test } from 'vitest';

import { collectSessionExportHtmlResources, prepareSessionExportHtmlPreview } from './htmlPreview';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXbUAAAAASUVORK5CYII=';

function parsePreview(preview: NonNullable<ReturnType<typeof prepareSessionExportHtmlPreview>>): Document {
  return new DOMParser().parseFromString(
    preview.htmlOpen + '<head>' + preview.head + '</head>' + preview.body + '</html>', 'text/html',
  );
}

test('preserves ordinary authored HTML, SVG, CSS and controls with only inert navigation', () => {
  const source = [
    '<!doctype html><html lang="zh" dir="rtl" class="root" data-theme="solar"><head>',
    '<title>Widget</title><base href="https://private.example/"><meta http-equiv="refresh" content="0;url=bad">',
    '<style>@layer skin{[data-state=ready]{animation: enter 1s}}@keyframes enter{to{opacity:1}}</style>',
    '</head><body class="custom" style="color:var(--text)"><section data-state="ready" onclick="attack()">',
    '<h1>报告</h1><details open><summary>趋势</summary>本地展开</details>',
    '<img alt="Chart" src="' + png + '"><svg viewBox="0 0 20 20">',
    '<path id="guide" d="M0,0 H10"/><text><textPath href="#guide">Curve</textPath></text></svg>',
    '<form action="https://private.example/submit"><input value="42"><input type="range" value="5">',
    '<input type="password" value="stored password"><input type="hidden" value="hidden credential">',
    '<button type="submit">Submit</button></form>',
    '<a href="#guide" target="_blank">Local</a><a href="https://private.example/" ping="/private">Remote</a>',
    '<script>attack()</script><template><b onclick="attack()">Template</b><script>attack()</script></template>',
    '<iframe srcdoc="<p>nested</p>"></iframe></section></body></html>',
  ].join('');
  const preview = prepareSessionExportHtmlPreview(source);
  expect(preview).toBeDefined();
  const doc = parsePreview(preview!);
  expect(doc.documentElement.getAttribute('data-theme')).toBe('solar');
  expect(doc.documentElement.className).toBe('root');
  expect(doc.documentElement.lang).toBe('zh');
  expect(doc.documentElement.dir).toBe('rtl');
  expect(doc.body.className).toBe('custom');
  expect(doc.body.getAttribute('style')).toBe('color:var(--text)');
  expect(doc.querySelector('details')?.open).toBe(true);
  expect(doc.querySelector('[data-state]')?.getAttribute('data-state')).toBe('ready');
  expect(doc.querySelector('style')?.textContent).toBe('@layer skin{[data-state=ready]{animation: enter 1s}}@keyframes enter{to{opacity:1}}');
  expect(doc.querySelector('img')?.getAttribute('src')).toBe(png);
  expect(doc.querySelector('textPath')?.getAttribute('href')).toBe('#guide');
  expect(doc.querySelector('form input')?.value).toBe('42');
  expect(doc.querySelector<HTMLInputElement>('input[type=range]')?.value).toBe('5');
  expect(doc.querySelector<HTMLInputElement>('input[type=password]')?.value).toBe('');
  expect(doc.querySelector<HTMLInputElement>('input[type=hidden]')?.value).toBe('');
  expect(preview!.body).not.toMatch(/stored password|hidden credential/u);
  expect(doc.querySelector('form button')?.disabled).toBe(false);
  expect([...doc.querySelectorAll('a')].map(anchor => anchor.getAttribute('href'))).toEqual(['#guide', null]);
  expect(doc.querySelector('base, [http-equiv], script, iframe, [onclick], [ping], [action], [target]')).toBeNull();
  expect(doc.querySelector('template')?.innerHTML).toBe('<b>Template</b>');
});

test('collects and inlines declared assets with the correct stylesheet base while retaining raw CSS syntax', () => {
  const source = [
    '<head><link rel="stylesheet" href="../styles/theme.css" media="print">',
    '<style>.local { background-image:url("./local.png") } .title { content:"url(ignore.png)" }</style></head>',
    '<body><picture><source srcset="image.png 1x, image-2x.png 2x">',
    '<img src="image.png" srcset="' + png + ' 1x, //external.invalid/image.png 2x"></picture>',
    '<div style="background: url(../inline.png)"></div><img src="https://external.invalid/photo.png"></body>',
  ].join('');
  const style: SessionExportHtmlResource = {
    kind: 'stylesheet', reference: '../styles/theme.css',
    value: '@layer skin { .card { background: url(../texture.png); content: "</style><p>fake</p>"; } }',
  };
  expect(collectSessionExportHtmlResources(source, [style])).toEqual([
    { kind: 'stylesheet', reference: '../styles/theme.css' },
    { kind: 'asset', reference: './local.png' },
    { kind: 'asset', reference: 'image.png' },
    { kind: 'asset', reference: 'image-2x.png' },
    { kind: 'asset', reference: '//external.invalid/image.png' },
    { kind: 'asset', reference: '../inline.png' },
    { kind: 'asset', reference: 'https://external.invalid/photo.png' },
    { kind: 'asset', reference: '../texture.png', stylesheet: '../styles/theme.css' },
  ]);

  const preview = prepareSessionExportHtmlPreview(source, [
    style,
    { kind: 'asset', reference: 'image.png', value: png },
    { kind: 'asset', reference: './local.png', value: png },
    { kind: 'asset', reference: '../texture.png', stylesheet: '../styles/theme.css', value: png },
  ]);
  expect(preview).toBeDefined();
  const doc = parsePreview(preview!);
  const [linked, inline] = [...doc.querySelectorAll('style')];
  expect(linked.getAttribute('media')).toBe('print');
  expect(linked.textContent).toContain('@layer skin { .card { background: url("' + png + '")');
  expect(linked.textContent).toContain('\\3c /style');
  expect(doc.querySelector('head p, link')).toBeNull();
  expect(inline.textContent).toContain('content:"url(ignore.png)"');
  expect(inline.textContent).toContain('url("' + png + '")');
  expect(doc.querySelector('source')?.getAttribute('srcset')).toBe(png + ' 1x');
  expect(doc.querySelector('img')?.getAttribute('src')).toBe(png);
  expect(doc.querySelector('img')?.getAttribute('srcset')).toBe(png + ' 1x');
  expect(doc.querySelector('body > img')?.hasAttribute('src')).toBe(false);
});

test('keeps a valid document whose visible content is generated entirely by CSS', () => {
  const preview = prepareSessionExportHtmlPreview(
    '<!doctype html><html><head><style>body::before{content:"CSS-only content"}</style></head><body></body></html>',
  );
  expect(preview?.head).toContain('CSS-only content');
  expect(preview?.body).toBe('<body></body>');
});

test('does not emit an iframe when removed scripts were the only possible display', () => {
  expect(prepareSessionExportHtmlPreview('<div id="app"></div><script>makeChart()</script>')).toBeUndefined();
  expect(prepareSessionExportHtmlPreview('<style>#app::before{content:"Report"}</style><div id="app"></div><script>refresh()</script>'))
    .toMatchObject({ body: '<body><div id="app"></div></body>' });
});

test('uses root-relative and absolute resources only when Main supplied their bytes', () => {
  const rootRelative = '/__openclaw__/canvas/documents/doc-one/diagram.png';
  const absolute = 'http://127.0.0.1:4321' + rootRelative;
  const external = 'https://external.invalid/diagram.png';
  const source = '<img src="' + rootRelative + '"><img src="' + absolute + '"><img src="' + external + '">';
  expect(collectSessionExportHtmlResources(source)).toEqual(
    [rootRelative, absolute, external].map(reference => ({ kind: 'asset', reference })),
  );
  const doc = parsePreview(prepareSessionExportHtmlPreview(source, [
    { kind: 'asset', reference: rootRelative, value: png },
    { kind: 'asset', reference: absolute, value: png },
  ])!);
  expect([...doc.querySelectorAll('img')].map(image => image.getAttribute('src'))).toEqual([png, png, null]);
});

test('keeps an admitted asset whose base64 exceeds the HTML source limit', () => {
  const payload = Buffer.concat([
    Buffer.from(png.slice('data:image/png;base64,'.length), 'base64'),
    Buffer.alloc(Math.ceil(SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT * 0.8)),
  ]);
  const value = 'data:image/png;base64,' + payload.toString('base64');
  expect(value.length).toBeGreaterThan(SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT);
  const preview = prepareSessionExportHtmlPreview('<img src="large.png">', [
    { kind: 'asset', reference: 'large.png', value },
  ]);
  expect(preview?.body.length).toBe(value.length + '<body><img src=""></body>'.length);
  expect(preview?.body.includes(value)).toBe(true);
});
