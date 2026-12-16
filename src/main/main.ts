import { basename } from 'node:path';
import { app } from 'electron';
import { PRODUCT_NAME } from '../shared/productMetadata.js';
import { BROWSER_AUTHENTICATION_EXECUTABLE } from './browser/authentication/browserAuthenticationConfig.js';
import { runDesktop } from './application.js';

const authenticationAlias = process.platform === 'win32' && app.isPackaged &&
  BROWSER_AUTHENTICATION_EXECUTABLE !== `${PRODUCT_NAME.toLowerCase()}.exe` &&
  basename(process.execPath).toLowerCase() === BROWSER_AUTHENTICATION_EXECUTABLE;

if (authenticationAlias) app.exit(0);
else runDesktop();
