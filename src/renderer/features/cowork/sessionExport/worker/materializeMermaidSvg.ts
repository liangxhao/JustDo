import {
  INLINE_SVG_ELEMENTS,
  INLINE_SVG_GEOMETRY_ATTRIBUTES,
  INLINE_SVG_NAMESPACE,
  INLINE_SVG_PRESENTATION_ATTRIBUTES,
  isInlineSvgAttribute,
  readInlineSvgAttributeReference,
} from '@shared/cowork/sessionExportSvg';

const inherited = new Set([
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray',
  'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'color', 'visibility',
  'paint-order', 'font-family', 'font-size', 'font-style', 'font-weight', 'font-variant', 'letter-spacing',
  'text-anchor', 'clip-rule', 'marker-start', 'marker-mid', 'marker-end', 'direction',
]);
const svgAttributeNames = new Set([
  ...INLINE_SVG_GEOMETRY_ATTRIBUTES, 'aria-hidden', 'aria-label', 'aria-describedby', 'aria-labelledby', 'role',
]);
const maxSvgChars = 2 * 1024 * 1024;
const xlinkNamespace = 'http://www.w3.org/1999/xlink';
const xmlNamespace = 'http://www.w3.org/XML/1998/namespace';

type OriginalIds = ReadonlyMap<string, string | null>;

function originalIdMap(
  source: Element,
  elements: readonly Element[],
  diagramId: string,
): OriginalIds {
  const ids = new Map<string, string | null>();
  for (const element of elements) {
    const original = element.getAttribute('id');
    if (!original) continue;
    // A repeated decorative ID can be omitted when nothing references it.
    if (ids.has(original)) ids.set(original, null);
    else ids.set(original, element === source ? diagramId : `${diagramId}-${ids.size}`);
  }
  return ids;
}

function presentationValue(name: string, value: string, ids: OriginalIds): string | undefined {
  if (isInlineSvgAttribute(name, value) && !readInlineSvgAttributeReference(name, value)) return value;

  // Chromium serializes a local SVG paint reference as url("#name"), or
  // expands it to the current document followed by the fragment.
  const url = /^url\((?:"([^"]+)"|'([^']+)'|([^"'()\s]+))\)$/u.exec(value);
  if (!url) return;
  let reference = url[1] ?? url[2] ?? url[3];
  const documentUrl = location.href.split('#', 1)[0];
  if (reference.startsWith(`${documentUrl}#`)) reference = reference.slice(documentUrl.length);
  const original = readInlineSvgAttributeReference(name, `url(${reference})`);
  const mapped = original && ids.get(original);
  if (mapped) return `url(#${mapped})`;
}

function copyStructure(source: Element, destination: Element, ids: OriginalIds): boolean {
  const id = ids.get(source.getAttribute('id') ?? '');
  if (id) destination.setAttribute('id', id);
  for (const attribute of source.attributes) {
    const { localName, namespaceURI, value } = attribute;
    if (localName === 'href' && (namespaceURI === null || namespaceURI === xlinkNamespace)) {
      const original = readInlineSvgAttributeReference('href', value);
      const mapped = original && ids.get(original);
      if (!mapped || !isInlineSvgAttribute('href', `#${mapped}`)) return false;
      destination.setAttribute('href', `#${mapped}`);
      continue;
    }
    if (namespaceURI !== null || !svgAttributeNames.has(localName)) continue;
    if (localName === 'aria-describedby' || localName === 'aria-labelledby') {
      const mapped = value.trim().split(/\s+/u).map(id => ids.get(id));
      if (mapped.includes(null)) return false;
      if (mapped.every(Boolean)) destination.setAttribute(localName, mapped.join(' '));
    } else if (isInlineSvgAttribute(localName, value)) {
      destination.setAttribute(localName, value);
    } else return false;
  }
  return true;
}

function copyPresentation(
  source: Element,
  destination: Element,
  ids: OriginalIds,
  style: CSSStyleDeclaration,
  defaults: CSSStyleDeclaration,
  parentStyle?: CSSStyleDeclaration,
): boolean {
  for (const name of INLINE_SVG_PRESENTATION_ATTRIBUTES) {
    const value = style.getPropertyValue(name).trim();
    const parent = inherited.has(name) ? parentStyle : defaults;
    if (!value || value === parent?.getPropertyValue(name).trim()) continue;
    const safeValue = presentationValue(name, value, ids);
    if (safeValue === undefined || !isInlineSvgAttribute(name, safeValue)) return false;
    destination.setAttribute(name, safeValue);
  }
  const transform = style.getPropertyValue('transform');
  if (!source.hasAttribute('transform') && transform && transform !== 'none') {
    if (!/^matrix\([\d,. eE+-]+\)$/u.test(transform)) return false;
    destination.setAttribute('transform', transform);
  }
  // Mermaid can style a node's radius in CSS even when its SVG attributes are zero.
  const radii = source.localName === 'rect' || source.localName === 'ellipse' ? ['rx', 'ry']
    : source.localName === 'circle' ? ['r']
      : [];
  for (const name of radii) {
    const value = style.getPropertyValue(name).trim();
    if (!value) continue;
    if (value === 'auto') destination.removeAttribute(name);
    else if (/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:px|%)?$/iu.test(value))
      destination.setAttribute(name, value);
    else return false;
  }
  return true;
}

/** Materialize styles in the diagram worker and serialize a separate SVG element tree. */
export function materializeMermaidSvg(markup: string, diagramId: string): string | undefined {
  if (markup.length > maxSvgChars || !isInlineSvgAttribute('id', diagramId)) return;
  const parsed = new DOMParser().parseFromString(markup, 'image/svg+xml');
  const source = parsed.documentElement;
  if (parsed.doctype || !source || source.namespaceURI !== INLINE_SVG_NAMESPACE || source.localName !== 'svg') return;
  if ([...parsed.childNodes].some(node => node.nodeType === Node.PROCESSING_INSTRUCTION_NODE)) return;
  const elements = [source, ...source.querySelectorAll('*')];
  const ids = originalIdMap(source, elements, diagramId);
  for (const element of elements) {
    if (element.namespaceURI !== INLINE_SVG_NAMESPACE ||
      (element.localName !== 'style' && !INLINE_SVG_ELEMENTS.has(element.localName))) return;
    // Even the temporary measurement tree only contains local links and no
    // executable attributes. The shadow root also confines Mermaid's CSS.
    for (const attribute of element.attributes) {
      if (/^on/i.test(attribute.localName) || attribute.localName === 'src' ||
        (attribute.localName === 'base' && attribute.namespaceURI === xmlNamespace)) return;
      if (attribute.localName === 'href') {
        const target = readInlineSvgAttributeReference('href', attribute.value);
        if (!target || !ids.get(target)) return;
      }
    }
  }

  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:-100000px;top:0;pointer-events:none;';
  const shadow = host.attachShadow({ mode: 'closed' });
  const measurement = document.importNode(source, true);
  const baseline = document.createElementNS(INLINE_SVG_NAMESPACE, 'svg');
  baseline.style.setProperty('all', 'initial', 'important');
  shadow.append(measurement, baseline);
  document.body.append(host);
  try {
    const defaults = getComputedStyle(baseline);
    const output = document.implementation.createDocument(INLINE_SVG_NAMESPACE, 'svg', null);
    const copy = (source: Element, destination: Element, parentStyle?: CSSStyleDeclaration): boolean => {
      const style = getComputedStyle(source);
      if (!copyStructure(source, destination, ids) ||
        !copyPresentation(source, destination, ids, style, defaults, parentStyle)) return false;
      for (const child of source.childNodes) {
        if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
          destination.append(output.createTextNode(child.textContent ?? ''));
        } else if (child instanceof Element && child.localName !== 'style') {
          const nested = output.createElementNS(INLINE_SVG_NAMESPACE, child.localName);
          if (!copy(child, nested, style)) return false;
          destination.append(nested);
        }
      }
      return true;
    };
    const root = output.documentElement;
    if (!copy(measurement, root)) return;
    root.setAttribute('id', diagramId);
    const viewBox = root.getAttribute('viewBox')?.trim().split(/[\s,]+/u).map(Number);
    const width = viewBox?.[2];
    if (root.getAttribute('width') === '100%' && viewBox?.length === 4 &&
      width !== undefined && Number.isFinite(width) && width > 0) {
      root.setAttribute('width', String(width));
    }
    const result = new XMLSerializer().serializeToString(root);
    if (result.length <= maxSvgChars) return result;
  } finally {
    host.remove();
  }
}
