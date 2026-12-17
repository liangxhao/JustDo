// Canonical HTTP(S) URLs only. Relative addresses and protocol conversion
// belong to the address bar, never to page navigations or the IPC boundary.
export function webAddress(value: unknown): string | undefined {
  // Chromium accepts spaces in some IDN hostnames that Node rejects. Require
  // a non-empty, space-free authority before handing the URL to either parser.
  if (typeof value !== 'string' || !/^https?:\/\/[^/?#\s]+(?:[/?#]|$)/iu.test(value) || /[\p{Cc}\\]/u.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return;
  return url.href;
}
