import { basename } from 'node:path';

import { app } from 'electron';

import { RepairStartupVerificationOutcome } from '../shared/app/repairMode';
import { PRODUCT_NAME } from '../shared/productMetadata';
import { BROWSER_AUTHENTICATION_EXECUTABLE } from './browser/authentication/browserAuthenticationConfig';
import { getRepairEnvironment } from './repair/repairEnvironment';
import { finishBootRepairVerification } from './repair/repairHandoff';
import { offerRepairAfterStartupFailure } from './repair/repairNativeDialog';
import { runStorageBootstrap } from './storage/storageBootstrap';
import { formatStorageStartupFailure } from './storage/storageStartupFailure';

const authenticationAlias =
  process.platform === 'win32' &&
  !process.defaultApp &&
  `${PRODUCT_NAME.toLowerCase()}.exe` !== BROWSER_AUTHENTICATION_EXECUTABLE &&
  basename(process.execPath).toLowerCase() === BROWSER_AUTHENTICATION_EXECUTABLE;

if (authenticationAlias) {
  app.exit(0);
} else {
  // Keep the production profile unopened until locator and maintenance routing are resolved.
  void runStorageBootstrap().catch(async error => {
    try { finishBootRepairVerification(RepairStartupVerificationOutcome.Failed); }
    catch { /* The durable attempted state records an inconclusive start on the next open. */ }
    if (app.isPackaged || getRepairEnvironment()) {
      await offerRepairAfterStartupFailure(
        formatStorageStartupFailure(error, app.getSystemLocale().startsWith('zh') ? 'zh' : 'en'),
      );
    }
    app.exit(1);
  });
}
