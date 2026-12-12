import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { build } from 'esbuild';

export const root = resolve(import.meta.dirname, '../..');
export const metadata = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

// Bundle the same validation used by Electron, including its JSON import.
const compiled = await build({
  entryPoints: [resolve(root, 'src/shared/productMetadata.ts')], bundle: true,
  format: 'esm', platform: 'node', write: false,
});
export const { PRODUCT_NAME: product } = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].contents).toString('base64')
);
export const installer = resolve(root, 'dist', product + '-Setup-' + metadata.version + '-x64.exe');
export const sha256 = data => createHash('sha256').update(data).digest('hex');
