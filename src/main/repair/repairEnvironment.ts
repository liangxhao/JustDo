import path from 'node:path';

import { app } from 'electron';

import developmentParent from '../../shared/app/developmentParent.json';
import { DEV_SERVER_URL_SWITCH } from '../core/appConstants';
import { getDevServerUrlFromCommandLine } from '../core/development/devServerHandoff';

export type RepairEnvironment = {
  runtimeRoot: string;
  devServerUrl?: string;
};

function validateDevelopmentUrl(candidate: string | undefined): string | null {
  return candidate ? getDevServerUrlFromCommandLine([DEV_SERVER_URL_SWITCH + '=' + candidate]) : null;
}

export function getRepairEnvironment(devServerUrl?: string): RepairEnvironment | undefined {
  if (process.platform !== 'win32') return undefined;
  if (app.isPackaged) return { runtimeRoot: path.join(process.resourcesPath, 'cfmind') };
  if (process.env.NODE_ENV !== 'development') return undefined;
  const url = devServerUrl === undefined
    ? getDevServerUrlFromCommandLine(process.argv) ?? validateDevelopmentUrl(process.env.ELECTRON_START_URL)
    : validateDevelopmentUrl(devServerUrl);
  if (!url) return undefined;
  return { devServerUrl: url, runtimeRoot: path.join(app.getAppPath(), 'vendor', 'openclaw-runtime', 'current') };
}

export async function relaunchRepairApplication(environment: RepairEnvironment, args: string[]): Promise<void> {
  const url = environment.devServerUrl;
  if (url && url === validateDevelopmentUrl(process.env.ELECTRON_START_URL) &&
      process.env[developmentParent.repairRelaunchVariable] === '1' && process.connected && process.send) {
    await new Promise<void>((resolve, reject) => {
      process.send!({ type: developmentParent.repairRelaunch, args }, error => {
        if (error) reject(error);
        else resolve();
      });
    });
    return;
  }
  app.relaunch({
    execPath: app.getPath('exe'),
    args: url ? [app.getAppPath(), DEV_SERVER_URL_SWITCH + '=' + url, ...args] : args,
  });
}
