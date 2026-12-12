import { ipcRenderer } from 'electron';

import { type ApplicationBridge, ApplicationChannel } from '../../application-settings.js';

export const application: ApplicationBridge = {
  info: () => ipcRenderer.invoke(ApplicationChannel.Info),
  storage: () => ipcRenderer.invoke(ApplicationChannel.Storage),
  openDirectory: () => ipcRenderer.invoke(ApplicationChannel.OpenDirectory),
};
