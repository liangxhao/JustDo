import { isBrowserMetadataHost } from './metadata-host.js';

export function remoteImageTarget(input: string) {
  const url = URL.parse(input);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) return;
  if (isBrowserMetadataHost(url.hostname)) return;
  url.hash = '';
  return url;
}

export function detectedImageMime(bytes: Buffer) {
  const lead = bytes.toString('hex', 0, 8);
  const text = bytes.toString('latin1', 0, 48);
  if (lead === '89504e470d0a1a0a') return 'image/png';
  if (lead.startsWith('ffd8ff')) return 'image/jpeg';
  if (text.startsWith('GIF87a') || text.startsWith('GIF89a')) return 'image/gif';
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'image/webp';
  if (text.startsWith('BM')) return 'image/bmp';
  if (lead.startsWith('00000100')) return 'image/x-icon';
  if (text.slice(4, 8) === 'ftyp' && /avi[fs]/.test(text.slice(8))) return 'image/avif';
  if (/^[\s\uFEFF]*(?:(?:<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->)\s*)*<svg(?:\s|>)/iu.test(bytes.toString('utf8', 0, 4096)))
    return 'image/svg+xml';
}
