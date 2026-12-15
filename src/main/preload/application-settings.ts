import { ipcRenderer } from 'electron';

import { type ApplicationBridge, ApplicationChannel } from '../../shared/app/application-settings.js';

export const application: ApplicationBridge = {
  info: () => ipcRenderer.invoke(ApplicationChannel.Info),
  usage: (sessionId, days) => ipcRenderer.invoke(ApplicationChannel.Usage, sessionId, days),
  storage: () => ipcRenderer.invoke(ApplicationChannel.Storage),
  openDirectory: () => ipcRenderer.invoke(ApplicationChannel.OpenDirectory),
};
