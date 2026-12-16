import { type BrowserWindow, Menu } from 'electron';

import { readInlineRasterImage } from '../../../shared/markdown/inline-image.js';
import { Channel, type MainWindowState, WindowAction } from '../../../shared/protocol.js';

const copy = {
  zh: { restore: '还原', minimize: '最小化', maximize: '最大化', close: '关闭', saveImage: '图片另存为…' },
  en: { restore: 'Restore', minimize: 'Minimize', maximize: 'Maximize', close: 'Close', saveImage: 'Save Image As…' },
};

export function connectInlineImageMenu(win: BrowserWindow, language: () => keyof typeof copy) {
  const web = win.webContents;
  web.on('context-menu', (_event, { frame, mediaType, hasImageContents, srcURL }) => {
    if (frame !== web.mainFrame || mediaType !== 'image' || !hasImageContents) return;
    const source = readInlineRasterImage(srcURL);
    if (!source) return;
    Menu.buildFromTemplate([{
      label: copy[language()].saveImage,
      click: () => { if (!web.isDestroyed()) web.downloadURL(source); },
    }]).popup({ window: win });
  });
}

export function connectWindowControls(win: BrowserWindow, listen: (channel: string, handler: (input: unknown) => unknown) => void,
  language: () => 'zh' | 'en') {
  const state = (): MainWindowState => ({
    maximized: win.isMaximized(),
    fullscreen: win.isFullScreen(),
    focused: win.isFocused(),
  });
  const publish = () => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(Channel.WindowUpdate, state());
  };
  win.on('focus', publish);
  win.on('blur', publish);
  win.on('maximize', publish);
  win.on('unmaximize', publish);
  win.on('enter-full-screen', publish);
  win.on('leave-full-screen', publish);

  listen(Channel.WindowState, state);
  listen(Channel.WindowAction, action => {
    switch (action) {
      case WindowAction.Minimize: win.minimize(); return;
      case WindowAction.ToggleMaximize:
        if (!win.isFullScreen()) {
          if (win.isMaximized()) win.unmaximize();
          else win.maximize();
        }
        return;
      case WindowAction.Close: win.close(); return;
      case WindowAction.Menu: {
        const t = copy[language()];
        const current = state();
        Menu.buildFromTemplate([
          { label: t.restore, enabled: current.maximized && !current.fullscreen, click: () => win.unmaximize() },
          { label: t.minimize, click: () => win.minimize() },
          { label: t.maximize, enabled: !current.maximized && !current.fullscreen, click: () => win.maximize() },
          { type: 'separator' },
          { label: t.close, click: () => win.close() },
        ]).popup({ window: win });
        return;
      }
      default: throw new Error('Invalid window action');
    }
  });
}
