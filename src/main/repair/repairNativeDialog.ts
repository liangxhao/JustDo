import { app, dialog } from 'electron';

import { PRODUCT_NAME } from '../../shared/productMetadata';
import { getRepairEnvironment, relaunchRepairApplication } from './repairEnvironment';
import { REPAIR_MODE_SWITCH } from './repairHandoff';

const repairLabels = {
  zh: { enter: '进入修复模式', close: '关闭', startupFailure: '应用无法启动' },
  en: { enter: 'Open Repair mode', close: 'Close', startupFailure: 'The application could not start' },
};

export function repairEntryLabel(language: 'zh' | 'en'): string {
  return repairLabels[language].enter;
}

export function repairFallbackHint(language: 'zh' | 'en'): string {
  if (!app.isPackaged) return language === 'zh'
    ? '请重启开发版后再试。'
    : 'Restart the development app and try again.';
  return language === 'zh'
    ? '请在安装目录双击「Repair Mode」。'
    : 'Double-click Repair Mode in the installation folder.';
}

export async function offerRepairAfterStartupFailure(
  detail: string,
  enter?: () => boolean | Promise<boolean>,
): Promise<boolean> {
  const language = app.getSystemLocale().startsWith('zh') ? 'zh' : 'en';
  const messages = repairLabels[language];
  const environment = getRepairEnvironment();
  if (!environment) {
    dialog.showErrorBox(PRODUCT_NAME, detail);
    return false;
  }
  if (process.argv.includes(REPAIR_MODE_SWITCH)) {
    dialog.showErrorBox(PRODUCT_NAME, `${detail}\n\n${repairFallbackHint(language)}`);
    return false;
  }
  try {
    await app.whenReady();
    const { response } = await dialog.showMessageBox({
      type: 'error',
      title: PRODUCT_NAME,
      message: messages.startupFailure,
      detail,
      buttons: [messages.enter, messages.close],
      cancelId: 1,
      defaultId: 0,
      noLink: true,
    });
    if (response !== 0) return false;
    if (enter) return await enter();
    await relaunchRepairApplication(environment, [REPAIR_MODE_SWITCH]);
    return false;
  } catch {
    dialog.showErrorBox(PRODUCT_NAME, `${detail}\n\n${repairFallbackHint(language)}`);
    return false;
  }
}
