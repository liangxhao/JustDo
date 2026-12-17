import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

import { valid } from 'semver';

import { APP_UPDATE_CONFIG } from '../../../config/appUpdate.js';
import { parseReleaseHistory, UPDATE_INSTALLER_SIZE_LIMIT, type UpdateRelease } from '../../../shared/app/update-release.js';

const { maxReleaseNotesLength } = APP_UPDATE_CONFIG.releaseHistory;
const RELEASE_METADATA_LIMIT = maxReleaseNotesLength * 6 + 2048;
const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');

export function parseUpdateRelease(value: unknown): UpdateRelease {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid update metadata');
  const { version, sha512, size, releaseNotes } = value as Record<string, unknown>;
  if (typeof version !== 'string' || version.length > 80 || valid(version) !== version ||
      typeof sha512 !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(sha512) ||
      typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > UPDATE_INSTALLER_SIZE_LIMIT ||
      (releaseNotes !== undefined && (typeof releaseNotes !== 'string' || releaseNotes.length > maxReleaseNotesLength))) {
    throw new Error('Invalid update metadata');
  }
  return { version, sha512, size, releaseNotes };
}

async function readResponse(response: Response, limit: number, consume: (chunk: Uint8Array) => void | Promise<void>) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('Update response unavailable');
  }
  const reader = response.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return size;
      size += value.byteLength;
      if (size > limit) throw new Error('Update response exceeds expected size');
      await consume(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function readResponseJson(response: Response, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  await readResponse(response, limit, chunk => { chunks.push(Buffer.from(chunk)); });
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function readUpdateRelease(response: Response) {
  return parseUpdateRelease(await readResponseJson(response, RELEASE_METADATA_LIMIT));
}

export async function readReleaseHistory(response: Response) {
  return parseReleaseHistory(await readResponseJson(response, APP_UPDATE_CONFIG.releaseHistory.maxBytes), APP_UPDATE_CONFIG.releaseHistory);
}

export async function saveUpdateInstaller(response: Response, file: string, release: UpdateRelease, progress: (value: number) => void) {
  const output = await open(file, 'wx').catch(async error => {
    await response.body?.cancel().catch(() => {});
    throw error;
  });
  try {
    const sha512 = createHash('sha512');
    let written = 0;
    const size = await readResponse(response, release.size, async chunk => {
      await output.writeFile(chunk);
      sha512.update(chunk);
      written += chunk.byteLength;
      progress(Math.floor(written * 100 / release.size));
    });
    if (size !== release.size || sha512.digest('base64') !== release.sha512)
      throw new Error('Update installer integrity check failed');
    await output.close();
  } catch (error) {
    await output.close().catch(() => {});
    await rm(file, { force: true }).catch(() => {});
    throw error;
  }
}

export interface PreparedUpdateInstaller {
  launch: () => Promise<void>;
  cancel: () => void;
}

export async function prepareUpdateInstaller(
  file: string, release: UpdateRelease, signal: AbortSignal,
): Promise<PreparedUpdateInstaller> {
  // Keep the same file open for the verification and launch. A Windows read-share
  // handle permits image loading while excluding replacement or writes.
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$locked = [IO.File]::Open($env:APP_UPDATE_LOCAL_FILE, "Open", "Read", "Read")',
    'try {',
    'if ($locked.Length -ne [long]$env:APP_UPDATE_EXPECTED_SIZE) { throw "Unexpected update installer size" }',
    '$sha512 = [Security.Cryptography.SHA512]::Create()',
    'try { $digest = [Convert]::ToBase64String($sha512.ComputeHash($locked)) } finally { $sha512.Dispose() }',
    'if ($digest -cne $env:APP_UPDATE_EXPECTED_HASH) { throw "Unexpected update installer digest" }',
    'Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Management\\Microsoft.PowerShell.Management.psd1"',
    '[Console]::WriteLine("ready")',
    'if ([Console]::ReadLine() -ceq "install") {',
    '$arguments = @("/S", ("/UPDATEPID=" + $env:APP_UPDATE_OWNER_PID))',
    'Microsoft.PowerShell.Management\\Start-Process -FilePath $env:APP_UPDATE_LOCAL_FILE -ArgumentList $arguments -WorkingDirectory $env:APP_UPDATE_CACHE -WindowStyle Hidden',
    '}',
    '} finally { $locked.Dispose() }',
  ].join('\n');
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, signal,
    env: {
      ...process.env, APP_UPDATE_LOCAL_FILE: file,
      APP_UPDATE_EXPECTED_SIZE: String(release.size), APP_UPDATE_EXPECTED_HASH: release.sha512,
      APP_UPDATE_OWNER_PID: String(process.pid), APP_UPDATE_INSTALLED_ROOT: dirname(process.execPath),
      APP_UPDATE_CACHE: dirname(file),
    },
  });
  child.stdin.on('error', () => { /* Child exit is reported through its close event. */ });
  const result = new Promise<boolean>(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 0));
  });
  const output = createInterface({ input: child.stdout });
  const ready = new Promise<boolean>(resolve => output.once('line', line => resolve(line === 'ready')));
  const timeout = setTimeout(() => child.kill(), 120_000);
  const verified = await Promise.race([ready, result.then(() => false)]);
  clearTimeout(timeout);
  output.close();
  if (!verified) {
    child.kill();
    throw new Error('Could not verify the update installer');
  }
  let used = false;
  return {
    async launch() {
      if (used) throw new Error('Update installer is no longer pending');
      used = true;
      child.stdin.end('install\n');
      if (!await result) throw new Error('Could not launch the update installer');
    },
    cancel() {
      if (used) return;
      used = true;
      child.stdin.end();
    },
  };
}
