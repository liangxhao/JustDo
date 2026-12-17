import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, resolve } from 'node:path';

import { build } from 'esbuild';

import { verifyComputerAnimator } from './computer-animations.mjs';
import { metadata, root } from './product.mjs';

const { packages } = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'));

function installation(name, parent) {
  for (;;) {
    const key = (parent ? parent + '/' : '') + 'node_modules/' + name;
    if (packages[key]) return key;
    if (!parent) return;
    parent = parent.slice(0, Math.max(0, parent.lastIndexOf('/node_modules/')));
  }
}

// Keep npm's nested versions, peers and platform-specific optional packages.
// Renderer dependencies are bundled. Discover the imports used by the separate Node entries.
export async function hostPackages(app) {
  const { metafile } = await build({
    entryPoints: ['host.mjs', 'sandbox-check.mjs', 'browser-script-worker.mjs', 'official-sessions.mjs'].map(file => resolve(app, 'dist', file)),
    outdir: resolve(app, 'dist'), bundle: true, packages: 'external', metafile: true,
    format: 'esm', platform: 'node', write: false,
  });
  const selected = new Set();
  function visit(name, parent, optional = false) {
    const key = installation(name, parent);
    const entry = packages[key];
    if (optional && (!entry || entry.dev || (entry.os && !entry.os.includes('win32')) ||
        (entry.cpu && !entry.cpu.includes('x64')))) return;
    if (!entry || entry.dev || entry.link) throw new Error('Missing production dependency ' + name + ' for ' + parent);
    if (selected.has(key)) return;
    selected.add(key);
    const source = resolve(root, key);
    const pkg = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    if (pkg.version !== entry.version) throw new Error('Run npm ci to match the lockfile for ' + key);
    for (const dep of Object.keys(entry.dependencies ?? {})) visit(dep, key);
    for (const dep of Object.keys(entry.optionalDependencies ?? {})) visit(dep, key, true);
    for (const dep of Object.keys(entry.peerDependencies ?? {})) visit(dep, key, entry.peerDependenciesMeta?.[dep]?.optional);
  }
  for (const item of Object.values(metafile.outputs).flatMap(output => output.imports)) {
    if (!item.external || isBuiltin(item.path)) continue;
    const name = item.path.split('/').slice(0, item.path.startsWith('@') ? 2 : 1).join('/');
    visit(name, '');
  }
  for (const name of Object.keys(metadata.dependencies)) {
    if (name.startsWith('@deepseek-ai/')) visit(name, '');
  }
  // Main launches this locked executable via the bundled Node runtime.
  visit('chrome-devtools-mcp', '');
  for (const [name, file] of [
    ['@deepseek-ai/dsh-sandbox-windows-acl', 'lib/runner.js'],
    ['@koromix/koffi-win32-x64', 'win32_x64/koffi.node'],
    ['@deepseek-ai/dsh-cua-windows', 'native/bin/win-x64/dsh-cua-windows.exe'],
    ['@vscode/ripgrep-win32-x64', 'bin/rg.exe'],
  ]) {
    const suffix = 'node_modules/' + name;
    if (![...selected].some(key => (key === suffix || key.endsWith('/' + suffix)) && existsSync(resolve(root, key, file)))) {
      throw new Error('Missing Windows runtime file: ' + name + '/' + file);
    }
  }
  verifyComputerAnimator(root);
  console.info('[Packaging] Host packages: ' + selected.size);
  return selected;
}

// node-pty resolves its worker and native payload relative to its package.
// node-addon-api is a compile-time header dependency, not a runtime import.
export function stageTerminal(app) {
  const key = 'node_modules/node-pty';
  const source = resolve(root, key);
  const target = resolve(app, key);
  const pkg = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  if (pkg.version !== packages[key].version) throw new Error('Run npm ci to match node-pty to the lockfile');
  for (const file of ['package.json', 'LICENSE', 'lib', 'prebuilds/win32-x64']) {
    cpSync(join(source, file), join(target, file), {
      recursive: true, filter: file => !/(?:\.map|\.pdb|\.test\.js)$/i.test(file),
    });
  }
  for (const file of ['conpty.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe']) {
    if (!existsSync(join(target, 'prebuilds/win32-x64', file))) throw new Error('Missing terminal binary: ' + file);
  }
}

export function stageNotices(app) {
  const notices = [];
  for (const [key, entry] of Object.entries(packages)) {
    if (!key || entry.dev) continue;
    const source = resolve(root, key);
    if (entry.optional && !existsSync(source)) continue;
    const pkg = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    const licenses = readdirSync(source, { withFileTypes: true }).filter(item =>
      item.isFile() && /^(licen[cs]e|notice|copyright|copying)(?:[._-]|$)/i.test(item.name));
    const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
    notices.push([pkg.name + '@' + pkg.version, author, entry.license, pkg.repository?.url,
      ...licenses.map(item => readFileSync(join(source, item.name), 'utf8').trim()),
    ].filter(Boolean).join('\n'));
  }
  writeFileSync(join(app, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n\n' + '-'.repeat(72) + '\n\n'));
}
