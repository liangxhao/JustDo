import { execFileSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { assembleChromeExtension } from '../../plugins/chrome-extensions/browser-control/scripts/build.mjs';
import { buildAppServerLauncher } from './app-server-launcher.mjs';
import { stagePython } from '../runtime/python.mjs';
import { UPDATE_RELEASE_FILE, UPDATE_RELEASE_HISTORY_FILE } from '../../src/shared/app/update-release.ts';
import { BROWSER_AUTHENTICATION_BUILD_FILE } from '../../src/shared/browser/browserAuthentication.ts';
import { browserAuthenticationAlias, browserAuthenticationRelay, verifyBrowserAuthenticationBuild } from './browser-authentication.mjs';
import { installer, metadata, product, root, sha256 } from './product.mjs';
import { hostPackages, stageNotices, stageTerminal } from './runtime.mjs';
import { prepareWindowsUpdates, writeWindowsUpdateMetadata } from './windows-update.mjs';

const cache = resolve(process.env.ELECTRON_BUILDER_CACHE || join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache'));
function tool(variable, folder, file) {
  const path = process.env[variable] || join(cache, folder, file);
  if (!existsSync(path)) throw new Error('Set ' + variable + ' to a local copy of ' + file);
  return path;
}
const makensis = tool('MAKENSIS', 'nsis/nsis-3.0.4.1', 'makensis.exe');
const rcedit = tool('RCEDIT', 'winCodeSign/winCodeSign-2.6.0', 'rcedit-x64.exe');

function execute(program, args) {
  execFileSync(program, args, { cwd: root, stdio: 'inherit', windowsHide: true });
}

function manifest(stage, packages) {
  // Include from the build inputs directly. Never recurse over user files on uninstall.
  const quote = value => value.replaceAll('$', () => '$$');
  const executable = product + '.exe';
  const files = [
    'SetOutPath "$INSTDIR"',
    'File "' + quote(join(stage, 'payload', executable)) + '"',
    '!insertmacro WriteBrowserAuthenticationAlias',
  ];
  const remove = [];
  let longest = Math.max(executable.length, browserAuthenticationAlias.length);
  const directories = new Set();
  function visit(source, dir, dependency) {
    const items = readdirSync(source, { withFileTypes: true });
    const children = [];
    files.push('SetOutPath "$INSTDIR\\' + quote(dir) + '"');
    for (let folder = dir; folder !== '.' && !directories.has(folder); folder = dirname(folder)) directories.add(folder);
    for (const item of items) {
      if (dir === '.' && item.name === executable) continue;
      if (dependency && (item.name === 'node_modules' || /(\.map|\.d\.[cm]?ts)$/i.test(item.name))) continue;
      const path = join(dir, item.name);
      if (item.isSymbolicLink()) throw new Error('Cannot package link ' + path);
      longest = Math.max(longest, path.length);
      if (item.isDirectory()) children.push(item.name);
      else {
        files.push('File "' + quote(join(source, item.name)) + '"');
        remove.push('Delete "$INSTDIR\\' + quote(path) + '"');
      }
    }
    for (const child of children) visit(join(source, child), join(dir, child), dependency);
  }
  visit(join(stage, 'payload'), '.', false);
  for (const key of packages) visit(resolve(root, key), join('resources/app', key), true);
  remove.push(
    '${If} $updating == "1"',
    '${AndIf} ${Errors}',
    '  SetErrorLevel 3',
    '  Abort',
    '${EndIf}',
  );
  for (const path of [...directories].sort((a, b) => b.length - a.length)) remove.push('RMDir "$INSTDIR\\' + quote(path) + '"');
  writeFileSync(join(stage, 'files.nsh'), '\ufeff' + files.join('\r\n'));
  writeFileSync(join(stage, 'remove.nsh'), '\ufeff' + remove.join('\r\n'));
  return 258 - longest;
}

async function packageWindows(stage) {
  const nodeVersion = readFileSync(resolve(root, '.nvmrc'), 'utf8').trim();
  if (process.platform !== 'win32' || process.arch !== 'x64' || process.versions.node !== nodeVersion)
    throw new Error('Use Windows x64 and Node.js ' + nodeVersion);
  const electron = resolve(root, 'node_modules/electron/dist');
  if (readFileSync(join(electron, 'version'), 'utf8').trim() !== metadata.devDependencies.electron)
    throw new Error('Run npm run setup:electron to prepare the pinned runtime');
  const payload = join(stage, 'payload');
  const resources = join(payload, 'resources');
  const app = join(resources, 'app');
  const icon = join(stage, 'desktop.ico');
  const executable = join(payload, product + '.exe');
  const srcIcon = resolve(root, 'resources/icons/logo.png');
  const { name, version, description, main, type, author, license } = metadata;
  verifyBrowserAuthenticationBuild(resolve(root, 'dist'));
  cpSync(electron, payload, { recursive: true, filter: file => basename(file) !== 'default_app.asar' });
  const updates = prepareWindowsUpdates(resources);
  renameSync(join(payload, 'electron.exe'), executable);
  if (browserAuthenticationAlias && readdirSync(payload).some(entry => entry.toLowerCase() === browserAuthenticationAlias))
    throw new Error('Browser authentication executable conflicts with a Windows runtime file');
  execute(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
    '-NoProfile', '-NonInteractive', '-File', join(import.meta.dirname, 'icon.ps1'),
    '-Source', srcIcon, '-Output', icon,
  ]);
  execute(rcedit, [
    executable, '--set-icon', icon, '--set-file-version', version, '--set-product-version', version,
    '--set-version-string', 'ProductName', product, '--set-version-string', 'FileDescription', product,
    '--set-version-string', 'CompanyName', author.name, '--set-version-string', 'InternalName', name,
    '--set-version-string', 'OriginalFilename', basename(executable),
  ]);
  cpSync(process.execPath, join(resources, 'node/node.exe'));
  cpSync(join(dirname(process.execPath), 'LICENSE'), join(resources, 'node/LICENSE'));
  stagePython(resources);
  cpSync(srcIcon, join(app, 'resources/icons/logo.png'));
  cpSync(resolve(root, 'LICENSE'), join(app, 'LICENSE'));
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name, version, productName: product, description, main, type, author, license }));
  for (const file of ['main.cjs', 'preload.cjs', 'browser-recording-guest.cjs', 'browser-script-worker.mjs', 'host.mjs', 'sandbox-check.mjs', 'terminal.cjs', 'renderer', 'drawio',
    'app-server-launcher.mjs', 'official-sessions.mjs', 'chrome-document-parser.py', 'chrome-native', BROWSER_AUTHENTICATION_BUILD_FILE]) {
    cpSync(resolve(root, 'dist', file), join(app, 'dist', file), { recursive: true });
  }
  if (browserAuthenticationAlias) {
    cpSync(resolve(root, 'src/main/browser/authentication/browserTransportRelay.cjs'), join(payload, browserAuthenticationRelay));
  }
  await assembleChromeExtension(join(app, 'dist', 'chrome-extension'), { nativeHost: 'packaged' });
  await buildAppServerLauncher(join(payload, product.toLowerCase() + '-cli.exe'));
  const packages = await hostPackages(app);
  stageTerminal(app);
  stageNotices(app);
  const maxPath = manifest(stage, packages);
  const output = join(stage, 'desktop-package.exe');
  execute(makensis, [
    '/V2', '/INPUTCHARSET', 'UTF8', '/DPRODUCT=' + product, '/DVERSION=' + version,
    '/DPUBLISHER=' + author.name, '/DAPPID=com.' + product.toLowerCase() + '.app', '/DSTAGE=' + stage, '/DMAXROOT=' + maxPath,
    '/DAUTHENTICATION_ALIAS=' + browserAuthenticationAlias,
    join(import.meta.dirname, 'installer.nsi'),
  ]);
  const digest = sha256(readFileSync(output));
  const releaseDirectory = dirname(installer);
  const notesDirectory = resolve(root, 'docs/releases');
  if (updates) await writeWindowsUpdateMetadata(stage, output, version, updates, notesDirectory);
  renameSync(output, installer);
  writeFileSync(installer + '.sha256', digest + '  ' + basename(installer) + '\n');
  if (updates) {
    for (const file of [UPDATE_RELEASE_HISTORY_FILE, UPDATE_RELEASE_FILE])
      renameSync(join(stage, file), join(releaseDirectory, file));
  } else {
    await writeWindowsUpdateMetadata(releaseDirectory, installer, version, undefined, notesDirectory);
  }
  console.info('[Packaging] ' + installer + ' SHA-256 ' + digest);
}

const build = resolve(root, 'build');
mkdirSync(build, { recursive: true });
const stage = mkdtempSync(join(build, 'windows-'));
try {
  await packageWindows(stage);
} finally {
  if (dirname(stage) === build) rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
}
