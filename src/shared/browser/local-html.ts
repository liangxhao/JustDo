const htmlExtension = /\.(?:html?|xhtml)$/i;

export function browserLocalFile(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 4096 || /[\p{Cc}\\]/u.test(value)) return;
  const url = URL.parse(value);
  if (url?.protocol === 'file:' && !url.host && !url.username && !url.password && !url.port) return url;
}

export function localHtmlAddress(value: unknown): string | undefined {
  const url = browserLocalFile(value);
  if (!url) return;
  try {
    const path = decodeURIComponent(url.pathname);
    if (!/[\p{Cc}\\]/u.test(path) && htmlExtension.test(path)) return url.href;
  } catch {
    // Malformed URL encoding is not a local document.
  }
}

export function nativeHtmlInput(value: string): boolean {
  return value.length <= 4096 && !/[\p{Cc}]/u.test(value) &&
    /^(?:[A-Z]:[\\/]|\/(?!\/))/i.test(value) && htmlExtension.test(value);
}

export const workspaceBrowserScheme = 'workspace-browser';

export function workspaceBrowserAddress(input: string) {
  const url = URL.parse(input);
  return url?.protocol === workspaceBrowserScheme + ':' && /^[a-f0-9-]{36}$/.test(url.hostname) &&
    !url.port && !url.username && !url.password ? url : undefined;
}
