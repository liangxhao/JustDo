import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { app } from 'electron';

import {
  type BundledPythonCleanupResult,
  EngineChildProcessKind,
  type MemorySnapshot,
  type WorkingSetCleanupResult,
  WorkingSetCleanupScope,
} from '../../../shared/app/memoryManagement';
import type { OpenClawEngineManager } from '../../openclaw/runtime/openclawEngineManager';
import {
  bundledPythonImageNames,
  getBundledPythonImages,
  retireBundledPythonProcesses,
  trimProcessWorkingSets,
  windowsPathKey,
} from './windowsProcessMemory';

type ProcessSample = {
  pid: number;
  parentPid: number;
  createdAt: number;
  creationFileTime: string;
  name: string;
  imagePath: string;
  workingSetBytes: number;
};

const run = promisify(execFile);
const WINDOWS_PROCESS_SNAPSHOT = `
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  Import-Module (Join-Path $PSHOME 'Modules/CimCmdlets/CimCmdlets.psd1')
  $pythonNames = @(${bundledPythonImageNames.map(name => `'${name}'`).join(',')})
  $rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name,ExecutablePath,WorkingSetSize | ForEach-Object {
    if ($_.ProcessId -gt 0 -and $_.CreationDate -and $null -ne $_.WorkingSetSize -and $_.ProcessId -ne $PID) {
      $created = [DateTimeOffset]$_.CreationDate
      $image = if ($_.Name -in $pythonNames) { [string]$_.ExecutablePath } else { '' }
      @{ pid = [int]$_.ProcessId; parentPid = [int]$_.ParentProcessId; name = [string]$_.Name; imagePath = $image;
         createdAt = $created.ToUnixTimeMilliseconds(); creationFileTime = $created.UtcDateTime.ToFileTimeUtc().ToString();
         workingSetBytes = [long]$_.WorkingSetSize }
    }
  })
  ConvertTo-Json -Compress -InputObject $rows
`;

function isProcessSample(row: unknown): row is ProcessSample {
  if (!row || typeof row !== 'object') return false;
  const { pid, parentPid, createdAt, creationFileTime, name, imagePath, workingSetBytes } = row as ProcessSample;
  return (
    Number.isSafeInteger(pid) &&
    pid > 0 &&
    Number.isSafeInteger(parentPid) &&
    parentPid >= 0 &&
    Number.isSafeInteger(createdAt) &&
    createdAt > 0 &&
    typeof creationFileTime === 'string' &&
    /^\d{17,19}$/.test(creationFileTime) &&
    typeof name === 'string' &&
    typeof imagePath === 'string' &&
    Number.isSafeInteger(workingSetBytes) &&
    workingSetBytes >= 0
  );
}

function getManagedGatewayTree(
  rows: readonly ProcessSample[],
  mainPid: number,
  gatewayPid: number,
  sampleStartedAt: number,
): ProcessSample[] {
  const main = rows.find(row => row.pid === mainPid);
  const gateway = rows.find(row => row.pid === gatewayPid);
  if (
    !main ||
    !gateway ||
    gateway.parentPid !== mainPid ||
    BigInt(gateway.creationFileTime) < BigInt(main.creationFileTime) ||
    gateway.createdAt > sampleStartedAt
  ) {
    return [];
  }

  const byParent = Map.groupBy(rows, row => row.parentPid);
  const tree = [gateway];
  const visited = new Set([mainPid, gatewayPid]);
  for (const parent of tree) {
    const parentCreation = BigInt(parent.creationFileTime);
    for (const child of byParent.get(parent.pid) ?? []) {
      if (visited.has(child.pid) || BigInt(child.creationFileTime) < parentCreation) continue;
      visited.add(child.pid);
      tree.push(child);
    }
  }
  return tree;
}

function classifyChildProcess(
  child: ProcessSample,
  bundledPythonImages: ReadonlySet<string>,
): EngineChildProcessKind {
  if (child.name.toLowerCase() === 'node.exe') return EngineChildProcessKind.Node;
  if (bundledPythonImages.has(windowsPathKey(child.imagePath))) return EngineChildProcessKind.BundledPython;
  return EngineChildProcessKind.Other;
}

export function summarizeGatewayWorkingSet(
  rows: readonly ProcessSample[],
  mainPid: number,
  gatewayPid: number,
  sampleStartedAt: number,
  bundledPythonImages: readonly string[] = [],
): MemorySnapshot['engine'] {
  const [gateway, ...children] = getManagedGatewayTree(rows, mainPid, gatewayPid, sampleStartedAt);
  if (!gateway) return null;

  const bundledPythonPaths = new Set(bundledPythonImages.map(windowsPathKey));
  const byKind = Map.groupBy(children, child => classifyChildProcess(child, bundledPythonPaths));
  const summarize = (kind: EngineChildProcessKind) => {
    const processes = (byKind.get(kind) ?? [])
      .map(({ pid, name, workingSetBytes }) => ({ pid, name: path.win32.basename(name), workingSetBytes }))
      .toSorted((left, right) => right.workingSetBytes - left.workingSetBytes || left.pid - right.pid);
    return {
      count: processes.length,
      workingSetBytes: processes.reduce((sum, child) => sum + child.workingSetBytes, 0),
      processes,
    };
  };
  return {
    workingSetBytes: gateway.workingSetBytes,
    children: {
      [EngineChildProcessKind.Node]: summarize(EngineChildProcessKind.Node),
      [EngineChildProcessKind.BundledPython]: summarize(EngineChildProcessKind.BundledPython),
      [EngineChildProcessKind.Other]: summarize(EngineChildProcessKind.Other),
    },
  };
}

function windowsPowerShell(): string {
  return path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
}

async function readWindowsProcesses(powershell: string): Promise<ProcessSample[]> {
  const { stdout } = await run(
    powershell,
    ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROCESS_SNAPSHOT],
    {
      windowsHide: true,
      timeout: 8_000,
      maxBuffer: 1_048_576,
    },
  );
  const rows: unknown = JSON.parse(stdout);
  if (!Array.isArray(rows) || !rows.every(isProcessSample)) throw new Error('Invalid process snapshot.');
  return rows;
}

export async function collectMemorySnapshot(
  manager: OpenClawEngineManager | null,
): Promise<MemorySnapshot> {
  const generation = manager?.getGatewayProcessGeneration();
  const pid = manager?.getGatewayProcessId();
  const startedAt = Date.now();
  const engine = process.platform === 'win32' && pid
    ? await readWindowsProcesses(windowsPowerShell()).then(
        rows => summarizeGatewayWorkingSet(rows, process.pid, pid, startedAt, getBundledPythonImages()),
        (): null => null,
      )
    : null;
  const desktop = app.getAppMetrics();
  const currentPid = manager?.getGatewayProcessId();
  return {
    desktop: {
      count: desktop.length,
      workingSetBytes: desktop.reduce(
        (bytes, metric) => bytes + metric.memory.workingSetSize * 1024,
        0,
      ),
    },
    engineProcessPresent: Boolean(currentPid),
    engine: manager?.getGatewayProcessGeneration() === generation && currentPid === pid ? engine : null,
  };
}

export async function stopBundledPython(
  manager: OpenClawEngineManager | null,
): Promise<BundledPythonCleanupResult> {
  const powershell = windowsPowerShell();
  const children = await readManagedGatewayChildren(manager, powershell);
  if (!children.length) return { stopped: 0, remaining: 0 };
  const images = getBundledPythonImages();
  const paths = new Set(images.map(windowsPathKey));
  const targets = children
    .filter(child => paths.has(windowsPathKey(child.imagePath)))
    .map(({ pid, creationFileTime }) => ({ pid, creationFileTime }));
  return retireBundledPythonProcesses(powershell, images, targets);
}

export async function trimManagedWorkingSets(
  manager: OpenClawEngineManager | null,
  scope: WorkingSetCleanupScope,
): Promise<WorkingSetCleanupResult> {
  const powershell = windowsPowerShell();
  const children = await readManagedGatewayChildren(manager, powershell);
  const images = scope === WorkingSetCleanupScope.Other ? getBundledPythonImages() : [];
  const bundledPythonPaths = new Set(images.map(windowsPathKey));
  const selected = scope === WorkingSetCleanupScope.Children
    ? children
    : children.filter(child => classifyChildProcess(child, bundledPythonPaths) === scope);
  const targets = selected.map(({ pid, creationFileTime }) => ({ pid, creationFileTime }));
  return trimProcessWorkingSets(powershell, targets);
}

async function readManagedGatewayChildren(
  manager: OpenClawEngineManager | null,
  powershell: string,
): Promise<ProcessSample[]> {
  const pid = manager?.getGatewayProcessId();
  if (process.platform !== 'win32' || !manager || !pid) return [];
  const generation = manager.getGatewayProcessGeneration();
  const startedAt = Date.now();
  const rows = await readWindowsProcesses(powershell);
  if (manager.getGatewayProcessGeneration() !== generation || manager.getGatewayProcessId() !== pid) {
    throw new Error('Gateway process changed during the memory cleanup lookup.');
  }

  const [gateway, ...children] = getManagedGatewayTree(rows, process.pid, pid, startedAt);
  if (!gateway) throw new Error('Gateway process ownership could not be confirmed.');
  return children;
}
