import { ipcRenderer } from 'electron';

import { AppUpdateIpc, type AppUpdateBridge, type AppUpdateState } from '../../shared/app/appUpdate.js';

export const appUpdate: AppUpdateBridge = {
  state: () => ipcRenderer.invoke(AppUpdateIpc.GetState),
  check: () => ipcRenderer.invoke(AppUpdateIpc.Check),
  download: () => ipcRenderer.invoke(AppUpdateIpc.Download),
  install: () => ipcRenderer.invoke(AppUpdateIpc.Install),
  preferences: () => ipcRenderer.invoke(AppUpdateIpc.GetPreferences),
  setCheckFrequency: frequency => ipcRenderer.invoke(AppUpdateIpc.SetCheckFrequency, frequency),
  releaseHistory: () => ipcRenderer.invoke(AppUpdateIpc.GetReleaseHistory),
  subscribe(listener) {
    const update = (_event: Electron.IpcRendererEvent, state: AppUpdateState) => listener(state);
    ipcRenderer.on(AppUpdateIpc.StateChanged, update);
    return () => ipcRenderer.removeListener(AppUpdateIpc.StateChanged, update);
  },
};
