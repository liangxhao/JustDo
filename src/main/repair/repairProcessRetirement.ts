import { execFile } from 'node:child_process';
import path from 'node:path';

const GATEWAY_PROBE = String.raw`
$ErrorActionPreference = 'Stop'
foreach ($entry in (Get-CimInstance Win32_Process -Filter "Name='node.exe'" -Property ExecutablePath,CommandLine)) {
  if ($entry.ExecutablePath -ieq $env:REPAIR_BUNDLED_NODE -and
      (!$entry.CommandLine -or $entry.CommandLine -match '(?:^|\s)"?gateway"?(?:\s|$)')) {
    'present'
    exit
  }
}
'clear'
`;

/** A crashed Main may have released its singleton while its bundled Gateway is stopping. */
export function probeRepairGatewayRetirement(bundledNode: string): Promise<boolean> {
  const systemRoot = process.env.SystemRoot;
  if (process.platform !== 'win32' || !systemRoot || !path.isAbsolute(systemRoot))
    return Promise.resolve(false);
  const executable = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise(resolve => {
    execFile(executable, ['-NoProfile', '-NonInteractive', '-Command', GATEWAY_PROBE], {
      env: { ...process.env, REPAIR_BUNDLED_NODE: bundledNode },
      encoding: 'utf8',
      timeout: 10_000,
      maxBuffer: 4096,
      windowsHide: true,
    }, (error, stdout) => {
      // Process command lines can contain a Gateway credential; the script returns only a closed value.
      resolve(!error && stdout.trim() === 'clear');
    });
  });
}
