import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';

import harnessTools from '@deepseek-ai/dsh-tools/package.json' with { type: 'json' };
import { satisfies } from 'semver';
import { parseDocument } from 'yaml';

import type { Installed } from './store.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const pluginFileBytes = 4 * 1024 * 1024;
const material = /\.(?:md|mdx|txt|rst|csv|tsv|json|jsonl|yaml|yml|xml|html|css|ts|js|mjs|py|sh|ps1|sql|r|toml|ini|svg)$/i;

export function readBundle(path: string, skill: boolean) {
  if (lstatSync(path).isSymbolicLink()) throw new Error('Linked directory');
  const root = realpathSync(path);
  const files = new Map<string, Buffer>();
  let remaining = skill ? 2 * 1024 * 1024 : 16 * 1024 * 1024;
  let entries = 0;
  function walk(folder: string, prefix: string, depth: number) {
    if (depth > 16) throw new Error('Too many nested folders');
    for (const name of readdirSync(folder).sort()) {
      if (name === '.git' || name === '.bin' || name === '.npmrc' || /^\.env(?:\.|$)/i.test(name)) continue;
      if (++entries > 1024 || /[:\\\p{Cc}]/u.test(name) || /[. ]$/.test(name)) throw new Error('Unsupported package');
      const file = join(folder, name);
      const key = prefix + name;
      const stat = lstatSync(file);
      const local = relative(root, realpathSync(file));
      if (stat.isSymbolicLink() || isAbsolute(local) || local.split(sep)[0] === '..')
        throw new Error('Linked package member');
      if (stat.isDirectory()) {
        walk(file, key + '/', depth + 1);
        continue;
      }
      if (skill && !material.test(name)) continue;
      const max = skill ? 131072 : pluginFileBytes;
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > Math.min(max, remaining) ||
          files.size >= (skill ? 128 : 512)) throw new Error('Unsupported file or package size');
      const fd = openSync(file, 'r');
      try {
        const opened = fstatSync(fd);
        if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size || opened.nlink !== 1)
          throw new Error('Package changed');
        const bytes = readFileSync(fd);
        if (bytes.length !== stat.size) throw new Error('File changed');
        remaining -= bytes.length;
        files.set(key, bytes);
      } finally { closeSync(fd); }
    }
  }
  walk(root, '', 0);
  if (skill) {
    const source = utf8.decode(files.get('SKILL.md'));
    if (!source.trim()) throw new Error('SKILL.md required');
    files.delete('SKILL.md');
    const materials = Object.fromEntries(Array.from(files, ([key, bytes]) => [key, utf8.decode(bytes)]));
    return { kind: 'skill' as const, source, materials, fallback: basename(root) };
  }
  const manifest = JSON.parse(utf8.decode(files.get('package.json')));
  const name = manifest?.name;
  if (typeof name !== 'string' || !name.trim() || name.length > 128) throw new Error('Invalid package.json');
  const version = typeof manifest.version === 'string' && manifest.version.length <= 128 ? manifest.version : undefined;
  const harnessBundle = manifest.dsh?.bundle !== undefined;
  const main = harnessBundle ? 'package.json' : manifest.main ?? 'index.mjs';
  if (typeof main !== 'string' || isAbsolute(main)) throw new Error('Invalid package entry');
  const source = main.replace(/^\.\//, '');
  if (!files.has(source) || (!harnessBundle && !['.mjs', '.js', '.cjs'].includes(extname(source))))
    throw new Error('Invalid package entry');
  const rows = harnessBundle ? bundleComponents(manifest, file => files.get(file)) : undefined;
  const hash = createHash('sha256');
  for (const [key, bytes] of files) hash.update(JSON.stringify([key, bytes.length])).update(bytes);
  const description = typeof manifest.description === 'string' ? manifest.description.trim().slice(0, 300) : '';
  return { kind: 'plugin' as const, source, name, files, description, version, rows, manifest: manifest as unknown,
    fingerprint: 'SHA-256 ' + hash.digest('hex').slice(0, 16) };
}

export interface BundleComponent {
  id: string;
  name: string;
  enabled: boolean;
  config?: unknown;
  path?: string;
}

function packageRelative(path: unknown): string {
  if (typeof path !== 'string' || !path || path.includes('\\') || path.includes(':') ||
      posix.isAbsolute(path) || path.split('/').includes('..')) throw new Error('Invalid bundle path');
  return posix.normalize(path);
}

export function bundleComponents(manifest: Record<string, unknown>, read: (file: string) => Buffer | undefined) {
  const declaration = manifest.dsh as { bundle?: { patch?: unknown } } | undefined;
  const engines = manifest.engines as { dsh?: unknown } | undefined;
  const peers = manifest.peerDependencies as Record<string, unknown> | undefined;
  const requirements = engines && Object.hasOwn(engines, 'dsh') ? [engines.dsh]
    : Object.entries(peers ?? {}).filter(([name]) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
      .map(([, range]) => typeof range === 'string' && /^workspace:[*~^]$/.test(range) ? harnessTools.version : range);
  if (requirements.some(range =>
    typeof range !== 'string' || !range.trim() || !satisfies(harnessTools.version, range, { includePrerelease: true })))
    throw new Error('This extension requires a different Harness version');
  const patches = declaration?.bundle?.patch;
  const paths = Array.isArray(patches) ? patches : [patches];
  if (!paths.length || paths.length > 16) throw new Error('Invalid bundle patches');
  const components: BundleComponent[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const bytes = read(packageRelative(path));
    if (!bytes || bytes.length > 131_072) throw new Error('Missing or oversized patch');
    const document = parseDocument(utf8.decode(bytes), { uniqueKeys: true });
    if (document.errors.length || document.warnings.length) throw new Error('Invalid bundle patch');
    const layers: unknown = document.toJS({ maxAliasCount: 0 });
    if (!Array.isArray(layers)) throw new Error('Expected ordered bundle patch layers');
    for (const layer of layers) {
      if (!layer || typeof layer !== 'object' || Object.keys(layer).length !== 1 || !Array.isArray(layer.insert))
        throw new Error('Offline bundles may insert Host components only');
      for (const row of layer.insert) {
        if (!row || typeof row !== 'object' || Object.keys(row).some(key => !['id', 'name', 'disabled', 'config'].includes(key)) ||
            typeof row.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,80}$/.test(row.id) || seen.has(row.id) ||
            typeof row.name !== 'string' || !row.name || row.name.length > 200 ||
            (row.disabled !== undefined && typeof row.disabled !== 'boolean') || components.length >= 64)
          throw new Error('Invalid offline bundle component');
        let source: string | undefined;
        if (row.name.startsWith('./') || row.name === manifest.name) {
          source = packageRelative(row.name === manifest.name ? manifest.main ?? 'index.mjs' : row.name);
          if (!['.js', '.mjs', '.cjs'].includes(extname(source)) || !read(source))
            throw new Error('Missing bundle component module');
        } else if (!/^@deepseek-ai\/[a-z0-9-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(row.name)) {
          throw new Error('Component must use a local module or an installed Harness package');
        }
        seen.add(row.id);
        components.push({ id: row.id, name: row.name, enabled: !row.disabled, config: row.config, path: source });
      }
    }
  }
  if (!components.length) throw new Error('Missing bundle components');
  return components;
}

export function bundlePath(root: string, bundle: string, source = '') {
  if (!/^plugin-[a-f0-9-]{36}$/.test(bundle)) throw new Error('Invalid bundle name');
  const folder = join(root, bundle);
  const result = resolve(folder, source);
  if (source && !result.startsWith(folder + sep)) throw new Error('Invalid bundle path');
  return result;
}

export function readExtensionConfigurationManifest(root: string, item: Installed): unknown {
  if (item.kind !== 'plugin' || item.directory !== true || item.source === 'package.json' || item.bundleComponents || !item.bundle) return;
  try {
    const folder = bundlePath(root, item.bundle);
    if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return;
    const filename = join(folder, 'package.json');
    const stat = lstatSync(filename, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1 || stat.size > pluginFileBytes) return;
    return JSON.parse(utf8.decode(readFileSync(filename))) as unknown;
  } catch {
    // Optional settings metadata does not own activation of the installed entry point.
  }
}

export function installBundle(root: string, bundle: string, files: Map<string, Buffer>) {
  const folder = bundlePath(root, bundle);
  mkdirSync(folder, { mode: 0o700 });
  try {
    for (const [key, bytes] of files) {
      const file = bundlePath(root, bundle, key);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes, { flag: 'wx' });
    }
  } catch (error) {
    rmSync(folder, { force: true, recursive: true });
    throw error;
  }
}
