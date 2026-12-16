import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { BROWSER_AUTHENTICATION_CONFIG } from '../../src/config/browserAuthentication.ts';
import {
  BROWSER_AUTHENTICATION_BUILD_FILE,
  resolveBrowserAuthenticationConfig,
} from '../../src/shared/browser/browserAuthentication.ts';
import { product } from './product.mjs';

const { executableName, localEndpoint } = resolveBrowserAuthenticationConfig(BROWSER_AUTHENTICATION_CONFIG);

export const browserAuthenticationAlias = executableName === product.toLowerCase() + '.exe' ? '' : executableName;
export const browserAuthenticationRelay = 'resources/browser-transport/relay.cjs';

if (browserAuthenticationAlias === 'uninstall.exe') throw new Error('Browser authentication cannot use the uninstaller filename');

export function verifyBrowserAuthenticationBuild(directory) {
  const manifest = JSON.parse(readFileSync(join(directory, BROWSER_AUTHENTICATION_BUILD_FILE), 'utf8'));
  assert.deepEqual(manifest, { executableName, localEndpoint: localEndpoint.href },
    'Rebuild the desktop application with the current browser authentication configuration');
}
