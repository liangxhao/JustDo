import {
  SESSION_EXPORT_HTML_PREVIEW_ASSET_LIMIT,
  SESSION_EXPORT_HTML_PREVIEW_OUTPUT_LIMIT,
  SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT,
  type SessionExportHtmlPreview,
  type SessionExportHtmlResource,
  type SessionExportHtmlResourceReference,
} from '@shared/cowork/sessionExportHtmlPreview';

const MAX_ELEMENTS = 50_000;
const HTML_NS = 'http://www.w3.org/1999/xhtml';
const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const mediaSources = new Set(['img', 'audio', 'video', 'source', 'track']);
const nestedDocuments = new Set(['iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'portal', 'fencedframe']);
const visibleContent = 'style, [style], img[src], img[srcset], img[alt]:not([alt=""]), svg, hr, details, ' +
  'input:not([type="hidden"]), button, select, textarea, audio[controls], video[controls], video[poster]';

function parsePreview(source: string): Document | undefined {
  if (source.length > SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT || !source.trim()) return;
  // A parsed HTML document has no browsing context. Never adopt its nodes in this worker.
  return new DOMParser().parseFromString(source, 'text/html');
}

function resourceReference(value: string): string | undefined {
  const reference = value.trim();
  if (!reference || reference.length > 8_192 || reference.startsWith('#')) return;
  const scheme = /^[a-z][a-z\d+.-]*:/iu.exec(reference)?.[0].toLowerCase();
  if (scheme && scheme !== 'http:' && scheme !== 'https:') return;
  // Main resolves candidate URLs and admits resource bytes only inside the captured document.
  return reference;
}

function passiveData(value: string): boolean {
  return /^data:(?:(?:image|audio|video|font)\/[a-z\d.+-]+|application\/(?:font-woff|vnd\.ms-fontobject)|text\/vtt)(?:[;,])/iu.test(value);
}

const isHtml = (element: Element, name: string) => element.namespaceURI === HTML_NS && element.localName === name;
const isSvg = (element: Element, name: string) => element.namespaceURI === SVG_NS && element.localName === name;
const svgHref = (element: Element) => element.getAttribute('href') ?? element.getAttributeNS(XLINK_NS, 'href');
const stylesheetHref = (element: Element) =>
  isHtml(element, 'link') && element.getAttribute('rel')?.trim().toLowerCase() === 'stylesheet' && !element.hasAttribute('disabled')
    ? resourceReference(element.getAttribute('href') ?? '')
    : undefined;

const resourceKey = ({ kind, reference, stylesheet }: SessionExportHtmlResourceReference) =>
  JSON.stringify([kind, reference, stylesheet]);

function decodeCssEscapes(value: string): string {
  return value.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|([^\r\n\f])|\r\n|[\r\n\f])/giu,
    (_match, hex: string | undefined, character: string | undefined) => {
      if (!hex) return character ?? '';
      const codepoint = Number.parseInt(hex, 16);
      return codepoint > 0 && codepoint <= 0x10ffff ? String.fromCodePoint(codepoint) : '\ufffd';
    });
}

// Keep comments, quoted strings and all CSS rule syntax intact. Only URL tokens are visited.
const cssTokens = /\/\*[\s\S]*?\*\/|(?<![\w-])url\(\s*(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)'|((?:\\[\s\S]|[^\\'"()\s])*))\s*\)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/giu;

function transformCss(source: string, resolve: (url: string) => string | undefined, collect = false): string {
  return source.replace(cssTokens, (token, double: string | undefined, single: string | undefined, bare: string | undefined,
    offset: number) => {
    const authoredUrl = double ?? single ?? bare;
    if (authoredUrl === undefined) return token;
    // CSS imports stay under the iframe policy and never start another privileged read.
    if (/@import[ \t\r\n\f]*$/iu.test(source.slice(Math.max(0, offset - 32), offset))) return token;
    const url = decodeCssEscapes(authoredUrl).trim();
    const resolved = resolve(url);
    if (collect || resolved === url) return token;
    if (!resolved) return 'url("data:,")';
    return 'url("' + resolved.replace(/["\\\r\n\f]/gu, value => '\\' + value.codePointAt(0)!.toString(16) + ' ') + '")';
  });
}

/** Parse candidate boundaries according to srcset's URL and descriptor steps. */
function transformSrcset(source: string, resolve: (url: string) => string | undefined): string {
  const candidates: string[] = [];
  let index = 0;
  while (index < source.length) {
    while (index < source.length && /[\s,]/u.test(source[index])) index++;
    const start = index;
    while (index < source.length && !/\s/u.test(source[index])) index++;
    const url = source.slice(start, index).replace(/,+$/u, '');
    if (!url) continue;
    const hadDelimiter = source[start + url.length] === ',';
    const descriptorStart = index;
    let depth = 0;
    if (!hadDelimiter) {
      while (index < source.length && (source[index] !== ',' || depth)) {
        if (source[index] === '(') depth++;
        if (source[index] === ')' && depth) depth--;
        index++;
      }
    }
    const descriptor = source.slice(descriptorStart, index).trim();
    const resolved = resolve(url);
    if (resolved) candidates.push(descriptor ? resolved + ' ' + descriptor : resolved);
  }
  return candidates.join(', ');
}

function visitElementAssets(element: Element, resolve: (url: string) => string | undefined, rewrite: boolean): void {
  const update = (attribute: string) => {
    const authored = element.getAttribute(attribute);
    if (authored === null) return;
    const resolved = attribute === 'srcset' ? transformSrcset(authored, resolve) : resolve(authored.trim());
    if (!rewrite) return;
    if (resolved) element.setAttribute(attribute, resolved);
    else element.removeAttribute(attribute);
  };
  if (isSvg(element, 'image')) {
    const authored = svgHref(element);
    const resolved = authored ? resolve(authored.trim()) : undefined;
    if (rewrite) {
      element.removeAttributeNS(XLINK_NS, 'href');
      element.removeAttribute('xlink:href');
      if (resolved) element.setAttribute('href', resolved);
      else element.removeAttribute('href');
    }
  }
  if (element.namespaceURI !== HTML_NS) return;
  if (mediaSources.has(element.localName)) update('src');
  if (isHtml(element, 'video')) update('poster');
  if (isHtml(element, 'img') || isHtml(element, 'source')) update('srcset');
  if (isHtml(element, 'body') || isHtml(element, 'table') || isHtml(element, 'td') || isHtml(element, 'th'))
    update('background');
}

export function collectSessionExportHtmlResources(
  source: string,
  styles: readonly SessionExportHtmlResource[] = [],
): SessionExportHtmlResourceReference[] {
  const parsed = parsePreview(source);
  if (!parsed) return [];
  const elements = parsed.querySelectorAll('*');
  if (elements.length > MAX_ELEMENTS) return [];
  const resources = new Map<string, SessionExportHtmlResourceReference>();
  const add = (kind: SessionExportHtmlResourceReference['kind'], source: string, stylesheet?: string) => {
    const reference = resourceReference(source);
    if (!reference || resources.size >= SESSION_EXPORT_HTML_PREVIEW_ASSET_LIMIT) return;
    const entry = { kind, reference, ...(stylesheet ? { stylesheet } : {}) };
    resources.set(resourceKey(entry), entry);
  };
  const collectAsset = (url: string, stylesheet?: string): undefined => { add('asset', url, stylesheet); };
  const declaredStylesheets = new Set<string>();
  for (const element of elements) {
    const stylesheet = stylesheetHref(element);
    if (!stylesheet) continue;
    declaredStylesheets.add(stylesheet);
    add('stylesheet', stylesheet);
  }
  for (const element of elements) {
    if (resources.size >= SESSION_EXPORT_HTML_PREVIEW_ASSET_LIMIT) break;
    if (element.localName === 'style' && element.textContent)
      transformCss(element.textContent, collectAsset, true);
    const style = element.getAttribute('style');
    if (style) transformCss(style, collectAsset, true);
    visitElementAssets(element, collectAsset, false);
  }
  for (const stylesheet of styles) {
    if (resources.size >= SESSION_EXPORT_HTML_PREVIEW_ASSET_LIMIT) break;
    if (stylesheet.kind !== 'stylesheet' || !declaredStylesheets.has(stylesheet.reference) ||
      stylesheet.value.length > SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT) continue;
    transformCss(stylesheet.value, url => collectAsset(url, stylesheet.reference), true);
  }
  return [...resources.values()];
}

export function prepareSessionExportHtmlPreview(
  source: string,
  resources: readonly SessionExportHtmlResource[] = [],
): SessionExportHtmlPreview | undefined {
  const parsed = parsePreview(source);
  if (!parsed) return;
  const supplied = new Map(resources.slice(0, SESSION_EXPORT_HTML_PREVIEW_ASSET_LIMIT)
    .filter(resource => resource.value.length <= (resource.kind === 'stylesheet'
      ? SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT : SESSION_EXPORT_HTML_PREVIEW_OUTPUT_LIMIT))
    .map(resource => [resourceKey(resource), resource.value]));
  // Bound duplicate asset expansion before constructing the final document.
  let remaining = SESSION_EXPORT_HTML_PREVIEW_OUTPUT_LIMIT - source.length;
  const resolve = (url: string, stylesheet?: string) => {
    if (url.startsWith('#') || passiveData(url)) return url;
    const reference = resourceReference(url);
    const value = reference ? supplied.get(resourceKey({ kind: 'asset', reference, stylesheet })) : undefined;
    if (!value || !passiveData(value) || value.length > remaining) return;
    remaining -= value.length;
    return value;
  };
  const cleanCss = (css: string, stylesheet?: string) =>
    transformCss(css, url => resolve(url, stylesheet)).replace(/<\/style/giu, '\\3c /style');

  let removedActiveContent = false;
  const elements = [...parsed.querySelectorAll('*')];
  for (const element of elements) {
    if (elements.length > MAX_ELEMENTS) return;
    if (isHtml(element, 'template')) {
      const templateElements = (element as HTMLTemplateElement).content.querySelectorAll('*');
      if (elements.length + templateElements.length > MAX_ELEMENTS) return;
      for (const child of templateElements) elements.push(child);
    }
    const name = element.localName.toLowerCase();
    if (name === 'script' || nestedDocuments.has(name)) {
      removedActiveContent = true;
      element.remove();
      continue;
    }
    if (isHtml(element, 'base') ||
      (isHtml(element, 'meta') && element.getAttribute('http-equiv')?.trim().toLowerCase() === 'refresh')) {
      element.remove();
      continue;
    }
    if (isHtml(element, 'link')) {
      const reference = stylesheetHref(element);
      const stylesheet = reference ? supplied.get(resourceKey({ kind: 'stylesheet', reference })) : undefined;
      if (stylesheet && stylesheet.length <= remaining) {
        remaining -= stylesheet.length;
        const style = parsed.createElement('style');
        const media = element.getAttribute('media');
        if (media) style.setAttribute('media', media);
        style.textContent = cleanCss(stylesheet, reference);
        element.replaceWith(style);
      } else {
        element.remove();
      }
      continue;
    }
    for (const attribute of element.getAttributeNames()) {
      if (/^on|^xml:base$/iu.test(attribute) || ['action', 'formaction', 'ping', 'autofocus'].includes(attribute))
        element.removeAttribute(attribute);
    }
    if (isHtml(element, 'input') && ['hidden', 'password'].includes((element as HTMLInputElement).type))
      element.removeAttribute('value');
    const href = svgHref(element);
    if (name === 'a' || name === 'area') {
      if (!href?.trim().startsWith('#')) {
        element.removeAttribute('href');
        element.removeAttribute('xlink:href');
        element.removeAttributeNS(XLINK_NS, 'href');
      }
      element.removeAttribute('target');
    } else if (element.namespaceURI !== HTML_NS && !isSvg(element, 'image') && href && !href.trim().startsWith('#')) {
      element.removeAttribute('href');
      element.removeAttribute('xlink:href');
      element.removeAttributeNS(XLINK_NS, 'href');
    }
    if (name === 'style' && element.textContent) element.textContent = cleanCss(element.textContent);
    const style = element.getAttribute('style');
    if (style) element.setAttribute('style', transformCss(style, resolve));
    visitElementAssets(element, resolve, true);
    element.removeAttribute('srcdoc');
    if (element.namespaceURI !== HTML_NS || !mediaSources.has(name)) element.removeAttribute('src');
  }
  if (removedActiveContent && !parsed.body.textContent?.trim() && !parsed.querySelector(visibleContent)) return;
  const htmlOpen = (parsed.documentElement.cloneNode(false) as HTMLElement).outerHTML.slice(0, -'</html>'.length);
  const head = parsed.head.innerHTML;
  const body = parsed.body.outerHTML;
  if (htmlOpen.length + head.length + body.length <= SESSION_EXPORT_HTML_PREVIEW_OUTPUT_LIMIT) return { htmlOpen, head, body };
}
