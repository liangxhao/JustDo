import { isIP } from 'node:net';

const metadataHosts = new Set(['metadata.google.internal', 'metadata.azure.internal', 'instance-data.ec2.internal']);

/** Match named and literal metadata endpoints, including Chromium's IPv4-mapped form. */
export function isBrowserMetadataHost(value: string): boolean {
  const host = value.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/u, '').replace(/\.+$/u, '');
  const canonical = isIP(host) === 6 ? new URL(`http://[${host}]/`).hostname.slice(1, -1) : host;
  return metadataHosts.has(canonical) || /^169\.254\.|^fe[89ab][a-f0-9]:|^::ffff:a9fe:/.test(canonical) ||
    canonical === '100.100.100.200' || canonical === '::ffff:6464:64c8' || canonical === 'fd00:ec2::254';
}
