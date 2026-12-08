import { SaxesParser } from 'saxes';

import {
  INLINE_SVG_ELEMENTS,
  INLINE_SVG_NAMESPACE,
  isInlineSvgAttribute,
  readInlineSvgAttributeReference,
} from '../../../shared/cowork/sessionExportSvg';
import { readInlineMcpAppIconSource } from '../../../shared/plugins/mcpAppIcons';

function isPassiveSvg(source: string): boolean {
  const parser = new SaxesParser({ xmlns: true });
  const ids = new Set<string>();
  const references = new Set<string>();
  let valid = true;
  let seenRoot = false;
  const invalidate = () => { valid = false; };
  parser.on('error', invalidate);
  parser.on('doctype', invalidate);
  parser.on('processinginstruction', invalidate);
  parser.on('opentag', tag => {
    if (!valid) return;
    const root = !seenRoot;
    seenRoot = true;
    if (tag.uri !== INLINE_SVG_NAMESPACE || !INLINE_SVG_ELEMENTS.has(tag.local) || (root && tag.local !== 'svg')) {
      invalidate();
      return;
    }
    for (const { name, prefix, local, uri, value } of Object.values(tag.attributes)) {
      if (uri === 'http://www.w3.org/2000/xmlns/' &&
          (value === INLINE_SVG_NAMESPACE || value === 'http://www.w3.org/1999/xlink')) continue;
      const attribute = local === 'href' && uri === 'http://www.w3.org/1999/xlink' ? 'href' : name;
      if ((prefix && attribute !== 'href') || (!isInlineSvgAttribute(attribute, value) && attribute !== 'class')) {
        invalidate();
        return;
      }
      if (attribute === 'id') {
        if (ids.has(value)) invalidate();
        ids.add(value);
      }
      const reference = readInlineSvgAttributeReference(attribute, value);
      if (reference) references.add(reference);
    }
  });
  parser.write(source).close();
  return valid && seenRoot && [...references].every(reference => ids.has(reference));
}

function isRasterImage(bytes: Buffer, mime: string): boolean {
  switch (mime) {
    case 'png': return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'jpeg': return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'gif': return ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6));
    case 'webp': return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    default: return false;
  }
}

/** Check the inline data bytes before using a catalog hint as an image source. */
export function isSessionExportMcpAppIcon(source: string): boolean {
  const icon = readInlineMcpAppIconSource(source);
  if (!icon?.data || source.includes('#')) return false;
  const { mimeSubtype, base64, data } = icon;
  try {
    if (!base64) return mimeSubtype === 'svg+xml' && isPassiveSvg(decodeURIComponent(data));
    const bytes = Buffer.from(data, 'base64');
    if (bytes.toString('base64') !== data) return false;
    return mimeSubtype === 'svg+xml' ? isPassiveSvg(bytes.toString('utf8')) : isRasterImage(bytes, mimeSubtype);
  } catch {
    return false;
  }
}
