import { execFile } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

import { assembleChromeExtension as assemble } from '../../plugins/chrome-extensions/browser-control/scripts/build.mjs';
import { metadata, product, root } from '../packaging/product.mjs';

export function assembleChromeExtension(outdir = resolve(root, 'dist/chrome-extension'), { nativeHost = 'development' } = {}) {
  const renderer = resolve(root, 'src/renderer/chrome');
  return assemble(outdir, {
    nativeHost, productName: product, version: metadata.version,
    productIcon: resolve(root, 'resources/icons/logo.png'),
    fileIcons: resolve(renderer, 'chat/file-icons.tsx'),
    fileLinks: resolve(renderer, 'chat/file-links.ts'),
    questions: resolve(renderer, 'questions/chrome-question-panel.tsx'),
  });
}

async function buildChromeNativeHost() {
  if (process.platform !== 'win32') return;
  const directory = resolve(root, 'dist/chrome-native');
  const compiler = resolve(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  await mkdir(directory, { recursive: true });
  await promisify(execFile)(compiler, [
    '/nologo', '/optimize+', '/r:System.Web.Extensions.dll',
    '/out:' + resolve(directory, 'BrowserControlHost.exe'),
    resolve(root, 'plugins/chrome-extensions/browser-control/scripts/native-host.cs'),
  ], { windowsHide: true });
}

export async function buildChromeAssets() {
  await Promise.all([assembleChromeExtension(), buildChromeNativeHost()]);
  await copyFile(resolve(root, 'resources/python/chrome-document-parser.py'), resolve(root, 'dist/chrome-document-parser.py'));
}
