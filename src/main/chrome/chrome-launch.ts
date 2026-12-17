import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { browserLinkAddress } from '../../shared/network/browser-link.js';

export function resolveChromeExecutable() {
  const candidates = process.platform === 'win32'
    ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
      .filter((root): root is string => !!root && isAbsolute(root))
      .map(root => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : process.platform === 'linux' ? ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'] : [];
  return candidates.find(candidate => {
    try { return statSync(candidate, { throwIfNoEntry: false })?.isFile(); }
    catch { return false; }
  });
}

export async function launchChrome(address?: string) {
  try {
    const executable = resolveChromeExecutable();
    if (!executable) return false;
    return await new Promise<boolean>(resolve => {
      const child = spawn(executable, address ? [address] : [], { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', () => resolve(false));
      child.once('spawn', () => resolve(true));
      child.unref();
    });
  } catch {
    return false;
  }
}

export async function openChromeBrowserLink(input: unknown) {
  const address = browserLinkAddress(input);
  return address ? launchChrome(address) : false;
}

export function openChromePasswordManager() {
  return launchChrome('chrome://password-manager/settings');
}

export function focusRunningChrome() {
  let child;
  if (process.platform === 'win32') {
    const root = process.env.SYSTEMROOT;
    const powershell = root && isAbsolute(root)
      ? join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe';
    const script = [
      'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class NativeWindow { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); }\'',
      '$chrome = Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1',
      'if ($chrome) { [NativeWindow]::ShowWindowAsync($chrome.MainWindowHandle, 9) | Out-Null; [NativeWindow]::SetForegroundWindow($chrome.MainWindowHandle) | Out-Null }',
    ].join('; ');
    child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
  } else if (process.platform === 'darwin') {
    child = spawn('open', ['-a', 'Google Chrome'], { detached: true, stdio: 'ignore' });
  }
  child?.once('error', () => {});
  child?.unref();
}
