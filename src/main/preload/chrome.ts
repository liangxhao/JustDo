import { ipcRenderer } from 'electron';

import { ChromeBrowserLinkChannel, ChromeControlChannel, type ChromeBridge } from '../../shared/chrome/chrome.js';

export const chrome: ChromeBridge = {
  openLink: url => ipcRenderer.invoke(ChromeBrowserLinkChannel, url),
  setAutomaticPairing: approved => ipcRenderer.invoke(ChromeControlChannel.Automatic, approved),
  inspectCdp: () => ipcRenderer.invoke(ChromeControlChannel.InspectCdp),
  openChromeSetup: page => ipcRenderer.invoke(ChromeControlChannel.OpenChromeSetup, page),
  testCdp: () => ipcRenderer.invoke(ChromeControlChannel.TestCdp),
  pairing: () => ipcRenderer.invoke(ChromeControlChannel.Pair),
  copyPairing: () => ipcRenderer.invoke(ChromeControlChannel.CopyPairing),
  revealExtension: () => ipcRenderer.invoke(ChromeControlChannel.Reveal),
  disconnect: () => ipcRenderer.invoke(ChromeControlChannel.Disconnect),
  focusChrome: sessionId => ipcRenderer.invoke(ChromeControlChannel.Focus, sessionId),
};
