import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const MANAGED_PROVIDER_SECRET_SOURCE = 'justdo-model-providers';
const SECRET_FILE_NAME = 'model-provider-secrets.json';
let windowsUserSid: string | undefined;
type CredentialAccessOptions = { windowsTimeoutMs?: number };

export function restrictCredentialFile(filePath: string, options?: CredentialAccessOptions): void {
  restrictCredentialPath(filePath, false, options?.windowsTimeoutMs);
}

export function restrictCredentialDirectory(
  directory: string,
  options?: CredentialAccessOptions & { replaceWindowsAccess?: boolean },
): void {
  if (process.platform !== 'win32' || !options?.replaceWindowsAccess) {
    restrictCredentialPath(directory, true, options?.windowsTimeoutMs);
    return;
  }

  // A pre-existing empty folder can already grant explicit access to other users.
  const executable = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe',
  );
  execFileSync(executable, ['-NoProfile', '-NonInteractive', '-Command', String.raw`
    $ErrorActionPreference = 'Stop'
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $directory = $env:PRIVATE_DIRECTORY_PATH
    $acl = [System.IO.Directory]::GetAccessControl($directory, 'Access')
    $acl.SetSecurityDescriptorSddlForm("D:P(A;OICI;FA;;;$sid)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)", 'Access')
    [System.IO.Directory]::SetAccessControl($directory, $acl)
  `], {
    env: { ...process.env, PRIVATE_DIRECTORY_PATH: directory },
    windowsHide: true,
    timeout: options.windowsTimeoutMs ?? 5_000,
  });
}

function restrictCredentialPath(filePath: string, directory: boolean, windowsTimeoutMs = 5_000): void {
  if (process.platform !== 'win32') {
    fs.chmodSync(filePath, directory ? 0o700 : 0o600);
    return;
  }
  const systemDirectory = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const options = { windowsHide: true, timeout: windowsTimeoutMs, encoding: 'utf8' as const };
  if (!windowsUserSid) {
    const identity = execFileSync(path.join(systemDirectory, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options);
    windowsUserSid = identity.match(/S-1-\d+(?:-\d+)+/)?.[0];
    if (!windowsUserSid) throw new Error('Unable to identify the credential file owner.');
  }
  execFileSync(path.join(systemDirectory, 'icacls.exe'), [
    filePath, '/inheritance:r', '/grant:r',
    `*${windowsUserSid}:${directory ? '(OI)(CI)F' : 'F'}`,
    `*S-1-5-18:${directory ? '(OI)(CI)F' : 'F'}`,
    `*S-1-5-32-544:${directory ? '(OI)(CI)F' : 'F'}`,
  ], options);
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Compare provider credential references without reading their secret values. */
export function providerSecretIdentity(value: unknown): string {
  if (typeof value === 'string') return value;
  if (
    isRecord(value) && value.source === 'file' &&
    value.provider === MANAGED_PROVIDER_SECRET_SOURCE && typeof value.id === 'string'
  ) return `${MANAGED_PROVIDER_SECRET_SOURCE}:${value.id}`;
  return '';
}

export const managedProviderSecretRef = (providerId: string): Record<string, string> => ({
  source: 'file',
  provider: MANAGED_PROVIDER_SECRET_SOURCE,
  id: `/${providerId}`,
});

const providerHeaderSecretId = (providerId: string, headerName: string): string =>
  `header:${providerId}:${Buffer.from(headerName.toLowerCase(), 'utf8').toString('hex')}`;

export const managedProviderHeaderSecretRef = (
  providerId: string,
  headerName: string,
): Record<string, string> => ({
  source: 'file',
  provider: MANAGED_PROVIDER_SECRET_SOURCE,
  id: `/${providerHeaderSecretId(providerId, headerName)}`,
});

export type ManagedProviderSecretValues = Record<
  string,
  { apiKey: string; headers: Record<string, string> }
>;

function projectProviderSecretFile(
  config: Record<string, unknown>,
  stateDir: string,
  secretValues: ManagedProviderSecretValues,
) {
  const next = structuredClone(config);
  const providers = isRecord(next.models) && isRecord(next.models.providers)
    ? next.models.providers : {};
  const keys: Record<string, string> = {};
  for (const provider of Object.values(providers)) {
    if (!isRecord(provider)) continue;
    const identity = providerSecretIdentity(provider.apiKey);
    const filePrefix = `${MANAGED_PROVIDER_SECRET_SOURCE}:/`;
    const id = identity.startsWith(filePrefix) ? identity.slice(filePrefix.length) : undefined;
    if (!id) continue;
    const providerSecrets = secretValues[id];
    if (!providerSecrets?.apiKey) {
      throw new Error('A managed model provider credential is unavailable.');
    }
    keys[id] = providerSecrets.apiKey;
    provider.apiKey = managedProviderSecretRef(id);
    if (!isRecord(provider.headers)) continue;
    for (const [headerName, headerRef] of Object.entries(provider.headers)) {
      const secretId = providerHeaderSecretId(id, headerName);
      if (providerSecretIdentity(headerRef) !== `${MANAGED_PROVIDER_SECRET_SOURCE}:/${secretId}`) {
        throw new Error('A managed model provider header reference is invalid.');
      }
      const value = providerSecrets.headers[headerName];
      if (typeof value !== 'string' || !value.trim()) {
        throw new Error('A managed model provider header value is unavailable.');
      }
      keys[secretId] = value;
      provider.headers[headerName] = managedProviderHeaderSecretRef(id, headerName);
    }
  }

  const filePath = path.join(stateDir, SECRET_FILE_NAME);
  const secrets = isRecord(next.secrets) ? next.secrets : {};
  const sources = isRecord(secrets.providers) ? secrets.providers : {};
  if (Object.keys(keys).length > 0) {
    next.secrets = {
      ...secrets,
      providers: {
        ...sources,
        [MANAGED_PROVIDER_SECRET_SOURCE]: { source: 'file', path: filePath, mode: 'json' },
      },
    };
  }
  const content = `${JSON.stringify(Object.fromEntries(Object.entries(keys).sort(([a], [b]) => a.localeCompare(b))), null, 2)}\n`;
  const exists = fs.existsSync(filePath);
  const current = exists ? fs.readFileSync(filePath, 'utf8') === content : !Object.keys(keys).length;
  return { next, filePath, content, current };
}

export function matchesProviderSecretFile(
  config: Record<string, unknown>, stateDir: string, secretValues: ManagedProviderSecretValues,
): boolean {
  const projection = projectProviderSecretFile(config, stateDir, secretValues);
  return projection.current && isDeepStrictEqual(config, projection.next);
}

/** Publish credentials before the config that references them; never put values in config. */
export function syncProviderSecretFile(
  config: Record<string, unknown>,
  stateDir: string,
  secretValues: ManagedProviderSecretValues,
): { config: Record<string, unknown>; secretsChanged: boolean } {
  const { next, filePath, content, current } = projectProviderSecretFile(config, stateDir, secretValues);
  if (current) {
    return { config: next, secretsChanged: false };
  }
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const temporaryPath = `${filePath}.tmp-${randomUUID()}`;
  try {
    // Tighten Windows ACLs while the file is empty, before writing any secret.
    fs.writeFileSync(temporaryPath, '', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    restrictCredentialFile(temporaryPath);
    fs.writeFileSync(temporaryPath, content, 'utf8');
    fs.renameSync(temporaryPath, filePath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
  return { config: next, secretsChanged: true };
}
