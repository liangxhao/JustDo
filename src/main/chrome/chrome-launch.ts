import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

function resolveChromeExecutable() {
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
