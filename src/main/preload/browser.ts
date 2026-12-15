import { ipcRenderer } from 'electron';

import { type BrowserBridge, BrowserChannel, type BrowserState } from '../../shared/browser/browser.js';
import { AnnotationChannel } from '../../shared/browser/browser-annotation.js';
import { BrowserImportChannel } from '../../shared/browser/browser-import.js';
import { BrowserOptionChannel, type BrowserFindResult } from '../../shared/browser/browser-options.js';

export const browser: BrowserBridge = {
  options: {
    command: input => ipcRenderer.invoke(BrowserOptionChannel.Command, input),
    onFindResult(listener) {
      const update = (_event: Electron.IpcRendererEvent, result: BrowserFindResult) => listener(result);
      ipcRenderer.on(BrowserOptionChannel.FindResult, update);
      return () => { ipcRenderer.removeListener(BrowserOptionChannel.FindResult, update); };
    },
  },
  annotation: {
    start: (id, revision) => ipcRenderer.invoke(AnnotationChannel.Start, id, revision),
    inspect: (id, revision, point) => ipcRenderer.invoke(AnnotationChannel.Inspect, id, { revision, point }),
    end: (id, revision) => ipcRenderer.invoke(AnnotationChannel.End, id, revision),
  },
  imports: {
    importFile: (tabId, url, kind, revision) => ipcRenderer.invoke(BrowserImportChannel.Import, { tabId, url, kind, revision }),
    savedLogins: (tabId, url, revision) => ipcRenderer.invoke(BrowserImportChannel.Accounts, { tabId, url, revision }),
    fillLogin: (tabId, url, id, revision) => ipcRenderer.invoke(BrowserImportChannel.Fill, { tabId, url, id, revision }),
  },
  state: () => ipcRenderer.invoke(BrowserChannel.State),
  open: url => ipcRenderer.invoke(BrowserChannel.Open, url),
  navigate: (url, id) => ipcRenderer.invoke(BrowserChannel.Navigate, url, id),
  action: (action, id) => ipcRenderer.invoke(BrowserChannel.Action, action, id),
  layout: (id, bounds) => ipcRenderer.invoke(BrowserChannel.Layout, id, bounds),
  history: (url, action) => ipcRenderer.invoke(BrowserChannel.History, url, action),
  listHistory: () => ipcRenderer.invoke(BrowserChannel.HistoryList),
  removeHistory: urls => ipcRenderer.invoke(BrowserChannel.HistoryRemove, urls),
  historyFavicon: url => ipcRenderer.invoke(BrowserChannel.HistoryFavicon, url),
  download: (id, action) => ipcRenderer.invoke(BrowserChannel.Download, id, action),
  clearDownloads: () => ipcRenderer.invoke(BrowserChannel.DownloadClear),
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
