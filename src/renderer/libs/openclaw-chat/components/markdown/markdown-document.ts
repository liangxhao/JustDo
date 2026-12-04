import DOMPurify, { type Config } from 'dompurify';

export type ResolveMarkdownDocumentReference = (
  reference: string,
  kind: 'image' | 'link',
) => string | null;

const generatedAttributes = ['class', 'style', 'data-code'];
const generatedAttributePattern = / (class|style|data-code)="[^"]*"/gu;
const rawHtmlMarkerPattern = /\u0000(\d+)\u0000/gu;
const inlineDataImagePattern = /^data:image\/[a-z0-9.+-]+;base64,/iu;

export function stashMarkdownDocumentHtml(chunks: string[], html: string): string {
  // Markdown-it's normalizer replaces null characters before parsing.
  return `\u0000${chunks.push(html) - 1}\u0000`;
}

export function sanitizeMarkdownDocument(
  rendered: string,
  rawHtml: string[],
  baseOptions: Config,
  resolveReference: ResolveMarkdownDocumentReference,
): string {
  // Only generated code controls, highlighting, tables and formulas can supply
  // classes, styles and clipboard payloads. Restore raw HTML after marking them.
  const prefix = `data-${crypto.randomUUID()}-`;
  const markedAttributes = generatedAttributes.map(attribute => `${prefix}${attribute}`);
  const html = rendered
    .replace(generatedAttributePattern, attribute => ` ${prefix}${attribute.slice(1)}`)
    .replace(rawHtmlMarkerPattern, (_, index: string) => rawHtml[Number(index)]);

  // The template keeps file-authored resources inert during parsing. Sanitize
  // the whole tree so an HTML container can span multiple Markdown tokens.
  const template = document.createElement('template');
  template.innerHTML = html;
  const sanitizer = DOMPurify(window);
  sanitizer.addHook('uponSanitizeAttribute', (node, data) => {
    if (generatedAttributes.includes(data.attrName)) data.keepAttr = false;
    if (data.attrName === `${prefix}data-code`) {
      data.attrValue = node.getAttribute(data.attrName) ?? data.attrValue;
    }
  });
  sanitizer.addHook('afterSanitizeAttributes', node => {
    for (const attribute of generatedAttributes) {
      const value = node.getAttribute(`${prefix}${attribute}`);
      if (value === null) continue;
      node.removeAttribute(`${prefix}${attribute}`);
      node.setAttribute(attribute, value);
    }

    const tag = node.tagName?.toLowerCase();
    const anchor = node.getAttribute('id') || (tag === 'a' && node.getAttribute('name'));
    node.removeAttribute('id');
    node.removeAttribute('name');
    if (anchor) node.setAttribute('data-markdown-anchor', anchor);

    if (tag !== 'img') node.removeAttribute('src');
    if (tag === 'input') {
      if (node.getAttribute('type') !== 'checkbox') node.remove();
      else node.setAttribute('disabled', '');
    }

    if (tag === 'img') {
      const src = node.getAttribute('src');
      if (!src || inlineDataImagePattern.test(src)) return;
      const image = resolveReference(src, 'image');
      if (image) node.setAttribute('src', image);
      else node.removeAttribute('src');
    }

    if (tag === 'a') {
      const href = node.getAttribute('href');
      node.removeAttribute('target');
      node.removeAttribute('rel');
      if (!href || href.startsWith('#')) return;
      if (/^(?:https?:\/\/|mailto:)/iu.test(href)) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noreferrer noopener');
        return;
      }
      const file = resolveReference(href, 'link');
      if (file?.startsWith('#')) {
        node.setAttribute('href', file);
      } else if (file) {
        node.setAttribute('href', '#');
        node.setAttribute('data-markdown-file', file);
      } else node.removeAttribute('href');
    }
  });
  template.content.replaceChildren(
    sanitizer.sanitize(template.content, {
      ...baseOptions,
      ADD_TAGS: ['sub', 'sup'],
      ADD_ATTR: [
        'align',
        'colspan',
        'height',
        'id',
        'name',
        'nowrap',
        'rowspan',
        'valign',
        'width',
        ...markedAttributes,
      ],
      ADD_URI_SAFE_ATTR: markedAttributes,
      ALLOW_DATA_ATTR: false,
      RETURN_DOM_FRAGMENT: true,
    }),
  );
  return template.innerHTML;
}
