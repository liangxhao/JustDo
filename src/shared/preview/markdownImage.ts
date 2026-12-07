export const MARKDOWN_IMAGE_SCHEME = 'markdown-image';
export const MARKDOWN_IMAGE_ORIGIN = `${MARKDOWN_IMAGE_SCHEME}://remote`;

export function parseMarkdownImageTarget(value: string): URL | null {
  if (!/^https?:\/\//iu.test(value) || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.username || url.password ? null : url;
}

export function toMarkdownImageSource(value: string): string | null {
  const target = parseMarkdownImageTarget(value);
  if (!target) return null;

  // Chromium uses the image URL's fragment for SVG views.
  const fragment = target.hash;
  target.hash = '';
  return `${MARKDOWN_IMAGE_ORIGIN}/?url=${encodeURIComponent(target.href)}${fragment}`;
}
