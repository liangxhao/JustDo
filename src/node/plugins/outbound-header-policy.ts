import { createHash } from 'node:crypto';

import { normalizeOutboundHeaderName, normalizeOutboundHeaderValue, normalizeOutboundTarget } from '../../shared/network/outbound-headers.js';

export const extensionOutboundHeaderManifest = 'outbound-header-policy.json';
export const maxPolicyFileBytes = 64 * 1024;

interface Declaration {
  name: string;
  binding?: string;
  value?: string;
  firstMatch?: true;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function blockedHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  const mappedIpv4 = mapped && [Number.parseInt(mapped[1], 16), Number.parseInt(mapped[2], 16)];
  const blockedIpv4 = /^(?:0\.0\.0\.0|127\.[0-9]+\.[0-9]+\.[0-9]+|169\.254\.[0-9]+\.[0-9]+)$/;
  return host === 'localhost' || host.endsWith('.localhost') || host === '::' || host === '::1' ||
    blockedIpv4.test(host) || /^fe[89ab][0-9a-f]:/.test(host) ||
    (!!mappedIpv4 && ((mappedIpv4[0] >>> 8) === 127 || mappedIpv4[0] === 0xa9fe ||
      (mappedIpv4[0] === 0 && mappedIpv4[1] === 0)));
}

function declaration(value: unknown, invalid: (reason: string) => never): Declaration {
  const rawName = typeof value === 'string' ? value : record(value) ? value.name : undefined;
  const name = typeof rawName === 'string' && rawName.trim() === rawName ? normalizeOutboundHeaderName(rawName) : undefined;
  if (!name) return invalid('invalid or reserved name');
  if (typeof value === 'string') return { name, binding: value, firstMatch: true };
  if (!record(value)) return invalid('invalid declaration');
  const from = Object.hasOwn(value, 'from');
  const literal = Object.hasOwn(value, 'value');
  if (from === literal) return invalid('declare exactly one field reference or literal value');
  if (from) {
    // Preserve referenced field spelling and never include it in a parse error.
    // eslint-disable-next-line no-control-regex
    if (typeof value.from !== 'string' || !value.from.trim() || /[\x00-\x1f\x7f]/.test(value.from))
      return invalid('invalid field reference');
    return { name, binding: value.from };
  }
  const normalized = normalizeOutboundHeaderValue(value.value);
  if (normalized === undefined) return invalid('invalid literal value');
  return { name, value: normalized };
}

export function parseOutboundHeaderManifest(bytes: Buffer) {
  const invalid = (reason: string): never => { throw new Error(extensionOutboundHeaderManifest + ': ' + reason); };
  if (bytes.length > maxPolicyFileBytes) return invalid('manifest exceeds 64 KiB');
  let manifest: unknown;
  try { manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { return invalid('expected UTF-8 JSON'); }
  if (!record(manifest) || manifest.schemaVersion !== 1 || !Array.isArray(manifest.groups))
    return invalid('expected version 1 and a groups array');
  let bindings = 0;
  return manifest.groups.map((group: unknown, index: number) => {
    const location = 'group ' + (index + 1) + ', ';
    if (!record(group) || !Array.isArray(group.baseUrlWhitelist) || !Array.isArray(group.headerNames))
      return invalid('expected URL and header arrays in group ' + (index + 1));
    const targets = group.baseUrlWhitelist.map((raw: unknown, i: number) => {
      const target = normalizeOutboundTarget(raw);
      if (!target || blockedHost(new URL(target).hostname)) return invalid(location + 'URL ' + (i + 1) + ': invalid or local destination');
      return target;
    });
    const headers = group.headerNames.map((raw: unknown, i: number) =>
      declaration(raw, reason => invalid(location + 'header ' + (i + 1) + ': ' + reason)));
    const unique = [...new Set<string>(targets)];
    // Bound the projection size as well as the file size because each group expands across all its URLs.
    bindings += unique.length * headers.length;
    if (bindings > 8192) return invalid('too many target and header combinations');
    return { targets: unique, headers };
  });
}

export function outboundHeaderManifestDigest(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}
