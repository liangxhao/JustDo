import { app, BrowserWindow, clipboard, dialog, type WebContents } from 'electron';

import {
  captureStartupFailure,
  type StartupFailure,
  StartupFailureSource,
  startupFailureText,
} from '../../../shared/app/startupFailure';
import { PRODUCT_NAME } from '../../../shared/productMetadata';
import { repairEntryLabel } from '../../repair/repairNativeDialog';
import { getLanguage, t } from '../i18n';
import { getLogFilePath } from '../logging/logger';
import { registerWindowDiagnostics } from './windowDiagnostics';

/** Native fallback remains usable when preload or the entire renderer cannot run. */
export function registerAppWindowDiagnostics(
  contents: WebContents,
  label: string,
  canReportFailure?: (source: StartupFailure['source']) => boolean,
  enterRepairMode?: () => boolean | Promise<boolean>,
): (error: unknown, onDismiss?: () => void) => void {
  let showing = false;
  const showFailure = async (failure: StartupFailure, onDismiss?: () => void) => {
    if (showing || contents.isDestroyed()) return;
    showing = true;
    const detail = startupFailureText({
      ...failure,
      context: { ...failure.context, logPath: getLogFilePath() },
    });
    try {
      const buttons = [t('startupWindowCopy'), t('startupWindowRestart')];
      if (enterRepairMode) buttons.push(repairEntryLabel(getLanguage()));
      buttons.push(t('windowClose'));
      const closeId = buttons.length - 1;
      const options = {
        type: 'error' as const,
        title: PRODUCT_NAME,
        message: t('startupWindowFailed'),
        detail,
        buttons,
        defaultId: closeId,
        cancelId: closeId,
        noLink: true,
      };
      const owner = BrowserWindow.fromWebContents(contents);
      const { response } = await (owner?.isVisible()
        ? dialog.showMessageBox(owner, options)
        : dialog.showMessageBox(options));
      if (response === 0) clipboard.writeText(detail);
      if (response === 1) {
        if (!contents.isDestroyed()) {
          app.relaunch();
          app.quit();
        }
      } else if (!(enterRepairMode && response === 2 && await enterRepairMode())) {
        onDismiss?.();
      }
    } catch (error) {
      console.error('[AppWindowFailure] Failed to display native diagnostics:', error);
    } finally {
      showing = false;
    }
  };
  registerWindowDiagnostics(contents, label, failure => {
    if (canReportFailure?.(failure.source) === false) return;
    void showFailure(failure);
  });
  return (error, onDismiss) => {
    void showFailure(
      captureStartupFailure(StartupFailureSource.Page, error, { activity: 'rendererHost' }),
      onDismiss,
    );
  };
}
