import { ipcRenderer } from 'electron';

import { type BrowserBridge, BrowserChannel, type BrowserState } from '../../browser.js';

export const browser: BrowserBridge = {
  state: () => ipcRenderer.invoke(BrowserChannel.State),
  open: url => ipcRenderer.invoke(BrowserChannel.Open, url),
  navigate: (url, id) => ipcRenderer.invoke(BrowserChannel.Navigate, url, id),
  action: (action, id) => ipcRenderer.invoke(BrowserChannel.Action, action, id),
  layout: (id, bounds) => ipcRenderer.invoke(BrowserChannel.Layout, id, bounds),
  history: (url, action) => ipcRenderer.invoke(BrowserChannel.History, url, action),
  historyFavicon: url => ipcRenderer.invoke(BrowserChannel.HistoryFavicon, url),
  download: (id, action) => ipcRenderer.invoke(BrowserChannel.Download, id, action),
  downloadLocation: action => ipcRenderer.invoke(BrowserChannel.DownloadLocation, action),
  demonstration: (id, action) => ipcRenderer.invoke(BrowserChannel.Demonstration, id, action),
  picture: (id, step) => ipcRenderer.invoke(BrowserChannel.Picture, id, step),
  pictures: (id, sessionId, steps) => ipcRenderer.invoke(BrowserChannel.Pictures, id, { sessionId, steps }),
  subscribe(listener) {
    const update = (_event: Electron.IpcRendererEvent, state: BrowserState) => listener(state);
    ipcRenderer.on(BrowserChannel.Update, update);
    return () => { ipcRenderer.removeListener(BrowserChannel.Update, update); };
  },
};
