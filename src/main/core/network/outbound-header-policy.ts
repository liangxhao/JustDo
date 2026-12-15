import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import {
  extensionOutboundHeaderManifest, maxPolicyFileBytes, outboundHeaderManifestDigest,
  parseOutboundHeaderManifest,
} from '../../../node/plugins/outbound-header-policy.js';
import { bundlePath } from '../../../node/plugins/bundle.js';
import { readExtensions } from '../../../node/plugins/store.js';
import {
  matchOutboundHeaders, normalizeOutboundHeaderValue,
  type OutboundHeaderPolicyView, type OutboundHeaderRule,
} from '../../../shared/network/outbound-headers.js';

type PolicyHeaderInfo = OutboundHeaderPolicyView['rules'][number]['headers'][number];
type PolicyHeader = Omit<PolicyHeaderInfo, 'status'> & { value?: string; firstMatch?: true };
type PolicyRule = OutboundHeaderRule<PolicyHeader> & { enabled: boolean };
type ManualRule = OutboundHeaderRule & { name: string; enabled: boolean };
type ExtensionPolicy = { rules: PolicyRule[]; issues: OutboundHeaderPolicyView['issues'] };

const maxInheritedCharacters = 1024 * 1024;

function describeHeader({ name, source, owner, binding }: PolicyHeader, status: PolicyHeaderInfo['status']): PolicyHeaderInfo {
  return { name, source, owner, binding, status };
}

function boundedFile(file: string) {
  const before = lstatSync(file, { throwIfNoEntry: false });
  if (!before) return;
  if (!before.isFile() || before.nlink !== 1 || before.size > maxPolicyFileBytes) throw new Error('Invalid policy file');
  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NONBLOCK | constants.O_NOFOLLOW);
  const fd = openSync(file, flags);
  try {
    const current = () => {
      const opened = fstatSync(fd);
      return opened.isFile() && opened.nlink === 1 && opened.dev === before.dev && opened.ino === before.ino &&
        opened.size === before.size && opened.mtimeMs === before.mtimeMs;
    };
    if (!current()) throw new Error('Policy file changed');
    const bytes = Buffer.alloc(before.size + 1);
    let end = 0;
    while (end < bytes.length) {
      const count = readSync(fd, bytes, end, bytes.length - end, null);
      if (!count) break;
      end += count;
    }
    const after = lstatSync(file);
    if (end !== before.size || !current() || !after.isFile() || after.nlink !== 1 ||
        after.dev !== before.dev || after.ino !== before.ino) throw new Error('Policy file changed');
    return bytes.subarray(0, end);
  } finally { closeSync(fd); }
}

export function readInstalledOutboundHeaderManifest(root: string, bundle: string) {
  const directory = bundlePath(realpathSync(root), bundle);
  const before = lstatSync(directory);
  if (!before.isDirectory() || realpathSync(directory) !== directory) throw new Error('Invalid extension directory');
  const bytes = boundedFile(resolve(directory, extensionOutboundHeaderManifest));
  const after = lstatSync(directory);
  if (!after.isDirectory() || after.dev !== before.dev || after.ino !== before.ino ||
      realpathSync(directory) !== directory) throw new Error('Extension directory changed');
  return bytes;
}

function userFields(root: string): Record<string, unknown> | undefined {
  try {
    const bytes = boundedFile(resolve(root, 'user_info.json'));
    if (!bytes) return;
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch { /* Optional local fields are unavailable until their source can be read safely. */ }
}

export function loadExtensionHeaderPolicies(root: string, catalog: string): ExtensionPolicy {
  const result: ExtensionPolicy = { rules: [], issues: [] };
  let items: ReturnType<typeof readExtensions>;
  try { items = readExtensions(catalog); }
  catch { return result; } // The Host reports invalid extension catalogs independently.
  let fields: Record<string, unknown> | undefined;
  let readFields = false;
  const from = (key: string) => {
    if (!readFields) {
      fields = userFields(root);
      readFields = true;
    }
    if (fields && Object.hasOwn(fields, key)) {
      const value = fields[key];
      if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))
        return normalizeOutboundHeaderValue(String(value));
    }
  };
  const bundleRoot = dirname(catalog);
  const bundles = items.flatMap(item =>
    item?.kind === 'plugin' && item.enabled === true && typeof item.bundle === 'string' &&
      typeof item.id === 'string' && typeof item.name === 'string'
      ? [{ id: item.id, owner: item.name, bundle: item.bundle, hash: item.outboundHeaderPolicyHash }] : []);
  for (const { owner, bundle, hash } of bundles.sort((a, b) => a.id.localeCompare(b.id))) {
    try {
      const bytes = readInstalledOutboundHeaderManifest(bundleRoot, bundle);
      if (bytes === undefined && !hash) continue;
      if (!bytes || outboundHeaderManifestDigest(bytes) !== hash) {
        result.issues.push({ owner, reason: 'changed' });
        continue;
      }
      const groups = parseOutboundHeaderManifest(bytes);
      for (const { targets, headers } of groups) {
        if (!targets.length || !headers.length) continue;
        const resolved: PolicyHeader[] = headers.map(header => ({
          ...header, source: 'extension', owner, value: header.binding === undefined ? header.value : from(header.binding),
        }));
        for (const target of targets) result.rules.push({ target, headers: resolved, enabled: true });
      }
    } catch { result.issues.push({ owner, reason: 'invalid' }); }
  }
  return result;
}

export function createOutboundHeaderPolicy(
  manual: { enabled: boolean; rules: ManualRule[] }, extensions: ExtensionPolicy,
) {
  // Explicit user rules take precedence over extension declarations.
  const rules: PolicyRule[] = [...extensions.rules, ...manual.rules.map(rule => ({
    target: rule.target, enabled: rule.enabled,
    headers: rule.headers.map(header => ({ ...header, owner: rule.name, source: 'manual' as const })),
  }))];
  const eligible = rules.filter(rule => rule.enabled);
  return {
    headers(target: URL | string) {
      if (!manual.enabled) return [];
      return matchOutboundHeaders(eligible, target).flatMap(({ name, value }) => value === undefined ? [] : [{ name, value }]);
    },
    view(): OutboundHeaderPolicyView {
      const targets = new Map<string, Array<{ rule: PolicyRule; index: number }>>();
      rules.forEach((rule, index) => {
        const entries = targets.get(rule.target) ?? [];
        entries.push({ rule, index });
        targets.set(rule.target, entries);
      });
      let remaining = maxInheritedCharacters;
      let inheritedRowsOmitted = false;
      const groups = Array.from(targets, ([target, entries]) => {
        const url = new URL(target);
        const parents = ['', ...url.pathname.split('/').filter(Boolean)];
        let path = '';
        const scopes = parents.flatMap(segment => {
          if (segment) path += '/' + segment;
          return targets.get(url.origin + (path || '/')) ?? [];
        });
        const matched = manual.enabled ? new Set(matchOutboundHeaders(
          scopes.filter(entry => entry.rule.enabled).sort((a, b) => a.index - b.index).map(entry => entry.rule), target,
        )) : new Set<PolicyHeader>();
        const declared = new Set<PolicyHeader>();
        const headers = entries.flatMap(({ rule }) => rule.headers.map(header => {
          declared.add(header);
          const status = !manual.enabled || !rule.enabled ? 'disabled' : header.value === undefined ? 'unresolved'
            : matched.has(header) ? 'active' : 'overridden';
          return describeHeader(header, status);
        }));
        for (const header of matched) {
          if (declared.has(header)) continue;
          const size = header.name.length + header.owner.length + (header.binding?.length ?? 0) + 96;
          if (size > remaining) {
            inheritedRowsOmitted = true;
            break;
          }
          headers.push(describeHeader(header, header.value === undefined ? 'unresolved' : 'active'));
          remaining -= size;
        }
        return { target, headers };
      });
      return {
        enabled: manual.enabled,
        issues: extensions.issues,
        rules: groups,
        ...(inheritedRowsOmitted ? { inheritedRowsOmitted } : {}),
      };
    },
  };
}
