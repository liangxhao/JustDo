import type { HostedCanvasBinding } from './hostedCanvasSurface';

/** Confirm the lease still authorizes exactly the requested canonical resource. */
export async function resolveHostedCanvasUpstream(
  binding: HostedCanvasBinding,
  resource: string,
  isCurrent: () => boolean,
): Promise<URL> {
  const upstream = await binding.getResourceUrl(resource);
  const nativePrefix = /^\/__openclaw__\/cap\/[A-Za-z0-9_-]{16,256}/u.exec(upstream.pathname)?.[0];
  if (!isCurrent() || upstream.origin !== binding.gatewayOrigin || !nativePrefix ||
    `${upstream.pathname.slice(nativePrefix.length)}${upstream.search}` !== resource ||
    upstream.username || upstream.password || upstream.hash) {
    throw new Error('Hosted document is unavailable.');
  }
  return upstream;
}
