import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';

import { product } from './product.mjs';

export async function buildAppServerLauncher(destination, development = false) {
  if (process.platform !== 'win32') return;
  const directory = dirname(destination);
  await mkdir(directory, { recursive: true });
  const source = await readFile(new URL('./app-server-launcher.cs', import.meta.url), 'utf8');
  const compiler = resolve(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const buildDirectory = resolve('build/launchers');
  await mkdir(buildDirectory, { recursive: true });
  const input = resolve(buildDirectory, development ? 'development-app-server.cs' : 'installed-app-server.cs');
  const quoted = value => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  await writeFile(input, source.replace('PRODUCT_NAME', product).replace('DEV_NODE', quoted(development ? process.execPath : '')));
  await promisify(execFile)(compiler, ['/nologo', '/optimize+', '/out:' + destination, input], { windowsHide: true });
}