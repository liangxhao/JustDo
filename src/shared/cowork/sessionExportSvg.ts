export const INLINE_SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

export const INLINE_SVG_ELEMENTS: ReadonlySet<string> = new Set([
  'svg', 'g', 'defs', 'title', 'desc', 'symbol', 'use',
  'path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse', 'text', 'tspan', 'textPath',
  'marker', 'clipPath', 'mask', 'linearGradient', 'radialGradient', 'stop', 'pattern',
]);

export const INLINE_SVG_GEOMETRY_ATTRIBUTES: ReadonlySet<string> = new Set([
  'viewBox', 'preserveAspectRatio', 'width', 'height', 'version',
  'x', 'x1', 'x2', 'y', 'y1', 'y2', 'cx', 'cy', 'rx', 'ry', 'r', 'dx', 'dy', 'rotate',
  'textLength', 'lengthAdjust', 'startOffset', 'points', 'd', 'pathLength', 'transform',
  'refX', 'refY', 'markerWidth', 'markerHeight', 'markerUnits', 'orient',
  'clipPathUnits', 'maskUnits', 'maskContentUnits', 'patternUnits', 'patternContentUnits',
  'patternTransform', 'gradientUnits', 'gradientTransform', 'spreadMethod', 'fx', 'fy', 'fr', 'offset',
]);

export const INLINE_SVG_PRESENTATION_ATTRIBUTES = [
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'opacity', 'color', 'visibility', 'display', 'vector-effect', 'paint-order',
  'font-family', 'font-size', 'font-style', 'font-weight', 'font-variant', 'letter-spacing',
  'text-anchor', 'text-decoration', 'dominant-baseline', 'alignment-baseline', 'baseline-shift', 'direction',
  'stop-color', 'stop-opacity', 'clip-path', 'clip-rule', 'mask', 'marker-start', 'marker-mid', 'marker-end',
] as const;

const presentationAttributes: ReadonlySet<string> = new Set(INLINE_SVG_PRESENTATION_ATTRIBUTES);
const localId = /^[a-z][a-z\d_:.\-]{0,159}$/iu;
const referenceAttributes: ReadonlySet<string> = new Set([
  'fill', 'stroke', 'clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end',
]);
const colorFunctions: ReadonlySet<string> = new Set([
  'rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix',
]);

export function readInlineSvgAttributeReference(name: string, value: string): string | undefined {
  const id = name === 'href' && value.startsWith('#') ? value.slice(1)
    : referenceAttributes.has(name) ? /^url\(#([^)]*)\)$/u.exec(value)?.[1] : undefined;
  return id && localId.test(id) ? id : undefined;
}

export function isInlineSvgAttribute(name: string, value: string): boolean {
  if (name === 'id') return localId.test(value);
  if (name === 'role' || name === 'aria-hidden' || name === 'aria-label' ||
      name === 'aria-labelledby' || name === 'aria-describedby') return true;
  if (readInlineSvgAttributeReference(name, value)) return true;
  if (INLINE_SVG_GEOMETRY_ATTRIBUTES.has(name)) return true;
  // Presentation attributes are individual values. Keep only literal paint, font and
  // geometry settings, leaving URI references to the explicit same-diagram branch.
  return presentationAttributes.has(name) && !/[\\{};<>@]|\/\*/u.test(value) &&
    [...value.matchAll(/([a-z][a-z\d-]*)\s*\(/giu)].every(([, fn]) => colorFunctions.has(fn.toLowerCase()));
}
