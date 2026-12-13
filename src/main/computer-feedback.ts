import { BrowserWindow, globalShortcut, screen } from 'electron';

const shortcut = 'Control+Alt+F12';

export async function showComputerFeedback(zh: boolean, share: boolean, cancel: () => void) {
  const overlays: BrowserWindow[] = [];
  const bound = !globalShortcut.isRegistered(shortcut) && globalShortcut.register(shortcut, cancel);
  function close() {
    if (bound) globalShortcut.unregister(shortcut);
    for (const overlay of overlays) if (!overlay.isDestroyed()) overlay.destroy();
  }
  const label = (zh ? '电脑操控' : 'Computer control') +
    (bound ? (zh ? ' · Ctrl + Alt + F12 中止本次操作' : ' · Ctrl + Alt + F12 to cancel action') : '');
  const page = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
    '<style>body{margin:0;border:4px solid #2584ed;box-shadow:inset 0 0 24px #2584ed96;box-sizing:border-box;height:100vh;text-align:center}' +
    'span{display:inline-block;background:#155ebb;color:white;font:600 14px system-ui;padding:5px 16px 8px;border-radius:0 0 12px 12px}</style>' +
    '<span>' + label + '</span>';
  try {
    await Promise.all(screen.getAllDisplays().map(async ({ bounds }) => {
      const overlay = new BrowserWindow({
        ...bounds, frame: false, transparent: true, show: false, focusable: false, skipTaskbar: true,
        alwaysOnTop: true, hasShadow: false, enableLargerThanScreen: true,
        webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, javascript: false },
      });
      overlays.push(overlay);
      overlay.setIgnoreMouseEvents(true);
      overlay.setContentProtection(!share);
      await overlay.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page));
      overlay.showInactive();
    }));
    return close;
  } catch (error) {
    close();
    throw error;
  }
}
