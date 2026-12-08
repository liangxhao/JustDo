import { SaxesParser } from 'saxes';

import {
  INLINE_SVG_ELEMENTS,
  INLINE_SVG_NAMESPACE,
  isInlineSvgAttribute,
  readInlineSvgAttributeReference,
} from '../../../../shared/cowork/sessionExportSvg';

export type SessionExportDiagram = { bytes: number } & (
  | { svg: string }
  | { imageUrl: string }
);

// The renderer materializes appearance into SVG attributes. Validate that shape
// independently before putting its output in the share page's document tree.
function isInlineDiagram(source: string): boolean {
  const parser = new SaxesParser({ xmlns: true });
  const ids = new Set<string>();
  const references = new Set<string>();
  let valid = true;
  let rootSeen = false;
  let rootId: string | undefined;
  const invalidate = () => { valid = false; };
  parser.on('error', invalidate);
  parser.on('doctype', invalidate);
  parser.on('xmldecl', invalidate);
  parser.on('processinginstruction', invalidate);
  parser.on('cdata', invalidate);
  parser.on('comment', invalidate);
  parser.on('opentag', tag => {
    if (!valid) return;
    const root = !rootSeen;
    if (tag.prefix || tag.uri !== INLINE_SVG_NAMESPACE || !INLINE_SVG_ELEMENTS.has(tag.local) ||
        (root && tag.local !== 'svg')) {
      invalidate();
      return;
    }
    if (root) {
      rootSeen = true;
      rootId = tag.attributes.id?.value;
    }
    for (const { name, prefix, value } of Object.values(tag.attributes)) {
      if (root && name === 'xmlns' && value === INLINE_SVG_NAMESPACE) continue;
      if (prefix || !isInlineSvgAttribute(name, value)) {
        invalidate();
        return;
      }
      if (name === 'id') {
        if (ids.has(value) || (!root && (!rootId || !value.startsWith(`${rootId}-`)))) {
          invalidate();
          return;
        }
        ids.add(value);
      } else if (name === 'aria-labelledby' || name === 'aria-describedby') {
        for (const reference of value.trim().split(/\s+/u)) if (reference) references.add(reference);
      } else {
        const reference = readInlineSvgAttributeReference(name, value);
        if (reference) references.add(reference);
      }
    }
  });
  parser.write(source).close();
  return valid && rootSeen && [...references].every(reference => ids.has(reference));
}

function hasActiveSvgMarkup(source: string): boolean {
  // Labels may contain ordinary text like onload=zero or src="config.ts".
  for (const [tag] of source.matchAll(/<(?:"[^"]*"|'[^']*'|[^<>"'])*>/gu)) {
    if (/^<(?:!\s*(?:doctype|entity)\b|\?xml-stylesheet\b|(?:[\w.-]+:)?(?:script|iframe|object|embed)\b)/iu.test(tag))
      return true;
    for (const [, name, doubleQuoted, singleQuoted] of tag.matchAll(/\s([^\s=<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
      if (/^on[a-z]+$/iu.test(name)) return true;
      if (/^(?:src|(?:xlink:)?href)$/iu.test(name) && !(doubleQuoted ?? singleQuoted).startsWith('#')) return true;
    }
  }
  return false;
}

export function prepareSessionExportDiagram(svg: string | undefined, maxBytes: number): SessionExportDiagram | undefined {
  if (typeof svg !== 'string' || svg.length > maxBytes) return;
  const source = svg.trim();
  const root = /^<svg(?=[\s>])[^<>]*>/u.exec(source)?.[0];
  if (!root || !/\sxmlns=(['"])http:\/\/www\.w3\.org\/2000\/svg\1/u.test(root) || !source.endsWith('</svg>')) return;
  const bytes = Buffer.byteLength(source, 'utf8');
  if (bytes > maxBytes) return;
  if (isInlineDiagram(source)) return { svg: source, bytes };
  if (hasActiveSvgMarkup(source)) return;
  // Other Mermaid diagram families can use HTML labels. Preserve their previous
  // passive image rendering without admitting that markup into the chat document.
  return { imageUrl: `data:image/svg+xml;base64,${Buffer.from(source, 'utf8').toString('base64')}`, bytes };
}
