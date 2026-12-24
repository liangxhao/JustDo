import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import type {
  BundledPythonCleanupResult,
  WorkingSetCleanupResult,
} from '../../../shared/app/memoryManagement';
import { getBundledPythonRoot } from './pythonRuntime';

const run = promisify(execFile);
export const bundledPythonImageNames = ['python.exe', 'python3.exe', 'pythonw.exe'] as const;

export function windowsPathKey(value: string): string {
  return path.win32.normalize(value).replace(/^\\\\\?\\/, '').toLowerCase();
}

export function getBundledPythonImages(): string[] {
  try {
    const root = getBundledPythonRoot();
    if (!root) return [];
    const canonicalRoot = realpathSync.native(root);
    const candidatePaths = bundledPythonImageNames.map(name => path.join(canonicalRoot, name));
    const allowed = new Set(candidatePaths.map(windowsPathKey));
    return candidatePaths.flatMap(candidate => {
      try {
        const image = realpathSync.native(candidate);
        return allowed.has(windowsPathKey(image)) ? [image] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

const WINDOWS_PROCESS_MEMORY = String.raw`
  $ErrorActionPreference = 'Stop'
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class ProcessMemory {
  private const uint Terminate = 0x0001;
  private const uint SetQuota = 0x0100;
  private const uint QueryImage = 0x1000;
  private const uint Synchronize = 0x100000;

  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process,
    out long creation, out long exit, out long kernel, out long user);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder image, ref int length);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint exitCode);
  [DllImport("kernel32.dll")] static extern bool K32EmptyWorkingSet(IntPtr process);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr process, uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr process);

  private static string DosPath(string image) {
    return image.StartsWith(@"\\?\", StringComparison.Ordinal) ? image.Substring(4) : image;
  }

  private static bool MatchesCreation(IntPtr process, long expectedCreation) {
    long creation, exit, kernel, user;
    // CIM CreationDate preserves microseconds and the kernel reports 100 ns ticks.
    return GetProcessTimes(process, out creation, out exit, out kernel, out user) &&
      creation / 10 == expectedCreation / 10;
  }

  public static bool TrimWorkingSet(int pid, long expectedCreation) {
    IntPtr process = OpenProcess(SetQuota | QueryImage, false, pid);
    if (process == IntPtr.Zero) return false;
    try {
      return MatchesCreation(process, expectedCreation) && K32EmptyWorkingSet(process);
    } finally {
      CloseHandle(process);
    }
  }

  public static bool StopBundledPython(int pid, long expectedCreation, string[] images, uint waitMilliseconds) {
    IntPtr process = OpenProcess(Terminate | QueryImage | Synchronize, false, pid);
    if (process == IntPtr.Zero) return false;
    try {
      if (!MatchesCreation(process, expectedCreation)) return false;
      var image = new StringBuilder(32768);
      int length = image.Capacity;
      if (!QueryFullProcessImageName(process, 0, image, ref length)) return false;
      string actual = DosPath(image.ToString());
      if (!Array.Exists(images, expected => String.Equals(actual,
          DosPath(expected), StringComparison.OrdinalIgnoreCase))) return false;
      uint wait = TerminateProcess(process, 1) ? waitMilliseconds : 0;
      return WaitForSingleObject(process, wait) == 0;
    } finally {
      CloseHandle(process);
    }
  }
}
'@
  [object[]]$targets = ConvertFrom-Json -InputObject $env:APP_PROCESS_MEMORY_TARGETS
`;

const TRIM_WORKING_SETS = WINDOWS_PROCESS_MEMORY + `
  $accepted = 0
  foreach ($target in $targets) {
    if ([ProcessMemory]::TrimWorkingSet($target.pid, [long]$target.creationFileTime)) {
      $accepted++
    }
  }
  ConvertTo-Json -Compress -InputObject $accepted
`;

const STOP_BUNDLED_PYTHON = WINDOWS_PROCESS_MEMORY + `
  [string[]]$images = ConvertFrom-Json -InputObject $env:APP_BUNDLED_PYTHON_IMAGES
  $stopped = 0
  $timer = [Diagnostics.Stopwatch]::StartNew()
  foreach ($target in $targets) {
    $wait = [Math]::Min(1000, [Math]::Max(0, 6000 - $timer.ElapsedMilliseconds))
    if ([ProcessMemory]::StopBundledPython($target.pid, [long]$target.creationFileTime, $images, $wait)) {
      $stopped++
    }
  }
  ConvertTo-Json -Compress -InputObject $stopped
`;

type ProcessIdentity = { pid: number; creationFileTime: string };

async function runProcessMemoryAction(
  powershell: string,
  script: string,
  targets: readonly ProcessIdentity[],
  environment?: Record<string, string>,
): Promise<number> {
  if (!targets.length) return 0;
  const { stdout } = await run(
    powershell,
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      env: {
        ...process.env,
        ...environment,
        APP_PROCESS_MEMORY_TARGETS: JSON.stringify(targets),
      },
      windowsHide: true,
      timeout: 12_000,
    },
  );
  const count: unknown = JSON.parse(stdout);
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > targets.length) {
    throw new Error('Invalid managed process cleanup result.');
  }
  return count;
}

export async function trimProcessWorkingSets(
  powershell: string,
  targets: readonly ProcessIdentity[],
): Promise<WorkingSetCleanupResult> {
  const accepted = await runProcessMemoryAction(powershell, TRIM_WORKING_SETS, targets);
  return { accepted, failed: targets.length - accepted };
}

export async function retireBundledPythonProcesses(
  powershell: string,
  images: readonly string[],
  targets: readonly ProcessIdentity[],
): Promise<BundledPythonCleanupResult> {
  const stopped = await runProcessMemoryAction(powershell, STOP_BUNDLED_PYTHON, targets, {
    APP_BUNDLED_PYTHON_IMAGES: JSON.stringify(images),
  });
  return { stopped, remaining: targets.length - stopped };
}
