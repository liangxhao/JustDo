import { ipcRenderer } from 'electron';

import { type BrowserBridge, BrowserChannel, type BrowserControlView, type BrowserState } from '../../shared/browser/browser.js';
import { AnnotationChannel } from '../../shared/browser/browser-annotation.js';
import { BrowserImportChannel } from '../../shared/browser/browser-import.js';
import { BrowserOptionChannel, type BrowserFindResult } from '../../shared/browser/browser-options.js';

export const browser: BrowserBridge = {
  control: {
    state: sessionId => ipcRenderer.invoke(BrowserChannel.ControlState, sessionId),
    subscribe(listener) {
      const update = (_event: Electron.IpcRendererEvent, state: BrowserControlView) => listener(state);
      ipcRenderer.on(BrowserChannel.ControlUpdate, update);
      return () => { ipcRenderer.removeListener(BrowserChannel.ControlUpdate, update); };
    },
    setEmbeddedAllowed: allowed => ipcRenderer.invoke(BrowserChannel.ControlEmbedded, allowed),
    setAutomaticPairing: approved => ipcRenderer.invoke(BrowserChannel.ControlAutomatic, approved),
    inspectCdp: () => ipcRenderer.invoke(BrowserChannel.ControlInspectCdp),
    openChromeSetup: page => ipcRenderer.invoke(BrowserChannel.ControlOpenChromeSetup, page),
    testCdp: () => ipcRenderer.invoke(BrowserChannel.ControlTestCdp),
    pairing: sessionId => ipcRenderer.invoke(BrowserChannel.ControlPair, sessionId),
    copyPairing: () => ipcRenderer.invoke(BrowserChannel.ControlCopyPairing),
    revealExtension: () => ipcRenderer.invoke(BrowserChannel.ControlReveal),
    disconnect: sessionId => ipcRenderer.invoke(BrowserChannel.ControlDisconnect, sessionId),
    focusChrome: sessionId => ipcRenderer.invoke(BrowserChannel.ControlFocus, sessionId),
  },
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
    importFile: (tabId, url, kind, revision, sourceId) => ipcRenderer.invoke(BrowserImportChannel.Import, { tabId, url, kind, revision, sourceId }),
    historySources: (tabId, url, revision) => ipcRenderer.invoke(BrowserImportChannel.HistorySources, { tabId, url, revision }),
    openPasswordManager: (tabId, url, revision) => ipcRenderer.invoke(BrowserImportChannel.OpenPasswordManager, { tabId, url, revision }),
    savedLogins: (tabId, url, revision) => ipcRenderer.invoke(BrowserImportChannel.Accounts, { tabId, url, revision }),
    fillLogin: (tabId, url, id, revision) => ipcRenderer.invoke(BrowserImportChannel.Fill, { tabId, url, id, revision }),
  },
  state: () => ipcRenderer.invoke(BrowserChannel.State),
  chooseProfile: (name, create) => ipcRenderer.invoke(BrowserChannel.Profile, name, create),
  open: url => ipcRenderer.invoke(BrowserChannel.Open, url),
  duplicate: id => ipcRenderer.invoke(BrowserChannel.Duplicate, id),
  navigate: (url, id) => ipcRenderer.invoke(BrowserChannel.Navigate, url, id),
  action: (action, id) => ipcRenderer.invoke(BrowserChannel.Action, action, id),
  layout: (id, update) => ipcRenderer.invoke(BrowserChannel.Layout, id, update),
  answerHttpAuth: answer => ipcRenderer.invoke(BrowserChannel.HttpAuthAnswer, answer),
  history: (url, action) => ipcRenderer.invoke(BrowserChannel.History, url, action),
  listHistory: () => ipcRenderer.invoke(BrowserChannel.HistoryList),
  suggestAddress: query => ipcRenderer.invoke(BrowserChannel.HistoryList, query),
  readAddressClipboard: () => ipcRenderer.invoke(BrowserChannel.AddressPaste),
  onFocusAddress(listener) {
    const focus = (_event: Electron.IpcRendererEvent, id: string) => listener(id);
    ipcRenderer.on(BrowserChannel.FocusAddress, focus);
    return () => { ipcRenderer.removeListener(BrowserChannel.FocusAddress, focus); };
  },
  removeHistory: urls => ipcRenderer.invoke(BrowserChannel.HistoryRemove, urls),
  historyFavicon: url => ipcRenderer.invoke(BrowserChannel.HistoryFavicon, url),
  download: (id, action) => ipcRenderer.invoke(BrowserChannel.Download, id, action),
  clearDownloads: () => ipcRenderer.invoke(BrowserChannel.DownloadClear),
  downloadLocation: action => ipcRenderer.invoke(BrowserChannel.DownloadLocation, action),
  demonstration: (id, action) => ipcRenderer.invoke(BrowserChannel.Demonstration, id, action),
  reviewRecording: (source, action) => ipcRenderer.invoke(BrowserChannel.RecordingReview, source, action),
  exportRecording: (source, selection) => ipcRenderer.invoke(BrowserChannel.RecordingExport, source, selection),
  recordingBody: (source, row, direction) => ipcRenderer.invoke(BrowserChannel.RecordingBody, source, { row, direction }),
  openRecordingRevision: (sessionId, reference, messageId) => ipcRenderer.invoke(BrowserChannel.RecordingOpen, sessionId,
    messageId === undefined ? reference : { reference, messageId }),
  picture: (source, step) => ipcRenderer.invoke(BrowserChannel.Picture, source, step),
  pictures: (source, steps) => ipcRenderer.invoke(BrowserChannel.Pictures, source, steps),
  subscribe(listener) {
    const update = (_event: Electron.IpcRendererEvent, state: BrowserState) => listener(state);
    ipcRenderer.on(BrowserChannel.Update, update);
    return () => { ipcRenderer.removeListener(BrowserChannel.Update, update); };
  },
};
