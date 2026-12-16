const maxInlineImageBytes = 4 * 1024 * 1024;
const dataUrl = /^data:(image\/(?:apng|avif|bmp|gif|jpeg|jpg|png|webp|x-icon|vnd\.microsoft\.icon));base64,([a-z0-9+/]+={0,2})$/i;

/** Accept a passive inline raster image without resolving or fetching any source. */
export function readInlineRasterImage(value: string | null | undefined): string | undefined {
  if (!value || value.length > Math.ceil(maxInlineImageBytes / 3) * 4 + 64) return;
  const match = dataUrl.exec(value);
  if (!match) return;
  const [, mime, base64] = match;
  if (base64.length % 4 !== 0) return;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  if (base64.length / 4 * 3 - padding > maxInlineImageBytes) return;
  return `data:${mime.toLowerCase()};base64,${base64}`;
}
