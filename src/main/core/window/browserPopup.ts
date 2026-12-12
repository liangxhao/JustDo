import { BaseWindow, WebContentsView } from 'electron';

import { isAllowedBrowserPanelUrl } from './browserPanelSecurity';

const isPopupPage = (value: string): boolean => {
  const url = URL.parse(value);
  return Boolean(url && !url.username && !url.password && isAllowedBrowserPanelUrl(value) &&
    (url.protocol === 'https:' || (url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))));
};

// Preserve Chromium's original opener and browsing context. A reconstructed
// tab cannot deliver a postMessage callback to the requesting document.
export const createBrowserPopupHandler = (
  opener: Electron.WebContents,
  ownerWindow: () => Electron.BrowserWindow,
  isAutomating: () => boolean,
) => {
  let current: BaseWindow | undefined;
  // Electron does not include user activation in HandlerDetails. Keep a
  // one-use input window scoped to the current top-level document.
  let inputUntil = 0;
  const rememberInput = () => {
    if (!isAutomating()) inputUntil = performance.now() + 5_000;
  };
  opener.on('before-mouse-event', (_event, input) => {
    if (input.type === 'mouseDown' && input.button === 'left') rememberInput();
  });
  opener.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && !input.isAutoRepeat &&
        (input.key === 'Enter' || input.key === ' ')) rememberInput();
  });
  opener.on('did-navigate', () => {
    inputUntil = 0;
    if (current && !current.isDestroyed()) current.destroy();
  });
  return (details: Electron.HandlerDetails): Electron.WindowOpenHandlerResponse | undefined => {
    const recentInput = performance.now() < inputUntil;
    inputUntil = 0;
    if (!recentInput || details.disposition !== 'new-window' || details.postBody ||
        !isPopupPage(details.url) || !isPopupPage(opener.getURL()) ||
        isAutomating() || !opener.isFocused()) return;
    const owner = ownerWindow();
    if (owner.isDestroyed() || !owner.isFocused()) return;
    if (current) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        webPreferences: {
          session: opener.session,
          preload: undefined,
          nodeIntegration: false,
          nodeIntegrationInSubFrames: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          webviewTag: false,
          disableDialogs: true,
          navigateOnDragDrop: false,
          allowRunningInsecureContent: false,
        },
      },
      createWindow: options => {
        const view = new WebContentsView(options);
        const child = view.webContents;
        const popup = new BaseWindow({
          parent: owner, show: false, width: 560, height: 740,
          fullscreenable: false, title: new URL(details.url).origin,
        });
        current = popup;
        const dispose = () => {
          if (!popup.isDestroyed()) popup.destroy();
        };
        const navigating = (event: Electron.Event, url: string) => {
          if (!isPopupPage(url)) event.preventDefault();
        };
        child.setWindowOpenHandler(() => ({ action: 'deny' }));
        child.on('will-navigate', navigating);
        child.on('will-redirect', event => {
          if (event.isMainFrame) navigating(event, event.url);
        });
        child.on('will-frame-navigate', event => {
          if (event.isMainFrame) navigating(event, event.url);
        });
        child.on('did-navigate', (_event, url) => {
          if (!isPopupPage(url)) return dispose();
          popup.setTitle(new URL(url).origin);
        });
        child.on('login', (event, _details, _authInfo, callback) => {
          event.preventDefault();
          callback();
        });
        child.once('destroyed', dispose);
        child.once('render-process-gone', dispose);
        opener.once('destroyed', dispose);
        owner.once('closed', dispose);
        popup.once('closed', () => {
          current = undefined;
          owner.removeListener('closed', dispose);
          opener.removeListener('destroyed', dispose);
          if (!child.isDestroyed()) child.close();
        });
        popup.setContentView(view);
        popup.show();
        child.focus();
        return child;
      },
    };
  };
};
