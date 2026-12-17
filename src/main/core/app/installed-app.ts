import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { PRODUCT_NAME } from '../../../shared/productMetadata.js';

export function installedWindowsApp() {
  try {
    const receipt = readFileSync(resolve(process.resourcesPath, 'install.path'), 'utf16le').replace(/^\uFEFF/, '');
    return receipt.toLowerCase() === (PRODUCT_NAME + '|' + dirname(process.execPath)).toLowerCase();
  } catch { return false; }
}
