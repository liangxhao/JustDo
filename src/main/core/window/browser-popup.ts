import { BaseWindow, type BrowserWindow, WebContentsView, type WebContents } from 'electron';
import { webAddress } from '../../../shared/browser/browser.js';

export function popupAddress(value: string) {
  const address = webAddress(value);
  if (!address) return;
  const url = new URL(address);
  if (url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return address;
}

export function browserPopup(owner: BrowserWindow, opener: WebContents, visible: () => boolean,
  automating: () => boolean, authenticate: (child: WebContents) => void) {
  let inputAt = 0;
  let popup: BaseWindow | undefined;
  function close() {
    inputAt = 0;
    if (popup && !popup.isDestroyed()) popup.destroy();
  }
  function remember() {
    if (visible() && !automating() && owner.isFocused() && opener.isFocused()) inputAt = performance.now() + 5000;
  }
  opener.on('before-mouse-event', (_event, input) => {
    if (input.type === 'mouseDown' && input.button === 'left') remember();
  });
  opener.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && !input.isAutoRepeat && (input.key === 'Enter' || input.key === ' ')) remember();
  });
  opener.once('destroyed', close);
  opener.on('did-start-navigation', event => { if (event.isMainFrame && !event.isSameDocument) close(); });
  owner.on('minimize', close);
  opener.once('destroyed', () => owner.off('minimize', close));

  function handle(details: Electron.HandlerDetails): Electron.WindowOpenHandlerResponse | undefined {
    const recent = performance.now() < inputAt;
    inputAt = 0;
    // Chromium owns the original browsing context so the identity provider can
    // post its result back to the exact opener. Ordinary links still use tabs.
    if (details.disposition !== 'new-window') return;
    const url = popupAddress(details.url);
    if (!recent || !url || !popupAddress(opener.getURL()) || details.postBody ||
        popup || !visible() || automating() || !owner.isFocused() || !opener.isFocused()) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        webPreferences: {
          session: opener.session, preload: undefined, contextIsolation: true, sandbox: true,
          nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, webviewTag: false,
          disableDialogs: true, navigateOnDragDrop: false, allowRunningInsecureContent: false,
        },
      },
      createWindow(options) {
        const view = new WebContentsView(options);
        const child = view.webContents;
        const window = new BaseWindow({
          parent: owner, show: false, width: 560, height: 740, fullscreenable: false, title: new URL(url).origin,
        });
        popup = window;
        const dispose = () => { if (!window.isDestroyed()) window.destroy(); };
        authenticate(child);
        child.setWindowOpenHandler(() => ({ action: 'deny' }));
        child.on('will-frame-navigate', event => {
          if (!(event.isMainFrame ? popupAddress(event.url) : webAddress(event.url))) event.preventDefault();
        });
        child.on('will-redirect', event => {
          if (!(event.isMainFrame ? popupAddress(event.url) : webAddress(event.url))) event.preventDefault();
        });
        child.on('did-navigate', (_event, address) => {
          if (popupAddress(address)) window.setTitle(new URL(address).origin);
          else dispose();
        });
        child.on('will-prevent-unload', event => event.preventDefault());
        child.once('destroyed', dispose);
        child.once('render-process-gone', dispose);
        owner.once('closed', dispose);
        window.once('closed', () => {
          if (popup === window) popup = undefined;
          owner.off('closed', dispose);
          if (!child.isDestroyed()) child.close({ waitForBeforeUnload: false });
        });
        window.setContentView(view);
        window.show();
        child.focus();
        return child;
      },
    };
  }
  return { close, handle };
}
