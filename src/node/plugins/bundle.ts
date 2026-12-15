import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const utf8 = new TextDecoder('utf-8', { fatal: true });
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
      const max = skill ? 131072 : 4194304;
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
  const main = manifest?.main ?? 'index.mjs';
  if (typeof name !== 'string' || !name.trim() || name.length > 128 || typeof main !== 'string' || isAbsolute(main))
    throw new Error('Invalid package.json');
  const source = main.replace(/^\.\//, '');
  if (!files.has(source) || !['.mjs', '.js', '.cjs'].includes(extname(source))) throw new Error('Invalid entry');
  const hash = createHash('sha256');
  for (const [key, bytes] of files) hash.update(JSON.stringify([key, bytes.length])).update(bytes);
  const description = typeof manifest.description === 'string' ? manifest.description.trim().slice(0, 300) : '';
  return { kind: 'plugin' as const, source, name, files, description, fingerprint: 'SHA-256 ' + hash.digest('hex').slice(0, 16) };
}

export function bundlePath(root: string, bundle: string, source = '') {
  if (!/^plugin-[a-f0-9-]{36}$/.test(bundle)) throw new Error('Invalid bundle name');
  const folder = join(root, bundle);
  const result = resolve(folder, source);
  if (source && !result.startsWith(folder + sep)) throw new Error('Invalid bundle path');
  return result;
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
